// Turns a council into prompts.
import type {Chair, Council, Member} from "./config.ts";
import type {Message} from "./llm.ts";

/** What each member said in one round. The first round holds the answers, later ones the rebuttals. */
export type Round = { speaker: string; text: string }[];
/** Member to the name the others see: their own, or a code name. */
export type Names = Record<string, string>;
/** Member to how often each choice was cast for them. */
export type Tally = Record<string, Record<string, number>>;

const ADVICE_ONLY =
  "You only give advice. You have no tools and cannot look anything up, run anything or change anything, "
  + "so never claim that you did. Say so when you are unsure or when a fact would need checking.";
const ANONYMOUS =
  "Replies are shared under code names. Never state or hint at who you are, and refer to the others only by code name.";
const SHORT =
  "Start with one line that sums up your position in at most 15 words, in this form:\n"
  + "SHORT: your position in your own voice\n"
  + "Then leave an empty line and write the full reply.";
const SECTION_WORDS = 50;

const systemPrompt = (council: Council, who: Member | Chair, role: string, extra?: string | false) => [
  `You are ${who.name}, ${role} of the ${council.name}. The council advises one person on their question.`,
  `Your goal: ${who.goal}`,
  `Your blind spot: ${who.blind_spot}. Let it shape your view, but do not announce it.`,
  `Your voice: ${who.voice}`,
  "Stay in character, but the advice must be specific and useful. "
  + "Write original lines and never quote films, shows or comics.",
  ADVICE_ONLY,
  "Reply in the language of the question.",
  council.house_rules && `House rules: ${council.house_rules}`,
  extra,
].filter(Boolean).join("\n");

const messages = (system: string, ...user: (string | false)[]): Message[] => [
  { role: "system", content: system },
  { role: "user", content: user.filter(Boolean).join("\n\n") },
];

const memberPrompt = (council: Council, member: Member) =>
  systemPrompt(council, member, "a member", council.rounds.anonymous && ANONYMOUS);

const transcript = (rounds: Round[], names: Names, you?: string) =>
  rounds.flatMap((round, number) => [
    number ? `## Rebuttal round ${number}` : "## First answers",
    ...round.map(({ speaker, text }) => `### ${names[speaker] ?? speaker}${speaker === you ? " (you)" : ""}\n${text}`),
  ]).join("\n\n");

export const formatTally = (tally: Tally) =>
  Object.entries(tally)
    .map(([name, counts]) => `${name}: ${Object.entries(counts).map(([choice, count]) => `${count} ${choice}`).join(", ")}`)
    .join("\n");

const voteTask = ({ rounds: { vote, self_vote: selfVote } }: Council, voter: Member, names: Names) => {
  const options = Object.entries(names).filter(([member]) => selfVote || member !== voter.name).map(([, shown]) => shown);
  return vote === "strongest"
    ? "Then vote for the strongest argument, judged on merit and not on whether you like it. "
      + `You can vote for: ${options.join(", ")}.\nEnd with exactly one line in this form:\nVOTE: ${options[0]}`
    : "Then vote on each member's position. End with exactly these lines, keeping only one of the two words on each:\n"
      + options.map((name) => `VOTE: ${name} = agree or disagree`).join("\n");
};

export const answerPrompt = (council: Council, member: Member, question: string) =>
  messages(
    memberPrompt(council, member),
    `The question:\n${question}`,
    "Give your own answer. The other members cannot see it yet."
    + (member.question ? ` Make sure you answer this: "${member.question}"` : "")
    + ` Use at most ${council.rounds.max_words} words.`,
    SHORT,
  );

export const rebuttalPrompt = (
  council: Council, member: Member, question: string, rounds: Round[], names: Names, voting: boolean,
) =>
  messages(
    memberPrompt(council, member),
    `The question:\n${question}`,
    transcript(rounds, names, member.name),
    "# Your task\nWrite your rebuttal. Take on the strongest point against you, name whose point you are answering, "
    + `and say so if someone changed your mind. Use at most ${council.rounds.max_words} words.`,
    SHORT,
    voting && voteTask(council, member, names),
  );

export const verdictPrompt = (council: Council, question: string, rounds: Round[], tally: Tally) =>
  messages(
    systemPrompt(council, council.chair, "the chair", council.chair.instructions),
    `The question:\n${question}`,
    transcript(rounds, {}),
    Object.keys(tally).length > 0 && `## Votes\n${formatTally(tally)}`,
    "# Your task\nGive the final ruling. The votes inform you but do not bind you. "
    + `The reader wants to act on this quickly: at most ${SECTION_WORDS} words per section, `
    + "and the first section is one or two plain sentences. "
    + "Use exactly these headings in this order, with your text in place of each note in brackets, "
    + "and write nothing before the first heading:",
    council.verdict.map(({ key, ask }) => `## ${key}\n(${ask})`).join("\n\n"),
  );
