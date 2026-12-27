"""A stand-in model for trying the web page: canned replies in character, whatever the question is."""

import re

from tests.fake_llm import FakeLLM

ANSWERS = {
    "Immortus": "Five years from now, nobody will ask how elegant the first version was. They will ask whether the data survived.\n\nA rewrite resets the clock on every small lesson the old code has already paid for. **Keep the history, replace the parts that rot.** Decide today which piece must still stand in five years, and spend your effort only there.",
    "Rama-Tut": "You ask permission to renovate a hut. Build the monument.\n\nThe boldest version is not the same app with cleaner code. It is the one that:\n\n- plans your next month of training on its own\n- works for everyone in your household\n- makes the old one embarrassing to open\n\nIf you rewrite, rewrite toward *that*. A copy of what you have is wasted labour.",
    "Scarlet Centurion": "Weaknesses observed:\n\n1. The rewrite stalls at eighty percent. The last fifth holds all the edge cases.\n2. You run two apps for months and trust neither.\n3. The data migration is attempted once, late, and loses records.\n\nThe plan has no deadline and no point of retreat. In its current form it fails.",
    "Victor Timely": "Oh, but why argue when we could *measure*! Take one screen, the one that irritates you most, and rebuild only that by Friday.\n\nIf it goes smoothly, you have a splendid prototype. If it does not, you have spent an evening instead of a season. Write down how long it took. That number is worth more than all our speeches.",
    "Kang the Conqueror": "Pick one. Rewrite or repair. Doing half of both is how you lose.\n\nThe decisive move: freeze the old app today. No new features. Every hour goes to the replacement until it carries a full week of real use.\n\nWhat you give up: comfort, and three months of improvements you will not get. Pay it or stop talking about it.",
    "Rick C-137": "Okay, look, you don't have an app problem, you have a \"looking at my own old code\" problem. Everybody's old code is garbage. That's how you know you learned something.\n\nFind the one function that makes you want to throw the laptop. Wrap it. Put a new thing behind it. Ship it tonight. Boom, done, nobody files a ticket.",
    "Riq IV": "Before any rewrite can be contemplated, the present system must be described. Is there a specification? A list of behaviours? A changelog?\n\nI see none in evidence. Therefore:\n\n1. Record what the application does today.\n2. Record what it ought to do.\n3. Only then compare the two.\n\nTo proceed otherwise is not engineering. It is enthusiasm.",
    "Doofus Rick": "Um, I hope this is okay to ask, but do you still enjoy using it? The app, I mean.\n\nIf building it again would be fun for you, that's a really good reason, even if it isn't efficient. And if it would mostly be stressful, maybe you could just fix the bit that bothers you and go do the workout instead.",
    "Rick Prime": "Delete it. The repository, the backlog, the sentimental little commit messages.\n\nYou already know what the useful ten percent is, because it's the part you'd rebuild from memory. Build that. Whatever you can't remember wasn't worth keeping.",
    "Morty": "W-wait, do you even need this? Like, does the app not work? Because it sounds like it works.\n\nI-I mean, I don't know much about code. But if it's doing the thing, then what's the rewrite for?",
}

REBUTTALS = {
    "Immortus": ("Victor Timely", "{t} has moved me further than I expected. A small test costs the future nothing, and it answers the question we are all guessing at.\n\nMy objection stands against the monument: scale chosen before evidence is only an expensive way to be wrong slowly."),
    "Rama-Tut": ("Scarlet Centurion", "{t} lists the ways a rewrite dies, and every one of them is a failure of ambition disguised as caution. People abandon copies. They finish things they are proud of.\n\nStill, I concede the migration. Even a pyramid needs its foundation surveyed."),
    "Scarlet Centurion": ("Kang the Conqueror", "{t} proposes a freeze. A freeze with no exit date is a siege of your own city. When the replacement slips, you hold an app nobody maintains and another nobody can use.\n\nThe one-screen test survives my inspection. It has a deadline and a cheap retreat."),
    "Victor Timely": ("Scarlet Centurion", "{t} is quite right about the last fifth, and that is precisely why I should test the *ugliest* screen first and not the prettiest! Put the migration in the prototype too: ten real records, there and back again. If they return intact, half the fear evaporates."),
    "Kang the Conqueror": ("Victor Timely", "{t} thinks small, but the move has a date on it. That is more than the rest of you offered.\n\nRun the test. Then commit fully to whatever it shows. No second test. No third."),
}

