"""Log scan: time extraction, preview cap, and the wide-match stop."""

import re
from pathlib import Path

import pytest

from app.log_scan import extract_time, read_head, scan_log


def _write(tmp_path: Path, lines: list[str]) -> Path:
    path = tmp_path / "trace.log"
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def _collect(path: Path, pattern: str, unit: str = "ps", **kwargs) -> list[dict]:
    return list(scan_log(path, pattern, unit, **kwargs))


def test_default_time_is_one_decimal_unit():
    assert extract_time("saw 1.5 ns later", "ps") == 1500
    assert extract_time("saw 1.5ns later", "ps") == 1500
    assert extract_time("saw 1.5nS later", "ps") == 1500
    assert extract_time("2.0us tick", "ps") == 2_000_000
    assert extract_time("1.0ms tick", "ps") == 1_000_000_000
    assert extract_time("@8ns tick", "ps", r"@([0-9]+)ns") == 8000
    # Two spaces, a second timestamp, or an integer picosecond is not a guess.
    assert extract_time("1.5  ns", "ps") is None
    assert extract_time("1.5ns and 2.0us", "ps") is None
    assert extract_time("@8000ps CPU opcode=ADD", "ps") is None
    assert extract_time("@8000ps CPU opcode=ADD", "ps", r"@([0-9]+)ps") == 8000
    assert extract_time("INFO link up", "ps") is None


def test_preview_and_events_skip_lines_without_time(tmp_path: Path):
    path = _write(tmp_path, [
        "INFO cpu trace opened",
        "@10.0ns CPU opcode=ADD rd=x1",
        "WARN dropped",
        "@20.0ns CPU opcode=LW rd=x2",
    ])
    messages = _collect(path, "CPU|INFO|WARN")
    kinds = [item["type"] for item in messages]
    assert kinds[-1] == "done"
    done = messages[-1]
    assert done["too_wide"] is False
    assert done["match_count"] == 4
    assert done["time_ambiguous"] is True
    assert done["timed_count"] == 2
    assert [event["time"] for event in done["events"]] == [10000, 20000]
    preview = next(item for item in messages if item["type"] == "preview")
    assert len(preview["matches"]) == 4
    assert preview["matches"][0]["time"] is None


def test_repeated_time_is_not_placed_at_zero(tmp_path: Path):
    path = _write(tmp_path, ["1.5ns then 2.5ns", "only 4.0ns"])
    done = _collect(path, ".")[-1]
    assert done["time_ambiguous"] is True
    assert [event["time"] for event in done["events"]] == [4000]
    assert all(event["time"] != 0 for event in done["events"])


def test_unique_custom_time_regex(tmp_path: Path):
    path = _write(tmp_path, ["@8000ps CPU opcode=ADD", "@9000ps CPU opcode=ADD"])
    done = _collect(path, "opcode=ADD", time_regex=r"@([0-9]+)ps")[-1]
    assert done["time_ambiguous"] is False
    assert [event["time"] for event in done["events"]] == [8000, 9000]


def test_fifo_story_time_regex_matches_once():
    sim = Path(__file__).resolve().parents[2] / "example" / "fifo_story" / "sim"
    rc = (sim / "waves.rc").read_text(encoding="utf-8")
    flags = re.findall(r"^#--addLog\b.*-time_regex\s+(\S+)", rc, re.M)
    assert len(flags) == 3
    assert len(set(flags)) == 1
    time_regex = flags[0]
    specs = [
        ("cpu_instr.log", "opcode=ADD rd", 8000),
        ("pcie_tlp.log", "CplD", 55000),
        ("amba_axi.log", "AXI AW", 20000),
    ]
    for name, pattern, first in specs:
        done = _collect(sim / name, pattern, time_regex=time_regex)[-1]
        assert done["time_ambiguous"] is False
        assert done["events"]
        assert done["events"][0]["time"] == first
        assert all(event["time"] > 0 for event in done["events"])
    pcie = _collect(sim / "pcie_tlp.log", "CplD", time_regex=time_regex)[-1]
    assert 90000 in [event["time"] for event in pcie["events"]]


def test_wide_pattern_stops_and_omits_events(tmp_path: Path):
    lines = [f"@{(index + 1) * 10}ps CPU opcode=NOP seq={index}" for index in range(30)]
    path = _write(tmp_path, lines)
    messages = _collect(path, ".*", preview_limit=5, event_limit=10)
    done = messages[-1]
    assert done["type"] == "done"
    assert done["too_wide"] is True
    assert done["match_count"] == 11
    assert done["events"] == []
    preview = next(item for item in messages if item["type"] == "preview")
    assert len(preview["matches"]) == 5
    # Stopped at the cap: the last line of a 30-line file was not a match we kept.
    assert preview["matches"][-1]["line"] == 5


def test_invalid_regex_raises(tmp_path: Path):
    path = _write(tmp_path, ["@1ps hello"])
    with pytest.raises(re.error):
        _collect(path, "(")
    with pytest.raises(re.error):
        _collect(path, "hello", time_regex="(")


def test_cancel_stops_before_the_end(tmp_path: Path):
    path = _write(tmp_path, [f"@{(index + 1)}ps hit {index}" for index in range(5000)])
    seen = {"n": 0}

    def cancel() -> bool:
        seen["n"] += 1
        return seen["n"] > 2

    messages = _collect(path, "hit", cancel=cancel)
    assert all(item["type"] != "done" or item["match_count"] < 5000 for item in messages)
    assert not any(item["type"] == "done" and item["match_count"] == 5000 for item in messages)


def test_head_does_not_need_the_whole_file(tmp_path: Path):
    path = _write(tmp_path, [f"line {index}" for index in range(50)])
    lines = read_head(path, limit=3)
    assert [item["text"] for item in lines] == ["line 0", "line 1", "line 2"]
