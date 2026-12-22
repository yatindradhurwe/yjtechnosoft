/**
 * Feedback (howl) guard.
 *
 * When two devices in the same room are in a call with their microphones on,
 * each one's speaker feeds the other's microphone and the loop turns into a
 * loud whistle or howl. Echo cancellation cannot stop that, because the loop runs
 * through two separate devices. This watches the local microphone for the
 * signature of a howl: one loud, pure tone (no neighbouring harmonics, unlike a
 * voice) that holds for about a second. When it hears one it calls onHowl, and
 * the meeting room mutes the microphone.
 */

const FFT = 4096;
const TICK_MS = 100;
const MIN_HZ = 150;
const MAX_HZ = 10000;
const LOUD_DB = -50; // peak level (analyser dB) a howl reaches; a quiet hum never does
const PURE_DB = 22; // how far the tone stands above everything 50–300 Hz either side of it
const TRIGGER = 9; // ~1 s of howl frames (leaky count: +1 howl frame, −0.5 other frame)

/**
 * Looks at one spectrum frame (dB per bin, as AnalyserNode.getFloatFrequencyData gives).
 * Returns { howl, bin, peak, margin } so it can be tuned and tested offline.
 */
export function analyseFrame(db, sampleRate, fftSize = FFT) {
  const hz = sampleRate / fftSize;
  const lo = Math.max(1, Math.floor(MIN_HZ / hz));
  const hi = Math.min(db.length - 1, Math.ceil(MAX_HZ / hz));
  let bin = lo;
  for (let i = lo; i <= hi; i++) if (db[i] > db[bin]) bin = i;
  const peak = db[bin];
  // strongest bin 50–300 Hz away on either side: a voice always has another harmonic there
  const near = Math.max(1, Math.round(50 / hz));
  const far = Math.round(300 / hz);
  let side = -Infinity;
  for (let d = near; d <= far; d++) {
    if (bin - d >= 0) side = Math.max(side, db[bin - d]);
    if (bin + d < db.length) side = Math.max(side, db[bin + d]);
  }
  const margin = peak - side;
  return { howl: peak > LOUD_DB && margin > PURE_DB, bin, hz: Math.round(bin * hz), peak: Math.round(peak), margin: Math.round(margin) };
}

/** Stateful detector: feed it frames, it says when a howl has held long enough */
export function createHowlDetector(sampleRate, fftSize = FFT) {
  let score = 0;
  let lastBin = -1;
  const binHz = sampleRate / fftSize;
  // a howl drifts slowly in pitch; allow ~60 Hz per tick
  const drift = Math.max(3, Math.round(60 / binHz));
  return {
    push(db) {
      const f = analyseFrame(db, sampleRate, fftSize);
      const steady = lastBin < 0 || Math.abs(f.bin - lastBin) <= drift;
      if (f.howl && steady) score += 1;
      else score = Math.max(0, score - 0.5);
      lastBin = f.howl ? f.bin : -1;
      const fired = score >= TRIGGER;
      if (fired) score = 0;
      return { ...f, score, fired };
    },
    reset() {
      score = 0;
      lastBin = -1;
    },
  };
}

/**
 * Watches a microphone track. onHowl() is called once per detected howl.
 * Returns stop().
 */
export function watchForFeedback(track, onHowl) {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC || !track) return () => {};
  let ctx;
  try {
    ctx = new AC();
    const src = ctx.createMediaStreamSource(new MediaStream([track]));
    const an = ctx.createAnalyser();
    an.fftSize = FFT;
    an.smoothingTimeConstant = 0;
    src.connect(an);
    ctx.resume?.().catch(() => {});
    const det = createHowlDetector(ctx.sampleRate, FFT);
    const buf = new Float32Array(an.frequencyBinCount);
    const t = setInterval(() => {
      if (!track.enabled || track.readyState === 'ended') {
        det.reset();
        return;
      }
      an.getFloatFrequencyData(buf);
      if (det.push(buf).fired) onHowl();
    }, TICK_MS);
    return () => {
      clearInterval(t);
      ctx.close().catch(() => {});
    };
  } catch {
    ctx?.close().catch(() => {});
    return () => {};
  }
}
