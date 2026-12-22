/**
 * Public meeting lookup for guests (no account). Only meetings the host made
 * public reveal their details and the ICE servers; internal ones just say so.
 */
const express = require('express');
const rateLimit = require('express-rate-limit');
const { one } = require('../config/db');
const { asyncHandler, HttpError } = require('../middleware/error');
const rt = require('../services/realtime');
const { iceServers } = require('./teams');

const router = express.Router();
const limiter = rateLimit({ windowMs: 5 * 60 * 1000, max: 120, standardHeaders: true, legacyHeaders: false });

router.get(
  '/:code',
  limiter,
  asyncHandler(async (req, res) => {
    const m = await one(
      `SELECT mt.id, mt.code, mt.title, mt.description, mt.scheduled_at, mt.duration_min, mt.status, mt.is_public, mt.host_id, u.name AS host_name
       FROM meetings mt LEFT JOIN users u ON u.id = mt.host_id WHERE mt.code = ?`,
      [String(req.params.code || '').toLowerCase()]
    );
    if (!m) throw new HttpError(404, 'Meeting not found. Check the link or code.');
    if (!m.is_public) return res.json({ code: m.code, is_public: 0 });
    const { id, ...info } = m;
    res.json({ ...info, in_call: rt.meetingCounts()[id] || 0, iceServers: await iceServers() });
  })
);

module.exports = router;
