// Command line: list, ask, history, show, web.
import {parseArgs} from "node:util";
import {callsPerQuestion, ConfigError, loadCouncils, loadSettings, paths} from "./config.ts";
import {convene} from "./engine.ts";
import {createLLM} from "./llm.ts";
import {bold, createPrinter, roundTitle} from "./printer.ts";
import {formatTally} from "./prompts.ts";
import {openStore, type SavedMessage, type SavedSession, type Store} from "./storage.ts";
import {startWeb} from "./web.ts";

const USAGE = `Ask a council for advice.

  list                             show the councils
  ask --council NAME "question"    put a question to a council (NAME is a file in councils/ without .json)
  history                          show saved sessions
  show ID                          print one saved session
  web                              serve the web page on port 8000`;

const { councils: folder, database } = paths(process.env);

const withStore = async <T>(work: (store: Store) => T | Promise<T>): Promise<T> => {
  const store = openStore(database);
  try {
    return await work(store);
  } finally {
    store.close();
  }
};

const list = () => {
  const { councils, errors } = loadCouncils(folder);
  councils.forEach((council) => console.log([
    `${bold(council.slug)}  ${council.name}: ${council.about}`,
    `  ${council.members.map(({ name }) => name).join(", ")} | chair: ${council.chair.name}`,
    `  ${callsPerQuestion(council)} model calls per question`,
  ].join("\n")));
  errors.forEach((error) => console.error(`Skipped ${error}`));
  return errors.length ? 1 : 0;
};

const findCouncil = (slug: string) => {
  const { councils, errors } = loadCouncils(folder);
  const council = councils.find((item) => item.slug === slug);
  if (council) return council;
  const broken = errors.filter((error) => error.startsWith(`${slug}.json:`)).join("\n");
  throw new ConfigError(broken || `no council "${slug}". Available: ${councils.map((item) => item.slug).join(", ") || "none"}`);
};

const ask = async (slug: string | undefined, question: string | undefined) => {
  if (!slug) throw new ConfigError("choose a council with --council");
  if (!question?.trim()) throw new ConfigError("the question is empty");
  const settings = loadSettings(process.env);
  const council = findCouncil(slug);
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort()).once("SIGTERM", () => controller.abort());
  const llm = createLLM(settings);
  console.log(`${bold(council.name)}: ${council.members.length} members, ${callsPerQuestion(council)} model calls`);
  return withStore(async (store) => {
    const { signal } = controller;
    const { id, finished } = convene({ council, question: question.trim(), llm, store, emit: createPrinter(), signal });
    const { status, error } = await finished;
    await llm.close();
    console.log(`\nSaved as session ${id}.`);
    if (status === "stopped") console.error("Stopped.");
    if (status === "failed") console.error(`Session failed: ${error}`);
    return { done: 0, failed: 1, stopped: 130 }[status];
  });
};

const history = () => withStore((store) => {
  const rows = store.history(50);
  rows.forEach(({ id, created_at: created, status, council_name: council, question }) => console.log(
    `${String(id).padStart(4)}  ${created.slice(0, 16)}  ${status.padEnd(8)} ${council}: ${question.replace(/\s+/g, " ").slice(0, 70)}`));
  if (!rows.length) console.log("No sessions yet.");
  return 0;
});

const title = (key: string) => key.replaceAll("_", " ").replace(/^./, (first) => first.toUpperCase());

const messageText = ({ speaker, short, content, error }: SavedMessage) =>
  [`### ${speaker}`, short && `${bold(short)}\n`, content || `[no reply: ${error}]`].filter(Boolean).join("\n");

const sessionText = (saved: SavedSession) => {
  const { question, council_name: council, created_at: created, status, error, verdict, verdict_raw: raw, tally, messages } = saved;
  const unreadable = verdict.length > 0 && verdict.every(({ value }) => value === null);
  const rounds = [...new Set(messages.map(({ round }) => round))];
  return [
    `# ${question}`,
    `${council}, ${created}, ${status}${error ? `\nError: ${error}` : ""}`,
    ...verdict.map(({ key, value }) => `## ${title(key)}\n${value ?? "(missing)"}`),
    unreadable && `## Verdict as written\n${raw}`,
    Object.keys(tally).length > 0 && `## Votes\n${formatTally(tally)}`,
    ...rounds.flatMap((round) => [
      `## ${roundTitle(round)}`,
      ...messages.filter((message) => message.round === round).map(messageText),
    ]),
  ].filter(Boolean).join("\n\n");
};

const show = (id: string | undefined) => withStore((store) => {
  if (!/^\d+$/.test(id ?? "")) throw new ConfigError("give the number of a session, as shown by history");
  const saved = store.get(Number(id));
  if (saved) console.log(sessionText(saved));
  else console.error(`No session ${id}.`);
  return saved ? 0 : 1;
});

const web = async () => {
  const { close } = await startWeb(process.env, 8000, "0.0.0.0");
  await new Promise((resolve) => process.once("SIGINT", resolve).once("SIGTERM", resolve));
  await close();
  return 0;
};

const run = async (): Promise<number> => {
  const { values, positionals: [command, argument] } = parseArgs({
    allowPositionals: true,
    options: { council: { type: "string", short: "c" }, help: { type: "boolean", short: "h" } },
  });
  const commands: Record<string, () => number | Promise<number>> = {
    list, history, web, ask: () => ask(values.council, argument), show: () => show(argument),
  };
  if (command && Object.hasOwn(commands, command) && !values.help) return commands[command]();
  console.log(USAGE);
  return values.help ? 0 : 2;
};

process.exitCode = await run().catch((error) => {
  const expected = error instanceof ConfigError || error.code?.startsWith("ERR_PARSE_ARGS");
  console.error(expected ? `Error: ${error.message}` : error);
  return expected ? 2 : 1;
});
