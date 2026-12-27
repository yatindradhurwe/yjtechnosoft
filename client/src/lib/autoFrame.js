/**
 * Camera tracking ("Center Stage" style): decides which part of the camera picture
 * to show so that the people in it stay centred and at a comfortable size.
 *
 * Pure logic, no DOM: feed it the faces that were found, ask it for the crop.
 * Everything is a fraction of the camera picture. The crop has the same shape as
 * the picture, so one number (s) is both its width and its height.
 */
const MAX_ZOOM = 2.4;
const FACE_SHARE = 0.27; // face height as a share of the visible height
const EYELINE = 0.42; // where the middle of the face sits, from the top
const FORGET_MS = 1500; // a face that has not been seen for this long is gone
const SMOOTH_S = 0.45; // how gently the picture follows

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const FULL = { x: 0.5, y: 0.5, s: 1 };

/** Critically damped spring: starts and stops softly, never overshoots */
function damp(cur, target, vel, dt) {
  const o = 2 / SMOOTH_S;
  const k = o * dt;
  const e = 1 / (1 + k + 0.48 * k * k + 0.235 * k * k * k);
  const d = cur - target;
  const t = (vel + o * d) * dt;
  return [target + (d + t) * e, (vel - o * t) * e];
}

/** Crop that frames these faces; faces are { x, y, w, h } with x/y the centre */
export function frameFaces(faces) {
  if (!faces.length) return FULL;
  const l = Math.min(...faces.map((f) => f.x - f.w / 2));
  const r = Math.max(...faces.map((f) => f.x + f.w / 2));
  const t = Math.min(...faces.map((f) => f.y - f.h / 2));
  const b = Math.max(...faces.map((f) => f.y + f.h / 2));
  const big = Math.max(...faces.map((f) => f.h));
  const wide = Math.max(...faces.map((f) => f.w));
  const s = clamp(Math.max(big / FACE_SHARE, r - l + wide * 1.6, b - t + big * 1.6), 1 / MAX_ZOOM, 1);
  const half = s / 2;
  return {
    s,
    x: clamp((l + r) / 2, half, 1 - half),
    y: clamp((t + b) / 2 + (0.5 - EYELINE) * s, half, 1 - half),
  };
}

export function createAutoFrame() {
  let faces = [];
  let cur = { ...FULL };
  let vel = { x: 0, y: 0, s: 0 };
  let target = { ...FULL };
  let moving = false;
  let last = 0;

  return {
    /** Faces found in one look at the picture; a face is matched to the one seen before by position */
    see(found, now) {
      faces.forEach((f) => { f.missed += 1; });
      found.forEach((f) => {
        const old = faces.find((o) => Math.abs(o.x - f.x) < Math.max(o.w, f.w) && Math.abs(o.y - f.y) < Math.max(o.h, f.h));
        if (!old) faces.push({ ...f, at: now, hits: 1, missed: 0 });
        else {
          // the size jitters from look to look, the position matters more
          old.x += (f.x - old.x) * 0.7;
          old.y += (f.y - old.y) * 0.7;
          old.w += (f.w - old.w) * 0.35;
          old.h += (f.h - old.h) * 0.35;
          if (old.at !== now) old.hits += 1;
          old.at = now;
          old.missed = 0;
        }
      });
      // one-off false alarms go quickly, a person who turned away for a moment stays; counting looks as well
      // as time keeps slow devices, which look less often, from forgetting everybody in between
      faces = faces.filter((f) => f.missed < 4 || now - f.at < (f.hits > 2 ? FORGET_MS : 500));
    },
    /** Everything seen lately, also what is not confirmed yet: where to look next */
    get candidates() {
      return faces;
    },
    /** Faces that are believed to be there (seen more than once) */
    get faces() {
      return faces.filter((f) => f.hits > 1);
    },
    /** The crop to show now */
    step(now, enabled = true) {
      const dt = clamp((now - last) / 1000, 0, 0.4);
      last = now;
      const want = enabled ? frameFaces(this.faces) : FULL;
      const off = Math.max(Math.abs(want.x - target.x), Math.abs(want.y - target.y)) / target.s;
      const zoom = Math.abs(want.s / target.s - 1);
      // small movements are ignored so the picture does not swim; a real move is followed until it is over
      if (off > 0.07 || zoom > 0.14 || !enabled) moving = true;
      if (moving) {
        target = { ...want };
        const rest = Math.max(Math.abs(cur.x - want.x), Math.abs(cur.y - want.y), Math.abs(cur.s - want.s));
        if (rest < 0.01) moving = false;
      }
      ['x', 'y', 's'].forEach((k) => {
        [cur[k], vel[k]] = damp(cur[k], target[k], vel[k], dt);
      });
      if (!enabled && 1 - cur.s < 0.002) {
        cur = { ...FULL };
        vel = { x: 0, y: 0, s: 0 };
      }
      const s = clamp(cur.s, 1 / MAX_ZOOM, 1);
      return { s, x: clamp(cur.x, s / 2, 1 - s / 2), y: clamp(cur.y, s / 2, 1 - s / 2) };
    },
  };
}
