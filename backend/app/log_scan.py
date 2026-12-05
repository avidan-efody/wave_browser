"""
Stream a log file and collect regex matches without loading the whole file.

Wide patterns stop once they pass the event cap, so a `.*` against a huge log
returns a short sample instead of walking the rest of the file.
"""

from __future__ import annotations

import re
import time
from pathlib import Path
from typing import Callable, Iterator, Optional

PREVIEW_LIMIT = 200
EVENT_LIMIT = 2000
_CHUNK = 1024 * 1024
_LINE_CAP = 2000

_UNIT_PS = {
    "fs": 1e-3,
    "ps": 1.0,
    "ns": 1e3,
    "us": 1e6,
    "ms": 1e9,
    "s": 1e12,
}

# Decimal ns/us/ms. Used only when it matches a message exactly once.
# Keep this in sync with DEFAULT_TIME_REGEX in frontend/src/logs/time.ts.
DEFAULT_TIME_REGEX = r"[0-9]+\.[0-9]+[ ]{0,1}(ns|us|ms|nS|uS|mS)"

_NUMBER = re.compile(r"[0-9]+(?:\.[0-9]+)?")
_UNIT = re.compile(r"fs|ps|ns|us|µs|ms|s", re.IGNORECASE)
_ATTACHED = re.compile(
    r"([0-9]+(?:\.[0-9]+)?)[ ]{0,1}(fs|ps|ns|us|µs|ms|s)",
    re.IGNORECASE,
)


def _norm_unit(unit: Optional[str]) -> Optional[str]:
    if not unit:
        return None
    text = unit.lower().replace("µ", "u")
    return text


def to_db_time(value: float, unit: Optional[str], db_unit: str) -> int:
    """Convert a timestamp into the waveform database time unit."""
    src_name = _norm_unit(unit)
    if src_name is None:
        return int(round(value))
    src = _UNIT_PS.get(src_name)
    dst = _UNIT_PS.get(_norm_unit(db_unit) or "ps")
    if not src or not dst:
        return int(round(value))
    return int(round(value * src / dst))


def resolve_time_regex(time_regex: Optional[str]) -> re.Pattern[str]:
    text = (time_regex or "").strip() or DEFAULT_TIME_REGEX
    return re.compile(text)


def time_from_match(match: re.Match[str], db_unit: str) -> Optional[int]:
    """Read a number and unit from the one regex match. None when it has no number."""
    value: Optional[float] = None
    unit: Optional[str] = None
    for group in match.groups():
        if not group:
            continue
        if value is None and _NUMBER.fullmatch(group):
            value = float(group)
            continue
        if unit is None and _UNIT.fullmatch(group):
            unit = group
    attached = _ATTACHED.search(match.group(0))
    if attached:
        attached_value = float(attached.group(1))
        if value is None:
            value = attached_value
        if unit is None and value == attached_value:
            unit = attached.group(2)
    if value is None:
        return None
    return to_db_time(value, unit, db_unit)


def unique_time(line: str, compiled: re.Pattern[str], db_unit: str) -> tuple[Optional[int], bool]:
    """
    Return ``(time, ambiguous)``.

    ``ambiguous`` is true when the time regex matches zero times or more than
    once, or the single match has no number. A missing time is not time 0.
    """
    matches = [item for item in compiled.finditer(line) if item.end() > item.start()]
    if len(matches) != 1:
        return None, True
    value = time_from_match(matches[0], db_unit)
    if value is None:
        return None, True
    return value, False


def extract_time(line: str, db_unit: str, time_regex: Optional[str] = None) -> Optional[int]:
    """Time of the line when the time regex matches exactly once."""
    value, _ambiguous = unique_time(line, resolve_time_regex(time_regex), db_unit)
    return value


def _iter_lines(path: Path, cancel: Optional[Callable[[], bool]]) -> Iterator[tuple[int, str]]:
    line_no = 0
    pending = b""
    with path.open("rb") as handle:
        while True:
            if cancel is not None and cancel():
                return
            block = handle.read(_CHUNK)
            if not block:
                if pending:
                    line_no += 1
                    yield line_no, pending.decode("utf-8", "replace").replace("\r", "")[:_LINE_CAP]
                return
            pending += block
            parts = pending.split(b"\n")
            pending = parts.pop()
            for raw in parts:
                line_no += 1
                yield line_no, raw.decode("utf-8", "replace").replace("\r", "")[:_LINE_CAP]


def read_head(path: Path, limit: int = PREVIEW_LIMIT) -> list[dict]:
    """First `limit` lines. Stops reading once that many newlines are in hand."""
    capped = max(1, min(limit, 500))
    lines: list[dict] = []
    for line_no, text in _iter_lines(path, None):
        lines.append({"line": line_no, "text": text, "time": None})
        if len(lines) >= capped:
            break
    return lines


def scan_log(
    path: Path,
    pattern: str,
    db_unit: str,
    *,
    time_regex: Optional[str] = None,
    preview_limit: int = PREVIEW_LIMIT,
    event_limit: int = EVENT_LIMIT,
    cancel: Optional[Callable[[], bool]] = None,
) -> Iterator[dict]:
    """
    Yield NDJSON-ready objects:

    - ``{"type": "preview", "matches": [...]}`` one or more times
    - ``{"type": "done", ...}`` once, unless the scan is cancelled
    - ``{"type": "error", "detail": "..."}`` on timeout
    """
    regex = re.compile(pattern)
    time_re = resolve_time_regex(time_regex)
    preview_cap = max(1, min(preview_limit, 500))
    event_cap = max(1, min(event_limit, EVENT_LIMIT))
    preview: list[dict] = []
    events: list[dict] = []
    match_count = 0
    time_ambiguous = False
    preview_sent_full = False
    last_flushed = 0
    started = time.monotonic()

    def preview_msg() -> dict:
        return {"type": "preview", "matches": list(preview)}

    for line_no, text in _iter_lines(path, cancel):
        if cancel is not None and line_no % 200 == 0 and cancel():
            return
        if line_no % 200 == 0 and time.monotonic() - started > 180:
            yield {"type": "error", "detail": "Search timed out"}
            return
        if regex.search(text) is None:
            if line_no % 5000 == 0 and preview and not preview_sent_full and len(preview) != last_flushed:
                last_flushed = len(preview)
                yield preview_msg()
            continue
        match_count += 1
        parsed, ambiguous = unique_time(text, time_re, db_unit)
        if ambiguous:
            time_ambiguous = True
        if len(preview) < preview_cap:
            preview.append({"line": line_no, "text": text, "time": parsed})
        if parsed is not None and len(events) < event_cap:
            events.append({"time": parsed, "text": text[:240]})
        if len(preview) >= preview_cap and not preview_sent_full:
            preview_sent_full = True
            last_flushed = len(preview)
            yield preview_msg()
        if match_count > event_cap:
            yield {
                "type": "done",
                "match_count": match_count,
                "too_wide": True,
                "timed_count": 0,
                "time_ambiguous": time_ambiguous,
                "events": [],
            }
            return

    if not preview_sent_full or len(preview) != last_flushed:
        yield preview_msg()
    events.sort(key=lambda item: item["time"])
    yield {
        "type": "done",
        "match_count": match_count,
        "too_wide": False,
        "timed_count": len(events),
        "time_ambiguous": time_ambiguous,
        "events": events,
    }
