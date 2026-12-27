// Short, decorative animations. None of them blocks the page, and all are skipped for reduced motion.
import { svg } from "./emblems.js";

export const calm = matchMedia("(prefers-reduced-motion: reduce)");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function overlayCanvas(className) {
  const canvas = document.createElement("canvas");
  canvas.className = `overlay ${className}`;
  canvas.width = innerWidth;
  canvas.height = innerHeight;
  canvas.setAttribute("aria-hidden", "true");
  document.body.append(canvas);
  return canvas;
}

// ---- Portal ----

const VERTEX = "attribute vec2 at; void main() { gl_Position = vec4(at, 0., 1.); }";
const FRAGMENT = `
precision highp float;
uniform vec2 size; uniform float time, open; uniform vec3 tint;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float cloud(vec2 p) { return noise(p) * .55 + noise(p * 2.1 + 7.) * .3 + noise(p * 4.3 + 3.) * .15; }
void main() {
  vec2 p = (gl_FragCoord.xy - .5 * size) / min(size.x, size.y) * 2.;
  p.x *= 1.3;
  p /= max(open, .001);
  float r = length(p), turn = time * 2.2 + 2.4 / (r + .35);
  vec2 q = mat2(cos(turn), -sin(turn), sin(turn), cos(turn)) * p;
  float swirl = cloud(q * 3.2 + cloud(q * 2.) * 1.5);
  float edge = .76 + .12 * cloud(p / max(r, .001) * 2.2 + time * 1.2);
  float inside = smoothstep(edge, edge - .07, r);
  float rim = exp(-abs(r - edge) * 20.);
  float glow = exp(-max(r - edge, 0.) * 5.5) * .45;
  vec3 color = mix(tint * .18, tint, smoothstep(.25, .7, swirl));
  color += vec3(.85, 1., .75) * smoothstep(.62, .82, swirl) * .7;
  color = mix(tint, color, inside) + rim * vec3(.7, .9, .6);
  float alpha = clamp(inside + rim + glow, 0., 1.) * smoothstep(0., .12, open);
  gl_FragColor = vec4(min(color, 1.) * alpha, alpha);
}`;

/** Opens a portal in the middle of the screen. Returns null if it cannot or should not be drawn. */
export function openPortal(hex) {
  if (calm.matches) return null;
  const canvas = overlayCanvas("portal");
  const gl = canvas.getContext("webgl", { premultipliedAlpha: true });
  if (!gl) { canvas.remove(); return null; }
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn("Portal shader:", gl.getProgramInfoLog(program));
    canvas.remove();
    return null;
  }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(gl.getAttribLocation(program, "at"));
  gl.vertexAttribPointer(gl.getAttribLocation(program, "at"), 2, gl.FLOAT, false, 0, 0);
  const uniform = (name) => gl.getUniformLocation(program, name);
  gl.uniform2f(uniform("size"), canvas.width, canvas.height);
  gl.uniform3f(uniform("tint"), ...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255));
  const time = uniform("time");
  const open = uniform("open");

  const started = performance.now();
  let closing = Infinity;
  const frame = (now) => {
    const age = Math.max(0, (now - started) / 550);
    const grow = age < 1 ? 1 + 2.4 * (age - 1) ** 3 + 1.4 * (age - 1) ** 2 : 1; // overshoots a little
    const shrink = Math.max(0, 1 - Math.max(0, now - closing) / 450) ** 2;
    if (!shrink) { canvas.remove(); gl.getExtension("WEBGL_lose_context")?.loseContext(); return; }
    gl.uniform1f(time, (now - started) / 1000);
    gl.uniform1f(open, Math.max(0, grow) * shrink);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  const portal = {
    /** Move behind the page, so that cards can come out of it. */
    behind: () => canvas.classList.add("behind"),
    close: (delay = 0) => { closing = Math.min(closing, performance.now() + delay); },
  };
  portal.close(4000); // in case nobody closes it
  return portal;
}

/** Bring cards in: out of the portal, or rising into place. */
export function arrive(cards, fromPortal) {
  if (calm.matches) return;
  cards.forEach((card, i) => {
    const box = card.getBoundingClientRect();
    const x = innerWidth / 2 - box.x - box.width / 2;
    const y = innerHeight / 2 - box.y - box.height / 2;
    const from = fromPortal ? `translate(${x}px, ${y}px) scale(.04) rotate(-50deg)` : "translateY(28px)";
    card.animate([{ transform: from, opacity: 0 }, { opacity: 1, offset: 0.35 }, { transform: "none", opacity: 1 }], {
      duration: fromPortal ? 750 : 450, delay: (fromPortal ? 350 : 80) + i * 90,
      easing: "cubic-bezier(.2, .85, .25, 1)", fill: "backwards",
    });
  });
}

// ---- Timeline strands ----

/**
 * The session's progress as strands between the steps. With several colors the strands branch out of
 * the first step, cross over between the rounds and merge at the verdict. With one it is a plain line.
 */
