import { Chamber } from "./chamber.js";
import { arrive, calm, openPortal, prune, stamp, Strands } from "./effects.js";
import { badge } from "./emblems.js";

const main = document.querySelector("#main");
const historyNav = document.querySelector("#history");
const historyToggle = document.querySelector("#history-toggle");
const statusLine = document.querySelector("#status");

let setup = { councils: [], errors: [], setup_error: null, notice: null };
let source = null; // the open event stream, if any
let visit = 0; // goes up on every page change, so late answers for an old page are ignored
let draft = null; // {council, question} from "Ask again"
let fresh = null; // {id, portal} of the session that was just started here, so its entrance plays once

// ---- Small helpers ----

/** el("p.quiet", {title: "x"}, child, "text") */
function el(spec, props, ...children) {
  const [tag, ...classes] = spec.split(".");
  const node = document.createElement(tag);
  if (classes.length) node.className = classes.join(" ");
  for (const [key, value] of Object.entries(props ?? {})) {
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}

async function api(path, options) {
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error("The server is not answering. Is the container still running?");
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(typeof body.detail === "string" ? body.detail : `The server answered with error ${response.status}.`);
  }
  return response.status === 204 ? null : response.json();
}

const label = (key) => key.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
function remember(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}
function remembered(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

const FONTS = {
  sans: "system-ui, sans-serif",
  serif: '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, "DejaVu Serif", serif',
  mono: 'ui-monospace, "JetBrains Mono", "Cascadia Code", Menlo, "DejaVu Sans Mono", monospace',
};
function applyTheme(theme) {
  const style = document.documentElement.style;
  for (const name of ["--accent", "--base", "--voice"]) style.removeProperty(name);
  if (!theme) return;
  style.setProperty("--accent", theme.accent);
  style.setProperty("--base", theme.base);
  style.setProperty("--voice", FONTS[theme.font]);
}

// ---- Markdown, built from text nodes only so that model output can never become HTML ----

function inline(text) {
  return text.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`)/).map((part) => {
    if (/^\*\*.+\*\*$/.test(part)) return el("strong", null, part.slice(2, -2));
    if (/^\*.+\*$/.test(part)) return el("em", null, part.slice(1, -1));
    if (/^`.+`$/.test(part)) return el("code", null, part.slice(1, -1));
    return part;
  });
}

function markdown(text) {
  const blocks = [];
  let list = null;
  let paragraph = null;
  let code = null;
  for (const line of text.split("\n")) {
    if (line.trimStart().startsWith("```")) {
      if (code) code = null;
      else blocks.push(el("pre", null, (code = el("code"))));
      list = paragraph = null;
      continue;
    }
    if (code) { code.append(line + "\n"); continue; }
    const heading = line.match(/^\s*#+\s*(.+)$/);
    const item = line.match(/^\s*(?:([-*+])|\d+[.)])\s+(.+)$/);
    if (heading) {
      blocks.push(el("h4", null, label(heading[1].replace(/[*:]/g, "").trim())));
      list = paragraph = null;
    } else if (item) {
      const tag = item[1] ? "ul" : "ol";
      if (list?.localName !== tag) blocks.push((list = el(tag)));
      list.append(el("li", null, inline(item[2])));
      paragraph = null;
    } else if (!line.trim()) {
      list = paragraph = null;
    } else {
      if (paragraph) paragraph.append(" ");
      else blocks.push((paragraph = el("p")));
      paragraph.append(...inline(line.trim()));
      list = null;
    }
  }
  return blocks;
}

