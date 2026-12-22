/**
 * Virtual meeting backgrounds: blur or replace what is behind the person.
 *
 * The camera track is drawn into a canvas every frame. MediaPipe's selfie
 * segmenter (self-hosted under /mediapipe, loaded only when an effect is first
 * used) tells which pixels are the person; the person is drawn over a blurred
 * copy of the frame or over a background picture, and the canvas is captured
 * as a new video track that is sent to the call instead of the raw camera.
 */

const BASE = '/mediapipe';
const FPS = 24;
const MASK_W = 256;
const BG_KEY = 'meet-bg';
const CUSTOM_KEY = 'meet-bg-custom';

/* ------------------------------------------------------------------ segmenter */
let segmenterPromise = null;
function getSegmenter() {
  if (!segmenterPromise) {
    segmenterPromise = (async () => {
      const { FilesetResolver, ImageSegmenter } = await import('@mediapipe/tasks-vision');
      const fileset = await FilesetResolver.forVisionTasks(BASE);
      const make = (delegate) =>
        ImageSegmenter.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: `${BASE}/selfie_segmenter.tflite`, delegate },
          runningMode: 'VIDEO',
          outputCategoryMask: false,
          outputConfidenceMasks: true,
        });
      // CPU (XNNPACK) is faster than GPU for this tiny model: reading the mask back from the GPU stalls every frame
      try {
        return await make('CPU');
      } catch {
        return make('GPU');
      }
    })().catch((e) => {
      segmenterPromise = null;
      throw e;
    });
  }
  return segmenterPromise;
}

/** Timer in a worker: keeps ticking when the tab is in the background (setInterval is throttled there) */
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

const canvasFilter = (() => {
  try {
    const c = document.createElement('canvas').getContext('2d');
    c.filter = 'blur(2px)';
    return c.filter === 'blur(2px)';
  } catch {
    return false;
  }
})();

export const backgroundsSupported = () =>
  typeof window !== 'undefined' && typeof WebAssembly === 'object' && !!HTMLCanvasElement.prototype.captureStream;

/* ------------------------------------------------------------------ backgrounds */
const cover = (ctx, img, w, h) => {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  const s = Math.max(w / iw, h / ih);
  ctx.drawImage(img, (w - iw * s) / 2, (h - ih * s) / 2, iw * s, ih * s);
};

let logo = null;
const loadLogo = () => {
  if (!logo) {
    logo = new Image();
    logo.src = '/logo.png';
  }
  return logo;
};

