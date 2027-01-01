/**
 * Facebook Page and Instagram publishing through Meta's Graph API.
 * Accounts are connected with Facebook Login (or a pasted token); posts are published
 * immediately or at their scheduled time by processSocialPosts(), run every minute from cron.js.
 */
const axios = require('axios');
const { query, one } = require('../config/db');
const { getSettings } = require('../utils/settings');
const { notifyRoles } = require('./push');

const VERSION = 'v27.0';
const GRAPH = `https://graph.facebook.com/${VERSION}`;
// business_management is left out: Meta rejects the login when the app does not have that permission
const SCOPES = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts', 'instagram_basic', 'instagram_content_publish'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clip = (v) => String(v || '').slice(0, 500);

async function publicBase() {
  const s = await getSettings();
  return (s.api_public_url || process.env.API_URL || s.site_url || '').replace(/\/+$/, '');
}

/** Uploads are only reachable from outside under /api/uploads */
const publicMediaUrl = (base, url) => (/^https?:/i.test(url) ? url : `${base}${url.startsWith('/api/') ? '' : '/api'}${url}`);

async function graph(method, path, params, token) {
  try {
    const { data } = await axios({
      method, url: `${GRAPH}/${path}`, timeout: 120000,
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      ...(method === 'get' ? { params } : { data: params }),
    });
    return data;
  } catch (e) {
    const g = e.response?.data?.error;
    const err = new Error(g ? g.error_user_msg || g.message : e.message);
    err.graphCode = g?.code;
    throw err;
  }
}

// ---------------------------------------------------------------------------- connecting
const redirectUri = async () => `${await publicBase()}/api/public/social/callback`;

async function loginUrl(state, { scopes = SCOPES, configId } = {}) {
  const s = await getSettings(true);
  const config = scopes === SCOPES ? s.meta_login_config_id : configId;
  const u = new URL(`https://www.facebook.com/${VERSION}/dialog/oauth`);
  u.search = new URLSearchParams({
    client_id: s.meta_app_id, redirect_uri: await redirectUri(), state, response_type: 'code',
    // "Facebook Login for Business" apps choose permissions in a saved configuration
    ...(config ? { config_id: config } : { scope: scopes.join(',') }),
  });
  return u.toString();
}

async function tokenFromCode(code) {
  const s = await getSettings(true);
  const r = await graph('get', 'oauth/access_token', { client_id: s.meta_app_id, client_secret: s.meta_app_secret, redirect_uri: await redirectUri(), code });
  return r.access_token;
}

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

/** Permissions, expiry and granted accounts. Null when the token belongs to another Meta app. */
async function inspect(token) {
  const s = await getSettings(true);
  if (!s.meta_app_id || !s.meta_app_secret) return null;
  try {
    const { data } = await graph('get', 'debug_token', { input_token: token }, `${s.meta_app_id}|${s.meta_app_secret}`);
    return data?.is_valid ? data : null;
  } catch {
    return null;
  }
}

const PAGE_FIELDS = 'id,name,access_token,picture{url},instagram_business_account{id,username,profile_picture_url}';

/** me/accounts can leave out Pages owned by a business portfolio, so granted and portfolio Pages are looked up too */
async function findPages(token, info) {
  const pages = new Map((await all('me/accounts', { fields: PAGE_FIELDS }, token)).map((p) => [p.id, p]));
  const problems = [];
  const ids = new Set((info?.granular_scopes || []).filter((g) => g.scope.startsWith('pages_')).flatMap((g) => g.target_ids || []));
  if (!pages.size && !ids.size && info?.scopes?.includes('business_management')) {
    try {
      for (const b of await all('me/businesses', { fields: 'id' }, token)) {
        for (const edge of ['owned_pages', 'client_pages']) {
          try {
            (await all(`${b.id}/${edge}`, { fields: 'id' }, token)).forEach((p) => ids.add(p.id));
          } catch (e) { problems.push(e.message); }
        }
      }
    } catch (e) { problems.push(e.message); }
  }
  for (const id of ids) {
    if (pages.get(id)?.access_token) continue;
    try {
      pages.set(id, await graph('get', id, { fields: PAGE_FIELDS }, token));
    } catch (e) { problems.push(e.message); }
  }
  return { pages: [...pages.values()], problems };
}

