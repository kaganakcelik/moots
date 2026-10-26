/**
 * Time-zone helpers.
 *
 * The server stores and compares instants (UTC `Date`s). Anything a person
 * sees or feels ("7pm tonight", quiet hours) is in the product's local zone,
 * and these helpers are the only place that conversion happens.
 */

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: string;
}

/** Breaks an instant into calendar fields as seen in `timeZone`. */
export function localParts(date: Date, timeZone: string): LocalParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')),
    minute: Number(get('minute')),
    weekday: get('weekday').toLowerCase(),
  };
}

export interface QuietHours {
  /** Local hour quiet time begins, inclusive (e.g. 23). */
  start: number;
  /** Local hour quiet time ends, exclusive (e.g. 8). */
  end: number;
  timeZone: string;
}

/** True when `date` falls inside quiet hours. Handles windows that cross midnight. */
export function isQuietTime(date: Date, quiet: QuietHours): boolean {
  const { hour } = localParts(date, quiet.timeZone);
  return quiet.start > quiet.end
    ? hour >= quiet.start || hour < quiet.end
    : hour >= quiet.start && hour < quiet.end;
}

/**
 * Returns `date` unchanged if it is outside quiet hours, otherwise the moment
 * quiet hours end. Off by an hour across a daylight-saving change, which only
 * shifts a nudge slightly and is not worth a date library.
 */
export function deferPastQuietHours(date: Date, quiet: QuietHours): Date {
  if (!isQuietTime(date, quiet)) return date;
  const { hour, minute } = localParts(date, quiet.timeZone);
  const hoursUntilEnd = hour >= quiet.end ? 24 - hour + quiet.end : quiet.end - hour;
  const ms = (hoursUntilEnd * 60 - minute) * 60_000;
  // Drop seconds so the result lands exactly on the hour.
  return new Date(Math.floor(date.getTime() / 60_000) * 60_000 + ms);
}

/** "7pm" or "6:30pm". */
function clockText(hour: number, minute: number): string {
  const suffix = hour >= 12 ? 'pm' : 'am';
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return minute === 0 ? `${h}${suffix}` : `${h}:${String(minute).padStart(2, '0')}${suffix}`;
}

const FULL_WEEKDAY: Record<string, string> = {
  sun: 'sunday',
  mon: 'monday',
  tue: 'tuesday',
  wed: 'wednesday',
  thu: 'thursday',
  fri: 'friday',
  sat: 'saturday',
};

/**
 * Describes a time the way a friend would text it, relative to `now`:
 * "7pm tonight", "3pm today", "tomorrow at 6:30pm", "saturday at 4pm".
 * Weekdays are spelled out: "sat" reads as shorthand in an invite.
 */
export function describeWhen(when: Date, now: Date, timeZone: string): string {
  const w = localParts(when, timeZone);
  const n = localParts(now, timeZone);
  const clock = clockText(w.hour, w.minute);

  // Compare calendar days in the local zone, not 24-hour spans.
  const dayNumber = (p: LocalParts) => Date.UTC(p.year, p.month - 1, p.day) / 86_400_000;
  const daysAhead = dayNumber(w) - dayNumber(n);

  if (daysAhead === 0) return w.hour >= 17 ? `${clock} tonight` : `${clock} today`;
  if (daysAhead === 1) return `tomorrow at ${clock}`;
  return `${FULL_WEEKDAY[w.weekday] ?? w.weekday} at ${clock}`;
}

/** True when both instants fall on the same calendar day in `timeZone`. */
export function isSameLocalDay(a: Date, b: Date, timeZone: string): boolean {
  const x = localParts(a, timeZone);
  const y = localParts(b, timeZone);
  return x.year === y.year && x.month === y.month && x.day === y.day;
}

/** A full local timestamp for the agent's context, e.g. "Mon 2026-10-12 18:05". */
export function localStamp(date: Date, timeZone: string): string {
  const p = localParts(date, timeZone);
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = p.weekday.charAt(0).toUpperCase() + p.weekday.slice(1);
  return `${day} ${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`;
}

/** The zone's offset from UTC at `date`, e.g. "-05:00". Lets the agent write ISO times. */
export function utcOffset(date: Date, timeZone: string): string {
  const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
    .formatToParts(date)
    .find((p) => p.type === 'timeZoneName')?.value;
  // "GMT-05:00" in most zones; plain "GMT" when the offset is zero.
  return name && name.length > 3 ? name.slice(3) : '+00:00';
}