/** Built-in backgrounds, drawn on a canvas so nothing has to be downloaded */
export const PRESETS = [
  {
    id: 'brand', label: 'YJTechnosoft',
    draw(ctx, w, h) {
      const g = ctx.createLinearGradient(0, 0, w, h);
      g.addColorStop(0, '#0b1733');
      g.addColorStop(1, '#123a7a');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.globalAlpha = 0.08;
      ctx.fillStyle = '#fff';
      for (let i = 0; i < 6; i++) {
        ctx.beginPath();
        ctx.arc(w * (0.15 + i * 0.17), h * (0.2 + (i % 3) * 0.3), h * (0.12 + (i % 2) * 0.1), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      const l = loadLogo();
      if (l.complete && l.naturalWidth) {
        const lw = w * 0.16;
        const lh = (lw * l.naturalHeight) / l.naturalWidth;
        ctx.globalAlpha = 0.9;
        ctx.drawImage(l, w - lw - w * 0.04, h * 0.05, lw, lh);
        ctx.globalAlpha = 1;
      }
    },
  },
  {
    id: 'studio', label: 'Studio',
    draw(ctx, w, h) {
      const g = ctx.createRadialGradient(w / 2, h * 0.4, h * 0.1, w / 2, h / 2, w * 0.75);
      g.addColorStop(0, '#e9edf3');
      g.addColorStop(1, '#8e98a8');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
    },
  },
  {
    id: 'office', label: 'Office',
    draw(ctx, w, h) {
      ctx.fillStyle = '#d9d2c5';
      ctx.fillRect(0, 0, w, h);
      // window with daylight
      const wx = w * 0.08; const wy = h * 0.12; const ww = w * 0.36; const wh = h * 0.55;
      const sky = ctx.createLinearGradient(0, wy, 0, wy + wh);
      sky.addColorStop(0, '#a9d3f5');
      sky.addColorStop(1, '#e6f3fb');
      ctx.fillStyle = sky;
      ctx.fillRect(wx, wy, ww, wh);
      ctx.fillStyle = '#f4f1ea';
      ctx.fillRect(wx + ww / 2 - 4, wy, 8, wh);
      ctx.fillRect(wx, wy + wh / 2 - 4, ww, 8);
      ctx.lineWidth = 10;
      ctx.strokeStyle = '#f4f1ea';
      ctx.strokeRect(wx, wy, ww, wh);
      // shelf with books and a plant
      ctx.fillStyle = '#8a6a4a';
      ctx.fillRect(w * 0.58, h * 0.42, w * 0.34, 10);
      const books = ['#2f5d8a', '#c0603a', '#3f7d5a', '#d9a441', '#6b4f8a'];
      books.forEach((c, i) => {
        ctx.fillStyle = c;
        const bh = h * (0.12 + (i % 2) * 0.03);
        ctx.fillRect(w * 0.6 + i * w * 0.028, h * 0.42 - bh, w * 0.022, bh);
      });
      ctx.fillStyle = '#9b6b43';
      ctx.fillRect(w * 0.82, h * 0.36, w * 0.05, h * 0.06);
      ctx.fillStyle = '#3d7a4a';
      for (let i = 0; i < 5; i++) {
        ctx.beginPath();
        ctx.ellipse(w * 0.845 + (i - 2) * 10, h * 0.31, 10, 26, (i - 2) * 0.35, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = 'rgba(0,0,0,0.12)';
      ctx.fillRect(0, h * 0.82, w, h * 0.18);
    },
  },
  {
    id: 'sunset', label: 'Sunset',
    draw(ctx, w, h) {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, '#2b2d6e');
      g.addColorStop(0.5, '#d9576b');
      g.addColorStop(1, '#f7b267');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = 'rgba(255,230,170,0.85)';
      ctx.beginPath();
      ctx.arc(w * 0.75, h * 0.72, h * 0.13, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#3a2353';
      ctx.beginPath();
      ctx.moveTo(0, h);
      ctx.lineTo(0, h * 0.8);
      ctx.lineTo(w * 0.3, h * 0.68);
      ctx.lineTo(w * 0.55, h * 0.82);
      ctx.lineTo(w * 0.8, h * 0.74);
      ctx.lineTo(w, h * 0.84);
      ctx.lineTo(w, h);
      ctx.fill();
    },
  },
  {
    id: 'ocean', label: 'Ocean',
    draw(ctx, w, h) {
      const g = ctx.createLinearGradient(0, 0, w, h);
      g.addColorStop(0, '#0f4c75');
      g.addColorStop(0.5, '#1b8a9e');
      g.addColorStop(1, '#8fd3c7');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 3;
      for (let y = h * 0.3; y < h; y += h * 0.1) {
        ctx.beginPath();
        for (let x = 0; x <= w; x += 20) ctx.lineTo(x, y + Math.sin(x / 60 + y) * 10);
        ctx.stroke();
      }
    },
  },
  {
    id: 'forest', label: 'Forest',
    draw(ctx, w, h) {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, '#cfe8d5');
      g.addColorStop(1, '#5b8c6a');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, w, h);
      const tree = (x, s, c) => {
        ctx.fillStyle = c;
        ctx.beginPath();
        ctx.moveTo(x, h * (1 - 0.75 * s));
        ctx.lineTo(x - w * 0.07 * s, h);
        ctx.lineTo(x + w * 0.07 * s, h);
        ctx.fill();
      };
      [[0.08, 0.8], [0.2, 1], [0.33, 0.7], [0.7, 0.9], [0.84, 1.05], [0.95, 0.75]].forEach(([x, s]) => tree(w * x, s, 'rgba(36,82,56,0.55)'));
      [[0.14, 0.6], [0.78, 0.65], [0.9, 0.5]].forEach(([x, s]) => tree(w * x, s, '#2c5e3f'));
    },
  },
  {
    id: 'minimal', label: 'Minimal',
    draw(ctx, w, h) {
      ctx.fillStyle = '#f2efe9';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#e4ddd0';
      ctx.fillRect(0, h * 0.7, w, h * 0.3);
      ctx.fillStyle = '#c9b79c';
      ctx.beginPath();
      ctx.arc(w * 0.8, h * 0.32, h * 0.16, 0, Math.PI * 2);
      ctx.fill();
    },
  },
];

const presetCache = new Map();
function presetCanvas(id, w = 1280, h = 720) {
  const key = `${id}-${w}x${h}`;
  if (!presetCache.has(key)) {
    const p = PRESETS.find((x) => x.id === id) || PRESETS[0];
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    p.draw(c.getContext('2d'), w, h);
    // the logo may still be loading: redraw once it is there
    if (p.id === 'brand' && !(loadLogo().complete && logo.naturalWidth)) {
      logo.addEventListener('load', () => {
        presetCache.delete(key);
      }, { once: true });
    }
    presetCache.set(key, c);
  }
  return presetCache.get(key);
}

const thumbCache = new Map();
export function presetThumb(id) {
  if (!thumbCache.has(id)) {
    try {
      thumbCache.set(id, presetCanvas(id, 160, 90).toDataURL('image/jpeg', 0.8));
    } catch {
      thumbCache.set(id, '');
    }
  }
  return thumbCache.get(id);
}

/* ------------------------------------------------------------------ saved choice */
export function loadEffect() {
  try {
    const e = JSON.parse(localStorage.getItem(BG_KEY) || 'null');
    if (e && ['none', 'blur-light', 'blur', 'preset', 'custom'].includes(e.type)) return e;
  } catch {
    /* ignore */
  }
  return { type: 'none' };
}
export const saveEffect = (e) => localStorage.setItem(BG_KEY, JSON.stringify(e));

export function loadCustomImages() {
  try {
    const list = JSON.parse(localStorage.getItem(CUSTOM_KEY) || '[]');
    return Array.isArray(list) ? list.filter((x) => x && x.id && x.src) : [];
  } catch {
    return [];
  }
}

/** Resizes a picked picture to 1280×720 and keeps it in this browser (last 4) */
export async function addCustomImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('That file is not a picture'));
      i.src = url;
    });
    const c = document.createElement('canvas');
    c.width = 1280;
    c.height = 720;
    cover(c.getContext('2d'), img, 1280, 720);
    const item = { id: `c${Date.now()}`, src: c.toDataURL('image/jpeg', 0.82) };
    let list = [item, ...loadCustomImages()].slice(0, 4);
    for (;;) {
      try {
        localStorage.setItem(CUSTOM_KEY, JSON.stringify(list));
        break;
      } catch {
        if (list.length <= 1) throw new Error('Not enough browser storage for this picture');
        list = list.slice(0, -1);
      }
    }
    return item;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function removeCustomImage(id) {
  localStorage.setItem(CUSTOM_KEY, JSON.stringify(loadCustomImages().filter((x) => x.id !== id)));
}