/** Says what to change in Facebook when no Page could be connected */
function noPagesReason(info, pages, problems, configId) {
  const missing = info?.scopes ? SCOPES.filter((x) => x.startsWith('pages_') && !info.scopes.includes(x)) : [];
  if (missing.length) {
    return `Facebook did not grant ${missing.join(', ')}. ${configId
      ? `Login configuration ${configId} does not include them. Clear "Login configuration ID" in Settings > Integrations > Facebook & Instagram, save, then connect again.`
      : 'Add them to the Meta app under Use cases, then connect again and allow every permission.'}`;
  }
  if (pages.length) return `Facebook shared ${pages.map((p) => p.name).join(', ')} without permission to post. Your Facebook profile needs full control of the Page.`;
  if (problems.length) return `The Page could not be opened: ${problems[0]}`;
  return 'No Facebook Page was shared. Connect again, choose "Edit settings" (or "Edit access") in the Facebook window and tick your Page, its business portfolio and the Instagram account. Your Facebook profile must have full control of the Page.';
}

/** Page tokens made from a long-lived user token have no expiry date. Returns { count, reason }. */
async function importAccounts(userToken, userId) {
  const s = await getSettings(true);
  let token = userToken;
  if (s.meta_app_id && s.meta_app_secret) {
    token = (await graph('get', 'oauth/access_token', { grant_type: 'fb_exchange_token', client_id: s.meta_app_id, client_secret: s.meta_app_secret, fb_exchange_token: userToken })).access_token;
  }
  const info = await inspect(token);
  const { pages, problems } = await findPages(token, info);
  const accounts = [];
  for (const p of pages) {
    if (!p.access_token) continue;
    accounts.push(['facebook', p.id, p.name, p.picture?.data?.url || null, p.access_token, userId]);
    const ig = p.instagram_business_account;
    if (ig) accounts.push(['instagram', ig.id, ig.username, ig.profile_picture_url || null, p.access_token, userId]);
  }
  if (!accounts.length) {
    console.warn('[social] no Page to connect', JSON.stringify({ type: info?.type, scopes: info?.scopes, granular: info?.granular_scopes, pages: pages.length, problems }));
    return { count: 0, reason: noPagesReason(info, pages, problems, s.meta_login_config_id) };
  }
  await query(
    `INSERT INTO social_accounts (platform, external_id, name, picture, access_token, connected_by) VALUES ?
     ON DUPLICATE KEY UPDATE name = VALUES(name), picture = VALUES(picture), access_token = VALUES(access_token), connected_by = VALUES(connected_by), status = 'active', last_error = NULL`,
    [accounts]
  );
  return { count: accounts.length };
}

