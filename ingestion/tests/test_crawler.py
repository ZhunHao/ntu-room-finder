import json
from hashlib import sha256

import httpx
import pytest
import respx

from ntu_room_finder_ingest.crawler import CrawlClient, crawl_all


@pytest.mark.asyncio
@respx.mock
async def test_retries_transient_response_and_checkpoints(tmp_path) -> None:
    route = respx.post("https://wish.wis.ntu.edu.sg/webexe/owa/aus_schedule.main_display1")
    route.side_effect = [httpx.Response(503), httpx.Response(200, text="<html>ok</html>")]
    client = CrawlClient(
        tmp_path / "checkpoint.json", tmp_path / "raw", delay_seconds=0, jitter=lambda: 0
    )
    result = await client.fetch_programme("2026;1", "CSC;;1;F")
    assert result == "<html>ok</html>"
    assert route.call_count == 2
    raw_name = f"{sha256(b'CSC;;1;F').hexdigest()}.html"
    state = json.loads((tmp_path / "checkpoint.json").read_text())
    assert state["completed"] == {"CSC;;1;F": raw_name}
    assert (tmp_path / "raw" / raw_name).read_text() == "<html>ok</html>"

    resumed = CrawlClient(
        tmp_path / "checkpoint.json", tmp_path / "raw", delay_seconds=0, jitter=lambda: 0
    )
    assert await resumed.fetch_programme("2026;1", "CSC;;1;F") == "<html>ok</html>"
    assert route.call_count == 2


@pytest.mark.asyncio
@respx.mock
async def test_crawl_all_skips_completed_and_returns_all(tmp_path) -> None:
    valid_schedule = (
        "<table><tr><td>SC1003</td><td>COMPUTATIONAL THINKING</td></tr></table>"
        "<table><tr><th>INDEX</th><th>TYPE</th><th>GROUP</th><th>DAY</th><th>TIME</th><th>VENUE</th><th>REMARK</th></tr>"
        "<tr><td>70211</td><td>LEC</td><td>LE</td><td>MON</td><td>1030-1220</td><td>LT27</td><td></td></tr></table>"
    )
    checkpoint = tmp_path / "checkpoint.json"
    raw_dir = tmp_path / "raw"

    raw_dir.mkdir(parents=True, exist_ok=True)
    acc_name = f"{sha256(b'ACC;;1;F').hexdigest()}.html"
    (raw_dir / acc_name).write_text(valid_schedule)
    checkpoint.write_text(json.dumps({"completed": {"ACC;;1;F": acc_name}}))

    route = respx.post("https://wish.wis.ntu.edu.sg/webexe/owa/aus_schedule.main_display1")
    route.side_effect = [
        httpx.Response(200, text=valid_schedule),
        httpx.Response(200, text=valid_schedule),
    ]

    programme_values = ("ACC;;1;F", "CSC;;1;F", "EEE;;1;F")
    results = await crawl_all(
        "2026;1",
        programme_values,
        checkpoint,
        raw_dir,
        delay_seconds=0,
        jitter=lambda: 0,
    )

    assert route.call_count == 2
    assert set(results.keys()) == set(programme_values)
    assert results["ACC;;1;F"] == valid_schedule
    assert results["CSC;;1;F"] == valid_schedule
    assert results["EEE;;1;F"] == valid_schedule


@pytest.mark.asyncio
@respx.mock
async def test_crawl_all_refetches_corrupt_cached_file(tmp_path) -> None:
    valid_schedule = (
        "<table><tr><td>SC1003</td><td>COMPUTATIONAL THINKING</td></tr></table>"
        "<table><tr><th>INDEX</th><th>TYPE</th><th>GROUP</th><th>DAY</th><th>TIME</th><th>VENUE</th><th>REMARK</th></tr>"
        "<tr><td>70211</td><td>LEC</td><td>LE</td><td>MON</td><td>1030-1220</td><td>LT27</td><td></td></tr></table>"
    )
    checkpoint = tmp_path / "checkpoint.json"
    raw_dir = tmp_path / "raw"

    raw_dir.mkdir(parents=True, exist_ok=True)
    acc_name = f"{sha256(b'ACC;;1;F').hexdigest()}.html"
    (raw_dir / acc_name).write_text("corrupted content without valid tables")
    checkpoint.write_text(json.dumps({"completed": {"ACC;;1;F": acc_name}}))

    route = respx.post("https://wish.wis.ntu.edu.sg/webexe/owa/aus_schedule.main_display1")
    route.side_effect = [httpx.Response(200, text=valid_schedule)]

    results = await crawl_all(
        "2026;1",
        ("ACC;;1;F",),
        checkpoint,
        raw_dir,
        delay_seconds=0,
        jitter=lambda: 0,
    )

    assert route.call_count == 1
    assert results["ACC;;1;F"] == valid_schedule
    assert (raw_dir / acc_name).read_text() == valid_schedule


@pytest.mark.asyncio
@respx.mock
async def test_crawl_all_raises_if_unrecognized_result(tmp_path) -> None:
    checkpoint = tmp_path / "checkpoint.json"
    raw_dir = tmp_path / "raw"

    route = respx.post("https://wish.wis.ntu.edu.sg/webexe/owa/aus_schedule.main_display1")
    route.side_effect = [httpx.Response(200, text="<html><body>broken schedule</body></html>")]

    with pytest.raises(ValueError, match="lacks recognized parsed or valid-empty result"):
        await crawl_all(
            "2026;1",
            ("CSC;;1;F",),
            checkpoint,
            raw_dir,
            delay_seconds=0,
            jitter=lambda: 0,
        )