/** The same split as split_short in app/prompts.py, for text that is still arriving. Vote lines are left out. */
function splitReply(text) {
  const clean = text.replace(/^\W*vote\b.*$/gim, "").trimEnd();
  const found = clean.match(/^\W*short\W*:\W*([^\n]*)\n?\s*([\s\S]*)$/i);
  return found ? { short: found[1].replace(/[\s*_"]+$/, ""), full: found[2] } : { short: "", full: clean };
}

function firstSentence(text) {
  const plain = text.replace(/[*_`#]/g, "").trim();
  const sentence = plain.match(/^[^\n]+?[.!?](?=\s|$)/)?.[0] ?? plain.split("\n")[0];
  return sentence.length > 140 ? `${sentence.slice(0, 137).trimEnd()}...` : sentence;
}

// ---- History ----

async function showHistory() {
  let rows;
  try {
    rows = await api("/api/sessions");
  } catch {
    return; // the main column already reports a dead server
  }
  const today = new Date().toDateString();
  historyNav.replaceChildren(
    ...rows.map((row) => {
      const date = new Date(row.created_at);
      const when = date.toDateString() === today
        ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        : date.toLocaleDateString([], { day: "numeric", month: "short" });
      const state = row.status === "done" ? "" : `, ${row.status}`;
      const link = el("a", { href: `#/session/${row.id}` },
        el("span.question", null, row.question), el("small", null, `${row.council_name}, ${when}${state}`));
      if (location.hash === `#/session/${row.id}`) link.setAttribute("aria-current", "page");
      return link;
    }),
    ...(rows.length ? [] : [el("p", null, "Your past sessions will be listed here.")]),
  );
}

historyToggle.addEventListener("click", () => {
  historyToggle.setAttribute("aria-expanded", historyNav.classList.toggle("open"));
});

// ---- Ask page ----

function notices() {
  return [
    setup.notice && el("p.notice", null, setup.notice),
    setup.setup_error && el("p.notice.bad", null, `Not ready to ask yet. ${setup.setup_error} Then restart the container.`),
    ...setup.errors.map((e) => el("p.notice.bad", null, `Council file skipped.\n${e}`)),
  ].filter(Boolean);
}

async function askPage(current) {
  document.title = "Council";
  try {
    setup = await api("/api/councils");
  } catch (error) {
    if (current === visit) main.replaceChildren(el("p.notice.bad", null, error.message));
    return;
  }
  if (current !== visit) return;
  const { councils } = setup;
  if (!councils.length) {
    applyTheme(null);
    main.replaceChildren(...notices(), el("p.notice", null, "No councils found. Add a YAML file to the councils folder and reload."));
    return;
  }
  const wanted = draft?.council ?? remembered("council");
  let chosen = councils.find((c) => c.slug === wanted) ?? councils[0];

  const question = el("textarea", {
    id: "question", required: true, maxLength: 20000, value: draft?.question ?? "",
    placeholder: "Should I rewrite my workout app from scratch?",
    onkeydown: (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); form.requestSubmit(); } },
  });
  draft = null;
  const size = el("span.quiet");
  const button = el("button.primary", { type: "submit", disabled: Boolean(setup.setup_error) }, "Convene");
  const problem = el("p.failed-reply", { role: "alert" });

  const choose = (council) => {
    chosen = council;
    applyTheme(council.theme);
    size.textContent = `${council.members.length} members, ${council.calls} model calls`;
  };
  const cards = councils.map((council) => {
    const card = el("label.council", null,
      el("input", { type: "radio", name: "council", checked: council === chosen, onchange: () => choose(council) }),
      el("span.council-name", null, council.name),
      el("span", null, council.about),
      el("span.badges", null, council.members.map(badge)),
      el("span.who", null, `${council.members.map((m) => m.name).join(", ")}. Chair: ${council.chair.name}.`));
    card.style.setProperty("--card-accent", council.theme.accent);
    card.querySelector(".council-name").style.fontFamily = FONTS[council.theme.font];
    return card;
  });

  const form = el("form.ask", {
    onsubmit: async (e) => {
      e.preventDefault();
      if (!question.value.trim()) { question.focus(); return; }
      button.disabled = true;
      problem.textContent = "";
      const portal = chosen.theme.scene === "portal" ? openPortal(chosen.theme.accent) : null;
      try {
        const { id } = await api("/api/sessions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ council: chosen.slug, question: question.value }),
        });
        remember("council", chosen.slug);
        fresh = { id: String(id), portal };
        location.hash = `#/session/${id}`;
      } catch (error) {
        portal?.close();
        problem.textContent = error.message;
        button.disabled = false;
      }
    },
  },
    ...notices(),
    el("h1", null, "What should the council decide?"),
    el("fieldset", null, el("legend.hidden-text", null, "Council"), ...cards),
    el("label.hidden-text", { htmlFor: "question" }, "Your question"),
    question,
    el("div.ask-end", null, size, button),
    problem);

  main.replaceChildren(form);
  choose(chosen);
  question.focus();
}

