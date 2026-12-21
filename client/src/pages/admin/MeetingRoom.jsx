import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import {
  ChevronLeft, Copy, Hand, Info, Loader2, LogOut, MessageSquare, Mic, MicOff, Monitor, MonitorOff, MonitorUp, PhoneOff, Pin, PinOff, Send, Settings2, Smile,
  UserMinus, Users, Video, VideoOff, X,
} from 'lucide-react';
import api, { errMsg } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { useRealtime } from '../../context/RealtimeContext';
import { Avatar, PageLoader } from '../../components/ui';
import { cn } from '../../lib/utils';

const REACTIONS = ['👍', '❤️', '😂', '😮', '👏', '🎉'];
const canShareScreen = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia;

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
  useEffect(() => {
    if (!ref.current) return;
    if (ref.current.srcObject !== stream) ref.current.srcObject = stream || null;
    ref.current.play?.().catch(() => {});
  }, [stream]);
  return <audio ref={ref} autoPlay />;
}

function useClock(since) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  if (!since) return '';
  const s = Math.max(0, Math.floor((Date.now() - since) / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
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
        'relative flex h-11 w-11 items-center justify-center rounded-full transition sm:h-12 sm:w-12',
        danger ? 'bg-red-600 text-white hover:bg-red-700' : !on ? 'bg-red-500 text-white hover:bg-red-600' : active ? 'bg-brand-500 text-white hover:bg-brand-600' : 'bg-slate-700 text-white hover:bg-slate-600'
      )}
    >
      {children}
      {badge ? <span className="absolute -right-0.5 -top-0.5 rounded-full bg-brand-500 px-1.5 text-[10px] font-bold">{badge}</span> : null}
    </button>
  );
}

