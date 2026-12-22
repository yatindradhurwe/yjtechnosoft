/**
 * Browser MediaRecorder writes WebM files without a Duration, so players show no
 * length and seeking is unreliable. This inserts Segment > Info > Duration into
 * the header (the same fix the fix-webm-duration library applies in the browser),
 * without re-encoding: only the first few KB are rewritten, the rest is copied.
 */
const fs = require('fs');

const ID_SEGMENT = 0x18538067;
const ID_INFO = 0x1549a966;
const ID_DURATION = 0x4489;
const ID_TIMECODE_SCALE = 0x2ad7b1;
const ID_CLUSTER = 0x1f43b675;

function readId(buf, pos) {
  const first = buf[pos];
  let len = 1;
  for (let mask = 0x80; len <= 4 && !(first & mask); mask >>= 1) len++;
  if (len > 4 || pos + len > buf.length) throw new Error('bad element id');
  let id = 0;
  for (let i = 0; i < len; i++) id = id * 256 + buf[pos + i];
  return { id, len };
}

function readSize(buf, pos) {
  const first = buf[pos];
  let len = 1;
  let mask = 0x80;
  for (; len <= 8 && !(first & mask); mask >>= 1) len++;
  if (len > 8 || pos + len > buf.length) throw new Error('bad element size');
  let value = first & (mask - 1);
  let unknown = value === mask - 1;
  for (let i = 1; i < len; i++) {
    value = value * 256 + buf[pos + i];
    if (buf[pos + i] !== 0xff) unknown = false;
  }
  return { value, len, unknown };
}

/** 8-byte EBML size */
function size8(n) {
  const b = Buffer.alloc(8);
  b[0] = 0x01;
  let v = n;
  for (let i = 7; i >= 1; i--) {
    b[i] = v % 256;
    v = Math.floor(v / 256);
  }
  return b;
}

function idBytes(id) {
  const out = [];
  let v = id;
  while (v > 0) {
    out.unshift(v & 0xff);
    v = Math.floor(v / 256);
  }
  return Buffer.from(out);
}

/**
 * Returns the patched header and the byte offset where the untouched rest of the
 * file starts, or null when the file already has a duration or cannot be parsed.
 */
function patchHeader(buf, durationMs) {
  let pos = 0;
  // EBML header
  let el = readId(buf, pos);
  let sz = readSize(buf, pos + el.len);
  pos += el.len + sz.len + sz.value;
  // Segment
  el = readId(buf, pos);
  if (el.id !== ID_SEGMENT) return null;
  const segSizePos = pos + el.len;
  const segSize = readSize(buf, segSizePos);
  let p = segSizePos + segSize.len;
  while (p < buf.length) {
    const child = readId(buf, p);
    const csz = readSize(buf, p + child.len);
    const dataStart = p + child.len + csz.len;
    if (child.id === ID_CLUSTER) return null;
    if (child.id === ID_INFO) {
      if (csz.unknown || dataStart + csz.value > buf.length) return null;
      const info = buf.subarray(dataStart, dataStart + csz.value);
      // already has a duration? / honour a custom timecode scale
      let scale = 1e6;
      for (let q = 0; q < info.length;) {
        const c = readId(info, q);
        const s = readSize(info, q + c.len);
        const d = q + c.len + s.len;
        if (c.id === ID_DURATION) return null;
        if (c.id === ID_TIMECODE_SCALE) scale = info.readUIntBE(d, Math.min(s.value, 6));
        q = d + s.value;
      }
      const dur = Buffer.alloc(11);
      dur[0] = 0x44;
      dur[1] = 0x89;
      dur[2] = 0x88; // size 8
      dur.writeDoubleBE((durationMs * 1e6) / scale, 3);
      const newInfo = Buffer.concat([idBytes(ID_INFO), size8(info.length + dur.length), info, dur]);
      const delta = newInfo.length - (dataStart + csz.value - p);
      const segHead = Buffer.from(buf.subarray(0, segSizePos + segSize.len));
      let head = segHead;
      if (!segSize.unknown) head = Buffer.concat([buf.subarray(0, segSizePos), size8(segSize.value + delta)]);
      return { header: Buffer.concat([head, buf.subarray(segSizePos + segSize.len, p), newInfo]), restOffset: dataStart + csz.value };
    }
    if (csz.unknown) return null;
    p = dataStart + csz.value;
  }
  return null;
}

/** Adds the duration to a WebM file in place. Returns true when the file was changed. */
async function fixWebmDuration(file, durationMs) {
  if (!durationMs || durationMs <= 0) return false;
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(64 * 1024);
  const n = fs.readSync(fd, head, 0, head.length, 0);
  fs.closeSync(fd);
  let patched;
  try {
    patched = patchHeader(head.subarray(0, n), durationMs);
  } catch (e) {
    return false;
  }
  if (!patched) return false;
  const tmp = `${file}.tmp`;
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(tmp);
    out.on('error', reject);
    out.write(patched.header);
    const rest = fs.createReadStream(file, { start: patched.restOffset });
    rest.on('error', reject);
    rest.pipe(out);
    out.on('finish', resolve);
  });
  fs.renameSync(tmp, file);
  return true;
}

module.exports = { fixWebmDuration, patchHeader };
