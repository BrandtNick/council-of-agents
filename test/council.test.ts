import assert from "node:assert/strict";
import {mkdtempSync, readFileSync, writeFileSync} from "node:fs";
import {createServer} from "node:http";
import type {AddressInfo} from "node:net";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {splitReply, withoutVotes} from "../public/reply.js";
import {namePatterns} from "../public/text.js";
import {callsPerQuestion, type Council, EMBLEMS, loadCouncils, loadSettings} from "../src/config.ts";
import {CODE_NAMES, convene, type CouncilEvent, createUnmasker, pickCodeNames} from "../src/engine.ts";
import {createLLM, createThinkFilter, LLMError} from "../src/llm.ts";
import {readVerdict, readVotes, splitShort} from "../src/replies.ts";
import {openStore} from "../src/storage.ts";
import {defaultReply, type Reply, startFakeLLM} from "./fake-llm.ts";

const COUNCILS = join(import.meta.dirname, "../councils");
const [kangs, ricks] = loadCouncils(COUNCILS).councils;
const temporaryFolder = () => mkdtempSync(join(tmpdir(), "council-"));
const settings = (baseUrl: string) => ({ baseUrl, model: "fake", apiKey: "", maxParallel: 4 });

/** Run a session against the fake endpoint. */
const run = async (council: Council, reply: Reply = defaultReply, stopOn?: CouncilEvent["type"]) => {
  const fake = await startFakeLLM(reply);
  const llm = createLLM(settings(fake.url));
  const store = openStore(join(temporaryFolder(), "test.db"));
  const controller = new AbortController();
  const events: CouncilEvent[] = [];
  const emit = (event: CouncilEvent) => {
    events.push(event);
    if (event.type === stopOn) controller.abort();
  };
  const { id, finished } = convene({ council, question: "Should I?", llm, store, emit, signal: controller.signal });
  await finished;
  const saved = store.get(id);
  store.close();
  await Promise.all([llm.close(), fake.close()]);
  assert.ok(saved);
  return { events, saved, requests: fake.requests };
};

const sum = (numbers: number[]) => numbers.reduce((total, number) => total + number, 0);

[kangs, ricks].forEach((council) => test(`full session: ${council.slug}`, async () => {
  const { events, saved, requests } = await run(council);
  assert.deepEqual(events.at(-1), { type: "done", status: "done", error: null });
  assert.equal(requests.length, callsPerQuestion(council));
  requests.forEach((request) => assert.deepEqual(Object.keys(request).sort(), ["messages", "model", "stream"], "never send tools"));
  assert.equal(saved.status, "done");
  assert.equal(saved.council_json, council.source);
  assert.equal(saved.messages.length, callsPerQuestion(council) - 1);
  assert.deepEqual(saved.verdict.map(({ key }) => key), council.verdict.map(({ key }) => key));
  assert.equal(saved.verdict.find(({ key }) => key === "confidence")?.percent, 70);
  const votesEach = council.rounds.vote === "strongest" ? 1 : council.members.length - 1;
  assert.equal(sum(Object.values(saved.tally).flatMap((counts) => Object.values(counts))), council.members.length * votesEach);
}));

test("an anonymous council hides names from the members but not from the user", async () => {
  const { events, saved, requests } = await run(kangs, (system, user) =>
    (user.includes("vote for:") || system.includes(", the chair of") ? defaultReply(system, user) : "I say yes."));
  const prompts = requests.map(({ messages }) => messages[1].content);
  const rebuttals = prompts.filter((prompt) => prompt.includes("vote for:"));
  assert.equal(rebuttals.length, 5);
  assert.ok(!rebuttals.some((prompt) => kangs.members.some(({ name }) => prompt.includes(name))));
  const streamed = events.map((event) => (event.type === "delta" ? event.text : "")).join("");
  const shown = [streamed, prompts.at(-1) ?? "", ...saved.messages.map(({ content }) => content)];
  assert.ok(!shown.some((text) => CODE_NAMES.some((code) => text.includes(code))));
  assert.ok(!saved.messages.some(({ content }) => content.includes("VOTE")));
});

test("a failed member is skipped", async () => {
  const { events, saved } = await run(kangs, (system, user) =>
    (system.includes("You are Immortus") ? null : defaultReply(system, user)));
  assert.equal(saved.status, "done");
  assert.equal(events.filter(({ type }) => type === "retry").length, 1);
  const gaps = saved.messages.filter(({ speaker }) => speaker === "Immortus");
  assert.equal(gaps.length, 1);
  assert.match(gaps[0].error ?? "", /HTTP 500: model exploded/);
  assert.ok(!("Immortus" in saved.tally));
});

