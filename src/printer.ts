// Prints a running session to a terminal.
import type {CouncilEvent} from "./engine.ts";
import {formatTally} from "./prompts.ts";

const write = (text: string) => { process.stdout.write(text); };
export const bold = (text: string) => (process.stdout.isTTY ? `\x1b[1m${text}\x1b[0m` : text);

export const roundTitle = (round: number) => (round ? `Rebuttal round ${round}` : "First answers");
const heading = (text: string) => `\n${bold(`=== ${text} ===`)}\n`;

/**
 * Members talk at the same time but a terminal has one column, so this streams one speaker live
 * and holds the others back until it is their turn.
 */
export const createPrinter = () => {
  let waiting: string[] = [];
  const held = new Map<string, string>();
  const ended = new Map<string, string | null>();
  const isLive = (speaker: string) => waiting[0] === speaker;

  const endSpeaker = () => {
    const [name, ...others] = waiting;
    const error = ended.get(name);
    write(error ? `[no reply: ${error}]\n` : "\n");
    waiting = others;
  };

  /** Print finished speakers, then open the first one who is still talking. */
  const nextSpeaker = () => {
    const [name] = waiting;
    if (!name) return;
    write(`\n${bold(name)}\n${held.get(name) ?? ""}`);
    held.delete(name);
    if (!ended.has(name)) return;
    endSpeaker();
    nextSpeaker();
  };

  const finishSpeaker = (speaker: string, error: string | null) => {
    ended.set(speaker, error);
    if (!isLive(speaker)) return;
    endSpeaker();
    nextSpeaker();
  };

  return (event: CouncilEvent) => {
    switch (event.type) {
      case "phase":
        waiting = event.speakers;
        held.clear();
        ended.clear();
        write(heading(event.phase === "verdict" ? "Verdict" : roundTitle(event.round)));
        nextSpeaker();
        break;
      case "delta":
        if (isLive(event.speaker)) write(event.text);
        else held.set(event.speaker, (held.get(event.speaker) ?? "") + event.text);
        break;
      case "retry":
        held.delete(event.speaker);
        if (isLive(event.speaker)) write(`\n[starting again: ${event.error}]\n`);
        break;
      case "message":
        finishSpeaker(event.speaker, event.error);
        break;
      case "tally":
        write(`\n${bold("Votes")}\n${formatTally(event.tally) || "No readable votes."}\n`);
        break;
      case "verdict": {
        finishSpeaker(event.speaker, null);
        const missing = event.fields.filter(({ value }) => value === null).map(({ key }) => key);
        if (missing.length) write(`\nMissing from the verdict: ${missing.join(", ")}\n`);
        break;
      }
    }
  };
};
