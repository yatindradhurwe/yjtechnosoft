/**
 * Teams: chat channels (team, project, direct, group), messages, file sharing,
 * and video meetings. Realtime delivery goes through services/realtime.
 */
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { query, one, transaction } = require('../config/db');
const { authenticate, isStaffManager } = require('../middleware/auth');
const { asyncHandler, HttpError } = require('../middleware/error');
const { makeUploader, UPLOAD_ROOT, IMAGE_EXT, DOC_EXT } = require('../middleware/upload');
const { getSettings } = require('../utils/settings');
const { notifyUsers, fire } = require('../services/push');
const rt = require('../services/realtime');
const { fixWebmDuration } = require('../utils/webmDuration');

const router = express.Router();
router.use(authenticate);

const CHAT_EXT = [
  ...IMAGE_EXT, ...DOC_EXT, '.ppt', '.pptx', '.csv', '.rtf', '.odt', '.ods', '.odp', '.md', '.json',
  '.rar', '.7z', '.gz', '.tar', '.mp4', '.webm', '.mov', '.mkv', '.mp3', '.wav', '.ogg', '.m4a', '.psd', '.ai', '.fig', '.sql', '.apk',
];
const upload = makeUploader('chat', { maxMb: 50, allow: CHAT_EXT });

const USER_COLS = 'u.id, u.name, u.email, u.role, COALESCE(u.avatar, e.photo) AS avatar, d.name AS designation';
const USER_FROM = 'users u LEFT JOIN employees e ON e.id = u.employee_id LEFT JOIN designations d ON d.id = e.designation_id';

const MSG_SELECT = `m.id, m.channel_id, m.user_id, m.type, m.body, m.file_name, m.file_size, m.file_mime, m.meeting_id,
  m.reply_to, m.reactions, m.edited_at, m.deleted_at, m.created_at,
  u.name AS user_name, COALESCE(u.avatar, e.photo) AS user_avatar,
  r.body AS reply_body, r.type AS reply_type, r.file_name AS reply_file_name, ru.name AS reply_user_name,
  mt.code AS meeting_code, mt.title AS meeting_title, mt.status AS meeting_status, mt.scheduled_at AS meeting_scheduled_at`;
const MSG_FROM = `chat_messages m LEFT JOIN users u ON u.id = m.user_id LEFT JOIN employees e ON e.id = u.employee_id
  LEFT JOIN chat_messages r ON r.id = m.reply_to LEFT JOIN users ru ON ru.id = r.user_id
  LEFT JOIN meetings mt ON mt.id = m.meeting_id`;

function shapeMessage(m) {
  if (!m) return m;
  let reactions = {};
  try {
    reactions = m.reactions ? JSON.parse(m.reactions) : {};
  } catch (e) {
    reactions = {};
  }
  const out = { ...m, reactions };
  if (m.deleted_at) Object.assign(out, { body: null, file_name: null, file_size: null, file_mime: null, reactions: {} });
  out.reply = m.reply_to ? { id: m.reply_to, body: m.reply_body, type: m.reply_type, file_name: m.reply_file_name, user_name: m.reply_user_name } : null;
  ['reply_body', 'reply_type', 'reply_file_name', 'reply_user_name'].forEach((k) => delete out[k]);
  out.meeting = m.meeting_id ? { id: m.meeting_id, code: m.meeting_code, title: m.meeting_title, status: m.meeting_status, scheduled_at: m.meeting_scheduled_at } : null;
  ['meeting_code', 'meeting_title', 'meeting_status', 'meeting_scheduled_at'].forEach((k) => delete out[k]);
  return out;
}

const getMessage = async (id) => shapeMessage(await one(`SELECT ${MSG_SELECT} FROM ${MSG_FROM} WHERE m.id = ?`, [id]));

async function membership(channelId, userId) {
  return one('SELECT * FROM chat_members WHERE channel_id = ? AND user_id = ?', [channelId, userId]);
}

/** Loads a channel the user belongs to (admins can open any team/project channel) */
async function channelFor(req, id = req.params.id) {
  const ch = await one('SELECT * FROM chat_channels WHERE id = ?', [id]);
  if (!ch) throw new HttpError(404, 'Conversation not found');
  const mem = await membership(ch.id, req.user.id);
  if (!mem) {
    if (req.user.role === 'admin' && ['team', 'project'].includes(ch.type)) {
      await query('INSERT IGNORE INTO chat_members (channel_id, user_id) VALUES (?,?)', [ch.id, req.user.id]);
      return { ch, mem: await membership(ch.id, req.user.id) };
    }
    throw new HttpError(403, 'You are not a member of this conversation');
  }
  return { ch, mem };
}

const canManage = (req, ch, mem) => req.user.role === 'admin' || (mem && mem.role === 'owner') || (ch.type === 'project' && isStaffManager(req.user));

/** Users of the employees assigned to a project (plus the people who manage it) */
async function projectUserIds(projectId) {
  const rows = await query(
    `SELECT DISTINCT u.id FROM users u WHERE u.status = 'active' AND u.employee_id IS NOT NULL AND (
       u.employee_id IN (SELECT employee_id FROM project_members WHERE project_id = ?)
       OR u.employee_id IN (SELECT assigned_to FROM tasks WHERE project_id = ? AND assigned_to IS NOT NULL))`,
    [projectId, projectId]
  );
  return rows.map((r) => r.id);
}

async function addMembers(channelId, userIds, role = 'member') {
  const ids = [...new Set(userIds.map(Number).filter(Boolean))];
  if (!ids.length) return [];
  const valid = await query("SELECT id FROM users WHERE id IN (?) AND status = 'active'", [ids]);
  if (!valid.length) return [];
  const last = await one('SELECT COALESCE(MAX(id), 0) AS id FROM chat_messages WHERE channel_id = ?', [channelId]);
  await query('INSERT IGNORE INTO chat_members (channel_id, user_id, role, last_read_id) VALUES ?', [valid.map((u) => [channelId, u.id, role, last.id])]);
  return valid.map((u) => u.id);
}

/** The company-wide "General" channel – everybody is a member */
async function ensureGeneral(userId) {
  let ch = await one('SELECT id FROM chat_channels WHERE is_general = 1 LIMIT 1');
  if (!ch) {
    const s = await getSettings();
    const r = await query("INSERT INTO chat_channels (type, name, description, is_general) VALUES ('team', 'General', ?, 1)", [`Company-wide channel for everyone at ${s.site_name || 'the company'}`]);
    ch = { id: r.insertId };
    const users = await query("SELECT id FROM users WHERE status = 'active'");
    await addMembers(ch.id, users.map((u) => u.id));
  } else {
    await query('INSERT IGNORE INTO chat_members (channel_id, user_id) VALUES (?,?)', [ch.id, userId]);
  }
}

