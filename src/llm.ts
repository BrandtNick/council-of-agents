// Streaming client for one OpenAI-compatible chat endpoint. It never sends tools.
import {Agent, fetch} from "undici";
import type {Settings} from "./config.ts";

export class LLMError extends Error {}

export type Message = { role: "system" | "user"; content: string };
export type LLM = {
  /** Calls onText for each piece of the reply. Throws LLMError when the endpoint fails. */
  stream: (messages: Message[], onText: (text: string) => void, signal: AbortSignal) => Promise<void>;
  close: () => Promise<void>;
};

/** Drops a leading <think>...</think> block, which some local models put in the reply. */
export const createThinkFilter = () => {
  const [open, close] = ["<think>", "</think>"];
  let buffer = "";
  let passing = false;
  return {
    feed: (text: string): string => {
      if (passing) return text;
      buffer += text;
      const start = buffer.trimStart();
      const thinking = start.startsWith(open);
      const end = start.indexOf(close);
      if (thinking ? end < 0 : open.startsWith(start)) return ""; // still thinking, or too short to tell
      passing = true;
      return thinking ? start.slice(end + close.length) : start;
    },
    flush: (): string => (passing || buffer.trimStart().startsWith(open) ? "" : buffer.trimStart()),
  };
};

/** Runs at most max pieces of work at a time. */
const createLimiter = (max: number) => {
  const waiting: (() => void)[] = [];
  let free = max;
  const take = () => {
    if (free === 0) return new Promise<void>((resolve) => waiting.push(resolve));
    free -= 1;
  };
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else free += 1;
  };
  return async <T>(work: () => Promise<T>): Promise<T> => {
    await take();
    try {
      return await work();
    } finally {
      release();
    }
  };
};

type Chunk = { error?: unknown; choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[] };

const parseChunk = (data: string): Chunk => {
  try {
    return JSON.parse(data) ?? {};
  } catch {
    throw new LLMError("the endpoint sent a line that is not JSON");
  }
};

const readEvent = (data: string) => {
  if (data === "[DONE]") return { text: "", finished: true, last: true };
  const { error, choices } = parseChunk(data);
  if (error) throw new LLMError(`endpoint error: ${typeof error === "string" ? error : JSON.stringify(error)}`);
  return {
    text: (choices ?? []).map(({ delta }) => delta?.content ?? "").join(""),
    finished: (choices ?? []).some(({ finish_reason: reason }) => Boolean(reason)),
    last: false,
  };
};

const reason = (error: unknown): string => {
  const { message, cause } = error as Error & { cause?: Error & { code?: string } };
  return cause?.message || cause?.code || message;
};

export const createLLM = ({ baseUrl, model, apiKey, maxParallel }: Settings): LLM => {
  const url = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const headers = { "Content-Type": "application/json", ...(apiKey && { Authorization: `Bearer ${apiKey}` }) };
  // Local models can take minutes to read a long prompt before the first token.
  const dispatcher = new Agent({ headersTimeout: 600_000, bodyTimeout: 600_000, connect: { timeout: 10_000 } });
  const limit = createLimiter(maxParallel);

  const request = async (messages: Message[], onText: (text: string) => void, signal: AbortSignal) => {
    signal.throwIfAborted();
    const body = JSON.stringify({ model, messages, stream: true });
    const response = await fetch(url, { method: "POST", headers, body, signal, dispatcher });
    if (!response.ok) throw new LLMError(`HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);

    const think = createThinkFilter();
    const show = (text: string) => { if (text) onText(text); };
    const readLines = (lines: string[]) => {
      const events = lines.filter((line) => line.startsWith("data:")).map((line) => readEvent(line.slice(5).trim()));
      events.forEach(({ text }) => show(think.feed(text)));
      return { finished: events.some(({ finished }) => finished), last: events.some(({ last }) => last) };
    };

    let rest = "";
    let finished = false;
    for await (const piece of response.body?.pipeThrough(new TextDecoderStream()) ?? []) {
      const lines = (rest + piece).split(/\r?\n/);
      rest = lines.pop() ?? "";
      const read = readLines(lines);
      finished ||= read.finished;
      if (read.last) break;
    }
    if (!finished && !readLines([rest]).finished) throw new LLMError("the reply was cut off");
    show(think.flush());
  };

  return {
    stream: (messages, onText, signal) => limit(() => request(messages, onText, signal).catch((error) => {
      if (signal.aborted || error instanceof LLMError) throw error;
      throw new LLMError(`cannot reach ${url}: ${reason(error)}`);
    })),
    close: () => dispatcher.destroy(),
  };
};
