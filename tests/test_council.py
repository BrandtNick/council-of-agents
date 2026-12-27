import asyncio
import threading
from contextlib import aclosing
from pathlib import Path
from typing import get_args

import pytest

from app import prompts
from app.config import ConfigError, Emblem, Settings, load_council, load_councils
from app.engine import CODE_NAMES, Relabel, convene, pick_code_names
from app.llm import LLM, ThinkFilter
from app.storage import Store
from tests.fake_llm import FakeLLM, default_reply

COUNCILS = Path(__file__).parent.parent / "councils"
KANGS = load_council(COUNCILS / "kangs.json")
RICKS = load_council(COUNCILS / "ricks.json")


def run(council, tmp_path, reply=default_reply, stop_on=None):
    """Run a session against the fake endpoint. Returns events, the saved session and the requests."""
    server = FakeLLM(reply)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    store = Store(tmp_path / "test.db")

    async def collect():
        events = []
        async with LLM(Settings(f"http://127.0.0.1:{server.server_port}/v1", "fake", "", 4)) as llm:
            async with aclosing(convene(store, council, "Should I?", llm)) as stream:
                async for event in stream:
                    events.append(event)
                    if event["type"] == stop_on:
                        break
        return events

    try:
        events = asyncio.run(collect())
        return events, store.get(1), server.requests
    finally:
        server.shutdown()
        server.server_close()
        store.close()


@pytest.mark.parametrize("council", [KANGS, RICKS], ids=["kangs", "ricks"])
def test_full_session(council, tmp_path):
    events, saved, requests = run(council, tmp_path)
    assert events[-1] == {"type": "done", "status": "done", "error": None}
    assert len(requests) == council.calls
    assert all(set(r) == {"model", "messages", "stream"} for r in requests), "never send tools"
    assert saved["status"] == "done"
    assert saved["council_json"] == council.source
    assert len(saved["messages"]) == council.calls - 1
    assert [f["key"] for f in saved["verdict"]] == [f.key for f in council.verdict]
    assert next(f for f in saved["verdict"] if f["key"] == "confidence")["percent"] == 70
    others = len(council.members) - 1
    expected = len(council.members) * (1 if council.rounds.vote == "strongest" else others)
    assert sum(n for counts in saved["tally"].values() for n in counts.values()) == expected


def test_anonymous_council_hides_names_from_members_but_not_from_the_user(tmp_path):
    def reply(system, user):
        return default_reply(system, user) if "vote for:" in user or ", the chair of" in system else "I say yes."

    events, saved, requests = run(KANGS, tmp_path, reply)
    names = [m.name for m in KANGS.members]
    rebuttals = [r["messages"][1]["content"] for r in requests if "vote for:" in r["messages"][1]["content"]]
    assert len(rebuttals) == 5
    assert not any(name in prompt for prompt in rebuttals for name in names)
    streamed = "".join(e["text"] for e in events if e["type"] == "delta")
    assert not any(code in streamed for code in CODE_NAMES)
    assert not any(code in m["content"] for m in saved["messages"] for code in [*CODE_NAMES, "VOTE"])


def test_failed_member_is_skipped(tmp_path):
    def reply(system, user):
        return None if "You are Immortus" in system else default_reply(system, user)

    events, saved, requests = run(KANGS, tmp_path, reply)
    assert saved["status"] == "done"
    assert sum(e["type"] == "retry" for e in events) == 1
    gap = [m for m in saved["messages"] if m["speaker"] == "Immortus"]
    assert len(gap) == 1 and "HTTP 500" in gap[0]["error"]
    assert "Immortus" not in saved["tally"]


def test_session_fails_below_two_members(tmp_path):
    _, saved, _ = run(KANGS, tmp_path, lambda s, u: "ok" if "You are Immortus" in s else None)
    assert saved["status"] == "failed" and "only 1 of 5" in saved["error"]


def test_failed_chair_keeps_the_debate(tmp_path):
    _, saved, _ = run(KANGS, tmp_path, lambda s, u: None if ", the chair of" in s else default_reply(s, u))
    assert saved["status"] == "failed" and "He Who Remains" in saved["error"]
    assert len(saved["messages"]) == 10


def test_stopped_session_is_saved(tmp_path):
    _, saved, _ = run(KANGS, tmp_path, stop_on="message")
    assert saved["status"] == "stopped" and len(saved["messages"]) == 1