async function postSystem(channelId, body, extra = {}) {
  const r = await query('INSERT INTO chat_messages SET ?', [{ channel_id: channelId, type: 'system', body, ...extra }]);
  await query('UPDATE chat_channels SET last_message_at = NOW() WHERE id = ?', [channelId]);
  const msg = await getMessage(r.insertId);
  rt.emitToUsers(await rt.channelMemberIds(channelId), 'chat:message', msg);
  return msg;
}

/** Sends a new message to everyone in the channel, and push-notifies people who are away */
async function deliver(ch, msg, sender) {
  const memberIds = await rt.channelMemberIds(ch.id);
  rt.emitToUsers(memberIds, 'chat:message', msg);
  const mentioned = new Set();
  const text = msg.body || '';
  if (text.includes('@')) {
    const users = await query('SELECT id, name FROM users WHERE id IN (?)', [memberIds.length ? memberIds : [0]]);
    const lower = text.toLowerCase();
    users.forEach((u) => {
      if (lower.includes(`@${u.name.toLowerCase()}`) || lower.includes(`@${u.name.split(' ')[0].toLowerCase()}`)) mentioned.add(u.id);
    });
    if (/@(everyone|all|channel)\b/i.test(text)) memberIds.forEach((id) => mentioned.add(id));
  }
  const personal = ['direct', 'group'].includes(ch.type);
  const muted = await query('SELECT user_id FROM chat_members WHERE channel_id = ? AND muted = 1', [ch.id]);
  const mutedSet = new Set(muted.map((m) => m.user_id));
  const targets = memberIds.filter((id) => id !== sender.id && !rt.isOnline(id) && (mentioned.has(id) || (personal && !mutedSet.has(id))));
  if (!targets.length) return;
  const where = ch.type === 'direct' ? '' : ` in ${ch.name || 'a group chat'}`;
  const preview = msg.type === 'file' ? `📎 ${msg.file_name}` : text.slice(0, 140);
  fire(notifyUsers(targets, { title: `💬 ${sender.name}${where}`, body: preview, link: `/admin/teams/${ch.id}`, type: 'chat', data: { channel_id: String(ch.id) } }));
}

async function channelList(userId) {
  const rows = await query(
    `SELECT c.*, cm.last_read_id, cm.muted, cm.role AS my_role, p.name AS project_name,
       (SELECT COUNT(*) FROM chat_members x WHERE x.channel_id = c.id) AS member_count,
       (SELECT COUNT(*) FROM chat_messages x WHERE x.channel_id = c.id AND x.id > cm.last_read_id AND (x.user_id IS NULL OR x.user_id <> ?) AND x.deleted_at IS NULL) AS unread,
       (SELECT MAX(x.id) FROM chat_messages x WHERE x.channel_id = c.id) AS last_message_id
     FROM chat_members cm JOIN chat_channels c ON c.id = cm.channel_id LEFT JOIN projects p ON p.id = c.project_id
     WHERE cm.user_id = ? AND c.archived = 0
     ORDER BY COALESCE(c.last_message_at, c.created_at) DESC`,
    [userId, userId]
  );
  if (!rows.length) return [];
  const lastIds = rows.map((r) => r.last_message_id).filter(Boolean);
  const lasts = lastIds.length
    ? await query(`SELECT m.id, m.channel_id, m.type, m.body, m.file_name, m.deleted_at, m.created_at, m.user_id, u.name AS user_name
        FROM chat_messages m LEFT JOIN users u ON u.id = m.user_id WHERE m.id IN (?)`, [lastIds])
    : [];
  const lastBy = Object.fromEntries(lasts.map((m) => [m.channel_id, m]));
  // the other person in direct chats / members of small group chats
  const personalIds = rows.filter((r) => ['direct', 'group'].includes(r.type)).map((r) => r.id);
  const people = personalIds.length
    ? await query(`SELECT cm.channel_id, ${USER_COLS} FROM chat_members cm JOIN (${USER_FROM}) ON u.id = cm.user_id WHERE cm.channel_id IN (?) AND cm.user_id <> ?`, [personalIds, userId])
    : [];
  return rows.map((r) => {
    const others = people.filter((p) => p.channel_id === r.id).map(({ channel_id, ...p }) => ({ ...p, online: rt.isOnline(p.id) }));
    const last = lastBy[r.id];
    return {
      ...r,
      display_name: r.type === 'direct' ? others[0]?.name || 'Unknown user' : r.type === 'group' && !r.name ? others.map((o) => o.name.split(' ')[0]).join(', ') : r.name,
      others: r.type === 'direct' || r.type === 'group' ? others : undefined,
      last_message: last ? { ...last, body: last.deleted_at ? 'Message deleted' : last.type === 'file' ? `📎 ${last.file_name}` : last.body } : null,
    };
  });
}

// ===================================================================== people
router.get(
  '/users',
  asyncHandler(async (req, res) => {
    const users = await query(`SELECT ${USER_COLS} FROM ${USER_FROM} WHERE u.status = 'active' ORDER BY u.name`);
    res.json(users.map((u) => ({ ...u, online: rt.isOnline(u.id) })));
  })
);

router.get('/presence', (req, res) => res.json({ online: rt.onlineUserIds() }));

/** WebRTC ICE servers: public STUN plus the TURN server from Settings (needed behind strict NATs) */
async function iceServers() {
  const s = await getSettings();
  const list = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
  const turn = String(s.turn_url || '').split(',').map((u) => u.trim()).filter(Boolean);
  if (turn.length) list.push({ urls: turn, username: s.turn_username || '', credential: s.turn_credential || '' });
  return list;
}

router.get(
  '/ice',
  asyncHandler(async (req, res) => {
    res.json({ iceServers: await iceServers() });
  })
);

// ===================================================================== channels
router.get(
  '/channels',
  asyncHandler(async (req, res) => {
    await ensureGeneral(req.user.id);
    res.json(await channelList(req.user.id));
  })
);

/** Team channels the user can still join */
router.get(
  '/channels/browse',
  asyncHandler(async (req, res) => {
    const rows = await query(
      `SELECT c.id, c.type, c.name, c.description, p.name AS project_name, (SELECT COUNT(*) FROM chat_members x WHERE x.channel_id = c.id) AS member_count
       FROM chat_channels c LEFT JOIN projects p ON p.id = c.project_id
       WHERE c.type = 'team' AND c.archived = 0 AND NOT EXISTS (SELECT 1 FROM chat_members m WHERE m.channel_id = c.id AND m.user_id = ?)
       ORDER BY c.name`,
      [req.user.id]
    );
    res.json(rows);
  })
);

