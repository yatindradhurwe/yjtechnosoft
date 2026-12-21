import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { io } from 'socket.io-client';
import toast from 'react-hot-toast';
import { Phone, PhoneOff, Video } from 'lucide-react';
import api, { API_BASE, getToken } from '../lib/api';
import { useAuth } from './AuthContext';
import { Avatar } from '../components/ui';

const Ctx = createContext({ socket: null, online: new Set(), unread: 0, refreshUnread: () => {}, connected: false });

/** Short two-tone ring played with WebAudio (no sound file needed) */
function ringer() {
  let ctx;
  let timer;
  const beep = () => {
    try {
      ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
      [0, 0.25].forEach((t, i) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.frequency.value = i ? 660 : 880;
        g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
        g.gain.exponentialRampToValueAtTime(0.15, ctx.currentTime + t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.2);
        o.connect(g).connect(ctx.destination);
        o.start(ctx.currentTime + t);
        o.stop(ctx.currentTime + t + 0.22);
      });
    } catch {
      /* audio blocked until the user interacts with the page */
    }
  };
  beep();
  timer = setInterval(beep, 1600);
  return () => {
    clearInterval(timer);
    ctx?.close?.();
  };
}

export function RealtimeProvider({ children }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [socket, setSocket] = useState(null);
  const [connected, setConnected] = useState(false);
  const [online, setOnline] = useState(() => new Set());
  const [unread, setUnread] = useState(0);
  const [ring, setRing] = useState(null);
  const pathRef = useRef(pathname);
  pathRef.current = pathname;

  const refreshUnread = useCallback(async () => {
    try {
      const { data } = await api.get('/teams/channels');
      setUnread(data.reduce((s, c) => s + (c.muted ? 0 : Number(c.unread) || 0), 0));
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    if (!user) return undefined;
    const s = io(API_BASE || undefined, { path: '/socket.io', auth: (cb) => cb({ token: getToken() }), transports: ['websocket', 'polling'] });
    setSocket(s);
    s.on('connect', async () => {
      setConnected(true);
      try {
        const { data } = await api.get('/teams/presence');
        setOnline(new Set(data.online));
      } catch {
        /* ignore */
      }
    });
    s.on('disconnect', () => setConnected(false));
    s.on('presence', ({ userId, online: on }) =>
      setOnline((prev) => {
        const next = new Set(prev);
        if (on) next.add(userId);
        else next.delete(userId);
        return next;
      })
    );
    s.on('chat:message', (m) => {
      if (m.user_id === user.id) return;
      const viewing = pathRef.current === `/admin/teams/${m.channel_id}` && document.visibilityState === 'visible';
      if (!viewing) {
        setUnread((u) => u + 1);
        if (m.type !== 'system' && !pathRef.current.startsWith('/admin/meet/')) {
          toast(
            (t) => (
              <button
                className="flex max-w-xs items-start gap-2 text-left"
                onClick={() => {
                  toast.dismiss(t.id);
                  navigate(`/admin/teams/${m.channel_id}`);
                }}
              >
                <Avatar src={m.user_avatar} name={m.user_name} size="h-8 w-8" />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-navy-900">{m.user_name}</span>
                  <span className="line-clamp-2 block text-xs text-slate-600">{m.type === 'file' ? `📎 ${m.file_name}` : m.type === 'meeting' ? `📹 ${m.body}` : m.body}</span>
                </span>
              </button>
            ),
            { duration: 5000 }
          );
        }
      }
    });
    s.on('chat:channels', () => refreshUnread());
    s.on('meet:ring', (r) => {
      if (pathRef.current.startsWith('/admin/meet/')) return;
      setRing(r);
    });
    refreshUnread();
    return () => {
      s.close();
      setSocket(null);
      setConnected(false);
    };
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ring for 30 seconds, then give up
  useEffect(() => {
    if (!ring) return undefined;
    const stop = ringer();
    const t = setTimeout(() => setRing(null), 30000);
    return () => {
      stop();
      clearTimeout(t);
    };
  }, [ring]);

  return (
    <Ctx.Provider value={{ socket, online, unread, setUnread, refreshUnread, connected }}>
      {children}
      {ring && (
        <div className="fixed bottom-5 right-5 z-[200] w-80 overflow-hidden rounded-3xl bg-navy-900 p-5 text-white shadow-2xl ring-1 ring-white/10">
          <div className="flex items-center gap-3">
            <div className="relative">
              <span className="absolute inset-0 animate-ping rounded-full bg-emerald-400/40" />
              <Avatar src={ring.from.avatar} name={ring.from.name} size="h-12 w-12" className="relative" />
            </div>
            <div className="min-w-0">
              <p className="truncate font-semibold">{ring.from.name}</p>
              <p className="text-sm text-white/60">is calling you…</p>
            </div>
          </div>
          <div className="mt-5 flex gap-3">
            <button onClick={() => setRing(null)} className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-red-600 py-2.5 text-sm font-semibold hover:bg-red-700">
              <PhoneOff className="h-4 w-4" /> Decline
            </button>
            <button
              onClick={() => {
                const code = ring.code;
                setRing(null);
                navigate(`/admin/meet/${code}`);
              }}
              className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-600 py-2.5 text-sm font-semibold hover:bg-emerald-700"
            >
              <Video className="h-4 w-4" /> Join
            </button>
          </div>
          <Phone className="pointer-events-none absolute -right-4 -top-4 h-24 w-24 rotate-12 text-white/5" />
        </div>
      )}
    </Ctx.Provider>
  );
}

export const useRealtime = () => useContext(Ctx);
