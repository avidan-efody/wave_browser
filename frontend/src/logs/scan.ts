/**
 * Client-side log scan for logs shipped with the demo.
 * Remote logs go through /api/logs/search so a huge file stays on the server.
 */

import { matchMessageTime, resolveTimeRegex } from './time';

export const PREVIEW_LIMIT = 200;
export const EVENT_LIMIT = 2000;

export interface LogLine {
  line: number;
  text: string;
  time: number | null;
}

export interface LogEvent {
  time: number;
  text: string;
}

export interface LogDone {
  match_count: number;
  too_wide: boolean;
  timed_count: number;
  /** A message line had zero time matches or more than one. */
  time_ambiguous: boolean;
  events: LogEvent[];
}

function compile(pattern: string): RegExp {
  try {
    return new RegExp(pattern);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid regex';
    throw new Error(`Invalid regex: ${message}`);
  }
}

function lineTime(row: string, timeUnit: string, timeRegex: string): { time: number | null; ambiguous: boolean } {
  const hit = matchMessageTime(row, timeRegex, timeUnit);
  if (!hit.ok) return { time: null, ambiguous: true };
  return { time: hit.time, ambiguous: false };
}

export function headLines(
  text: string,
  timeUnit: string,
  limit = PREVIEW_LIMIT,
  timeRegex?: string | null,
): LogLine[] {
  const resolved = resolveTimeRegex(timeRegex);
  const lines: LogLine[] = [];
  const parts = text.split('\n');
  for (let index = 0; index < parts.length && lines.length < limit; index += 1) {
    const row = parts[index].replace(/\r$/, '');
    if (index === parts.length - 1 && row === '') break;
    const timed = lineTime(row, timeUnit, resolved);
    lines.push({
      line: index + 1,
      text: row.slice(0, 2000),
      time: timed.time,
    });
  }
  return lines;
}

export function scanText(
  text: string,
  pattern: string,
  timeUnit: string,
  timeRegex?: string | null,
): { preview: LogLine[]; done: LogDone } {
  const regex = compile(pattern);
  const resolved = resolveTimeRegex(timeRegex);
  const preview: LogLine[] = [];
  const events: LogEvent[] = [];
  let matchCount = 0;
  let timeAmbiguous = false;
  const parts = text.split('\n');
  for (let index = 0; index < parts.length; index += 1) {
    const row = parts[index].replace(/\r$/, '').slice(0, 2000);
    if (index === parts.length - 1 && row === '') continue;
    if (!regex.test(row)) continue;
    matchCount += 1;
    const timed = lineTime(row, timeUnit, resolved);
    if (timed.ambiguous) timeAmbiguous = true;
    if (preview.length < PREVIEW_LIMIT) {
      preview.push({ line: index + 1, text: row, time: timed.time });
    }
    if (timed.time != null && events.length < EVENT_LIMIT) {
      events.push({ time: timed.time, text: row.slice(0, 240) });
    }
    if (matchCount > EVENT_LIMIT) {
      return {
        preview,
        done: { match_count: matchCount, too_wide: true, timed_count: 0, time_ambiguous: timeAmbiguous, events: [] },
      };
    }
  }
  events.sort((a, b) => a.time - b.time);
  return {
    preview,
    done: {
      match_count: matchCount,
      too_wide: false,
      timed_count: events.length,
      time_ambiguous: timeAmbiguous,
      events,
    },
  };
}

/** Yield between chunks so typing in the filter is not blocked on a long scan. */
export async function scanTextProgressive(
  text: string,
  pattern: string,
  timeUnit: string,
  signal: AbortSignal,
  onPreview: (lines: LogLine[]) => void,
  timeRegex?: string | null,
): Promise<LogDone> {
  const regex = compile(pattern);
  const resolved = resolveTimeRegex(timeRegex);
  const preview: LogLine[] = [];
  const events: LogEvent[] = [];
  let matchCount = 0;
  let timeAmbiguous = false;
  let flushed = 0;
  const parts = text.split('\n');
  for (let index = 0; index < parts.length; index += 1) {
    if (index % 400 === 0) {
      if (signal.aborted) throw new DOMException('aborted', 'AbortError');
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (signal.aborted) throw new DOMException('aborted', 'AbortError');
      if (preview.length !== flushed) {
        flushed = preview.length;
        onPreview(preview.slice());
      }
    }
    const row = parts[index].replace(/\r$/, '').slice(0, 2000);
    if (index === parts.length - 1 && row === '') continue;
    if (!regex.test(row)) continue;
    matchCount += 1;
    const timed = lineTime(row, timeUnit, resolved);
    if (timed.ambiguous) timeAmbiguous = true;
    if (preview.length < PREVIEW_LIMIT) {
      preview.push({ line: index + 1, text: row, time: timed.time });
    }
    if (timed.time != null && events.length < EVENT_LIMIT) {
      events.push({ time: timed.time, text: row.slice(0, 240) });
    }
    if (matchCount > EVENT_LIMIT) {
      onPreview(preview.slice());
      return { match_count: matchCount, too_wide: true, timed_count: 0, time_ambiguous: timeAmbiguous, events: [] };
    }
  }
  onPreview(preview.slice());
  events.sort((a, b) => a.time - b.time);
  return {
    match_count: matchCount,
    too_wide: false,
    timed_count: events.length,
    time_ambiguous: timeAmbiguous,
    events,
  };
}
