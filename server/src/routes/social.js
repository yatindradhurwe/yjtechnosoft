/** Facebook / Instagram: connected accounts, posts, media upload and the login callback. */
const express = require('express');
const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const { query, one, transaction } = require('../config/db');
const { SECRET, authenticate, authorize } = require('../middleware/auth');
const { asyncHandler, HttpError } = require('../middleware/error');
const { makeUploader, fileUrl, UPLOAD_ROOT } = require('../middleware/upload');
const { getSettings } = require('../utils/settings');
const S = require('../services/social');
const W = require('../services/whatsappConnect');

const router = express.Router();
router.use(authenticate, authorize('accounts'));
const adminOnly = authorize();
const kick = () => setImmediate(() => S.processSocialPosts().catch((e) => console.error('[social]', e.message)));
const parse = (p) => ({ ...p, media: JSON.parse(p.media || '[]') });

// ------------------------------------------------------------------ accounts
router.get('/accounts', asyncHandler(async (req, res) => {
  const s = await getSettings(true);
  const data = await query('SELECT id, platform, name, picture, status, last_error, created_at FROM social_accounts ORDER BY platform, name');
  res.json({ data, app_ready: !!(s.meta_app_id && s.meta_app_secret), callback_url: `${await S.publicBase()}/api/public/social/callback` });
}));

router.post('/connect', adminOnly, asyncHandler(async (req, res) => {
  const s = await getSettings(true);
  if (!s.meta_app_id || !s.meta_app_secret) throw new HttpError(400, 'Add the Meta app ID and app secret in Settings › Integrations › Facebook & Instagram first');
  // "uid", not "id": this token must never work as a login token
  const state = jwt.sign({ uid: req.user.id, purpose: 'social-connect' }, SECRET(), { expiresIn: '15m' });
  res.json({ url: await S.loginUrl(state) });
}));

router.post('/connect-token', adminOnly, asyncHandler(async (req, res) => {
  const token = String(req.body.token || '').trim();
  if (!token) throw new HttpError(400, 'Paste an access token');
  let count;
  try {
    count = await S.importAccounts(token, req.user.id);
  } catch (e) {
    throw new HttpError(400, `Facebook: ${e.message}`);
  }
  if (!count) throw new HttpError(400, 'This token does not give access to any Facebook Page');
  res.json({ message: `${count} account(s) connected` });
}));

router.delete('/accounts/:id', adminOnly, asyncHandler(async (req, res) => {
  await query('DELETE FROM social_accounts WHERE id = ?', [req.params.id]);
  res.json({ message: 'Account disconnected' });
}));

// ------------------------------------------------------------------ media
const uploader = makeUploader('social', { maxMb: 60, allow: ['.jpg', '.jpeg', '.mp4', '.mov'] });
router.post('/media', uploader.single('file'), asyncHandler(async (req, res) => {
  if (!req.file) throw new HttpError(400, 'No file uploaded');
  const head = Buffer.alloc(12);
  const fh = await fs.promises.open(req.file.path);
  await fh.read(head, 0, 12, 0);
  await fh.close();
  const video = /\.(mp4|mov)$/i.test(req.file.filename);
  const ok = video ? ['ftyp', 'moov', 'mdat', 'wide', 'free'].includes(head.toString('latin1', 4, 8)) : head[0] === 0xff && head[1] === 0xd8;
  if (!ok) {
    await fs.promises.unlink(req.file.path);
    throw new HttpError(400, video ? 'This is not a valid MP4 or MOV video' : 'This is not a valid JPEG image');
  }
  res.json({ url: fileUrl('social', req.file), type: video ? 'video' : 'image' });
}));

async function removeUnusedMedia(media) {
  for (const m of media) {
    if (!/^\/uploads\/social\/[\w.-]+$/.test(m.url)) continue;
    const like = `%${m.url}%`;
    const used = await one('SELECT 1 FROM social_posts WHERE media LIKE ? UNION SELECT 1 FROM whatsapp_campaigns WHERE media_url LIKE ? UNION SELECT 1 FROM email_campaigns WHERE body LIKE ? LIMIT 1', [like, like, like]);
    if (!used) await fs.promises.unlink(path.join(UPLOAD_ROOT, 'social', path.basename(m.url))).catch(() => {});
  }
}

