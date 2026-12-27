/**
 * Puts one camera frame together on the graphics card: crop (camera tracking),
 * person cut-out that follows real edges, and a blurred or replaced background.
 */
const VS = `#version 300 es
in vec2 p; out vec2 uv;
void main(){ uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;

const HEAD = `#version 300 es
precision highp float; in vec2 uv; out vec4 o;
`;

// The mask is only 256 px wide. Each pixel takes the mask value of neighbours that have its colour, so the
// cut-out snaps to the real outline of hair and shoulders.
const REFINE = `${HEAD}
uniform sampler2D cam, mask; uniform vec4 crop;
void main(){
  vec2 px = 1.0 / vec2(textureSize(mask, 0));
  vec3 c = texture(cam, crop.xy + uv * crop.zw).rgb;
  float sum = 0.0, wsum = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    vec2 d = vec2(x, y) * 1.5;
    vec2 q = uv + d * px;
    vec3 dc = texture(cam, crop.xy + clamp(q, 0.0, 1.0) * crop.zw).rgb - c;
    float w = exp(-dot(d, d) / 9.0 - dot(dc, dc) * 60.0);
    sum += texture(mask, q).r * w; wsum += w;
  }
  o = vec4(sum / wsum, 0.0, 0.0, 1.0);
}`;

// Background only, weighted by how much a pixel belongs to it: the person does not smear into the blur
const DOWN = `${HEAD}
uniform sampler2D cam, mask; uniform vec4 crop; uniform vec2 px;
void main(){
  vec4 a = vec4(0.0);
  for (int y = 0; y < 2; y++) for (int x = 0; x < 2; x++) {
    vec2 q = uv + (vec2(x, y) - 0.5) * px;
    float w = max(0.02, 1.0 - smoothstep(0.1, 0.5, texture(mask, q).r));
    a += vec4(texture(cam, crop.xy + clamp(q, 0.0, 1.0) * crop.zw).rgb * w, w);
  }
  o = a / 4.0;
}`;

const BLUR = `${HEAD}
uniform sampler2D tex; uniform vec2 dir;
void main(){
  vec4 a = vec4(0.0); float n = 0.0;
  for (int i = -7; i <= 7; i++) {
    float w = exp(-float(i * i) / 24.5);
    a += texture(tex, uv + dir * float(i)) * w; n += w;
  }
  o = a / n;
}`;

// mode 0: camera only, 1: blurred background, 2: picture
const MIX = `${HEAD}
uniform sampler2D cam, mask, back; uniform vec4 crop; uniform int mode;
void main(){
  vec2 q = vec2(uv.x, 1.0 - uv.y);
  vec3 c = texture(cam, crop.xy + q * crop.zw).rgb;
  if (mode == 0) { o = vec4(c, 1.0); return; }
  vec4 b = texture(back, q);
  vec3 bg = mode == 1 ? b.rgb / max(b.a, 0.004) : b.rgb;
  float m = texture(mask, q).r;
  o = vec4(mix(bg, c, mode == 1 ? smoothstep(0.38, 0.75, m) : smoothstep(0.5, 0.85, m)), 1.0);
}`;

export function createCompositor() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance' });
  if (!gl) throw new Error('WebGL 2 is not available');
  let g = null; // everything that lives on the graphics card
  let picture = null; // the picture that is uploaded as background

  const program = (fs) => {
    const p = gl.createProgram();
    [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fs]].forEach(([type, src]) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(p, s);
    });
    gl.bindAttribLocation(p, 0, 'p');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`Shader: ${gl.getProgramInfoLog(p)}`);
    const u = {};
    ['cam', 'mask', 'back', 'tex', 'crop', 'px', 'dir', 'mode'].forEach((n) => { u[n] = gl.getUniformLocation(p, n); });
    return { p, u };
  };
  const texture = () => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  };
  const target = () => ({ t: texture(), f: gl.createFramebuffer(), w: 0, h: 0 });
  const size = (r, w, h) => {
    if (r.w === w && r.h === h) return;
    r.w = w;
    r.h = h;
    gl.bindTexture(gl.TEXTURE_2D, r.t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, r.f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, r.t, 0);
  };
  const setup = () => {
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    g = {
      refine: program(REFINE), down: program(DOWN), blur: program(BLUR), mix: program(MIX),
      cam: texture(), mask: texture(), pic: texture(), fine: target(), a: target(), b: target(),
    };
    picture = null;
  };
  // the graphics card can be reset at any time (sleep, driver update): start over when it is back
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    g = null;
  });
  canvas.addEventListener('webglcontextrestored', setup);
  setup();

  const pass = (prog, dest, textures, set) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, dest ? dest.f : null);
    gl.viewport(0, 0, dest ? dest.w : canvas.width, dest ? dest.h : canvas.height);
    gl.useProgram(prog.p);
    Object.entries(textures).forEach(([name, t], i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.uniform1i(prog.u[name], i);
    });
    set(prog.u);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  return {
    canvas,
    /**
     * crop: { x, y, s } centre and size; mask: { data: Uint8Array, w, h } of the cropped picture or null;
     * blur: 0 none, 1 slight, 2 strong; image: canvas of the output's shape to use as background.
     * Returns false when nothing could be drawn.
     */
    draw({ video, W, H, crop, mask, blur, image }) {
      if (!g || gl.isContextLost()) return false;
      if (canvas.width !== W || canvas.height !== H) {
        canvas.width = W;
        canvas.height = H;
      }
      gl.activeTexture(gl.TEXTURE0);
      // textures keep row 0 = top of the picture; only the last pass turns it over
      gl.bindTexture(gl.TEXTURE_2D, g.cam);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
      const c = [crop.x - crop.s / 2, crop.y - crop.s / 2, crop.s, crop.s];
      if (mask) {
        gl.bindTexture(gl.TEXTURE_2D, g.mask);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, mask.w, mask.h, 0, gl.RED, gl.UNSIGNED_BYTE, mask.data);
        size(g.fine, W >> 1, H >> 1);
        pass(g.refine, g.fine, { cam: g.cam, mask: g.mask }, (u) => gl.uniform4f(u.crop, ...c));
        if (image) {
          if (picture !== image) {
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, g.pic);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
            picture = image;
          }
        } else {
          const w = Math.max(1, W >> 2);
          const h = Math.max(1, H >> 2);
          size(g.a, w, h);
          size(g.b, w, h);
          pass(g.down, g.a, { cam: g.cam, mask: g.fine.t }, (u) => {
            gl.uniform4f(u.crop, ...c);
            gl.uniform2f(u.px, 0.5 / w, 0.5 / h);
          });
          // the blur is a share of the picture, so it looks the same at every camera resolution
          const unit = Math.max(w, h) / 320;
          for (let i = 0; i < (blur > 1 ? 3 : 1); i++) {
            const step = (blur > 1 ? 1 + i * 0.35 : 0.8) * unit;
            pass(g.blur, g.b, { tex: g.a.t }, (u) => gl.uniform2f(u.dir, step / w, 0));
            pass(g.blur, g.a, { tex: g.b.t }, (u) => gl.uniform2f(u.dir, 0, step / h));
          }
        }
      }
      pass(g.mix, null, { cam: g.cam, mask: g.fine.t, back: image ? g.pic : g.a.t }, (u) => {
        gl.uniform4f(u.crop, ...c);
        gl.uniform1i(u.mode, !mask ? 0 : image ? 2 : 1);
      });
      return !gl.isContextLost();
    },
    dispose() {
      canvas.removeEventListener('webglcontextrestored', setup);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      g = null;
    },
  };
}
