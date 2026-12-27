// Runs one session: answers, rebuttals with votes, then the chair's verdict.
import {withoutVotes} from "../public/reply.js";
import type {Council, Member} from "./config.ts";
import {type LLM, LLMError, type Message} from "./llm.ts";
import {answerPrompt, type Names, rebuttalPrompt, type Round, type Tally, verdictPrompt} from "./prompts.ts";
import {type Ballot, countVotes, namePattern, readVerdict, readVotes, splitShort, type VerdictField} from "./replies.ts";
import type {Store} from "./storage.ts";

const MIN_MEMBERS = 2;

export type Status = "done" | "failed" | "stopped";
export type MessageEvent = {
  type: "message"; speaker: string; round: number;
  short: string | null; content: string; error: string | null; votes: Ballot;
};
/** What the command line and the web page are told while a session runs. */
export type CouncilEvent =
  | { type: "phase"; phase: "answers" | "rebuttals" | "verdict"; round: number; speakers: string[] }
  | { type: "delta"; speaker: string; text: string }
  | { type: "retry"; speaker: string; error: string } // the text so far is void, the speaker starts again
  | MessageEvent
  | { type: "tally"; tally: Tally }
  | { type: "verdict"; speaker: string; fields: VerdictField[]; raw: string }
  | { type: "done"; status: Status; error: string | null };
export type Emit = (event: CouncilEvent) => void;

type Outcome = { status: Status; error: string | null };
type Turn = Round[number] & { votes: Ballot };

// ---- Code names ----

// Single words, because models shorten a label like "Member B" to "B", which cannot be swapped back safely.
export const CODE_NAMES = [
  "Alder", "Birch", "Cedar", "Hazel", "Juniper", "Linden", "Rowan", "Sequoia",
  "Acacia", "Aspen", "Cypress", "Hemlock", "Laurel", "Magnolia", "Spruce", "Willow",
];

const shuffle = <T>(items: T[]) =>
  items.map((item) => ({ item, at: Math.random() })).sort((a, b) => a.at - b.at).map(({ item }) => item);

/** Skips words already in use, or "Should I hire Hazel?" would name a member. */
export const pickCodeNames = ({ members, source }: Council, question: string): Names => {
  const used = `${question}\n${source}`.toLowerCase();
  const unused = CODE_NAMES.filter((name) => !used.includes(name.toLowerCase()));
  const pool = shuffle(unused.length >= members.length ? unused : CODE_NAMES);
  return Object.fromEntries(members.map(({ name }, i) => [name, pool[i]]));
};

/** Swaps code names for real names in text shown to the user, also while it is still arriving. */
export const createUnmasker = (names: Names) => {
  const members = Object.fromEntries(Object.entries(names).map(([member, shown]) => [shown, member]));
  const pattern = namePattern(Object.keys(members), "gu");
  const swap = (text: string) => text.replace(pattern, (shown) => members[shown]);
  let buffer = "";
  return {
    swap,
    feed: (text: string) => {
      buffer += text;
      // Hold back the last word until the character after it has arrived.
      const cut = buffer.search(/[\p{L}\p{N}_]*$/u);
      const ready = buffer.slice(0, cut);
      buffer = buffer.slice(cut);
      return swap(ready);
    },
    flush: () => {
      const ready = buffer;
      buffer = "";
      return swap(ready);
    },
  };
};

// ---- The debate ----

/** Like Promise.all, but waits for everyone to finish before it throws. */
const allSettled = async <T>(work: Promise<T>[]): Promise<T[]> => {
  await Promise.allSettled(work);
  return Promise.all(work);
};