RICK_REBUTTALS = {
    "Rick C-137": ["Riq IV wants a *specification* for an app with one user. The user is the specification, Riq. He's sitting right there.\n\nAnd Prime, \"rebuild it from memory\" is how you forget the export button. Wrap the bad part, move on.", "Fine. Fine! Morty's got a point, and I hate that. If nothing's broken, my hack is also unnecessary. But if something *is* broken, it's still the fastest fix in this room."],
    "Riq IV": ["Rick C-137 offers a wrapper around a function nobody has documented. That is how one arrives at two undocumented functions.\n\nDoofus Rick's question, although irregular in form, belongs in the requirements. What is this *for*?", "I am prepared to reduce my demand to a single page: what it does, what annoys you, what must not be lost. One page. Even Rick C-137 can produce one page."],
    "Doofus Rick": ["Rick Prime, I think some of those commit messages might matter to him. You can start over without throwing things away.\n\nI liked Morty's question. I'd just add: what would you do with the time instead?", "One page sounds nice, actually. If you write down what annoys you and it's only one thing, then you have your answer, and it's a small one."],
    "Rick Prime": ["Doofus thinks it's about feelings. It isn't. Every hour spent wrapping dead code is an hour spent on dead code.\n\nC-137's plan leaves you with the same app and one more layer. Congratulations.", "You're all negotiating with a corpse. But write the page. When you see how short it is, you'll delete the rest yourself."],
    "Morty": ["O-okay, but nobody answered me. Is it broken or not? Rick Prime wants to delete it, Rick wants to hack it, and, like, nobody asked what's wrong with it.", "I mean, maybe I'm wrong. You guys know more than me. But if the page only has one thing on it, then just fix the one thing, right?"],
}
RICK_DISAGREES = {
    "Rick C-137": {"Riq IV", "Rick Prime"},
    "Riq IV": {"Rick C-137", "Rick Prime"},
    "Doofus Rick": {"Rick Prime"},
    "Rick Prime": {"Rick C-137", "Riq IV", "Doofus Rick"},
    "Morty": {"Rick Prime"},
}

VERDICTS = {
    "He Who Remains": "## decision\nDo not rewrite it. Rebuild the single worst screen by Friday, move ten real records through it, and let the result decide the rest.\n\n## confidence\n72%, because the test is cheap and four of you circled back to it, though none of you has seen the code.\n\n## best_dissent\nKang the Conqueror: a trial with no commitment behind it is just a polite way of never choosing.\n\n## what_would_change_it\nThe old app loses data, or the one-screen rebuild takes less than a single evening from start to finish.",
    "Evil Morty": "## verdict\nDon't rewrite it. Write one page on what actually annoys you, then fix the top item. Morty was right, and it took five of you two rounds to hear him.\n\n## dumbest_assumption\nThat old code being ugly means the app is broken. Nobody here named one thing that doesn't work.\n\n## how_it_blows_up\nYou start over, lose interest at the settings screen, and train with a notes app until spring.\n\n## simplest_version\nOne page, one fix, this week. Keep everything else exactly as it is.\n\n## confidence\n81%. It drops if the page turns out to be long.",
}

SHORTS = {
    "Immortus": ["Keep the history. Replace only what rots.", "A small test costs the future nothing."],
    "Rama-Tut": ["Do not renovate the hut. Build the monument.", "Copies get abandoned. Monuments get finished."],
    "Scarlet Centurion": ["No deadline, no retreat: this plan fails.", "A freeze with no exit date is a siege of your own city."],
    "Victor Timely": ["Rebuild one screen by Friday and measure!", "Test the ugliest screen, with ten real records."],
    "Kang the Conqueror": ["Freeze the old app today and commit.", "Run the one test, then commit to what it shows."],
    "Rick C-137": ["Wrap the worst function and ship it tonight.", "A spec for one user? He's sitting right there.", "Fine. If nothing's broken, skip the hack too."],
    "Riq IV": ["No rewrite without a written specification.", "A wrapper on undocumented code is two problems.", "One page. Even Rick can produce one page."],
    "Doofus Rick": ["Rebuild it if that would be fun for you.", "You can start over without throwing things away.", "Write down what annoys you. It may be small."],
    "Rick Prime": ["Delete it. Rebuild only what you remember.", "Every hour on dead code is a dead hour.", "Write the page, then delete the rest."],
    "Morty": ["W-wait, is the app even broken?", "Nobody answered me. What's wrong with it?", "If it's one thing, just fix the one thing."],
}


def shown_name(member: str, user: str) -> str:
    """How the transcript shows this member. In an anonymous council that is a code name such as Birch."""
    found = re.search(r"### (.+)\nSHORT: .+\n\n" + re.escape(ANSWERS[member][:30]), user)
    return found[1] if found else member


def reply(system: str, user: str) -> str:
    name = re.match(r"You are (.+?), ", system)[1]
    if name in VERDICTS:
        return VERDICTS[name]
    voting = re.findall(r"^VOTE: (.+) = agree or disagree$", user, re.MULTILINE)
    number = 0 if "# Your task" not in user else 2 if voting else 1
    return f"SHORT: {SHORTS[name][number]}\n\n{full_reply(name, user, number, voting)}"


def full_reply(name: str, user: str, number: int, voting: list[str]) -> str:
    if number == 0:
        return ANSWERS[name]
    if name in REBUTTALS:
        target, text = REBUTTALS[name]
        choice = "Scarlet Centurion" if name == "Victor Timely" else "Victor Timely"
        return f"{text.format(t=shown_name(target, user))}\n\nVOTE: {shown_name(choice, user)}"
    lines = [f"VOTE: {n} = {'disagree' if n in RICK_DISAGREES[name] else 'agree'}" for n in voting]
    return "\n".join([RICK_REBUTTALS[name][number - 1], "", *lines])


if __name__ == "__main__":
    FakeLLM(reply, host="0.0.0.0", port=8099, delay=0.03).serve_forever()
