"""Streaming client for one OpenAI-compatible chat endpoint. It never sends tools."""

import asyncio
import json
from collections.abc import AsyncIterator

import httpx

from .config import Settings


class LLMError(Exception):
    pass


class ThinkFilter:
    """Drops a leading <think>...</think> block, which some local models put in the reply."""

    OPEN, CLOSE = "<think>", "</think>"

    def __init__(self):
        self.buffer = ""
        self.passing = False

    def feed(self, text: str) -> str:
        if self.passing:
            return text
        self.buffer += text
        start = self.buffer.lstrip()
        if start.startswith(self.OPEN):
            _, closed, rest = start.partition(self.CLOSE)
            if not closed:
                return ""
        elif self.OPEN.startswith(start):
            return ""  # too short to tell yet
        else:
            rest = start
        self.passing = True
        return rest

    def flush(self) -> str:
        start = self.buffer.lstrip()
        return "" if self.passing or start.startswith(self.OPEN) else start


class LLM:
    def __init__(self, settings: Settings):
        self.url = settings.base_url.rstrip("/") + "/chat/completions"
        self.model = settings.model
        headers = {"Authorization": f"Bearer {settings.api_key}"} if settings.api_key else {}
        # Local models can take minutes to read a long prompt before the first token.
        self.client = httpx.AsyncClient(headers=headers, timeout=httpx.Timeout(600, connect=10))
        self.slots = asyncio.Semaphore(settings.max_parallel)

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        await self.client.aclose()

    async def stream(self, messages: list[dict]) -> AsyncIterator[str]:
        body = {"model": self.model, "messages": messages, "stream": True}
        think = ThinkFilter()
        async with self.slots:
            try:
                async with self.client.stream("POST", self.url, json=body) as response:
                    if response.status_code != 200:
                        detail = (await response.aread()).decode(errors="replace")[:300]
                        raise LLMError(f"HTTP {response.status_code}: {detail}")
                    finished = False
                    async for line in response.aiter_lines():
                        if not line.startswith("data:"):
                            continue
                        data = line[5:].strip()
                        if data == "[DONE]":
                            finished = True
                            break
                        chunk = json.loads(data)
                        if chunk.get("error"):
                            raise LLMError(f"endpoint error: {chunk['error']}")
                        for choice in chunk.get("choices") or []:
                            finished = finished or bool(choice.get("finish_reason"))
                            if text := think.feed((choice.get("delta") or {}).get("content") or ""):
                                yield text
                    if not finished:
                        raise LLMError("the reply was cut off")
                    if text := think.flush():
                        yield text
            except (httpx.HTTPError, httpx.InvalidURL) as e:
                raise LLMError(f"cannot reach {self.url}: {e or type(e).__name__}") from e
            except json.JSONDecodeError as e:
                raise LLMError("the endpoint sent a line that is not JSON") from e