/** Projects that can get a chat channel (managers see all, employees their own) */
router.get(
  '/projects',
  asyncHandler(async (req, res) => {
    const mine = isStaffManager(req.user) || req.user.role === 'accounts'
      ? await query("SELECT p.id, p.name, p.status, c.id AS channel_id FROM projects p LEFT JOIN chat_channels c ON c.project_id = p.id AND c.type = 'project' ORDER BY p.status = 'completed', p.name")
      : await query(
        `SELECT p.id, p.name, p.status, c.id AS channel_id FROM projects p LEFT JOIN chat_channels c ON c.project_id = p.id AND c.type = 'project'
         WHERE p.id IN (SELECT project_id FROM project_members WHERE employee_id = ?) ORDER BY p.name`,
        [req.user.employee_id || 0]
      );
    res.json(mine);
  })
);

router.post(
  '/channels',
  asyncHandler(async (req, res) => {
    const { type = 'team', name, description, project_id } = req.body;
    const memberIds = (Array.isArray(req.body.member_ids) ? req.body.member_ids : []).map(Number).filter((id) => id && id !== req.user.id);

    if (type === 'direct') {
      const other = memberIds[0];
      if (!other) throw new HttpError(400, 'Choose a person');
      const key = [req.user.id, other].sort((a, b) => a - b).join(':');
      const existing = await one('SELECT id FROM chat_channels WHERE direct_key = ?', [key]);
      if (existing) {
        await addMembers(existing.id, [req.user.id, other]);
        return res.json({ id: existing.id });
      }
      if (!(await one("SELECT id FROM users WHERE id = ? AND status = 'active'", [other]))) throw new HttpError(404, 'User not found');
      const r = await query("INSERT INTO chat_channels (type, direct_key, created_by) VALUES ('direct', ?, ?)", [key, req.user.id]);
      await addMembers(r.insertId, [req.user.id, other]);
      return res.status(201).json({ id: r.insertId });
    }

    if (type === 'project') {
      if (!project_id) throw new HttpError(400, 'Choose a project');
      const p = await one('SELECT id, name FROM projects WHERE id = ?', [project_id]);
      if (!p) throw new HttpError(404, 'Project not found');
      const existing = await one("SELECT id FROM chat_channels WHERE type = 'project' AND project_id = ?", [p.id]);
      const team = await projectUserIds(p.id);
      if (existing) {
        if (!isStaffManager(req.user) && !team.includes(req.user.id)) throw new HttpError(403, 'You are not on this project');
        await addMembers(existing.id, [req.user.id]);
        return res.json({ id: existing.id });
      }
      if (!isStaffManager(req.user) && req.user.role !== 'accounts' && !team.includes(req.user.id)) throw new HttpError(403, 'You are not on this project');
      const r = await query("INSERT INTO chat_channels (type, name, description, project_id, created_by) VALUES ('project', ?, ?, ?, ?)", [name || p.name, description || `Project channel for ${p.name}`, p.id, req.user.id]);
      await addMembers(r.insertId, [req.user.id], 'owner');
      await addMembers(r.insertId, [...team, ...memberIds]);
      await postSystem(r.insertId, `${req.user.name} created the project channel`);
      return res.status(201).json({ id: r.insertId });
    }

    if (!['team', 'group'].includes(type)) throw new HttpError(400, 'Unknown conversation type');
    if (type === 'team' && !String(name || '').trim()) throw new HttpError(400, 'Give the team a name');
    if (type === 'group' && memberIds.length < 2) throw new HttpError(400, 'Choose at least two people for a group chat');
    const r = await query('INSERT INTO chat_channels (type, name, description, created_by) VALUES (?,?,?,?)', [type, String(name || '').trim().slice(0, 150) || null, description || null, req.user.id]);
    await addMembers(r.insertId, [req.user.id], 'owner');
    await addMembers(r.insertId, memberIds);
    await postSystem(r.insertId, `${req.user.name} created ${type === 'team' ? `the team “${name}”` : 'this group chat'}`);
    rt.emitToUsers(memberIds, 'chat:channels', {});
    res.status(201).json({ id: r.insertId });
  })
);

router.get(
  '/channels/:id',
  asyncHandler(async (req, res) => {
    const { ch, mem } = await channelFor(req);
    const members = await query(`SELECT ${USER_COLS}, cm.role AS member_role FROM chat_members cm JOIN (${USER_FROM}) ON u.id = cm.user_id WHERE cm.channel_id = ? ORDER BY cm.role = 'owner' DESC, u.name`, [ch.id]);
    const project = ch.project_id ? await one('SELECT id, name, status, deadline FROM projects WHERE id = ?', [ch.project_id]) : null;
    const others = members.filter((m) => m.id !== req.user.id);
    res.json({
      ...ch,
      display_name: ch.type === 'direct' ? others[0]?.name : ch.type === 'group' && !ch.name ? others.map((o) => o.name.split(' ')[0]).join(', ') : ch.name,
      my_role: mem.role,
      muted: mem.muted,
      can_manage: canManage(req, ch, mem) && ch.type !== 'direct',
      project,
      members: members.map((m) => ({ ...m, online: rt.isOnline(m.id) })),
    });
  })
);

router.put(
  '/channels/:id',
  asyncHandler(async (req, res) => {
    const { ch, mem } = await channelFor(req);
    if ('muted' in req.body) await query('UPDATE chat_members SET muted = ? WHERE id = ?', [req.body.muted ? 1 : 0, mem.id]);
    const data = {};
    if ('name' in req.body || 'description' in req.body) {
      if (!canManage(req, ch, mem) || ch.type === 'direct') throw new HttpError(403, 'Only the owner can edit this conversation');
      if ('name' in req.body) data.name = String(req.body.name || '').trim().slice(0, 150) || (ch.type === 'group' ? null : ch.name);
      if ('description' in req.body) data.description = String(req.body.description || '').slice(0, 500) || null;
    }
    if (Object.keys(data).length) {
      await query('UPDATE chat_channels SET ? WHERE id = ?', [data, ch.id]);
      if (data.name && data.name !== ch.name) await postSystem(ch.id, `${req.user.name} renamed the conversation to “${data.name}”`);
      rt.emitToUsers(await rt.channelMemberIds(ch.id), 'chat:channels', {});
    }
    res.json({ ok: true });
  })
);

