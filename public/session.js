// The page of one session. Live sessions send it events; saved ones are replayed through the same events.
import {api} from "./api.js";
import {createChamber} from "./chamber.js";
import {applyTheme, el, remember, remembered} from "./dom.js";
import {arrive, calm, createStrands, prune, stamp} from "./effects.js";
import {badge} from "./emblems.js";
import {splitReply, withoutVotes} from "./reply.js";
import {capitalize, firstSentence, label, markdown, namePatterns} from "./text.js";

const main = document.querySelector("#main");
const statusLine = document.querySelector("#status");

// ---- Pure helpers ----

/** Turn a saved session into the events that would have produced it. */
const savedEvents = ({ messages, verdict, verdict_raw: raw, status, error }) => [
  ...[...new Set(messages.map(({ round }) => round))].flatMap((round) => {
    const said = messages.filter((message) => message.round === round);
    return [
      { type: "phase", phase: round ? "rebuttals" : "answers", round, speakers: said.map(({ speaker }) => speaker) },
      ...said.map((message) => ({ type: "message", ...message })),
    ];
  }),
  ...(verdict.length ? [{ type: "phase", phase: "verdict" }, { type: "verdict", fields: verdict, raw }] : []),
  { type: "done", status, error },
];

/** Who voted for whom, as [member, {choice: [voters]}] with the most supported member first. */
const receivedVotes = (replies) => {
  const cast = replies.flatMap(({ speaker, votes }) =>
    Object.entries(votes).map(([member, choice]) => ({ member, choice, voter: speaker })));
  const support = ([, { strongest, agree }]) => (strongest ?? agree ?? []).length;
  return Object.entries(Object.groupBy(cast, ({ member }) => member))
    .map(([member, votes]) => [member, Object.fromEntries(
      Object.entries(Object.groupBy(votes, ({ choice }) => choice)).map(([choice, group]) => [choice, group.map(({ voter }) => voter)]))])
    .sort((a, b) => support(b) - support(a));
};

const replyMarkdown = ({ speaker, short, content, error, votes }) => {
  const cast = Object.entries(votes).map(([name, choice]) => (choice === "strongest" ? name : `${name} (${choice})`));
  return [
    `### ${speaker}`,
    short && `**${short}**`,
    content || `(no reply: ${error})`,
    cast.length && `Votes: ${cast.join(", ")}`,
  ].filter(Boolean);
};

const sessionMarkdown = ({ question, council_name: council }, fields, rawVerdict, replies) => {
  const ruling = fields.some(({ value }) => value !== null)
    ? fields.flatMap(({ key, value }) => [`## ${label(key)}`, value ?? "(left out)"])
    : rawVerdict ? ["## Verdict", rawVerdict] : [];
  const rounds = [...new Set(replies.map(({ round }) => round))].sort((a, b) => a - b).flatMap((round) => [
    round ? `## Rebuttal round ${round}` : "## First answers",
    ...replies.filter((reply) => reply.round === round).flatMap(replyMarkdown),
  ]);
  return `${[`# ${question}`, council, ...ruling, ...rounds].join("\n\n")}\n`;
};

// ---- Parts of the page ----

const fieldValue = ({ value }) => (value === null ? [el("p.quiet", null, "The chair left this out.")] : markdown(value));

const verdictField = (field) => {
  const known = field.percent != null;
  const reason = known && capitalize(field.value.replace(/^\W*\d{1,3}(\.\d+)?\s*%?[^\p{L}\p{N}]*/u, ""));
  return el("div", null,
    el("dt", null, label(field.key)),
    el("dd.prose", null, known && el("span.percent", null, `${field.percent}%`), known ? markdown(reason) : fieldValue(field)));
};

const verdictBody = (fields, raw) => {
  if (fields.every(({ value }) => value === null)) return [el("div.prose", null, markdown(raw))];
  const [first, ...rest] = fields;
  const [headline, ...more] = fieldValue(first); // a chair who writes an essay gets only its opening in large type
  return [
    el("div.headline.prose", null, headline),
    more.length > 0 && el("div.prose.more", null, more),
    el("dl.fields", null, rest.map(verdictField)),
  ].filter(Boolean);
};

