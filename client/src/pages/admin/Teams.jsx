import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  ArrowLeft, AtSign, Bell, BellOff, CalendarPlus, Check, CornerUpLeft, Download, File as FileIcon, FileImage, FileText, FileVideo, FolderKanban, Hash,
  Loader2, LogOut, MessageSquarePlus, MessagesSquare, MoreHorizontal, Paperclip, Pencil, Plus, Search, Send, Settings2, Smile, Trash2, UserPlus,
  Users, Video, X, Compass, Lock, Globe,
} from 'lucide-react';
import api, { API_BASE, errMsg, getToken } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { useRealtime } from '../../context/RealtimeContext';
import { Avatar, EmptyState, Field, Modal, Spinner, Tabs, useConfirm } from '../../components/ui';
import { cn } from '../../lib/utils';

export const fileHref = (id, download = false) => `${API_BASE}/api/teams/files/${id}?token=${getToken() || ''}${download ? '&download=1' : ''}`;
const parseDate = (v) => new Date(String(v).replace(' ', 'T'));
const QUICK = ['👍', '❤️', '😂', '🎉', '😮', '🙏'];
const EMOJI = '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 😉 😊 😇 🥰 😍 🤩 😘 😋 😜 🤪 🤗 🤭 🤫 🤔 🤐 😐 😏 😒 🙄 😬 😌 😔 😴 😷 🤒 🥳 😎 🤓 😕 😟 😮 😲 😳 🥺 😢 😭 😱 😤 😡 👍 👎 👌 ✌️ 🤞 🤝 🙏 👏 🙌 💪 👋 👀 🧠 ❤️ 🧡 💛 💚 💙 💜 🔥 ⭐ ✨ 🎉 🎊 ✅ ❌ ⚠️ 💯 🚀 💡 📌 📎 📅 ⏰ ☕ 🍕 🎂 🏆'.split(' ');

function fmtSize(n) {
  if (!n) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

function dayLabel(d) {
  const t = new Date();
  const y = new Date();
  y.setDate(t.getDate() - 1);
  if (d.toDateString() === t.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: d.getFullYear() === t.getFullYear() ? undefined : 'numeric' });
}

