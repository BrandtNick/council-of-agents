// Web page and its small JSON API. Sessions run on the server, so closing the tab does not stop them.
import {readdirSync, readFileSync} from "node:fs";
import {createServer, type IncomingMessage, type ServerResponse} from "node:http";
import type {AddressInfo} from "node:net";
import {extname, join} from "node:path";
import {text as readText} from "node:stream/consumers";
import {z} from "zod";
import {callsPerQuestion, ConfigError, type Council, type Env, loadCouncils, loadSettings, parseCouncil, paths} from "./config.ts";
import {convene, type CouncilEvent} from "./engine.ts";
import {createLLM} from "./llm.ts";
import {openStore} from "./storage.ts";

const PUBLIC = join(import.meta.dirname, "../public");
const LOCAL_HOSTS = ["localhost", "127.0.0.1"];
const MAX_BODY = 200_000;
const HEADERS = {
  "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-cache",
};
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// ---- Running sessions ----

/** The events of a running session. Any number of tabs can read them from the start. */
const createLive = () => {
  const events: CouncilEvent[] = [];
  const readers = new Set<ServerResponse>();
  const format = (event: CouncilEvent) => `data: ${JSON.stringify(event)}\n\n`;
  return {
    controller: new AbortController(),
    add: (event: CouncilEvent) => {
      events.push(event);
      readers.forEach((reader) => reader.write(format(event)));
      if (event.type === "done") readers.forEach((reader) => reader.end());
    },
    read: (response: ServerResponse) => {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.write(events.map(format).join(""));
      const heartbeat = setInterval(() => response.write(": still here\n\n"), 15_000);
      readers.add(response);
      response.on("close", () => {
        clearInterval(heartbeat);
        readers.delete(response);
      });
    },
  };
};
type Live = ReturnType<typeof createLive> & { finished: Promise<unknown> };

// ---- What the page gets ----

/** The parts of a council that the page shows. */
const describe = (council: Council) => ({
  slug: council.slug,
  name: council.name,
  about: council.about,
  theme: council.theme,
  members: council.members.map(({ name, goal, emblem, color }) => ({ name, goal, emblem, color })),
  chair: { name: council.chair.name, emblem: council.chair.emblem, color: council.chair.color },
  rebuttals: council.rounds.rebuttals,
  calls: callsPerQuestion(council),
});

const describeSaved = (source: string, slug: string) => {
  try {
    return describe(parseCouncil(source, slug));
  } catch (error) {
    if (error instanceof ConfigError) return null; // saved with a file format this version no longer reads
    throw error;
  }
};

const newSession = z.object({ council: z.string(), question: z.string().trim().min(1).max(20_000) });

const readNewSession = async (request: IncomingMessage) => {
  if (Number(request.headers["content-length"] ?? Infinity) > MAX_BODY) throw new HttpError(413, "The question is too long.");
  const body = await readText(request);
  try {
    return newSession.parse(JSON.parse(body));
  } catch {
    throw new HttpError(422, "Send a council and a question of at most 20,000 characters.");
  }
};

// ---- Requests ----

const urlHost = (url: string) => URL.parse(url)?.host;

/** There is no login, so refuse requests that another website makes through the user's browser. */
const refuseOtherSites = ({ method, headers: { host, origin } }: IncomingMessage) => {
  if (!LOCAL_HOSTS.includes(URL.parse(`http://${host}`)?.hostname ?? "")) throw new HttpError(400, "Unknown host.");
  if (method !== "GET" && origin && urlHost(origin) !== urlHost(`http://${host}`)) {
    throw new HttpError(403, "Requests from other sites are not allowed.");
  }
};

const sendJson = (response: ServerResponse, status: number, body: unknown) => {
  response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
};

const loadPublicFiles = () => new Map(readdirSync(PUBLIC).map((name) => [
  name === "index.html" ? "/" : `/${name}`,
  { type: TYPES[extname(name)] ?? "application/octet-stream", content: readFileSync(join(PUBLIC, name)) },
]));

