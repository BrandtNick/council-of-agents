// Short, decorative animations. None of them blocks the page, and all are skipped for reduced motion.
import { el, svg } from "./dom.js";

export const calm = matchMedia("(prefers-reduced-motion: reduce)");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const overlayCanvas = (name) => {
  const canvas = el(`canvas.overlay.${name}`, { width: innerWidth, height: innerHeight, ariaHidden: "true" });
  document.body.append(canvas);
  return canvas;
};

const isVisible = ({ width, top, bottom }) => width > 0 && bottom >= 0 && top <= innerHeight;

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

/** A program that fills the canvas with the portal, or null if WebGL is missing or refuses the shaders. */
const portalProgram = (gl) => {
  if (!gl) return null;
  const program = gl.createProgram();
  [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]].forEach(([type, source]) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  });
  gl.linkProgram(program);
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  console.warn("Portal shader:", gl.getProgramInfoLog(program));
  return null;
};

/** Opens a portal in the middle of the screen. Returns null if it cannot or should not be drawn. */
export const openPortal = (hex) => {
  if (calm.matches) return null;
  const canvas = overlayCanvas("portal");
  const gl = canvas.getContext("webgl", { premultipliedAlpha: true });
  const program = portalProgram(gl);
  if (!program) {
    canvas.remove();
    return null;
  }
  const uniform = (name) => gl.getUniformLocation(program, name);
  const corner = gl.getAttribLocation(program, "at");
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
  gl.uniform2f(uniform("size"), canvas.width, canvas.height);
  gl.uniform3f(uniform("tint"), ...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255));
  const time = uniform("time");
  const open = uniform("open");

  const started = performance.now();
  let closing = started + 4000; // in case nobody closes it
  const frame = (now) => {
    const age = Math.max(0, (now - started) / 550);
    const grow = age < 1 ? 1 + 2.4 * (age - 1) ** 3 + 1.4 * (age - 1) ** 2 : 1; // overshoots a little
    const shrink = Math.max(0, 1 - Math.max(0, now - closing) / 450) ** 2;
    if (!shrink) {
      canvas.remove();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      return;
    }
    gl.uniform1f(time, (now - started) / 1000);
    gl.uniform1f(open, Math.max(0, grow) * shrink);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  return {
    /** Move behind the page, so that cards can come out of it. */
    behind: () => canvas.classList.add("behind"),
    close: (delay = 0) => { closing = Math.min(closing, performance.now() + delay); },
  };
};

/** Bring cards in: out of the portal, or rising into place. */
export const arrive = (cards, fromPortal) => {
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
};

// ---- Timeline strands ----

/** The path of strand k: from the first step, through one lane per gap, to the verdict. */
const strandPath = (k, count, gaps) => {
  const lane = (place) => (count > 1 ? 10 + (80 * place) / (count - 1) : 50);
  // Every other gap has a different order, so that the strands cross.
  const crossed = (gap) => (count % 2 ? (k * 2 + gap + 2) % count : count - 1 - k);
  const middles = Array.from({ length: gaps }, (_, gap) => [((gap + 0.5) / gaps) * 1000, lane(gap % 2 ? crossed(gap) : k)]);
  const points = [[0, 50], ...middles, [1000, 50]];
  const curves = points.slice(1).map(([x, y], i) => {
    const [fromX, fromY] = points[i];
    const middle = (fromX + x) / 2;
    return `C${middle} ${fromY} ${middle} ${y} ${x} ${y}`;
  });
  return `M0 50${curves.join("")}`;
};

/**
 * The session's progress as strands between the steps. With several colors the strands branch out of
 * the first step, cross over between the rounds and merge at the verdict. With one it is a plain line.
 */
export const createStrands = (colors, gaps) => {
  const drawLines = () => colors.map((stroke, k) =>
    svg("path", { d: strandPath(k, colors.length, gaps), stroke, "vector-effect": "non-scaling-stroke" }));
  const layer = (name, lines) =>
    el(`div.strands.${name}`, null, svg("svg", { viewBox: "0 0 1000 100", preserveAspectRatio: "none" }, ...lines));
  const [dimLines, litLines] = [drawLines(), drawLines()];
  const lit = layer("lit", litLines);
  const progress = (part) => lit.style.setProperty("--done", `${Math.min(1, part) * 100}%`);
  progress(0);
  return {
    nodes: [layer("dim", dimLines), lit],
    progress,
    prune: (k) => [dimLines[k], litLines[k]].forEach((line) => line.classList.add("pruned")),
  };
};

// ---- Pruning ----

const newSpark = (box, y) => ({
  x: box.x + Math.random() * box.width, y, life: 1, size: 1 + Math.random() * 3.5,
  dx: (Math.random() - 0.5) * 70, dy: -30 - Math.random() * 130,
});
const moveSpark = (spark, now, step) => ({
  ...spark,
  life: spark.life - step * 1.5,
  x: spark.x + (spark.dx + Math.sin(now / 90 + spark.size * 9) * 30) * step,
  y: spark.y + spark.dy * step,
});

const drawFire = (ink, box, y) => {
  const fire = ink.createLinearGradient(0, y - 14, 0, y + 8);
  fire.addColorStop(0, "rgba(255, 120, 20, 0)");
  fire.addColorStop(0.7, "rgba(255, 170, 60, .95)");
  fire.addColorStop(1, "rgba(255, 90, 0, 0)");
  ink.fillStyle = fire;
  ink.fillRect(box.x, y - 14, box.width, 22);
};
const drawSpark = (ink, { x, y, size, life }) => {
  ink.fillStyle = `hsla(${18 + life * 28}, 100%, ${45 + life * 25}%, ${life})`;
  ink.fillRect(x, y, size, size);
};

/** Burn an element away from the bottom up, then call done(), which should show what is left. */
export const prune = async (node, done) => {
  const box = node.getBoundingClientRect();
  if (calm.matches || !isVisible(box)) {
    done();
    return;
  }
  const canvas = overlayCanvas("embers");
  const ink = canvas.getContext("2d");
  const burn = 850;
  const started = performance.now();
  const frame = (before, sparks) => (now) => {
    const part = (now - started) / burn;
    const burning = part < 1;
    const y = box.bottom - box.height * part;
    const born = burning ? Array.from({ length: Math.ceil(box.width / 40) }, () => newSpark(box, y)) : [];
    const step = Math.min(50, now - before) / 1000;
    const alive = [...sparks, ...born].map((spark) => moveSpark(spark, now, step)).filter(({ life }) => life > 0);
    ink.clearRect(0, 0, canvas.width, canvas.height);
    if (burning) drawFire(ink, box, y);
    alive.forEach((spark) => drawSpark(ink, spark));
    if (burning || alive.length) requestAnimationFrame(frame(now, alive));
    else canvas.remove();
  };
  requestAnimationFrame(frame(started, []));
  await node.animate([{ clipPath: "inset(0 0 0 0)" }, { clipPath: "inset(0 0 100% 0)" }], { duration: burn }).finished.catch(() => {});
  done();
  node.animate([{ opacity: 0 }, { opacity: 1 }], 350);
};

// ---- Verdict ----

/** Dim the page and stamp the chair's seal onto the verdict card. */
export const stamp = async (card, seal) => {
  if (calm.matches || !isVisible(card.getBoundingClientRect())) return;
  const dimmer = el("div.overlay.dimmer");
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
};
