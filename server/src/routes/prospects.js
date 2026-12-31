/** Prospect finder, saved prospects, WhatsApp campaigns and the WhatsApp webhook. */
const express = require('express');
const crypto = require('crypto');
const { query, one } = require('../config/db');
const { authenticate, authorize } = require('../middleware/auth');
const { asyncHandler, HttpError } = require('../middleware/error');
const { getSettings } = require('../utils/settings');
const P = require('../services/prospects');
const W = require('../services/whatsappCampaigns');

const router = express.Router();
router.use(authenticate, authorize('accounts'));
const STATUSES = ['new', 'contacted', 'interested', 'not_interested'];
const kick = () => setImmediate(() => W.processWhatsAppCampaigns().catch((e) => console.error('[whatsapp campaigns]', e.message)));

// ------------------------------------------------------------------ finding
router.post('/search', asyncHandler(async (req, res) => {
  const q = String(req.body.q || '').trim();
  if (q.length < 3) throw new HttpError(400, 'Type what to look for, e.g. "dentists in Indore"');
  const out = await P.searchPlaces({ q, pageToken: req.body.page_token });
  const ids = out.places.map((p) => p.place_id);
  const saved = new Set(ids.length ? (await query('SELECT place_id FROM prospects WHERE place_id IN (?)', [ids])).map((r) => r.place_id) : []);
  res.json({ ...out, places: out.places.map((p) => ({ ...p, saved: saved.has(p.place_id) })) });
}));

/** Save one search result using the contact details on the business's own website */
router.post('/from-website', asyncHandler(async (req, res) => {
  const { place_id, website, category } = req.body;
  if (!website) throw new HttpError(400, 'No website');
  if (place_id && (await one('SELECT 1 FROM prospects WHERE place_id = ?', [place_id]))) return res.json({ saved: true, message: 'Already saved' });
  let c;
  try {
    c = await P.readWebsite(String(website));
  } catch (e) {
    return res.json({ saved: false, message: `Could not read the website (${e.message})` });
  }
  if (!c.email && !c.phone && !c.whatsapp) return res.json({ saved: false, message: 'No contact details on the website' });
  await query('INSERT INTO prospects SET ?', [{ ...c, place_id: place_id || null, category: String(category || '').slice(0, 120) || null, source: 'website', created_by: req.user.id }]);
  return res.status(201).json({ saved: true, message: [c.email, c.whatsapp || c.phone].filter(Boolean).join(' · ') });
}));

// ------------------------------------------------------------------ saved prospects
async function fieldsFrom(b, before = {}) {
  const out = {};
  ['name', 'category', 'website', 'email', 'phone', 'whatsapp', 'notes', 'opt_in_note'].forEach((k) => b[k] !== undefined && (out[k] = String(b[k] || '').trim() || null));
  if (b.status !== undefined) {
    if (!STATUSES.includes(b.status)) throw new HttpError(400, 'Invalid status');
    out.status = b.status;
  }
  const now = { ...before, ...out };
  if (!now.name) throw new HttpError(400, 'Name is required');
  if (now.email && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(now.email)) throw new HttpError(400, 'Invalid email address');
  if (b.whatsapp_opt_in !== undefined) {
    out.whatsapp_opt_in = b.whatsapp_opt_in ? 1 : 0;
    if (out.whatsapp_opt_in) {
      if (!now.opt_in_note) throw new HttpError(400, 'Write how and when they agreed to get WhatsApp messages');
      const phone = W.numberOf(now);
      if (!phone) throw new HttpError(400, 'Add a WhatsApp number first');
      if (await one('SELECT 1 FROM whatsapp_opt_outs WHERE phone = ?', [phone])) throw new HttpError(400, 'This number replied STOP, so it cannot be opted in from here');
      if (!before.whatsapp_opt_in) out.opt_in_at = new Date();
    }
  }
  return out;
}

router.get('/', asyncHandler(async (req, res) => {
  const { q, status, has, page = 1 } = req.query;
  const where = ['1=1'];
  const params = [];
  if (q) { where.push('(name LIKE ? OR email LIKE ? OR phone LIKE ? OR category LIKE ?)'); params.push(...Array(4).fill(`%${q}%`)); }
  if (STATUSES.includes(status)) { where.push('status = ?'); params.push(status); }
  if (has === 'email') where.push("email <> ''");
  if (has === 'whatsapp') where.push('whatsapp_opt_in = 1');
  const w = where.join(' AND ');
  const limit = 50;
  const { total } = await one(`SELECT COUNT(*) total FROM prospects WHERE ${w}`, params);
  const data = await query(`SELECT * FROM prospects WHERE ${w} ORDER BY id DESC LIMIT ? OFFSET ?`, [...params, limit, (Math.max(1, Number(page) || 1) - 1) * limit]);
  res.json({ data, total, limit });
}));

router.post('/', asyncHandler(async (req, res) => {
  const r = await query('INSERT INTO prospects SET ?', [{ ...(await fieldsFrom(req.body)), source: 'manual', place_id: req.body.place_id || null, created_by: req.user.id }]);
  res.status(201).json({ id: r.insertId, message: 'Prospect saved' });
}));

