// Sessions in SQLite.
import {mkdirSync} from "node:fs";
import {dirname} from "node:path";
import {DatabaseSync} from "node:sqlite";
import type {Council} from "./config.ts";
import type {MessageEvent, Status} from "./engine.ts";
import type {Tally} from "./prompts.ts";
import type {VerdictField} from "./replies.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY,
    created_at TEXT NOT NULL,
    council TEXT NOT NULL,
    council_name TEXT NOT NULL,
    council_json TEXT NOT NULL,
    question TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running',
    error TEXT,
    tally TEXT,
    verdict TEXT,
    verdict_raw TEXT
);
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY,
    session_id INTEGER NOT NULL REFERENCES sessions(id),
    round INTEGER NOT NULL,
    speaker TEXT NOT NULL,
    short TEXT,
    content TEXT NOT NULL,
    error TEXT,
    votes TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_session ON messages(session_id);
`;

export type SessionRow = {
  id: number; created_at: string; council: string; council_name: string; question: string; status: Status | "running";
};
type FullRow = SessionRow & {
  council_json: string; error: string | null; tally: string | null; verdict: string | null; verdict_raw: string | null;
};
type MessageRow = Omit<MessageEvent, "type" | "votes"> & { votes: string };
export type SavedMessage = Omit<MessageEvent, "type">;
export type SavedSession = Omit<FullRow, "tally" | "verdict"> & {
  tally: Tally; verdict: VerdictField[]; messages: SavedMessage[];
};

export const openStore = (path: string) => {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path, { timeout: 5000 });
  db.exec(SCHEMA);
  return {
    close: () => db.close(),

    start: ({ slug, name, source }: Council, question: string): number =>
      Number(db
        .prepare("INSERT INTO sessions (created_at, council, council_name, council_json, question) VALUES (?, ?, ?, ?, ?)")
        .run(new Date().toISOString(), slug, name, source, question).lastInsertRowid),

    addMessage: (id: number, { round, speaker, short, content, error, votes }: MessageEvent) => {
      db.prepare("INSERT INTO messages (session_id, round, speaker, short, content, error, votes) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(id, round, speaker, short, content, error, JSON.stringify(votes));
    },

    setTally: (id: number, tally: Tally) => {
      db.prepare("UPDATE sessions SET tally = ? WHERE id = ?").run(JSON.stringify(tally), id);
    },

    setVerdict: (id: number, fields: VerdictField[], raw: string) => {
      db.prepare("UPDATE sessions SET verdict = ?, verdict_raw = ? WHERE id = ?").run(JSON.stringify(fields), raw, id);
    },

    finish: (id: number, status: Status, error: string | null) => {
      db.prepare("UPDATE sessions SET status = ?, error = ? WHERE id = ?").run(status, error, id);
    },

    /** Sessions still marked running when the server starts were cut off by a crash or restart. */
    stopAbandoned: () => db.exec("UPDATE sessions SET status = 'stopped' WHERE status = 'running'"),

    history: (limit: number) =>
      db.prepare("SELECT id, created_at, council, council_name, question, status FROM sessions ORDER BY id DESC LIMIT ?")
        .all(limit) as SessionRow[],

    get: (id: number): SavedSession | null => {
      const row = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as FullRow | undefined;
      if (!row) return null;
      const messages = db
        .prepare("SELECT round, speaker, short, content, error, votes FROM messages WHERE session_id = ? ORDER BY round, id")
        .all(id) as MessageRow[];
      return {
        ...row,
        tally: JSON.parse(row.tally ?? "{}"),
        verdict: JSON.parse(row.verdict ?? "[]"),
        messages: messages.map((message) => ({ ...message, votes: JSON.parse(message.votes) })),
      };
    },
  };
};

export type Store = ReturnType<typeof openStore>;
