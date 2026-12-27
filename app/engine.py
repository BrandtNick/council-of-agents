"""Runs one session: answers, rebuttals with votes, then the chair's verdict.

debate() yields plain dict events, so the CLI and the web page can share it:
  phase    phase, round, speakers
  delta    speaker, text
  retry    speaker, error              text so far is void, the speaker starts again
  message  speaker, round, short, content, error, votes      short may be None
  tally    tally
  verdict  fields, raw
  done     status, error
"""

import asyncio
import random
import re
from collections import Counter
from collections.abc import AsyncIterator, Callable
from contextlib import aclosing

from . import prompts
from .config import Council
from .llm import LLM, LLMError
from .storage import Store

MIN_MEMBERS = 2
Emit = Callable[[dict], None]

# Single words, because models shorten a label like "Member B" to "B", which cannot be swapped back safely.
CODE_NAMES = [
    "Alder", "Birch", "Cedar", "Hazel", "Juniper", "Linden", "Rowan", "Sequoia",
    "Acacia", "Aspen", "Cypress", "Hemlock", "Laurel", "Magnolia", "Spruce", "Willow",
]


def pick_code_names(council: Council, question: str) -> dict[str, str]:
    """Member to code name. Skips words already in use, or "Should I hire Hazel?" would name a member."""
    used = f"{question}\n{council.source}".casefold()
    unused = [name for name in CODE_NAMES if name.casefold() not in used]
    pool = unused if len(unused) >= len(council.members) else CODE_NAMES
    return {m.name: code for m, code in zip(council.members, random.sample(pool, len(council.members)))}


def count_votes(votes: dict[str, dict[str, str]]) -> dict[str, dict[str, int]]:
    """Turn {voter: {member: choice}} into {member: {choice: count}}, most supported first."""
    cast = [vote for ballot in votes.values() for vote in ballot.items()]
    tally = {member: dict(Counter(choice for m, choice in cast if m == member)) for member, _ in cast}
    return dict(sorted(tally.items(), key=lambda item: -item[1].get("strongest", item[1].get("agree", 0))))


class Relabel:
    """Swaps anonymous code names for real names in streamed text shown to the user."""

    def __init__(self, names: dict[str, str]):
        self.members = {shown: member for member, shown in names.items()}
        self.label = re.compile(rf"\b(?:{'|'.join(map(re.escape, self.members)) or '(?!)'})\b")
        self.buffer = ""

    def swap(self, text: str) -> str:
        return self.label.sub(lambda m: self.members[m[0]], text)

    def feed(self, text: str) -> str:
        self.buffer += text
        # Hold back the last word until the character after it has arrived.
        cut = len(self.buffer) - len(re.search(r"\w*\Z", self.buffer)[0])
        ready, self.buffer = self.buffer[:cut], self.buffer[cut:]
        return self.swap(ready)

    def flush(self) -> str:
        ready, self.buffer = self.buffer, ""
        return self.swap(ready)


async def _speak(
    llm: LLM, emit: Emit, speaker: str, messages: list[dict], names: dict[str, str]
) -> tuple[str, str | None]:
    """Return (text, None), or ("", error) when both attempts failed."""
    error = None
    for attempt in range(2):
        if attempt:
            emit({"type": "retry", "speaker": speaker, "error": error})
        relabel = Relabel(names)
        parts = []
        try:
            async with aclosing(llm.stream(messages)) as stream:
                async for text in stream:
                    parts.append(text)
                    if shown := relabel.feed(text):
                        emit({"type": "delta", "speaker": speaker, "text": shown})
            if shown := relabel.flush():
                emit({"type": "delta", "speaker": speaker, "text": shown})
            if reply := "".join(parts).strip():
                return reply, None
            error = "the model sent an empty reply"
        except LLMError as e:
            error = str(e)
    return "", error


async def _run(council: Council, question: str, llm: LLM, emit: Emit) -> None:
    rules = council.rounds
    members = {m.name: m for m in council.members}
    names = pick_code_names(council, question) if rules.anonymous else {name: name for name in members}
    rounds: list[dict[str, str]] = []
    votes: dict[str, dict[str, str]] = {}

    async def member_turn(name: str, number: int, voting: bool) -> str:
        member = members[name]
        if number == 0:
            messages = prompts.answer(council, member, question)
        else:
            present = {m: names[m] for m in rounds[0]}
            messages = prompts.rebuttal(council, member, question, rounds, present, voting)
        text, error = await _speak(llm, emit, name, messages, names)
        if voting and text:
            votes[name] = prompts.read_votes(council, name, text, {m: names[m] for m in rounds[0]})
            text = prompts.without_votes(text)
        short, content = prompts.split_short(Relabel(names).swap(text))
        emit({
            "type": "message", "speaker": name, "round": number, "error": error,
            "short": short, "content": content, "votes": votes.get(name, {}),
        })
        return text

    for number in range(rules.rebuttals + 1):
        speakers = list(rounds[0]) if rounds else list(members)
        voting = rules.vote != "none" and number == rules.rebuttals
        emit({
            "type": "phase", "phase": "rebuttals" if number else "answers",
            "round": number, "speakers": speakers,
        })
        async with asyncio.TaskGroup() as group:
            tasks = {name: group.create_task(member_turn(name, number, voting)) for name in speakers}
        replies = {name: task.result() for name, task in tasks.items() if task.result()}
        if number == 0 and len(replies) < MIN_MEMBERS:
            emit({
                "type": "done", "status": "failed",
                "error": f"only {len(replies)} of {len(members)} members answered, at least {MIN_MEMBERS} are needed",
            })
            return
        rounds.append(replies)

    tally = count_votes(votes)
    if rules.vote != "none":
        emit({"type": "tally", "tally": tally})

    chair = council.chair.name
    emit({"type": "phase", "phase": "verdict", "round": len(rounds), "speakers": [chair]})
    shown_rounds = [{name: Relabel(names).swap(text) for name, text in replies.items()} for replies in rounds]
    raw, error = await _speak(llm, emit, chair, prompts.verdict(council, question, shown_rounds, tally), {})
    if error:
        emit({"type": "done", "status": "failed", "error": f"{chair} gave no verdict: {error}"})
        return
    emit({"type": "verdict", "speaker": chair, "fields": prompts.read_verdict(council, raw), "raw": raw})
    emit({"type": "done", "status": "done", "error": None})


async def debate(council: Council, question: str, llm: LLM) -> AsyncIterator[dict]:
    queue: asyncio.Queue[dict | None] = asyncio.Queue()

    async def work():
        try:
            await _run(council, question, llm, queue.put_nowait)
        finally:
            queue.put_nowait(None)

    task = asyncio.create_task(work())
    try:
        while (event := await queue.get()) is not None:
            yield event
        await task
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def convene(store: Store, council: Council, question: str, llm: LLM) -> AsyncIterator[dict]:
    """Run a debate and save it as it goes, so a stopped session keeps what was said."""
    session = store.start(council, question)
    status, error = "stopped", None
    try:
        yield {"type": "session", "id": session}
        async with aclosing(debate(council, question, llm)) as events:
            async for event in events:
                if event["type"] == "message":
                    store.add_message(session, event)
                elif event["type"] == "tally":
                    store.set_tally(session, event["tally"])
                elif event["type"] == "verdict":
                    store.set_verdict(session, event["fields"], event["raw"])
                elif event["type"] == "done":
                    status, error = event["status"], event["error"]
                yield event
    except Exception as e:
        status, error = "failed", repr(e)
        raise
    finally:
        store.finish(session, status, error)
