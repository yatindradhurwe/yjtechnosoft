/** Prospect finder, saved prospects, WhatsApp campaigns and the WhatsApp webhook. */
const express = require('express');
const crypto = require('crypto');
const { query, one } = require('../config/db');
const { authenticate, authorize } = require('../middleware/auth');
const { asyncHandler, HttpError } = require('../middleware/error');
const { getSettings } = require('../utils/settings');
const P = require('../services/prospects');
const W = require('../services/whatsappCampaigns');
const C = require('../services/campaigns');
const { sendSMS, normalisePhone, smtpReady } = require('../services/notify');
const { renderTemplate } = require('../utils/helpers');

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
  const saved = new Map(ids.length ? (await query('SELECT id, place_id, email, phone, whatsapp FROM prospects WHERE place_id IN (?)', [ids])).map((r) => [r.place_id, r]) : []);
  res.json({ ...out, places: out.places.map((p) => ({ ...p, prospect: saved.get(p.place_id) || null })) });
}));

/** Contact details on a business's own website, for showing in the results. Nothing is saved. */
router.post('/website-contacts', asyncHandler(async (req, res) => {
  if (!req.body.website) throw new HttpError(400, 'No website');
  try {
    const { email, phone, whatsapp } = await P.websiteContacts(String(req.body.website));
    res.json({ email, phone, whatsapp });
  } catch (e) {
    res.json({ error: e.message });
  }
}));

/** Save one search result using the contact details on the business's own website */
router.post('/from-website', asyncHandler(async (req, res) => {
  const { place_id, website, category } = req.body;
  if (!website) throw new HttpError(400, 'No website');
  const existing = place_id && (await one('SELECT id, email, phone, whatsapp FROM prospects WHERE place_id = ?', [place_id]));
  if (existing) return res.json({ saved: true, message: 'Already saved', prospect: existing });
  let c;
  try {
    c = await P.websiteContacts(String(website));
  } catch (e) {
    return res.json({ saved: false, message: `Could not read the website (${e.message})` });
  }
  if (!c.email && !c.phone && !c.whatsapp) return res.json({ saved: false, message: 'No contact details on the website' });
  const { insertId } = await query('INSERT INTO prospects SET ?', [{ ...c, place_id: place_id || null, category: String(category || '').slice(0, 120) || null, source: 'website', created_by: req.user.id }]);
  return res.status(201).json({ saved: true, message: 'Saved', prospect: { id: insertId, email: c.email, phone: c.phone, whatsapp: c.whatsapp } });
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

// ------------------------------------------------------------------ direct email / SMS
router.get('/channels', asyncHandler(async (req, res) => {
  const s = await getSettings(true);
  res.json({ email: smtpReady(s), sms: !!s.sms_provider && s.sms_provider !== 'none' });
}));

const SMS_MAX = 100;
// SMS cannot reach landlines
const mobileOf = (p) => [p.whatsapp, p.phone].map((x) => normalisePhone(x)).find((n) => (n.startsWith('91') ? /^91[6-9]\d{9}$/ : /^\d{11,15}$/).test(n));

router.post('/message', asyncHandler(async (req, res) => {
  const { channel } = req.body;
  const message = String(req.body.message || '').trim();
  const ids = [...new Set((Array.isArray(req.body.ids) ? req.body.ids : []).map(Number).filter(Boolean))];
  // an empty list would mean "every prospect" to the campaign audience
  if (!ids.length) throw new HttpError(400, 'Nobody selected');
  if (!message) throw new HttpError(400, 'Write a message');
  const s = await getSettings(true);

  if (channel === 'email') {
    const subject = String(req.body.subject || '').trim().slice(0, 200);
    if (!subject) throw new HttpError(400, 'Write a subject');
    if (!smtpReady(s)) throw new HttpError(400, 'Email (SMTP) is not set up in Settings › Integrations');
    // sent as a campaign, which adds the unsubscribe link, skips unsubscribed people and limits the speed
    const body = message.split(/\n{2,}/).map((x) => `<p>${C.escapeHtml(x).replace(/\n/g, '<br>')}</p>`).join('');
    const campaign = { name: `Direct: ${subject}`.slice(0, 200), subject, body, format: 'layout', audience: JSON.stringify({ sources: ['prospects'], prospect_ids: ids }), status: 'draft', created_by: req.user.id };
    const { insertId } = await query('INSERT INTO email_campaigns SET ?', [campaign]);
    const count = await C.launchCampaign({ ...campaign, id: insertId });
    if (!count) {
      await query('DELETE FROM email_campaigns WHERE id = ?', [insertId]);
      throw new HttpError(400, 'Nobody to email: no address, unsubscribed, or marked not interested');
    }
    return res.json({ message: `Sending email to ${count} business(es)`, campaign_id: insertId });
  }

  if (channel !== 'sms') throw new HttpError(400, 'Invalid channel');
  if (!s.sms_provider || s.sms_provider === 'none') throw new HttpError(400, 'Set up an SMS provider in Settings › Integrations first');
  if (ids.length > SMS_MAX) throw new HttpError(400, `Send to at most ${SMS_MAX} businesses at a time`);
  const stopped = new Set((await query('SELECT phone FROM whatsapp_opt_outs')).map((r) => r.phone));
  const people = new Map();
  (await query("SELECT id, name, phone, whatsapp FROM prospects WHERE id IN (?) AND status <> 'not_interested'", [ids])).forEach((p) => {
    const phone = mobileOf(p);
    if (phone && !stopped.has(phone) && !people.has(phone)) people.set(phone, p);
  });
  if (!people.size) throw new HttpError(400, 'Nobody to text: no mobile number, asked to stop, or marked not interested');
  const queue = [...people];
  const sent = [];
  let error;
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let x = queue.shift(); x; x = queue.shift()) {
      const [phone, p] = x;
      const r = await sendSMS({ to: `+${phone}`, message: renderTemplate(message, { company: p.name, company_name: s.company_name }), refType: 'prospect', refId: p.id, userId: req.user.id });
      if (r.ok) sent.push(p.id); else error = r.error;
    }
  }));
  if (!sent.length) throw new HttpError(400, `SMS failed: ${error}`);
  await query("UPDATE prospects SET status = 'contacted' WHERE id IN (?) AND status = 'new'", [sent]);
  return res.json({ message: `SMS sent to ${sent.length} of ${people.size}${error ? `. Last error: ${error}` : ''}` });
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