// ------------------------------------------------------------------ posts
async function getPost(id) {
  const p = await one('SELECT * FROM social_posts WHERE id = ?', [id]);
  if (!p) throw new HttpError(404, 'Post not found');
  return parse(p);
}

async function readBody(body) {
  const action = ['draft', 'schedule', 'publish'].includes(body.action) ? body.action : 'draft';
  const media = (Array.isArray(body.media) ? body.media : []).map((m) => ({ url: String(m.url || ''), type: m.type === 'video' ? 'video' : 'image' }));
  if (media.some((m) => !/^\/uploads\/social\/[\w.-]+$/.test(m.url))) throw new HttpError(400, 'Upload the photo or video first');
  const link = String(body.link || '').trim() || null;
  if (link && !/^https?:\/\/\S+$/i.test(link)) throw new HttpError(400, 'The link must start with http:// or https://');
  const data = { caption: String(body.caption || '').trim() || null, link, media };
  const ids = [...new Set((body.account_ids || []).map(Number).filter(Boolean))];
  const accounts = ids.length ? await query('SELECT id, platform, name FROM social_accounts WHERE id IN (?)', [ids]) : [];
  let when = null;
  if (action !== 'draft') {
    if (!accounts.length) throw new HttpError(400, 'Choose at least one account');
    const problem = S.validatePost(data, accounts.map((a) => a.platform));
    if (problem) throw new HttpError(400, problem);
    when = action === 'publish' ? new Date() : new Date(body.scheduled_at || '');
    // MySQL rounds fractions up, which would make "now" a moment in the future
    when.setMilliseconds(0);
    if (Number.isNaN(when.getTime())) throw new HttpError(400, 'Choose a date and time');
    if (action === 'schedule' && when <= new Date()) throw new HttpError(400, 'The scheduled time has already passed');
  }
  return { row: { caption: data.caption, link, media: JSON.stringify(media), status: action === 'draft' ? 'draft' : 'scheduled', scheduled_at: when }, accounts, action };
}

const saveTargets = (q, postId, accounts) => accounts.length && q('INSERT INTO social_post_targets (post_id, account_id, platform, account_name) VALUES ?', [accounts.map((a) => [postId, a.id, a.platform, a.name])]);
const MESSAGES = { draft: 'Draft saved', schedule: 'Post scheduled', publish: 'Publishing now. Videos can take a few minutes.' };

router.get('/posts', asyncHandler(async (req, res) => {
  const posts = await query('SELECT * FROM social_posts ORDER BY COALESCE(scheduled_at, created_at) DESC, id DESC LIMIT 100');
  const targets = posts.length ? await query('SELECT id, post_id, account_id, platform, account_name, status, permalink, error FROM social_post_targets WHERE post_id IN (?)', [posts.map((p) => p.id)]) : [];
  res.json({ data: posts.map((p) => ({ ...parse(p), targets: targets.filter((t) => t.post_id === p.id) })) });
}));

router.post('/posts', asyncHandler(async (req, res) => {
  const { row, accounts, action } = await readBody(req.body);
  const id = await transaction(async (q) => {
    const r = await q('INSERT INTO social_posts SET ?', [{ ...row, created_by: req.user.id }]);
    await saveTargets(q, r.insertId, accounts);
    return r.insertId;
  });
  if (action === 'publish') kick();
  res.status(201).json({ id, message: MESSAGES[action] });
}));

router.put('/posts/:id', asyncHandler(async (req, res) => {
  const { row, accounts, action } = await readBody(req.body);
  await transaction(async (q) => {
    // the status check is part of the update, so an edit cannot race with the publisher
    const r = await q("UPDATE social_posts SET ? WHERE id = ? AND status IN ('draft','scheduled')", [row, req.params.id]);
    if (!r.affectedRows) throw new HttpError(400, 'Only a draft or scheduled post can be edited');
    await q('DELETE FROM social_post_targets WHERE post_id = ?', [req.params.id]);
    await saveTargets(q, Number(req.params.id), accounts);
  });
  if (action === 'publish') kick();
  res.json({ id: Number(req.params.id), message: MESSAGES[action] });
}));

router.post('/posts/:id/retry', asyncHandler(async (req, res) => {
  const p = await getPost(req.params.id);
  if (!['failed', 'partial'].includes(p.status)) throw new HttpError(400, 'Nothing to retry');
  await query("UPDATE social_post_targets SET status = 'pending', error = NULL WHERE post_id = ? AND status = 'failed'", [p.id]);
  await query("UPDATE social_posts SET status = 'scheduled', scheduled_at = NOW() WHERE id = ?", [p.id]);
  kick();
  res.json({ message: 'Trying again' });
}));