const votesTable = (received, personFor) => {
  const choices = received.some(([, votes]) => votes.strongest) ? ["strongest"] : ["agree", "disagree"];
  const voter = (name, choice) =>
    el(`span.voter${choice === "disagree" ? ".disagree" : ""}`, null, badge(personFor(name)), name);
  return [
    el("h2", null, choices.length > 1 ? "Who agrees with whom" : "Votes for the strongest argument"),
    el("table", null,
      choices.length > 1 && el("thead", null, el("tr", null, el("th", null, "Member"), choices.map((choice) => el("th", null, label(choice))))),
      el("tbody", null, received.map(([name, votes]) => el("tr", null,
        el("th", { scope: "row" }, name),
        choices.map((choice) => el("td", null, (votes[choice] ?? []).map((from) => voter(from, choice)))))))),
  ];
};

/** Models send many small pieces, so draw at most once per frame. */
const drawSoon = (body, read, writing) => {
  if (body.pending) return;
  body.pending = requestAnimationFrame(() => {
    body.pending = null;
    body.replaceChildren(...markdown(read()));
    body.classList.toggle("writing", writing());
  });
};
const stopDrawing = (body) => {
  cancelAnimationFrame(body.pending);
  body.pending = null;
  body.classList.remove("writing");
};

const memberCard = (member) => ({
  member, text: "", busy: false, round: null, target: null, reply: null,
  node: el("article.member", { vars: { "--own": member.color } },
    el("header", null, badge(member), el("div", null, el("h3", null, member.name), member.goal && el("p", null, member.goal)))),
});

// ---- The session ----