// ---- Session page ----

/** Draws one session. Live sessions feed it events; saved ones are replayed through the same events. */
class SessionView {
  constructor(saved) {
    this.saved = saved;
    this.members = saved.council_info?.members
      ?? [...new Set(saved.messages.map((m) => m.speaker))].map((name) => ({ name }));
    this.chair = saved.council_info?.chair ?? { name: "The chair" };
    // Members often shorten names, so "Prime" counts as Rick Prime if nobody else has that word in their name.
    const words = (person) => person.name.split(" ").filter((word) => /^\p{Lu}/u.test(word));
    const everyone = [...this.members, this.chair].flatMap(words);
    for (const member of this.members) {
      const own = words(member).filter((word) => everyone.filter((w) => w === word).length === 1);
      member.aliases = own.length ? own : [member.name];
    }
    this.replaying = false;
    this.rounds = saved.council_info?.rebuttals ?? Math.max(0, ...saved.messages.map((m) => m.round));
    this.cards = new Map();
    this.replies = []; // finished member messages
    this.fields = [];
    this.rawVerdict = "";

    this.stopButton = el("button", { type: "button", onclick: () => this.stop() }, "Stop");
    this.copyButton = el("button", { type: "button", onclick: () => this.copy() }, "Copy as Markdown");
    this.againButton = el("button", {
      type: "button",
      onclick: () => { draft = { council: saved.council, question: saved.question }; location.hash = "#/"; },
    }, "Ask again");
    this.steps = ["Answers", ...Array.from({ length: this.rounds }, (_, i) => (this.rounds > 1 ? `Rebuttal ${i + 1}` : "Rebuttals")), "Verdict"]
      .map((text) => el("li", null, text));
    this.problem = el("p.notice.bad", { hidden: true, role: "alert" });
    // "pending" hides these two in the chamber until the ruling is complete: the chair speaks there first
    this.verdict = el("section.verdict.pending", { hidden: true, ariaLabel: "Verdict" });
    this.votes = el("section.votes.pending", { hidden: true });
    this.chamber = new Chamber(this.members, this.chair, (name) => this.choose(name));
    this.grid = el("div.members", null, this.members.map((member) => this.card(member)));
    this.openAll = el("button.small", { type: "button", onclick: () => this.toggleAll() }, "Open all replies");
    this.viewButtons = ["chamber", "cards"].map((view) =>
      el("button.small", { type: "button", onclick: () => { remember("view", view); this.setView(view); } }, label(view)));
    this.hint = el("p.hint.quiet", null, "Select a member to read their full reply.");
    this.debate = el("details.debate", { open: true }, el("summary", null, "The debate"),
      el("div.tools", null, this.openAll, el("div.switch", { role: "group", ariaLabel: "View" }, this.viewButtons)),
      this.chamber.node, this.hint, this.grid);
    this.branching = saved.council_info?.theme.scene === "branches";
    const accent = saved.council_info?.theme.accent ?? "#8ab4f8";
    this.strands = new Strands(this.branching ? this.members.map((m) => m.color ?? accent) : [accent], this.steps.length - 1);
    this.steps.forEach((step, i) => step.style.setProperty("--at", `${(i / (this.steps.length - 1)) * 100}%`));

    main.replaceChildren(
      ...(setup.notice ? [el("p.notice", null, setup.notice)] : []),
      el("div.top", null,
        el("div", null, el("p", null, saved.council_name), el("h1", null, saved.question)),
        el("div.actions", null, this.stopButton, this.copyButton, this.againButton)),
      el(`div.timeline${this.branching ? ".branching" : ""}`, null, this.strands.nodes, el("ol", null, this.steps)),
      this.problem, this.verdict, this.votes, this.debate);
    this.setRunning(true);
    this.setView(remembered("view") === "cards" ? "cards" : "chamber");
  }

