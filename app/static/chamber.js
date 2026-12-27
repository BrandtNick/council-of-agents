// The council chamber: members in a half circle around the chair, with lines between them.
import { calm } from "./effects.js";
import { badge, svg } from "./emblems.js";

function part(tag, className, ...children) {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...children);
  return node;
}

export class Chamber {
  /** choose(name) is called when someone selects a seat. */
  constructor(members, chair, choose) {
    this.lines = svg("svg", { class: "lines", "aria-hidden": "true" });
    this.floor = svg("svg", { class: "floor", viewBox: "0 0 200 100", preserveAspectRatio: "none", "aria-hidden": "true" },
      ...[96, 74, 50, 24].map((r) => svg("ellipse", { cx: 100, cy: 100, rx: r, ry: r, "vector-effect": "non-scaling-stroke" })));
    this.seats = new Map(members.map((member, i) => [member.name, this.seat(member, i, members.length, choose)]));
    this.chairText = part("p", "chair-text");
    this.chairSeat = part("div", "seat chair-seat", badge(chair), part("span", "seat-name", chair.name), this.chairText);
    if (chair.color) this.chairSeat.style.setProperty("--own", chair.color);
    this.node = part("div", `chamber${members.length > 6 ? " crowded" : ""}`,
      this.floor, this.lines, this.chairSeat, ...[...this.seats.values()].map((s) => s.node));
    this.links = []; // {from, to, kind: "argue" | "strongest" | "agree" | "disagree"}
    this.chosen = null;
    new ResizeObserver(() => this.draw()).observe(this.node);
  }

  seat(member, i, count, choose) {
    const short = part("span", "seat-short");
    const tally = part("span", "seat-tally");
    const node = part("button", "seat", badge(member), part("span", "seat-name", member.name), tally, short);
    node.type = "button";
    node.setAttribute("aria-pressed", "false");
    node.addEventListener("click", () => choose(member.name));
    const angle = Math.PI * (1 - (count > 1 ? i / (count - 1) : 0.5));
    node.style.setProperty("--cos", Math.cos(angle).toFixed(4));
    node.style.setProperty("--sin", Math.sin(angle).toFixed(4));
    if (member.color) node.style.setProperty("--own", member.color);
    return { member, node, short, tally };
  }

  say(name, text, quiet) {
    const seat = this.seats.get(name);
    seat.short.textContent = text;
    seat.short.classList.toggle("quiet", quiet);
  }

  speaking(name, on) {
    this.seats.get(name).node.classList.toggle("speaking", on);
  }

  chairSays(text, speaking) {
    this.chairText.textContent = text;
    this.chairSeat.classList.toggle("speaking", speaking);
  }

  choose(name) {
    this.chosen = name;
    for (const [other, { node }] of this.seats) node.setAttribute("aria-pressed", String(other === name));
    this.draw();
  }

  link(from, to, kind) {
    this.links.push({ from, to, kind });
    this.draw();
  }

  clear() {
    this.links = [];
    this.draw();
  }

  /** Middle of a badge, in pixels from the corner of the chamber. */
  spot(node) {
    const box = node.querySelector(".badge").getBoundingClientRect();
    const origin = this.node.getBoundingClientRect();
    return { x: box.x + box.width / 2 - origin.x, y: box.y + box.height / 2 - origin.y, r: box.width / 2 };
  }

  /** A curve between two seats that bends toward the chair and stops at the edge of each badge. */
  curve(from, to) {
    const [a, b, chair] = [this.seats.get(from).node, this.seats.get(to).node, this.chairSeat].map((n) => this.spot(n));
    const bend = { x: ((a.x + b.x) / 2) * 0.5 + chair.x * 0.5, y: ((a.y + b.y) / 2) * 0.5 + (chair.y - chair.r) * 0.5 };
    const edge = (p) => {
      const away = Math.hypot(bend.x - p.x, bend.y - p.y) || 1;
      return { x: p.x + ((bend.x - p.x) / away) * (p.r + 7), y: p.y + ((bend.y - p.y) / away) * (p.r + 7) };
    };
    return { start: edge(a), bend, end: edge(b) };
  }

  draw() {
    if (!this.node.offsetWidth) return; // not on screen
    this.lines.setAttribute("viewBox", `0 0 ${this.node.offsetWidth} ${this.node.offsetHeight}`);
    // Everyone agreeing and disagreeing at once is a tangle, so those show for the chosen member only.
    const shown = this.links.filter((l) => (this.chosen ? l.from === this.chosen : l.kind === "argue" || l.kind === "strongest"));
    this.lines.replaceChildren(...shown.map(({ from, to, kind }) => {
      const { start, bend, end } = this.curve(from, to);
      const angle = (Math.atan2(end.y - bend.y, end.x - bend.x) * 180) / Math.PI;
      const group = svg("g", { class: kind },
        svg("path", { class: "line", d: `M${start.x} ${start.y}Q${bend.x} ${bend.y} ${end.x} ${end.y}` }),
        svg("path", { class: "tip", d: "M0 0-9-5v10z", transform: `translate(${end.x} ${end.y}) rotate(${angle})` }));
      group.style.setProperty("--own", this.seats.get(from).member.color ?? "var(--accent)");
      return group;
    }));
  }

  /** Show the votes: received maps each member to {choice: [voters]}. With fly, badges travel to their pick. */
  votes(received, fly) {
    this.links = [];
    for (const [to, choices] of received) {
      for (const [kind, voters] of Object.entries(choices)) for (const from of voters) this.links.push({ from, to, kind });
      const count = (kind) => choices[kind]?.length ?? 0;
      const { tally } = this.seats.get(to);
      tally.textContent = choices.strongest
        ? `${count("strongest")} ${count("strongest") === 1 ? "vote" : "votes"}`
        : `${count("agree")} agree, ${count("disagree")} disagree`;
    }
    this.draw();
    if (!fly || calm.matches || !this.node.offsetWidth) return;
    this.links.filter((l) => l.kind !== "disagree").forEach(({ from, to }, i) => {
      const { start, bend, end } = this.curve(from, to);
      const flyer = badge(this.seats.get(from).member);
      flyer.classList.add("flyer");
      this.node.append(flyer);
      const steps = [0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => {
        const at = (axis) => (1 - t) ** 2 * start[axis] + 2 * t * (1 - t) * bend[axis] + t * t * end[axis];
        return { transform: `translate(${at("x")}px, ${at("y")}px) translate(-50%, -50%) scale(${1 - t * 0.4})`, opacity: t === 1 ? 0 : 1 };
      });
      flyer.animate(steps, { duration: 800, delay: 100 + i * 60, easing: "ease-in-out", fill: "both" })
        .finished.catch(() => {}).then(() => {
          flyer.remove();
          this.seats.get(to).node.querySelector(".badge").animate([{ scale: 1 }, { scale: 1.18 }, { scale: 1 }], 260);
        });
    });
  }
}
