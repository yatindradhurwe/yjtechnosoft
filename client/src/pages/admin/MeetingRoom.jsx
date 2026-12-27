import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  Ban, Captions, CaptionsOff, ChevronLeft, Copy, Disc, Globe, Hand, ImagePlus, Info, Loader2, Lock, LogOut, MessageSquare, Mic, MicOff, Monitor, MonitorOff, MonitorUp,
  MoreVertical, PhoneOff, Pin, PinOff, ScanFace, ScrollText, Send, Settings2, Smile, Sparkles, Square, UserMinus, Users, Video, VideoOff, X,
} from 'lucide-react';
import api, { errMsg } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { useRealtime } from '../../context/RealtimeContext';
import { Avatar, PageLoader, useConfirm } from '../../components/ui';
import { cn } from '../../lib/utils';
import {
  addCustomImage, backgroundsSupported, createCameraProcessor, loadCustomImages, loadEffect, loadTracking, PRESETS, presetThumb, removeCustomImage, saveEffect, saveTracking,
} from '../../lib/bgEffects';
import { createMeetingRecorder, recorderMime } from '../../lib/meetRecorder';
import { createTranscriber, speechSupported, TRANSCRIPT_LANGS } from '../../lib/speech';
import { watchForFeedback } from '../../lib/feedbackGuard';

const REACTIONS = ['👍', '❤️', '😂', '😮', '👏', '🎉'];
const canShareScreen = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia;
export const meetLink = (code) => `${window.location.origin}/meet/${code}`;

/* ------------------------------------------------------------------ helpers */
function VideoEl({ stream, mirror, contain, className }) {
  const ref = useRef();
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream || null;
  }, [stream]);
  return <video ref={ref} autoPlay playsInline muted className={cn('h-full w-full', contain ? 'object-contain' : 'object-cover', mirror && '-scale-x-100', className)} />;
}

function AudioEl({ stream }) {
  const ref = useRef();
  // only the sound: some browsers hold back playback while a stream's video has no picture
  const track = stream?.getAudioTracks()[0] || null;
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    el.srcObject = track ? new MediaStream([track]) : null;
    if (!track) return undefined;
    let done = false;
    const events = ['click', 'touchend', 'keydown'];
    const stopWaiting = () => events.forEach((e) => window.removeEventListener(e, play, true));
    function play() {
      el.play().then(() => {
        stopWaiting();
        if (!done) toast.dismiss('meet-sound');
      }).catch((e) => {
        // the browser wants a tap before it plays sound: ask for one and try again then
        if (done || e.name !== 'NotAllowedError') return;
        events.forEach((n) => window.addEventListener(n, play, true));
        toast('Your browser blocked the sound. Tap anywhere to hear the others.', { id: 'meet-sound', icon: '🔈', duration: Infinity });
      });
    }
    play();
    return () => {
      done = true;
      stopWaiting();
      toast.dismiss('meet-sound');
    };
  }, [track]);
  return <audio ref={ref} autoPlay />;
}