test("a session fails below two members", async () => {
  const { saved } = await run(kangs, (system) => (system.includes("You are Immortus") ? "ok" : null));
  assert.equal(saved.status, "failed");
  assert.match(saved.error ?? "", /only 1 of 5/);
});

test("a failed chair keeps the debate", async () => {
  const { saved } = await run(kangs, (system, user) => (system.includes(", the chair of") ? null : defaultReply(system, user)));
  assert.equal(saved.status, "failed");
  assert.match(saved.error ?? "", /He Who Remains/);
  assert.equal(saved.messages.length, 10);
});

test("a stopped session is saved, and nothing follows the last event", async () => {
  const { events, saved } = await run(kangs, defaultReply, "message");
  assert.equal(saved.status, "stopped");
  assert.ok(saved.messages.length >= 1 && saved.messages.length < 10);
  assert.deepEqual(events.at(-1), { type: "done", status: "stopped", error: null });
  assert.equal(events.filter(({ type }) => type === "done").length, 1);
});

test("votes are never guessed", () => {
  const codes = { Immortus: "Alder", "Rama-Tut": "Birch" };
  const read = (text: string) => readVotes(kangs, "Immortus", text, codes);
  ["**VOTE:** Birch", "**VOTE** Birch", "VOTE - Birch", "Vote: Birch"].forEach((line) =>
    assert.deepEqual(read(`Fine.\n${line}`), { "Rama-Tut": "strongest" }, line));
  assert.deepEqual(read("VOTE: Alder"), {}, "no self votes");
  assert.deepEqual(read("VOTE: Alder or Birch"), {});
  assert.deepEqual(read("I like Birch"), {});
  const names = Object.fromEntries(ricks.members.map(({ name }) => [name, name]));
  const text = "VOTE: Riq IV = Disagree\nVOTE: Rick Prime = agree or disagree\nVOTE: Doofus Rick = agree";
  assert.deepEqual(readVotes(ricks, "Morty", text, names), { "Riq IV": "disagree", "Doofus Rick": "agree" });
});

test("only vote lines are removed", () => {
  assert.equal(withoutVotes("Vote with your feet.\n\n**VOTE:** Birch"), "Vote with your feet.");
  assert.equal(withoutVotes("Yes.\nVOTE Birch"), "Yes.");
});

test("the verdict is read by heading", () => {
  const fields = readVerdict(kangs, "Hm.\n## Decision:\nGo.\n### Why\nBecause.\n## **Best dissent**\nNo.\n## confidence\n850%");
  const byKey = Object.fromEntries(fields.map((field) => [field.key, field]));
  assert.equal(byKey.decision.value, "Go.\n### Why\nBecause.");
  assert.equal(byKey.best_dissent.value, "No.");
  assert.equal(byKey.confidence.percent, null);
  assert.equal(byKey.what_would_change_it.value, null);
});

test("the short line is split off", () => {
  assert.deepEqual(splitShort("**SHORT:** Go *now*.\n\nBecause.\nReally."), { short: "Go *now*.", content: "Because.\nReally." });
  assert.deepEqual(splitShort("SHORT: Go."), { short: null, content: "SHORT: Go." }, "a reply is never left empty");
  assert.equal(splitShort("In short: no.\nBecause.").short, null);
  assert.equal(splitShort("Short answer: no.\nBecause.").short, null);
  assert.deepEqual(splitShort("SHORT: Åk hem.\n\nÄven nu."), { short: "Åk hem.", content: "Även nu." }, "letters beyond A to Z");
  assert.deepEqual(splitReply("SHORT: Go n"), { short: "Go n", full: "" }, "while it is still arriving");
});

[1, 3, 100].forEach((size) => test(`stream filters, ${size} characters at a time`, () => {
  const feed = (filter: { feed: (text: string) => string; flush: () => string }, text: string) =>
    (text.match(new RegExp(`[\\s\\S]{1,${size}}`, "g")) ?? []).map(filter.feed).join("") + filter.flush();
  assert.equal(feed(createThinkFilter(), "\n<think>hm < ok</think>Yes"), "Yes");
  assert.equal(feed(createThinkFilter(), "<b>Yes"), "<b>Yes");
  assert.equal(feed(createThinkFilter(), "<think>never ends"), "");
  const text = "**Birch**'s view, not Birchwood, Birchå or a birch. I back Alder";
  assert.equal(feed(createUnmasker({ Kang: "Alder", "Rama-Tut": "Birch" }), text),
    "**Rama-Tut**'s view, not Birchwood, Birchå or a birch. I back Kang");
  assert.equal(feed(createUnmasker({}), text), text);
}));

