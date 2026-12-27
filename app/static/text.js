// Reading and drawing what the models write.
import { el } from "./dom.js";

export const capitalize = (text) => text.replace(/^./, (first) => first.toUpperCase());
export const label = (key) => capitalize(key.replaceAll("_", " "));

// ---- Markdown, built from text nodes only so that model output can never become HTML ----

const inline = (text) =>
  text.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`)/).map((part) => {
    if (/^\*\*.+\*\*$/.test(part)) return el("strong", null, part.slice(2, -2));
    if (/^\*.+\*$/.test(part)) return el("em", null, part.slice(1, -1));
    if (/^`.+`$/.test(part)) return el("code", null, part.slice(1, -1));
    return part;
  });

const readLine = (line) => {
  const heading = line.match(/^\s*#+\s*(.+)$/);
  if (heading) return { tag: "h4", text: heading[1] };
  const item = line.match(/^\s*(?:[-*+]|(\d+)[.)])\s+(.+)$/);
  if (item) return { tag: item[1] ? "ol" : "ul", text: item[2], start: Number(item[1]) };
  return line.trim() ? { tag: "p", text: line.trim() } : { tag: null };
};

/** Group lines into blocks of {tag, lines}. An empty line gives a block without a tag, which ends the one before it. */
const readBlocks = (text) =>
  text.split("\n").reduce((blocks, line) => {
    const last = blocks.at(-1);
    const fence = line.trimStart().startsWith("```");
    if (last?.open) {
      if (fence) last.open = false;
      else last.lines.push(line);
    } else if (fence) blocks.push({ tag: "pre", lines: [], open: true });
    else {
      const { tag, text: content, start } = readLine(line);
      if (tag && tag !== "h4" && tag === last?.tag) last.lines.push(content);
      else blocks.push({ tag, start, lines: [content] });
    }
    return blocks;
  }, []);

const items = (lines) => lines.map((line) => el("li", null, inline(line)));
const DRAW = {
  h4: ({ lines }) => el("h4", null, label(lines[0].replace(/[*:]/g, "").trim())),
  p: ({ lines }) => el("p", null, inline(lines.join(" "))),
  ul: ({ lines }) => el("ul", null, items(lines)),
  ol: ({ lines, start }) => el("ol", { start }, items(lines)),
  pre: ({ lines }) => el("pre", null, el("code", null, lines.map((line) => `${line}\n`))),
};

export const markdown = (text) => readBlocks(text).filter(({ tag }) => tag).map((block) => DRAW[block.tag](block));

// ---- Replies ----

/** The same split as split_short in app/prompts.py, for text that is still arriving. Vote lines are left out. */
export const splitReply = (text) => {
  const clean = text.replace(/^\W*(?:[Vv]ote\W*[:=]|VOTE\b).*$/gm, "").trimEnd();
  const found = clean.match(/^\W*short\W*:\W*([^\n]*)\n?\s*([\s\S]*)$/i);
  return found ? { short: found[1].replace(/[\s*_"]+$/, ""), full: found[2] } : { short: "", full: clean };
};

export const firstSentence = (text) => {
  const plain = text.replace(/[*_`#]/g, "").trim();
  const sentence = plain.match(/^[^\n]+?[.!?](?=\s|$)/)?.[0] ?? plain.split("\n")[0];
  return sentence.length > 140 ? `${sentence.slice(0, 137).trimEnd()}...` : sentence;
};

/**
 * Map each member to a pattern that finds them in text. Members often shorten names, so "Prime" counts as
 * Rick Prime if nobody else has that word in their name.
 */
export const namePatterns = (members, chair) => {
  const words = ({ name }) => name.split(" ").filter((word) => /^\p{Lu}/u.test(word) && word.length > 2 && word !== "The");
  const everyone = [...members, chair].flatMap(words);
  return new Map(members.map((member) => {
    const own = words(member).filter((word) => everyone.filter((other) => other === word).length === 1);
    const names = [member.name, ...own].map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    return [member.name, new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.join("|")})(?![\\p{L}\\p{N}])`, "u")];
  }));
};
