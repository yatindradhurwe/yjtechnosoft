/**
 * Realtime layer (socket.io): presence, chat events, typing indicators and
 * WebRTC signalling for video meetings.
 *
 * Every socket joins the room `u:<userId>`, so the REST routes can push chat
 * messages to all of a user's open tabs with emitToUsers().
 * A meeting is the room `meet:<meetingId>`; media flows peer to peer (mesh),
 * the server only relays offers, answers and ICE candidates.
 */
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const { query, one } = require('../config/db');
const { SECRET } = require('../middleware/auth');

let io = null;
const online = new Map(); // userId -> Set(socketId)
const meetPeers = new Map(); // meetingId -> Map(socketId -> { user, media })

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

function leaveMeeting(socket) {
  const m = socket.data.meeting;
  if (!m) return;
  socket.data.meeting = null;
  socket.leave(`meet:${m.id}`);
  const peers = peersOf(m.id);
  peers.delete(socket.id);
  socket.to(`meet:${m.id}`).emit('meet:peer-left', { socketId: socket.id });
  if (!peers.size) {
    meetPeers.delete(m.id);
    query("UPDATE meetings SET status = 'ended', ended_at = NOW() WHERE id = ? AND status = 'live'", [m.id]).catch(() => {});
  }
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
    socket.join(`u:${user.id}`);
    if (!online.has(user.id)) {
      online.set(user.id, new Set());
      io.emit('presence', { userId: user.id, online: true });
    }
    online.get(user.id).add(socket.id);

    // ------------------------------------------------------------ chat
    socket.on('chat:typing', async ({ channelId, typing = true } = {}) => {
      const id = Number(channelId);
      if (!id) return;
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
        leaveMeeting(socket);
        const peers = peersOf(m.id);
        const existing = [...peers.entries()].map(([socketId, p]) => ({ socketId, user: p.user, media: p.media }));
        const state = { audio: !!media.audio, video: !!media.video, screen: false, hand: false };
        peers.set(socket.id, { user, media: state });
        socket.data.meeting = { id: m.id, host_id: m.host_id, code: m.code };
        socket.join(`meet:${m.id}`);
        if (m.status !== 'live') await query("UPDATE meetings SET started_at = IF(status = 'ended' OR started_at IS NULL, NOW(), started_at), status = 'live', ended_at = NULL WHERE id = ?", [m.id]);
        await query('INSERT INTO meeting_invites (meeting_id, user_id, joined_at) VALUES (?,?,NOW()) ON DUPLICATE KEY UPDATE joined_at = COALESCE(joined_at, NOW())', [m.id, user.id]);
        socket.to(`meet:${m.id}`).emit('meet:peer-joined', { socketId: socket.id, user, media: state });
        ack({ ok: true, selfId: socket.id, peers: existing, meeting: { id: m.id, host_id: m.host_id, title: m.title } });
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
      io.to(`meet:${m.id}`).emit('meet:chat', { id: `${Date.now()}-${socket.id}`, user: { id: user.id, name: user.name }, text: body, at: new Date().toISOString() });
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
      if (canControl() && peersOf(socket.data.meeting.id).has(socketId)) io.to(socketId).emit('meet:removed', { by: user.name });
    });
    socket.on('meet:end-all', async () => {
      if (!canControl()) return;
      const { id } = socket.data.meeting;
      io.to(`meet:${id}`).emit('meet:ended', { by: user.name });
      await query("UPDATE meetings SET status = 'ended', ended_at = NOW() WHERE id = ?", [id]).catch(() => {});
    });

    socket.on('meet:leave', () => leaveMeeting(socket));

    socket.on('disconnect', () => {
      leaveMeeting(socket);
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

module.exports = { attach, emitToUsers, isOnline, onlineUserIds, meetingCounts, channelMemberIds };