  setView(view) {
    main.dataset.view = view;
    this.viewButtons.forEach((button, i) => button.setAttribute("aria-pressed", String((i === 0) === (view === "chamber"))));
    this.chamber.draw();
  }

  get inChamber() {
    return main.dataset.view === "chamber";
  }

  /** Show one member's card under the chamber. Choosing the same seat again closes it. */
  choose(name) {
    const chosen = this.chamber.chosen === name ? null : name;
    this.chamber.choose(chosen);
    for (const [other, card] of this.cards) card.node.classList.toggle("chosen", other === chosen);
    this.hint.hidden = Boolean(chosen);
    if (!chosen) return;
    const { node, reply } = this.cards.get(chosen);
    if (reply) reply.open = true;
    node.scrollIntoView({ block: "nearest", behavior: calm.matches ? "auto" : "smooth" });
  }

  setShort(card, text, quiet) {
    card.short.textContent = text;
    card.short.classList.toggle("quiet", quiet);
    this.chamber.say(card.member.name, text, quiet);
  }

  /** In a rebuttal, draw a line to the first member it names. */
  findTarget(card, text) {
    if (!card.round || card.target) return;
    const words = text.split(/[^\p{L}\p{N}-]+/u);
    const first = (m) => Math.min(...m.aliases.map((alias) => words.indexOf(alias)).filter((i) => i >= 0));
    const [target] = this.members.filter((m) => m !== card.member && first(m) < Infinity).sort((a, b) => first(a) - first(b));
    if (!target) return;
    card.target = target.name;
    this.chamber.link(card.member.name, card.target, "argue");
  }

  card(member) {
    const node = el("article.member", null,
      el("header", null, badge(member), el("div", null, el("h3", null, member.name), member.goal && el("p", null, member.goal))));
    if (member.color) node.style.setProperty("--own", member.color);
    this.cards.set(member.name, { member, node, text: "", busy: false });
    return node;
  }

  toggleAll() {
    const replies = [...this.grid.querySelectorAll("details")];
    const open = replies.some((r) => !r.open);
    for (const reply of replies) reply.open = open;
    this.openAll.textContent = open ? "Close all replies" : "Open all replies";
  }

  setRunning(running) {
    this.running = running;
    this.stopButton.hidden = !running;
    this.copyButton.hidden = this.againButton.hidden = running;
    for (const step of this.steps) step.classList.toggle("running", running);
  }

  /** The lit part of the timeline: whole steps, plus the share of members who have finished this one. */
  setProgress() {
    const cards = [...this.cards.values()];
    const share = cards.filter((c) => c.round === this.step && !c.busy).length / cards.length;
    this.strands.progress((this.step + (this.step < this.steps.length - 1 ? share * 0.9 : 0)) / (this.steps.length - 1));
  }

  setStep(index) {
    this.step = index;
    this.steps.forEach((step, i) => {
      step.classList.toggle("past", i < index);
      step.classList.toggle("now", i === index);
      if (i === index) step.setAttribute("aria-current", "step");
      else step.removeAttribute("aria-current");
    });
  }

  /** Models send many small pieces, so draw at most once per frame. */
  draw(body, read, writing) {
    if (body.pending) return;
    body.pending = requestAnimationFrame(() => {
      body.pending = null;
      body.replaceChildren(...markdown(read()));
      body.classList.toggle("writing", writing());
    });
  }