function shortTime(v) {
  if (!v) return '';
  const d = parseDate(v);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
  if (now - d < 6 * 86400000) return d.toLocaleDateString('en-IN', { weekday: 'short' });
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

/** Plain text → links and @mentions, without HTML injection */
function RichText({ text, me }) {
  if (!text) return null;
  const parts = String(text).split(/(https?:\/\/[^\s<]+|@[\w.]+)/g);
  return parts.map((p, i) => {
    if (/^https?:\/\//.test(p)) return <a key={i} href={p} target="_blank" rel="noreferrer noopener" className="break-all text-brand-600 underline hover:text-brand-700">{p}</a>;
    if (p.startsWith('@') && p.length > 1) {
      const self = me && me.name.toLowerCase().startsWith(p.slice(1).toLowerCase());
      return <span key={i} className={cn('rounded px-0.5 font-semibold', self ? 'bg-amber-100 text-amber-800' : 'text-brand-700')}>{p}</span>;
    }
    return <Fragment key={i}>{p}</Fragment>;
  });
}

export function ChannelIcon({ c, size = 'h-10 w-10' }) {
  const { online } = useRealtime();
  if (c.type === 'direct') {
    const o = c.others?.[0] || {};
    return (
      <div className="relative shrink-0">
        <Avatar src={o.avatar} name={o.name || c.display_name} size={size} />
        <span className={cn('absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-white', online.has(o.id) ? 'bg-emerald-500' : 'bg-slate-300')} />
      </div>
    );
  }
  const I = c.type === 'project' ? FolderKanban : c.type === 'group' ? Users : Hash;
  const tone = c.type === 'project' ? 'from-violet-500 to-indigo-600' : c.type === 'group' ? 'from-sky-500 to-cyan-600' : 'from-brand-500 to-brand-700';
  return (
    <div className={cn('flex shrink-0 items-center justify-center rounded-xl bg-gradient-to-br text-white', tone, size)}>
      <I className="h-5 w-5" />
    </div>
  );
}

/* ------------------------------------------------------------------ people picker */
export function PeoplePicker({ value = [], onChange, single = false, exclude = [] }) {
  const { online } = useRealtime();
  const [users, setUsers] = useState(null);
  const [q, setQ] = useState('');
  useEffect(() => {
    api.get('/teams/users').then(({ data }) => setUsers(data)).catch(() => setUsers([]));
  }, []);
  const list = (users || []).filter((u) => !exclude.includes(u.id) && `${u.name} ${u.email} ${u.designation || ''}`.toLowerCase().includes(q.toLowerCase()));
  const toggle = (id) => (single ? onChange([id]) : onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]));
  return (
    <div>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input className="input pl-9" placeholder="Search people…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      </div>
      {!single && value.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {value.map((id) => {
            const u = (users || []).find((x) => x.id === id);
            return u ? (
              <span key={id} className="inline-flex items-center gap-1 rounded-full bg-brand-50 py-0.5 pl-2.5 pr-1 text-xs font-medium text-brand-700">
                {u.name}
                <button type="button" onClick={() => toggle(id)} className="rounded-full p-0.5 hover:bg-brand-100"><X className="h-3 w-3" /></button>
              </span>
            ) : null;
          })}
        </div>
      )}
      <div className="mt-2 max-h-72 overflow-y-auto rounded-xl border border-slate-200 thin-scroll">
        {!users && <div className="p-6 text-center"><Spinner /></div>}
        {users && !list.length && <p className="p-6 text-center text-sm text-slate-500">No one found</p>}
        {list.map((u) => (
          <button type="button" key={u.id} onClick={() => toggle(u.id)} className={cn('flex w-full items-center gap-3 border-b border-slate-100 px-3 py-2 text-left last:border-0 hover:bg-slate-50', value.includes(u.id) && 'bg-brand-50/60')}>
            <div className="relative">
              <Avatar src={u.avatar} name={u.name} size="h-8 w-8" />
              <span className={cn('absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full border-2 border-white', online.has(u.id) ? 'bg-emerald-500' : 'bg-slate-300')} />
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-navy-900">{u.name}</p>
              <p className="truncate text-xs text-slate-500">{u.designation || u.role} · {u.email}</p>
            </div>
            {value.includes(u.id) && <Check className="h-4 w-4 text-brand-600" />}
          </button>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ new conversation */
function NewConversation({ open, onClose, initial = 'direct', onCreated }) {
  const { user } = useAuth();
  const [type, setType] = useState(initial);
  const [members, setMembers] = useState([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [projects, setProjects] = useState(null);
  const [projectId, setProjectId] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setType(initial);
      setMembers([]);
      setName('');
      setDescription('');
      setProjectId('');
    }
  }, [open, initial]);
  useEffect(() => {
    if (open && type === 'project' && !projects) api.get('/teams/projects').then(({ data }) => setProjects(data)).catch(() => setProjects([]));
  }, [open, type, projects]);

  const submit = async () => {
    setBusy(true);
    try {
      const { data } = await api.post('/teams/channels', { type, name, description, project_id: projectId || undefined, member_ids: members });
      onCreated(data.id);
      onClose();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  const ready = type === 'direct' ? members.length === 1 : type === 'group' ? members.length >= 2 : type === 'team' ? name.trim() : projectId;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New conversation"
      size="max-w-lg"
      footer={
        <>
          <button className="btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={!ready || busy} onClick={submit}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />} {type === 'direct' ? 'Start chat' : type === 'project' ? 'Open project channel' : 'Create'}
          </button>
        </>
      }
    >
      <Tabs
        className="mb-4"
        value={type}
        onChange={(t) => {
          setType(t);
          setMembers((m) => (t === 'direct' ? m.slice(0, 1) : m));
        }}
        tabs={[{ value: 'direct', label: 'Chat' }, { value: 'group', label: 'Group chat' }, { value: 'team', label: 'Team' }, { value: 'project', label: 'Project' }]}
      />
      {type === 'project' ? (
        <div className="space-y-3">
          <p className="text-sm text-slate-500">Everyone assigned to the project is added to its channel automatically.</p>
          {!projects ? <Spinner /> : !projects.length ? <p className="text-sm text-slate-500">You are not on any project yet.</p> : (
            <div className="max-h-80 space-y-1.5 overflow-y-auto thin-scroll">
              {projects.map((p) => (
                <button key={p.id} type="button" onClick={() => setProjectId(p.id)} className={cn('flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left', projectId === p.id ? 'border-brand-500 bg-brand-50' : 'border-slate-200 hover:bg-slate-50')}>
                  <FolderKanban className="h-5 w-5 text-violet-600" />
                  <span className="flex-1 text-sm font-medium">{p.name}</span>
                  {p.channel_id ? <span className="text-xs text-slate-500">has a channel</span> : <span className="text-xs capitalize text-slate-400">{String(p.status || '').replace('_', ' ')}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {(type === 'team' || type === 'group') && (
            <Field label={type === 'team' ? 'Team name' : 'Group name (optional)'} required={type === 'team'}>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={type === 'team' ? 'e.g. Design, Marketing, Flutter devs' : 'e.g. Launch squad'} />
            </Field>
          )}
          {type === 'team' && (
            <Field label="Description">
              <input className="input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What is this team about?" />
            </Field>
          )}
          <Field label={type === 'direct' ? 'Chat with' : type === 'team' ? 'Members (others can join from Browse teams)' : 'People'}>
            <PeoplePicker value={members} onChange={setMembers} single={type === 'direct'} exclude={[user.id]} />
          </Field>
        </div>
      )}
    </Modal>
  );
}

function BrowseTeams({ open, onClose, onJoined }) {
  const [rows, setRows] = useState(null);
  useEffect(() => {
    if (open) api.get('/teams/channels/browse').then(({ data }) => setRows(data)).catch(() => setRows([]));
  }, [open]);
  const join = async (id) => {
    try {
      await api.post(`/teams/channels/${id}/join`);
      onJoined(id);
      onClose();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Browse teams" size="max-w-lg">
      {!rows ? <Spinner /> : !rows.length ? <EmptyState icon={Compass} title="You are in every team" text="Create a new team to get one started." /> : (
        <div className="space-y-2">
          {rows.map((t) => (
            <div key={t.id} className="flex items-center gap-3 rounded-xl border border-slate-200 p-3">
              <ChannelIcon c={t} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold text-navy-900">{t.name}</p>
                <p className="truncate text-xs text-slate-500">{t.description || `${t.member_count} members`}</p>
              </div>
              <button className="btn-primary btn-sm" onClick={() => join(t.id)}>Join</button>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

/* ------------------------------------------------------------------ schedule meeting */
/** Internal (team members only) or public (anyone with the link, no account) */
export function AccessChoice({ value, onChange }) {
  const opts = [
    ['internal', Lock, 'Internal', 'Only people signed in to the panel can join'],
    ['public', Globe, 'Public', 'Anyone with the link can join as a guest, no account needed'],
  ];
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {opts.map(([v, I, t, d]) => (
        <button
          key={v}
          type="button"
          onClick={() => onChange(v)}
          className={cn('flex items-start gap-3 rounded-xl border p-3 text-left transition', value === v ? 'border-brand-500 bg-brand-50 ring-1 ring-brand-500' : 'border-slate-200 hover:bg-slate-50')}
        >
          <span className={cn('rounded-lg p-2', value === v ? 'bg-brand-600 text-white' : 'bg-slate-100 text-slate-500')}><I className="h-4 w-4" /></span>
          <span><span className="block text-sm font-semibold text-navy-900">{t}</span><span className="text-xs text-slate-500">{d}</span></span>
        </button>
      ))}
    </div>
  );
}

export function ScheduleMeeting({ open, onClose, channelId, onDone }) {
  const { user } = useAuth();
  const now = new Date(Date.now() + 30 * 60000);
  now.setMinutes(Math.ceil(now.getMinutes() / 15) * 15, 0, 0);
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const [f, setF] = useState({ title: '', description: '', scheduled_at: local, duration_min: 30, access: 'internal' });
  const [invitees, setInvitees] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setF({ title: '', description: '', scheduled_at: local, duration_min: 30, access: 'internal' });
      setInvitees([]);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const submit = async () => {
    if (!f.title.trim()) return toast.error('Give the meeting a title');
    setBusy(true);
    try {
      const { data } = await api.post('/teams/meetings', { ...f, channel_id: channelId, invitee_ids: invitees });
      toast.success('Meeting scheduled, invitations sent');
      onDone?.(data);
      onClose();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Schedule a meeting"
      size="max-w-lg"
      footer={
        <>
          <button className="btn-outline" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={busy} onClick={submit}>{busy && <Loader2 className="h-4 w-4 animate-spin" />} Schedule</button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Title" required>
          <input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. Sprint planning" autoFocus />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Date & time" required>
            <input type="datetime-local" className="input" value={f.scheduled_at} onChange={(e) => setF({ ...f, scheduled_at: e.target.value })} />
          </Field>
          <Field label="Duration">
            <select className="input" value={f.duration_min} onChange={(e) => setF({ ...f, duration_min: Number(e.target.value) })}>
              {[15, 30, 45, 60, 90, 120, 180].map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? 's' : ''}`}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Who can join">
          <AccessChoice value={f.access} onChange={(access) => setF({ ...f, access })} />
        </Field>
        <Field label="Agenda">
          <textarea className="input" rows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
        </Field>
        <Field label={channelId ? 'Invite more people (channel members are invited already)' : 'Invite people'}>
          <PeoplePicker value={invitees} onChange={setInvitees} exclude={[user.id]} />
        </Field>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ message bubble */
function FileBlock({ m }) {
  const mime = m.file_mime || '';
  if (/^image\/(png|jpe?g|gif|webp)/.test(mime)) {
    return (
      <a href={fileHref(m.id)} target="_blank" rel="noreferrer" className="mt-1 block w-fit overflow-hidden rounded-xl border border-slate-200">
        <img src={fileHref(m.id)} alt={m.file_name} loading="lazy" className="max-h-72 max-w-full object-contain sm:max-w-sm" />
      </a>
    );
  }
  if (/^video\/(mp4|webm)/.test(mime)) return <video src={fileHref(m.id)} controls className="mt-1 max-h-72 max-w-full rounded-xl sm:max-w-sm" />;
  if (/^audio\//.test(mime)) return <audio src={fileHref(m.id)} controls className="mt-1 max-w-full" />;
  const I = /pdf|word|document|text|sheet|excel|presentation/.test(mime) ? FileText : /video/.test(mime) ? FileVideo : /image/.test(mime) ? FileImage : FileIcon;
  return (
    <div className="mt-1 flex w-fit max-w-full items-center gap-3 rounded-xl border border-slate-200 bg-white p-2.5 pr-3 sm:min-w-[260px]">
      <div className="rounded-lg bg-brand-50 p-2 text-brand-600"><I className="h-5 w-5" /></div>
      <div className="min-w-0 flex-1">
        <a href={fileHref(m.id)} target="_blank" rel="noreferrer" className="block truncate text-sm font-medium text-navy-900 hover:text-brand-700">{m.file_name}</a>
        <p className="text-xs text-slate-500">{fmtSize(m.file_size)}</p>
      </div>
      <a href={fileHref(m.id, true)} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-brand-700" title="Download"><Download className="h-4 w-4" /></a>
    </div>
  );
}

function MeetingCard({ m }) {
  const mt = m.meeting;
  if (!mt) return <p className="text-sm italic text-slate-500">Meeting was deleted</p>;
  const when = mt.scheduled_at ? parseDate(mt.scheduled_at).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : null;
  return (
    <div className="mt-1 w-fit min-w-[260px] max-w-full rounded-2xl border border-brand-100 bg-gradient-to-br from-brand-50 to-white p-4">
      <div className="flex items-center gap-3">
        <div className={cn('rounded-xl p-2.5 text-white', mt.status === 'live' ? 'bg-emerald-600' : 'bg-brand-600')}><Video className="h-5 w-5" /></div>
        <div className="min-w-0">
          <p className="truncate font-semibold text-navy-900">{mt.title}</p>
          <p className="text-xs text-slate-500">
            {mt.status === 'live' ? <span className="font-semibold text-emerald-600">● Live now</span> : mt.status === 'cancelled' ? 'Cancelled' : mt.status === 'ended' ? 'Ended' : when || 'Meeting'}
          </p>
        </div>
      </div>
      {mt.status !== 'cancelled' && (
        <Link to={`/admin/meet/${mt.code}`} className="btn-primary btn-sm mt-3 w-full">
          <Video className="h-4 w-4" /> {mt.status === 'live' ? 'Join now' : 'Join meeting'}
        </Link>
      )}
    </div>
  );
}

function Message({ m, me, grouped, canModerate, onReply, onEdit, onDelete, onReact, users }) {
  const [picker, setPicker] = useState(false);
  const mine = m.user_id === me.id;
  if (m.type === 'system') {
    return <div className="my-2 text-center text-xs text-slate-500"><span className="rounded-full bg-slate-100 px-3 py-1">{m.body}</span></div>;
  }
  const t = parseDate(m.created_at);
  const reactions = Object.entries(m.reactions || {});
  return (
    <div className={cn('group relative flex gap-3 rounded-xl px-2 py-0.5 hover:bg-slate-50', !grouped && 'mt-3')}>
      <div className="w-9 shrink-0">
        {!grouped ? <Avatar src={m.user_avatar} name={m.user_name} size="h-9 w-9" /> : (
          <span className="invisible block pt-1 text-right text-[10px] text-slate-400 group-hover:visible">{t.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</span>
        )}
      </div>
      <div className="min-w-0 flex-1">
        {!grouped && (
          <p className="flex items-baseline gap-2">
            <span className="text-sm font-semibold text-navy-900">{m.user_name || 'Deleted user'}</span>
            <span className="text-[11px] text-slate-400">{t.toLocaleString('en-IN', { hour: 'numeric', minute: '2-digit' })}</span>
          </p>
        )}
        {m.reply && (
          <div className="mb-1 mt-0.5 max-w-md border-l-2 border-brand-300 pl-2 text-xs text-slate-500">
            <span className="font-semibold text-slate-600">{m.reply.user_name}</span>{' '}
            <span className="line-clamp-1">{m.reply.type === 'file' ? `📎 ${m.reply.file_name}` : m.reply.body || 'Message deleted'}</span>
          </div>
        )}
        {m.deleted_at ? (
          <p className="text-sm italic text-slate-400">This message was deleted</p>
        ) : (
          <>
            {m.type === 'meeting' && <p className="text-sm text-slate-600">{m.body}</p>}
            {m.body && m.type !== 'meeting' && (
              <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-800">
                <RichText text={m.body} me={me} />
                {m.edited_at && <span className="ml-1 text-[11px] text-slate-400">(edited)</span>}
              </p>
            )}
            {m.type === 'file' && <FileBlock m={m} />}
            {m.type === 'meeting' && <MeetingCard m={m} />}
          </>
        )}
        {reactions.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {reactions.map(([emoji, ids]) => (
              <button
                key={emoji}
                onClick={() => onReact(m, emoji)}
                title={ids.map((id) => users[id]?.name || 'Someone').join(', ')}
                className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs', ids.includes(me.id) ? 'border-brand-300 bg-brand-50 text-brand-700' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300')}
              >
                {emoji} <span className="font-semibold">{ids.length}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {!m.deleted_at && (
        <div className="absolute -top-3 right-2 z-10 hidden items-center gap-0.5 rounded-xl border border-slate-200 bg-white p-0.5 shadow-sm group-hover:flex">
          {QUICK.slice(0, 3).map((e) => (
            <button key={e} onClick={() => onReact(m, e)} className="rounded-lg px-1.5 py-1 text-sm hover:bg-slate-100">{e}</button>
          ))}
          <div className="relative">
            <button onClick={() => setPicker(!picker)} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" title="More reactions"><Smile className="h-4 w-4" /></button>
            {picker && (
              <div className="absolute right-0 top-8 z-20 grid w-56 grid-cols-7 gap-0.5 rounded-xl border border-slate-200 bg-white p-2 shadow-xl" onMouseLeave={() => setPicker(false)}>
                {EMOJI.slice(0, 49).map((e) => (
                  <button key={e} onClick={() => { onReact(m, e); setPicker(false); }} className="rounded p-1 text-lg hover:bg-slate-100">{e}</button>
                ))}
              </div>
            )}
          </div>
          <button onClick={() => onReply(m)} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" title="Reply"><CornerUpLeft className="h-4 w-4" /></button>
          {mine && m.type !== 'meeting' && <button onClick={() => onEdit(m)} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" title="Edit"><Pencil className="h-4 w-4" /></button>}
          {(mine || canModerate) && <button onClick={() => onDelete(m)} className="rounded-lg p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-600" title="Delete"><Trash2 className="h-4 w-4" /></button>}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ composer */
function Composer({ channel, replyTo, setReplyTo, editing, setEditing, onSent }) {
  const { socket } = useRealtime();
  const [text, setText] = useState('');
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(false);
  const [emoji, setEmoji] = useState(false);
  const [mention, setMention] = useState(null);
  const ta = useRef();
  const fileInput = useRef();
  const typingAt = useRef(0);

  useEffect(() => {
    if (editing) {
      setText(editing.body || '');
      setTimeout(() => ta.current?.focus(), 0);
    }
  }, [editing]);
  useEffect(() => {
    setText('');
    setFiles([]);
  }, [channel.id]);
  useLayoutEffect(() => {
    if (!ta.current) return;
    ta.current.style.height = 'auto';
    ta.current.style.height = `${Math.min(ta.current.scrollHeight, 200)}px`;
  }, [text]);
  useEffect(() => {
    if (replyTo) ta.current?.focus();
  }, [replyTo]);

  const others = (channel.members || []).filter((u) => mention !== null && u.name.toLowerCase().includes(mention.toLowerCase())).slice(0, 6);

  const onChange = (e) => {
    const v = e.target.value;
    setText(v);
    const before = v.slice(0, e.target.selectionStart);
    const at = before.match(/(?:^|\s)@([\w.]*)$/);
    setMention(at && channel.type !== 'direct' ? at[1] : null);
    if (socket && Date.now() - typingAt.current > 2500) {
      typingAt.current = Date.now();
      socket.emit('chat:typing', { channelId: channel.id, typing: true });
    }
  };

  const pickMention = (u) => {
    const pos = ta.current.selectionStart;
    const before = text.slice(0, pos).replace(/@([\w.]*)$/, `@${u.name.split(' ')[0]} `);
    setText(before + text.slice(pos));
    setMention(null);
    ta.current.focus();
  };

  const send = async () => {
    const body = text.trim();
    if (busy || (!body && !files.length)) return;
    setBusy(true);
    try {
      if (editing) {
        await api.put(`/teams/messages/${editing.id}`, { body });
        setEditing(null);
      } else if (files.length) {
        const fd = new FormData();
        files.forEach((f) => fd.append('files', f));
        if (body) fd.append('body', body);
        const { data } = await api.post(`/teams/channels/${channel.id}/files`, fd);
        data.forEach(onSent);
        setFiles([]);
      } else {
        const { data } = await api.post(`/teams/channels/${channel.id}/messages`, { body, reply_to: replyTo?.id });
        onSent(data);
      }
      setText('');
      setReplyTo(null);
      typingAt.current = 0;
      socket?.emit('chat:typing', { channelId: channel.id, typing: false });
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
      ta.current?.focus();
    }
  };

  const onKey = (e) => {
    if (mention !== null && others.length && (e.key === 'Enter' || e.key === 'Tab')) {
      e.preventDefault();
      pickMention(others[0]);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
    if (e.key === 'Escape') {
      setEditing(null);
      setReplyTo(null);
      setMention(null);
      if (editing) setText('');
    }
  };

  const addFiles = (list) => {
    const arr = [...list].filter((f) => {
      if (f.size > 50 * 1024 * 1024) {
        toast.error(`${f.name} is larger than 50 MB`);
        return false;
      }
      return true;
    });
    setFiles((cur) => [...cur, ...arr].slice(0, 10));
  };

  return (
    <div
      className="border-t border-slate-200 bg-white p-3 sm:px-5"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
      }}
    >
      {(replyTo || editing) && (
        <div className="mb-2 flex items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600">
          {editing ? <Pencil className="h-3.5 w-3.5" /> : <CornerUpLeft className="h-3.5 w-3.5" />}
          <span className="min-w-0 flex-1 truncate">
            {editing ? 'Editing message' : <>Replying to <b>{replyTo.user_name}</b>: {replyTo.type === 'file' ? replyTo.file_name : replyTo.body}</>}
          </span>
          <button onClick={() => { setEditing(null); setReplyTo(null); if (editing) setText(''); }} className="rounded p-0.5 hover:bg-slate-200"><X className="h-3.5 w-3.5" /></button>
        </div>
      )}
      {files.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-2">
          {files.map((f, i) => (
            <span key={`${f.name}-${i}`} className="inline-flex max-w-[220px] items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 py-1.5 pl-2.5 pr-1.5 text-xs">
              <Paperclip className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span className="truncate">{f.name}</span>
              <span className="shrink-0 text-slate-400">{fmtSize(f.size)}</span>
              <button onClick={() => setFiles(files.filter((_, j) => j !== i))} className="rounded p-0.5 hover:bg-slate-200"><X className="h-3 w-3" /></button>
            </span>
          ))}
        </div>
      )}
      <div className="relative flex items-end gap-2 rounded-2xl border border-slate-300 bg-white px-2 py-1.5 focus-within:border-brand-500 focus-within:ring-4 focus-within:ring-brand-500/10">
        {mention !== null && others.length > 0 && (
          <div className="absolute bottom-full left-0 z-20 mb-2 w-64 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
            {others.map((u) => (
              <button key={u.id} onMouseDown={(e) => { e.preventDefault(); pickMention(u); }} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-slate-50">
                <Avatar src={u.avatar} name={u.name} size="h-6 w-6" /> {u.name}
              </button>
            ))}
          </div>
        )}
        {!editing && (
          <>
            <button onClick={() => fileInput.current.click()} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-brand-700" title="Attach files"><Paperclip className="h-5 w-5" /></button>
            <input ref={fileInput} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }} />
          </>
        )}
        <textarea
          ref={ta}
          rows={1}
          value={text}
          onChange={onChange}
          onKeyDown={onKey}
          onPaste={(e) => {
            if (e.clipboardData.files?.length) {
              e.preventDefault();
              addFiles(e.clipboardData.files);
            }
          }}
          placeholder={`Message ${channel.type === 'direct' ? channel.display_name : channel.display_name || 'the group'}`}
          className="max-h-[200px] min-h-[40px] flex-1 resize-none border-0 bg-transparent px-1 py-2 text-sm outline-none focus:ring-0"
        />
        <div className="relative">
          <button onClick={() => setEmoji(!emoji)} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-brand-700" title="Emoji"><Smile className="h-5 w-5" /></button>
          {emoji && (
            <div className="absolute bottom-12 right-0 z-20 grid w-72 grid-cols-8 gap-0.5 rounded-2xl border border-slate-200 bg-white p-2 shadow-xl" onMouseLeave={() => setEmoji(false)}>
              {EMOJI.map((e) => (
                <button key={e} onClick={() => { setText((t) => t + e); ta.current.focus(); }} className="rounded p-1 text-lg hover:bg-slate-100">{e}</button>
              ))}
            </div>
          )}
        </div>
        {channel.type !== 'direct' && (
          <button onClick={() => { setText((t) => `${t}${t && !t.endsWith(' ') ? ' ' : ''}@`); setMention(''); ta.current.focus(); }} className="hidden rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-brand-700 sm:block" title="Mention someone"><AtSign className="h-5 w-5" /></button>
        )}
        <button onClick={send} disabled={busy || (!text.trim() && !files.length)} className="rounded-xl bg-brand-600 p-2.5 text-white transition hover:bg-brand-700 disabled:opacity-40">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : editing ? <Check className="h-4 w-4" /> : <Send className="h-4 w-4" />}
        </button>
      </div>
      <p className="mt-1 hidden px-2 text-[11px] text-slate-400 sm:block">Enter to send · Shift+Enter for a new line · drop or paste files to share</p>
    </div>
  );
}

/* ------------------------------------------------------------------ members / settings panel */
function DetailsPanel({ channel, onClose, reload, onLeft }) {
  const { user } = useAuth();
  const { online } = useRealtime();
  const confirm = useConfirm();
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState([]);
  const [name, setName] = useState(channel.name || '');
  const [description, setDescription] = useState(channel.description || '');
  useEffect(() => {
    setName(channel.name || '');
    setDescription(channel.description || '');
  }, [channel.id, channel.name, channel.description]);

  const add = async (extra = {}) => {
    try {
      const { data } = await api.post(`/teams/channels/${channel.id}/members`, { user_ids: picked, ...extra });
      toast.success(data.added ? `${data.added} added` : 'Everyone is already here');
      setAdding(false);
      setPicked([]);
      reload();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };
  const remove = async (u) => {
    const self = u.id === user.id;
    if (!(await confirm({ title: self ? 'Leave conversation?' : `Remove ${u.name}?`, text: self ? 'You will stop getting its messages.' : 'They will no longer see this conversation.', confirmText: self ? 'Leave' : 'Remove' }))) return;
    try {
      await api.delete(`/teams/channels/${channel.id}/members/${u.id}`);
      if (self) onLeft();
      else reload();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };
  const save = async () => {
    try {
      await api.put(`/teams/channels/${channel.id}`, { name, description });
      toast.success('Saved');
      reload();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };
  const del = async () => {
    if (!(await confirm({ title: 'Delete conversation?', text: 'All messages and shared files in it are deleted for everyone.' }))) return;
    try {
      await api.delete(`/teams/channels/${channel.id}`);
      onLeft();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };
  const canAdd = channel.type === 'group' || channel.can_manage;
  return (
    <aside className="absolute inset-0 z-20 flex flex-col border-l border-slate-200 bg-white lg:static lg:w-80">
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 px-4">
        <p className="font-semibold text-navy-900">Details</p>
        <button onClick={onClose} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></button>
      </div>
      <div className="flex-1 space-y-5 overflow-y-auto p-4 thin-scroll">
        {channel.can_manage && (
          <div className="space-y-2">
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name" />
            <textarea className="input" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Description" />
            <button className="btn-outline btn-sm" onClick={save}>Save</button>
          </div>
        )}
        {!channel.can_manage && channel.description && <p className="text-sm text-slate-600">{channel.description}</p>}
        {channel.project && (
          <Link to={`/admin/projects/${channel.project.id}`} className="flex items-center gap-2 rounded-xl bg-violet-50 px-3 py-2 text-sm font-medium text-violet-700 hover:bg-violet-100">
            <FolderKanban className="h-4 w-4" /> {channel.project.name}
          </Link>
        )}
        <div>
          <div className="mb-2 flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Members · {channel.members.length}</p>
            {canAdd && channel.type !== 'direct' && <button onClick={() => setAdding(!adding)} className="btn-ghost btn-sm"><UserPlus className="h-4 w-4" /> Add</button>}
          </div>
          {adding && (
            <div className="mb-3 space-y-2 rounded-xl border border-slate-200 p-3">
              <PeoplePicker value={picked} onChange={setPicked} exclude={channel.members.map((m) => m.id)} />
              <div className="flex flex-wrap gap-2">
                <button className="btn-primary btn-sm" disabled={!picked.length} onClick={() => add()}>Add {picked.length || ''}</button>
                {channel.project_id && channel.can_manage && <button className="btn-outline btn-sm" onClick={() => add({ sync_project: true })}>Add whole project team</button>}
              </div>
            </div>
          )}
          <div className="space-y-1">
            {channel.members.map((m) => (
              <div key={m.id} className="group flex items-center gap-3 rounded-xl px-2 py-1.5 hover:bg-slate-50">
                <div className="relative">
                  <Avatar src={m.avatar} name={m.name} size="h-8 w-8" />
                  <span className={cn('absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full border-2 border-white', online.has(m.id) ? 'bg-emerald-500' : 'bg-slate-300')} />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{m.name}{m.id === user.id && ' (you)'}</p>
                  <p className="truncate text-xs text-slate-500">{m.member_role === 'owner' ? 'Owner' : m.designation || m.role}</p>
                </div>
                {m.id !== user.id && channel.can_manage && !channel.is_general && (
                  <button onClick={() => remove(m)} className="hidden rounded-lg p-1 text-slate-400 hover:bg-red-50 hover:text-red-600 group-hover:block" title="Remove"><X className="h-4 w-4" /></button>
                )}
              </div>
            ))}
          </div>
        </div>
        <div className="space-y-2 border-t border-slate-100 pt-4">
          {channel.type !== 'direct' && !channel.is_general && (
            <button onClick={() => remove(user)} className="btn-outline btn-sm w-full"><LogOut className="h-4 w-4" /> Leave</button>
          )}
          {channel.can_manage && !channel.is_general && (
            <button onClick={del} className="btn-sm btn w-full border border-red-200 text-red-600 hover:bg-red-50"><Trash2 className="h-4 w-4" /> Delete conversation</button>
          )}
        </div>
      </div>
    </aside>
  );
}

function FilesTab({ channelId }) {
  const [rows, setRows] = useState(null);
  const [q, setQ] = useState('');
  useEffect(() => {
    setRows(null);
    api.get(`/teams/channels/${channelId}/files`).then(({ data }) => setRows(data)).catch(() => setRows([]));
  }, [channelId]);
  if (!rows) return <div className="p-10 text-center"><Spinner /></div>;
  if (!rows.length) return <EmptyState icon={Paperclip} title="No files yet" text="Files shared in the chat show up here." />;
  const list = rows.filter((r) => r.file_name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="p-4 sm:p-6">
      <input className="input mb-4 max-w-sm" placeholder="Search files…" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="card overflow-x-auto">
        <table className="table-x">
          <thead><tr><th>Name</th><th>Shared by</th><th>Date</th><th>Size</th><th /></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {list.map((f) => (
              <tr key={f.id}>
                <td className="max-w-xs truncate"><a href={fileHref(f.id)} target="_blank" rel="noreferrer" className="font-medium text-navy-900 hover:text-brand-700">{f.file_name}</a></td>
                <td>{f.user_name}</td>
                <td>{parseDate(f.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</td>
                <td>{fmtSize(f.file_size)}</td>
                <td><a href={fileHref(f.id, true)} className="text-brand-600 hover:text-brand-700"><Download className="h-4 w-4" /></a></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ conversation */
function Conversation({ channelId, onChannelsChanged, onBack }) {
  const { user } = useAuth();
  const { socket, refreshUnread } = useRealtime();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const [channel, setChannel] = useState(null);
  const [error, setError] = useState(null);
  const [messages, setMessages] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [tab, setTab] = useState('chat');
  const [details, setDetails] = useState(false);
  const [replyTo, setReplyTo] = useState(null);
  const [editing, setEditing] = useState(null);
  const [typing, setTyping] = useState({});
  const [schedule, setSchedule] = useState(false);
  const [starting, setStarting] = useState(false);
  const [search, setSearch] = useState(null);
  const scroller = useRef();
  const stick = useRef(true);
  const restore = useRef(null);

  const loadChannel = useCallback(async () => {
    try {
      const { data } = await api.get(`/teams/channels/${channelId}`);
      setChannel(data);
      setError(null);
    } catch (e) {
      setError(errMsg(e));
    }
  }, [channelId]);

  const markRead = useCallback(async () => {
    try {
      await api.post(`/teams/channels/${channelId}/read`);
      refreshUnread();
      onChannelsChanged({ read: channelId });
    } catch {
      /* ignore */
    }
  }, [channelId, refreshUnread, onChannelsChanged]);

  useEffect(() => {
    setChannel(null);
    setMessages([]);
    setTab('chat');
    setReplyTo(null);
    setEditing(null);
    setTyping({});
    setSearch(null);
    stick.current = true;
    loadChannel();
    api.get(`/teams/channels/${channelId}/messages`).then(({ data }) => {
      setMessages(data.data);
      setHasMore(data.has_more);
      markRead();
    }).catch((e) => setError(errMsg(e)));
  }, [channelId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!socket) return undefined;
    const onMsg = (m) => {
      if (m.channel_id !== Number(channelId)) return;
      setMessages((cur) => (cur.some((x) => x.id === m.id) ? cur : [...cur, m]));
      setTyping((t) => {
        const n = { ...t };
        delete n[m.user_id];
        return n;
      });
      if (document.visibilityState === 'visible') markRead();
    };
    const onUpdate = (m) => m.channel_id === Number(channelId) && setMessages((cur) => cur.map((x) => (x.id === m.id ? m : x)));
    const onReact = (r) => r.channel_id === Number(channelId) && setMessages((cur) => cur.map((x) => (x.id === r.id ? { ...x, reactions: r.reactions } : x)));
    const onTyping = ({ channelId: cid, user: u, typing: on }) => {
      if (cid !== Number(channelId)) return;
      setTyping((t) => {
        const n = { ...t };
        if (on) n[u.id] = { name: u.name, at: Date.now() };
        else delete n[u.id];
        return n;
      });
    };
    const onChannels = (p) => {
      if (p?.removed === Number(channelId)) navigate('/admin/teams');
      else loadChannel();
    };
    const onVisible = () => document.visibilityState === 'visible' && markRead();
    socket.on('chat:message', onMsg);
    socket.on('chat:update', onUpdate);
    socket.on('chat:reactions', onReact);
    socket.on('chat:typing', onTyping);
    socket.on('chat:channels', onChannels);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      socket.off('chat:message', onMsg);
      socket.off('chat:update', onUpdate);
      socket.off('chat:reactions', onReact);
      socket.off('chat:typing', onTyping);
      socket.off('chat:channels', onChannels);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [socket, channelId, markRead, loadChannel, navigate]);

  // typing indicators expire after 6 seconds
  useEffect(() => {
    const t = setInterval(() => setTyping((cur) => Object.fromEntries(Object.entries(cur).filter(([, v]) => Date.now() - v.at < 6000))), 2000);
    return () => clearInterval(t);
  }, []);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (restore.current !== null) {
      el.scrollTop = el.scrollHeight - restore.current;
      restore.current = null;
    } else if (stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, tab, typing]);

  const loadOlder = async () => {
    if (loadingOlder || !hasMore || !messages.length) return;
    setLoadingOlder(true);
    try {
      const { data } = await api.get(`/teams/channels/${channelId}/messages`, { params: { before: messages[0].id } });
      restore.current = scroller.current.scrollHeight - scroller.current.scrollTop;
      setMessages((cur) => [...data.data, ...cur]);
      setHasMore(data.has_more);
    } finally {
      setLoadingOlder(false);
    }
  };

  const onScroll = (e) => {
    const el = e.currentTarget;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    if (el.scrollTop < 80) loadOlder();
  };

  const react = async (m, emoji) => {
    try {
      const { data } = await api.post(`/teams/messages/${m.id}/react`, { emoji });
      setMessages((cur) => cur.map((x) => (x.id === m.id ? { ...x, reactions: data.reactions } : x)));
    } catch (e) {
      toast.error(errMsg(e));
    }
  };
  const del = async (m) => {
    if (!(await confirm({ title: 'Delete message?', text: 'It is removed for everyone in the conversation.' }))) return;
    try {
      const { data } = await api.delete(`/teams/messages/${m.id}`);
      setMessages((cur) => cur.map((x) => (x.id === m.id ? data : x)));
    } catch (e) {
      toast.error(errMsg(e));
    }
  };
  const meetNow = async () => {
    setStarting(true);
    try {
      const { data } = await api.post('/teams/meetings', { channel_id: channelId, start_now: true, title: channel.type === 'direct' ? `Call with ${channel.display_name}` : `${channel.display_name} meeting` });
      navigate(`/admin/meet/${data.code}`);
    } catch (e) {
      toast.error(errMsg(e));
      setStarting(false);
    }
  };
  const toggleMute = async () => {
    await api.put(`/teams/channels/${channelId}`, { muted: !channel.muted });
    setChannel({ ...channel, muted: channel.muted ? 0 : 1 });
    onChannelsChanged();
  };
  const runSearch = async (q) => {
    if (!q) return setSearch(null);
    const { data } = await api.get(`/teams/channels/${channelId}/messages`, { params: { q, limit: 100 } });
    setSearch({ q, rows: data.data });
  };

  const users = useMemo(() => Object.fromEntries((channel?.members || []).map((m) => [m.id, m])), [channel]);

  if (error) return <EmptyState icon={Lock} title="Can't open this conversation" text={error} action={<Link to="/admin/teams" className="btn-outline">Back to chats</Link>} />;
  if (!channel) return <div className="flex flex-1 items-center justify-center"><Spinner className="h-7 w-7" /></div>;

  const typingNames = Object.values(typing).map((t) => t.name.split(' ')[0]);
  const shown = search ? search.rows : messages;
  const subtitle = channel.type === 'direct'
    ? channel.members.find((m) => m.id !== user.id)?.designation || 'Direct chat'
    : `${channel.members.length} members${channel.project ? ` · ${channel.project.name}` : ''}`;

  return (
    <div className="relative flex min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-2 sm:px-4">
          <button onClick={onBack} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 md:hidden"><ArrowLeft className="h-5 w-5" /></button>
          <ChannelIcon c={{ ...channel, others: channel.members.filter((m) => m.id !== user.id) }} size="h-9 w-9" />
          <button onClick={() => setDetails(!details)} className="min-w-0 flex-1 text-left">
            <p className="truncate font-semibold text-navy-900">{channel.display_name}</p>
            <p className="truncate text-xs text-slate-500">{subtitle}</p>
          </button>
          <div className="hidden items-center sm:flex">
            <Tabs value={tab} onChange={setTab} tabs={[{ value: 'chat', label: 'Chat' }, { value: 'files', label: 'Files' }]} className="mr-2" />
          </div>
          <button onClick={meetNow} disabled={starting} className="btn-primary btn-sm" title={channel.type === 'direct' ? 'Video call' : 'Meet now'}>
            {starting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Video className="h-4 w-4" />}
            <span className="hidden lg:inline">{channel.type === 'direct' ? 'Call' : 'Meet now'}</span>
          </button>
          <div className="relative">
            <Menu
              items={[
                { label: 'Schedule meeting', icon: CalendarPlus, onClick: () => setSchedule(true) },
                { label: 'Search messages', icon: Search, onClick: () => setSearch({ q: '', rows: [] }) },
                { label: tab === 'files' ? 'Show chat' : 'Shared files', icon: tab === 'files' ? MessagesSquare : Paperclip, onClick: () => setTab(tab === 'files' ? 'chat' : 'files') },
                { label: channel.muted ? 'Unmute notifications' : 'Mute notifications', icon: channel.muted ? Bell : BellOff, onClick: toggleMute },
                { label: 'Members & settings', icon: Settings2, onClick: () => setDetails(true) },
              ]}
            />
          </div>
        </header>

        {search && (
          <div className="flex items-center gap-2 border-b border-slate-200 bg-amber-50/60 px-4 py-2">
            <Search className="h-4 w-4 text-slate-400" />
            <input autoFocus className="flex-1 bg-transparent text-sm outline-none" placeholder="Search in this conversation and press Enter" defaultValue={search.q} onKeyDown={(e) => e.key === 'Enter' && runSearch(e.currentTarget.value.trim())} />
            {search.q && <span className="text-xs text-slate-500">{search.rows.length} found</span>}
            <button onClick={() => setSearch(null)} className="rounded p-1 hover:bg-amber-100"><X className="h-4 w-4" /></button>
          </div>
        )}

        {tab === 'files' ? (
          <div className="flex-1 overflow-y-auto bg-slate-50/50 thin-scroll"><FilesTab channelId={channelId} /></div>
        ) : (
          <>
            <div ref={scroller} onScroll={search ? undefined : onScroll} className="flex-1 overflow-y-auto bg-white px-2 py-4 sm:px-4 thin-scroll">
              {loadingOlder && <div className="py-2 text-center"><Spinner className="h-4 w-4" /></div>}
              {!hasMore && !search && (
                <div className="mb-6 px-4 pt-6 text-center">
                  <div className="mx-auto mb-3 w-fit"><ChannelIcon c={{ ...channel, others: channel.members.filter((m) => m.id !== user.id) }} size="h-14 w-14" /></div>
                  <p className="font-semibold text-navy-900">{channel.display_name}</p>
                  <p className="text-sm text-slate-500">{channel.description || (channel.type === 'direct' ? 'This is the start of your conversation.' : 'Say hello, share files or start a meeting.')}</p>
                </div>
              )}
              {search && search.q && !search.rows.length && <p className="p-8 text-center text-sm text-slate-500">No messages match “{search.q}”.</p>}
              {shown.map((m, i) => {
                const prev = shown[i - 1];
                const d = parseDate(m.created_at);
                const newDay = !prev || parseDate(prev.created_at).toDateString() !== d.toDateString();
                const grouped = !newDay && prev && prev.user_id === m.user_id && prev.type !== 'system' && m.type !== 'system' && !m.reply && d - parseDate(prev.created_at) < 5 * 60000;
                return (
                  <Fragment key={m.id}>
                    {newDay && (
                      <div className="my-4 flex items-center gap-3 text-xs font-medium text-slate-400">
                        <span className="h-px flex-1 bg-slate-200" /> {dayLabel(d)} <span className="h-px flex-1 bg-slate-200" />
                      </div>
                    )}
                    <Message m={m} me={user} grouped={grouped} canModerate={channel.can_manage} users={users} onReply={setReplyTo} onEdit={setEditing} onDelete={del} onReact={react} />
                  </Fragment>
                );
              })}
            </div>
            <div className="h-5 bg-white px-6 text-xs italic text-slate-500">
              {typingNames.length > 0 && `${typingNames.slice(0, 3).join(', ')} ${typingNames.length > 1 ? 'are' : 'is'} typing…`}
            </div>
            <Composer
              channel={channel}
              replyTo={replyTo}
              setReplyTo={setReplyTo}
              editing={editing}
              setEditing={setEditing}
              onSent={(m) => {
                stick.current = true;
                setMessages((cur) => (cur.some((x) => x.id === m.id) ? cur : [...cur, m]));
                onChannelsChanged();
              }}
            />
          </>
        )}
      </div>
      {details && <DetailsPanel channel={channel} onClose={() => setDetails(false)} reload={loadChannel} onLeft={() => { onChannelsChanged(); navigate('/admin/teams'); }} />}
      <ScheduleMeeting open={schedule} onClose={() => setSchedule(false)} channelId={channelId} />
    </div>
  );
}

function Menu({ items }) {
  const [open, setOpen] = useState(false);
  const ref = useRef();
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => !ref.current?.contains(e.target) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen(!open)} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><MoreHorizontal className="h-5 w-5" /></button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-56 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-xl">
          {items.map((it) => (
            <button key={it.label} onClick={() => { setOpen(false); it.onClick(); }} className="flex w-full items-center gap-2.5 px-4 py-2 text-left text-sm text-slate-700 hover:bg-slate-50">
              <it.icon className="h-4 w-4 text-slate-500" /> {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ page */
export default function Teams() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { socket } = useRealtime();
  const [channels, setChannels] = useState(null);
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(null);
  const [browse, setBrowse] = useState(false);
  const [plus, setPlus] = useState(false);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/teams/channels');
      setChannels(data);
    } catch (e) {
      toast.error(errMsg(e));
      setChannels([]);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const onChanged = useCallback((p) => {
    if (p?.read) setChannels((cur) => cur && cur.map((c) => (c.id === Number(p.read) ? { ...c, unread: 0 } : c)));
    else load();
  }, [load]);

  useEffect(() => {
    if (!socket) return undefined;
    const onMsg = (m) => {
      setChannels((cur) => {
        if (!cur) return cur;
        const c = cur.find((x) => x.id === m.channel_id);
        if (!c) {
          load();
          return cur;
        }
        const viewing = Number(id) === m.channel_id;
        const updated = {
          ...c,
          last_message_at: m.created_at,
          unread: viewing || m.user_id === user.id ? c.unread : Number(c.unread || 0) + 1,
          last_message: { ...m, body: m.type === 'file' ? `📎 ${m.file_name}` : m.body },
        };
        return [updated, ...cur.filter((x) => x.id !== c.id)];
      });
    };
    const onChannels = () => load();
    socket.on('chat:message', onMsg);
    socket.on('chat:channels', onChannels);
    return () => {
      socket.off('chat:message', onMsg);
      socket.off('chat:channels', onChannels);
    };
  }, [socket, id, load, user.id]);

  // open the most recent conversation on wide screens
  useEffect(() => {
    if (!id && channels?.length && window.innerWidth >= 768) navigate(`/admin/teams/${channels[0].id}`, { replace: true });
  }, [id, channels, navigate]);

  const filtered = (channels || []).filter((c) => (c.display_name || '').toLowerCase().includes(q.toLowerCase()));
  const sections = [
    { key: 'team', label: 'Teams', items: filtered.filter((c) => c.type === 'team') },
    { key: 'project', label: 'Projects', items: filtered.filter((c) => c.type === 'project') },
    { key: 'chat', label: 'Chats', items: filtered.filter((c) => c.type === 'direct' || c.type === 'group') },
  ];

  return (
    <div className="-m-4 flex h-[calc(100dvh-4rem)] overflow-hidden bg-white sm:-m-6 lg:-m-8">
      {/* conversation list */}
      <aside className={cn('w-full shrink-0 flex-col border-r border-slate-200 bg-slate-50/70 md:flex md:w-72 xl:w-80', id ? 'hidden' : 'flex')}>
        <div className="flex h-14 shrink-0 items-center justify-between px-4">
          <h1 className="text-lg font-bold">Chat</h1>
          <div className="flex items-center gap-1">
            <Link to="/admin/meetings" className="rounded-lg p-2 text-slate-500 hover:bg-slate-200/60 hover:text-brand-700" title="Meetings"><Video className="h-5 w-5" /></Link>
            <div className="relative">
              <button onClick={() => setPlus(!plus)} className="rounded-lg bg-brand-600 p-2 text-white hover:bg-brand-700" title="New"><Plus className="h-4 w-4" /></button>
              {plus && (
                <div className="absolute right-0 z-30 mt-1 w-52 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-xl" onMouseLeave={() => setPlus(false)}>
                  {[
                    ['direct', 'New chat', MessageSquarePlus], ['group', 'New group chat', Users], ['team', 'Create a team', Hash], ['project', 'Project channel', FolderKanban],
                  ].map(([t, label, I]) => (
                    <button key={t} onClick={() => { setPlus(false); setCreating(t); }} className="flex w-full items-center gap-2.5 px-4 py-2 text-left text-sm hover:bg-slate-50"><I className="h-4 w-4 text-slate-500" /> {label}</button>
                  ))}
                  <button onClick={() => { setPlus(false); setBrowse(true); }} className="flex w-full items-center gap-2.5 border-t border-slate-100 px-4 py-2 text-left text-sm hover:bg-slate-50"><Compass className="h-4 w-4 text-slate-500" /> Browse teams</button>
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="px-3 pb-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input className="input py-2 pl-9" placeholder="Search chats" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto px-2 pb-4 thin-scroll">
          {!channels && <div className="p-6 text-center"><Spinner /></div>}
          {sections.map((s) => s.items.length > 0 && (
            <div key={s.key} className="mt-2">
              <p className="px-3 pb-1 pt-2 text-[11px] font-bold uppercase tracking-[0.12em] text-slate-400">{s.label}</p>
              {s.items.map((c) => {
                const active = Number(id) === c.id;
                const unread = Number(c.unread) > 0 && !active;
                return (
                  <Link key={c.id} to={`/admin/teams/${c.id}`} className={cn('flex items-center gap-3 rounded-xl px-2.5 py-2 transition', active ? 'bg-white shadow-sm ring-1 ring-slate-200' : 'hover:bg-white/80')}>
                    <ChannelIcon c={c} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className={cn('truncate text-sm', unread ? 'font-bold text-navy-900' : 'font-medium text-slate-800')}>{c.display_name}</p>
                        <span className="shrink-0 text-[11px] text-slate-400">{shortTime(c.last_message?.created_at || c.created_at)}</span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <p className={cn('truncate text-xs', unread ? 'font-semibold text-slate-700' : 'text-slate-500')}>
                          {c.last_message ? `${c.last_message.user_id === user.id ? 'You: ' : c.type !== 'direct' && c.last_message.user_name ? `${c.last_message.user_name.split(' ')[0]}: ` : ''}${c.last_message.body || ''}` : c.description || 'No messages yet'}
                        </p>
                        {c.muted ? <BellOff className="h-3.5 w-3.5 shrink-0 text-slate-400" /> : unread && <span className="shrink-0 rounded-full bg-brand-600 px-1.5 text-[11px] font-bold text-white">{c.unread > 99 ? '99+' : c.unread}</span>}
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          ))}
          {channels && !filtered.length && <p className="p-6 text-center text-sm text-slate-500">{q ? 'No chats match your search' : 'No conversations yet'}</p>}
        </div>
      </aside>

      {/* conversation */}
      <section className={cn('min-w-0 flex-1', id ? 'flex' : 'hidden md:flex')}>
        {id ? (
          <Conversation key={id} channelId={Number(id)} onChannelsChanged={onChanged} onBack={() => navigate('/admin/teams')} />
        ) : (
          <div className="flex flex-1 items-center justify-center bg-slate-50/40">
            <EmptyState
              icon={MessagesSquare}
              title="Chat with your team"
              text="Message colleagues, share files in project channels and start a video meeting with one click."
              action={<button className="btn-primary" onClick={() => setCreating('direct')}><MessageSquarePlus className="h-4 w-4" /> New chat</button>}
            />
          </div>
        )}
      </section>

      <NewConversation open={!!creating} initial={creating || 'direct'} onClose={() => setCreating(null)} onCreated={(cid) => { load(); navigate(`/admin/teams/${cid}`); }} />
      <BrowseTeams open={browse} onClose={() => setBrowse(false)} onJoined={(cid) => { load(); navigate(`/admin/teams/${cid}`); }} />
    </div>
  );
}