router.delete(
  '/channels/:id',
  asyncHandler(async (req, res) => {
    const { ch, mem } = await channelFor(req);
    if (ch.is_general) throw new HttpError(400, 'The General channel cannot be deleted');
    if (ch.type === 'direct' || !canManage(req, ch, mem)) throw new HttpError(403, 'Only the owner can delete this conversation');
    const ids = await rt.channelMemberIds(ch.id);
    const files = await query('SELECT file_path FROM chat_messages WHERE channel_id = ? AND file_path IS NOT NULL', [ch.id]);
    await query('DELETE FROM chat_channels WHERE id = ?', [ch.id]);
    files.forEach((f) => fs.unlink(path.join(UPLOAD_ROOT, f.file_path), () => {}));
    rt.emitToUsers(ids, 'chat:channels', { removed: ch.id });
    res.json({ ok: true });
  })
);

router.post(
  '/channels/:id/members',
  asyncHandler(async (req, res) => {
    const { ch, mem } = await channelFor(req);
    if (ch.type === 'direct') throw new HttpError(400, 'Start a group chat to add more people');
    if (ch.type !== 'group' && !canManage(req, ch, mem)) throw new HttpError(403, 'Only the owner can add members');
    let ids = (Array.isArray(req.body.user_ids) ? req.body.user_ids : []).map(Number);
    if (req.body.sync_project && ch.project_id) ids = ids.concat(await projectUserIds(ch.project_id));
    const before = new Set(await rt.channelMemberIds(ch.id));
    const added = (await addMembers(ch.id, ids)).filter((id) => !before.has(id));
    if (added.length) {
      const names = await query('SELECT name FROM users WHERE id IN (?)', [added]);
      await postSystem(ch.id, `${req.user.name} added ${names.map((n) => n.name).join(', ')}`);
      rt.emitToUsers(added, 'chat:channels', {});
      fire(notifyUsers(added, { title: `👥 ${req.user.name} added you to ${ch.name || 'a group chat'}`, body: ch.description || '', link: `/admin/teams/${ch.id}`, type: 'chat' }));
    }
    res.json({ added: added.length });
  })
);

router.delete(
  '/channels/:id/members/:userId',
  asyncHandler(async (req, res) => {
    const { ch, mem } = await channelFor(req);
    const target = Number(req.params.userId);
    const self = target === req.user.id;
    if (ch.type === 'direct') throw new HttpError(400, 'You cannot leave a direct chat');
    if (ch.is_general && self) throw new HttpError(400, 'Everyone stays in the General channel');
    if (!self && !canManage(req, ch, mem)) throw new HttpError(403, 'Only the owner can remove members');
    const u = await one('SELECT name FROM users WHERE id = ?', [target]);
    await query('DELETE FROM chat_members WHERE channel_id = ? AND user_id = ?', [ch.id, target]);
    if (u) await postSystem(ch.id, self ? `${u.name} left` : `${req.user.name} removed ${u.name}`);
    rt.emitToUsers([target], 'chat:channels', { removed: ch.id });
    res.json({ ok: true });
  })
);

router.post(
  '/channels/:id/join',
  asyncHandler(async (req, res) => {
    const ch = await one("SELECT * FROM chat_channels WHERE id = ? AND type = 'team' AND archived = 0", [req.params.id]);
    if (!ch) throw new HttpError(404, 'Team not found');
    if (!(await membership(ch.id, req.user.id))) {
      await addMembers(ch.id, [req.user.id]);
      await postSystem(ch.id, `${req.user.name} joined the team`);
    }
    res.json({ id: ch.id });
  })
);

// ===================================================================== messages
router.get(
  '/channels/:id/messages',
  asyncHandler(async (req, res) => {
    const { ch } = await channelFor(req);
    const limit = Math.min(Number(req.query.limit) || 50, 100);
    const params = [ch.id];
    let w = 'm.channel_id = ?';
    if (req.query.before) {
      w += ' AND m.id < ?';
      params.push(Number(req.query.before));
    }
    if (req.query.q) {
      w += ' AND m.deleted_at IS NULL AND (m.body LIKE ? OR m.file_name LIKE ?)';
      params.push(`%${req.query.q}%`, `%${req.query.q}%`);
    }
    const rows = await query(`SELECT ${MSG_SELECT} FROM ${MSG_FROM} WHERE ${w} ORDER BY m.id DESC LIMIT ?`, [...params, limit]);
    res.json({ data: rows.reverse().map(shapeMessage), has_more: rows.length === limit });
  })
);

router.post(
  '/channels/:id/messages',
  asyncHandler(async (req, res) => {
    const { ch } = await channelFor(req);
    const body = String(req.body.body || '').trim();
    if (!body) throw new HttpError(400, 'Type a message');
    if (body.length > 8000) throw new HttpError(400, 'Message is too long');
    const replyTo = req.body.reply_to ? await one('SELECT id FROM chat_messages WHERE id = ? AND channel_id = ?', [req.body.reply_to, ch.id]) : null;
    const r = await query('INSERT INTO chat_messages SET ?', [{ channel_id: ch.id, user_id: req.user.id, type: 'text', body, reply_to: replyTo ? replyTo.id : null }]);
    await query('UPDATE chat_channels SET last_message_at = NOW() WHERE id = ?', [ch.id]);
    await query('UPDATE chat_members SET last_read_id = ? WHERE channel_id = ? AND user_id = ?', [r.insertId, ch.id, req.user.id]);
    const msg = await getMessage(r.insertId);
    res.status(201).json(msg);
    deliver(ch, msg, req.user).catch((e) => console.error('[chat]', e.message));
  })
);

router.post(
  '/channels/:id/files',
  asyncHandler(async (req, res, next) => {
    await channelFor(req);
    next();
  }),
  upload.array('files', 10),
  asyncHandler(async (req, res) => {
    const { ch } = await channelFor(req);
    if (!req.files?.length) throw new HttpError(400, 'Choose a file to share');
    const caption = String(req.body.body || '').trim().slice(0, 4000) || null;
    const out = [];
    for (const [i, f] of req.files.entries()) {
      const r = await query('INSERT INTO chat_messages SET ?', [{
        channel_id: ch.id, user_id: req.user.id, type: 'file', body: i === 0 ? caption : null,
        file_path: `chat/${f.filename}`, file_name: f.originalname.slice(0, 250), file_size: f.size, file_mime: f.mimetype,
      }]);
      out.push(await getMessage(r.insertId));
    }
    await query('UPDATE chat_channels SET last_message_at = NOW() WHERE id = ?', [ch.id]);
    await query('UPDATE chat_members SET last_read_id = ? WHERE channel_id = ? AND user_id = ?', [out[out.length - 1].id, ch.id, req.user.id]);
    res.status(201).json(out);
    for (const msg of out) await deliver(ch, msg, req.user).catch((e) => console.error('[chat]', e.message));
  })
);