const debate = async (council: Council, question: string, llm: LLM, emit: Emit, signal: AbortSignal): Promise<Outcome> => {
  const { members, chair, rounds: rules } = council;
  const names = rules.anonymous
    ? pickCodeNames(council, question)
    : Object.fromEntries(members.map(({ name }) => [name, name]));

  /** Tries twice. The text is empty when both attempts failed. */
  const speak = async (speaker: string, messages: Message[], shownNames: Names, isRetry = false): Promise<{ text: string; error: string | null }> => {
    const unmasker = createUnmasker(shownNames);
    const parts: string[] = [];
    const show = (text: string) => { if (text) emit({ type: "delta", speaker, text }); };
    const failure = await llm.stream(messages, (text) => {
      parts.push(text);
      show(unmasker.feed(text));
    }, signal).then(() => null, (error) => {
      if (error instanceof LLMError) return error.message;
      throw error;
    });
    const text = parts.join("").trim();
    if (!failure && text) {
      show(unmasker.flush());
      return { text, error: null };
    }
    const error = failure ?? "the model sent an empty reply";
    if (isRetry) return { text: "", error };
    emit({ type: "retry", speaker, error });
    return speak(speaker, messages, shownNames, true);
  };

  const takeTurn = async (member: Member, played: Turn[][], voting: boolean): Promise<Turn> => {
    const { name: speaker } = member;
    const present = Object.fromEntries((played[0] ?? []).map((turn) => [turn.speaker, names[turn.speaker]]));
    const messages = played.length
      ? rebuttalPrompt(council, member, question, played, present, voting)
      : answerPrompt(council, member, question);
    const reply = await speak(speaker, messages, names);
    const votes = voting ? readVotes(council, speaker, reply.text, present) : {};
    const text = voting ? withoutVotes(reply.text) : reply.text;
    const { short, content } = splitShort(createUnmasker(names).swap(text));
    emit({ type: "message", speaker, round: played.length, short, content, error: reply.error, votes });
    return { speaker, text, votes };
  };

  const playRounds = async (played: Turn[][] = []): Promise<Turn[][]> => {
    const round = played.length;
    if (round > rules.rebuttals || (round > 0 && played[0].length < MIN_MEMBERS)) return played;
    const speaking = round ? members.filter(({ name }) => played[0].some(({ speaker }) => speaker === name)) : members;
    emit({ type: "phase", phase: round ? "rebuttals" : "answers", round, speakers: speaking.map(({ name }) => name) });
    const voting = rules.vote !== "none" && round === rules.rebuttals;
    const turns = await allSettled(speaking.map((member) => takeTurn(member, played, voting)));
    return playRounds([...played, turns.filter(({ text, votes }) => text || Object.keys(votes).length)]);
  };

  const rounds = await playRounds();
  if (rounds[0].length < MIN_MEMBERS) {
    return {
      status: "failed",
      error: `only ${rounds[0].length} of ${members.length} members answered, at least ${MIN_MEMBERS} are needed`,
    };
  }
  const tally = countVotes(rounds.flat().map(({ votes }) => votes));
  if (rules.vote !== "none") emit({ type: "tally", tally });

  emit({ type: "phase", phase: "verdict", round: rounds.length, speakers: [chair.name] });
  const { swap } = createUnmasker(names);
  const shown = rounds.map((round) => round.filter(({ text }) => text).map(({ speaker, text }) => ({ speaker, text: swap(text) })));
  const { text: raw, error } = await speak(chair.name, verdictPrompt(council, question, shown, tally), {});
  if (error) return { status: "failed", error: `${chair.name} gave no verdict: ${error}` };
  emit({ type: "verdict", speaker: chair.name, fields: readVerdict(council, raw), raw });
  return { status: "done", error: null };
};

export type Session = { council: Council; question: string; llm: LLM; store: Store; emit: Emit; signal: AbortSignal };

/** Run a debate and save it as it goes, so a stopped session keeps what was said. The last event is always "done". */
export const convene = ({ council, question, llm, store, emit, signal }: Session): { id: number; finished: Promise<Outcome> } => {
  const id = store.start(council, question);
  const saveAndEmit: Emit = (event) => {
    if (event.type === "message") store.addMessage(id, event);
    if (event.type === "tally") store.setTally(id, event.tally);
    if (event.type === "verdict") store.setVerdict(id, event.fields, event.raw);
    emit(event);
  };
  const finish = (outcome: Outcome) => {
    store.finish(id, outcome.status, outcome.error);
    emit({ type: "done", ...outcome });
    return outcome;
  };
  const finished = debate(council, question, llm, saveAndEmit, signal)
    .catch((error): Outcome => {
      if (signal.aborted) return { status: "stopped", error: null };
      console.error(error);
      return { status: "failed", error: String(error) };
    })
    .then(finish);
  return { id, finished };
};
