// Reads what a member wrote. Used by both the server and the page.

// \W and \b only know English letters, so they would cut "Å" from the start of a Swedish reply.
const LETTER = "[\\p{L}\\p{N}_]";
const GAP = "[^\\p{L}\\p{N}_]*";

// Needs a colon or capitals, so that ordinary sentences starting with "Vote" stay in the reply.
const VOTE_LINE = new RegExp(`^${GAP}(?:[Vv]ote${GAP}(?<=[:=]${GAP})|VOTE(?!${LETTER}))${GAP}(.*)$`, "gmu");
const SHORT_LINE = new RegExp(`^${GAP}short${GAP}(?<=:${GAP})([^\\n]*)\\n?\\s*([\\s\\S]*)$`, "iu");

/** What follows VOTE on each vote line. @param {string} text */
export const voteLines = (text) => [...text.matchAll(VOTE_LINE)].map(([, vote]) => vote);

/** @param {string} text */
export const withoutVotes = (text) => text.replace(VOTE_LINE, "").trim();

/** Split a reply into its SHORT line and the rest. Works while the text is still arriving. @param {string} text */
export const splitReply = (text) => {
  const found = text.match(SHORT_LINE);
  return found ? { short: found[1].replace(/[\s*_"]+$/, ""), full: found[2].trimEnd() } : { short: "", full: text.trimEnd() };
};