/** Files shared in a conversation (the Files tab) */
router.get(
  '/channels/:id/files',
  asyncHandler(async (req, res) => {
    const { ch } = await channelFor(req);
    const rows = await query(
      `SELECT m.id, m.file_name, m.file_size, m.file_mime, m.created_at, u.name AS user_name FROM chat_messages m LEFT JOIN users u ON u.id = m.user_id
       WHERE m.channel_id = ? AND m.type = 'file' AND m.deleted_at IS NULL ORDER BY m.id DESC LIMIT 500`,
      [ch.id]
    );
    res.json(rows);
  })
);

router.post(
  '/channels/:id/read',
  asyncHandler(async (req, res) => {
    const { ch, mem } = await channelFor(req);
    const last = Number(req.body.last_id) || (await one('SELECT COALESCE(MAX(id), 0) AS id FROM chat_messages WHERE channel_id = ?', [ch.id])).id;
    if (last > mem.last_read_id) await query('UPDATE chat_members SET last_read_id = ? WHERE id = ?', [last, mem.id]);
    res.json({ ok: true });
  })
);

async function ownMessage(req) {
  const m = await one('SELECT * FROM chat_messages WHERE id = ?', [req.params.id]);
  if (!m) throw new HttpError(404, 'Message not found');
  const { ch, mem } = await channelFor(req, m.channel_id);
  return { m, ch, mem };
}

router.put(
  '/messages/:id',
  asyncHandler(async (req, res) => {
    const { m, ch } = await ownMessage(req);
    if (m.user_id !== req.user.id || m.deleted_at) throw new HttpError(403, 'You can only edit your own messages');
    const body = String(req.body.body || '').trim();
    if (!body && m.type !== 'file') throw new HttpError(400, 'Message cannot be empty');
    await query('UPDATE chat_messages SET body = ?, edited_at = NOW() WHERE id = ?', [body || null, m.id]);
    const msg = await getMessage(m.id);
    rt.emitToUsers(await rt.channelMemberIds(ch.id), 'chat:update', msg);
    res.json(msg);
  })
);

router.delete(
  '/messages/:id',
  asyncHandler(async (req, res) => {
    const { m, ch, mem } = await ownMessage(req);
    if (m.user_id !== req.user.id && !canManage(req, ch, mem)) throw new HttpError(403, 'You can only delete your own messages');
    await query('UPDATE chat_messages SET deleted_at = NOW(), body = NULL, reactions = NULL WHERE id = ?', [m.id]);
    if (m.file_path) fs.unlink(path.join(UPLOAD_ROOT, m.file_path), () => {});
    const msg = await getMessage(m.id);
    rt.emitToUsers(await rt.channelMemberIds(ch.id), 'chat:update', msg);
    res.json(msg);
  })
);

router.post(
  '/messages/:id/react',
  asyncHandler(async (req, res) => {
    const { m, ch } = await ownMessage(req);
    const emoji = String(req.body.emoji || '').slice(0, 16);
    if (!emoji || m.deleted_at) throw new HttpError(400, 'Choose a reaction');
    const updated = await transaction(async (q) => {
      const [row] = await q('SELECT reactions FROM chat_messages WHERE id = ? FOR UPDATE', [m.id]);
      let r = {};
      try {
        r = row.reactions ? JSON.parse(row.reactions) : {};
      } catch (e) {
        r = {};
      }
      const list = r[emoji] || [];
      r[emoji] = list.includes(req.user.id) ? list.filter((id) => id !== req.user.id) : [...list, req.user.id];
      if (!r[emoji].length) delete r[emoji];
      await q('UPDATE chat_messages SET reactions = ? WHERE id = ?', [Object.keys(r).length ? JSON.stringify(r) : null, m.id]);
      return r;
    });
    const payload = { id: m.id, channel_id: ch.id, reactions: updated };
    rt.emitToUsers(await rt.channelMemberIds(ch.id), 'chat:reactions', payload);
    res.json(payload);
  })
);

/** Download / preview a shared file (members only) */
router.get(
  '/files/:id',
  asyncHandler(async (req, res) => {
    const m = await one("SELECT * FROM chat_messages WHERE id = ? AND type = 'file' AND deleted_at IS NULL", [req.params.id]);
    if (!m || !m.file_path) throw new HttpError(404, 'File not found');
    await channelFor(req, m.channel_id);
    const full = path.join(UPLOAD_ROOT, m.file_path);
    if (!full.startsWith(path.join(UPLOAD_ROOT, 'chat')) || !fs.existsSync(full)) throw new HttpError(404, 'File not found');
    const inline = !req.query.download && /^(image\/(png|jpe?g|gif|webp)|application\/pdf|video\/(mp4|webm)|audio\/)/.test(m.file_mime || '');
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(m.file_name || 'file')}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=86400');
    if (inline) res.type(m.file_mime);
    else res.type('application/octet-stream');
    res.sendFile(full);
  })
);

// ===================================================================== meetings
const code3 = (n) => Array.from(crypto.randomBytes(n), (b) => 'abcdefghijkmnopqrstuvwxyz'[b % 25]).join('');
const newCode = () => `${code3(3)}-${code3(4)}-${code3(3)}`;

const MEETING_SELECT = `mt.id, mt.code, mt.title, mt.description, mt.channel_id, mt.host_id, mt.scheduled_at, mt.duration_min, mt.status,
  mt.is_public, mt.started_at, mt.ended_at, mt.created_at, (mt.ai_summary IS NOT NULL) AS has_summary,
  u.name AS host_name, c.name AS channel_name, c.type AS channel_type,
  (SELECT COUNT(*) FROM meeting_invites i WHERE i.meeting_id = mt.id) AS invite_count,
  (SELECT COUNT(*) FROM meeting_recordings r WHERE r.meeting_id = mt.id AND r.status = 'ready') AS recording_count,
  (SELECT COUNT(*) FROM meeting_transcripts t WHERE t.meeting_id = mt.id) AS transcript_count`;

