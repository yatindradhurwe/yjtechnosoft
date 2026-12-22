/**
 * Realtime layer (socket.io): presence, chat events, typing indicators and
 * WebRTC signalling for video meetings.
 *
 * Every socket joins the room `u:<userId>`, so the REST routes can push chat
 * messages to all of a user's open tabs with emitToUsers().
 * A meeting is the room `meet:<meetingId>`; media flows peer to peer (mesh),
 * the server only relays offers, answers and ICE candidates.
 *
 * Public meetings also accept guests (no account): they connect with
 * auth.guest = { code, name } and may only use the meeting events of that code.
 * Recording and transcription state of a live meeting is kept in meetMeta.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const { query, one } = require('../config/db');
const { SECRET } = require('../middleware/auth');

let io = null;
const online = new Map(); // userId -> Set(socketId)
const meetPeers = new Map(); // meetingId -> Map(socketId -> { user, media })
const meetMeta = new Map(); // meetingId -> { recording: { id, by, socketId, since }, transcript: { lang, by, since } }

const UPLOAD_ROOT = path.join(__dirname, '..', '..', 'uploads');
const TRANSCRIPT_LANGS = ['en-IN', 'en-US', 'en-GB', 'hi-IN', 'gu-IN', 'mr-IN', 'ta-IN', 'te-IN', 'kn-IN', 'ml-IN', 'bn-IN', 'pa-IN'];

const USER_SQL = `SELECT u.id, u.name, u.role, u.status, COALESCE(u.avatar, e.photo) AS avatar
  FROM users u LEFT JOIN employees e ON e.id = u.employee_id WHERE u.id = ?`;

function emitToUsers(userIds, event, payload) {
  if (!io) return;
  [...new Set((userIds || []).map(Number))].forEach((id) => io.to(`u:${id}`).emit(event, payload));
}

const isOnline = (userId) => online.has(Number(userId));
const onlineUserIds = () => [...online.keys()];

async function channelMemberIds(channelId) {
  const rows = await query('SELECT user_id FROM chat_members WHERE channel_id = ?', [channelId]);
  return rows.map((r) => r.user_id);
}

function peersOf(meetingId) {
  if (!meetPeers.has(meetingId)) meetPeers.set(meetingId, new Map());
  return meetPeers.get(meetingId);
}

/** Number of people in each live meeting (for the meetings list) */
function meetingCounts() {
  const out = {};
  meetPeers.forEach((peers, id) => {
    const users = new Set([...peers.values()].map((p) => p.user.id));
    if (users.size) out[id] = users.size;
  });
  return out;
}

function metaOf(meetingId) {
  if (!meetMeta.has(meetingId)) meetMeta.set(meetingId, { recording: null, transcript: null });
  return meetMeta.get(meetingId);
}

/** Recording / transcription state as sent to clients */
function metaPublic(meetingId) {
  const m = meetMeta.get(meetingId) || {};
  return {
    recording: m.recording ? { by: m.recording.by, since: m.recording.since } : null,
    transcript: m.transcript ? { ...m.transcript } : null,
  };
}

function leaveMeeting(socket) {
  const m = socket.data.meeting;
  if (!m) return;
  socket.data.meeting = null;
  socket.leave(`meet:${m.id}`);
  const peers = peersOf(m.id);
  peers.delete(socket.id);
  socket.to(`meet:${m.id}`).emit('meet:peer-left', { socketId: socket.id });
  const meta = meetMeta.get(m.id);
  if (meta?.recording && meta.recording.socketId === socket.id) {
    // the person recording left: the recording stops (their browser uploads what it has)
    meta.recording = null;
    io.to(`meet:${m.id}`).emit('meet:recording', { on: false, by: socket.data.user.name });
  }
  if (!peers.size) {
    meetPeers.delete(m.id);
    meetMeta.delete(m.id);
    query("UPDATE meetings SET status = 'ended', ended_at = NOW() WHERE id = ? AND status = 'live'", [m.id]).catch(() => {});
  }
}

/** Takes a socket out of its meeting on the server side (removed, meeting ended, meeting made internal) */
function forceLeave(socketId, event, payload) {
  const target = io?.sockets.sockets.get(socketId);
  if (!target) return;
  target.emit(event, payload);
  leaveMeeting(target);
  if (target.data.user?.guest) setTimeout(() => target.disconnect(true), 500);
}

/** Removes every guest from a meeting (used when a public meeting is made internal) */
function kickGuests(meetingId, by = 'The host') {
  const peers = meetPeers.get(Number(meetingId));
  if (!peers) return;
  [...peers.entries()].filter(([, p]) => p.user.guest).forEach(([sid]) => forceLeave(sid, 'meet:removed', { by, reason: 'This meeting is now for team members only' }));
}

