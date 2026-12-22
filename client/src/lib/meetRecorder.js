/**
 * Meeting recorder (runs in the host's browser).
 *
 * Draws the call onto a 1280×720 canvas (the shared screen with a strip of
 * participants, or a grid of everyone), mixes every participant's audio and
 * records both with MediaRecorder. A chunk is uploaded every few seconds, so a
 * long meeting never sits in memory and a closed tab loses at most a few seconds.
 */
import api from './api';

const W = 1280;
const H = 720;
const FPS = 20;
const SLICE_MS = 4000;

export function recorderMime() {
  if (typeof MediaRecorder === 'undefined') return null;
  // VP8 first: far cheaper to encode than VP9 on the host's machine, which is also running the call
  const options = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4;codecs=avc1,mp4a', 'video/mp4'];
  return options.find((t) => MediaRecorder.isTypeSupported?.(t)) || null;
}

export const recordingSupported = () => !!recorderMime() && !!HTMLCanvasElement.prototype.captureStream;

function ticker(fps, fn) {
  try {
    const src = 'let t=null;onmessage=(e)=>{clearInterval(t);if(e.data>0)t=setInterval(()=>postMessage(0),e.data)}';
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    const w = new Worker(url);
    w.onmessage = fn;
    w.postMessage(Math.round(1000 / fps));
    return () => {
      w.terminate();
      URL.revokeObjectURL(url);
    };
  } catch {
    const t = setInterval(fn, Math.round(1000 / fps));
    return () => clearInterval(t);
  }
}

const initials = (name = '') => name.split(/\s+/).filter(Boolean).slice(0, 2).map((s) => s[0].toUpperCase()).join('') || '?';
const COLORS = ['#2563eb', '#7c3aed', '#db2777', '#ea580c', '#059669', '#0891b2', '#4f46e5', '#b45309'];
const colorFor = (name = '') => COLORS[[...name].reduce((s, c) => s + c.charCodeAt(0), 0) % COLORS.length];

/**
 * @param getScene () => ({ tiles: [{ key, name, stream, video, muted, mirror }], screen: { name, stream } | null })
 * @param recordingId id from the server (socket meet:record)
 */