  /** While a member talks, the card shows their one-line position and the last few lines of the reply. */
  drawReply(card) {
    const { short, full } = splitReply(card.text);
    this.setShort(card, short || "Thinking", true);
    this.findTarget(card, `${short} ${full}`);
    card.ticker.firstChild.textContent = full.slice(-400).replace(/[*`#]/g, "");
    this.draw(card.body, () => splitReply(card.text).full, () => card.busy);
  }

  handle(event) {
    const card = this.cards.get(event.speaker);
    if (event.type === "phase") this.phase(event);
    else if (event.type === "delta") {
      if (card) {
        card.node.classList.add("speaking");
        this.chamber.speaking(event.speaker, true);
        card.text += event.text;
        this.drawReply(card);
      } else {
        this.rawVerdict += event.text;
        this.draw(this.verdictBody, () => this.rawVerdict, () => this.running);
        this.chamber.chairSays(this.rawVerdict.replace(/^#.*$/gm, "").replace(/[*`]/g, "").trim().slice(-130), true);
      }
    } else if (event.type === "retry") {
      if (card) { card.text = ""; this.drawReply(card); }
      else { this.rawVerdict = ""; this.draw(this.verdictBody, () => "", () => this.running); }
    } else if (event.type === "message") this.message(event, card);
    else if (event.type === "verdict") this.showVerdict(event);
    else if (event.type === "done") this.done(event);
  }

  phase({ phase, round, speakers }) {
    this.setStep(phase === "verdict" ? this.steps.length - 1 : round);
    if (phase === "verdict") {
      this.showVotes();
      if (!this.inChamber) this.debate.open = false;
      this.chamber.chairSays("Reading the debate", true);
      this.verdictBody = el("div.prose", null, el("p.quiet", null, "Reading the debate"));
      this.setProgress();
      this.verdict.replaceChildren(el("h2", null, `${this.chair.name} is ruling`), this.verdictBody);
      this.verdict.hidden = false;
      statusLine.textContent = `${this.chair.name} is ruling.`;
      return;
    }
    const title = round ? (this.rounds > 1 ? `Rebuttal ${round}` : "Rebuttal") : "First answer";
    statusLine.textContent = round ? `Rebuttal round ${round}.` : "The members are answering.";
    this.chamber.clear();
    for (const name of speakers) {
      const card = this.cards.get(name);
      card.round = round;
      card.target = null;
      card.text = "";
      card.busy = true;
      card.body = el("div.prose");
      card.short = el("span.short.quiet", null, "Thinking");
      card.ticker = el("div.ticker", { ariaHidden: "true" }, el("p"));
      card.reply = el("details", null, el("summary", null, el("span.round", null, title), card.short), card.body);
      card.node.querySelector("header").after(card.reply, card.ticker); // newest round on top
      card.reply.open = this.chamber.chosen === name;
      this.chamber.say(name, "Thinking", true);
    }
    this.setProgress();
  }

  message(event, card) {
    this.replies.push(event);
    this.finish(card);
    this.setProgress();
    if (event.error) {
      this.pruneCard(card, "No reply", event.error);
      return;
    }
    this.setShort(card, event.short ?? firstSentence(event.content), false);
    this.findTarget(card, `${event.short ?? ""} ${event.content}`);
    card.body.replaceChildren(...markdown(event.content));
    const strongest = Object.keys(event.votes).find((name) => event.votes[name] === "strongest");
    if (strongest) card.reply.after(el("p.cast", null, `Voted for ${strongest}`));
  }

  finish(card) {
    card.busy = false;
    card.node.classList.remove("speaking");
    this.chamber.speaking(card.member.name, false);
    cancelAnimationFrame(card.body.pending);
    card.body.pending = null;
    card.body.classList.remove("writing");
  }

  pruneCard(card, short, detail) {
    const { node: seat } = this.chamber.seats.get(card.member.name);
    const settle = () => {
      card.ticker.remove();
      card.node.classList.add("pruned");
      seat.classList.add("pruned");
      this.setShort(card, short, true);
      if (detail) card.body.replaceChildren(el("p.failed-reply", null, detail));
      else card.body.replaceChildren(...markdown(splitReply(card.text).full || "Nothing was said yet."));
    };
    if (this.branching) this.strands.prune(this.members.indexOf(card.member));
    if (this.replaying) settle();
    else prune(this.inChamber ? seat : card.node, settle);
  }

  showVotes() {
    const received = new Map(); // member -> choice -> voters
    for (const { speaker, votes } of this.replies) {
      for (const [name, choice] of Object.entries(votes)) {
        if (!received.has(name)) received.set(name, {});
        (received.get(name)[choice] ??= []).push(speaker);
      }
    }
    if (!received.size) return;
    const choices = [...received.values()].some((r) => r.strongest) ? ["strongest"] : ["agree", "disagree"];
    const rows = [...received].sort(([, a], [, b]) => (b[choices[0]]?.length ?? 0) - (a[choices[0]]?.length ?? 0));
    this.votes.replaceChildren(
      el("h2", null, choices.length > 1 ? "Who agrees with whom" : "Votes for the strongest argument"),
      el("table", null,
        choices.length > 1 && el("thead", null, el("tr", null, el("th", null, "Member"), choices.map((c) => el("th", null, label(c))))),
        el("tbody", null, rows.map(([name, r]) => el("tr", null,
          el("th", { scope: "row" }, name),
          choices.map((c) => el("td", null, (r[c] ?? []).map((voter) =>
            el(`span.voter${c === "disagree" ? ".disagree" : ""}`, null, badge(this.cards.get(voter)?.member ?? { name: voter }), voter)))))))));
    this.votes.hidden = false;
    this.chamber.votes(received, !this.replaying);
  }

  showVerdict({ fields, raw }) {
    const stage = this.chamber.node.getBoundingClientRect();
    const watching = this.inChamber && !this.replaying && stage.top < innerHeight && stage.bottom > 0;
    this.verdict.classList.remove("pending");
    this.votes.classList.remove("pending");
    this.chamber.chairSays("", false);
    cancelAnimationFrame(this.verdictBody.pending);
    this.fields = fields;
    this.rawVerdict = raw;
    const heading = el("h2", null, `${this.chair.name} rules`);
    const seal = el("div.seal", null, badge(this.chair));
    if (!this.replaying) {
      queueMicrotask(() => { // once the card is filled in below
        if (watching) this.verdict.scrollIntoView({ block: "nearest" }); // it appears above the chamber
        stamp(this.verdict, seal);
      });
    }
    if (fields.every((f) => f.value === null)) {
      this.verdict.replaceChildren(seal, heading, el("div.prose", null, markdown(raw)));
      return;
    }
    const value = (f) => (f.value === null ? [el("p.quiet", null, "The chair left this out.")] : markdown(f.value));
    const [first, ...rest] = fields;
    const [headline, ...more] = value(first); // a chair who writes an essay gets only its opening in large type
    this.verdict.replaceChildren(...[
      seal, heading,
      el("div.headline.prose", null, headline),
      more.length > 0 && el("div.prose.more", null, more),
      el("dl.fields", null, rest.map((f) => {
        const known = f.percent != null;
        const text = known ? f.value.replace(/^\W*\d{1,3}(\.\d+)?\s*%?\W*/, "").replace(/^./, (c) => c.toUpperCase()) : f.value;
        return el("div", null, el("dt", null, label(f.key)),
          el("dd.prose", null, known && el("span.percent", null, `${f.percent}%`), known ? markdown(text) : value(f)));
      })),
    ].filter(Boolean));
  }

  done({ status, error }) {
    this.setRunning(false);
    for (const card of this.cards.values()) {
      if (!card.busy) continue;
      this.finish(card);
      this.pruneCard(card, "Stopped before finishing");
    }
    if (status === "done") {
      this.setStep(this.steps.length);
      statusLine.textContent = "The verdict is in.";
      document.title = `Verdict: ${this.saved.question.slice(0, 60)}`;
      return;
    }
    for (const card of this.cards.values()) {
      if (card.reply) continue;
      card.node.append(el("p.quiet", null, "No reply was saved."));
      this.chamber.say(card.member.name, "No reply was saved", true);
    }
    this.verdict.classList.remove("pending");
    this.votes.classList.remove("pending");
    this.chamber.chairSays("", false);
    if (!this.fields.length) {
      if (!this.rawVerdict) this.verdict.hidden = true;
      else {
        this.verdict.querySelector("h2").textContent = `${this.chair.name} was cut off`;
        this.verdictBody.classList.remove("writing");
      }
      this.debate.open = true;
    }
    this.problem.textContent = status === "failed" ? `This session failed: ${error}` : "This session was stopped. Finished replies are saved, half-written ones are not.";
    this.problem.hidden = false;
    statusLine.textContent = this.problem.textContent;
  }

  /** Turn a saved session into the events that would have produced it. */
  replay() {
    const { messages, verdict, verdict_raw: raw, status, error } = this.saved;
    this.replaying = true;
    for (const round of new Set(messages.map((m) => m.round))) {
      const said = messages.filter((m) => m.round === round);
      this.handle({ type: "phase", phase: round ? "rebuttals" : "answers", round, speakers: said.map((m) => m.speaker) });
      for (const m of said) this.handle({ type: "message", ...m });
    }
    if (verdict.length) {
      this.handle({ type: "phase", phase: "verdict" });
      this.handle({ type: "verdict", fields: verdict, raw });
    } else this.showVotes();
    this.handle({ type: "done", status, error });
  }

  async stop() {
    this.stopButton.disabled = true;
    try {
      await api(`/api/sessions/${this.saved.id}/stop`, { method: "POST" });
    } catch (error) {
      this.problem.textContent = error.message;
      this.problem.hidden = false;
      this.stopButton.disabled = false;
    }
  }

  async copy() {
    const parts = [`# ${this.saved.question}`, this.saved.council_name];
    if (this.fields.some((f) => f.value !== null)) {
      for (const f of this.fields) parts.push(`## ${label(f.key)}`, f.value ?? "(left out)");
    } else if (this.rawVerdict) parts.push("## Verdict", this.rawVerdict);
    let round = null;
    for (const m of this.replies.toSorted((a, b) => a.round - b.round)) {
      if (m.round !== round) parts.push(m.round ? `## Rebuttal round ${m.round}` : "## First answers");
      round = m.round;
      parts.push(`### ${m.speaker}`, ...(m.short ? [`**${m.short}**`] : []), m.content || `(no reply: ${m.error})`);
      const votes = Object.entries(m.votes).map(([name, choice]) => (choice === "strongest" ? name : `${name} (${choice})`));
      if (votes.length) parts.push(`Votes: ${votes.join(", ")}`);
    }
    let result = "Copied";
    try { await navigator.clipboard.writeText(parts.join("\n\n") + "\n"); } catch { result = "Copying was blocked"; }
    this.copyButton.textContent = result;
    setTimeout(() => { this.copyButton.textContent = "Copy as Markdown"; }, 1500);
  }
}

