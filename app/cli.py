"""Command line: list, ask, history, show, web."""

import argparse
import asyncio
import sys
from contextlib import aclosing

import uvicorn

from .config import COUNCILS, DATABASE, ConfigError, load_councils, load_settings
from .engine import convene
from .llm import LLM
from .prompts import format_tally
from .storage import Store


def bold(text: str) -> str:
    return f"\033[1m{text}\033[0m" if sys.stdout.isatty() else text


def title(phase: str, number: int) -> str:
    return {"answers": "First answers", "verdict": "Verdict"}.get(phase, f"Rebuttal round {number}")


class LivePrinter:
    """Members talk at the same time but a terminal has one column, so this streams one speaker live
    and holds the others back until it is their turn."""

    def __init__(self):
        self.waiting: list[str] = []
        self.held: dict[str, str] = {}
        self.ended: dict[str, str | None] = {}

    def write(self, text: str) -> None:
        print(text, end="", flush=True)

    def next_speaker(self) -> None:
        """Print finished speakers, then open the first one who is still talking."""
        while self.waiting:
            name = self.waiting[0]
            self.write(f"\n{bold(name)}\n{self.held.pop(name, '')}")
            if name not in self.ended:
                return
            self.end_speaker()

    def end_speaker(self) -> None:
        error = self.ended[self.waiting.pop(0)]
        self.write(f"[no reply: {error}]\n" if error else "\n")

    def handle(self, event: dict) -> None:
        kind, speaker = event["type"], event.get("speaker")
        live = bool(self.waiting) and speaker == self.waiting[0]
        if kind == "phase":
            self.waiting, self.held, self.ended = list(event["speakers"]), {}, {}
            self.write(f"\n{bold('=== ' + title(event['phase'], event['round']) + ' ===')}\n")
            self.next_speaker()
        elif kind == "delta":
            if live:
                self.write(event["text"])
            else:
                self.held[speaker] = self.held.get(speaker, "") + event["text"]
        elif kind == "retry":
            self.held.pop(speaker, None)
            if live:
                self.write(f"\n[starting again: {event['error']}]\n")
        elif kind in ("message", "verdict"):
            self.ended[speaker] = event.get("error")
            if live:
                self.end_speaker()
                self.next_speaker()
        if kind == "tally":
            self.write(f"\n{bold('Votes')}\n{format_tally(event['tally']) or 'No readable votes.'}\n")
        elif kind == "verdict":
            missing = [f["key"] for f in event["fields"] if f["value"] is None]
            if missing:
                self.write(f"\nMissing from the verdict: {', '.join(missing)}\n")


async def ask(slug: str, question: str) -> int:
    settings = load_settings()
    councils, errors = load_councils(COUNCILS)
    if slug not in councils:
        broken = [e for e in errors if e.startswith(f"{slug}.yaml:")]
        raise ConfigError("\n".join(broken) or f"no council {slug!r}. Available: {', '.join(councils) or 'none'}")
    council = councils[slug]
    store = Store(DATABASE)
    printer = LivePrinter()
    print(f"{bold(council.name)}: {len(council.members)} members, {council.calls} model calls")
    failed = None
    session = None
    try:
        async with LLM(settings) as llm, aclosing(convene(store, council, question, llm)) as events:
            async for event in events:
                if event["type"] == "session":
                    session = event["id"]
                elif event["type"] == "done":
                    failed = event["error"]
                else:
                    printer.handle(event)
    finally:
        store.close()
        if session:
            print(f"\nSaved as session {session}.")
    if failed:
        print(f"Session failed: {failed}", file=sys.stderr)
    return 1 if failed else 0


def list_councils() -> int:
    councils, errors = load_councils(COUNCILS)
    for council in councils.values():
        print(f"{bold(council.slug)}  {council.name}: {council.about}")
        print(f"  {', '.join(m.name for m in council.members)} | chair: {council.chair.name}")
        print(f"  {council.calls} model calls per question")
    for error in errors:
        print(f"Skipped {error}", file=sys.stderr)
    return 1 if errors else 0


def history() -> int:
    store = Store(DATABASE)
    rows = store.history()
    store.close()
    for row in rows:
        question = " ".join(row["question"].split())
        print(f"{row['id']:>4}  {row['created_at'][:16]}  {row['status']:<8} {row['council_name']}: {question[:70]}")
    if not rows:
        print("No sessions yet.")
    return 0


def show(session: int) -> int:
    store = Store(DATABASE)
    saved = store.get(session)
    store.close()
    if saved is None:
        print(f"No session {session}.", file=sys.stderr)
        return 1
    print(f"# {saved['question']}\n\n{saved['council_name']}, {saved['created_at']}, {saved['status']}")
    if saved["error"]:
        print(f"Error: {saved['error']}")
    for field in saved["verdict"]:
        print(f"\n## {field['key'].replace('_', ' ').capitalize()}\n{field['value'] or '(missing)'}")
    if saved["verdict"] and all(f["value"] is None for f in saved["verdict"]):
        print(f"\n## Verdict as written\n{saved['verdict_raw']}")
    if saved["tally"]:
        print(f"\n## Votes\n{format_tally(saved['tally'])}")
    current = None
    for message in saved["messages"]:
        if message["round"] != current:
            current = message["round"]
            print(f"\n## {title('rebuttals' if current else 'answers', current)}")
        print(f"\n### {message['speaker']}")
        if message["short"]:
            print(f"{bold(message['short'])}\n")
        print(f"{message['content'] or '[no reply: ' + str(message['error']) + ']'}")
    return 0


def main() -> None:
    parser = argparse.ArgumentParser(prog="council", description="Ask a council for advice.")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("list", help="show the councils")
    ask_parser = commands.add_parser("ask", help="put a question to a council")
    ask_parser.add_argument("--council", "-c", required=True, help="file name in councils/ without .yaml")
    ask_parser.add_argument("question")
    commands.add_parser("history", help="show saved sessions")
    show_parser = commands.add_parser("show", help="print one saved session")
    show_parser.add_argument("id", type=int)
    commands.add_parser("web", help="serve the web page on port 8000")
    args = parser.parse_args()
    try:
        if args.command == "list":
            code = list_councils()
        elif args.command == "ask":
            if not args.question.strip():
                raise ConfigError("the question is empty")
            code = asyncio.run(ask(args.council, args.question.strip()))
        elif args.command == "history":
            code = history()
        elif args.command == "web":
            uvicorn.run("app.web:app", host="0.0.0.0", port=8000, log_level="warning", timeout_graceful_shutdown=3)
            code = 0
        else:
            code = show(args.id)
    except ConfigError as e:
        print(f"Error: {e}", file=sys.stderr)
        code = 2
    except KeyboardInterrupt:
        print("Stopped.", file=sys.stderr)
        code = 130
    sys.exit(code)
