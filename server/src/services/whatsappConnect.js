/**
 * Connects the Meta WhatsApp Cloud API with Facebook Login (or a pasted token): finds the
 * WhatsApp numbers the token can use, saves the chosen one and sets up the webhook.
 */
const crypto = require('crypto');
const { getSettings, setSettings } = require('../utils/settings');
const { HttpError } = require('../middleware/error');
const { graph, publicBase, loginUrl } = require('./social');

// business_management is left out: Meta rejects the login when the app does not have that permission
const SCOPES = ['whatsapp_business_management', 'whatsapp_business_messaging'];
const NUMBER_FIELDS = 'id,display_phone_number,verified_name,quality_rating,platform_type,code_verification_status';
const PENDING_MS = 15 * 60 * 1000;
/** Logins waiting for a number to be chosen, by admin user id. In memory only: the token is not saved until then. */
const pending = new Map();

const appToken = (s) => (s.meta_app_id && s.meta_app_secret ? `${s.meta_app_id}|${s.meta_app_secret}` : null);
const loginLink = async (state) => loginUrl(state, { scopes: SCOPES, configId: (await getSettings(true)).whatsapp_login_config_id });

async function all(path, params, token) {
  const out = [];
  let after;
  do {
    const r = await graph('get', path, { limit: 100, ...params, ...(after ? { after } : {}) }, token);
    out.push(...(r.data || []));
    after = r.paging?.next ? r.paging.cursors?.after : null;
  } while (after);
  return out;
}

/** Expiry and granted accounts. Null when the token belongs to another Meta app. */
async function inspect(token) {
  const app = appToken(await getSettings(true));
  if (!app) return null;
  try {
    const { data } = await graph('get', 'debug_token', { input_token: token }, app);
    return data?.is_valid ? data : null;
  } catch {
    return null;
  }
}

async function findNumbers(token, info) {
  const wabas = new Set((info?.granular_scopes || []).filter((g) => g.scope.startsWith('whatsapp_business_')).flatMap((g) => g.target_ids || []));
  let problem;
  // Meta leaves the IDs out when access to every account was granted
  const saved = (await getSettings(true)).whatsapp_business_account_id;
  if (!wabas.size && saved) wabas.add(saved);
  if (!wabas.size) {
    try {
      for (const b of await all('me/businesses', { fields: 'id' }, token)) {
        for (const edge of ['owned_whatsapp_business_accounts', 'client_whatsapp_business_accounts']) {
          try {
            (await all(`${b.id}/${edge}`, { fields: 'id' }, token)).forEach((w) => wabas.add(w.id));
          } catch (e) { problem = e; }
        }
      }
    } catch (e) { problem = e; }
  }
  const numbers = [];
  for (const waba of wabas) {
    try {
      (await all(`${waba}/phone_numbers`, { fields: NUMBER_FIELDS }, token)).forEach((n) => numbers.push({
        id: n.id, waba_id: waba, number: n.display_phone_number, name: n.verified_name, ready: n.platform_type === 'CLOUD_API',
      }));
    } catch (e) { problem = e; }
  }
  if (!wabas.size) throw new HttpError(400, 'Facebook did not say which WhatsApp account to use. Copy the WhatsApp Business account ID from WhatsApp Manager into Settings, save, then connect again.');
  if (!numbers.length && problem) throw new HttpError(400, `WhatsApp: ${problem.message}`);
  return numbers;
}

/** Points the Meta app's WhatsApp webhook here, unless it is already used by something else */
async function setupWebhook() {
  let s = await getSettings(true);
  const app = appToken(s);
  if (!app) return 'Add the Meta app ID and secret to receive delivery reports and STOP replies.';
  const callback = `${await publicBase()}/api/public/whatsapp`;
  const path = `${s.meta_app_id}/subscriptions`;
  try {
    const current = ((await graph('get', path, {}, app)).data || []).find((x) => x.object === 'whatsapp_business_account');
    if (current && current.callback_url !== callback) return `The Meta app already sends WhatsApp events to ${current.callback_url}, so delivery reports and STOP replies will not arrive here.`;
    if (current?.active && current.fields?.some((f) => f.name === 'messages')) return null;
    if (!s.whatsapp_webhook_token) {
      await setSettings({ whatsapp_webhook_token: crypto.randomBytes(24).toString('hex') });
      s = await getSettings(true);
    }
    const fields = [...new Set([...(current?.fields || []).map((f) => f.name), 'messages'])].join(',');
    await graph('post', path, { object: 'whatsapp_business_account', callback_url: callback, verify_token: s.whatsapp_webhook_token, fields }, app);
    return null;
  } catch (e) {
    return `The webhook could not be set up: ${e.message}`;
  }
}

