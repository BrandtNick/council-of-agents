// Settings from the environment and councils from JSON files.
import {readdirSync, readFileSync} from "node:fs";
import {basename, join} from "node:path";
import {z} from "zod";

export class ConfigError extends Error {}

const text = z.string().trim().min(1);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, "must be a color such as #e3b341");

// Drawn in public/emblems.js
export const EMBLEMS = [
  "hourglass", "pyramid", "helmet", "gear", "crown", "citadel", "portal", "scroll",
  "heart", "skull", "question", "eye", "bolt", "shield", "flame", "star",
] as const;

const person = {
  name: text,
  goal: text,
  blind_spot: text,
  voice: text,
  // Optional looks on the web page. Without an emblem the page shows initials.
  emblem: z.enum(EMBLEMS).optional(),
  color: color.optional(),
};
const member = z.strictObject({ ...person, question: text.optional() });
const chair = z.strictObject({ ...person, instructions: text.optional() });

const theme = z.strictObject({
  accent: color.default("#8ab4f8"),
  base: color.default("#1b2a4a"),
  font: z.enum(["sans", "serif", "mono"]).default("sans"),
  scene: z.enum(["none", "branches", "portal"]).default("none"),
});

const rounds = z.strictObject({
  rebuttals: z.int().min(0).max(3).default(1),
  anonymous: z.boolean().default(true),
  vote: z.enum(["strongest", "agree_disagree", "none"]).default("strongest"),
  self_vote: z.boolean().default(false),
  max_words: z.int().min(30).max(2000).default(200),
}).refine(({ vote, rebuttals }) => vote === "none" || rebuttals > 0, {
  path: ["vote"],
  error: 'voting happens in the last rebuttal, so use at least 1 rebuttal or set vote to "none"',
});

const verdictField = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9_]*$/, "must be lowercase letters, digits and _"),
  ask: text,
  type: z.enum(["text", "percent"]).default("text"),
});

const isUnique = (values: string[]) => new Set(values.map((value) => value.toLowerCase())).size === values.length;

const councilFile = z.strictObject({
  name: text,
  about: z.string().default(""),
  theme: theme.prefault({}),
  members: z.array(member).min(2).max(8),
  chair,
  house_rules: text.optional(),
  rounds: rounds.prefault({}),
  verdict: z.array(verdictField).min(1),
})
  .refine((council) => isUnique([...council.members, council.chair].map(({ name }) => name)), {
    path: ["members"], error: "member and chair names must be unique",
  })
  .refine((council) => isUnique(council.verdict.map(({ key }) => key)), { path: ["verdict"], error: "keys must be unique" });

export type Member = z.infer<typeof member>;
export type Chair = z.infer<typeof chair>;
/** slug is the file name without .json, and source the JSON text it was loaded from. */
export type Council = z.infer<typeof councilFile> & { slug: string; source: string };

/** Model calls per question, without retries. */
export const callsPerQuestion = ({ members, rounds: { rebuttals } }: Council) => members.length * (1 + rebuttals) + 1;

const readJson = (source: string, slug: string): unknown => {
  try {
    return JSON.parse(source);
  } catch (error) {
    throw new ConfigError(`${slug}.json: not valid JSON: ${(error as Error).message}`);
  }
};

export const parseCouncil = (source: string, slug: string): Council => {
  const { data, error } = councilFile.safeParse(readJson(source, slug));
  if (data) return { ...data, slug, source };
  throw new ConfigError(error.issues.map(({ path, message }) => `${slug}.json: ${path.join(".") || "file"}: ${message}`).join("\n"));
};

const loadCouncil = (path: string) => {
  const slug = basename(path, ".json");
  try {
    return { council: parseCouncil(readFileSync(path, "utf8"), slug) };
  } catch (error) {
    return { error: error instanceof ConfigError ? error.message : `${slug}.json: ${(error as Error).message}` };
  }
};

/** The valid councils in a folder, plus an error text for each bad file. */
export const loadCouncils = (folder: string) => {
  const files = readdirSync(folder).filter((file) => file.endsWith(".json")).sort();
  const loaded = files.map((file) => loadCouncil(join(folder, file)));
  return {
    councils: loaded.flatMap(({ council }) => council ?? []),
    errors: loaded.flatMap(({ error }) => error ?? []),
  };
};

export type Env = Record<string, string | undefined>;

export const paths = (env: Env) => ({
  councils: env.COUNCILS_DIR || "councils",
  database: join(env.DATA_DIR || "data", "council.db"),
});

export type Settings = { baseUrl: string; model: string; apiKey: string; maxParallel: number };

export const loadSettings = (env: Env): Settings => {
  const read = (name: string) => env[name]?.trim() ?? "";
  const missing = ["LLM_BASE_URL", "LLM_MODEL"].filter((name) => !read(name));
  if (missing.length) throw new ConfigError(`${missing.join(" and ")} not set. Copy .env.example to .env and fill it in.`);
  const parallel = read("MAX_PARALLEL") || "4";
  if (!/^[1-9]\d*$/.test(parallel)) throw new ConfigError(`MAX_PARALLEL must be a whole number of 1 or more, got "${parallel}"`);
  return { baseUrl: read("LLM_BASE_URL"), model: read("LLM_MODEL"), apiKey: read("LLM_API_KEY"), maxParallel: Number(parallel) };
};