router.delete('/posts/:id', asyncHandler(async (req, res) => {
  const p = await getPost(req.params.id);
  const r = await query("DELETE FROM social_posts WHERE id = ? AND status <> 'publishing'", [p.id]);
  if (!r.affectedRows) throw new HttpError(400, 'This post is being published right now');
  await removeUnusedMedia(p.media);
  res.json({ message: 'Post removed from this list' });
}));

/** Turn a post into an email campaign draft addressed to saved prospects */
router.post('/posts/:id/email', asyncHandler(async (req, res) => {
  const p = await getPost(req.params.id);
  const { escapeHtml: e } = require('../services/campaigns');
  const base = await S.publicBase();
  const link = p.link || (await getSettings()).site_url || base;
  const button = (href, label) => `<p style="text-align:center"><a href="${e(href)}" style="display:inline-block;background:#1d6fb8;color:#ffffff;padding:12px 24px;border-radius:8px;text-decoration:none">${label}</a></p>`;
  const media = p.media.map((m) => (m.type === 'video'
    ? button(S.publicMediaUrl(base, m.url), '▶ Watch the video')
    : `<p><a href="${e(link)}"><img src="${e(S.publicMediaUrl(base, m.url))}" alt="" style="width:100%;max-width:544px;border-radius:8px"></a></p>`)).join('');
  // hashtags mean nothing in an email
  const text = (p.caption || '').replace(/(^|\s)#[\p{L}\p{N}_]+/gu, '$1').trim();
  const first = text.split('\n')[0].slice(0, 90) || 'News from {{company_name}}';
  const body = `<p>Hello,</p>${media}${text.split(/\n{2,}/).filter(Boolean).map((x) => `<p>${e(x).replace(/\n/g, '<br>')}</p>`).join('')}${button(link, 'Learn more')}<p>Regards,<br>Team {{company_name}}</p>`;
  // HTML format would lose the company layout, so the body goes into the normal layout
  const r = await query('INSERT INTO email_campaigns SET ?', [{ name: `Post: ${first}`.slice(0, 200), subject: first, body, format: 'layout', audience: JSON.stringify({ sources: ['prospects'] }), status: 'draft', created_by: req.user.id }]);
  res.status(201).json({ id: r.insertId });
}));

// ================================================================== public: return from Facebook
const publicRouter = express.Router();
publicRouter.get('/callback', asyncHandler(async (req, res) => {
  const s = await getSettings();
  let state;
  try {
    state = jwt.verify(String(req.query.state || ''), SECRET());
  } catch { /* handled below */ }
  // WhatsApp shares this address, so the Meta app needs only one redirect URI
  const whatsapp = state?.purpose === 'whatsapp-connect';
  const page = whatsapp ? '/admin/settings?tab=integrations&' : '/admin/social?';
  const back = (params) => res.redirect(`${(process.env.APP_URL || s.site_url || '').replace(/\/+$/, '')}${page}${new URLSearchParams(params)}`);
  if (!whatsapp && state?.purpose !== 'social-connect') return back({ error: 'The connection request expired. Please try again.' });
  const admin = await one("SELECT id FROM users WHERE id = ? AND role = 'admin' AND status = 'active'", [state.uid]);
  if (!admin) return back({ error: 'Only an admin can connect accounts.' });
  if (!req.query.code) return back({ error: String(req.query.error_message || req.query.error_description || 'Facebook access was not granted.').slice(0, 300) });
  try {
    if (whatsapp) {
      const out = await W.begin(await S.tokenFromCode(String(req.query.code)), state.uid);
      return back(out.numbers ? { wa: 'choose' } : { wa: 'connected', ...(out.warning ? { warning: out.warning.slice(0, 500) } : {}) });
    }
    const count = await S.importAccounts(await S.tokenFromCode(String(req.query.code)), state.uid);
    return back(count ? { connected: count } : { error: 'No Facebook Page was shared. Connect again and select your Page and Instagram account.' });
  } catch (e) {
    return back({ error: `Facebook: ${e.message}`.slice(0, 300) });
  }
}));

module.exports = { router, publicRouter };
