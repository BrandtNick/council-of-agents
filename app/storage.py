"""Sessions in SQLite."""

import json
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

from .config import Council

SCHEMA = """
CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY,
    created_at TEXT NOT NULL,
    council TEXT NOT NULL,
    council_name TEXT NOT NULL,
    council_yaml TEXT NOT NULL,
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
    content TEXT NOT NULL,
    error TEXT,
    votes TEXT NOT NULL,
    short TEXT
);
CREATE INDEX IF NOT EXISTS messages_session ON messages(session_id);
"""


class Store:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path, autocommit=True)
        self.db.row_factory = sqlite3.Row
        self.db.executescript(SCHEMA)
        if "short" not in [column["name"] for column in self.db.execute("PRAGMA table_info(messages)")]:
            self.db.execute("ALTER TABLE messages ADD COLUMN short TEXT")  # databases from before quick read

    def close(self) -> None:
        self.db.close()

    def start(self, council: Council, question: str) -> int:
        return self.db.execute(
            "INSERT INTO sessions (created_at, council, council_name, council_yaml, question) VALUES (?, ?, ?, ?, ?)",
            (datetime.now(UTC).isoformat(timespec="seconds"), council.slug, council.name, council.source, question),
        ).lastrowid

    def add_message(self, session: int, event: dict) -> None:
        self.db.execute(
            "INSERT INTO messages (session_id, round, speaker, short, content, error, votes) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (
                session, event["round"], event["speaker"], event["short"], event["content"], event["error"],
                json.dumps(event["votes"]),
            ),
        )

    def set_tally(self, session: int, tally: dict) -> None:
        self.db.execute("UPDATE sessions SET tally = ? WHERE id = ?", (json.dumps(tally), session))

    def set_verdict(self, session: int, fields: list[dict], raw: str) -> None:
        self.db.execute(
            "UPDATE sessions SET verdict = ?, verdict_raw = ? WHERE id = ?", (json.dumps(fields), raw, session)
        )

    def finish(self, session: int, status: str, error: str | None) -> None:
        self.db.execute("UPDATE sessions SET status = ?, error = ? WHERE id = ?", (status, error, session))

    def stop_abandoned(self) -> None:
        """Sessions still marked running when the server starts were cut off by a crash or restart."""
        self.db.execute("UPDATE sessions SET status = 'stopped' WHERE status = 'running'")

    def history(self, limit: int = 50) -> list[dict]:
        rows = self.db.execute(
            "SELECT id, created_at, council, council_name, question, status FROM sessions ORDER BY id DESC LIMIT ?", (limit,)
        )
        return [dict(row) for row in rows]

    def get(self, session: int) -> dict | None:
        row = self.db.execute("SELECT * FROM sessions WHERE id = ?", (session,)).fetchone()
        if row is None:
            return None
        result = dict(row)
        result["tally"] = json.loads(row["tally"] or "{}")
        result["verdict"] = json.loads(row["verdict"] or "[]")
        messages = self.db.execute(
            "SELECT round, speaker, short, content, error, votes FROM messages WHERE session_id = ? ORDER BY round, id",
            (session,),
        )
        result["messages"] = [{**dict(m), "votes": json.loads(m["votes"])} for m in messages]
        return result