def test_votes_are_never_guessed():
    names = {"Immortus": "Alder", "Rama-Tut": "Birch"}
    read = lambda text: prompts.read_votes(KANGS, "Immortus", text, names)
    assert read("Fine.\n**VOTE:** Birch") == {"Rama-Tut": "strongest"}
    assert all(read(f"Fine.\n{line}") == {"Rama-Tut": "strongest"} for line in ("**VOTE** Birch", "VOTE - Birch", "Vote: Birch"))
    assert read("VOTE: Alder") == {}, "no self votes"
    assert read("VOTE: Alder or Birch") == {}
    assert read("I like Birch") == {}
    names = {m.name: m.name for m in RICKS.members}
    text = "VOTE: Riq IV = Disagree\nVOTE: Rick Prime = agree or disagree\nVOTE: Doofus Rick = agree"
    assert prompts.read_votes(RICKS, "Morty", text, names) == {"Riq IV": "disagree", "Doofus Rick": "agree"}


def test_verdict_reading():
    fields = prompts.read_verdict(KANGS, "Hm.\n## Decision:\nGo.\n### Why\nBecause.\n## **Best dissent**\nNo.\n## confidence\n850%")
    values = {f["key"]: f for f in fields}
    assert values["decision"]["value"] == "Go.\n### Why\nBecause."
    assert values["best_dissent"]["value"] == "No."
    assert values["confidence"]["percent"] is None
    assert values["what_would_change_it"]["value"] is None


@pytest.mark.parametrize("size", [1, 3, 100])
def test_stream_filters(size):
    def feed(f, text):
        return "".join(f.feed(text[i : i + size]) for i in range(0, len(text), size)) + f.flush()

    assert feed(ThinkFilter(), "\n<think>hm < ok</think>Yes") == "Yes"
    assert feed(ThinkFilter(), "<b>Yes") == "<b>Yes"
    assert feed(ThinkFilter(), "<think>never ends") == ""
    text = "**Birch**'s view, not Birchwood or a birch. I back Alder"
    assert feed(Relabel({"Kang": "Alder", "Rama-Tut": "Birch"}), text) == "**Rama-Tut**'s view, not Birchwood or a birch. I back Kang"
    assert feed(Relabel({}), text) == text


def test_bad_files_name_the_file_and_field(tmp_path):
    source = (COUNCILS / "kangs.json").read_text()
    (tmp_path / "good.json").write_text(source)
    (tmp_path / "bad.json").write_text(source.replace('"rebuttals": 1', '"rebuttals": 9'))
    (tmp_path / "typo.json").write_text(source.replace('"about"', '"abuot"'))
    (tmp_path / "broken.json").write_text(source.replace("{", "", 1))
    councils, errors = load_councils(tmp_path)
    assert list(councils) == ["good"]
    assert "bad.json: rounds.rebuttals:" in errors[0] and "typo.json: abuot:" in errors[2]
    assert "broken.json: file: Invalid JSON" in errors[1] and "line 2" in errors[1]
    with pytest.raises(ConfigError):
        load_council(tmp_path / "missing.json")


def test_short_line_is_split_off():
    assert prompts.split_short("**SHORT:** Go *now*.\n\nBecause.\nReally.") == ("Go *now*.", "Because.\nReally.")
    assert prompts.split_short("SHORT: Go.") == (None, "SHORT: Go."), "a reply is never left empty"
    assert prompts.split_short("In short: no.\nBecause.")[0] is None
    assert prompts.split_short("Short answer: no.\nBecause.")[0] is None


def test_only_vote_lines_are_removed():
    assert prompts.without_votes("Vote with your feet.\n\n**VOTE:** Birch") == "Vote with your feet."
    assert prompts.without_votes("Yes.\nVOTE Birch") == "Yes."


def test_code_names_avoid_words_in_the_question():
    question = f"Should I hire {', '.join(CODE_NAMES[:11])}?"
    assert set(pick_code_names(KANGS, question).values()) == set(CODE_NAMES[11:])
    assert len(set(pick_code_names(KANGS, " ".join(CODE_NAMES)).values())) == 5, "never run out"


def test_every_emblem_is_drawn():
    drawn = (Path(__file__).parent.parent / "app/static/emblems.js").read_text()
    assert all(f"  {name}: \"M" in drawn for name in get_args(Emblem))