/* ------------------------------------------------------------------ room */
export default function MeetingRoom() {
  const { code } = useParams();
  const { user, loading: authLoading } = useAuth();
  const { socket, connected } = useRealtime();
  const navigate = useNavigate();

  const [meeting, setMeeting] = useState(null);
  const [error, setError] = useState(null);
  const [phase, setPhase] = useState('lobby'); // lobby | joining | in | left
  const [leftReason, setLeftReason] = useState('');
  const [local, setLocal] = useState({ camStream: null, screenStream: null });
  const [media, setMedia] = useState({ audio: true, video: true, screen: false, hand: false });
  const [devices, setDevices] = useState({ audio: [], video: [] });
  const [deviceIds, setDeviceIds] = useState({ audio: '', video: '' });
  const [peers, setPeers] = useState({}); // socketId -> { user, media, camStream, screenStream }
  const [panel, setPanel] = useState(null); // chat | people | info | settings
  const [chat, setChat] = useState([]);
  const [unreadChat, setUnreadChat] = useState(0);
  const [floating, setFloating] = useState([]);
  const [speaking, setSpeaking] = useState({});
  const [pinned, setPinned] = useState(null);
  const [joinedAt, setJoinedAt] = useState(null);
  const [reactOpen, setReactOpen] = useState(false);
  const [mediaError, setMediaError] = useState('');

  const pcs = useRef(new Map()); // socketId -> { pc, polite, pending: [] }
  const iceServers = useRef([{ urls: 'stun:stun.l.google.com:19302' }]);
  const tracks = useRef({ audio: null, video: null, screen: null });
  const mediaRef = useRef(media);
  mediaRef.current = media;
  const panelRef = useRef(panel);
  panelRef.current = panel;
  const selfId = useRef(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const clock = useClock(joinedAt);

  /* ---------- meeting info */
  useEffect(() => {
    if (!user) return;
    api.get(`/teams/meetings/${code}`).then(({ data }) => setMeeting(data)).catch((e) => setError(errMsg(e)));
  }, [code, user]);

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
    const t = [tracks.current.audio, tracks.current.video].filter(Boolean);
    setLocal((l) => ({ ...l, camStream: t.length ? new MediaStream(t) : null }));
  }, []);

  const sendersFor = (index) => [...pcs.current.values()].map(({ pc }) => pc.getTransceivers()[index]?.sender).filter(Boolean);
  const replaceTrack = (index, track) => Promise.all(sendersFor(index).map((s) => s.replaceTrack(track).catch(() => {})));

  const startAudio = useCallback(async (deviceId) => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      tracks.current.audio?.stop();
      const t = s.getAudioTracks()[0];
      t.enabled = mediaRef.current.audio;
      tracks.current.audio = t;
      await replaceTrack(0, t);
      refreshCamStream();
      return true;
    } catch (e) {
      setMediaError('Microphone is blocked or not available. Allow microphone access in your browser to talk.');
      setMedia((m) => ({ ...m, audio: false }));
      return false;
    }
  }, [refreshCamStream]);

  const startVideo = useCallback(async (deviceId) => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { deviceId: deviceId ? { exact: deviceId } : undefined, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 24 } } });
      tracks.current.video?.stop();
      tracks.current.video = s.getVideoTracks()[0];
      await replaceTrack(1, tracks.current.video);
      refreshCamStream();
      return true;
    } catch (e) {
      setMediaError('Camera is blocked or not available. Allow camera access in your browser to be seen.');
      setMedia((m) => ({ ...m, video: false }));
      return false;
    }
  }, [refreshCamStream]);

  const stopVideo = useCallback(async () => {
    tracks.current.video?.stop();
    tracks.current.video = null;
    await replaceTrack(1, null);
    refreshCamStream();
  }, [refreshCamStream]);

  // acquire camera + mic for the lobby preview
  useEffect(() => {
    if (!user || !navigator.mediaDevices?.getUserMedia) {
      if (user) setMediaError('Your browser does not support video calls here. Open the site over https in Chrome, Edge, Firefox or Safari.');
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
    };
  }, [user]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- peer connections */
  const send = useCallback((to, data) => socket?.emit('meet:signal', { to, data }), [socket]);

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
    pc.onconnectionstatechange = async () => {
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
    const local3 = [tracks.current.audio, tracks.current.video, tracks.current.screen];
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
  }, [createPc, send]);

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
  }, [createPc, send]);

  const dropPeer = useCallback((peerId) => {
    pcs.current.get(peerId)?.pc.close();
    pcs.current.delete(peerId);
    setPeers((cur) => {
      const n = { ...cur };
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

  /* ---------- socket events while in the call */
  useEffect(() => {
    if (!socket || phase !== 'in') return undefined;
    const onJoined = ({ socketId, user: u, media: m }) => {
      setPeers((cur) => ({ ...cur, [socketId]: { user: u, media: m, camStream: null, screenStream: null } }));
      toast(`${u.name} joined`, { icon: '👋', duration: 2500 });
    };
    const onLeft = ({ socketId }) => dropPeer(socketId);
    const onMedia = ({ socketId, media: m }) => setPeers((cur) => (cur[socketId] ? { ...cur, [socketId]: { ...cur[socketId], media: m } } : cur));
    const onChat = (msg) => {
      setChat((c) => [...c, msg]);
      if (panelRef.current !== 'chat' && msg.user.id !== user.id) {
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
      cleanup();
      setLeftReason(reason);
      setPhase('left');
    };
    const onRemoved = ({ by }) => end(`${by} removed you from the meeting`);
    const onEnded = ({ by }) => end(`${by} ended the meeting for everyone`);
    socket.on('meet:peer-joined', onJoined);
    socket.on('meet:peer-left', onLeft);
    socket.on('meet:peer-media', onMedia);
    socket.on('meet:signal', onSignal);
    socket.on('meet:chat', onChat);
    socket.on('meet:reaction', onReaction);
    socket.on('meet:force-mute', onForceMute);
    socket.on('meet:removed', onRemoved);
    socket.on('meet:ended', onEnded);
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
    };
  }, [socket, phase, onSignal, dropPeer, cleanup, user]);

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
    if (!socket || !connected) return toast.error('Connecting to the server… try again in a moment');
    setPhase('joining');
    try {
      const { data } = await api.get('/teams/ice');
      iceServers.current = data.iceServers;
    } catch {
      /* keep default STUN */
    }
    const doJoin = () => new Promise((resolve) => {
      socket.emit('meet:join', { code, media: { audio: mediaRef.current.audio && !!tracks.current.audio, video: mediaRef.current.video && !!tracks.current.video } }, async (res) => {
        if (res?.error) {
          toast.error(res.error);
          setPhase('lobby');
          return resolve(false);
        }
        cleanup();
        selfId.current = res.selfId;
        setPeers(Object.fromEntries(res.peers.map((p) => [p.socketId, { user: p.user, media: p.media, camStream: null, screenStream: null }])));
        setPhase('in');
        setJoinedAt((t) => t || Date.now());
        socket.emit('meet:media', { ...mediaRef.current, audio: mediaRef.current.audio && !!tracks.current.audio, video: mediaRef.current.video && !!tracks.current.video });
        for (const p of res.peers) await callPeer(p.socketId).catch((e) => console.warn('[meet] call', e));
        resolve(true);
      });
    });
    rejoinRef.current = doJoin;
    await doJoin();
  };

  const leave = (endForAll = false) => {
    if (endForAll) socket?.emit('meet:end-all');
    socket?.emit('meet:leave');
    cleanup();
    tracks.current.screen?.stop();
    tracks.current.screen = null;
    setMedia((m) => ({ ...m, screen: false, hand: false }));
    setLocal((l) => ({ ...l, screenStream: null }));
    setLeftReason(endForAll ? 'You ended the meeting for everyone' : 'You left the meeting');
    setPhase('left');
  };

  /* ---------- controls */
  const updateMedia = (patch) => {
    setMedia((m) => ({ ...m, ...patch }));
    if (phaseRef.current === 'in') socket?.emit('meet:media', patch);
  };

  const toggleAudio = async () => {
    if (!tracks.current.audio) {
      setMedia((m) => ({ ...m, audio: true }));
      if (!(await startAudio(deviceIds.audio))) return;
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

  const stopShare = useCallback(async () => {
    tracks.current.screen?.stop();
    tracks.current.screen = null;
    await replaceTrack(2, null);
    setLocal((l) => ({ ...l, screenStream: null }));
    setMedia((m) => ({ ...m, screen: false }));
    socket?.emit('meet:media', { screen: false });
  }, [socket]); // eslint-disable-line react-hooks/exhaustive-deps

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
  const selfP = useMemo(() => ({ user: { ...user, avatar: user?.avatar || user?.employee_photo }, media, camStream: local.camStream, screenStream: local.screenStream }), [user, media, local]);
  const everyone = useMemo(() => [['self', selfP], ...Object.entries(peers)], [selfP, peers]);
  const presenter = everyone.find(([, p]) => p.media.screen && p.screenStream);
  const spotlight = presenter ? { key: `${presenter[0]}-screen`, screen: true, entry: presenter } : pinned && (pinned === 'self' || peers[pinned]) ? { key: pinned, entry: everyone.find(([k]) => k === pinned) } : null;
  const isHost = meeting && (meeting.host_id === user?.id || user?.role === 'admin');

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

  /* ---------- left screen */
  if (phase === 'left') {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-navy-950 p-6 text-center text-white">
        <div className="rounded-full bg-white/5 p-5"><PhoneOff className="h-10 w-10 text-white/60" /></div>
        <h1 className="mt-5 text-2xl font-bold text-white">{leftReason}</h1>
        {clock && <p className="mt-1 text-sm text-white/50">Time in call: {clock}</p>}
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <button onClick={() => { setPhase('lobby'); setJoinedAt(null); setChat([]); }} className="btn border border-white/20 text-white hover:bg-white/10">Rejoin</button>
          <Link to={meeting.channel_id ? `/admin/teams/${meeting.channel_id}` : '/admin/meetings'} className="btn-primary">{meeting.channel_id ? 'Back to chat' : 'Back to meetings'}</Link>
        </div>
      </div>
    );
  }

  /* ---------- lobby */
  if (phase !== 'in') {
    const inCall = meeting.in_call;
    return (
      <div className="min-h-screen bg-gradient-to-br from-navy-950 via-navy-900 to-slate-900 text-white">
        <div className="flex items-center justify-between px-4 py-4 sm:px-8">
          <button onClick={() => navigate(-1)} className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-sm text-white/70 hover:bg-white/10 hover:text-white"><ChevronLeft className="h-4 w-4" /> Back</button>
          <p className="text-sm text-white/60">{user.name}</p>
        </div>
        <div className="mx-auto grid max-w-6xl items-center gap-8 px-4 pb-10 pt-2 sm:px-8 lg:grid-cols-[1.4fr_1fr] lg:pt-10">
          <div>
            <div className="relative aspect-video overflow-hidden rounded-3xl bg-slate-800 shadow-2xl ring-1 ring-white/10">
              {media.video && local.camStream?.getVideoTracks().length ? <VideoEl stream={local.camStream} mirror /> : (
                <div className="flex h-full items-center justify-center"><Avatar src={user.avatar || user.employee_photo} name={user.name} size="h-24 w-24 text-3xl" /></div>
              )}
              <div className="absolute bottom-4 left-1/2 flex -translate-x-1/2 gap-3">
                <CtlButton on={media.audio} onClick={toggleAudio} title={media.audio ? 'Turn off microphone' : 'Turn on microphone'}>{media.audio ? <Mic className="h-5 w-5" /> : <MicOff className="h-5 w-5" />}</CtlButton>
                <CtlButton on={media.video} onClick={toggleVideo} title={media.video ? 'Turn off camera' : 'Turn on camera'}>{media.video ? <Video className="h-5 w-5" /> : <VideoOff className="h-5 w-5" />}</CtlButton>
              </div>
            </div>
            {mediaError && <p className="mt-3 rounded-xl bg-amber-500/15 px-4 py-2.5 text-sm text-amber-200">{mediaError}</p>}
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
          <div className="text-center lg:text-left">
            <h1 className="text-3xl font-bold text-white">{meeting.title}</h1>
            {meeting.description && <p className="mt-2 text-white/60">{meeting.description}</p>}
            <p className="mt-3 text-sm text-white/60">
              Hosted by {meeting.host_name}
              {meeting.scheduled_at && ` · ${new Date(meeting.scheduled_at.replace(' ', 'T')).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}`}
            </p>
            <p className="mt-6 text-sm font-medium text-white/80">{inCall ? `${inCall} ${inCall === 1 ? 'person is' : 'people are'} in the call` : 'No one else is here yet'}</p>
            {meeting.status === 'cancelled' ? (
              <p className="mt-6 rounded-xl bg-red-500/15 px-4 py-3 text-red-200">This meeting was cancelled.</p>
            ) : (
              <button onClick={join} disabled={phase === 'joining' || !connected} className="btn-primary mt-6 px-10 py-3 text-base">
                {phase === 'joining' || !connected ? <Loader2 className="h-5 w-5 animate-spin" /> : <Video className="h-5 w-5" />} {connected ? 'Join now' : 'Connecting…'}
              </button>
            )}
            <button
              onClick={() => navigator.clipboard?.writeText(window.location.href).then(() => toast.success('Meeting link copied'))}
              className="mt-4 flex items-center justify-center gap-2 text-sm text-white/60 hover:text-white lg:justify-start"
            >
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

  return (
    <div className="fixed inset-0 flex flex-col bg-navy-950 text-white">
      {Object.entries(peers).map(([id, p]) => <AudioEl key={id} stream={p.camStream} />)}

      <div className="flex min-h-0 flex-1">
        <main className="relative flex min-w-0 flex-1 flex-col p-2 sm:p-3">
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
                <button onClick={() => navigator.clipboard?.writeText(window.location.href).then(() => toast.success('Meeting link copied'))} className="mt-1 inline-flex items-center gap-1.5 text-brand-300 hover:text-brand-200"><Copy className="h-3.5 w-3.5" /> Copy link to invite others</button>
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
              <p className="font-semibold text-navy-900">{panel === 'chat' ? 'In-call messages' : panel === 'people' ? `People (${everyone.length})` : panel === 'settings' ? 'Settings' : 'Meeting details'}</p>
              <button onClick={() => setPanel(null)} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></button>
            </div>
            {panel === 'chat' && <CallChat chat={chat} me={user} onSend={(text) => socket?.emit('meet:chat', { text })} />}
            {panel === 'people' && (
              <div className="flex-1 space-y-1 overflow-y-auto p-3 thin-scroll">
                {everyone.map(([k, p]) => (
                  <div key={k} className="group flex items-center gap-3 rounded-xl px-2 py-2 hover:bg-slate-50">
                    <Avatar src={p.user.avatar} name={p.user.name} size="h-9 w-9" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{p.user.name}{k === 'self' && ' (You)'}</p>
                      <p className="text-xs text-slate-500">{p.user.id === meeting.host_id ? 'Host' : 'Participant'}{p.media.screen ? ' · presenting' : ''}</p>
                    </div>
                    {p.media.hand && <Hand className="h-4 w-4 text-amber-500" />}
                    {p.media.audio ? <Mic className="h-4 w-4 text-slate-400" /> : <MicOff className="h-4 w-4 text-red-500" />}
                    {isHost && k !== 'self' && (
                      <div className="hidden gap-1 group-hover:flex">
                        {p.media.audio && <button onClick={() => socket.emit('meet:mute-peer', { socketId: k })} className="rounded-lg p-1 text-slate-500 hover:bg-slate-200" title="Mute"><MicOff className="h-4 w-4" /></button>}
                        <button onClick={() => socket.emit('meet:remove-peer', { socketId: k })} className="rounded-lg p-1 text-red-500 hover:bg-red-50" title="Remove from call"><UserMinus className="h-4 w-4" /></button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
            {panel === 'info' && (
              <div className="space-y-4 p-4 text-sm">
                <div>
                  <p className="text-xs font-semibold uppercase text-slate-500">Joining info</p>
                  <p className="mt-1 break-all text-slate-700">{window.location.href}</p>
                  <button onClick={() => navigator.clipboard?.writeText(window.location.href).then(() => toast.success('Copied'))} className="btn-outline btn-sm mt-2"><Copy className="h-4 w-4" /> Copy link</button>
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase text-slate-500">Meeting code</p>
                  <p className="mt-1 font-mono text-slate-700">{meeting.code}</p>
                </div>
                <p className="text-xs text-slate-500">Only people signed in to the panel can join with this link.</p>
              </div>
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
          <CtlButton active={media.hand} onClick={toggleHand} title={media.hand ? 'Lower hand' : 'Raise hand'}><Hand className="h-5 w-5" /></CtlButton>
          <div className="relative">
            <CtlButton onClick={() => setReactOpen(!reactOpen)} title="Send a reaction"><Smile className="h-5 w-5" /></CtlButton>
            {reactOpen && (
              <div className="absolute bottom-14 left-1/2 flex -translate-x-1/2 gap-1 rounded-full bg-slate-800 p-1.5 shadow-xl">
                {REACTIONS.map((e) => <button key={e} onClick={() => sendReaction(e)} className="rounded-full p-1.5 text-2xl transition hover:scale-125 hover:bg-slate-700">{e}</button>)}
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
          <button onClick={() => setPanel(panel === 'settings' ? null : 'settings')} className={cn('hidden rounded-full p-2.5 hover:bg-white/10 sm:block', panel === 'settings' && 'bg-white/10 text-brand-300')} title="Settings"><Settings2 className="h-5 w-5" /></button>
        </div>
      </footer>
    </div>
  );
}

function CallChat({ chat, me, onSend }) {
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
            <p className="text-xs"><span className="font-semibold text-navy-900">{m.user.id === me.id ? 'You' : m.user.name}</span> <span className="text-slate-400">{new Date(m.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</span></p>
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

