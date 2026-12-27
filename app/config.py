"""Settings from the environment and councils from YAML files."""

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Literal

import yaml
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    PrivateAttr,
    StringConstraints,
    ValidationError,
    model_validator,
)

Text = Annotated[str, StringConstraints(min_length=1, strip_whitespace=True)]


class ConfigError(Exception):
    pass


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


Color = Annotated[str, StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$")]
# Drawn in app/static/emblems.js
Emblem = Literal[
    "hourglass", "pyramid", "helmet", "gear", "crown", "citadel", "portal", "scroll",
    "heart", "skull", "question", "eye", "bolt", "shield", "flame", "star",
]


class Look(Strict):
    """Optional looks on the web page. Without an emblem the page shows initials."""

    emblem: Emblem | None = None
    color: Color | None = None


class Member(Look):
    name: Text
    goal: Text
    blind_spot: Text
    voice: Text
    question: Text | None = None


class Chair(Look):
    name: Text
    goal: Text
    blind_spot: Text
    voice: Text
    instructions: Text | None = None


class Rounds(Strict):
    rebuttals: int = Field(1, ge=0, le=3)
    anonymous: bool = True
    vote: Literal["strongest", "agree_disagree", "none"] = "strongest"
    self_vote: bool = False
    max_words: int = Field(200, ge=30, le=2000)

    @model_validator(mode="after")
    def votes_need_a_rebuttal(self):
        if self.vote != "none" and self.rebuttals == 0:
            raise ValueError("voting happens in the last rebuttal, so use rebuttals >= 1 or vote: none")
        return self


class VerdictField(Strict):
    key: Annotated[str, StringConstraints(pattern=r"^[a-z][a-z0-9_]*$")]
    ask: Text
    type: Literal["text", "percent"] = "text"


class Theme(Strict):
    """How the web page looks for this council."""

    accent: Color = "#8ab4f8"
    base: Color = "#1b2a4a"
    font: Literal["sans", "serif", "mono"] = "sans"
    scene: Literal["none", "branches", "portal"] = "none"


class Council(Strict):
    name: Text
    about: str = ""
    theme: Theme = Theme()
    members: list[Member] = Field(min_length=2, max_length=8)
    chair: Chair
    house_rules: Text | None = None
    rounds: Rounds = Rounds()
    verdict: list[VerdictField] = Field(min_length=1)
    _slug: str = PrivateAttr("")
    _source: str = PrivateAttr("")

    @model_validator(mode="after")
    def names_are_unique(self):
        names = [m.name.casefold() for m in self.members] + [self.chair.name.casefold()]
        if len(set(names)) != len(names):
            raise ValueError("member and chair names must be unique")
        keys = [f.key for f in self.verdict]
        if len(set(keys)) != len(keys):
            raise ValueError("verdict keys must be unique")
        return self

    @property
    def slug(self) -> str:
        return self._slug

    @property
    def source(self) -> str:
        """The YAML text this council was loaded from."""
        return self._source

    @property
    def calls(self) -> int:
        """Model calls per question, without retries."""
        return len(self.members) * (1 + self.rounds.rebuttals) + 1


def parse_council(source: str, slug: str) -> Council:
    try:
        council = Council.model_validate(yaml.safe_load(source))
    except yaml.YAMLError as e:
        raise ConfigError(f"{slug}.yaml: {e}") from e
    except ValidationError as e:
        problems = [f"{'.'.join(map(str, p['loc'])) or 'file'}: {p['msg']}" for p in e.errors()]
        raise ConfigError("\n".join(f"{slug}.yaml: {p}" for p in problems)) from e
    council._slug = slug
    council._source = source
    return council


def load_council(path: Path) -> Council:
    try:
        source = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as e:
        raise ConfigError(f"{path.name}: {e}") from e
    return parse_council(source, path.stem)


def load_councils(folder: Path) -> tuple[dict[str, Council], list[str]]:
    """Return the valid councils by slug, plus an error text for each bad file."""
    councils, errors = {}, []
    for path in sorted(folder.glob("*.yaml")):
        try:
            councils[path.stem] = load_council(path)
        except ConfigError as e:
            errors.append(str(e))
    return councils, errors


COUNCILS = Path(os.environ.get("COUNCILS_DIR", "councils"))
DATABASE = Path(os.environ.get("DATA_DIR", "data")) / "council.db"


@dataclass(frozen=True)
class Settings:
    base_url: str
    model: str
    api_key: str
    max_parallel: int


def load_settings() -> Settings:
    base_url = os.environ.get("LLM_BASE_URL", "").strip()
    model = os.environ.get("LLM_MODEL", "").strip()
    missing = [n for n, v in (("LLM_BASE_URL", base_url), ("LLM_MODEL", model)) if not v]
    if missing:
        raise ConfigError(f"{' and '.join(missing)} not set. Copy .env.example to .env and fill it in.")
    parallel = os.environ.get("MAX_PARALLEL", "").strip() or "4"
    if not parallel.isdecimal() or int(parallel) < 1:
        raise ConfigError(f"MAX_PARALLEL must be a whole number of 1 or more, got {parallel!r}")
    return Settings(base_url, model, os.environ.get("LLM_API_KEY", "").strip(), int(parallel))