async function connect({ token, info }, n, pin) {
  if (!n.ready) {
    if (!/^\d{6}$/.test(pin || '')) throw new HttpError(400, 'Enter a 6-digit PIN to register this number');
    try {
      await graph('post', `${n.id}/register`, { messaging_product: 'whatsapp', pin }, token);
    } catch (e) {
      throw new HttpError(400, `WhatsApp could not register the number: ${e.message}`);
    }
  }
  await setSettings({ whatsapp_provider: 'meta', whatsapp_token: token, whatsapp_phone_id: n.id, whatsapp_business_account_id: n.waba_id });
  const warnings = [];
  // a token from another Meta app would deliver events to that app, not to this panel
  if (!info) warnings.push('This token is not from the Meta app saved in Settings, so delivery reports and STOP replies will not arrive.');
  else {
    try {
      await graph('post', `${n.waba_id}/subscribed_apps`, {}, token);
    } catch (e) {
      warnings.push(`Delivery reports could not be turned on: ${e.message}`);
    }
    const w = await setupWebhook();
    if (w) warnings.push(w);
  }
  return { connected: n.number, warning: warnings.join(' ') || null };
}

/** Connects straight away when there is exactly one usable number, otherwise returns the numbers to choose from */
async function begin(userToken, userId) {
  const s = await getSettings(true);
  let token = userToken;
  let info = await inspect(token);
  // a normal login lasts about an hour until exchanged; expires_at is 0 for permanent tokens
  if (info?.expires_at) {
    try {
      token = (await graph('get', 'oauth/access_token', { grant_type: 'fb_exchange_token', client_id: s.meta_app_id, client_secret: s.meta_app_secret, fb_exchange_token: userToken })).access_token || userToken;
      info = await inspect(token);
    } catch { /* system user tokens cannot be exchanged */ }
  }
  const numbers = await findNumbers(token, info);
  if (!numbers.length) throw new HttpError(400, 'No WhatsApp number was found. Add one in WhatsApp Manager, then connect again and select that WhatsApp account.');
  if (numbers.length === 1 && numbers[0].ready) return connect({ token, info }, numbers[0]);
  pending.set(userId, { token, info, numbers, at: Date.now() });
  return { numbers };
}

function getPending(userId) {
  const p = pending.get(userId);
  if (p && Date.now() - p.at < PENDING_MS) return p;
  pending.delete(userId);
  return null;
}

async function choose(userId, phoneId, pin) {
  const p = getPending(userId);
  if (!p) throw new HttpError(400, 'The connection request expired. Please connect again.');
  const n = p.numbers.find((x) => x.id === String(phoneId));
  if (!n) throw new HttpError(400, 'Choose a WhatsApp number');
  const out = await connect(p, n, pin);
  pending.delete(userId);
  return out;
}

async function status(userId) {
  const s = await getSettings(true);
  const out = {
    app_id: s.meta_app_id || '', app_ready: !!appToken(s), callback_url: `${await publicBase()}/api/public/social/callback`,
    waba_id: s.whatsapp_business_account_id || '', numbers: getPending(userId)?.numbers || null, connected: false,
  };
  if (s.whatsapp_provider !== 'meta' || !s.whatsapp_token || !s.whatsapp_phone_id) return out;
  out.connected = true;
  try {
    const n = await graph('get', s.whatsapp_phone_id, { fields: NUMBER_FIELDS }, s.whatsapp_token);
    Object.assign(out, { number: n.display_phone_number, name: n.verified_name, quality: n.quality_rating });
    const info = await inspect(s.whatsapp_token);
    if (info?.expires_at) out.expires_at = new Date(info.expires_at * 1000).toISOString();
  } catch (e) {
    out.error = e.message;
  }
  return out;
}

const disconnect = () => setSettings({ whatsapp_provider: 'none', whatsapp_token: '', whatsapp_phone_id: '', whatsapp_business_account_id: '' });

module.exports = { loginLink, begin, choose, status, disconnect };