export function createMeetingRecorder({ getScene, recordingId, mime, onError }) {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const videos = new Map(); // stream id -> <video>
  const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  const dest = audioCtx.createMediaStreamDestination();
  const audioNodes = new Map(); // track id -> source node
  // keeps the mix running even when nobody talks (MediaRecorder needs a live audio track)
  const silence = audioCtx.createConstantSource?.();
  if (silence) {
    const g = audioCtx.createGain();
    g.gain.value = 0;
    silence.connect(g).connect(dest);
    silence.start();
  }

  const videoFor = (stream) => {
    if (!stream) return null;
    const track = stream.getVideoTracks()[0];
    if (!track || track.readyState === 'ended') return null;
    const key = track.id;
    let v = videos.get(key);
    if (!v) {
      v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.srcObject = new MediaStream([track]);
      v.play().catch(() => {});
      videos.set(key, v);
    }
    v.lastUsed = Date.now();
    return v;
  };

  const syncAudio = (tiles) => {
    const live = new Set();
    tiles.forEach((t) => {
      const a = t.stream?.getAudioTracks()[0];
      if (!a || a.readyState === 'ended') return;
      live.add(a.id);
      if (!audioNodes.has(a.id)) {
        try {
          const src = audioCtx.createMediaStreamSource(new MediaStream([a]));
          src.connect(dest);
          audioNodes.set(a.id, src);
        } catch {
          /* ignore */
        }
      }
    });
    audioNodes.forEach((node, id) => {
      if (!live.has(id)) {
        node.disconnect();
        audioNodes.delete(id);
      }
    });
  };

  const drawCover = (v, x, y, w, h, mirror) => {
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    if (!vw || !vh) return false;
    const s = Math.max(w / vw, h / vh);
    const sw = w / s;
    const sh = h / s;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    if (mirror) {
      ctx.translate(x + w, y);
      ctx.scale(-1, 1);
      ctx.drawImage(v, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, w, h);
    } else ctx.drawImage(v, (vw - sw) / 2, (vh - sh) / 2, sw, sh, x, y, w, h);
    ctx.restore();
    return true;
  };

  const drawTile = (t, x, y, w, h) => {
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(x, y, w, h);
    const v = t.video ? videoFor(t.stream) : null;
    if (!v || !drawCover(v, x, y, w, h, t.mirror)) {
      const r = Math.min(w, h) * 0.18;
      ctx.fillStyle = colorFor(t.name);
      ctx.beginPath();
      ctx.arc(x + w / 2, y + h / 2, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = `600 ${Math.round(r * 0.8)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(initials(t.name), x + w / 2, y + h / 2 + 1);
    }
    const fs = Math.max(11, Math.min(18, Math.round(h / 14)));
    ctx.font = `500 ${fs}px system-ui, sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const label = `${t.muted ? '🔇 ' : ''}${t.name}`;
    const tw = Math.min(ctx.measureText(label).width, w - 24);
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(x + 8, y + h - fs - 18, tw + 16, fs + 10);
    ctx.fillStyle = '#fff';
    ctx.fillText(label, x + 16, y + h - fs / 2 - 13, w - 32);
  };

  let nextAllowed = 0;
  const draw = () => {
    // a slow device gets fewer frames instead of a backlog of ticks that freezes the page
    const began = performance.now();
    if (began < nextAllowed) return;
    try {
      drawFrame();
    } finally {
      const end = performance.now();
      // twice the frame time idle: the other effect (background / recorder) and the call itself need the thread too
      nextAllowed = end + 2 * (end - began);
    }
  };

  const drawFrame = () => {
    let scene;
    try {
      scene = getScene();
    } catch {
      return;
    }
    const { tiles = [], screen } = scene || {};
    ctx.fillStyle = '#0b1120';
    ctx.fillRect(0, 0, W, H);
    const gap = 8;
    if (screen && videoFor(screen.stream)) {
      const stripW = tiles.length ? 240 : 0;
      const sv = videoFor(screen.stream);
      const areaW = W - stripW - (stripW ? gap : 0);
      const s = Math.min(areaW / (sv.videoWidth || 16), H / (sv.videoHeight || 9));
      const dw = (sv.videoWidth || 16) * s;
      const dh = (sv.videoHeight || 9) * s;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, areaW, H);
      if (sv.videoWidth) ctx.drawImage(sv, (areaW - dw) / 2, (H - dh) / 2, dw, dh);
      const shown = tiles.slice(0, 5);
      const th = Math.min(135, (H - gap * (shown.length + 1)) / Math.max(1, shown.length));
      shown.forEach((t, i) => drawTile(t, W - stripW, gap + i * (th + gap), stripW, th));
    } else if (tiles.length) {
      const n = tiles.length;
      const cols = n <= 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4;
      const rows = Math.ceil(n / cols);
      const tw = (W - gap * (cols + 1)) / cols;
      const th = Math.min((H - gap * (rows + 1)) / rows, (tw * 9) / 16);
      const top = (H - (th * rows + gap * (rows - 1))) / 2;
      tiles.forEach((t, i) => {
        const r = Math.floor(i / cols);
        const inRow = r === rows - 1 ? n - r * cols : cols;
        const left = (W - (tw * inRow + gap * (inRow - 1))) / 2;
        drawTile(t, left + (i % cols) * (tw + gap), top + r * (th + gap), tw, th);
      });
    }
    // red dot so viewers of the file know it was recorded live
    ctx.fillStyle = 'rgba(220,38,38,0.9)';
    ctx.beginPath();
    ctx.arc(W - 22, 22, 7, 0, Math.PI * 2);
    ctx.fill();
  };

  let stopTick = null;
  let audioTimer = null;
  let rec = null;
  let seq = 0;
  let queue = Promise.resolve();
  let failed = false;
  let startedAt = 0;
  let stopped = false;

  const upload = (blob) => {
    const n = seq++;
    queue = queue.then(async () => {
      if (failed) return;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          await api.post(`/teams/recordings/${recordingId}/chunk?seq=${n}`, blob, { headers: { 'Content-Type': 'application/octet-stream' }, timeout: 120000 });
          return;
        } catch (e) {
          if (e?.response?.status === 409 || attempt === 3) {
            failed = true;
            onError?.(e);
            return;
          }
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        }
      }
    });
  };

  return {
    async start() {
      // give everyone's video a moment to load so the recording does not open on placeholder tiles
      try {
        const { tiles = [], screen } = getScene() || {};
        const els = [...tiles.filter((t) => t.video).map((t) => videoFor(t.stream)), screen && videoFor(screen.stream)].filter(Boolean);
        await Promise.race([
          Promise.all(els.map((v) => (v.readyState >= 2 ? null : new Promise((r) => v.addEventListener('loadeddata', r, { once: true }))))),
          new Promise((r) => setTimeout(r, 1500)),
        ]);
      } catch {
        /* start anyway */
      }
      if (stopped) return;
      draw();
      stopTick = ticker(FPS, draw);
      const sync = () => {
        try {
          syncAudio(getScene().tiles || []);
        } catch {
          /* ignore */
        }
        // forget <video> elements of people who left
        videos.forEach((v, k) => {
          if (Date.now() - v.lastUsed > 5000) {
            v.srcObject = null;
            videos.delete(k);
          }
        });
      };
      sync();
      audioTimer = setInterval(sync, 1000);
      audioCtx.resume?.();
      const stream = new MediaStream([...canvas.captureStream(FPS).getVideoTracks(), ...dest.stream.getAudioTracks()]);
      rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 1_500_000, audioBitsPerSecond: 96_000 });
      rec.ondataavailable = (e) => e.data?.size && upload(e.data);
      rec.onerror = (e) => onError?.(e.error || e);
      rec.start(SLICE_MS);
      startedAt = Date.now();
    },
    /** Stops recording and resolves once every chunk is uploaded and the file is finished on the server */
    async stop() {
      stopped = true;
      if (!rec) {
        await api.post(`/teams/recordings/${recordingId}/finish`, { duration_sec: 0 }).catch(() => {});
        return null;
      }
      const r = rec;
      rec = null;
      await new Promise((resolve) => {
        r.addEventListener('stop', resolve, { once: true });
        try {
          r.stop();
        } catch {
          resolve();
        }
      });
      stopTick?.();
      clearInterval(audioTimer);
      const duration = Math.round((Date.now() - startedAt) / 1000);
      await queue;
      videos.forEach((v) => (v.srcObject = null));
      audioNodes.forEach((n) => n.disconnect());
      audioCtx.close().catch(() => {});
      canvas.width = 1;
      await api.post(`/teams/recordings/${recordingId}/finish`, { duration_sec: duration }).catch(() => {});
      return { duration, failed };
    },
    get recording() {
      return !!rec;
    },
  };
}