/** Draws the session into the page. again() is called when the user wants to ask the same question again. */
const createSession = (saved, { notice, again }) => {
  const info = saved.council_info;
  const members = info?.members ?? [...new Set(saved.messages.map(({ speaker }) => speaker))].map((name) => ({ name }));
  const chair = info?.chair ?? { name: "The chair" };
  const rounds = info?.rebuttals ?? Math.max(0, ...saved.messages.map(({ round }) => round));
  const branching = info?.theme.scene === "branches";
  const accent = info?.theme.accent ?? "#8ab4f8";
  const patterns = namePatterns(members, chair);
  const cards = new Map(members.map((member) => [member.name, memberCard(member)]));

  const replies = []; // finished member messages
  let fields = [];
  let rawVerdict = "";
  let ruling = null; // where the chair's words appear while they arrive
  let running = true;
  let replaying = false;
  let step = 0;

  // -- What is on the page --

  const actionButton = (text, onclick, spec = "button") => el(spec, { type: "button", onclick }, text);
  const stopButton = actionButton("Stop", () => stop());
  const copyButton = actionButton("Copy as Markdown", () => copy());
  const againButton = actionButton("Ask again", again);
  const openAllButton = actionButton("Open all replies", () => toggleAll(), "button.small");
  const viewButtons = ["chamber", "cards"].map((view) =>
    actionButton(label(view), () => { remember("view", view); setView(view); }, "button.small"));

  const rebuttalNames = Array.from({ length: rounds }, (_, i) => (rounds > 1 ? `Rebuttal ${i + 1}` : "Rebuttals"));
  const stepNames = ["Answers", ...rebuttalNames, "Verdict"];
  const lastStep = stepNames.length - 1;
  const steps = stepNames.map((name, i) => el("li", { vars: { "--at": `${(i / lastStep) * 100}%` } }, name));
  const strands = createStrands(branching ? members.map(({ color }) => color ?? accent) : [accent], lastStep);

  const problem = el("p.notice.bad", { hidden: true, role: "alert" });
  // "pending" hides these two in the chamber until the ruling is complete: the chair speaks there first
  const verdictCard = el("section.verdict.pending", { hidden: true, ariaLabel: "Verdict" });
  const votesCard = el("section.votes.pending", { hidden: true });
  const chamber = createChamber(members, chair, (name) => choose(name));
  const hint = el("p.hint.quiet", null, "Select a member to read their full reply.");
  const grid = el("div.members", null, [...cards.values()].map(({ node }) => node));
  const debate = el("details.debate", { open: true },
    el("summary", null, "The debate"),
    el("div.tools", null, openAllButton, el("div.switch", { role: "group", ariaLabel: "View" }, viewButtons)),
    chamber.node, hint, grid);

  // -- Controls --

  const inChamber = () => main.dataset.view === "chamber";

  const setView = (view) => {
    main.dataset.view = view;
    viewButtons.forEach((button, i) => button.setAttribute("aria-pressed", String((i === 0) === inChamber())));
    chamber.draw();
  };

  /** Show one member's card under the chamber. Choosing the same seat again closes it. */
  const choose = (name) => {
    const chosen = chamber.chosen() === name ? null : name;
    chamber.choose(chosen);
    cards.forEach(({ node }, other) => node.classList.toggle("chosen", other === chosen));
    hint.hidden = Boolean(chosen);
    if (!chosen) return;
    const { node, reply } = cards.get(chosen);
    if (reply) reply.open = true;
    node.scrollIntoView({ block: "nearest", behavior: calm.matches ? "auto" : "smooth" });
  };

  const toggleAll = () => {
    const all = [...grid.querySelectorAll("details")];
    const open = all.some((reply) => !reply.open);
    all.forEach((reply) => { reply.open = open; });
    openAllButton.textContent = open ? "Close all replies" : "Open all replies";
  };

  const showProblem = (text) => {
    problem.textContent = text;
    problem.hidden = false;
  };

  const stop = async () => {
    stopButton.disabled = true;
    try {
      await api(`/api/sessions/${saved.id}/stop`, { method: "POST" });
    } catch (error) {
      showProblem(error.message);
      stopButton.disabled = false;
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(sessionMarkdown(saved, fields, rawVerdict, replies));
      copyButton.textContent = "Copied";
    } catch {
      copyButton.textContent = "Copying was blocked";
    }
    setTimeout(() => { copyButton.textContent = "Copy as Markdown"; }, 1500);
  };

  // -- Progress --

  const setRunning = (on) => {
    running = on;
    stopButton.hidden = !on;
    copyButton.hidden = againButton.hidden = on;
    steps.forEach((node) => node.classList.toggle("running", on));
  };

  const setStep = (index) => {
    step = index;
    steps.forEach((node, i) => {
      node.classList.toggle("past", i < index);
      node.classList.toggle("now", i === index);
      if (i === index) node.setAttribute("aria-current", "step");
      else node.removeAttribute("aria-current");
    });
  };

  /** The lit part of the timeline: whole steps, plus the share of members who have finished this one. */
  const showProgress = () => {
    const finished = [...cards.values()].filter(({ round, busy }) => round === step && !busy).length;
    const share = step < lastStep ? (finished / Math.max(1, cards.size)) * 0.9 : 0;
    strands.progress((step + share) / lastStep);
  };

  // -- Members --

  const setShort = (card, text, quiet) => {
    card.short.textContent = text;
    card.short.classList.toggle("quiet", quiet);
    chamber.say(card.member.name, text, quiet);
  };

  /** In a rebuttal, draw a line to the first member it names. */
  const findTarget = (card, text) => {
    if (!card.round || card.target) return;
    const [first] = members
      .filter((member) => member !== card.member)
      .map(({ name }) => ({ name, at: text.search(patterns.get(name)) }))
      .filter(({ at }) => at >= 0)
      .sort((a, b) => a.at - b.at);
    if (!first) return;
    card.target = first.name;
    chamber.link(card.member.name, first.name, "argue");
  };

  /** While a member talks, the card shows their one-line position and the last few lines of the reply. */
  const drawReply = (card) => {
    const { short, full } = splitReply(withoutVotes(card.text));
    setShort(card, short || "Thinking", true);
    findTarget(card, `${short} ${full}`);
    card.ticker.firstChild.textContent = full.slice(-400).replace(/[*`#]/g, "");
    drawSoon(card.body, () => splitReply(withoutVotes(card.text)).full, () => card.busy);
  };

  const startReply = (card, round) => {
    const title = !round ? "First answer" : rounds > 1 ? `Rebuttal ${round}` : "Rebuttal";
    const body = el("div.prose");
    const short = el("span.short.quiet", null, "Thinking");
    const ticker = el("div.ticker", { ariaHidden: "true" }, el("p"));
    const open = chamber.chosen() === card.member.name;
    const reply = el("details", { open }, el("summary", null, el("span.round", null, title), short), body);
    Object.assign(card, { round, body, short, ticker, reply, target: null, text: "", busy: true });
    card.node.querySelector("header").after(reply, ticker); // newest round on top
    chamber.say(card.member.name, "Thinking", true);
  };

  const finishReply = (card) => {
    card.busy = false;
    card.node.classList.remove("speaking");
    chamber.speaking(card.member.name, false);
    stopDrawing(card.body);
  };

  const pruneCard = (card, short, body) => {
    const seat = chamber.seatNode(card.member.name);
    const settle = () => {
      card.ticker.remove();
      card.node.classList.add("pruned");
      seat.classList.add("pruned");
      setShort(card, short, true);
      card.body.replaceChildren(...body);
    };
    if (branching) strands.prune(members.indexOf(card.member));
    if (replaying) settle();
    else prune(inChamber() ? seat : card.node, settle);
  };

  // -- Votes and verdict --

  const showVotes = () => {
    const received = receivedVotes(replies);
    if (!received.length) return;
    votesCard.replaceChildren(...votesTable(received, (name) => cards.get(name)?.member ?? { name }));
    votesCard.hidden = false;
    chamber.votes(received, !replaying);
  };

  const revealRuling = () => {
    verdictCard.classList.remove("pending");
    votesCard.classList.remove("pending");
    chamber.chairSays("", false);
  };

  const startVerdict = () => {
    setStep(lastStep);
    showVotes();
    if (!inChamber()) debate.open = false;
    chamber.chairSays("Reading the debate", true);
    ruling = el("div.prose", null, el("p.quiet", null, "Reading the debate"));
    showProgress();
    verdictCard.replaceChildren(el("h2", null, `${chair.name} is ruling`), ruling);
    verdictCard.hidden = false;
    statusLine.textContent = `${chair.name} is ruling.`;
  };

  const drawRuling = () => {
    drawSoon(ruling, () => rawVerdict, () => running);
    chamber.chairSays(rawVerdict.replace(/^#.*$/gm, "").replace(/[*`]/g, "").trim().slice(-130), true);
  };

  // -- Events, as listed in src/engine.ts --

  const handlers = {
    phase: ({ phase, round, speakers }) => {
      if (phase === "verdict") { startVerdict(); return; }
      setStep(round);
      statusLine.textContent = round ? `Rebuttal round ${round}.` : "The members are answering.";
      chamber.clear();
      speakers.forEach((name) => startReply(cards.get(name), round));
      showProgress();
    },

    delta: ({ speaker, text }) => {
      const card = cards.get(speaker);
      if (!card) {
        rawVerdict += text;
        drawRuling();
        return;
      }
      card.node.classList.add("speaking");
      chamber.speaking(speaker, true);
      card.text += text;
      drawReply(card);
    },

    retry: ({ speaker }) => {
      const card = cards.get(speaker);
      if (card) {
        card.text = "";
        drawReply(card);
      } else {
        rawVerdict = "";
        drawRuling();
      }
    },

    message: (event) => {
      const { speaker, short, content, error, votes } = event;
      const card = cards.get(speaker);
      replies.push(event);
      finishReply(card);
      showProgress();
      if (error) {
        pruneCard(card, "No reply", [el("p.failed-reply", null, error)]);
        return;
      }
      setShort(card, short ?? firstSentence(content), false);
      findTarget(card, `${short ?? ""} ${content}`);
      card.body.replaceChildren(...markdown(content));
      const strongest = Object.keys(votes).find((name) => votes[name] === "strongest");
      if (strongest) card.reply.after(el("p.cast", null, `Voted for ${strongest}`));
    },

    verdict: ({ fields: given, raw }) => {
      const stage = chamber.node.getBoundingClientRect();
      const watching = inChamber() && stage.top < innerHeight && stage.bottom > 0;
      fields = given;
      rawVerdict = raw;
      stopDrawing(ruling);
      revealRuling();
      const seal = el("div.seal", null, badge(chair));
      verdictCard.replaceChildren(seal, el("h2", null, `${chair.name} rules`), ...verdictBody(fields, raw));
      if (replaying) return;
      if (watching) verdictCard.scrollIntoView({ block: "nearest" }); // it appears above the chamber
      stamp(verdictCard, seal);
    },

    done: ({ status, error }) => {
      setRunning(false);
      [...cards.values()].filter(({ busy }) => busy).forEach((card) => {
        finishReply(card);
        pruneCard(card, "Stopped before finishing", markdown(splitReply(withoutVotes(card.text)).full || "Nothing was said yet."));
      });
      if (status === "done") {
        setStep(steps.length);
        statusLine.textContent = "The verdict is in.";
        document.title = `Verdict: ${saved.question.slice(0, 60)}`;
        return;
      }
      [...cards.values()].filter(({ reply }) => !reply).forEach(({ node, member }) => {
        node.append(el("p.quiet", null, "No reply was saved."));
        chamber.say(member.name, "No reply was saved", true);
      });
      revealRuling();
      if (!fields.length) {
        if (rawVerdict) {
          verdictCard.querySelector("h2").textContent = `${chair.name} was cut off`;
          ruling.classList.remove("writing");
        } else verdictCard.hidden = true;
        debate.open = true;
      }
      showProblem(status === "failed"
        ? `This session failed: ${error}`
        : "This session was stopped. Finished replies are saved, half-written ones are not.");
      statusLine.textContent = problem.textContent;
    },
  };
  const handle = (event) => handlers[event.type]?.(event);

  const replay = () => {
    replaying = true;
    savedEvents(saved).forEach(handle);
    if (!saved.verdict.length) showVotes();
  };

  main.replaceChildren(...[
    notice && el("p.notice", null, notice),
    el("div.top", null,
      el("div", null, el("p", null, saved.council_name), el("h1", null, saved.question)),
      el("div.actions", null, stopButton, copyButton, againButton)),
    el(`div.timeline${branching ? ".branching" : ""}`, null, strands.nodes, el("ol", null, steps)),
    problem, verdictCard, votesCard, debate,
  ].filter(Boolean));
  setRunning(true);
  setView(remembered("view") === "cards" ? "cards" : "chamber");

  const entrance = (fromPortal) =>
    arrive(members.map(({ name }) => (inChamber() ? chamber.seatNode(name) : cards.get(name).node)), fromPortal);

  return { handle, replay, entrance };
};

/**
 * Open a session. fresh is {id, portal} if it was started here a moment ago, so its entrance plays once.
 * finished() is called when a live session ends, and lost() when the connection to it breaks.
 */
export const sessionPage = async (id, { signal, notice, fresh, again, finished, lost }) => {
  const saved = await api(`/api/sessions/${id}`);
  if (signal.aborted) return;
  applyTheme(saved.council_info?.theme);
  document.title = saved.question.slice(0, 60);
  const elsewhere = saved.status === "running" && !saved.live && {
    status: "failed",
    error: "it is running outside this page, for example from the command line. Reload when it has finished.",
  };
  const session = createSession({ ...saved, ...elsewhere }, { notice, again: () => again(saved) });
  if (fresh?.id === id) {
    fresh.portal?.behind();
    fresh.portal?.close(900);
    session.entrance(Boolean(fresh.portal));
  }
  if (!saved.live) { session.replay(); return; }

  const source = new EventSource(`/api/sessions/${id}/events`);
  signal.addEventListener("abort", () => source.close());
  source.onmessage = ({ data }) => {
    const event = JSON.parse(data);
    session.handle(event);
    if (event.type !== "done") return;
    source.close();
    finished();
  };
  source.onerror = () => {
    source.close();
    lost();
  };
};