export class Strands {
  constructor(colors, gaps) {
    const lane = (k) => (colors.length > 1 ? 10 + (80 * k) / (colors.length - 1) : 50);
    const paths = colors.map((_, k) => {
      const points = [[0, 50]];
      for (let gap = 0; gap < gaps; gap++) {
        const place = gap % 2 ? (k * 2 + gap + 2) % colors.length : k; // a different order in every other gap
        points.push([((gap + 0.5) / gaps) * 1000, lane(colors.length % 2 ? place : gap % 2 ? colors.length - 1 - k : k)]);
      }
      points.push([1000, 50]);
      return points.slice(1).reduce((d, [x, y], i) => {
        const [px, py] = points[i];
        const middle = (px + x) / 2;
        return `${d}C${middle} ${py} ${middle} ${y} ${x} ${y}`;
      }, "M0 50");
    });
    const layer = (name) => {
      const div = document.createElement("div");
      div.className = `strands ${name}`;
      const lines = paths.map((d, k) => svg("path", { d, stroke: colors[k], "vector-effect": "non-scaling-stroke" }));
      div.append(svg("svg", { viewBox: "0 0 1000 100", preserveAspectRatio: "none" }, ...lines));
      return { div, lines };
    };
    this.dim = layer("dim");
    this.lit = layer("lit");
    this.nodes = [this.dim.div, this.lit.div];
    this.progress(0);
  }

  progress(part) {
    this.lit.div.style.setProperty("--done", `${Math.min(1, part) * 100}%`);
  }

  prune(k) {
    for (const { lines } of [this.dim, this.lit]) lines[k]?.classList.add("pruned");
  }
}

// ---- Pruning ----

/** Burn an element away from the bottom up, then call done(), which should show what is left. */
export async function prune(node, done) {
  const box = node.getBoundingClientRect();
  if (calm.matches || box.bottom < 0 || box.top > innerHeight || !box.width) { done(); return; }
  const canvas = overlayCanvas("embers");
  const ink = canvas.getContext("2d");
  const burn = 850;
  const sparks = [];
  const started = performance.now();
  let last = started;
  const frame = (now) => {
    const step = Math.min(50, now - last) / 1000;
    const part = (now - started) / burn;
    last = now;
    ink.clearRect(0, 0, canvas.width, canvas.height);
    if (part < 1) {
      const y = box.bottom - box.height * part;
      for (let i = 0; i < box.width / 40; i++) {
        sparks.push({
          x: box.x + Math.random() * box.width, y, life: 1, size: 1 + Math.random() * 3.5,
          dx: (Math.random() - 0.5) * 70, dy: -30 - Math.random() * 130,
        });
      }
      const fire = ink.createLinearGradient(0, y - 14, 0, y + 8);
      fire.addColorStop(0, "rgba(255, 120, 20, 0)");
      fire.addColorStop(0.7, "rgba(255, 170, 60, .95)");
      fire.addColorStop(1, "rgba(255, 90, 0, 0)");
      ink.fillStyle = fire;
      ink.fillRect(box.x, y - 14, box.width, 22);
    }
    for (const s of sparks) {
      s.life -= step * 1.5;
      s.x += (s.dx + Math.sin(now / 90 + s.size * 9) * 30) * step;
      s.y += s.dy * step;
      if (s.life <= 0) continue;
      ink.fillStyle = `hsla(${18 + s.life * 28}, 100%, ${45 + s.life * 25}%, ${s.life})`;
      ink.fillRect(s.x, s.y, s.size, s.size);
    }
    if (part < 1 || sparks.some((s) => s.life > 0)) requestAnimationFrame(frame);
    else canvas.remove();
  };
  requestAnimationFrame(frame);
  await node.animate([{ clipPath: "inset(0 0 0 0)" }, { clipPath: "inset(0 0 100% 0)" }], { duration: burn }).finished.catch(() => {});
  done();
  node.animate([{ opacity: 0 }, { opacity: 1 }], 350);
}

// ---- Verdict ----

/** Dim the page and stamp the chair's seal onto the verdict card. */
export async function stamp(card, seal) {
  const box = card.getBoundingClientRect();
  if (calm.matches || box.bottom < 0 || box.top > innerHeight) return;
  const dimmer = document.createElement("div");
  dimmer.className = "overlay dimmer";
  document.body.append(dimmer);
  card.classList.add("lifted");
  dimmer.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, fill: "forwards" });
  seal.animate(
    [{ transform: "translateY(-60px) scale(5) rotate(35deg)", opacity: 0 }, { opacity: 1, offset: 0.4 }, { transform: "none", opacity: 1 }],
    { duration: 420, easing: "cubic-bezier(.6, 0, .9, .5)" });
  await wait(420);
  seal.classList.add("struck"); // starts the shock ring
  card.animate(["none", "translate(3px, 5px)", "translate(-3px, -2px)", "translate(1px, 1px)", "none"].map((transform) => ({ transform })), 220);
  await wait(800);
  await dimmer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 400, fill: "forwards" }).finished.catch(() => {});
  dimmer.remove();
  card.classList.remove("lifted");
}
