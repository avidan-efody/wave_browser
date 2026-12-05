/**
 * Message time for a log line.
 * The same rule is implemented in backend/app/log_scan.py.
 *
 * The default pattern is the message time only when it matches exactly once.
 * A capture group that is a bare number is already in the database time unit.
 * Otherwise the number and unit are read from that one match.
 */

const UNIT_PS: Record<string, number> = {
  fs: 1e-3,
  ps: 1,
  ns: 1e3,
  us: 1e6,
  ms: 1e9,
  s: 1e12,
};

/** Decimal nanoseconds, microseconds, or milliseconds, with at most one space before the unit. */
export const DEFAULT_TIME_REGEX = '[0-9]+\\.[0-9]+[ ]{0,1}(ns|us|ms|nS|uS|mS)';

const ATTACHED_TIME = /([0-9]+(?:\.[0-9]+)?)[ ]{0,1}(fs|ps|ns|us|µs|ms|s)/i;
const NUMBER_TEXT = /^[0-9]+(?:\.[0-9]+)?$/;
const UNIT_TEXT = /^(?:fs|ps|ns|us|µs|ms|s)$/i;

function normUnit(unit: string | undefined): string | null {
  if (!unit) return null;
  return unit.toLowerCase().replace('µ', 'u');
}

function toDb(value: number, unit: string | undefined, dbUnit: string): number {
  const srcName = normUnit(unit);
  if (!srcName) return Math.round(value);
  const src = UNIT_PS[srcName];
  const dst = UNIT_PS[normUnit(dbUnit) ?? 'ps'];
  if (!src || !dst) return Math.round(value);
  return Math.round((value * src) / dst);
}

export function resolveTimeRegex(timeRegex?: string | null): string {
  const text = timeRegex?.trim() || DEFAULT_TIME_REGEX;
  try {
    // Validate only. Matching uses a fresh global expression.
    new RegExp(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid regex';
    throw new Error(`Invalid time regex: ${message}`);
  }
  return text;
}

function timeFromMatch(match: RegExpExecArray, dbUnit: string): number | null {
  let value: number | null = null;
  let unit: string | undefined;
  for (let index = 1; index < match.length; index += 1) {
    const group = match[index];
    if (group == null || group === '') continue;
    if (value == null && NUMBER_TEXT.test(group)) {
      value = Number(group);
      continue;
    }
    if (!unit && UNIT_TEXT.test(group)) unit = group;
  }
  const attached = match[0].match(ATTACHED_TIME);
  if (attached) {
    const attachedValue = Number(attached[1]);
    if (value == null) value = attachedValue;
    if (!unit && value === attachedValue) unit = attached[2];
  }
  if (value == null || !Number.isFinite(value)) return null;
  return toDb(value, unit, dbUnit);
}

export type TimeMatch =
  | { ok: true; time: number }
  | { ok: false; reason: 'none' | 'many' | 'invalid' };

/** Accept the time only when `timeRegex` matches this line exactly once. */
export function matchMessageTime(line: string, timeRegex: string, dbUnit: string): TimeMatch {
  let regex: RegExp;
  try {
    regex = new RegExp(timeRegex, 'g');
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  const matches: RegExpExecArray[] = [];
  let found: RegExpExecArray | null;
  while ((found = regex.exec(line))) {
    if (found[0] === '') {
      regex.lastIndex += 1;
      if (regex.lastIndex > line.length) break;
      continue;
    }
    matches.push(found);
    if (matches.length > 1) break;
  }
  if (matches.length === 0) return { ok: false, reason: 'none' };
  if (matches.length > 1) return { ok: false, reason: 'many' };
  const time = timeFromMatch(matches[0], dbUnit);
  if (time == null) return { ok: false, reason: 'none' };
  return { ok: true, time };
}

export function extractTime(line: string, dbUnit: string, timeRegex?: string | null): number | null {
  const hit = matchMessageTime(line, resolveTimeRegex(timeRegex), dbUnit);
  return hit.ok ? hit.time : null;
}

/** Drop a leading timestamp so the value column can show the message. */
export function stripTimePrefix(line: string): string {
  return line
    .replace(/^@\s*\d+(?:\.\d+)?\s*(?:fs|ps|ns|us|µs|ms|s)?\s*/i, '')
    .replace(/^\[\s*\d+(?:\.\d+)?\s*(?:fs|ps|ns|us|µs|ms|s)?\s*\]\s*/i, '')
    .replace(/^(?:time|t)\s*[:=]\s*\d+(?:\.\d+)?\s*(?:fs|ps|ns|us|µs|ms|s)?\s*/i, '')
    .replace(/^\d+(?:\.\d+)?\s*(?:fs|ps|ns|us|µs|ms|s)\s+/i, '');
}
