// The council chamber: members in a half circle around the chair, with lines between them.
import { el, svg } from "./dom.js";
import { calm } from "./effects.js";
import { badge } from "./emblems.js";

const createSeat = (member, i, count, onclick) => {
  const angle = Math.PI * (1 - (count > 1 ? i / (count - 1) : 0.5));
  const vars = { "--cos": Math.cos(angle).toFixed(4), "--sin": Math.sin(angle).toFixed(4), "--own": member.color };
  const short = el("span.seat-short");
  const tally = el("span.seat-tally");
  const node = el("button.seat", { type: "button", "aria-pressed": "false", onclick, vars },
    badge(member), el("span.seat-name", null, member.name), tally, short);
  return { member, node, short, tally };
};

const createFloor = () =>
  svg("svg", { class: "floor", viewBox: "0 0 200 100", preserveAspectRatio: "none", "aria-hidden": "true" },
    ...[96, 74, 50, 24].map((r) => svg("ellipse", { cx: 100, cy: 100, rx: r, ry: r, "vector-effect": "non-scaling-stroke" })));

const tallyText = ({ strongest, agree = [], disagree = [] }) =>
  strongest
    ? `${strongest.length} ${strongest.length === 1 ? "vote" : "votes"}`
    : `${agree.length} agree, ${disagree.length} disagree`;

/** A point on a curve, t running from 0 to 1. */
const along = ({ start, bend, end }, t) => {
  const at = (axis) => (1 - t) ** 2 * start[axis] + 2 * t * (1 - t) * bend[axis] + t * t * end[axis];
  return { x: at("x"), y: at("y") };
};

const drawLine = ({ start, bend, end }, kind, color) => {
  const angle = (Math.atan2(end.y - bend.y, end.x - bend.x) * 180) / Math.PI;
  const group = svg("g", { class: kind },
    svg("path", { class: "line", d: `M${start.x} ${start.y}Q${bend.x} ${bend.y} ${end.x} ${end.y}` }),
    svg("path", { class: "tip", d: "M0 0-9-5v10z", transform: `translate(${end.x} ${end.y}) rotate(${angle})` }));
  group.style.setProperty("--own", color ?? "var(--accent)");
  return group;
};

/** choose(name) is called when someone selects a seat. */
export const createChamber = (members, chair, choose) => {
  const seats = new Map(members.map((member, i) =>
    [member.name, createSeat(member, i, members.length, () => choose(member.name))]));
  const lines = svg("svg", { class: "lines", "aria-hidden": "true" });
  const chairText = el("p.chair-text");
  const chairSeat = el("div.seat.chair-seat", { vars: { "--own": chair.color } },
    badge(chair), el("span.seat-name", null, chair.name), chairText);
  const node = el(`div.chamber${members.length > 6 ? ".crowded" : ""}`, null,
    createFloor(), lines, chairSeat, [...seats.values()].map((seat) => seat.node));

  let links = []; // {from, to, kind: "argue" | "strongest" | "agree" | "disagree"}
  let chosen = null;

  /** Middle of a badge, in pixels from the corner of the chamber. */
  const spot = (seat) => {
    const box = seat.querySelector(".badge").getBoundingClientRect();
    const origin = node.getBoundingClientRect();
    return { x: box.x + box.width / 2 - origin.x, y: box.y + box.height / 2 - origin.y, r: box.width / 2 };
  };

  /** A curve between two seats that bends toward the chair and stops at the edge of each badge. */
  const curve = ({ from, to }) => {
    const [a, b, middle] = [seats.get(from).node, seats.get(to).node, chairSeat].map(spot);
    const bend = { x: (a.x + b.x) / 4 + middle.x / 2, y: (a.y + b.y) / 4 + (middle.y - middle.r) / 2 };
    const edge = ({ x, y, r }) => {
      const away = Math.hypot(bend.x - x, bend.y - y) || 1;
      return { x: x + ((bend.x - x) / away) * (r + 7), y: y + ((bend.y - y) / away) * (r + 7) };
    };
    return { start: edge(a), bend, end: edge(b) };
  };

  // Everyone agreeing and disagreeing at once is a tangle, so those show for the chosen member only.
  const isShown = ({ from, kind }) => (chosen ? from === chosen : kind === "argue" || kind === "strongest");

  const draw = () => {
    if (!node.offsetWidth) return; // not on screen
    lines.setAttribute("viewBox", `0 0 ${node.offsetWidth} ${node.offsetHeight}`);
    lines.replaceChildren(...links.filter(isShown).map((link) =>
      drawLine(curve(link), link.kind, seats.get(link.from).member.color)));
  };
  const setLinks = (next) => {
    links = next;
    draw();
  };

  /** Send a badge along a line to the member it supports. */
  const fly = async (link, i) => {
    const path = curve(link);
    const flyer = badge(seats.get(link.from).member);
    flyer.classList.add("flyer");
    node.append(flyer);
    const steps = [0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => {
      const { x, y } = along(path, t);
      return { transform: `translate(${x}px, ${y}px) translate(-50%, -50%) scale(${1 - t * 0.4})`, opacity: t === 1 ? 0 : 1 };
    });
    const timing = { duration: 800, delay: 100 + i * 60, easing: "ease-in-out", fill: "both" };
    await flyer.animate(steps, timing).finished.catch(() => {});
    flyer.remove();
    seats.get(link.to).node.querySelector(".badge").animate([{ scale: 1 }, { scale: 1.18 }, { scale: 1 }], 260);
  };

  new ResizeObserver(draw).observe(node);

  return {
    node,
    draw,
    chosen: () => chosen,
    seatNode: (name) => seats.get(name).node,
    say: (name, text, quiet) => {
      const { short } = seats.get(name);
      short.textContent = text;
      short.classList.toggle("quiet", quiet);
    },
    speaking: (name, on) => seats.get(name).node.classList.toggle("speaking", on),
    chairSays: (text, speaking) => {
      chairText.textContent = text;
      chairSeat.classList.toggle("speaking", speaking);
    },
    choose: (name) => {
      chosen = name;
      seats.forEach((seat, other) => seat.node.setAttribute("aria-pressed", String(other === name)));
      draw();
    },
    link: (from, to, kind) => setLinks([...links, { from, to, kind }]),
    clear: () => setLinks([]),
    /** Show the votes: received lists [member, {choice: [voters]}]. When animated, badges travel to their pick. */
    votes: (received, animated) => {
      received.forEach(([name, choices]) => { seats.get(name).tally.textContent = tallyText(choices); });
      setLinks(received.flatMap(([to, choices]) =>
        Object.entries(choices).flatMap(([kind, voters]) => voters.map((from) => ({ from, to, kind })))));
      if (animated && !calm.matches && node.offsetWidth) links.filter(({ kind }) => kind !== "disagree").forEach(fly);
    },
  };
};
