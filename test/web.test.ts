import assert from "node:assert/strict";
import {mkdtempSync} from "node:fs";
import {request} from "node:http";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test, type TestContext} from "node:test";
import {demoReply} from "../demo/reply.ts";
import type {CouncilEvent} from "../src/engine.ts";
import {startWeb} from "../src/web.ts";
import {defaultReply, startFakeLLM} from "./fake-llm.ts";

/** Start the web server with the fake endpoint as its model. */
const serve = async (context: TestContext, { reply = defaultReply, delay = 0, configured = true } = {}) => {
  const fake = await startFakeLLM(reply, { delay });
  const env = {
    COUNCILS_DIR: join(import.meta.dirname, "../councils"),
    DATA_DIR: mkdtempSync(join(tmpdir(), "council-")),
    ...(configured && { LLM_BASE_URL: fake.url, LLM_MODEL: "fake" }),
  };
  const web = await startWeb(env, 0, "127.0.0.1");
  context.after(async () => {
    await web.close();
    await fake.close();
  });
  const get = (path: string) => fetch(`${web.url}${path}`);
  const post = (path: string, body?: object, headers = {}) =>
    fetch(`${web.url}${path}`, { method: "POST", headers, body: body && JSON.stringify(body) });
  return {
    url: web.url, get, post,
    read: async (path: string) => (await get(path)).json() as Promise<any>,
    ask: async (council: string) => {
      const response = await post("/api/sessions", { council, question: "Should I?" });
      assert.equal(response.status, 201);
      return ((await response.json()) as { id: number }).id;
    },
    events: async (id: number): Promise<CouncilEvent[]> => {
      const text = await (await get(`/api/sessions/${id}/events`)).text();
      return text.split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)));
    },
  };
};

["kangs", "ricks"].forEach((council) => test(`a session streams and is saved: ${council}`, async (context) => {
  const { ask, read, get, events } = await serve(context, { reply: demoReply, delay: 1 });
  const id = await ask(council);
  assert.ok((await read(`/api/sessions/${id}`)).live);
  const [first, second] = await Promise.all([events(id), events(id)]);
  assert.equal(first[0].type, "phase", "a tab that joins late still gets everything");
  assert.deepEqual(first, second);
  assert.deepEqual(first.at(-1), { type: "done", status: "done", error: null });
  const saved = await read(`/api/sessions/${id}`);
  assert.equal(saved.status, "done");
  assert.ok(!saved.live && !("council_json" in saved));
  assert.ok(saved.verdict.every(({ value }: { value: string | null }) => value));
  const votes = saved.messages.flatMap((message: { votes: object }) => Object.keys(message.votes));
  assert.equal(votes.length, council === "kangs" ? 5 : 20, "every demo vote is readable");
  saved.messages.forEach(({ short, content }: { short: string; content: string }) => assert.ok(short && !content.includes("SHORT")));
  assert.equal(saved.council_info.slug, council);
  assert.equal((await read("/api/sessions"))[0].id, id);
  assert.equal((await get(`/api/sessions/${id}/events`)).status, 404);
}));

test("a session can be stopped", async (context) => {
  const { ask, post, read, events } = await serve(context, { delay: 300 });
  const id = await ask("kangs");
  const watching = events(id);
  assert.equal((await post(`/api/sessions/${id}/stop`)).status, 204);
  assert.deepEqual((await watching).at(-1), { type: "done", status: "stopped", error: null });
  assert.equal((await read(`/api/sessions/${id}`)).status, "stopped");
});

test("closing the server stops running sessions", async (context) => {
  const { ask } = await serve(context, { delay: 300 });
  await ask("kangs"); // the test only ends if close() does not wait for the whole session
});

test("other sites are refused", async (context) => {
  const { url, post, read } = await serve(context);
  const body = { council: "kangs", question: "Hi" };
  assert.equal((await post("/api/sessions", body, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await post("/api/sessions", body, { Origin: "null" })).status, 403);
  const status = await new Promise((resolve) =>
    request(`${url}/api/sessions`, { headers: { Host: "evil.example" } }, (response) => resolve(response.resume().statusCode)).end());
  assert.equal(status, 400);
  assert.deepEqual(await read("/api/sessions"), []);
});

test("bad requests are explained", async (context) => {
  const { get, post } = await serve(context);
  const status = async (body: object) => (await post("/api/sessions", body)).status;
  assert.equal(await status({ council: "nope", question: "Hi" }), 404);
  assert.equal(await status({ council: "kangs", question: "  " }), 422);
  assert.equal(await status({ council: "kangs" }), 422);
  assert.equal(await status({ council: "kangs", question: "x".repeat(300_000) }), 413);
  assert.equal((await get("/api/sessions/99")).status, 404);
  assert.equal((await get("/../package.json")).status, 404);
  assert.equal((await get("/%2e%2e/package.json")).status, 404);
});

test("the page opens without settings", async (context) => {
  const { get, post, read } = await serve(context, { configured: false });
  const page = await get("/");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy") ?? "", /default-src 'self'/);
  assert.match((await get("/app.js")).headers.get("content-type") ?? "", /javascript/);
  assert.match((await read("/api/councils")).setup_error, /LLM_BASE_URL/);
  assert.equal((await post("/api/sessions", { council: "kangs", question: "Hi" })).status, 503);
});