test("code names avoid words in the question", () => {
  const picked = (question: string) => new Set(Object.values(pickCodeNames(kangs, question)));
  assert.deepEqual(picked(`Should I hire ${CODE_NAMES.slice(0, 11).join(", ")}?`), new Set(CODE_NAMES.slice(11)));
  assert.equal(picked(CODE_NAMES.join(" ")).size, 5, "never run out");
});

test("bad council files name the file and the field", () => {
  const folder = temporaryFolder();
  const write = (name: string, source: string) => writeFileSync(join(folder, name), source);
  write("good.json", kangs.source);
  write("bad.json", kangs.source.replace('"rebuttals": 1', '"rebuttals": 9'));
  write("broken.json", kangs.source.replace("{", ""));
  write("mute.json", kangs.source.replace('"rebuttals": 1', '"rebuttals": 0'));
  write("twins.json", kangs.source.replace('"Rama-Tut"', '"immortus"'));
  write("typo.json", kangs.source.replace('"about"', '"abuot"'));
  const { councils, errors } = loadCouncils(folder);
  assert.deepEqual(councils.map(({ slug }) => slug), ["good"]);
  [/^bad\.json: rounds\.rebuttals: /, /^broken\.json: not valid JSON: /, /^mute\.json: rounds\.vote: /,
    /^twins\.json: members: /, /^typo\.json: file: .*abuot/].forEach((expected, i) => assert.match(errors[i], expected));
});

test("settings that are missing or wrong are named", () => {
  assert.throws(() => loadSettings({ LLM_MODEL: " " }), /LLM_BASE_URL and LLM_MODEL not set/);
  assert.throws(() => loadSettings({ LLM_BASE_URL: "x", LLM_MODEL: "x", MAX_PARALLEL: "0" }), /MAX_PARALLEL/);
  assert.equal(loadSettings({ LLM_BASE_URL: "x", LLM_MODEL: "x", MAX_PARALLEL: "" }).maxParallel, 4);
});

test("every emblem is drawn", () => {
  const drawn = readFileSync(join(import.meta.dirname, "../public/emblems.js"), "utf8");
  EMBLEMS.forEach((name) => assert.ok(drawn.includes(`  ${name}: "M`), name));
});

test("shortened member names are recognised, common words are not", () => {
  const patterns = namePatterns([...ricks.members, { name: "The Skeptic" }], ricks.chair);
  const finds = (name: string, text: string) => patterns.get(name)?.test(text);
  assert.ok(finds("Rick Prime", "Prime's right") && finds("Riq IV", "Riq said") && finds("Rick C-137", "C-137 lies"));
  assert.ok(!finds("Rick Prime", "Rick said") && !finds("Rick Prime", "Primed") && !finds("The Skeptic", "The plan"));
});

/** What the client makes of an endpoint that sends exactly this. */
const readRaw = async (raw: string) => {
  const server = createServer((_, response) => { response.end(raw); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const llm = createLLM(settings(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/`));
  const parts: string[] = [];
  try {
    await llm.stream([], (text) => parts.push(text), new AbortController().signal);
    return parts.join("");
  } finally {
    await llm.close();
    server.closeAllConnections();
    server.close();
  }
};

test("streams are read to the end, and broken ones are reported", async () => {
  const chunk = (content: string, reason: string | null = null) =>
    `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: reason }] })}`;
  assert.equal(await readRaw(`: hi\r\n\r\n${chunk("Åh")}\r\n\r\n${chunk("!")}\r\n\r\ndata: [DONE]\r\n\r\n`), "Åh!");
  assert.equal(await readRaw(`${chunk("Yes")}\n\n${chunk(" sir", "stop")}`), "Yes sir", "no line end after the last chunk");
  await assert.rejects(readRaw(`${chunk("Ye")}\n\n`), /cut off/);
  await assert.rejects(readRaw('data: {"error": {"message": "too long"}}\n\n'), /too long/);
  await assert.rejects(readRaw("data: {oops\n\n"), /not JSON/);
  const closed = createLLM(settings("http://127.0.0.1:47999/v1"));
  await assert.rejects(closed.stream([], () => {}, new AbortController().signal),
    (error) => error instanceof LLMError && /cannot reach .*ECONNREFUSED/.test(error.message));
  await closed.close();
});
