/**
 * Camera effects for meetings: blur or replace what is behind the person, and
 * camera tracking that keeps people centred while they move.
 *
 * Every camera frame goes through the graphics card (videoCompositor.js) into a
 * canvas, which is captured as a new video track that is sent to the call instead
 * of the raw camera. MediaPipe (self-hosted under /mediapipe, loaded only when an
 * effect is first used) tells which pixels are the person and where the faces are.
 */
import { createAutoFrame, FULL } from './autoFrame';
import { createCompositor } from './videoCompositor';

const BASE = '/mediapipe';
const FPS = 24;
const SIDES = [1280, 960, 640]; // longest side of the picture that is sent; slow devices go down a step
const SLOW_MS = 50;
const DETECT_MS = 160;
const BG_KEY = 'meet-bg';
const CUSTOM_KEY = 'meet-bg-custom';
const TRACK_KEY = 'meet-camera-tracking';

/* ------------------------------------------------------------------ models */
let filesetPromise = null;
/** The runtime is 14 MB: fetch the compressed copy that the build puts next to it where the browser can unpack it */
function getFileset(FilesetResolver) {
  if (!filesetPromise) {
    filesetPromise = (async () => {
      const fileset = await FilesetResolver.forVisionTasks(BASE);
      try {
        const res = await fetch(`${fileset.wasmBinaryPath}.gz`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const bytes = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
        return { ...fileset, wasmBinaryPath: URL.createObjectURL(new Blob([bytes], { type: 'application/wasm' })) };
      } catch {
        return fileset;
      }
    })().catch((e) => {
      filesetPromise = null;
      throw e;
    });
  }
  return filesetPromise;
}

/** Loads a model once and shares it; a failed load is tried again next time */
const lazyModel = (load) => {
  let promise = null;
  return {
    get() {
      if (!promise) {
        promise = (async () => {
          const vision = await import('@mediapipe/tasks-vision');
          return load(vision, await getFileset(vision.FilesetResolver));
        })().catch((e) => {
          promise = null;
          throw e;
        });
      }
      return promise;
    },
    reset() {
      promise = null;
    },
  };
};

const segmenterFor = (file, w, h) => ({ w, h, model: lazyModel(async ({ ImageSegmenter }, fileset) => {
  const make = (delegate) =>
    ImageSegmenter.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: `${BASE}/${file}`, delegate },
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
}) });
// made for wide pictures, and three times faster there; the square one is for phones held upright
const WIDE = segmenterFor('selfie_segmenter_landscape.tflite', 256, 144);
const TALL = segmenterFor('selfie_segmenter.tflite', 256, 256);
const segmenterKind = (w, h) => (w > h ? WIDE : TALL);

const detectorModel = lazyModel(({ FaceDetector }, fileset) =>
  FaceDetector.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: `${BASE}/blaze_face_short_range.tflite`, delegate: 'CPU' },
    runningMode: 'IMAGE',
    minDetectionConfidence: 0.55,
  }));

// the segmenter is shared and only accepts rising timestamps
let lastTs = 0;
const nextTs = () => {
  lastTs = Math.max(performance.now(), lastTs + 1);
  return lastTs;
};

/**
 * Timer in a worker: keeps running when the tab is in the background (timers are throttled there).
 * The next tick is only asked for when a frame is done, so ticks cannot pile up on a slow device.
 */
function createTimer(fn) {
  try {
    const src = 'onmessage=(e)=>setTimeout(()=>postMessage(0),e.data)';
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    const w = new Worker(url);
    w.onmessage = fn;
    return {
      next: (ms) => w.postMessage(ms),
      stop: () => {
        w.terminate();
        URL.revokeObjectURL(url);
      },
    };
  } catch {
    let t = null;
    return {
      next: (ms) => { t = setTimeout(fn, ms); },
      stop: () => clearTimeout(t),
    };
  }
}

export const backgroundsSupported = () =>
  typeof window !== 'undefined' && typeof WebAssembly === 'object' && !!HTMLCanvasElement.prototype.captureStream
  && typeof WebGL2RenderingContext !== 'undefined';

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

export const loadTracking = () => localStorage.getItem(TRACK_KEY) === '1';
export const saveTracking = (on) => localStorage.setItem(TRACK_KEY, on ? '1' : '0');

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
 * createCameraProcessor({ onFail }).start(cameraTrack, { effect, tracking }) resolves to the
 * processed track, or to null if stop() or a newer start() came while the models were loading. Calling start()
 * again with another camera or other options keeps the same output track, so the call does not need
 * to renegotiate. onFail is called when frames cannot be processed any more.
 */