async function sessionPage(id, current) {
  let saved;
  try {
    saved = await api(`/api/sessions/${id}`);
  } catch (error) {
    if (current === visit) main.replaceChildren(el("p.notice.bad", null, error.message));
    return;
  }
  if (current !== visit) return;
  applyTheme(saved.council_info?.theme);
  document.title = saved.question.slice(0, 60);
  const view = new SessionView(saved);
  if (fresh?.id === id) {
    fresh.portal?.behind();
    fresh.portal?.close(900);
    arrive([...(view.inChamber ? view.chamber.seats : view.cards).values()].map((c) => c.node), Boolean(fresh.portal));
  }
  fresh = null;
  if (!saved.live) {
    if (saved.status === "running") {
      saved.status = "failed";
      saved.error = "it is running outside this page, for example from the command line. Reload when it has finished.";
    }
    view.replay();
    return;
  }
  source = new EventSource(`/api/sessions/${id}/events`);
  source.onmessage = ({ data }) => {
    const event = JSON.parse(data);
    view.handle(event);
    if (event.type === "done") { closeStream(); showHistory(); }
  };
  // The stream replays from the start on every connection, so a lost one means drawing the page again.
  source.onerror = () => {
    closeStream();
    setTimeout(() => { if (current === visit) route(); }, 1500);
  };
}

// ---- Navigation ----

function closeStream() {
  source?.close();
  source = null;
}

function route() {
  closeStream();
  visit += 1;
  historyNav.classList.remove("open");
  historyToggle.setAttribute("aria-expanded", "false");
  const id = location.hash.match(/^#\/session\/(\d+)$/)?.[1];
  if (id) sessionPage(id, visit);
  else askPage(visit);
  showHistory();
}

window.addEventListener("hashchange", () => { window.scrollTo(0, 0); route(); });
try { setup = await api("/api/councils"); } catch {} // the page that opens reports the problem
route();
