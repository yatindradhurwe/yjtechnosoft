import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  CalendarClock, CalendarPlus, Copy, Disc, Download, FileText, Globe, Keyboard, Loader2, Lock, RefreshCw, ScrollText, Search, Sparkles, Trash2, Users, Video, XCircle,
} from 'lucide-react';
import api, { API_BASE, errMsg, getToken } from '../../lib/api';
import useFetch from '../../lib/useFetch';
import { useAuth } from '../../context/AuthContext';
import { useRealtime } from '../../context/RealtimeContext';
import { EmptyState, Field, Modal, PageHeader, Spinner, Tabs, useConfirm } from '../../components/ui';
import { cn } from '../../lib/utils';
import { AccessChoice, ScheduleMeeting } from './Teams';
import { Markdown } from './Assistant';

const parse = (v) => new Date(String(v).replace(' ', 'T'));
const linkFor = (code) => `${window.location.origin}/meet/${code}`;
const recHref = (id, download) => `${API_BASE}/api/teams/recordings/${id}/file?token=${getToken() || ''}${download ? '&download=1' : ''}`;
const fmtDur = (s) => {
  if (!s) return '';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h} h ${m} min` : m ? `${m} min ${s % 60 ? `${s % 60} s` : ''}`.trim() : `${s} s`;
};
const fmtSize = (b) => (b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);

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
  const [params] = useSearchParams();
  const [scope, setScope] = useState(params.get('scope') === 'past' ? 'past' : 'upcoming');
  const [schedule, setSchedule] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startOpen, setStartOpen] = useState(false);
  const [startForm, setStartForm] = useState({ title: '', access: 'internal' });
  const [notesFor, setNotesFor] = useState(null);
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
      const { data: m } = await api.post('/teams/meetings', { start_now: true, title: startForm.title, access: startForm.access });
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
            <button onClick={() => { setStartForm({ title: '', access: 'internal' }); setStartOpen(true); }} className="btn-accent"><Video className="h-4 w-4" /> Start instant meeting</button>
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
                  <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium', m.is_public ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600')}>
                    {m.is_public ? <Globe className="h-3 w-3" /> : <Lock className="h-3 w-3" />} {m.is_public ? 'Public' : 'Internal'}
                  </span>
                  <span>Host: {m.host_id === user.id ? 'You' : m.host_name}</span>
                  {m.channel_name && <Link to={`/admin/teams/${m.channel_id}`} className="text-brand-600 hover:underline">#{m.channel_name}</Link>}
                  <span className="inline-flex items-center gap-1"><Users className="h-3.5 w-3.5" /> {live ? `${m.in_call} in call` : `${m.invite_count} invited`}</span>
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4">
                  {m.status !== 'cancelled' && (
                    <Link to={`/admin/meet/${m.code}`} className={cn('btn-sm', live ? 'btn bg-emerald-600 text-white hover:bg-emerald-700' : 'btn-primary')}><Video className="h-4 w-4" /> {live ? 'Join now' : 'Join'}</Link>
                  )}
                  <button onClick={() => navigator.clipboard?.writeText(linkFor(m.code)).then(() => toast.success('Link copied'))} className="btn-outline btn-sm"><Copy className="h-4 w-4" /> Link</button>
                  {(Number(m.recording_count) > 0 || Number(m.transcript_count) > 0) && (
                    <button onClick={() => setNotesFor(m)} className="btn-outline btn-sm">
                      {Number(m.recording_count) > 0 ? <Disc className="h-4 w-4 text-red-600" /> : <ScrollText className="h-4 w-4" />}
                      {Number(m.recording_count) > 0 && Number(m.transcript_count) > 0 ? 'Recording & notes' : Number(m.recording_count) > 0 ? 'Recording' : 'Transcript'}
                    </button>
                  )}
                  {mine && scope === 'upcoming' && m.status === 'scheduled' && <button onClick={() => cancel(m)} className="btn-ghost btn-sm text-red-600"><XCircle className="h-4 w-4" /> Cancel</button>}
                  {mine && scope === 'past' && <button onClick={() => remove(m)} className="btn-ghost btn-sm ml-auto text-red-600"><Trash2 className="h-4 w-4" /></button>}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <ScheduleMeeting open={schedule} onClose={() => setSchedule(false)} onDone={reload} />
      <Modal
        open={startOpen}
        onClose={() => setStartOpen(false)}
        title="Start an instant meeting"
        size="max-w-lg"
        footer={
          <>
            <button className="btn-outline" onClick={() => setStartOpen(false)}>Cancel</button>
            <button className="btn-primary" disabled={starting} onClick={startNow}>{starting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Video className="h-4 w-4" />} Start meeting</button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Who can join">
            <AccessChoice value={startForm.access} onChange={(access) => setStartForm({ ...startForm, access })} />
          </Field>
          <Field label="Title (optional)">
            <input className="input" value={startForm.title} onChange={(e) => setStartForm({ ...startForm, title: e.target.value })} placeholder={`${user.name.split(' ')[0]}'s meeting`} />
          </Field>
          {startForm.access === 'public' && <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-800">Anyone you send the link to can join and see and hear the call. You can remove people, or switch the meeting to internal, from inside the call.</p>}
        </div>
      </Modal>
      <MeetingNotes meeting={notesFor} onClose={() => setNotesFor(null)} onChanged={reload} />
    </div>
  );
}