export function createCameraProcessor({ onFail } = {}) {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  // Safari does not decode a video that is not in the page
  video.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;z-index:-1';
  const compositor = createCompositor();
  // the finished frame is copied to a plain canvas: capturing that one also works while the tab is hidden
  const out = document.createElement('canvas');
  const ctx = out.getContext('2d', { alpha: false });
  const segIn = document.createElement('canvas');
  const segCtx = segIn.getContext('2d');
  const detIn = document.createElement('canvas');
  const detCtx = detIn.getContext('2d');
  const backCanvas = { src: null, key: null, canvas: null };

  let effect = { type: 'none' };
  let tracking = false;
  let segmenter = null; // { kind, run }
  let switching = false;
  let detector = null;
  let timer = null;
  let outTrack = null;
  let raw = null;
  let stopped = false;
  let starts = 0;
  let fails = 0;
  let level = 0;
  let timed = [];
  let mask = null; // { data, w, h, at }
  let frame = createAutoFrame();
  let nextDetect = 0;
  let look = 0;

  /** The background picture in the shape of the output */
  const backImage = (W, H) => {
    const custom = effect.type === 'custom';
    const img = custom ? customImage(effect.id) : presetCanvas(effect.id);
    const ready = !!img && (img.complete === undefined || (img.complete && img.naturalWidth > 0));
    if (backCanvas.src !== (ready ? img : null) || backCanvas.key !== `${W}x${H}` || !backCanvas.canvas) {
      const c = document.createElement('canvas'); // a new canvas tells the compositor to upload it
      c.width = W;
      c.height = H;
      const x = c.getContext('2d');
      x.fillStyle = '#1e293b';
      x.fillRect(0, 0, W, H);
      if (ready) cover(x, img, W, H);
      Object.assign(backCanvas, { src: ready ? img : null, key: `${W}x${H}`, canvas: c });
    }
    return backCanvas.canvas;
  };

  const loadSegmenter = async (kind) => ({ kind, run: await kind.model.get() });

  /** Finds the person in the part of the picture that is shown */
  const segment = (vw, vh, crop) => {
    const kind = segmenterKind(vw, vh);
    if (kind !== segmenter.kind && !switching) {
      // the phone was turned: go on with the current model until the better one is there
      switching = true;
      loadSegmenter(kind).then((x) => { segmenter = x; }).catch(() => {}).finally(() => { switching = false; });
    }
    const { w: mw, h: mh } = segmenter.kind;
    if (segIn.width !== mw || segIn.height !== mh) {
      segIn.width = mw;
      segIn.height = mh;
    }
    segCtx.drawImage(video, (crop.x - crop.s / 2) * vw, (crop.y - crop.s / 2) * vh, crop.s * vw, crop.s * vh, 0, 0, mw, mh);
    let ok = false;
    segmenter.run.segmentForVideo(segIn, nextTs(), (result) => {
      const masks = result.confidenceMasks || [];
      const m = masks[masks.length - 1];
      if (!m) return;
      const conf = m.getAsFloat32Array();
      const now = performance.now();
      const fresh = !mask || mask.w !== m.width || mask.h !== m.height || now - mask.at > 400;
      if (!mask || mask.data.length !== conf.length) mask = { data: new Uint8Array(conf.length) };
      mask.w = m.width;
      mask.h = m.height;
      mask.at = now;
      const d = mask.data;
      for (let i = 0; i < conf.length; i++) {
        const v = conf[i] * 255;
        const diff = v - d[i];
        // steady where little changes (no flickering outline), immediate where the person really moved
        d[i] = fresh ? v : d[i] + diff * Math.min(1, 0.35 + Math.abs(diff) / 110);
      }
      masks.forEach((x) => x.close?.());
      ok = true;
    });
    return ok;
  };

  /**
   * Looks for faces. The model sees 128×128 pixels, too few for someone sitting further away in a wide
   * picture, so looks at the whole picture alternate with looks at square parts of it.
   */
  const detect = (vw, vh, now) => {
    const side = Math.min(vw, vh);
    const wide = vw >= vh;
    const known = frame.candidates;
    let r = { x: 0, y: 0, w: vw, h: vh };
    look += 1;
    if (look % 2) {
      const room = Math.abs(vw - vh);
      const centre = known.length ? known.reduce((n, f) => n + (wide ? f.x : f.y), 0) / known.length : [0.5, 0.25, 0.75][(look >> 1) % 3];
      const at = Math.min(room, Math.max(0, centre * Math.max(vw, vh) - side / 2));
      r = { x: wide ? at : 0, y: wide ? 0 : at, w: side, h: side };
    }
    const k = 256 / Math.max(r.w, r.h);
    const dw = Math.round(r.w * k);
    const dh = Math.round(r.h * k);
    if (detIn.width !== dw || detIn.height !== dh) {
      detIn.width = dw;
      detIn.height = dh;
    }
    detCtx.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, dw, dh);
    const { detections } = detector.detect(detIn);
    frame.see(detections.filter((d) => d.boundingBox).map(({ boundingBox: b }) => ({
      x: (r.x + (b.originX + b.width / 2) / k) / vw,
      y: (r.y + (b.originY + b.height / 2) / k) / vh,
      w: b.width / k / vw,
      h: b.height / k / vh,
    })), now);
  };

  const render = () => {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (video.readyState < 2 || !vw) return;
    const now = performance.now();
    if (tracking && detector && now >= nextDetect) {
      detect(vw, vh, now);
      // on a slow device look less often instead of slowing the picture down
      nextDetect = now + Math.max(DETECT_MS, 6 * (performance.now() - now));
    }
    const moved = frame.step(now, tracking);
    const crop = moved.s > 0.998 ? FULL : moved;
    const k = Math.min(1, SIDES[level] / Math.max(vw, vh));
    const W = Math.round((vw * k) / 2) * 2;
    const H = Math.round((vh * k) / 2) * 2;
    const behind = effect.type !== 'none';
    // without a cut-out nothing is drawn: the real background must never slip through
    if (behind && !segment(vw, vh, crop)) throw new Error('No mask');
    const blur = effect.type === 'blur' ? 2 : effect.type === 'blur-light' ? 1 : 0;
    const ok = compositor.draw({ video, W, H, crop, mask: behind ? mask : null, blur, image: behind && !blur ? backImage(W, H) : null });
    if (!ok) throw new Error('Graphics card not available');
    if (out.width !== W || out.height !== H) {
      out.width = W;
      out.height = H;
    }
    ctx.drawImage(compositor.canvas, 0, 0);
  };

  /** A smaller picture that moves is better than a sharp one that stutters */
  const adapt = (took) => {
    timed.push(took);
    if (timed.length < 6) return;
    const typical = timed.sort((a, b) => a - b)[2]; // the first frames after a start are always slow, so not the average
    timed = [];
    if (typical < SLOW_MS || level >= SIDES.length - 1) return;
    level = typical > 3 * SLOW_MS ? SIDES.length - 1 : level + 1;
    const side = SIDES[level];
    const wide = video.videoWidth >= video.videoHeight;
    // the camera's own picture has to be read every frame too
    raw?.applyConstraints?.({
      width: { ideal: wide ? side : Math.round((side * 9) / 16) },
      height: { ideal: wide ? Math.round((side * 9) / 16) : side },
      frameRate: { ideal: FPS },
    }).catch(() => {});
  };

  const tick = () => {
    if (stopped) return;
    const began = performance.now();
    try {
      render();
      fails = 0;
    } catch (e) {
      fails += 1;
      if (fails === 1) console.warn('[camera effects]', e);
      if (fails > FPS * 4) {
        // about four seconds without a picture: the next start loads the models afresh
        WIDE.model.reset();
        TALL.model.reset();
        detectorModel.reset();
        onFail?.(e);
        return;
      }
    }
    const took = performance.now() - began;
    if (!fails) adapt(took);
    // always leave the page some time: the call itself and the recorder run on the same thread
    timer?.next(Math.max(1000 / FPS - took, took * 0.4, 4));
  };

  return {
    async start(cameraTrack, options) {
      starts += 1;
      const mine = starts;
      const cam = cameraTrack.getSettings?.() || {};
      const [seg, det] = await Promise.all([
        options.effect.type !== 'none' ? segmenter || loadSegmenter(segmenterKind(cam.width || 1280, cam.height || 720)) : segmenter,
        options.tracking ? detector || detectorModel.get() : detector,
      ]);
      if (stopped || mine !== starts) return null;
      segmenter = seg;
      detector = det;
      effect = options.effect;
      if (options.tracking && !tracking) frame = createAutoFrame();
      tracking = options.tracking;
      if (raw !== cameraTrack) {
        raw = cameraTrack;
        mask = null;
        frame = createAutoFrame();
        if (!video.isConnected) document.body.appendChild(video);
        video.srcObject = new MediaStream([cameraTrack]);
        await video.play().catch(() => {});
        if (stopped || mine !== starts) return null;
      }
      if (!outTrack || outTrack.readyState === 'ended') {
        const k = Math.min(1, SIDES[level] / Math.max(cam.width || 1280, cam.height || 720));
        out.width = Math.round(((cam.width || 1280) * k) / 2) * 2;
        out.height = Math.round(((cam.height || 720) * k) / 2) * 2;
        outTrack = out.captureStream(FPS).getVideoTracks()[0];
        if ('contentHint' in outTrack) outTrack.contentHint = 'motion';
      }
      if (!timer) {
        timer = createTimer(tick);
        timer.next(0);
      }
      return outTrack;
    },
    stop() {
      stopped = true;
      timer?.stop();
      timer = null;
      outTrack?.stop();
      outTrack = null;
      raw = null;
      video.srcObject = null;
      video.remove();
      compositor.dispose();
    },
  };
}
