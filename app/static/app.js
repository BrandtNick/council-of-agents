// Navigation between the pages, and the list of past sessions.
import { api } from "./api.js";
import { askPage } from "./ask.js";
import { el } from "./dom.js";
import { sessionPage } from "./session.js";

const main = document.querySelector("#main");
const historyNav = document.querySelector("#history");
const historyToggle = document.querySelector("#history-toggle");

let visit = new AbortController(); // aborted on every page change, so late answers for an old page are ignored
let draft = null; // {council, question} from "Ask again"
let fresh = null; // {id, portal} of the session that was just started here

// ---- History ----

const shortDate = (date) =>
  date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString([], { day: "numeric", month: "short" });

const historyLink = ({ id, question, council_name: council, created_at: created, status }) => {
  const href = `#/session/${id}`;
  const state = status === "done" ? "" : `, ${status}`;
  return el("a", { href, ...(location.hash === href && { "aria-current": "page" }) },
    el("span.question", null, question),
    el("small", null, `${council}, ${shortDate(new Date(created))}${state}`));
};

const showHistory = async () => {
  const rows = await api("/api/sessions").catch(() => null);
  if (!rows) return; // the main column already reports a dead server
  historyNav.replaceChildren(...(rows.length ? rows.map(historyLink) : [el("p", null, "Your past sessions will be listed here.")]));
};

const openHistory = (open) => {
  historyNav.classList.toggle("open", open);
  historyToggle.setAttribute("aria-expanded", String(open));
};

// ---- Navigation ----

const openAsk = (signal) => {
  const from = draft;
  draft = null;
  return askPage({
    signal,
    draft: from,
    started: (session) => {
      fresh = session;
      location.hash = `#/session/${session.id}`;
    },
  });
};

const openSession = async (id, signal) => {
  const from = fresh;
  fresh = null;
  const notice = await api("/api/councils").then((setup) => setup.notice, () => null);
  if (signal.aborted) return;
  await sessionPage(id, {
    signal,
    notice,
    fresh: from,
    again: ({ council, question }) => {
      draft = { council, question };
      location.hash = "#/";
    },
    finished: showHistory,
    // The stream replays from the start on every connection, so a lost one means drawing the page again.
    lost: () => setTimeout(() => { if (!signal.aborted) route(); }, 1500),
  });
};

const route = async () => {
  visit.abort();
  visit = new AbortController();
  const { signal } = visit;
  openHistory(false);
  showHistory();
  const id = location.hash.match(/^#\/session\/(\d+)$/)?.[1];
  try {
    await (id ? openSession(id, signal) : openAsk(signal));
  } catch (error) {
    if (!signal.aborted) main.replaceChildren(el("p.notice.bad", null, error.message));
  }
};

historyToggle.addEventListener("click", () => openHistory(!historyNav.classList.contains("open")));
window.addEventListener("hashchange", () => {
  window.scrollTo(0, 0);
  route();
});
route();