async function meetingAudience(m) {
  const invited = await query('SELECT user_id FROM meeting_invites WHERE meeting_id = ?', [m.id]);
  const ids = new Set(invited.map((i) => i.user_id));
  if (m.channel_id) (await rt.channelMemberIds(m.channel_id)).forEach((id) => ids.add(id));
  ids.add(m.host_id);
  return [...ids];
}

/** Host, admins, invitees, channel members and anyone who joined can see recordings and transcripts */
async function canSeeMeeting(m, user) {
  if (user.role === 'admin' || m.host_id === user.id) return true;
  return (await meetingAudience(m)).includes(user.id);
}
const canManageMeeting = (m, user) => m.host_id === user.id || user.role === 'admin';

router.get(
  '/meetings',
  asyncHandler(async (req, res) => {
    const scope = req.query.scope || 'upcoming';
    const params = [req.user.id, req.user.id, req.user.id];
    let w = `(mt.host_id = ? OR EXISTS (SELECT 1 FROM meeting_invites i WHERE i.meeting_id = mt.id AND i.user_id = ?)
      OR (mt.channel_id IS NOT NULL AND EXISTS (SELECT 1 FROM chat_members cm WHERE cm.channel_id = mt.channel_id AND cm.user_id = ?)))`;
    if (req.user.role === 'admin' && req.query.all) {
      w = '1=1';
      params.length = 0;
    }
    let order = 'COALESCE(mt.scheduled_at, mt.created_at) ASC';
    if (scope === 'upcoming') w += " AND (mt.status = 'live' OR (mt.status = 'scheduled' AND (mt.scheduled_at IS NULL OR mt.scheduled_at >= NOW() - INTERVAL 12 HOUR)))";
    else {
      w += " AND (mt.status IN ('ended','cancelled') OR (mt.status = 'scheduled' AND mt.scheduled_at < NOW() - INTERVAL 12 HOUR))";
      order = 'COALESCE(mt.started_at, mt.scheduled_at, mt.created_at) DESC';
    }
    const rows = await query(`SELECT ${MEETING_SELECT} FROM meetings mt LEFT JOIN users u ON u.id = mt.host_id LEFT JOIN chat_channels c ON c.id = mt.channel_id WHERE ${w} ORDER BY ${order} LIMIT 200`, params);
    const counts = rt.meetingCounts();
    res.json(rows.map((r) => ({ ...r, in_call: counts[r.id] || 0 })));
  })
);

router.post(
  '/meetings',
  asyncHandler(async (req, res) => {
    const { title, description, scheduled_at, duration_min = 30, start_now } = req.body;
    let channelId = req.body.channel_id ? Number(req.body.channel_id) : null;
    if (channelId) await channelFor(req, channelId);
    const invitees = (Array.isArray(req.body.invitee_ids) ? req.body.invitee_ids : []).map(Number).filter((id) => id && id !== req.user.id);
    const when = start_now || !scheduled_at ? null : String(scheduled_at).replace('T', ' ').slice(0, 19);
    let code = newCode();
    while (await one('SELECT id FROM meetings WHERE code = ?', [code])) code = newCode();
    const r = await query('INSERT INTO meetings SET ?', [{
      code,
      title: String(title || '').trim().slice(0, 200) || (start_now ? `${req.user.name.split(' ')[0]}'s meeting` : 'Meeting'),
      description: description || null,
      channel_id: channelId,
      host_id: req.user.id,
      scheduled_at: when,
      duration_min: Math.min(Math.max(Number(duration_min) || 30, 5), 600),
      status: 'scheduled',
      is_public: req.body.access === 'public' || req.body.is_public === true ? 1 : 0,
    }]);
    const rows = [[r.insertId, req.user.id], ...invitees.map((id) => [r.insertId, id])];
    await query('INSERT IGNORE INTO meeting_invites (meeting_id, user_id) VALUES ?', [rows]);
    const m = await one(`SELECT ${MEETING_SELECT} FROM meetings mt LEFT JOIN users u ON u.id = mt.host_id LEFT JOIN chat_channels c ON c.id = mt.channel_id WHERE mt.id = ?`, [r.insertId]);

    if (channelId) {
      const ch = await one('SELECT * FROM chat_channels WHERE id = ?', [channelId]);
      const mr = await query('INSERT INTO chat_messages SET ?', [{ channel_id: channelId, user_id: req.user.id, type: 'meeting', body: when ? `scheduled a meeting: ${m.title}` : 'started a meeting', meeting_id: m.id }]);
      await query('UPDATE chat_channels SET last_message_at = NOW() WHERE id = ?', [channelId]);
      rt.emitToUsers(await rt.channelMemberIds(channelId), 'chat:message', await getMessage(mr.insertId));
      if (ch && ['direct', 'group'].includes(ch.type) && !when) {
        // ring the other people in a 1:1 or group call
        const others = (await rt.channelMemberIds(channelId)).filter((id) => id !== req.user.id);
        rt.emitToUsers(others, 'meet:ring', { code: m.code, title: m.title, channel_id: channelId, from: { id: req.user.id, name: req.user.name, avatar: req.user.avatar } });
      }
    }
    const audience = (await meetingAudience(m)).filter((id) => id !== req.user.id);
    if (audience.length) {
      const whenText = when ? new Date(when.replace(' ', 'T')).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : 'now';
      fire(notifyUsers(audience, { title: when ? `📅 ${req.user.name} invited you to “${m.title}”` : `📹 ${req.user.name} started “${m.title}”`, body: `Meeting ${whenText} · tap to join`, link: `/admin/meet/${m.code}`, type: 'meeting', data: { meeting_code: m.code } }));
      rt.emitToUsers(audience, 'meet:changed', {});
    }
    res.status(201).json(m);
  })
);

router.get(
  '/meetings/:code',
  asyncHandler(async (req, res) => {
    const m = await one(`SELECT ${MEETING_SELECT} FROM meetings mt LEFT JOIN users u ON u.id = mt.host_id LEFT JOIN chat_channels c ON c.id = mt.channel_id WHERE mt.code = ?`, [req.params.code]);
    if (!m) throw new HttpError(404, 'Meeting not found. Check the link or code.');
    const invited = await query(`SELECT ${USER_COLS}, i.joined_at FROM meeting_invites i JOIN (${USER_FROM}) ON u.id = i.user_id WHERE i.meeting_id = ? ORDER BY u.name`, [m.id]);
    res.json({ ...m, in_call: rt.meetingCounts()[m.id] || 0, invited: invited.map((u) => ({ ...u, online: rt.isOnline(u.id) })), can_manage: m.host_id === req.user.id || req.user.role === 'admin' });
  })
);

