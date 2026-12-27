"""Turns a council into prompts, and reads votes and verdict fields back out of replies."""

import re

from .config import Chair, Council, Member

ADVICE_ONLY = (
    "You only give advice. You have no tools and cannot look anything up, run anything or change anything, "
    "so never claim that you did. Say so when you are unsure or when a fact would need checking."
)

SECTION_WORDS = 50
ANONYMOUS = (
    "\nReplies are shared under code names. Never state or hint at who you are, "
    "and refer to the others only by code name."
)
SHORT = (
    "Start with one line that sums up your position in at most 15 words, in this form:\n"
    "SHORT: your position in your own voice\n"
    "Then leave an empty line and write the full reply."
)


def _system(council: Council, who: Member | Chair, role: str) -> str:
    lines = [
        f"You are {who.name}, {role} of the {council.name}. The council advises one person on their question.",
        f"Your goal: {who.goal}",
        f"Your blind spot: {who.blind_spot}. Let it shape your view, but do not announce it.",
        f"Your voice: {who.voice}",
        "Stay in character, but the advice must be specific and useful. "
        "Write original lines and never quote films, shows or comics.",
        ADVICE_ONLY,
        "Reply in the language of the question.",
    ]
    if council.house_rules:
        lines.append(f"House rules: {council.house_rules}")
    return "\n".join(lines)


def _messages(system: str, user: str) -> list[dict]:
    return [{"role": "system", "content": system}, {"role": "user", "content": user}]


def _transcript(rounds: list[dict[str, str]], names: dict[str, str], you: str | None = None) -> str:
    """rounds[0] holds the first answers, later items the rebuttals. names maps member to shown name."""
    return "\n\n".join(
        part
        for number, replies in enumerate(rounds)
        for part in (
            f"## Rebuttal round {number}" if number else "## First answers",
            *(f"### {names[m]}{' (you)' if m == you else ''}\n{text}" for m, text in replies.items()),
        )
    )


def answer(council: Council, member: Member, question: str) -> list[dict]:
    system = _system(council, member, "a member")
    if council.rounds.anonymous:
        system += ANONYMOUS
    task = "Give your own answer. The other members cannot see it yet."
    if member.question:
        task += f' Make sure you answer this: "{member.question}"'
    return _messages(system, f"The question:\n{question}\n\n{task} Use at most {council.rounds.max_words} words.\n\n{SHORT}")


def rebuttal(
    council: Council,
    member: Member,
    question: str,
    rounds: list[dict[str, str]],
    names: dict[str, str],
    voting: bool,
) -> list[dict]:
    system = _system(council, member, "a member")
    if council.rounds.anonymous:
        system += ANONYMOUS
    task = (
        "Write your rebuttal. Take on the strongest point against you, name whose point you are answering, "
        f"and say so if someone changed your mind. Use at most {council.rounds.max_words} words.\n\n{SHORT}"
    )
    if voting:
        options = [n for m, n in names.items() if council.rounds.self_vote or m != member.name]
        if council.rounds.vote == "strongest":
            task += (
                "\n\nThen vote for the strongest argument, judged on merit and not on whether you like it. "
                f"You can vote for: {', '.join(options)}.\n"
                f"End with exactly one line in this form:\nVOTE: {options[0]}"
            )
        else:
            task += (
                "\n\nThen vote on each member's position. End with exactly these lines, "
                "keeping only one of the two words on each:\n"
                + "\n".join(f"VOTE: {n} = agree or disagree" for n in options)
            )
    return _messages(
        system, f"The question:\n{question}\n\n{_transcript(rounds, names, member.name)}\n\n# Your task\n{task}"
    )


