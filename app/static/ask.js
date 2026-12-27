// The page where a question is put to a council.
import { api } from "./api.js";
import { applyTheme, el, FONTS, remember, remembered } from "./dom.js";
import { openPortal } from "./effects.js";
import { badge } from "./emblems.js";

const main = document.querySelector("#main");

const notices = ({ notice, setup_error: setupError, errors }) => [
  notice && el("p.notice", null, notice),
  setupError && el("p.notice.bad", null, `Not ready to ask yet. ${setupError} Then restart the container.`),
  ...errors.map((error) => el("p.notice.bad", null, `Council file skipped.\n${error}`)),
].filter(Boolean);

const councilCard = (council, checked, onchange) =>
  el("label.council", { vars: { "--card-accent": council.theme.accent } },
    el("input", { type: "radio", name: "council", checked, onchange }),
    el("span.council-name", { vars: { "font-family": FONTS[council.theme.font] } }, council.name),
    el("span", null, council.about),
    el("span.badges", null, council.members.map(badge)),
    el("span.who", null, `${council.members.map(({ name }) => name).join(", ")}. Chair: ${council.chair.name}.`));

/** draft may hold {council, question} to start from. started({id, portal}) is called once a session runs. */
export const askPage = async ({ signal, draft, started }) => {
  document.title = "Council";
  const setup = await api("/api/councils");
  if (signal.aborted) return;
  const { councils } = setup;
  if (!councils.length) {
    applyTheme(null);
    main.replaceChildren(...notices(setup), el("p.notice", null, "No councils found. Add a JSON file to the councils folder and reload."));
    return;
  }

  const wanted = draft?.council ?? remembered("council");
  let chosen = councils.find(({ slug }) => slug === wanted) ?? councils[0];
  const size = el("span.quiet");
  const choose = (council) => {
    chosen = council;
    applyTheme(council.theme);
    size.textContent = `${council.members.length} members, ${council.calls} model calls`;
  };

  const question = el("textarea", {
    id: "question", required: true, maxLength: 20000, value: draft?.question ?? "",
    placeholder: "Should I rewrite my workout app from scratch?",
    onkeydown: (event) => {
      if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      form.requestSubmit();
    },
  });
  const button = el("button.primary", { type: "submit", disabled: Boolean(setup.setup_error) }, "Convene");
  const problem = el("p.failed-reply", { role: "alert" });

  const submit = async (event) => {
    event.preventDefault();
    if (button.disabled) return;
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
      started({ id: String(id), portal });
    } catch (error) {
      portal?.close();
      problem.textContent = error.message;
      button.disabled = false;
    }
  };

  const form = el("form.ask", { onsubmit: submit },
    notices(setup),
    el("h1", null, "What should the council decide?"),
    el("fieldset", null,
      el("legend.hidden-text", null, "Council"),
      councils.map((council) => councilCard(council, council === chosen, () => choose(council)))),
    el("label.hidden-text", { htmlFor: "question" }, "Your question"),
    question,
    el("div.ask-end", null, size, button),
    problem);

  main.replaceChildren(form);
  choose(chosen);
  question.focus();
};