router.put(
  '/meetings/:code',
  asyncHandler(async (req, res) => {
    const m = await one('SELECT * FROM meetings WHERE code = ?', [req.params.code]);
    if (!m) throw new HttpError(404, 'Meeting not found');
    if (m.host_id !== req.user.id && req.user.role !== 'admin') throw new HttpError(403, 'Only the host can change this meeting');
    const data = {};
    if (req.body.title) data.title = String(req.body.title).slice(0, 200);
    if ('description' in req.body) data.description = req.body.description || null;
    if ('scheduled_at' in req.body) data.scheduled_at = req.body.scheduled_at ? String(req.body.scheduled_at).replace('T', ' ').slice(0, 19) : null;
    if (req.body.duration_min) data.duration_min = Math.min(Math.max(Number(req.body.duration_min) || 30, 5), 600);
    if (req.body.status === 'cancelled') data.status = 'cancelled';
    if ('is_public' in req.body) data.is_public = req.body.is_public ? 1 : 0;
    if (data.scheduled_at && m.status !== 'live') Object.assign(data, { status: data.status || 'scheduled', reminded: 0 });
    if (Object.keys(data).length) await query('UPDATE meetings SET ? WHERE id = ?', [data, m.id]);
    if (data.is_public === 0 && m.is_public) rt.kickGuests(m.id, req.user.name);
    const invitees = (Array.isArray(req.body.invitee_ids) ? req.body.invitee_ids : []).map(Number).filter(Boolean);
    if (invitees.length) await query('INSERT IGNORE INTO meeting_invites (meeting_id, user_id) VALUES ?', [invitees.map((id) => [m.id, id])]);
    const audience = (await meetingAudience(m)).filter((id) => id !== req.user.id);
    if (data.status === 'cancelled' && audience.length) fire(notifyUsers(audience, { title: `❌ “${m.title}” was cancelled`, body: `by ${req.user.name}`, link: '/admin/meetings', type: 'meeting' }));
    rt.emitToUsers(audience, 'meet:changed', {});
    res.json({ ok: true });
  })
);

router.delete(
  '/meetings/:code',
  asyncHandler(async (req, res) => {
    const m = await one('SELECT * FROM meetings WHERE code = ?', [req.params.code]);
    if (!m) throw new HttpError(404, 'Meeting not found');
    if (m.host_id !== req.user.id && req.user.role !== 'admin') throw new HttpError(403, 'Only the host can delete this meeting');
    const recs = await query('SELECT file_path FROM meeting_recordings WHERE meeting_id = ?', [m.id]);
    await query('DELETE FROM meetings WHERE id = ?', [m.id]);
    recs.forEach((r) => fs.promises.unlink(path.join(UPLOAD_ROOT, r.file_path)).catch(() => {}));
    res.json({ ok: true });
  })
);

// --------------------------------------------------------------- recordings & transcript
const recordingFile = (rec) => {
  const full = path.join(UPLOAD_ROOT, rec.file_path);
  return full.startsWith(path.join(UPLOAD_ROOT, 'meetings')) ? full : null;
};

/** Marks a recording as ready (or drops it when nothing was uploaded) and tells the audience */
async function finalizeRecording(rec, durationSec) {
  const full = recordingFile(rec);
  const size = full && fs.existsSync(full) ? fs.statSync(full).size : 0;
  if (!size) {
    await query('DELETE FROM meeting_recordings WHERE id = ?', [rec.id]);
    return null;
  }
  const started = new Date(String(rec.started_at).replace(' ', 'T'));
  const secs = Math.max(1, Math.round(Number(durationSec) || (Date.now() - started) / 1000));
  if (rec.mime === 'video/webm') await fixWebmDuration(full, secs * 1000).catch((e) => console.error('[recording] duration', e.message));
  await query("UPDATE meeting_recordings SET status = 'ready', size = ?, duration_sec = ?, ended_at = NOW() WHERE id = ?", [fs.statSync(full).size, secs, rec.id]);
  const m = await one('SELECT * FROM meetings WHERE id = ?', [rec.meeting_id]);
  if (m) {
    const audience = await meetingAudience(m);
    rt.emitToUsers(audience, 'meet:changed', {});
    fire(notifyUsers(audience, { title: `🎬 Recording of “${m.title}” is ready`, body: 'Watch or download it from Meetings', link: '/admin/meetings?scope=past', type: 'meeting' }));
  }
  return rec.id;
}

/** Recordings whose browser stopped uploading (tab closed, network lost) are finished by cron */
async function finalizeStaleRecordings() {
  const stale = await query("SELECT * FROM meeting_recordings WHERE status = 'recording' AND COALESCE(updated_at, started_at) < NOW() - INTERVAL 3 MINUTE");
  for (const rec of stale) {
    if (rt.activeRecordingId(rec.meeting_id) === rec.id) continue;
    await finalizeRecording(rec).catch((e) => console.error('[recording] finalize', e.message));
  }
}

async function ownRecording(req) {
  const rec = await one('SELECT * FROM meeting_recordings WHERE id = ?', [req.params.id]);
  if (!rec) throw new HttpError(404, 'Recording not found');
  if (rec.user_id !== req.user.id) throw new HttpError(403, 'Not your recording');
  return rec;
}

/** Recording upload: the recorder sends a chunk every few seconds, in order */
router.post(
  '/recordings/:id/chunk',
  express.raw({ type: () => true, limit: '64mb' }),
  asyncHandler(async (req, res) => {
    const rec = await ownRecording(req);
    if (rec.status !== 'recording') throw new HttpError(409, 'This recording has already finished');
    const seq = Number(req.query.seq);
    if (seq < rec.chunks) return res.json({ ok: true, duplicate: true });
    if (seq !== rec.chunks) throw new HttpError(409, `Expected chunk ${rec.chunks}`);
    const full = recordingFile(rec);
    if (!full) throw new HttpError(400, 'Bad recording path');
    if (Buffer.isBuffer(req.body) && req.body.length) await fs.promises.appendFile(full, req.body);
    await query('UPDATE meeting_recordings SET chunks = chunks + 1, size = size + ?, updated_at = NOW() WHERE id = ?', [Buffer.isBuffer(req.body) ? req.body.length : 0, rec.id]);
    res.json({ ok: true });
  })
);

router.post(
  '/recordings/:id/finish',
  asyncHandler(async (req, res) => {
    const rec = await ownRecording(req);
    if (rec.status !== 'recording') return res.json({ ok: true });
    const id = await finalizeRecording(rec, req.body.duration_sec);
    res.json({ ok: true, id });
  })
);

