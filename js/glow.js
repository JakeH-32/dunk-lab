// The menu's ambient glow, drawn with WebGL where there is a mouse, so the light can give way around the cursor
// (the owner's idea: "it pushes the light away", subtle). A port of Tools/MenuFX/glow.hlsl in the Unreal project;
// keep the two in step.
//
// Without this module (phones, portrait windows, reduced motion, no WebGL, a lost context) #glow is a plain CSS
// background that drifts with a CSS animation (css/style.css). With it, html.glow-gl turns that picture and its drift
// off and a canvas inside #glow draws the same picture: the same cover fit and the same 22 s drift, plus the lens.
//
// The lens: two points follow the cursor in screen space, a quick one (about 0.11 s) and a slow one (about 0.4 s).
// Around each, the picture is sampled a little closer to the point, so the light slides outward (nothing moves at the
// point itself, most at about 0.7 R, nothing far away); the slow point's lens is wider and weaker, so a moving cursor
// drags a wake. Under the quick point the light dims a little, with a faint brighter rim where it piles up.
// The canvas is drawn at half resolution (the picture is a blur) and only while the glow is on screen.

const VS = `attribute vec2 p; varying vec2 v; void main() { v = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5); gl_Position = vec4(p, 0.0, 1.0); }`;
const FS = `precision mediump float;
uniform sampler2D uTex;
uniform float uAsp;   // viewport width / height
uniform float uTime;  // seconds
uniform vec4 uMouse;  // quick x, y, slow x, y (screen UV, y down)
varying vec2 v;
// push distance and radius in screen widths (quick, slow), dim under the cursor, rim around it
const float PUSH_A = 0.050, R_A = 0.15, PUSH_B = 0.035, R_B = 0.30, DIM = 0.30, RIM = 0.12;
void main() {
  vec2 dA = vec2(v.x - uMouse.x, (v.y - uMouse.y) / uAsp);
  vec2 dB = vec2(v.x - uMouse.z, (v.y - uMouse.w) / uAsp);
  float gA = exp(-dot(dA, dA) / (R_A * R_A));
  float gB = exp(-dot(dB, dB) / (R_B * R_B));
  vec2 push = dA * (gA * PUSH_A / R_A) + dB * (gB * PUSH_B / R_B);
  vec2 uvm = v - vec2(push.x, push.y * uAsp) * 1.6487;
  float rA = length(dA) / R_A;
  float lens = (1.0 - DIM * exp(-rA * rA * 2.2)) * (1.0 + RIM * exp(-(rA - 1.0) * (rA - 1.0) * 6.0));
  // the CSS drift: scale 1.04 -> 1.12 with a small translate, 22 s each way, ease-in-out
  float tri = 1.0 - abs(fract(uTime / 44.0) * 2.0 - 1.0);
  float k = tri * tri * (3.0 - 2.0 * tri);
  vec2 q = (uvm - 0.5) / mix(1.04, 1.12, k) - vec2(-0.016, 0.012) * k;
  // background-size: cover for the 3:2 picture
  vec2 uv = (uAsp >= 1.5 ? vec2(q.x, q.y * 1.5 / uAsp) : vec2(q.x * uAsp / 1.5, q.y)) + 0.5;
  gl_FragColor = vec4(texture2D(uTex, clamp(uv, 0.0, 1.0)).rgb * lens, 1.0);
}`;

// url: the picture (the same URL the page preloads, so it is not fetched twice). Returns false if it can't run here.
export function startGlow(url) {
  const host = document.querySelector("#glow");
  const root = document.documentElement;
  const able = matchMedia("(hover: hover) and (pointer: fine) and (orientation: landscape)");
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  if (!host || still.matches) return false;
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl", { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: "low-power" });
  if (!gl) return false;

  const sh = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return s;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
  gl.bindAttribLocation(prog, 0, "p");
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const u = { asp: gl.getUniformLocation(prog, "uAsp"), time: gl.getUniformLocation(prog, "uTime"), mouse: gl.getUniformLocation(prog, "uMouse") };
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const [k, val] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]])
    gl.texParameteri(gl.TEXTURE_2D, k, val);

  let ready = false; // the picture is in the texture
  let dead = false; // context lost: back to the CSS picture for good
  let raf = 0;
  let last = 0;
  const t0 = performance.now();
  const m = { tx: 0.5, ty: 0.5, ax: 0.5, ay: 0.5, bx: 0.5, by: 0.5 };

  // The picture is only asked for where the canvas will be used (a mouse, a landscape window), and then it is the
  // file the page has already loaded for the CSS glow, so it comes from the browser's cache.
  let asked = false;
  function load() {
    if (asked || !able.matches) return;
    asked = true;
    const img = new Image();
    img.onload = () => {
      if (dead) return;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
      ready = true;
      sync();
    };
    img.src = url;
  }

  const wanted = () => ready && !dead && able.matches && !document.hidden && root.classList.contains("glow") && !document.body.classList.contains("playing");
  function frame(now) {
    raf = 0;
    if (!wanted()) return sync();
    const dt = Math.min(0.1, (now - (last || now)) / 1000);
    last = now;
    const ka = Math.min(1, dt * 9);
    const kb = Math.min(1, dt * 2.5);
    m.ax += (m.tx - m.ax) * ka;
    m.ay += (m.ty - m.ay) * ka;
    m.bx += (m.tx - m.bx) * kb;
    m.by += (m.ty - m.by) * kb;
    const w = Math.max(1, Math.round(host.clientWidth / 2));
    const h = Math.max(1, Math.round(host.clientHeight / 2));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
    gl.uniform1f(u.asp, w / h);
    gl.uniform1f(u.time, (now - t0) / 1000);
    gl.uniform4f(u.mouse, m.ax, m.ay, m.bx, m.by);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    raf = requestAnimationFrame(frame);
  }
  // Turn the canvas on or off to match the page (called on every change that could matter).
  function sync() {
    load();
    const on = wanted();
    if (on && !canvas.isConnected) host.appendChild(canvas);
    root.classList.toggle("glow-gl", ready && !dead && able.matches && canvas.isConnected);
    if (on && !raf) {
      last = 0;
      raf = requestAnimationFrame(frame);
    }
  }
  addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse") return;
    m.tx = e.clientX / innerWidth;
    m.ty = e.clientY / innerHeight;
  }, { passive: true });
  able.addEventListener("change", sync);
  document.addEventListener("visibilitychange", sync);
  new MutationObserver(sync).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ["class"] });
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    dead = true;
    canvas.remove();
    sync();
  });
  sync();
  return true;
}
