/** Connecting the Meta WhatsApp Cloud API. Facebook Login returns through routes/social.js. */
const express = require('express');
const jwt = require('jsonwebtoken');
const { SECRET, authenticate, authorize } = require('../middleware/auth');
const { asyncHandler, HttpError } = require('../middleware/error');
const { getSettings } = require('../utils/settings');
const W = require('../services/whatsappConnect');

const router = express.Router();
router.use(authenticate, authorize());

router.get('/status', asyncHandler(async (req, res) => res.json(await W.status(req.user.id))));

router.post('/connect', asyncHandler(async (req, res) => {
  const s = await getSettings(true);
  if (!s.meta_app_id || !s.meta_app_secret) throw new HttpError(400, 'Save the Meta app ID and app secret under Facebook & Instagram first');
  const state = jwt.sign({ uid: req.user.id, purpose: 'whatsapp-connect' }, SECRET(), { expiresIn: '15m' });
  res.json({ url: await W.loginLink(state) });
}));

router.post('/connect-token', asyncHandler(async (req, res) => {
  const token = String(req.body.token || '').trim();
  if (!token) throw new HttpError(400, 'Paste an access token');
  res.json(await W.begin(token, req.user.id));
}));

router.post('/choose', asyncHandler(async (req, res) => res.json(await W.choose(req.user.id, req.body.phone_id, String(req.body.pin || '')))));

router.post('/disconnect', asyncHandler(async (req, res) => {
  await W.disconnect();
  res.json({ message: 'WhatsApp disconnected' });
}));

module.exports = router;