const imageCache = new Map();
function customImage(id) {
  if (!imageCache.has(id)) {
    const item = loadCustomImages().find((x) => x.id === id);
    if (!item) return null;
    const img = new Image();
    img.src = item.src;
    imageCache.set(id, img);
  }
  return imageCache.get(id);
}

/* ------------------------------------------------------------------ processor */
/**
 * createBackgroundProcessor().start(cameraTrack, effect) resolves to the processed
 * track. Calling start() again with another camera track or effect keeps the same
 * output track, so the call does not need to renegotiate.
 */
export function createBackgroundProcessor() {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  const out = document.createElement('canvas');
  const ctx = out.getContext('2d');
  const small = document.createElement('canvas');
  const smallCtx = small.getContext('2d', { willReadFrequently: false });
  const maskCanvas = document.createElement('canvas');
  const maskCtx = maskCanvas.getContext('2d');
  const blurCanvas = document.createElement('canvas');
  const blurCtx = blurCanvas.getContext('2d');
  let maskData = null;
  let effect = { type: 'none' };
  let segmenter = null;
  let stopTick = null;
  let outTrack = null;
  let raw = null;
  let busy = false;
  let lastTs = 0;
  let nextAllowed = 0;

  const drawBackground = (W, H) => {
    if (effect.type === 'blur' || effect.type === 'blur-light') {
      const strong = effect.type === 'blur';
      if (canvasFilter) {
        ctx.filter = `blur(${strong ? 14 : 7}px)`;
        ctx.drawImage(video, 0, 0, W, H);
        ctx.filter = 'none';
      } else {
        const f = strong ? 14 : 7;
        blurCanvas.width = Math.max(1, Math.round(W / f));
        blurCanvas.height = Math.max(1, Math.round(H / f));
        blurCtx.drawImage(video, 0, 0, blurCanvas.width, blurCanvas.height);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(blurCanvas, 0, 0, W, H);
      }
      return;
    }
    const img = effect.type === 'custom' ? customImage(effect.id) : presetCanvas(effect.id);
    if (img && (img.width || img.naturalWidth) && (img.complete === undefined || img.complete)) cover(ctx, img, W, H);
    else {
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(0, 0, W, H);
    }
  };

  const frame = () => {
    // on a slow device, ticks pile up while a frame is processed: leave the page at least as much idle time as the frame took
    const began = performance.now();
    if (busy || began < nextAllowed || !segmenter || video.readyState < 2 || !video.videoWidth) return;
    busy = true;
    try {
      const W = video.videoWidth;
      const H = video.videoHeight;
      if (out.width !== W || out.height !== H) {
        out.width = W;
        out.height = H;
      }
      const mh = Math.max(1, Math.round((MASK_W * H) / W));
      if (small.width !== MASK_W || small.height !== mh) {
        small.width = MASK_W;
        small.height = mh;
      }
      smallCtx.drawImage(video, 0, 0, MASK_W, mh);
      let ts = performance.now();
      if (ts <= lastTs) ts = lastTs + 1;
      lastTs = ts;
      segmenter.segmentForVideo(small, ts, (result) => {
        const masks = result.confidenceMasks || [];
        const mask = masks[masks.length > 1 ? masks.length - 1 : 0];
        if (!mask) return;
        const mw = mask.width;
        const mhh = mask.height;
        const conf = mask.getAsFloat32Array();
        if (maskCanvas.width !== mw || maskCanvas.height !== mhh || !maskData) {
          maskCanvas.width = mw;
          maskCanvas.height = mhh;
          maskData = maskCtx.createImageData(mw, mhh);
        }
        const d = maskData.data;
        for (let i = 0, j = 3; i < conf.length; i++, j += 4) {
          // soften the edge: below 0.25 background, above 0.75 person
          const v = (conf[i] - 0.25) * 2;
          d[j] = v <= 0 ? 0 : v >= 1 ? 255 : v * 255;
        }
        maskCtx.putImageData(maskData, 0, 0);
        masks.forEach((m) => m.close?.());
      });
      // person = frame cut out by the mask, then the new background behind it
      ctx.save();
      ctx.globalCompositeOperation = 'copy';
      ctx.imageSmoothingEnabled = true;
      if (canvasFilter) ctx.filter = 'blur(2px)';
      ctx.drawImage(maskCanvas, 0, 0, W, H);
      ctx.filter = 'none';
      ctx.globalCompositeOperation = 'source-in';
      ctx.drawImage(video, 0, 0, W, H);
      ctx.globalCompositeOperation = 'destination-over';
      drawBackground(W, H);
      ctx.restore();
    } catch (e) {
      console.warn('[background]', e);
    } finally {
      busy = false;
      const end = performance.now();
      // twice the frame time idle: the other effect (background / recorder) and the call itself need the thread too
      nextAllowed = end + 2 * (end - began);
    }
  };

  return {
    get track() {
      return outTrack;
    },
    async start(cameraTrack, eff) {
      effect = eff;
      if (!segmenter) segmenter = await getSegmenter();
      if (raw !== cameraTrack) {
        raw = cameraTrack;
        video.srcObject = new MediaStream([cameraTrack]);
        await video.play().catch(() => {});
      }
      if (!outTrack || outTrack.readyState === 'ended') {
        const s = cameraTrack.getSettings?.() || {};
        out.width = s.width || 1280;
        out.height = s.height || 720;
        outTrack = out.captureStream(FPS).getVideoTracks()[0];
        if ('contentHint' in outTrack) outTrack.contentHint = 'motion';
      }
      if (!stopTick) stopTick = ticker(FPS, frame);
      return outTrack;
    },
    setEffect(eff) {
      effect = eff;
    },
    stop() {
      stopTick?.();
      stopTick = null;
      outTrack?.stop();
      outTrack = null;
      raw = null;
      video.srcObject = null;
    },
  };
}
