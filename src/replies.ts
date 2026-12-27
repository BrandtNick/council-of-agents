// Reads votes and verdict fields back out of what the models wrote.
import {splitReply, voteLines} from "../public/reply.js";
import type {Council} from "./config.ts";
import type {Names, Tally} from "./prompts.ts";

/** Member to choice: "strongest", "agree" or "disagree". */
export type Ballot = Record<string, string>;
export type VerdictField = { key: string; type: "text" | "percent"; value: string | null; percent?: number | null };

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A pattern for any of these names as whole words, in any alphabet. */
export const namePattern = (names: string[], flags: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}_])(?:${names.map(escape).join("|") || "(?!)"})(?![\\p{L}\\p{N}_])`, flags);

/** The one member whose shown name is in the line. "Evil Morty" does not also count as "Morty". */
const findNamed = (line: string, names: Names) => {
  const found = Object.entries(names).filter(([, shown]) => namePattern([shown], "iu").test(line));
  const insideAnother = (shown: string) =>
    found.some(([, other]) => other !== shown && other.toLowerCase().includes(shown.toLowerCase()));
  const named = found.filter(([, shown]) => !insideAnother(shown));
  return named.length === 1 ? named[0][0] : null;
};

const findStance = (line: string) => {
  const stances = new Set(line.toLowerCase().match(/\b(?:dis)?agree\b/g));
  return stances.size === 1 ? [...stances][0] : null;
};

/** Anything unclear or not allowed is left out, never guessed. */
export const readVotes = ({ rounds }: Council, voter: string, text: string, names: Names): Ballot => {
  const lines = voteLines(text);
  const votes = rounds.vote === "strongest"
    ? lines.slice(-1).map((line) => [findNamed(line, names), "strongest"])
    : lines.map((line) => [findNamed(line, names), findStance(line)]);
  return Object.fromEntries(votes.filter(([member, choice]) => member && choice && (rounds.self_vote || member !== voter)));
};

/** Count the ballots per member, most supported first. */
export const countVotes = (ballots: Ballot[]): Tally => {
  const cast = ballots.flatMap((ballot) => Object.entries(ballot));
  const tally = cast.reduce<Tally>((counts, [member, choice]) => {
    const own = counts[member] ?? {};
    return { ...counts, [member]: { ...own, [choice]: (own[choice] ?? 0) + 1 } };
  }, {});
  const support = ([, { strongest, agree }]: [string, Tally[string]]) => strongest ?? agree ?? 0;
  return Object.fromEntries(Object.entries(tally).sort((a, b) => support(b) - support(a)));
};

/** Split off the SHORT line. It is null when the model left it out, so that a reply is never left empty. */
export const splitShort = (text: string): { short: string | null; content: string } => {
  const { short, full } = splitReply(text);
  return short && full ? { short, content: full } : { short: null, content: text };
};

const readPercent = (text: string) => {
  const found = text.match(/(?<![\d.])(\d{1,3})(?:\.\d+)?\s*%/) ?? text.match(/^\W*(\d{1,3})\b/);
  return found && Number(found[1]) <= 100 ? Number(found[1]) : null;
};

/** One item per verdict field. value is null when the chair left the field out. */
export const readVerdict = ({ verdict }: Council, text: string): VerdictField[] => {
  const keys = new Set(verdict.map(({ key }) => key));
  const headingKey = (line: string) =>
    line.match(/^\s*#+\s*(.+)$/)?.[1].toLowerCase().replace(/\W+/g, "_").replace(/^_+|_+$/g, "");
  const { sections } = text.split(/\r?\n/).reduce<{ current: string | null; sections: Record<string, string[]> }>(
    ({ current, sections: read }, line) => {
      const key = headingKey(line);
      if (key && keys.has(key)) return { current: key, sections: { ...read, [key]: read[key] ?? [] } };
      return { current, sections: current ? { ...read, [current]: [...read[current], line] } : read };
    },
    { current: null, sections: {} },
  );
  return verdict.map(({ key, type }) => {
    const value = sections[key]?.join("\n").trim() || null;
    return { key, type, value, ...(type === "percent" && { percent: readPercent(value ?? "") }) };
  });
};