function attach(server) {
  io = new Server(server, {
    path: '/socket.io',
    cors: { origin: (process.env.CORS_ORIGIN || '*').split(',').map((s) => s.trim()), credentials: true },
    maxHttpBufferSize: 1e6,
  });

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token || socket.handshake.query?.token;
      const guest = socket.handshake.auth?.guest;
      if (!token && guest) {
        // guest of a public meeting: allowed into that one meeting only
        const code = String(guest.code || '');
        const name = String(guest.name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
        if (!name) return next(new Error('Enter your name to join'));
        const m = await one('SELECT id, is_public, status FROM meetings WHERE code = ?', [code]);
        if (!m || !m.is_public) return next(new Error('This meeting is not open to guests'));
        socket.data.user = { id: `g-${crypto.randomBytes(5).toString('hex')}`, name, role: 'guest', guest: true, avatar: null };
        socket.data.guestCode = code;
        return next();
      }
      const payload = jwt.verify(token || '', SECRET());
      if (payload.aud === 'mobile') {
        // mobile tokens are tied to a device session that can be revoked
        const s = await one('SELECT id FROM mobile_sessions WHERE id = ? AND revoked_at IS NULL', [payload.sid]).catch(() => null);
        if (!s) return next(new Error('unauthorized'));
      }
      const user = await one(USER_SQL, [payload.id]);
      if (!user || user.status !== 'active') return next(new Error('unauthorized'));
      delete user.status;
      socket.data.user = user;
      next();
    } catch (e) {
      next(new Error('unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    const user = socket.data.user;
    if (!user.guest) {
      socket.join(`u:${user.id}`);
      if (!online.has(user.id)) {
        online.set(user.id, new Set());
        io.emit('presence', { userId: user.id, online: true });
      }
      online.get(user.id).add(socket.id);
    }

    // ------------------------------------------------------------ chat
    socket.on('chat:typing', async ({ channelId, typing = true } = {}) => {
      const id = Number(channelId);
      if (!id || user.guest) return;
      try {
        const ids = await channelMemberIds(id);
        if (!ids.includes(user.id)) return;
        emitToUsers(ids.filter((u) => u !== user.id), 'chat:typing', { channelId: id, user: { id: user.id, name: user.name }, typing: !!typing });
      } catch (e) {
        /* ignore */
      }
    });

    // ------------------------------------------------------------ meetings
    socket.on('meet:join', async ({ code, media = {} } = {}, ack = () => {}) => {
      try {
        const m = await one('SELECT * FROM meetings WHERE code = ?', [String(code || '')]);
        if (!m) return ack({ error: 'Meeting not found' });
        if (m.status === 'cancelled') return ack({ error: 'This meeting was cancelled' });
        if (user.guest && (m.code !== socket.data.guestCode || !m.is_public)) return ack({ error: 'This meeting is not open to guests' });
        leaveMeeting(socket);
        const peers = peersOf(m.id);
        const existing = [...peers.entries()].map(([socketId, p]) => ({ socketId, user: p.user, media: p.media }));
        const state = { audio: !!media.audio, video: !!media.video, screen: false, hand: false };
        peers.set(socket.id, { user, media: state });
        socket.data.meeting = { id: m.id, host_id: m.host_id, code: m.code };
        socket.join(`meet:${m.id}`);
        if (m.status !== 'live') await query("UPDATE meetings SET started_at = IF(status = 'ended' OR started_at IS NULL, NOW(), started_at), status = 'live', ended_at = NULL WHERE id = ?", [m.id]);
        if (!user.guest) await query('INSERT INTO meeting_invites (meeting_id, user_id, joined_at) VALUES (?,?,NOW()) ON DUPLICATE KEY UPDATE joined_at = COALESCE(joined_at, NOW())', [m.id, user.id]);
        socket.to(`meet:${m.id}`).emit('meet:peer-joined', { socketId: socket.id, user, media: state });
        ack({ ok: true, selfId: socket.id, self: user, peers: existing, state: metaPublic(m.id), meeting: { id: m.id, host_id: m.host_id, title: m.title, is_public: !!m.is_public } });
      } catch (e) {
        console.error('[meet:join]', e.message);
        ack({ error: 'Could not join the meeting' });
      }
    });

    socket.on('meet:signal', ({ to, data } = {}) => {
      const m = socket.data.meeting;
      if (!m || !to || !peersOf(m.id).has(to)) return;
      io.to(to).emit('meet:signal', { from: socket.id, data });
    });

    socket.on('meet:media', (media = {}) => {
      const m = socket.data.meeting;
      if (!m) return;
      const p = peersOf(m.id).get(socket.id);
      if (!p) return;
      p.media = { ...p.media, ...['audio', 'video', 'screen', 'hand'].reduce((o, k) => (k in media ? { ...o, [k]: !!media[k] } : o), {}) };
      socket.to(`meet:${m.id}`).emit('meet:peer-media', { socketId: socket.id, media: p.media });
    });

    socket.on('meet:chat', ({ text } = {}) => {
      const m = socket.data.meeting;
      const body = String(text || '').trim().slice(0, 2000);
      if (!m || !body) return;
      io.to(`meet:${m.id}`).emit('meet:chat', { id: `${Date.now()}-${socket.id}`, socketId: socket.id, user: { id: user.id, name: user.name, guest: !!user.guest }, text: body, at: new Date().toISOString() });
    });

    socket.on('meet:reaction', ({ emoji } = {}) => {
      const m = socket.data.meeting;
      if (!m || !['👍', '❤️', '😂', '😮', '👏', '🎉'].includes(emoji)) return;
      io.to(`meet:${m.id}`).emit('meet:reaction', { socketId: socket.id, name: user.name, emoji });
    });

    // host (or admin) controls
    const canControl = () => socket.data.meeting && (socket.data.meeting.host_id === user.id || user.role === 'admin');
    socket.on('meet:mute-peer', ({ socketId } = {}) => {
      if (canControl() && peersOf(socket.data.meeting.id).has(socketId)) io.to(socketId).emit('meet:force-mute', { by: user.name });
    });
    socket.on('meet:remove-peer', ({ socketId } = {}) => {
      if (canControl() && socketId !== socket.id && peersOf(socket.data.meeting.id).has(socketId)) forceLeave(socketId, 'meet:removed', { by: user.name });
    });
    socket.on('meet:end-all', async () => {
      if (!canControl()) return;
      const { id } = socket.data.meeting;
      [...peersOf(id).keys()].filter((sid) => sid !== socket.id).forEach((sid) => forceLeave(sid, 'meet:ended', { by: user.name }));
      leaveMeeting(socket);
      await query("UPDATE meetings SET status = 'ended', ended_at = NOW() WHERE id = ?", [id]).catch(() => {});
    });

    // recording: the host's browser records and uploads; everyone sees that the call is being recorded
    socket.on('meet:record', async ({ on, mime } = {}, ack = () => {}) => {
      try {
        if (!canControl()) return ack({ error: 'Only the host can record this meeting' });
        const { id } = socket.data.meeting;
        const meta = metaOf(id);
        if (on) {
          if (meta.recording) return ack({ error: `${meta.recording.by} is already recording` });
          const type = /^video\/mp4/.test(String(mime)) ? 'video/mp4' : 'video/webm';
          const rel = `meetings/${id}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${type === 'video/mp4' ? 'mp4' : 'webm'}`;
          fs.mkdirSync(path.join(UPLOAD_ROOT, 'meetings'), { recursive: true });
          const r = await query('INSERT INTO meeting_recordings SET ?', [{ meeting_id: id, user_id: user.id, file_path: rel, mime: type }]);
          meta.recording = { id: r.insertId, by: user.name, socketId: socket.id, since: Date.now() };
          io.to(`meet:${id}`).emit('meet:recording', { on: true, by: user.name, since: meta.recording.since });
          return ack({ ok: true, id: r.insertId });
        }
        if (meta.recording && meta.recording.socketId === socket.id) {
          meta.recording = null;
          io.to(`meet:${id}`).emit('meet:recording', { on: false, by: user.name });
        }
        ack({ ok: true });
      } catch (e) {
        console.error('[meet:record]', e.message);
        ack({ error: 'Could not start the recording' });
      }
    });

    // transcription: each participant's browser turns their own speech into text
    socket.on('meet:transcribe', ({ on, lang } = {}, ack = () => {}) => {
      if (!canControl()) return ack({ error: 'Only the host can turn on the transcript' });
      const { id } = socket.data.meeting;
      const meta = metaOf(id);
      meta.transcript = on ? { lang: TRANSCRIPT_LANGS.includes(lang) ? lang : 'en-IN', by: user.name, since: Date.now() } : null;
      io.to(`meet:${id}`).emit('meet:transcript', { on: !!on, by: user.name, ...(meta.transcript || {}) });
      ack({ ok: true });
    });

    socket.on('meet:caption', async ({ text, final } = {}) => {
      const m = socket.data.meeting;
      if (!m || !meetMeta.get(m.id)?.transcript) return;
      const body = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 1000);
      if (!body) return;
      socket.to(`meet:${m.id}`).emit('meet:caption', { socketId: socket.id, name: user.name, text: body, final: !!final });
      if (final) {
        await query('INSERT INTO meeting_transcripts (meeting_id, user_id, speaker_name, text, spoken_at) VALUES (?,?,?,?,NOW(3))', [
          m.id, user.guest ? null : user.id, user.guest ? `${user.name} (guest)` : user.name, body,
        ]).catch((e) => console.error('[meet:caption]', e.message));
      }
    });

    socket.on('meet:leave', () => leaveMeeting(socket));

    socket.on('disconnect', () => {
      leaveMeeting(socket);
      if (user.guest) return;
      const set = online.get(user.id);
      if (set) {
        set.delete(socket.id);
        if (!set.size) {
          online.delete(user.id);
          io.emit('presence', { userId: user.id, online: false });
        }
      }
    });
  });

  return io;
}

/** The recording currently running in a meeting (used to accept its uploads) */
const activeRecordingId = (meetingId) => meetMeta.get(Number(meetingId))?.recording?.id || null;

module.exports = { attach, emitToUsers, isOnline, onlineUserIds, meetingCounts, channelMemberIds, kickGuests, activeRecordingId, TRANSCRIPT_LANGS };
