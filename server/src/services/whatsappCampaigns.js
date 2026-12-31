/**
 * Bulk WhatsApp through the Meta Cloud API. WhatsApp only allows approved templates to people
 * who opted in, so recipients are limited to opted-in prospects and STOP replies are honoured.
 */
const crypto = require('crypto');
const { query, one } = require('../config/db');
const { getSettings } = require('../utils/settings');
const { renderTemplate } = require('../utils/helpers');
const { HttpError } = require('../middleware/error');
const { normalisePhone } = require('./notify');
const { graph, publicBase, publicMediaUrl } = require('./social');

const RATE_PER_MINUTE = 40;
const ready = (s) => s.whatsapp_provider === 'meta' && s.whatsapp_token && s.whatsapp_phone_id;
const numberOf = (p) => normalisePhone(p.whatsapp || p.phone);

/** Approved templates this panel can fill in */
async function listTemplates() {
  const s = await getSettings(true);
  if (!ready(s) || !s.whatsapp_business_account_id) throw new HttpError(400, 'Set up the Meta WhatsApp Cloud API (token, phone number ID and business account ID) in Settings › Integrations › WhatsApp first');
  let r;
  try {
    r = await graph('get', `${s.whatsapp_business_account_id}/message_templates`, { fields: 'name,language,status,category,components', limit: 200 }, s.whatsapp_token);
  } catch (e) {
    throw new HttpError(400, `WhatsApp: ${e.message}`);
  }
  return (r.data || []).filter((t) => t.status === 'APPROVED').map((t) => {
    const part = (type) => t.components?.find((c) => c.type === type);
    const header = part('HEADER');
    const body = part('BODY')?.text || '';
    const header_type = !header || header.format === 'TEXT' ? 'none' : String(header.format).toLowerCase();
    const buttonVars = (part('BUTTONS')?.buttons || []).some((b) => /\{\{/.test(b.url || '') || ['COPY_CODE', 'OTP', 'FLOW', 'CATALOG', 'MPM'].includes(b.type));
    return {
      name: t.name, language: t.language, category: t.category, body, header_type,
      variables: [...new Set([...body.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]))],
      supported: ['none', 'image', 'video'].includes(header_type) && !/\{\{/.test(header?.text || '') && !buttonVars,
    };
  });
}

/** Opted-in prospects with a number, minus anyone who asked to stop */
async function buildRecipients(ids) {
  const rows = await query(`SELECT id, name, phone, whatsapp FROM prospects WHERE whatsapp_opt_in = 1 AND status <> 'not_interested' ${ids?.length ? 'AND id IN (?)' : ''}`, ids?.length ? [ids] : []);
  const stopped = new Set((await query('SELECT phone FROM whatsapp_opt_outs')).map((r) => r.phone));
  const seen = new Map();
  rows.forEach((r) => {
    const phone = numberOf(r);
    if (/^\d{10,15}$/.test(phone) && !stopped.has(phone) && !seen.has(phone)) seen.set(phone, { ...r, phone });
  });
  return [...seen.values()];
}

function messageFor(c, r, mediaUrl) {
  const params = JSON.parse(c.params || '{}');
  const vars = [...new Set([...String(c.body_text || '').matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]))].sort((a, b) => a - b || 0); // {{1}}, {{2}}… are matched by position
  const components = [];
  if (c.header_type !== 'none') components.push({ type: 'header', parameters: [{ type: c.header_type, [c.header_type]: { link: mediaUrl } }] });
  if (vars.length) {
    components.push({
      type: 'body',
      parameters: vars.map((v) => ({
        type: 'text',
        ...(/^\d+$/.test(v) ? {} : { parameter_name: v }),
        // WhatsApp rejects line breaks and empty values in variables
        text: renderTemplate(params[v] || '', { name: r.name || 'there' }).replace(/\s+/g, ' ').trim() || '-',
      })),
    });
  }
  return { messaging_product: 'whatsapp', to: r.phone, type: 'template', template: { name: c.template_name, language: { code: c.template_language }, components } };
}

let busy = false;
async function processWhatsAppCampaigns() {
  if (busy) return;
  busy = true;
  try {
    // interrupted by a restart: may already have gone out, so do not send twice
    await query("UPDATE whatsapp_campaign_recipients SET status = 'failed', error = 'Interrupted while sending' WHERE status = 'sending'");
    const list = await query("SELECT * FROM whatsapp_campaigns WHERE status = 'sending' ORDER BY id");
    if (!list.length) return;
    const s = await getSettings(true);
    if (!ready(s)) return;
    const base = await publicBase();
    let budget = RATE_PER_MINUTE;
    for (const c of list) {
      if (budget <= 0) break;
      const rows = await query("SELECT * FROM whatsapp_campaign_recipients WHERE campaign_id = ? AND status = 'pending' ORDER BY id LIMIT ?", [c.id, budget]);
      let stop = false;
      for (const r of rows) {
        const cur = await one('SELECT status FROM whatsapp_campaigns WHERE id = ?', [c.id]);
        if (cur?.status !== 'sending') { stop = true; break; }
        // consent can be withdrawn after the campaign was started
        const allowed = await one('SELECT 1 ok FROM prospects p WHERE p.id = ? AND p.whatsapp_opt_in = 1 AND NOT EXISTS (SELECT 1 FROM whatsapp_opt_outs o WHERE o.phone = ?)', [r.prospect_id, r.phone]);
        if (!allowed) {
          await query("UPDATE whatsapp_campaign_recipients SET status = 'skipped', error = 'No longer opted in' WHERE id = ?", [r.id]);
          continue;
        }
        budget -= 1;
        await query("UPDATE whatsapp_campaign_recipients SET status = 'sending' WHERE id = ?", [r.id]);
        try {
          const out = await graph('post', `${s.whatsapp_phone_id}/messages`, messageFor(c, r, c.media_url && publicMediaUrl(base, c.media_url)), s.whatsapp_token);
          await query("UPDATE whatsapp_campaign_recipients SET status = 'sent', message_id = ?, sent_at = NOW(), error = NULL WHERE id = ?", [out.messages?.[0]?.id || null, r.id]);
          await query("UPDATE prospects SET status = 'contacted' WHERE id = ? AND status = 'new'", [r.prospect_id]);
        } catch (e) {
          // token, permission, rate-limit, billing and template problems affect everyone: pause instead of failing the whole list
          const global = [4, 10, 190, 200, 80007, 130429, 131031, 131042, 131048, 132000, 132001, 132007, 132012, 132015, 132016, 368].includes(e.graphCode);
          await query('UPDATE whatsapp_campaign_recipients SET status = ?, error = ? WHERE id = ?', [global ? 'pending' : 'failed', String(e.message).slice(0, 500), r.id]);
          if (global) {
            await query("UPDATE whatsapp_campaigns SET status = 'paused', last_error = ? WHERE id = ?", [String(e.message).slice(0, 500), c.id]);
            stop = true;
            break;
          }
        }
      }
      if (stop) continue;
      const left = await one("SELECT COUNT(*) n FROM whatsapp_campaign_recipients WHERE campaign_id = ? AND status IN ('pending','sending')", [c.id]);
      if (!Number(left.n)) await query("UPDATE whatsapp_campaigns SET status = 'sent', completed_at = NOW() WHERE id = ? AND status = 'sending'", [c.id]);
    }
  } finally {
    busy = false;
  }
}

// ---------------------------------------------------------------------------- webhook
function validSignature(rawBody, header, secret) {
  if (!secret || !rawBody || typeof header !== 'string') return false;
  const expected = Buffer.from(`sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`);
  const given = Buffer.from(header);
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

async function optOut(phone, reason) {
  await query('INSERT IGNORE INTO whatsapp_opt_outs (phone, reason) VALUES (?, ?)', [phone, reason]);
}

const STOP = /^\s*(stop|stop promotions|unsubscribe|opt[ -]?out|band karo|cancel)\s*[.!]*\s*$/i;

async function handleWebhook(body) {
  for (const entry of body?.entry || []) {
    for (const change of entry.changes || []) {
      const v = change.value || {};
      for (const m of v.messages || []) {
        const text = m.text?.body || m.button?.text || m.interactive?.button_reply?.title || '';
        if (STOP.test(text)) await optOut(String(m.from).replace(/\D/g, ''), `Replied "${text.trim().slice(0, 100)}"`);
      }
      for (const st of v.statuses || []) {
        if (st.status === 'failed') await query("UPDATE whatsapp_campaign_recipients SET status = 'failed', error = ? WHERE message_id = ?", [String(st.errors?.[0]?.title || 'Not delivered').slice(0, 500), st.id]);
        // updates can arrive out of order: never go back from read to delivered
        else if (st.status === 'delivered') await query("UPDATE whatsapp_campaign_recipients SET status = 'delivered' WHERE message_id = ? AND status = 'sent'", [st.id]);
        else if (st.status === 'read') await query("UPDATE whatsapp_campaign_recipients SET status = 'read' WHERE message_id = ? AND status IN ('sent','delivered')", [st.id]);
      }
    }
  }
}

module.exports = { listTemplates, buildRecipients, messageFor, processWhatsAppCampaigns, validSignature, handleWebhook, optOut, numberOf };