/* ------------------------------------------------------------------ recordings, transcript, AI summary */
function MeetingNotes({ meeting, onClose, onChanged }) {
  const confirm = useConfirm();
  const [data, setData] = useState(null);
  const [tab, setTab] = useState('recording');
  const [q, setQ] = useState('');
  const [summarizing, setSummarizing] = useState(false);
  const code = meeting?.code;

  const load = () => api.get(`/teams/meetings/${code}/notes`).then(({ data: d }) => setData(d)).catch((e) => {
    toast.error(errMsg(e));
    onClose();
  });
  useEffect(() => {
    if (!code) return;
    setData(null);
    setQ('');
    setTab(Number(meeting.recording_count) > 0 ? 'recording' : 'transcript');
    load();
  }, [code]); // eslint-disable-line react-hooks/exhaustive-deps

  const lines = useMemo(() => {
    const all = data?.transcript || [];
    const s = q.trim().toLowerCase();
    return s ? all.filter((l) => l.text.toLowerCase().includes(s) || l.speaker_name.toLowerCase().includes(s)) : all;
  }, [data, q]);

  const downloadTxt = () => {
    const body = [`${meeting.title}`, meeting.started_at ? `Started ${parse(meeting.started_at).toLocaleString('en-IN')}` : '', '', ...(data.transcript || []).map((l) => `[${parse(l.spoken_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}] ${l.speaker_name}: ${l.text}`)].join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([body], { type: 'text/plain;charset=utf-8' }));
    a.download = `${meeting.title.replace(/[^\w\- ]+/g, '').trim() || 'meeting'} transcript.txt`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const summarize = async () => {
    setSummarizing(true);
    try {
      const { data: d } = await api.post(`/teams/meetings/${code}/summary`);
      setData((cur) => ({ ...cur, summary: d.summary }));
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setSummarizing(false);
    }
  };

  const delRecording = async (r) => {
    if (!(await confirm({ title: 'Delete recording?', text: 'The video is removed for everyone.' }))) return;
    try {
      await api.delete(`/teams/recordings/${r.id}`);
      load();
      onChanged();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };
  const delTranscript = async () => {
    if (!(await confirm({ title: 'Delete transcript?', text: 'The transcript and its AI summary are removed for everyone.' }))) return;
    try {
      await api.delete(`/teams/meetings/${code}/transcript`);
      load();
      onChanged();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };

  const recs = (data?.recordings || []).filter((r) => r.status === 'ready');
  const processing = (data?.recordings || []).filter((r) => r.status === 'recording');
  return (
    <Modal open={!!meeting} onClose={onClose} title={meeting?.title || ''} size="max-w-3xl">
      {!data ? <div className="p-10 text-center"><Spinner /></div> : (
        <div>
          <Tabs
            className="mb-4 w-fit"
            value={tab}
            onChange={setTab}
            tabs={[
              { value: 'recording', label: `Recording${recs.length > 1 ? `s (${recs.length})` : ''}` },
              { value: 'transcript', label: 'Transcript' },
              { value: 'summary', label: 'AI summary' },
            ]}
          />
          {tab === 'recording' && (
            <div className="space-y-5">
              {!recs.length && !processing.length && <EmptyState icon={Disc} title="No recording" text="The host can record from the ⋮ menu during the call." />}
              {processing.length > 0 && <p className="flex items-center gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-800"><Loader2 className="h-4 w-4 animate-spin" /> A recording is still being saved.</p>}
              {recs.map((r) => (
                <div key={r.id}>
                  <video src={recHref(r.id)} controls preload="metadata" className="aspect-video w-full rounded-xl bg-black" />
                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-500">
                    <span>{parse(r.started_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</span>
                    {r.duration_sec ? <span>· {fmtDur(r.duration_sec)}</span> : null}
                    <span>· {fmtSize(r.size)}</span>
                    {r.recorded_by && <span>· by {r.recorded_by}</span>}
                    <span className="ml-auto flex gap-2">
                      <a href={recHref(r.id, true)} className="btn-outline btn-sm"><Download className="h-4 w-4" /> Download</a>
                      {data.can_manage && <button onClick={() => delRecording(r)} className="btn-ghost btn-sm text-red-600"><Trash2 className="h-4 w-4" /></button>}
                    </span>
                  </div>
                </div>
              ))}
              {recs.some((r) => r.mime === 'video/webm') && <p className="text-xs text-slate-400">Recordings are WebM videos. They play in Chrome, Edge and Firefox, and in VLC on any computer.</p>}
            </div>
          )}
          {tab === 'transcript' && (
            !data.transcript.length ? <EmptyState icon={ScrollText} title="No transcript" text="The host can turn on the transcript from the ⋮ menu during the call." /> : (
              <div>
                <div className="mb-3 flex flex-wrap gap-2">
                  <div className="relative min-w-[200px] flex-1">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input className="input pl-9" placeholder="Search the transcript" value={q} onChange={(e) => setQ(e.target.value)} />
                  </div>
                  <button onClick={downloadTxt} className="btn-outline"><FileText className="h-4 w-4" /> Download .txt</button>
                  {data.can_manage && <button onClick={delTranscript} className="btn-ghost text-red-600" title="Delete transcript"><Trash2 className="h-4 w-4" /></button>}
                </div>
                <div className="max-h-[55vh] space-y-3 overflow-y-auto rounded-xl border border-slate-100 p-4 thin-scroll">
                  {!lines.length && <p className="text-center text-sm text-slate-400">Nothing matches “{q}”.</p>}
                  {lines.map((l) => (
                    <div key={l.id} className="grid grid-cols-[64px_1fr] gap-3 text-sm">
                      <span className="pt-0.5 font-mono text-xs text-slate-400">{parse(l.spoken_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</span>
                      <p><span className="font-semibold text-navy-900">{l.speaker_name}: </span><span className="text-slate-700">{l.text}</span></p>
                    </div>
                  ))}
                </div>
              </div>
            )
          )}
          {tab === 'summary' && (
            !data.transcript.length ? <EmptyState icon={Sparkles} title="No transcript to summarise" text="Turn on the transcript during a meeting to get AI notes afterwards." /> : (
              <div>
                {data.summary ? (
                  <div className="space-y-2 rounded-xl bg-slate-50 p-4 text-sm text-slate-700"><Markdown text={data.summary} /></div>
                ) : (
                  <p className="text-sm text-slate-600">Claude reads the transcript and writes a short summary with the key points, decisions and action items.</p>
                )}
                <button onClick={summarize} disabled={summarizing} className={cn('mt-4', data.summary ? 'btn-outline btn-sm' : 'btn-primary')}>
                  {summarizing ? <Loader2 className="h-4 w-4 animate-spin" /> : data.summary ? <RefreshCw className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
                  {summarizing ? 'Writing the summary…' : data.summary ? 'Write again' : 'Summarise with AI'}
                </button>
              </div>
            )
          )}
        </div>
      )}
    </Modal>
  );
}
