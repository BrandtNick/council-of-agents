// A fake OpenAI-compatible endpoint.
import {createServer} from "node:http";
import type {AddressInfo} from "node:net";
import {json} from "node:stream/consumers";
import {setTimeout as wait} from "node:timers/promises";
import type {Message} from "../src/llm.ts";

/** Returns the reply to a system and a user message, or null to answer with an error. */
export type Reply = (system: string, user: string) => string | null;
type Body = { model: string; messages: Message[]; stream: boolean };

export const defaultReply: Reply = (system, user) => {
  const name = system.match(/^You are (.+?), /)?.[1];
  if (system.includes(", the chair of")) {
    const keys = [...user.matchAll(/^## (\w+)\n\(/gm)].map(([, key]) => key);
    return keys.map((key) => `## ${key}\n${key === "confidence" ? "70% because it is a test" : `Text for ${key}`}`).join("\n\n");
  }
  const first = user.match(/You can vote for: (.+)\./)?.[1].split(", ")[0];
  if (first) return `${name} answers ${first}.\nVOTE: ${first}`;
  const options = [...user.matchAll(/^VOTE: (.+) = agree or disagree$/gm)].map(([, option]) => option);
  return [`${name} speaks.`, ...options.map((option) => `VOTE: ${option} = agree`)].join("\n");
};

export const startFakeLLM = async (reply: Reply = defaultReply, { delay = 0, port = 0, host = "127.0.0.1" } = {}) => {
  const requests: Body[] = [];
  const server = createServer(async (request, response) => {
    const body = await json(request) as Body;
    requests.push(body);
    const text = reply(body.messages[0].content, body.messages[1].content);
    if (text === null) {
      response.writeHead(500).end("model exploded");
      return;
    }
    const send = (delta: object, reason: string | null) =>
      response.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: reason }] })}\n\n`);
    const pieces = text.match(/[\s\S]{1,5}/g) ?? [];
    await pieces.reduce(async (before, content) => {
      await before;
      if (response.destroyed) return;
      send({ content }, null);
      if (delay) await wait(delay);
    }, Promise.resolve());
    send({}, "stop");
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    requests,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
};
