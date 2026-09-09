import asyncio
import json
import random
from collections.abc import Callable
from hashlib import sha256
from pathlib import Path

import httpx

from .timetable import parse_programme_page

SCHEDULE_URL = "https://wish.wis.ntu.edu.sg/webexe/owa/aus_schedule.main_display1"


class CrawlClient:
    def __init__(
        self,
        checkpoint: Path,
        raw_dir: Path,
        delay_seconds: float = 0.75,
        jitter: Callable[[], float] | None = None,
    ) -> None:
        self.checkpoint = checkpoint
        self.raw_dir = raw_dir
        self.delay_seconds = delay_seconds
        self.jitter = jitter or (lambda: random.uniform(0.10, 0.50))
        self.semaphore = asyncio.Semaphore(3)
        self.checkpoint_lock = asyncio.Lock()

    async def fetch_programme(self, acadsem: str, programme: str, force: bool = False) -> str:
        if not force:
            cached = self._cached_body(programme)
            if cached is not None:
                return cached
        async with self.semaphore, httpx.AsyncClient(timeout=30, follow_redirects=True) as client:
            for attempt in range(3):
                try:
                    response = await client.post(
                        SCHEDULE_URL,
                        data={
                            "acadsem": acadsem,
                            "r_course_yr": programme,
                            "boption": "CLoad",
                            "staff_access": "false",
                        },
                    )
                except httpx.TransportError:
                    if attempt == 2:
                        raise
                    await asyncio.sleep((2**attempt) + self.delay_seconds + self.jitter())
                    continue

                if response.status_code not in {429, 500, 502, 503, 504}:
                    response.raise_for_status()
                    await self._save_success(programme, response.text)
                    await asyncio.sleep(self.delay_seconds + self.jitter())
                    return response.text
                await asyncio.sleep((2**attempt) + self.delay_seconds + self.jitter())
        raise RuntimeError(f"programme fetch failed: {programme}")

    def _state(self) -> dict:
        if not self.checkpoint.exists():
            return {"completed": {}}
        try:
            data = json.loads(self.checkpoint.read_text())
            if isinstance(data, dict):
                if "completed" not in data or not isinstance(data["completed"], dict):
                    data["completed"] = {}
                return data
        except (json.JSONDecodeError, OSError):
            return {"completed": {}}
        return {"completed": {}}

    def _cached_body(self, programme: str) -> str | None:
        raw_name = self._state().get("completed", {}).get(programme)
        raw_path = self.raw_dir / raw_name if raw_name else None
        return raw_path.read_text() if raw_path and raw_path.exists() else None

    async def _save_success(self, programme: str, body: str) -> None:
        async with self.checkpoint_lock:
            raw_name = f"{sha256(programme.encode()).hexdigest()}.html"
            self.raw_dir.mkdir(parents=True, exist_ok=True)
            (self.raw_dir / raw_name).write_text(body)
            state = self._state()
            state.setdefault("completed", {})[programme] = raw_name
            self.checkpoint.parent.mkdir(parents=True, exist_ok=True)
            temporary = self.checkpoint.with_suffix(".tmp")
            temporary.write_text(json.dumps(state, indent=2, sort_keys=True) + "\n")
            temporary.replace(self.checkpoint)


async def crawl_all(
    acadsem: str,
    programme_values: tuple[str, ...] | list[str],
    checkpoint: Path,
    raw_dir: Path,
    delay_seconds: float = 0.75,
    jitter: Callable[[], float] | None = None,
    client: CrawlClient | None = None,
) -> dict[str, str]:
    if client is None:
        client = CrawlClient(checkpoint, raw_dir, delay_seconds=delay_seconds, jitter=jitter)

    results: dict[str, str] = {}
    to_fetch: list[tuple[str, bool]] = []
    unique_programmes = tuple(dict.fromkeys(programme_values))

    for prog in unique_programmes:
        cached = client._cached_body(prog)
        if cached is not None:
            try:
                parse_programme_page(cached)
                results[prog] = cached
                continue
            except ValueError:
                to_fetch.append((prog, True))
        else:
            to_fetch.append((prog, False))

    if to_fetch:
        tasks = [client.fetch_programme(acadsem, prog, force=force) for prog, force in to_fetch]
        fetched_bodies = await asyncio.gather(*tasks)
        for (prog, _), body in zip(to_fetch, fetched_bodies, strict=True):
            results[prog] = body

    for prog in unique_programmes:
        body = results.get(prog)
        if body is None:
            raise ValueError(f"missing result for programme: {prog}")
        try:
            parse_programme_page(body)
        except ValueError as exc:
            raise ValueError(
                f"programme {prog} lacks recognized parsed or valid-empty result: {exc}"
            ) from exc

    return results