/** Watch / download (anyone who can see the meeting) */
router.get(
  '/recordings/:id/file',
  asyncHandler(async (req, res) => {
    const rec = await one('SELECT r.*, m.title FROM meeting_recordings r JOIN meetings m ON m.id = r.meeting_id WHERE r.id = ?', [req.params.id]);
    if (!rec) throw new HttpError(404, 'Recording not found');
    const m = await one('SELECT * FROM meetings WHERE id = ?', [rec.meeting_id]);
    if (!(await canSeeMeeting(m, req.user))) throw new HttpError(403, 'You were not part of this meeting');
    const full = recordingFile(rec);
    if (!full || !fs.existsSync(full)) throw new HttpError(404, 'Recording file not found');
    const ext = rec.mime === 'video/mp4' ? 'mp4' : 'webm';
    const name = `${String(rec.title || 'meeting').replace(/[^\w\- ]+/g, '').trim() || 'meeting'} - ${String(rec.started_at).slice(0, 16).replace(':', '.')}.${ext}`;
    res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(name)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.type(rec.mime);
    res.sendFile(full);
  })
);

router.delete(
  '/recordings/:id',
  asyncHandler(async (req, res) => {
    const rec = await one('SELECT * FROM meeting_recordings WHERE id = ?', [req.params.id]);
    if (!rec) throw new HttpError(404, 'Recording not found');
    const m = await one('SELECT * FROM meetings WHERE id = ?', [rec.meeting_id]);
    if (!canManageMeeting(m, req.user) && rec.user_id !== req.user.id) throw new HttpError(403, 'Only the host can delete recordings');
    await query('DELETE FROM meeting_recordings WHERE id = ?', [rec.id]);
    const full = recordingFile(rec);
    if (full) fs.promises.unlink(full).catch(() => {});
    res.json({ ok: true });
  })
);

/** Recordings, transcript and AI summary of a meeting */
router.get(
  '/meetings/:code/notes',
  asyncHandler(async (req, res) => {
    const m = await one('SELECT * FROM meetings WHERE code = ?', [req.params.code]);
    if (!m) throw new HttpError(404, 'Meeting not found');
    if (!(await canSeeMeeting(m, req.user))) throw new HttpError(403, 'You were not part of this meeting');
    const recordings = await query(`SELECT r.id, r.mime, r.size, r.duration_sec, r.status, r.started_at, r.ended_at, u.name AS recorded_by
      FROM meeting_recordings r LEFT JOIN users u ON u.id = r.user_id WHERE r.meeting_id = ? ORDER BY r.started_at`, [m.id]);
    const transcript = await query('SELECT id, user_id, speaker_name, text, spoken_at FROM meeting_transcripts WHERE meeting_id = ? ORDER BY spoken_at, id', [m.id]);
    res.json({ recordings, transcript, summary: m.ai_summary, can_manage: canManageMeeting(m, req.user) });
  })
);

router.delete(
  '/meetings/:code/transcript',
  asyncHandler(async (req, res) => {
    const m = await one('SELECT * FROM meetings WHERE code = ?', [req.params.code]);
    if (!m) throw new HttpError(404, 'Meeting not found');
    if (!canManageMeeting(m, req.user)) throw new HttpError(403, 'Only the host can delete the transcript');
    await query('DELETE FROM meeting_transcripts WHERE meeting_id = ?', [m.id]);
    await query('UPDATE meetings SET ai_summary = NULL WHERE id = ?', [m.id]);
    res.json({ ok: true });
  })
);

/** AI summary of the transcript: overview, decisions and action items */
router.post(
  '/meetings/:code/summary',
  asyncHandler(async (req, res) => {
    const m = await one('SELECT * FROM meetings WHERE code = ?', [req.params.code]);
    if (!m) throw new HttpError(404, 'Meeting not found');
    if (!(await canSeeMeeting(m, req.user))) throw new HttpError(403, 'You were not part of this meeting');
    const lines = await query('SELECT speaker_name, text, spoken_at FROM meeting_transcripts WHERE meeting_id = ? ORDER BY spoken_at, id', [m.id]);
    if (!lines.length) throw new HttpError(400, 'This meeting has no transcript yet');
    let text = lines.map((l) => `[${String(l.spoken_at).slice(11, 16)}] ${l.speaker_name}: ${l.text}`).join('\n');
    if (text.length > 400000) text = text.slice(-400000);
    const { getClient, MODEL } = require('../services/ai');
    const client = await getClient();
    const out = await client.messages.create({
      model: MODEL,
      max_tokens: 2000,
      system: 'You write concise, accurate meeting notes from automatic speech-to-text transcripts, which can contain recognition mistakes. Use only what the transcript says. Write in the language most of the meeting used.',
      messages: [{
        role: 'user',
        content: `Meeting: ${m.title}${m.description ? `\nAgenda: ${m.description}` : ''}\n\nTranscript:\n${text}\n\nWrite the notes in Markdown with these sections: **Summary** (3-5 sentences), **Key points** (bullets), **Decisions** (bullets, or "None recorded"), **Action items** (bullets as "Owner – task – due date if mentioned", or "None recorded").`,
      }],
    });
    const summary = out.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    await query('UPDATE meetings SET ai_summary = ? WHERE id = ?', [summary, m.id]);
    res.json({ summary });
  })
);

/** Called every minute by cron: remind invitees 10 minutes before a scheduled meeting */
async function meetingReminders() {
  await finalizeStaleRecordings().catch((e) => console.error('[recording] stale', e.message));
  const due = await query("SELECT * FROM meetings WHERE status = 'scheduled' AND reminded = 0 AND scheduled_at IS NOT NULL AND scheduled_at <= NOW() + INTERVAL 10 MINUTE AND scheduled_at >= NOW() - INTERVAL 5 MINUTE");
  for (const m of due) {
    await query('UPDATE meetings SET reminded = 1 WHERE id = ?', [m.id]);
    const audience = await meetingAudience(m);
    const mins = Math.max(0, Math.round((new Date(m.scheduled_at.replace(' ', 'T')) - Date.now()) / 60000));
    await notifyUsers(audience, { title: `⏰ “${m.title}” ${mins ? `starts in ${mins} min` : 'is starting now'}`, body: 'Tap to join the meeting', link: `/admin/meet/${m.code}`, type: 'meeting', data: { meeting_code: m.code } });
  }
}

module.exports = router;
module.exports.meetingReminders = meetingReminders;
module.exports.iceServers = iceServers;