const fmtClock = (since) => {
  if (!since) return '';
  const s = Math.max(0, Math.floor((Date.now() - since) / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

function useTick() {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
}

function Tile({ p, speaking, pinned, onPin, self, small }) {
  const showVideo = p.media.video && p.camStream && p.camStream.getVideoTracks().length > 0;
  return (
    <div className={cn('group relative flex h-full w-full items-center justify-center overflow-hidden rounded-2xl bg-slate-800 transition-shadow', speaking && p.media.audio && 'ring-[3px] ring-emerald-400')}>
      {showVideo ? <VideoEl stream={p.camStream} mirror={self} /> : (
        <div className={cn('flex items-center justify-center rounded-full', speaking && p.media.audio && 'ring-4 ring-emerald-400/60')}>
          <Avatar src={p.user.avatar} name={p.user.name} size={small ? 'h-12 w-12 text-sm' : 'h-20 w-20 text-2xl sm:h-24 sm:w-24'} />
        </div>
      )}
      <div className="absolute bottom-2 left-2 flex max-w-[85%] items-center gap-1.5 rounded-lg bg-black/55 px-2 py-1 text-xs font-medium text-white">
        {!p.media.audio && <MicOff className="h-3.5 w-3.5 shrink-0 text-red-400" />}
        <span className="truncate">{self ? `${p.user.name} (You)` : p.user.name}</span>
        {p.user.guest && <span className="shrink-0 rounded bg-white/20 px-1 text-[10px] uppercase">Guest</span>}
      </div>
      {p.media.hand && (
        <div className="absolute left-2 top-2 flex items-center gap-1 rounded-lg bg-amber-400 px-2 py-1 text-xs font-bold text-navy-900"><Hand className="h-3.5 w-3.5" /> Hand raised</div>
      )}
      {onPin && (
        <button onClick={onPin} className="absolute right-2 top-2 hidden rounded-lg bg-black/55 p-1.5 text-white hover:bg-black/75 group-hover:block" title={pinned ? 'Unpin' : 'Pin'}>
          {pinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}
        </button>
      )}
    </div>
  );
}

function CtlButton({ on = true, danger, onClick, title, children, badge, active }) {
  return (
    <button
      onClick={onClick}
      title={title}
      className={cn(
        'relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition sm:h-12 sm:w-12',
        danger ? 'bg-red-600 text-white hover:bg-red-700' : !on ? 'bg-red-500 text-white hover:bg-red-600' : active ? 'bg-brand-500 text-white hover:bg-brand-600' : 'bg-slate-700 text-white hover:bg-slate-600'
      )}
    >
      {children}
      {badge ? <span className="absolute -right-0.5 -top-0.5 rounded-full bg-brand-500 px-1.5 text-[10px] font-bold">{badge}</span> : null}
    </button>
  );
}

/* ------------------------------------------------------------------ background picker */
function BackgroundPicker({ value, onChange, tracking, onTracking, loading, dark }) {
  const [custom, setCustom] = useState(loadCustomImages);
  const fileRef = useRef();
  const same = (e) => e.type === value.type && (e.id || null) === (value.id || null);
  const opt = (e, content, label) => (
    <button
      key={`${e.type}-${e.id || ''}`}
      type="button"
      onClick={() => onChange(e)}
      title={label}
      className={cn(
        'relative flex aspect-video items-center justify-center overflow-hidden rounded-xl text-xs font-medium transition',
        dark ? 'bg-white/10 text-white/80 hover:bg-white/20' : 'bg-slate-100 text-slate-600 hover:bg-slate-200',
        same(e) && 'ring-2 ring-brand-500 ring-offset-2',
        same(e) && (dark ? 'ring-offset-navy-900' : 'ring-offset-white')
      )}
    >
      {content}
      {same(e) && loading && <span className="absolute inset-0 flex items-center justify-center bg-black/40"><Loader2 className="h-5 w-5 animate-spin text-white" /></span>}
    </button>
  );
  const pick = async (ev) => {
    const f = ev.target.files?.[0];
    ev.target.value = '';
    if (!f) return;
    try {
      const item = await addCustomImage(f);
      setCustom(loadCustomImages());
      onChange({ type: 'custom', id: item.id });
    } catch (e) {
      toast.error(e.message);
    }
  };
  return (
    <div>
      <button
        type="button"
        role="switch"
        aria-checked={tracking}
        onClick={() => onTracking(!tracking)}
        className={cn('mb-4 flex w-full items-center gap-3 rounded-xl p-3 text-left transition', dark ? 'bg-white/10 hover:bg-white/20' : 'bg-slate-100 hover:bg-slate-200')}
      >
        <ScanFace className={cn('h-6 w-6 shrink-0', tracking ? 'text-brand-500' : dark ? 'text-white/60' : 'text-slate-500')} />
        <span className="min-w-0 flex-1">
          <span className={cn('block text-sm font-medium', dark ? 'text-white' : 'text-navy-900')}>Camera tracking</span>
          <span className={cn('block text-xs', dark ? 'text-white/50' : 'text-slate-500')}>Follows you and zooms to keep everyone in the picture</span>
        </span>
        <span className={cn('relative h-6 w-10 shrink-0 rounded-full transition', tracking ? 'bg-brand-500' : dark ? 'bg-white/20' : 'bg-slate-300')}>
          <span className={cn('absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform', tracking && 'translate-x-4')} />
        </span>
      </button>
      <p className={cn('mb-2 text-xs font-semibold uppercase', dark ? 'text-white/50' : 'text-slate-500')}>Blur</p>
      <div className="grid grid-cols-3 gap-2">
        {opt({ type: 'none' }, <span className="flex flex-col items-center gap-1"><Ban className="h-5 w-5" /> None</span>, 'No effect')}
        {opt({ type: 'blur-light' }, <span className="flex flex-col items-center gap-1"><Sparkles className="h-5 w-5 opacity-60" /> Slight blur</span>, 'Slightly blur your background')}
        {opt({ type: 'blur' }, <span className="flex flex-col items-center gap-1"><Sparkles className="h-5 w-5" /> Blur</span>, 'Blur your background')}
      </div>
      <p className={cn('mb-2 mt-4 text-xs font-semibold uppercase', dark ? 'text-white/50' : 'text-slate-500')}>Backgrounds</p>
      <div className="grid grid-cols-3 gap-2">
        {PRESETS.map((p) => opt({ type: 'preset', id: p.id }, <img src={presetThumb(p.id)} alt={p.label} className="h-full w-full object-cover" />, p.label))}
        {custom.map((c) => (
          <div key={c.id} className="group relative">
            {opt({ type: 'custom', id: c.id }, <img src={c.src} alt="Your background" className="h-full w-full object-cover" />, 'Your picture')}
            <button
              type="button"
              onClick={() => {
                removeCustomImage(c.id);
                setCustom(loadCustomImages());
                if (value.type === 'custom' && value.id === c.id) onChange({ type: 'none' });
              }}
              className="absolute -right-1.5 -top-1.5 hidden rounded-full bg-slate-900 p-0.5 text-white shadow group-hover:block"
              title="Remove"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className={cn('flex aspect-video flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed text-xs font-medium', dark ? 'border-white/20 text-white/70 hover:bg-white/10' : 'border-slate-300 text-slate-500 hover:bg-slate-50')}
        >
          <ImagePlus className="h-5 w-5" /> Upload
        </button>
        <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={pick} />
      </div>
      <p className={cn('mt-3 text-xs', dark ? 'text-white/50' : 'text-slate-500')}>Your pictures stay in this browser. Effects run on your device; a recent computer works best.</p>
    </div>
  );
}

/* ------------------------------------------------------------------ room (signed-in users) */
export default function MeetingRoom() {
  const { code } = useParams();
  const { user, loading: authLoading } = useAuth();
  const { socket, connected } = useRealtime();
  const [meeting, setMeeting] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!user) return;
    api.get(`/teams/meetings/${code}`).then(({ data }) => setMeeting(data)).catch((e) => setError(errMsg(e)));
  }, [code, user]);

  const getIce = useCallback(async () => (await api.get('/teams/ice')).data.iceServers, []);

  if (authLoading) return <PageLoader />;
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(`/admin/meet/${code}`)}`} replace />;
  if (error) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-navy-950 p-6 text-center text-white">
        <Video className="h-12 w-12 text-white/30" />
        <h1 className="mt-4 text-xl font-bold text-white">{error}</h1>
        <Link to="/admin/meetings" className="btn-primary mt-6">Go to meetings</Link>
      </div>
    );
  }
  if (!meeting) return <div className="flex min-h-screen items-center justify-center bg-navy-950"><Loader2 className="h-8 w-8 animate-spin text-white/60" /></div>;
  return <MeetingRoomView code={code} meeting={meeting} setMeeting={setMeeting} me={user} socket={socket} connected={connected} getIce={getIce} />;
}

/* ------------------------------------------------------------------ room view (also used by guests) */
export function MeetingRoomView({ code, meeting, setMeeting, me: account, socket, connected, getIce, guest = false, prepareJoin }) {
  const navigate = useNavigate();
  const confirm = useConfirm();
  useTick();

  const [phase, setPhase] = useState('lobby'); // lobby | joining | in | left
  const [leftReason, setLeftReason] = useState('');
  const [local, setLocal] = useState({ camStream: null, screenStream: null });
  const [media, setMedia] = useState({ audio: true, video: true, screen: false, hand: false });
  const [devices, setDevices] = useState({ audio: [], video: [] });
  const [deviceIds, setDeviceIds] = useState({ audio: '', video: '' });
  const [peers, setPeers] = useState({}); // socketId -> { user, media, camStream, screenStream }
  const [panel, setPanel] = useState(null); // chat | people | info | settings | effects | transcript
  const [chat, setChat] = useState([]);
  const [unreadChat, setUnreadChat] = useState(0);
  const [floating, setFloating] = useState([]);
  const [speaking, setSpeaking] = useState({});
  const [pinned, setPinned] = useState(null);
  const [joinedAt, setJoinedAt] = useState(null);
  const [reactOpen, setReactOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [mediaError, setMediaError] = useState('');
  const [guestName, setGuestName] = useState(() => localStorage.getItem('meet-guest-name') || '');
  const [selfUser, setSelfUser] = useState(null);
  // backgrounds
  const [bg, setBg] = useState(loadEffect);
  const [tracking, setTracking] = useState(loadTracking);
  const [bgLoading, setBgLoading] = useState(false);
  const [lobbyBg, setLobbyBg] = useState(false);
  // recording & transcript (state shared by the server)
  const [rec, setRec] = useState(null); // { by, since }
  const [recBusy, setRecBusy] = useState(false);
  const [tx, setTx] = useState(null); // { lang, by }
  const [txLang, setTxLang] = useState('en-IN');
  const [txLines, setTxLines] = useState([]);
  const [captions, setCaptions] = useState({}); // socketId|self -> { name, text, at }
  const [showCaptions, setShowCaptions] = useState(true);

  const me = selfUser || account || { id: null, name: guestName || 'Guest' };
  const pcs = useRef(new Map()); // socketId -> { pc, pending: [], initiator }
  const iceServers = useRef([{ urls: 'stun:stun.l.google.com:19302' }]);
  // video = raw camera, videoOut = what is sent and shown (camera with background effect and tracking)
  const tracks = useRef({ audio: null, video: null, videoOut: null, screen: null });
  const bgProc = useRef(null);
  const bgRef = useRef(bg);
  bgRef.current = bg;
  const trackingRef = useRef(tracking);
  trackingRef.current = tracking;
  const applySeq = useRef(0); // the latest change of camera or effect wins
  const failRef = useRef(null);
  const runningFx = useRef(null); // the effects that are being applied now
  const recorder = useRef(null);
  const sceneRef = useRef(() => ({ tiles: [], screen: null }));
  const transcriber = useRef(null);
  const mediaRef = useRef(media);
  mediaRef.current = media;
  const panelRef = useRef(panel);
  panelRef.current = panel;
  const selfId = useRef(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const socketRef = useRef(socket);
  socketRef.current = socket;
  const clock = fmtClock(joinedAt);

  /* ---------- local devices */
  const listDevices = useCallback(async () => {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      setDevices({ audio: all.filter((d) => d.kind === 'audioinput'), video: all.filter((d) => d.kind === 'videoinput') });
    } catch {
      /* ignore */
    }
  }, []);

  const refreshCamStream = useCallback(() => {
    const t = [tracks.current.audio, tracks.current.videoOut].filter(Boolean);
    setLocal((l) => ({ ...l, camStream: t.length ? new MediaStream(t) : null }));
  }, []);

  const sendersFor = (index) => [...pcs.current.values()].map(({ pc }) => pc.getTransceivers()[index]?.sender).filter(Boolean);
  const replaceTrack = (index, track) => Promise.all(sendersFor(index).map((s) => s.replaceTrack(track).catch(() => {})));

  /** Sends the camera, or the camera through the effects */
  const applyVideoOut = useCallback(async () => {
    applySeq.current += 1;
    const seq = applySeq.current;
    const cam = tracks.current.video;
    let out = cam;
    if (cam && backgroundsSupported() && (bgRef.current.type !== 'none' || trackingRef.current)) {
      setBgLoading(true);
      try {
        bgProc.current = bgProc.current || createCameraProcessor({ onFail: () => failRef.current?.() });
        const fx = { effect: bgRef.current, tracking: trackingRef.current };
        out = await bgProc.current.start(cam, fx);
        if (seq === applySeq.current) runningFx.current = fx;
      } catch (e) {
        if (seq !== applySeq.current) return;
        console.warn('[meet] camera effects', e);
        toast.error('Camera effects could not be loaded on this device');
        // keep what already works: a blur that is on must not disappear because something else failed to load
        const keep = runningFx.current && tracks.current.videoOut && tracks.current.videoOut !== cam ? runningFx.current : null;
        bgRef.current = keep?.effect || { type: 'none' };
        setBg(bgRef.current);
        saveEffect(bgRef.current);
        trackingRef.current = !!keep?.tracking;
        setTracking(trackingRef.current);
        saveTracking(trackingRef.current);
        out = keep ? tracks.current.videoOut : cam;
      }
    }
    // something else was chosen, or the camera changed, while the effect was loading
    if (seq !== applySeq.current) return;
    setBgLoading(false);
    if (tracks.current.videoOut !== out) {
      tracks.current.videoOut = out;
      await replaceTrack(1, out);
      refreshCamStream();
    }
    // only now, so the others do not see a frozen picture in between
    if (seq === applySeq.current && out === cam) {
      bgProc.current?.stop();
      bgProc.current = null;
      runningFx.current = null;
    }
  }, [refreshCamStream]); // eslint-disable-line react-hooks/exhaustive-deps

  const startAudio = useCallback(async (deviceId) => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      tracks.current.audio?.stop();
      const t = s.getAudioTracks()[0];
      t.enabled = mediaRef.current.audio;
      tracks.current.audio = t;
      // headset unplugged or switched off (not fired by our own stop()): carry on with the default microphone
      t.onended = async () => {
        if (tracks.current.audio !== t) return;
        setDeviceIds((d) => ({ ...d, audio: '' }));
        if (await startAudio()) toast('Your microphone was disconnected. Now using the default microphone.', { icon: '🎙️' });
        else toast.error('Your microphone was disconnected, so the others cannot hear you');
      };
      await replaceTrack(0, t);
      refreshCamStream();
      setMediaError((m) => (m.startsWith('Microphone') ? '' : m));
      if (phaseRef.current === 'in') socketRef.current?.emit('meet:media', { audio: t.enabled });
      return true;
    } catch (e) {
      // the button shows muted from here on, so a microphone that is still open must be silent too
      if (tracks.current.audio) tracks.current.audio.enabled = false;
      if (phaseRef.current === 'in') socketRef.current?.emit('meet:media', { audio: false });
      setMediaError('Microphone is blocked or not available. Allow microphone access in your browser to talk.');
      setMedia((m) => ({ ...m, audio: false }));
      return false;
    }
  }, [refreshCamStream]); // eslint-disable-line react-hooks/exhaustive-deps

  // tracking zooms into the picture, so it asks the camera for more pixels
  const cameraSize = () => (trackingRef.current && backgroundsSupported()
    ? { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 24 } }
    : { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24 } });

  const startVideo = useCallback(async (deviceId) => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { deviceId: deviceId ? { exact: deviceId } : undefined, ...cameraSize() } });
      tracks.current.video?.stop();
      tracks.current.video = s.getVideoTracks()[0];
      await applyVideoOut();
      return true;
    } catch (e) {
      setMediaError('Camera is blocked or not available. Allow camera access in your browser to be seen.');
      setMedia((m) => ({ ...m, video: false }));
      return false;
    }
  }, [applyVideoOut]);

  const stopVideo = useCallback(async () => {
    tracks.current.video?.stop();
    tracks.current.video = null;
    tracks.current.videoOut = null;
    applySeq.current += 1;
    setBgLoading(false);
    bgProc.current?.stop();
    bgProc.current = null;
    runningFx.current = null;
    await replaceTrack(1, null);
    refreshCamStream();
  }, [refreshCamStream]); // eslint-disable-line react-hooks/exhaustive-deps

  const chooseBg = async (eff) => {
    bgRef.current = eff;
    setBg(eff);
    saveEffect(eff);
    if (tracks.current.video) await applyVideoOut();
  };

  const chooseTracking = async (on) => {
    trackingRef.current = on;
    setTracking(on);
    saveTracking(on);
    const cam = tracks.current.video;
    if (!cam) return;
    cam.applyConstraints?.(cameraSize()).catch(() => {});
    await applyVideoOut();
  };

  // acquire camera + mic for the lobby preview
  useEffect(() => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setMediaError('Your browser does not support video calls here. Open the site over https in Chrome, Edge, Firefox or Safari.');
      return undefined;
    }
    (async () => {
      await startAudio();
      await startVideo();
      listDevices();
    })();
    navigator.mediaDevices.addEventListener?.('devicechange', listDevices);
    return () => {
      navigator.mediaDevices.removeEventListener?.('devicechange', listDevices);
      Object.values(tracks.current).forEach((t) => t?.stop());
      applySeq.current += 1;
      bgProc.current?.stop();
      transcriber.current?.stop();
      recorder.current?.stop();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- peer connections */
  const send = useCallback((to, data) => socketRef.current?.emit('meet:signal', { to, data }), []);

  const createPc = useCallback((peerId, initiator) => {
    const pc = new RTCPeerConnection({ iceServers: iceServers.current });
    const entry = { pc, pending: [], initiator };
    pcs.current.set(peerId, entry);
    pc.onicecandidate = (e) => e.candidate && send(peerId, { candidate: e.candidate });
    pc.ontrack = (e) => {
      const idx = pc.getTransceivers().indexOf(e.transceiver);
      setPeers((cur) => {
        const p = cur[peerId];
        if (!p) return cur;
        if (idx === 2) return { ...cur, [peerId]: { ...p, screenStream: new MediaStream([e.track]) } };
        const prev = p.camStream ? p.camStream.getTracks().filter((t) => t.kind !== e.track.kind) : [];
        return { ...cur, [peerId]: { ...p, camStream: new MediaStream([...prev, e.track]) } };
      });
    };
    // both people see each other in the call even when no sound or video gets through, so say it
    const warnBlocked = () => toast.error('Could not connect sound and video with someone in this call. A firewall or mobile network may be blocking it.', { id: `net-${peerId}`, duration: 10000 });
    // a blocked connection does not always report "failed"
    setTimeout(() => ['new', 'connecting'].includes(pc.connectionState) && warnBlocked(), 12000);
    pc.onconnectionstatechange = async () => {
      if (pc.connectionState === 'connected') toast.dismiss(`net-${peerId}`);
      if (pc.connectionState === 'failed') warnBlocked();
      if (pc.connectionState === 'failed' && entry.initiator) {
        try {
          const offer = await pc.createOffer({ iceRestart: true });
          await pc.setLocalDescription(offer);
          send(peerId, { sdp: pc.localDescription });
        } catch {
          /* ignore */
        }
      }
    };
    return entry;
  }, [send]);

  const attachLocal = async (pc) => {
    const ts = pc.getTransceivers();
    const local3 = [tracks.current.audio, tracks.current.videoOut, tracks.current.screen];
    await Promise.all(ts.slice(0, 3).map(async (t, i) => {
      t.direction = 'sendrecv';
      await t.sender.replaceTrack(local3[i] || null).catch(() => {});
    }));
  };

  const callPeer = useCallback(async (peerId) => {
    const { pc } = createPc(peerId, true);
    pc.addTransceiver('audio', { direction: 'sendrecv' });
    pc.addTransceiver('video', { direction: 'sendrecv' });
    pc.addTransceiver('video', { direction: 'sendrecv' });
    await attachLocal(pc);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    send(peerId, { sdp: pc.localDescription });
  }, [createPc, send]); // eslint-disable-line react-hooks/exhaustive-deps

  const onSignal = useCallback(async ({ from, data }) => {
    let entry = pcs.current.get(from);
    try {
      if (data.sdp) {
        if (data.sdp.type === 'offer') {
          if (!entry) entry = createPc(from, false);
          await entry.pc.setRemoteDescription(data.sdp);
          await attachLocal(entry.pc);
          const answer = await entry.pc.createAnswer();
          await entry.pc.setLocalDescription(answer);
          send(from, { sdp: entry.pc.localDescription });
        } else if (entry) {
          await entry.pc.setRemoteDescription(data.sdp);
        }
        if (entry) {
          const queued = entry.pending.splice(0);
          for (const c of queued) await entry.pc.addIceCandidate(c).catch(() => {});
        }
      } else if (data.candidate) {
        if (entry && entry.pc.remoteDescription) await entry.pc.addIceCandidate(data.candidate).catch(() => {});
        else if (entry) entry.pending.push(data.candidate);
        else {
          entry = createPc(from, false);
          entry.pending.push(data.candidate);
        }
      }
    } catch (e) {
      console.warn('[meet] signal', e);
    }
  }, [createPc, send]); // eslint-disable-line react-hooks/exhaustive-deps

  const dropPeer = useCallback((peerId) => {
    pcs.current.get(peerId)?.pc.close();
    pcs.current.delete(peerId);
    setPeers((cur) => {
      const n = { ...cur };
      delete n[peerId];
      return n;
    });
    setCaptions((c) => {
      if (!c[peerId]) return c;
      const n = { ...c };
      delete n[peerId];
      return n;
    });
    setPinned((p) => (p === peerId ? null : p));
  }, []);

  const cleanup = useCallback(() => {
    pcs.current.forEach(({ pc }) => pc.close());
    pcs.current.clear();
    setPeers({});
  }, []);

  /* ---------- recording */
  const stopRecording = useCallback(async () => {
    const r = recorder.current;
    if (!r) return;
    recorder.current = null;
    socketRef.current?.emit('meet:record', { on: false });
    setRecBusy(true);
    const t = toast.loading('Saving the recording…');
    const res = await r.stop();
    setRecBusy(false);
    if (res?.failed) toast.error('Part of the recording could not be uploaded', { id: t });
    else toast.success('Recording saved. Find it under Meetings › Past.', { id: t, duration: 5000 });
  }, []);

  const startRecording = async () => {
    const mime = recorderMime();
    if (!mime) return toast.error('Recording is not supported in this browser. Use Chrome, Edge or Firefox on a computer.');
    if (!(await confirm({ title: 'Record this meeting?', text: 'Everyone in the call is told that the meeting is being recorded. Keep this tab open while recording: the recording is made and uploaded from your browser.', confirmText: 'Start recording', danger: false }))) return;
    setRecBusy(true);
    socket.emit('meet:record', { on: true, mime }, (res) => {
      setRecBusy(false);
      if (res?.error) return toast.error(res.error);
      try {
        const r = createMeetingRecorder({
          getScene: () => sceneRef.current(),
          recordingId: res.id,
          mime,
          onError: () => toast.error('The recording could not be uploaded. Check your connection.'),
        });
        recorder.current = r;
        r.start().catch((e) => {
          console.warn('[meet] record', e);
          if (recorder.current === r) recorder.current = null;
          socket.emit('meet:record', { on: false });
          toast.error('Could not start the recording in this browser');
        });
      } catch (e) {
        console.warn('[meet] record', e);
        socket.emit('meet:record', { on: false });
        toast.error('Could not start the recording in this browser');
      }
    });
  };

  /* ---------- socket events while in the call */
  useEffect(() => {
    if (!socket || phase !== 'in') return undefined;
    const onJoined = ({ socketId, user: u, media: m }) => {
      setPeers((cur) => ({ ...cur, [socketId]: { user: u, media: m, camStream: null, screenStream: null } }));
      toast(`${u.name}${u.guest ? ' (guest)' : ''} joined`, { icon: '👋', duration: 2500 });
    };
    const onLeft = ({ socketId }) => dropPeer(socketId);
    const onMedia = ({ socketId, media: m }) => setPeers((cur) => (cur[socketId] ? { ...cur, [socketId]: { ...cur[socketId], media: m } } : cur));
    const onChat = (msg) => {
      setChat((c) => [...c, msg]);
      if (panelRef.current !== 'chat' && msg.socketId !== selfId.current) {
        setUnreadChat((n) => n + 1);
        toast(`${msg.user.name}: ${msg.text.slice(0, 80)}`, { icon: '💬', duration: 3000 });
      }
    };
    const onReaction = ({ name, emoji }) => {
      const id = `${Date.now()}-${Math.random()}`;
      setFloating((f) => [...f, { id, name, emoji, left: 10 + Math.random() * 30 }]);
      setTimeout(() => setFloating((f) => f.filter((x) => x.id !== id)), 4000);
    };
    const onForceMute = ({ by }) => {
      if (tracks.current.audio) tracks.current.audio.enabled = false;
      setMedia((m) => ({ ...m, audio: false }));
      socket.emit('meet:media', { audio: false });
      toast(`${by} muted you`, { icon: '🔇' });
    };
    const end = (reason) => {
      stopRecording();
      cleanup();
      setLeftReason(reason);
      setPhase('left');
    };
    const onRemoved = ({ by, reason }) => end(reason || `${by} removed you from the meeting`);
    const onEnded = ({ by }) => end(`${by} ended the meeting for everyone`);
    const onRecording = ({ on, by, since }) => {
      setRec(on ? { by, since } : null);
      toast(on ? `${by} started recording this meeting` : 'Recording stopped', { icon: on ? '🔴' : '⏹️', duration: 4000 });
    };
    const onTranscript = ({ on, by, lang }) => {
      setTx(on ? { by, lang } : null);
      if (on) setTxLang(lang);
      toast(on ? `${by} turned on the transcript` : 'Transcript stopped', { icon: '📝', duration: 4000 });
    };
    const onCaption = ({ socketId, name, text, final }) => {
      setCaptions((c) => ({ ...c, [socketId]: { name, text, at: Date.now() } }));
      if (final) setTxLines((l) => [...l.slice(-500), { id: `${Date.now()}-${socketId}`, name, text, at: Date.now() }]);
    };
    socket.on('meet:peer-joined', onJoined);
    socket.on('meet:peer-left', onLeft);
    socket.on('meet:peer-media', onMedia);
    socket.on('meet:signal', onSignal);
    socket.on('meet:chat', onChat);
    socket.on('meet:reaction', onReaction);
    socket.on('meet:force-mute', onForceMute);
    socket.on('meet:removed', onRemoved);
    socket.on('meet:ended', onEnded);
    socket.on('meet:recording', onRecording);
    socket.on('meet:transcript', onTranscript);
    socket.on('meet:caption', onCaption);
    return () => {
      socket.off('meet:peer-joined', onJoined);
      socket.off('meet:peer-left', onLeft);
      socket.off('meet:peer-media', onMedia);
      socket.off('meet:signal', onSignal);
      socket.off('meet:chat', onChat);
      socket.off('meet:reaction', onReaction);
      socket.off('meet:force-mute', onForceMute);
      socket.off('meet:removed', onRemoved);
      socket.off('meet:ended', onEnded);
      socket.off('meet:recording', onRecording);
      socket.off('meet:transcript', onTranscript);
      socket.off('meet:caption', onCaption);
    };
  }, [socket, phase, onSignal, dropPeer, cleanup, stopRecording]);

  /* ---------- transcription of my own voice while the transcript is on */
  useEffect(() => {
    if (phase !== 'in' || !tx || !media.audio || !speechSupported() || !socket) return undefined;
    const t = createTranscriber({
      lang: tx.lang,
      onText: (text, final) => {
        socket.emit('meet:caption', { text, final });
        setCaptions((c) => ({ ...c, self: { name: 'You', text, at: Date.now() } }));
        if (final) setTxLines((l) => [...l.slice(-500), { id: `${Date.now()}-self`, name: me.name, text, at: Date.now() }]);
      },
      onError: (err) => toast.error(err === 'language-not-supported' ? 'Your browser cannot transcribe this language' : 'Allow microphone access so your speech can be transcribed'),
    });
    transcriber.current = t;
    t.start();
    return () => {
      t.stop();
      if (transcriber.current === t) transcriber.current = null;
    };
  }, [phase, tx?.lang, !!tx, media.audio, socket]); // eslint-disable-line react-hooks/exhaustive-deps

  // captions fade out a few seconds after the person stops talking
  useEffect(() => {
    if (!tx) return undefined;
    const t = setInterval(() => setCaptions((c) => {
      const keep = Object.entries(c).filter(([, v]) => Date.now() - v.at < 5000);
      return keep.length === Object.keys(c).length ? c : Object.fromEntries(keep);
    }), 1000);
    return () => clearInterval(t);
  }, [tx]);

  const toggleTranscript = (on) => {
    socket?.emit('meet:transcribe', { on, lang: txLang }, (res) => res?.error && toast.error(res.error));
  };

  // socket reconnected while in the call (network blip): join again
  const rejoinRef = useRef(null);
  useEffect(() => {
    if (!socket) return undefined;
    const onConnect = () => phaseRef.current === 'in' && rejoinRef.current?.();
    socket.on('connect', onConnect);
    return () => socket.off('connect', onConnect);
  }, [socket]);
  // leave cleanly when the page is closed or the user navigates away
  useEffect(() => () => {
    if (phaseRef.current === 'in') socket?.emit('meet:leave');
    pcs.current.forEach(({ pc }) => pc.close());
  }, [socket]);
  useEffect(() => {
    const warn = (e) => {
      if (phaseRef.current === 'in') {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  /* ---------- join / leave */
  const join = async () => {
    let s = socket;
    if (guest) {
      const name = guestName.trim();
      if (!name) return toast.error('Enter your name so others know who you are');
      localStorage.setItem('meet-guest-name', name);
      setPhase('joining');
      try {
        s = await prepareJoin(name);
      } catch (e) {
        toast.error(e.message || 'Could not connect');
        setPhase('lobby');
        return;
      }
    } else {
      if (!s || !connected) return toast.error('Connecting to the server… try again in a moment');
      setPhase('joining');
    }
    try {
      iceServers.current = await getIce();
    } catch {
      /* keep default STUN */
    }
    const doJoin = () => new Promise((resolve) => {
      s.emit('meet:join', { code, media: { audio: mediaRef.current.audio && !!tracks.current.audio, video: mediaRef.current.video && !!tracks.current.video } }, async (res) => {
        if (res?.error) {
          toast.error(res.error);
          setPhase('lobby');
          return resolve(false);
        }
        cleanup();
        selfId.current = res.selfId;
        if (res.self) setSelfUser((u) => (guest ? res.self : u));
        setPeers(Object.fromEntries(res.peers.map((p) => [p.socketId, { user: p.user, media: p.media, camStream: null, screenStream: null }])));
        setRec(res.state?.recording || null);
        setTx(res.state?.transcript || null);
        if (res.state?.transcript?.lang) setTxLang(res.state.transcript.lang);
        setPhase('in');
        setJoinedAt((t) => t || Date.now());
        s.emit('meet:media', { ...mediaRef.current, audio: mediaRef.current.audio && !!tracks.current.audio, video: mediaRef.current.video && !!tracks.current.video });
        for (const p of res.peers) await callPeer(p.socketId).catch((e) => console.warn('[meet] call', e));
        resolve(true);
      });
    });
    rejoinRef.current = doJoin;
    await doJoin();
  };

  const leave = (endForAll = false) => {
    stopRecording();
    if (endForAll) socket?.emit('meet:end-all');
    socket?.emit('meet:leave');
    cleanup();
    tracks.current.screen?.stop();
    tracks.current.screen = null;
    setMedia((m) => ({ ...m, screen: false, hand: false }));
    setLocal((l) => ({ ...l, screenStream: null }));
    setRec(null);
    setTx(null);
    setCaptions({});
    setLeftReason(endForAll ? 'You ended the meeting for everyone' : 'You left the meeting');
    setPhase('left');
  };

  /* ---------- controls */
  const updateMedia = (patch) => {
    setMedia((m) => ({ ...m, ...patch }));
    if (phaseRef.current === 'in') socket?.emit('meet:media', patch);
  };

  const toggleAudio = async () => {
    if (!tracks.current.audio || tracks.current.audio.readyState === 'ended') {
      // no microphone yet: this click turns it on, it must not go on to toggle it off again
      mediaRef.current = { ...mediaRef.current, audio: true };
      setMedia((m) => ({ ...m, audio: true }));
      if (!(await startAudio(deviceIds.audio)) && phaseRef.current === 'in') toast.error('Microphone is blocked or not available. Allow microphone access in your browser to talk.');
      return;
    }
    const on = !mediaRef.current.audio || !tracks.current.audio.enabled;
    tracks.current.audio.enabled = on;
    updateMedia({ audio: on });
  };

  const toggleVideo = async () => {
    if (mediaRef.current.video) {
      await stopVideo();
      updateMedia({ video: false });
    } else {
      setMedia((m) => ({ ...m, video: true }));
      if (await startVideo(deviceIds.video)) updateMedia({ video: true });
    }
  };

  // effects broke down during the call: never fall back to showing the real background
  failRef.current = async () => {
    if (bgRef.current.type === 'none') {
      toast.error('Camera tracking stopped working and was turned off');
      await chooseTracking(false);
    } else {
      toast.error('The background effect stopped working, so your camera was turned off');
      await stopVideo();
      updateMedia({ video: false });
    }
  };

  const stopShare = useCallback(async () => {
    tracks.current.screen?.stop();
    tracks.current.screen = null;
    await replaceTrack(2, null);
    setLocal((l) => ({ ...l, screenStream: null }));
    setMedia((m) => ({ ...m, screen: false }));
    socketRef.current?.emit('meet:media', { screen: false });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleShare = async () => {
    if (mediaRef.current.screen) return stopShare();
    if (Object.values(peers).some((p) => p.media.screen)) return toast.error('Someone else is presenting. Ask them to stop first.');
    try {
      const s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15 } }, audio: false });
      const t = s.getVideoTracks()[0];
      if ('contentHint' in t) t.contentHint = 'detail';
      t.onended = () => stopShare();
      tracks.current.screen = t;
      await replaceTrack(2, t);
      setLocal((l) => ({ ...l, screenStream: new MediaStream([t]) }));
      updateMedia({ screen: true });
    } catch (e) {
      if (e?.name !== 'NotAllowedError') toast.error('Could not share your screen');
    }
  };

  const toggleHand = () => updateMedia({ hand: !mediaRef.current.hand });

  const sendReaction = (emoji) => {
    socket?.emit('meet:reaction', { emoji });
    setReactOpen(false);
  };

  const changeDevice = async (kind, id) => {
    setDeviceIds((d) => ({ ...d, [kind]: id }));
    if (kind === 'audio') await startAudio(id);
    else if (mediaRef.current.video) await startVideo(id);
  };

  const setPublic = async (isPublic) => {
    try {
      await api.put(`/teams/meetings/${code}`, { is_public: isPublic });
      setMeeting((m) => ({ ...m, is_public: isPublic ? 1 : 0 }));
      toast.success(isPublic ? 'Anyone with the link can join now' : 'Only team members can join now');
    } catch (e) {
      toast.error(errMsg(e));
    }
  };

  const copyLink = () => navigator.clipboard?.writeText(meetLink(code)).then(() => toast.success('Meeting link copied'));

  // keyboard shortcuts: Ctrl/Cmd + D mic, Ctrl/Cmd + E camera
  useEffect(() => {
    const onKey = (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key === 'd') {
        e.preventDefault();
        toggleAudio();
      } else if (e.key === 'e') {
        e.preventDefault();
        toggleVideo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  /* ---------- feedback guard: two devices in one room make the call howl, so mute this mic when it hears that */
  const othersHere = Object.keys(peers).length > 0;
  useEffect(() => {
    const track = tracks.current.audio;
    if (phase !== 'in' || !media.audio || !othersHere || !track) return undefined;
    return watchForFeedback(track, () => {
      if (!tracks.current.audio?.enabled) return;
      tracks.current.audio.enabled = false;
      updateMedia({ audio: false });
      toast('Your microphone was muted because the call started to echo. Is another device in this room in the meeting? Use headphones, or keep only one device unmuted.', { icon: '🔇', duration: 9000 });
    });
  }, [phase, media.audio, othersHere, local.camStream]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- active speaker detection */
  useEffect(() => {
    if (phase !== 'in') return undefined;
    let ctx;
    try {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
    } catch {
      return undefined;
    }
    const analysers = {};
    const add = (key, stream) => {
      const track = stream?.getAudioTracks()[0];
      if (!track) return;
      try {
        const src = ctx.createMediaStreamSource(new MediaStream([track]));
        const an = ctx.createAnalyser();
        an.fftSize = 512;
        src.connect(an);
        analysers[key] = an;
      } catch {
        /* ignore */
      }
    };
    add('self', local.camStream);
    Object.entries(peers).forEach(([id, p]) => add(id, p.camStream));
    const buf = new Uint8Array(256);
    const t = setInterval(() => {
      const out = {};
      Object.entries(analysers).forEach(([k, an]) => {
        an.getByteFrequencyData(buf);
        const avg = buf.reduce((s, v) => s + v, 0) / buf.length;
        out[k] = avg > 18;
      });
      setSpeaking(out);
    }, 250);
    return () => {
      clearInterval(t);
      ctx.close();
    };
    // rebuild when streams change
  }, [phase, local.camStream, Object.values(peers).map((p) => p.camStream?.id).join()]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- derived layout */
  const selfP = useMemo(() => ({ user: { ...me, avatar: me?.avatar || me?.employee_photo }, media, camStream: local.camStream, screenStream: local.screenStream }), [me, media, local]);
  const everyone = useMemo(() => [['self', selfP], ...Object.entries(peers)], [selfP, peers]);
  const presenter = everyone.find(([, p]) => p.media.screen && p.screenStream);
  const spotlight = presenter ? { key: `${presenter[0]}-screen`, screen: true, entry: presenter } : pinned && (pinned === 'self' || peers[pinned]) ? { key: pinned, entry: everyone.find(([k]) => k === pinned) } : null;
  const isHost = !guest && meeting && (meeting.host_id === me?.id || me?.role === 'admin');
  sceneRef.current = () => ({
    tiles: everyone.map(([, p]) => ({ name: p.user.name, stream: p.camStream, video: p.media.video, muted: !p.media.audio })),
    screen: presenter ? { stream: presenter[1].screenStream } : null,
  });

  /* ---------- left screen */
  if (phase === 'left') {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-navy-950 p-6 text-center text-white">
        <div className="rounded-full bg-white/5 p-5"><PhoneOff className="h-10 w-10 text-white/60" /></div>
        <h1 className="mt-5 text-2xl font-bold text-white">{leftReason}</h1>
        {clock && <p className="mt-1 text-sm text-white/50">Time in call: {clock}</p>}
        {recBusy && <p className="mt-4 flex items-center gap-2 text-sm text-amber-200"><Loader2 className="h-4 w-4 animate-spin" /> Saving the recording, keep this page open…</p>}
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <button onClick={() => { setPhase('lobby'); setJoinedAt(null); setChat([]); setTxLines([]); }} className="btn border border-white/20 text-white hover:bg-white/10">Rejoin</button>
          {guest ? (
            <a href="/" className="btn-primary">Go to website</a>
          ) : (
            <Link to={meeting.channel_id ? `/admin/teams/${meeting.channel_id}` : '/admin/meetings'} className="btn-primary">{meeting.channel_id ? 'Back to chat' : 'Back to meetings'}</Link>
          )}
        </div>
      </div>
    );
  }

  /* ---------- lobby */
  if (phase !== 'in') {
    const inCall = meeting.in_call;
    const canJoin = phase !== 'joining' && (guest ? guestName.trim() : connected);
    return (
      <div className="min-h-screen bg-gradient-to-br from-navy-950 via-navy-900 to-slate-900 text-white">
        <div className="flex items-center justify-between px-4 py-4 sm:px-8">
          {guest ? (
            <a href="/" className="flex items-center gap-2 text-sm text-white/70 hover:text-white"><img src="/logo.png" alt="" className="h-7 w-auto rounded bg-white/90 px-1" /></a>
          ) : (
            <button onClick={() => navigate(-1)} className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-sm text-white/70 hover:bg-white/10 hover:text-white"><ChevronLeft className="h-4 w-4" /> Back</button>
          )}
          <p className="text-sm text-white/60">{guest ? 'Joining as a guest' : me.name}</p>
        </div>
        <div className="mx-auto grid max-w-6xl items-start gap-8 px-4 pb-10 pt-2 sm:px-8 lg:grid-cols-[1.4fr_1fr] lg:pt-10">
          <div>
            <div className="relative aspect-video overflow-hidden rounded-3xl bg-slate-800 shadow-2xl ring-1 ring-white/10">
              {media.video && local.camStream?.getVideoTracks().length ? <VideoEl stream={local.camStream} mirror /> : (
                <div className="flex h-full items-center justify-center"><Avatar src={me.avatar || me.employee_photo} name={me.name} size="h-24 w-24 text-3xl" /></div>
              )}
              {bgLoading && <div className="absolute left-3 top-3 flex items-center gap-2 rounded-lg bg-black/60 px-3 py-1.5 text-xs"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Applying effects…</div>}
              <div className="absolute bottom-4 left-1/2 flex -translate-x-1/2 gap-3">
                <CtlButton on={media.audio} onClick={toggleAudio} title={media.audio ? 'Turn off microphone' : 'Turn on microphone'}>{media.audio ? <Mic className="h-5 w-5" /> : <MicOff className="h-5 w-5" />}</CtlButton>
                <CtlButton on={media.video} onClick={toggleVideo} title={media.video ? 'Turn off camera' : 'Turn on camera'}>{media.video ? <Video className="h-5 w-5" /> : <VideoOff className="h-5 w-5" />}</CtlButton>
                {backgroundsSupported() && (
                  <CtlButton active={lobbyBg || tracking || bg.type !== 'none'} onClick={() => setLobbyBg(!lobbyBg)} title="Backgrounds and camera tracking"><Sparkles className="h-5 w-5" /></CtlButton>
                )}
              </div>
            </div>
            {mediaError && <p className="mt-3 rounded-xl bg-amber-500/15 px-4 py-2.5 text-sm text-amber-200">{mediaError}</p>}
            {lobbyBg && (
              <div className="mt-4 rounded-2xl bg-white/5 p-4 ring-1 ring-white/10">
                <div className="mb-3 flex items-center justify-between">
                  <p className="font-semibold text-white">Backgrounds and effects</p>
                  <button onClick={() => setLobbyBg(false)} className="rounded-lg p-1 text-white/60 hover:bg-white/10"><X className="h-4 w-4" /></button>
                </div>
                <BackgroundPicker value={bg} onChange={chooseBg} tracking={tracking} onTracking={chooseTracking} loading={bgLoading} dark />
              </div>
            )}
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <select className="rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white" value={deviceIds.audio} onChange={(e) => changeDevice('audio', e.target.value)}>
                <option value="" className="text-navy-900">Default microphone</option>
                {devices.audio.map((d) => <option key={d.deviceId} value={d.deviceId} className="text-navy-900">{d.label || 'Microphone'}</option>)}
              </select>
              <select className="rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-sm text-white" value={deviceIds.video} onChange={(e) => changeDevice('video', e.target.value)}>
                <option value="" className="text-navy-900">Default camera</option>
                {devices.video.map((d) => <option key={d.deviceId} value={d.deviceId} className="text-navy-900">{d.label || 'Camera'}</option>)}
              </select>
            </div>
          </div>
          <div className="text-center lg:pt-10 lg:text-left">
            <span className={cn('inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold', meeting.is_public ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/10 text-white/70')}>
              {meeting.is_public ? <><Globe className="h-3.5 w-3.5" /> Public meeting</> : <><Lock className="h-3.5 w-3.5" /> Internal meeting</>}
            </span>
            <h1 className="mt-3 text-3xl font-bold text-white">{meeting.title}</h1>
            {meeting.description && <p className="mt-2 text-white/60">{meeting.description}</p>}
            <p className="mt-3 text-sm text-white/60">
              Hosted by {meeting.host_name}
              {meeting.scheduled_at && ` · ${new Date(meeting.scheduled_at.replace(' ', 'T')).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}`}
            </p>
            <p className="mt-6 text-sm font-medium text-white/80">{inCall ? `${inCall} ${inCall === 1 ? 'person is' : 'people are'} in the call` : 'No one else is here yet'}</p>
            {meeting.status === 'cancelled' ? (
              <p className="mt-6 rounded-xl bg-red-500/15 px-4 py-3 text-red-200">This meeting was cancelled.</p>
            ) : (
              <form onSubmit={(e) => { e.preventDefault(); if (canJoin) join(); }} className="mx-auto mt-6 max-w-sm lg:mx-0">
                {guest && (
                  <input
                    className="mb-3 w-full rounded-xl border border-white/15 bg-white/10 px-4 py-3 text-white placeholder:text-white/40 focus:border-brand-400 focus:outline-none"
                    placeholder="Your name"
                    maxLength={60}
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                    autoFocus
                  />
                )}
                <button type="submit" disabled={!canJoin} className="btn-primary px-10 py-3 text-base">
                  {phase === 'joining' || (!guest && !connected) ? <Loader2 className="h-5 w-5 animate-spin" /> : <Video className="h-5 w-5" />} {guest || connected ? 'Join now' : 'Connecting…'}
                </button>
              </form>
            )}
            <button onClick={copyLink} className="mt-4 flex w-full items-center justify-center gap-2 text-sm text-white/60 hover:text-white lg:justify-start">
              <Copy className="h-4 w-4" /> Copy meeting link · <span className="font-mono">{meeting.code}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  /* ---------- in call */
  const gridItems = spotlight ? everyone.filter(([k]) => spotlight.screen || k !== spotlight.key) : everyone;
  const n = gridItems.length;
  const cols = n <= 1 ? 'grid-cols-1' : n <= 2 ? 'grid-cols-1 sm:grid-cols-2' : n <= 4 ? 'grid-cols-2' : n <= 9 ? 'grid-cols-2 md:grid-cols-3' : 'grid-cols-3 md:grid-cols-4';
  const handCount = everyone.filter(([, p]) => p.media.hand).length;
  const liveCaptions = Object.entries(captions).sort((a, b) => a[1].at - b[1].at).slice(-3);
  const panelTitle = { chat: 'In-call messages', people: `People (${everyone.length})`, settings: 'Settings', effects: 'Backgrounds and effects', transcript: 'Transcript', info: 'Meeting details' }[panel];
  const menuItem = (icon, label, onClick, extra) => (
    <button onClick={() => { setMoreOpen(false); onClick(); }} className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm text-slate-700 hover:bg-slate-100">
      {icon} <span className="flex-1">{label}</span> {extra}
    </button>
  );

  return (
    <div className="fixed inset-0 flex flex-col bg-navy-950 text-white">
      {Object.entries(peers).map(([id, p]) => <AudioEl key={id} stream={p.camStream} />)}

      <div className="flex min-h-0 flex-1">
        <main className="relative flex min-w-0 flex-1 flex-col p-2 sm:p-3">
          {(rec || tx) && (
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs font-semibold">
              {rec && (
                <span className="flex items-center gap-1.5 rounded-full bg-red-600/90 px-3 py-1" title={`Recording started by ${rec.by}`}>
                  <span className="h-2 w-2 animate-pulse rounded-full bg-white" /> REC {fmtClock(rec.since)}
                </span>
              )}
              {tx && (
                <button onClick={() => setPanel(panel === 'transcript' ? null : 'transcript')} className="flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1 hover:bg-white/20" title={`Transcript turned on by ${tx.by}`}>
                  <ScrollText className="h-3.5 w-3.5" /> Transcribing
                </button>
              )}
            </div>
          )}
          {spotlight ? (
            <div className="flex min-h-0 flex-1 flex-col gap-2 lg:flex-row">
              <div className="relative min-h-0 flex-1 overflow-hidden rounded-2xl bg-black">
                {spotlight.screen ? (
                  <>
                    <VideoEl stream={spotlight.entry[1].screenStream} contain />
                    <div className="absolute left-3 top-3 flex items-center gap-2 rounded-lg bg-black/60 px-3 py-1.5 text-sm">
                      <MonitorUp className="h-4 w-4 text-emerald-400" /> {spotlight.entry[0] === 'self' ? 'You are presenting' : `${spotlight.entry[1].user.name} is presenting`}
                      {spotlight.entry[0] === 'self' && <button onClick={stopShare} className="ml-2 rounded-md bg-red-600 px-2 py-0.5 text-xs font-semibold hover:bg-red-700">Stop</button>}
                    </div>
                  </>
                ) : (
                  <Tile p={spotlight.entry[1]} self={spotlight.key === 'self'} speaking={speaking[spotlight.key]} pinned onPin={() => setPinned(null)} />
                )}
              </div>
              <div className="flex shrink-0 gap-2 overflow-auto lg:w-56 lg:flex-col thin-scroll">
                {gridItems.map(([k, p]) => (
                  <div key={k} className="aspect-video w-40 shrink-0 lg:w-full">
                    <Tile p={p} self={k === 'self'} speaking={speaking[k]} small pinned={pinned === k} onPin={() => setPinned(pinned === k ? null : k)} />
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className={cn('grid min-h-0 flex-1 auto-rows-fr gap-2', cols)}>
              {gridItems.map(([k, p]) => (
                <div key={k} className="min-h-0">
                  <Tile p={p} self={k === 'self'} speaking={speaking[k]} pinned={pinned === k} onPin={n > 1 ? () => setPinned(pinned === k ? null : k) : undefined} />
                </div>
              ))}
            </div>
          )}
          {n === 1 && !spotlight && (
            <div className="pointer-events-none absolute inset-x-0 top-6 flex justify-center">
              <div className="pointer-events-auto rounded-2xl bg-black/60 px-5 py-3 text-center text-sm">
                <p className="font-semibold">You're the only one here</p>
                <button onClick={copyLink} className="mt-1 inline-flex items-center gap-1.5 text-brand-300 hover:text-brand-200"><Copy className="h-3.5 w-3.5" /> Copy link to invite others</button>
              </div>
            </div>
          )}
          {tx && showCaptions && liveCaptions.length > 0 && (
            <div className="pointer-events-none absolute inset-x-0 bottom-6 flex justify-center px-4">
              <div className="max-w-3xl space-y-1 rounded-xl bg-black/75 px-4 py-2.5 text-[15px] leading-snug">
                {liveCaptions.map(([k, c]) => (
                  <p key={k}><span className="font-semibold text-brand-300">{c.name}: </span>{c.text.length > 220 ? `…${c.text.slice(-220)}` : c.text}</p>
                ))}
              </div>
            </div>
          )}
          {floating.map((f) => (
            <div key={f.id} className="pointer-events-none absolute bottom-24 animate-[floatUp_4s_ease-out_forwards] text-center" style={{ left: `${f.left}%` }}>
              <div className="text-4xl">{f.emoji}</div>
              <div className="mt-1 rounded bg-black/50 px-1.5 text-[11px]">{f.name.split(' ')[0]}</div>
            </div>
          ))}
        </main>

        {panel && (
          <aside className="absolute inset-0 z-20 flex flex-col bg-white text-slate-800 sm:static sm:m-3 sm:ml-0 sm:w-80 sm:rounded-2xl">
            <div className="flex h-14 shrink-0 items-center justify-between border-b border-slate-100 px-4">
              <p className="font-semibold text-navy-900">{panelTitle}</p>
              <button onClick={() => setPanel(null)} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></button>
            </div>
            {panel === 'chat' && <CallChat chat={chat} selfId={selfId.current} onSend={(text) => socket?.emit('meet:chat', { text })} />}
            {panel === 'people' && (
              <div className="flex-1 space-y-1 overflow-y-auto p-3 thin-scroll">
                {everyone.map(([k, p]) => (
                  <div key={k} className="group flex items-center gap-3 rounded-xl px-2 py-2 hover:bg-slate-50">
                    <Avatar src={p.user.avatar} name={p.user.name} size="h-9 w-9" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{p.user.name}{k === 'self' && ' (You)'}</p>
                      <p className="text-xs text-slate-500">{p.user.guest ? 'Guest' : p.user.id === meeting.host_id ? 'Host' : 'Participant'}{p.media.screen ? ' · presenting' : ''}</p>
                    </div>
                    {p.media.hand && <Hand className="h-4 w-4 text-amber-500" />}
                    {p.media.audio ? <Mic className="h-4 w-4 text-slate-400" /> : <MicOff className="h-4 w-4 text-red-500" />}
                    {isHost && k !== 'self' && (
                      <div className="flex gap-1 sm:hidden sm:group-hover:flex">
                        {p.media.audio && <button onClick={() => socket.emit('meet:mute-peer', { socketId: k })} className="rounded-lg p-1 text-slate-500 hover:bg-slate-200" title="Mute"><MicOff className="h-4 w-4" /></button>}
                        <button onClick={() => socket.emit('meet:remove-peer', { socketId: k })} className="rounded-lg p-1 text-red-500 hover:bg-red-50" title="Remove from call"><UserMinus className="h-4 w-4" /></button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
            {panel === 'info' && (
              <div className="space-y-5 overflow-y-auto p-4 text-sm">
                <div>
                  <p className="text-xs font-semibold uppercase text-slate-500">Joining info</p>
                  <p className="mt-1 break-all text-slate-700">{meetLink(code)}</p>
                  <button onClick={copyLink} className="btn-outline btn-sm mt-2"><Copy className="h-4 w-4" /> Copy link</button>
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase text-slate-500">Meeting code</p>
                  <p className="mt-1 font-mono text-slate-700">{meeting.code}</p>
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase text-slate-500">Who can join</p>
                  {isHost ? (
                    <div className="mt-2 space-y-2">
                      {[[0, Lock, 'Internal', 'Only people signed in to the panel'], [1, Globe, 'Public', 'Anyone with the link, no account needed']].map(([v, I, t, d]) => (
                        <label key={v} className={cn('flex cursor-pointer items-start gap-3 rounded-xl border p-3', Number(!!meeting.is_public) === v ? 'border-brand-500 bg-brand-50' : 'border-slate-200 hover:bg-slate-50')}>
                          <input type="radio" className="mt-1" checked={Number(!!meeting.is_public) === v} onChange={() => setPublic(!!v)} />
                          <span><span className="flex items-center gap-1.5 font-medium text-navy-900"><I className="h-4 w-4" /> {t}</span><span className="text-xs text-slate-500">{d}</span></span>
                        </label>
                      ))}
                      <p className="text-xs text-slate-500">Switching to internal removes any guests in the call.</p>
                    </div>
                  ) : (
                    <p className="mt-1 text-slate-600">{meeting.is_public ? 'Anyone with the link can join, including guests without an account.' : 'Only people signed in to the panel can join with this link.'}</p>
                  )}
                </div>
              </div>
            )}
            {panel === 'effects' && (
              <div className="flex-1 overflow-y-auto p-4 thin-scroll">
                {!media.video && <p className="mb-3 rounded-xl bg-amber-50 p-3 text-xs text-amber-800">Turn on your camera to see the effect.</p>}
                <BackgroundPicker value={bg} onChange={chooseBg} tracking={tracking} onTracking={chooseTracking} loading={bgLoading} />
              </div>
            )}
            {panel === 'transcript' && (
              <TranscriptPanel
                tx={tx}
                lines={txLines}
                isHost={isHost}
                lang={txLang}
                setLang={setTxLang}
                onToggle={toggleTranscript}
                showCaptions={showCaptions}
                setShowCaptions={setShowCaptions}
              />
            )}
            {panel === 'settings' && (
              <div className="space-y-4 p-4">
                <label className="block text-sm">
                  <span className="label">Microphone</span>
                  <select className="input" value={deviceIds.audio} onChange={(e) => changeDevice('audio', e.target.value)}>
                    <option value="">Default</option>
                    {devices.audio.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || 'Microphone'}</option>)}
                  </select>
                </label>
                <label className="block text-sm">
                  <span className="label">Camera</span>
                  <select className="input" value={deviceIds.video} onChange={(e) => changeDevice('video', e.target.value)}>
                    <option value="">Default</option>
                    {devices.video.map((d) => <option key={d.deviceId} value={d.deviceId}>{d.label || 'Camera'}</option>)}
                  </select>
                </label>
                <p className="text-xs text-slate-500">Shortcuts: Ctrl+D microphone, Ctrl+E camera.</p>
              </div>
            )}
          </aside>
        )}
      </div>

      {/* control bar */}
      <footer className="relative flex shrink-0 items-center justify-between gap-2 px-3 pb-3 pt-1 sm:px-5">
        <div className="hidden min-w-0 items-center gap-3 text-sm md:flex md:w-1/4">
          <span className="font-mono text-white/80">{clock}</span>
          <span className="text-white/30">|</span>
          <span className="truncate font-medium">{meeting.title}</span>
        </div>
        <div className="flex flex-1 items-center justify-center gap-2 sm:gap-3">
          <CtlButton on={media.audio} onClick={toggleAudio} title={media.audio ? 'Mute (Ctrl+D)' : 'Unmute (Ctrl+D)'}>{media.audio ? <Mic className="h-5 w-5" /> : <MicOff className="h-5 w-5" />}</CtlButton>
          <CtlButton on={media.video} onClick={toggleVideo} title={media.video ? 'Turn off camera (Ctrl+E)' : 'Turn on camera (Ctrl+E)'}>{media.video ? <Video className="h-5 w-5" /> : <VideoOff className="h-5 w-5" />}</CtlButton>
          {canShareScreen && (
            <CtlButton active={media.screen} onClick={toggleShare} title={media.screen ? 'Stop presenting' : 'Present your screen'}>{media.screen ? <MonitorOff className="h-5 w-5" /> : <Monitor className="h-5 w-5" />}</CtlButton>
          )}
          <span className="hidden sm:contents">
            <CtlButton active={media.hand} onClick={toggleHand} title={media.hand ? 'Lower hand' : 'Raise hand'}><Hand className="h-5 w-5" /></CtlButton>
          </span>
          <div className="relative hidden sm:block">
            <CtlButton onClick={() => setReactOpen(!reactOpen)} title="Send a reaction"><Smile className="h-5 w-5" /></CtlButton>
            {reactOpen && (
              <div className="absolute bottom-14 left-1/2 z-30 flex -translate-x-1/2 gap-1 rounded-full bg-slate-800 p-1.5 shadow-xl">
                {REACTIONS.map((e) => <button key={e} onClick={() => sendReaction(e)} className="rounded-full p-1.5 text-2xl transition hover:scale-125 hover:bg-slate-700">{e}</button>)}
              </div>
            )}
          </div>
          {tx && (
            <span className="hidden sm:contents">
            <CtlButton active={showCaptions} onClick={() => setShowCaptions(!showCaptions)} title={showCaptions ? 'Hide captions' : 'Show captions'}>{showCaptions ? <Captions className="h-5 w-5" /> : <CaptionsOff className="h-5 w-5" />}</CtlButton>
            </span>
          )}
          <div className="relative">
            <CtlButton active={moreOpen} onClick={() => setMoreOpen(!moreOpen)} title="More options"><MoreVertical className="h-5 w-5" /></CtlButton>
            {moreOpen && (
              <>
                <div className="fixed inset-0 z-20" onClick={() => setMoreOpen(false)} />
                <div className="absolute bottom-14 left-1/2 z-30 w-64 -translate-x-1/2 overflow-hidden rounded-2xl bg-white py-1.5 shadow-2xl">
                  {isHost && menuItem(
                    rec && recorder.current ? <Square className="h-5 w-5 text-red-600" /> : <Disc className="h-5 w-5 text-red-600" />,
                    rec && recorder.current ? 'Stop recording' : 'Record meeting',
                    () => (recorder.current ? stopRecording() : rec ? toast(`${rec.by} is already recording`) : startRecording()),
                    recBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : null
                  )}
                  {menuItem(<ScrollText className="h-5 w-5 text-slate-500" />, tx ? 'Transcript' : isHost ? 'Turn on transcript' : 'Transcript', () => setPanel('transcript'), tx ? <span className="h-2 w-2 rounded-full bg-emerald-500" /> : null)}
                  {backgroundsSupported() && menuItem(<Sparkles className="h-5 w-5 text-slate-500" />, 'Backgrounds and effects', () => setPanel('effects'))}
                  <div className="sm:hidden">
                    {tx && menuItem(showCaptions ? <CaptionsOff className="h-5 w-5 text-slate-500" /> : <Captions className="h-5 w-5 text-slate-500" />, showCaptions ? 'Hide captions' : 'Show captions', () => setShowCaptions(!showCaptions))}
                    {menuItem(<Hand className="h-5 w-5 text-slate-500" />, media.hand ? 'Lower hand' : 'Raise hand', toggleHand)}
                    {menuItem(<Smile className="h-5 w-5 text-slate-500" />, 'Send a reaction', () => setReactOpen(true))}
                    {menuItem(<Info className="h-5 w-5 text-slate-500" />, 'Meeting details', () => setPanel('info'))}
                  </div>
                  {menuItem(<Settings2 className="h-5 w-5 text-slate-500" />, 'Settings', () => setPanel('settings'))}
                  {isHost && everyone.length > 1 && <div className="sm:hidden">{menuItem(<LogOut className="h-5 w-5 text-red-600" />, 'End meeting for all', () => leave(true))}</div>}
                </div>
              </>
            )}
            {reactOpen && (
              <div className="absolute bottom-14 left-1/2 z-30 flex -translate-x-1/2 gap-1 rounded-full bg-slate-800 p-1.5 shadow-xl sm:hidden">
                {REACTIONS.map((e) => <button key={e} onClick={() => sendReaction(e)} className="rounded-full p-1.5 text-2xl">{e}</button>)}
              </div>
            )}
          </div>
          <CtlButton danger onClick={() => leave(false)} title="Leave call"><PhoneOff className="h-5 w-5" /></CtlButton>
          {isHost && everyone.length > 1 && (
            <button onClick={() => leave(true)} className="hidden h-12 items-center gap-1.5 rounded-full bg-red-600/15 px-4 text-sm font-semibold text-red-300 hover:bg-red-600/25 sm:flex" title="End the meeting for everyone">
              <LogOut className="h-4 w-4" /> End for all
            </button>
          )}
        </div>
        <div className="flex items-center justify-end gap-1 md:w-1/4">
          <button onClick={() => setPanel(panel === 'info' ? null : 'info')} className={cn('hidden rounded-full p-2.5 hover:bg-white/10 sm:block', panel === 'info' && 'bg-white/10 text-brand-300')} title="Meeting details"><Info className="h-5 w-5" /></button>
          <button onClick={() => setPanel(panel === 'people' ? null : 'people')} className={cn('relative rounded-full p-2.5 hover:bg-white/10', panel === 'people' && 'bg-white/10 text-brand-300')} title="People">
            <Users className="h-5 w-5" />
            <span className="absolute -right-0.5 -top-0.5 rounded-full bg-slate-600 px-1.5 text-[10px] font-bold">{everyone.length}</span>
            {handCount > 0 && <span className="absolute -bottom-0.5 -right-0.5 rounded-full bg-amber-400 px-1 text-[10px] font-bold text-navy-900">✋{handCount}</span>}
          </button>
          <button onClick={() => { setPanel(panel === 'chat' ? null : 'chat'); setUnreadChat(0); }} className={cn('relative rounded-full p-2.5 hover:bg-white/10', panel === 'chat' && 'bg-white/10 text-brand-300')} title="Chat with everyone">
            <MessageSquare className="h-5 w-5" />
            {unreadChat > 0 && <span className="absolute -right-0.5 -top-0.5 rounded-full bg-brand-500 px-1.5 text-[10px] font-bold">{unreadChat}</span>}
          </button>
        </div>
      </footer>
    </div>
  );
}

function TranscriptPanel({ tx, lines, isHost, lang, setLang, onToggle, showCaptions, setShowCaptions }) {
  const end = useRef();
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [lines]);
  const langName = (TRANSCRIPT_LANGS.find(([v]) => v === (tx?.lang || lang)) || [])[1];
  return (
    <>
      <div className="space-y-3 border-b border-slate-100 p-4">
        {tx ? (
          <div className="flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
            <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" /> On · {langName}
          </div>
        ) : (
          <p className="text-sm text-slate-600">{isHost ? 'Turn this on to save a written record of what everyone says. Everyone sees live captions.' : 'The host has not turned on the transcript.'}</p>
        )}
        {isHost && (
          <div className="flex gap-2">
            {!tx && (
              <select className="input py-2 text-sm" value={lang} onChange={(e) => setLang(e.target.value)}>
                {TRANSCRIPT_LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            )}
            <button onClick={() => onToggle(!tx)} className={cn('btn-sm shrink-0', tx ? 'btn-outline text-red-600' : 'btn-primary')}>{tx ? 'Stop transcript' : 'Start'}</button>
          </div>
        )}
        {tx && (
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <input type="checkbox" checked={showCaptions} onChange={(e) => setShowCaptions(e.target.checked)} /> Show live captions
          </label>
        )}
        {!speechSupported() && <p className="rounded-xl bg-amber-50 p-3 text-xs text-amber-800">Your browser cannot transcribe your voice, so what you say will not be in the transcript. Use Chrome, Edge or Safari.</p>}
      </div>
      <div className="flex-1 space-y-3 overflow-y-auto p-4 thin-scroll">
        {!lines.length && <p className="text-center text-xs text-slate-400">{tx ? 'Lines appear here as people speak.' : 'No transcript yet.'}</p>}
        {lines.map((l) => (
          <div key={l.id}>
            <p className="text-xs"><span className="font-semibold text-navy-900">{l.name}</span> <span className="text-slate-400">{new Date(l.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</span></p>
            <p className="text-sm text-slate-700">{l.text}</p>
          </div>
        ))}
        <div ref={end} />
      </div>
      <p className="border-t border-slate-100 px-4 py-2.5 text-[11px] text-slate-500">The full transcript is saved with the meeting under Meetings › Past.</p>
    </>
  );
}

function CallChat({ chat, selfId, onSend }) {
  const [text, setText] = useState('');
  const end = useRef();
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [chat]);
  const submit = (e) => {
    e.preventDefault();
    if (!text.trim()) return;
    onSend(text.trim());
    setText('');
  };
  return (
    <>
      <div className="flex-1 space-y-3 overflow-y-auto p-4 thin-scroll">
        {!chat.length && <p className="rounded-xl bg-slate-50 p-3 text-center text-xs text-slate-500">Messages are visible to everyone in the call and are not saved after the call ends.</p>}
        {chat.map((m) => (
          <div key={m.id}>
            <p className="text-xs"><span className="font-semibold text-navy-900">{m.socketId === selfId ? 'You' : m.user.name}</span>{m.user.guest && <span className="ml-1 text-slate-400">(guest)</span>} <span className="text-slate-400">{new Date(m.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</span></p>
            <p className="whitespace-pre-wrap break-words text-sm text-slate-700">{m.text}</p>
          </div>
        ))}
        <div ref={end} />
      </div>
      <form onSubmit={submit} className="flex gap-2 border-t border-slate-100 p-3">
        <input className="input py-2" value={text} onChange={(e) => setText(e.target.value)} placeholder="Send a message" />
        <button className="rounded-xl bg-brand-600 p-2.5 text-white hover:bg-brand-700 disabled:opacity-40" disabled={!text.trim()}><Send className="h-4 w-4" /></button>
      </form>
    </>
  );
}