// ---------------------------------------------------------------------------- publishing
/** Returns a message when the post cannot go to these platforms, otherwise null */
function validatePost({ caption, link, media }, platforms) {
  const videos = media.filter((m) => m.type === 'video').length;
  if (videos && media.length > 1) return 'Use either one video or up to 10 photos in a post';
  if (media.length > 10) return 'A post can have at most 10 photos';
  if (!caption && !media.length && !link) return 'Write a caption or add a photo or video';
  if (platforms.includes('instagram')) {
    if (!media.length) return 'Instagram posts need a photo or video';
    if (fullText({ caption, link }).length > 2200) return 'Instagram captions can be at most 2,200 characters (including the link)';
    if ((caption || '').match(/#[\p{L}\p{N}_]+/gu)?.length > 30) return 'Instagram allows at most 30 hashtags';
  }
  return null;
}

const fullText = ({ caption, link }) => [caption, link].filter(Boolean).join('\n\n');

async function publishFacebook(account, post, urls) {
  const { external_id: page, access_token: token } = account;
  const text = fullText(post);
  let id;
  if (!urls.length) {
    id = (await graph('post', `${page}/feed`, { message: post.caption || '', ...(post.link ? { link: post.link } : {}) }, token)).id;
  } else if (post.media[0].type === 'video') {
    id = (await graph('post', `${page}/videos`, { file_url: urls[0], description: text }, token)).id;
  } else if (urls.length === 1) {
    const r = await graph('post', `${page}/photos`, { url: urls[0], caption: text }, token);
    id = r.post_id || r.id;
  } else {
    const photos = [];
    for (const url of urls) photos.push((await graph('post', `${page}/photos`, { url, published: false }, token)).id);
    id = (await graph('post', `${page}/feed`, { message: text, attached_media: photos.map((p) => ({ media_fbid: p })) }, token)).id;
  }
  return { id, permalink: `https://www.facebook.com/${id}` };
}

async function waitForContainer(id, token, { every = 5000, max = 10 * 60000 } = {}) {
  for (let waited = 0; waited <= max; waited += every) {
    const r = await graph('get', id, { fields: 'status_code,status' }, token);
    if (r.status_code === 'FINISHED') return;
    if (['ERROR', 'EXPIRED'].includes(r.status_code)) throw new Error(`Instagram could not process the media: ${r.status || r.status_code}`);
    await sleep(every);
  }
  throw new Error('Instagram took too long to process the media');
}

async function publishInstagram(account, post, urls) {
  const { external_id: ig, access_token: token } = account;
  const caption = fullText(post);
  const create = async (params) => (await graph('post', `${ig}/media`, params, token)).id;
  let container;
  if (post.media[0].type === 'video') {
    container = await create({ media_type: 'REELS', video_url: urls[0], caption, share_to_feed: true });
    await waitForContainer(container, token, { every: 20000 });
  } else {
    if (urls.length === 1) container = await create({ image_url: urls[0], caption });
    else {
      const children = [];
      for (const image_url of urls) children.push(await create({ image_url, is_carousel_item: true }));
      for (const c of children) await waitForContainer(c, token);
      container = await create({ media_type: 'CAROUSEL', children: children.join(','), caption });
    }
    await waitForContainer(container, token);
  }
  const { id } = await graph('post', `${ig}/media_publish`, { creation_id: container }, token);
  // the post is live at this point: a failed permalink lookup must not mark it as failed
  const r = await graph('get', id, { fields: 'permalink' }, token).catch(() => ({}));
  return { id, permalink: r.permalink || null };
}

async function refreshPostStatus(postId) {
  const rows = await query('SELECT status FROM social_post_targets WHERE post_id = ?', [postId]);
  if (rows.some((r) => ['pending', 'publishing'].includes(r.status))) return;
  const ok = rows.filter((r) => r.status === 'published').length;
  const status = ok === rows.length ? 'published' : ok ? 'partial' : 'failed';
  await query('UPDATE social_posts SET status = ?, published_at = IF(?, COALESCE(published_at, NOW()), NULL) WHERE id = ?', [status, ok, postId]);
  if (status !== 'published') {
    await notifyRoles(['accounts'], { title: '⚠️ Social post not fully published', body: `${rows.length - ok} of ${rows.length} account(s) failed`, link: '/admin/social', type: 'social' }).catch(() => {});
  }
}

let busy = false;
async function processSocialPosts() {
  if (busy) return;
  busy = true;
  try {
    // Interrupted by a restart: it may already be live, so never repeat it automatically
    const stale = await query("SELECT id, post_id FROM social_post_targets WHERE status = 'publishing'");
    for (const t of stale) {
      await query("UPDATE social_post_targets SET status = 'failed', error = 'Interrupted while publishing. Check the account before you retry, the post may already be live.' WHERE id = ?", [t.id]);
      await refreshPostStatus(t.post_id);
    }
    const posts = await query("SELECT * FROM social_posts WHERE status IN ('scheduled','publishing') AND scheduled_at <= NOW() ORDER BY scheduled_at, id LIMIT 20");
    if (!posts.length) return;
    const base = await publicBase();
    for (const row of posts) {
      const claim = await query("UPDATE social_posts SET status = 'publishing' WHERE id = ? AND status IN ('scheduled','publishing')", [row.id]);
      if (!claim.affectedRows) continue;
      const post = { ...row, media: JSON.parse(row.media || '[]') };
      const urls = post.media.map((m) => publicMediaUrl(base, m.url));
      const targets = await query("SELECT * FROM social_post_targets WHERE post_id = ? AND status = 'pending'", [row.id]);
      for (const t of targets) {
        await query("UPDATE social_post_targets SET status = 'publishing', claimed_at = NOW() WHERE id = ?", [t.id]);
        const account = t.account_id && (await one('SELECT * FROM social_accounts WHERE id = ?', [t.account_id]));
        try {
          if (!account) throw new Error('This account is no longer connected');
          const r = await (t.platform === 'facebook' ? publishFacebook : publishInstagram)(account, post, urls);
          await query("UPDATE social_post_targets SET status = 'published', external_id = ?, permalink = ?, error = NULL, published_at = NOW() WHERE id = ?", [r.id, r.permalink, t.id]);
          if (account.status === 'error') await query("UPDATE social_accounts SET status = 'active', last_error = NULL WHERE id = ?", [account.id]);
        } catch (e) {
          await query("UPDATE social_post_targets SET status = 'failed', error = ? WHERE id = ?", [clip(e.message), t.id]);
          // 190 = token revoked or expired
          if (account && e.graphCode === 190) await query("UPDATE social_accounts SET status = 'error', last_error = ? WHERE id = ?", [clip(e.message), account.id]);
        }
      }
      await refreshPostStatus(row.id);
    }
  } finally {
    busy = false;
  }
}

module.exports = { all, inspect, GRAPH, graph, publicBase, publicMediaUrl, loginUrl, tokenFromCode, importAccounts, validatePost, processSocialPosts };
