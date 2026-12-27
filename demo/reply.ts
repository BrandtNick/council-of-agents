// Canned replies in character, whatever the question is.
import type {Reply} from "../test/fake-llm.ts";
import replies from "./replies.json" with {type: "json"};

type Canned = { answer: string; shorts: string[]; rebuttals: string[]; answering?: string; disagrees?: string[] };
const members: Record<string, Canned> = replies.members;
const verdicts: Record<string, string> = replies.verdicts;

/** How the transcript shows this member. In an anonymous council that is a code name such as Birch. */
const shownName = (member: string, user: string) => {
  const sections = user.split(/^### /m).slice(1);
  const own = sections.find((section) => section.includes(members[member].answer.slice(0, 30)));
  return own?.split("\n")[0] ?? member;
};

const readOptions = (user: string) => [...user.matchAll(/^VOTE: (.+) = agree or disagree$/gm)].map(([, name]) => name);

const fullReply = (name: string, user: string, round: number) => {
  const { answer, rebuttals, answering, disagrees = [] } = members[name];
  if (round === 0) return answer;
  const text = rebuttals[round - 1];
  if (answering) {
    const choice = name === "Victor Timely" ? "Scarlet Centurion" : "Victor Timely";
    return `${text.replaceAll("{target}", shownName(answering, user))}\n\nVOTE: ${shownName(choice, user)}`;
  }
  const votes = readOptions(user).map((option) => `VOTE: ${option} = ${disagrees.includes(option) ? "disagree" : "agree"}`);
  return [text, "", ...votes].join("\n");
};

export const demoReply: Reply = (system, user) => {
  const name = system.match(/^You are (.+?), /)?.[1] ?? "";
  if (verdicts[name]) return verdicts[name];
  const round = !user.includes("# Your task") ? 0 : readOptions(user).length ? 2 : 1;
  return `SHORT: ${members[name].shorts[round]}\n\n${fullReply(name, user, round)}`;
};