router.put('/:id(\\d+)', asyncHandler(async (req, res) => {
  const before = await one('SELECT * FROM prospects WHERE id = ?', [req.params.id]);
  if (!before) throw new HttpError(404, 'Prospect not found');
  const data = await fieldsFrom(req.body, before);
  if (Object.keys(data).length) await query('UPDATE prospects SET ? WHERE id = ?', [data, before.id]);
  res.json({ message: 'Prospect saved' });
}));

router.post('/delete', asyncHandler(async (req, res) => {
  const ids = (req.body.ids || []).map(Number).filter(Boolean);
  if (!ids.length) throw new HttpError(400, 'Nothing selected');
  const r = await query('DELETE FROM prospects WHERE id IN (?)', [ids]);
  res.json({ message: `${r.affectedRows} prospect(s) deleted` });
}));

// ------------------------------------------------------------------ WhatsApp campaigns
router.get('/whatsapp/templates', asyncHandler(async (req, res) => res.json({ data: await W.listTemplates() })));

router.post('/whatsapp/audience', asyncHandler(async (req, res) => {
  const ids = (req.body.ids || []).map(Number).filter(Boolean);
  res.json({ total: (await W.buildRecipients(ids)).length, selected: ids.length });
}));

router.get('/whatsapp/campaigns', asyncHandler(async (req, res) => {
  const data = await query(`SELECT c.id, c.name, c.template_name, c.header_type, c.status, c.last_error, c.created_at,
      COUNT(r.id) total, COALESCE(SUM(r.status IN ('sent','delivered','read')),0) sent, COALESCE(SUM(r.status IN ('delivered','read')),0) delivered, COALESCE(SUM(r.status = 'read'),0) \`read\`,
      COALESCE(SUM(r.status = 'failed'),0) failed, MAX(IF(r.status = 'failed', r.error, NULL)) sample_error
    FROM whatsapp_campaigns c LEFT JOIN whatsapp_campaign_recipients r ON r.campaign_id = c.id GROUP BY c.id ORDER BY c.id DESC LIMIT 100`);
  res.json({ data });
}));

router.post('/whatsapp/campaigns', asyncHandler(async (req, res) => {
  const b = req.body;
  if (!b.name) throw new HttpError(400, 'Give the campaign a name');
  const t = (await W.listTemplates()).find((x) => x.name === b.template_name && x.language === b.template_language);
  if (!t?.supported) throw new HttpError(400, 'Choose an approved template');
  const params = Object.fromEntries(t.variables.map((v) => [v, String(b.params?.[v] || '').trim()]));
  if (Object.values(params).some((v) => !v)) throw new HttpError(400, 'Fill in every template variable');
  const media = t.header_type === 'none' ? null : String(b.media_url || '');
  if (media !== null && !(t.header_type === 'video' ? /^\/uploads\/social\/[\w.-]+\.mp4$/i : /^\/uploads\/social\/[\w.-]+\.jpe?g$/i).test(media)) {
    throw new HttpError(400, t.header_type === 'video' ? 'This template needs an MP4 video' : 'This template needs a photo');
  }
  const people = await W.buildRecipients((b.ids || []).map(Number).filter(Boolean));
  if (!people.length) throw new HttpError(400, 'None of these prospects has agreed to WhatsApp messages yet. Record their opt-in first.');
  const { insertId } = await query('INSERT INTO whatsapp_campaigns SET ?', [{
    name: String(b.name).slice(0, 200), template_name: t.name, template_language: t.language, header_type: t.header_type, media_url: media, body_text: t.body, params: JSON.stringify(params), status: 'paused', created_by: req.user.id,
  }]);
  await query('INSERT INTO whatsapp_campaign_recipients (campaign_id, prospect_id, phone, name) VALUES ?', [people.map((p) => [insertId, p.id, p.phone, p.name])]);
  // starts only once every recipient is stored
  await query("UPDATE whatsapp_campaigns SET status = 'sending' WHERE id = ?", [insertId]);
  kick();
  res.status(201).json({ id: insertId, message: `Sending to ${people.length} people` });
}));

router.post('/whatsapp/campaigns/:id/:action(pause|resume|cancel)', asyncHandler(async (req, res) => {
  const [to, from] = { pause: ['paused', ['sending']], resume: ['sending', ['paused']], cancel: ['cancelled', ['sending', 'paused']] }[req.params.action];
  const r = await query('UPDATE whatsapp_campaigns SET status = ?, last_error = NULL WHERE id = ? AND status IN (?)', [to, req.params.id, from]);
  if (!r.affectedRows) throw new HttpError(400, 'Not possible in the current state');
  if (to === 'sending') kick();
  res.json({ message: `Campaign ${to}` });
}));

// ================================================================== public: webhook called by Meta
const webhookRouter = express.Router();
webhookRouter.get('/', asyncHandler(async (req, res) => {
  const want = Buffer.from((await getSettings()).whatsapp_webhook_token || '');
  const got = Buffer.from(String(req.query['hub.verify_token'] || ''));
  if (!want.length || want.length !== got.length || !crypto.timingSafeEqual(want, got)) return res.sendStatus(403);
  return res.type('text/plain').send(String(req.query['hub.challenge'] || ''));
}));
webhookRouter.post('/', asyncHandler(async (req, res) => {
  if (!W.validSignature(req.rawBody, req.get('x-hub-signature-256'), (await getSettings()).meta_app_secret)) return res.sendStatus(403);
  await W.handleWebhook(req.body);
  return res.sendStatus(200);
}));

module.exports = { router, webhookRouter };
