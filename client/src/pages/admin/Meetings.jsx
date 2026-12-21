import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { CalendarClock, CalendarPlus, Copy, Keyboard, Loader2, Trash2, Users, Video, XCircle } from 'lucide-react';
import api, { errMsg } from '../../lib/api';
import useFetch from '../../lib/useFetch';
import { useAuth } from '../../context/AuthContext';
import { useRealtime } from '../../context/RealtimeContext';
import { EmptyState, PageHeader, Spinner, Tabs, useConfirm } from '../../components/ui';
import { cn } from '../../lib/utils';
import { ScheduleMeeting } from './Teams';

const parse = (v) => new Date(String(v).replace(' ', 'T'));
const linkFor = (code) => `${window.location.origin}/admin/meet/${code}`;

function when(m) {
  if (m.status === 'live') return 'Live now';
  if (!m.scheduled_at) return m.started_at ? `Started ${parse(m.started_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}` : 'Instant meeting';
  return parse(m.scheduled_at).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

export default function Meetings() {
  const { user } = useAuth();
  const { socket } = useRealtime();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const [scope, setScope] = useState('upcoming');
  const [schedule, setSchedule] = useState(false);
  const [starting, setStarting] = useState(false);
  const [joinCode, setJoinCode] = useState('');
  const { data, loading, reload } = useFetch('/teams/meetings', { scope });

  useEffect(() => {
    if (!socket) return undefined;
    socket.on('meet:changed', reload);
    const t = setInterval(reload, 30000);
    return () => {
      socket.off('meet:changed', reload);
      clearInterval(t);
    };
  }, [socket, reload]);

  const startNow = async () => {
    setStarting(true);
    try {
      const { data: m } = await api.post('/teams/meetings', { start_now: true });
      navigate(`/admin/meet/${m.code}`);
    } catch (e) {
      toast.error(errMsg(e));
      setStarting(false);
    }
  };

  const join = (e) => {
    e.preventDefault();
    const raw = joinCode.trim();
    const code = (raw.match(/meet\/([a-z]{3}-[a-z]{4}-[a-z]{3})/i)?.[1] || raw).toLowerCase().replace(/\s+/g, '');
    if (!/^[a-z]{3}-?[a-z]{4}-?[a-z]{3}$/.test(code)) return toast.error('Enter a meeting code like abc-defg-hij or paste the link');
    const fixed = code.includes('-') ? code : `${code.slice(0, 3)}-${code.slice(3, 7)}-${code.slice(7)}`;
    navigate(`/admin/meet/${fixed}`);
  };

  const cancel = async (m) => {
    if (!(await confirm({ title: 'Cancel meeting?', text: 'Everyone invited gets a cancellation notice.', confirmText: 'Cancel meeting' }))) return;
    try {
      await api.put(`/teams/meetings/${m.code}`, { status: 'cancelled' });
      reload();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };
  const remove = async (m) => {
    if (!(await confirm({ title: 'Delete meeting?', text: 'The meeting and its link are removed.' }))) return;
    try {
      await api.delete(`/teams/meetings/${m.code}`);
      reload();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };

  const rows = data || [];
  return (
    <div>
      <PageHeader title="Meetings" subtitle="Video meetings with screen sharing for your team and project members" icon={Video} />

      <div className="mb-8 grid gap-4 lg:grid-cols-[1fr_1.2fr]">
        <div className="card overflow-hidden bg-gradient-to-br from-navy-900 to-brand-800 p-6 text-white">
          <h2 className="text-xl font-bold text-white">Meet face to face, from anywhere</h2>
          <p className="mt-1 text-sm text-white/70">HD video, screen sharing, in-call chat, reactions and raise hand. Works in the browser, nothing to install.</p>
          <div className="mt-5 flex flex-wrap gap-2">
            <button onClick={startNow} disabled={starting} className="btn-accent">{starting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Video className="h-4 w-4" />} Start instant meeting</button>
            <button onClick={() => setSchedule(true)} className="btn border border-white/25 text-white hover:bg-white/10"><CalendarPlus className="h-4 w-4" /> Schedule</button>
          </div>
        </div>
        <form onSubmit={join} className="card flex flex-col justify-center p-6">
          <p className="font-semibold text-navy-900">Join with a code</p>
          <p className="text-sm text-slate-500">Paste the meeting link or type the code you were given.</p>
          <div className="mt-4 flex gap-2">
            <div className="relative flex-1">
              <Keyboard className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input className="input pl-9" placeholder="abc-defg-hij" value={joinCode} onChange={(e) => setJoinCode(e.target.value)} />
            </div>
            <button className="btn-primary" disabled={!joinCode.trim()}>Join</button>
          </div>
        </form>
      </div>

      <Tabs className="mb-4 w-fit" value={scope} onChange={setScope} tabs={[{ value: 'upcoming', label: 'Upcoming & live' }, { value: 'past', label: 'Past' }]} />

      {loading && !data ? <div className="p-10 text-center"><Spinner /></div> : !rows.length ? (
        <div className="card"><EmptyState icon={CalendarClock} title={scope === 'upcoming' ? 'No upcoming meetings' : 'No past meetings'} text="Schedule a meeting or start one from any chat." /></div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {rows.map((m) => {
            const mine = m.host_id === user.id || user.role === 'admin';
            const live = m.status === 'live';
            return (
              <div key={m.id} className={cn('card flex flex-col p-5', live && 'ring-2 ring-emerald-400')}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-navy-900">{m.title}</p>
                    <p className={cn('mt-0.5 text-sm', live ? 'font-semibold text-emerald-600' : m.status === 'cancelled' ? 'text-red-600' : 'text-slate-500')}>
                      {live && '● '}{m.status === 'cancelled' ? 'Cancelled' : when(m)}{m.scheduled_at && !live && m.status !== 'cancelled' ? ` · ${m.duration_min} min` : ''}
                    </p>
                  </div>
                  <div className={cn('rounded-xl p-2.5', live ? 'bg-emerald-50 text-emerald-600' : 'bg-brand-50 text-brand-600')}><Video className="h-5 w-5" /></div>
                </div>
                {m.description && <p className="mt-2 line-clamp-2 text-sm text-slate-600">{m.description}</p>}
                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
                  <span>Host: {m.host_id === user.id ? 'You' : m.host_name}</span>
                  {m.channel_name && <Link to={`/admin/teams/${m.channel_id}`} className="text-brand-600 hover:underline">#{m.channel_name}</Link>}
                  <span className="inline-flex items-center gap-1"><Users className="h-3.5 w-3.5" /> {live ? `${m.in_call} in call` : `${m.invite_count} invited`}</span>
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
                  {m.status !== 'cancelled' && (
                    <Link to={`/admin/meet/${m.code}`} className={cn('btn-sm', live ? 'btn bg-emerald-600 text-white hover:bg-emerald-700' : 'btn-primary')}><Video className="h-4 w-4" /> {live ? 'Join now' : 'Join'}</Link>
                  )}
                  <button onClick={() => navigator.clipboard?.writeText(linkFor(m.code)).then(() => toast.success('Link copied'))} className="btn-outline btn-sm"><Copy className="h-4 w-4" /> Link</button>
                  {mine && scope === 'upcoming' && m.status === 'scheduled' && <button onClick={() => cancel(m)} className="btn-ghost btn-sm text-red-600"><XCircle className="h-4 w-4" /> Cancel</button>}
                  {mine && scope === 'past' && <button onClick={() => remove(m)} className="btn-ghost btn-sm ml-auto text-red-600"><Trash2 className="h-4 w-4" /></button>}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <ScheduleMeeting open={schedule} onClose={() => setSchedule(false)} onDone={reload} />
    </div>
  );
}
