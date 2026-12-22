import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';
import { io } from 'socket.io-client';
import axios from 'axios';
import { Loader2, Lock, Video } from 'lucide-react';
import { API_BASE } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { PageLoader } from '../../components/ui';
import { MeetingRoomView } from '../admin/MeetingRoom';

/**
 * Shareable meeting link /meet/:code.
 * Signed-in people go to the panel's meeting room; everyone else can join a
 * public meeting as a guest with just their name.
 */
export default function GuestMeeting() {
  const { code } = useParams();
  const { user, loading } = useAuth();
  const [meeting, setMeeting] = useState(null);
  const [error, setError] = useState('');
  const [socket, setSocket] = useState(null);
  const [connected, setConnected] = useState(false);
  const socketRef = useRef(null);

  useEffect(() => {
    if (loading || user) return;
    axios
      .get(`${API_BASE}/api/meet/${encodeURIComponent(code)}`)
      .then(({ data }) => setMeeting(data))
      .catch((e) => setError(e?.response?.data?.message || 'Could not load the meeting. Check your connection and try again.'));
  }, [code, user, loading]);

  useEffect(() => () => socketRef.current?.disconnect(), []);

  const getIce = useCallback(async () => {
    const { data } = await axios.get(`${API_BASE}/api/meet/${encodeURIComponent(code)}`);
    return data.iceServers;
  }, [code]);

  /** Connects the realtime socket as a guest with the name typed in the lobby */
  const prepareJoin = useCallback(
    (name) =>
      new Promise((resolve, reject) => {
        socketRef.current?.disconnect();
        const s = io(API_BASE || undefined, { path: '/socket.io', auth: { guest: { code, name } }, transports: ['websocket', 'polling'] });
        socketRef.current = s;
        const fail = (err) => {
          s.off('connect', ok);
          s.disconnect();
          reject(new Error(err?.message === 'xhr poll error' || err?.message === 'websocket error' ? 'Could not connect. Check your internet connection.' : err?.message || 'Could not connect'));
        };
        const ok = () => {
          s.off('connect_error', fail);
          setSocket(s);
          setConnected(true);
          resolve(s);
        };
        s.once('connect', ok);
        s.once('connect_error', fail);
        s.on('disconnect', () => setConnected(false));
        s.on('connect', () => setConnected(true));
      }),
    [code]
  );

  if (loading) return <PageLoader />;
  if (user) return <Navigate to={`/admin/meet/${code}`} replace />;

  if (error || (meeting && !meeting.is_public)) {
    const internal = meeting && !meeting.is_public;
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-navy-950 p-6 text-center text-white">
        {internal ? <Lock className="h-12 w-12 text-white/30" /> : <Video className="h-12 w-12 text-white/30" />}
        <h1 className="mt-4 text-xl font-bold text-white">{internal ? 'This is an internal meeting' : error}</h1>
        {internal && <p className="mt-2 max-w-md text-white/60">Only team members can join. Sign in with your panel account to continue.</p>}
        <div className="mt-6 flex gap-3">
          {internal && <Link to={`/login?next=${encodeURIComponent(`/admin/meet/${code}`)}`} className="btn-primary">Sign in to join</Link>}
          <a href="/" className="btn border border-white/20 text-white hover:bg-white/10">Go to website</a>
        </div>
      </div>
    );
  }
  if (!meeting) return <div className="flex min-h-screen items-center justify-center bg-navy-950"><Loader2 className="h-8 w-8 animate-spin text-white/60" /></div>;

  return (
    <MeetingRoomView
      code={meeting.code}
      meeting={meeting}
      setMeeting={setMeeting}
      me={null}
      socket={socket}
      connected={connected}
      getIce={getIce}
      guest
      prepareJoin={prepareJoin}
    />
  );
}