def verdict(council: Council, question: str, rounds: list[dict[str, str]], tally: dict) -> list[dict]:
    system = _system(council, council.chair, "the chair")
    if council.chair.instructions:
        system += f"\n{council.chair.instructions}"
    names = {name: name for replies in rounds for name in replies}
    votes = f"\n\n## Votes\n{format_tally(tally)}" if tally else ""
    sections = "\n\n".join(f"## {f.key}\n({f.ask})" for f in council.verdict)
    return _messages(
        system,
        f"The question:\n{question}\n\n{_transcript(rounds, names)}{votes}\n\n# Your task\n"
        "Give the final ruling. The votes inform you but do not bind you. "
        f"The reader wants to act on this quickly: at most {SECTION_WORDS} words per section, "
        "and the first section is one or two plain sentences. "
        "Use exactly these headings in this order, with your text in place of each note in brackets, "
        f"and write nothing before the first heading:\n\n{sections}",
    )


def format_tally(tally: dict[str, dict[str, int]]) -> str:
    return "\n".join(
        f"{name}: {', '.join(f'{count} {choice}' for choice, count in counts.items())}"
        for name, counts in tally.items()
    )


# Needs a colon or capitals, so that ordinary sentences starting with "Vote" stay in the reply.
VOTE_LINE = re.compile(r"^\W*(?:[Vv]ote\W*[:=]|VOTE\b)\W*(.*)$", re.MULTILINE)


def _named(line: str, names: dict[str, str]) -> str | None:
    """The one member whose shown name is in the line. 'Evil Morty' does not also count as 'Morty'."""
    found = [(m, n) for m, n in names.items() if re.search(rf"(?<!\w){re.escape(n)}(?!\w)", line, re.IGNORECASE)]
    found = [
        (m, n) for m, n in found if not any(n != other and n.casefold() in other.casefold() for _, other in found)
    ]
    return found[0][0] if len(found) == 1 else None


def _stance(line: str) -> str | None:
    stances = {s.lower() for s in re.findall(r"\b(?:dis)?agree\b", line, re.IGNORECASE)}
    return stances.pop() if len(stances) == 1 else None


def read_votes(council: Council, voter: str, text: str, names: dict[str, str]) -> dict[str, str]:
    """Votes as {member: choice}. Anything unclear or not allowed is left out, never guessed."""
    lines = VOTE_LINE.findall(text)
    if council.rounds.vote == "strongest":
        votes = [(_named(line, names), "strongest") for line in lines[-1:]]
    else:
        votes = [(_named(line, names), _stance(line)) for line in lines]
    return {
        member: choice
        for member, choice in votes
        if member and choice and (council.rounds.self_vote or member != voter)
    }


def split_short(text: str) -> tuple[str | None, str]:
    """Split a reply into its SHORT line and the rest. The line is None when the model left it out."""
    found = re.match(r"\W*short\W*:\W*(.+?)[\s*_\"]*\n\s*(.+)", text, re.IGNORECASE | re.DOTALL)
    return (found[1], found[2]) if found and "\n" not in found[1] else (None, text)


def without_votes(text: str) -> str:
    return VOTE_LINE.sub("", text).strip()


def _percent(text: str) -> int | None:
    number = re.search(r"(?<![\d.])(\d{1,3})(?:\.\d+)?\s*%", text) or re.match(r"\W*(\d{1,3})\b", text)
    return int(number[1]) if number and int(number[1]) <= 100 else None


def read_verdict(council: Council, text: str) -> list[dict]:
    """One item per verdict field. value is None when the chair left the field out."""
    keys = {f.key for f in council.verdict}
    sections: dict[str, list[str]] = {}
    current = None
    for line in text.splitlines():
        heading = re.match(r"^\s*#+\s*(.+)$", line)
        key = re.sub(r"\W+", "_", heading[1].casefold()).strip("_") if heading else None
        if key in keys:
            current = sections.setdefault(key, [])
        elif current is not None:
            current.append(line)
    values = {key: "\n".join(lines).strip() or None for key, lines in sections.items()}
    return [
        {"key": f.key, "type": f.type, "value": values.get(f.key)}
        | ({"percent": _percent(values.get(f.key) or "")} if f.type == "percent" else {})
        for f in council.verdict
    ]