const connectModel = (env: Env) => {
  try {
    return { llm: createLLM(loadSettings(env)), setupError: null };
  } catch (error) {
    if (error instanceof ConfigError) return { llm: null, setupError: error.message };
    throw error;
  }
};

type Exchange = { request: IncomingMessage; response: ServerResponse; id: number };
type Route = [method: string, path: RegExp, handle: (exchange: Exchange) => unknown];

export const startWeb = async (env: Env, port: number, host: string) => {
  const { councils: folder, database } = paths(env);
  const files = loadPublicFiles();
  const { llm, setupError } = connectModel(env);
  const store = openStore(database);
  store.stopAbandoned();
  const running = new Map<number, Live>();

  const startSession = async ({ request, response }: Exchange) => {
    if (!llm) throw new HttpError(503, setupError);
    const { council: slug, question } = await readNewSession(request);
    const council = loadCouncils(folder).councils.find((item) => item.slug === slug);
    if (!council) throw new HttpError(404, `There is no council "${slug}", or its file has an error.`);
    const live = createLive();
    const { signal } = live.controller;
    const { id, finished } = convene({ council, question, llm, store, emit: live.add, signal });
    running.set(id, { ...live, finished });
    finished.catch(console.error).finally(() => running.delete(id));
    sendJson(response, 201, { id });
  };

  const showSession = ({ response, id }: Exchange) => {
    const saved = store.get(id);
    if (!saved) throw new HttpError(404, "There is no such session.");
    const { council_json: source, ...session } = saved;
    sendJson(response, 200, { ...session, council_info: describeSaved(source, saved.council), live: running.has(id) });
  };

  const streamEvents = ({ response, id }: Exchange) => {
    const live = running.get(id);
    if (!live) throw new HttpError(404, "This session is not running.");
    live.read(response);
  };

  const routes: Route[] = [
    ["GET", /^\/api\/councils$/, ({ response }) => {
      const { councils, errors } = loadCouncils(folder);
      sendJson(response, 200, { councils: councils.map(describe), errors, setup_error: setupError, notice: env.NOTICE || null });
    }],
    ["GET", /^\/api\/sessions$/, ({ response }) => sendJson(response, 200, store.history(200))],
    ["POST", /^\/api\/sessions$/, startSession],
    ["GET", /^\/api\/sessions\/(\d+)$/, showSession],
    ["GET", /^\/api\/sessions\/(\d+)\/events$/, streamEvents],
    ["POST", /^\/api\/sessions\/(\d+)\/stop$/, ({ response, id }) => {
      running.get(id)?.controller.abort();
      response.writeHead(204).end();
    }],
  ];

  const answer = async (request: IncomingMessage, response: ServerResponse) => {
    refuseOtherSites(request);
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    const file = request.method === "GET" && files.get(pathname);
    if (file) {
      response.writeHead(200, { "Content-Type": file.type }).end(file.content);
      return;
    }
    const route = routes.find(([method, path]) => method === request.method && path.test(pathname));
    if (!route) throw new HttpError(404, "Not found.");
    const [, path, handle] = route;
    await handle({ request, response, id: Number(pathname.match(path)?.[1]) });
  };

  const server = createServer((request, response) => {
    Object.entries(HEADERS).forEach(([name, value]) => response.setHeader(name, value));
    answer(request, response).catch((error) => {
      if (!(error instanceof HttpError)) console.error(error);
      if (response.headersSent) response.destroy();
      else sendJson(response, error.status ?? 500, { detail: error.status ? error.message : "Something went wrong on the server." });
    });
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(port, host, resolve));

  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    close: async () => {
      const sessions = [...running.values()];
      sessions.forEach(({ controller }) => controller.abort());
      await Promise.all(sessions.map(({ finished }) => finished));
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await llm?.close();
      store.close();
    },
  };
};
