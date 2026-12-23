import type { Activity, Sport, Visibility } from '@devs-who-move/shared-models';

/**
 * What the activity form edits: text fields as the strings typed, so a half-typed "1:" is kept
 * rather than turned into NaN, and parsed once on save.
 */
export interface ActivityFormModel {
  title: string;
  sport: Sport;
  /** `YYYY-MM-DD`, local. */
  date: string;
  /** `HH:MM`, 24-hour, local. */
  time: string;
  /** Minutes ("45", "45.5") or hours and minutes ("1:05"). */
  duration: string;
  /** Kilometres, optional. A comma works as the decimal point. */
  distance: string;
  notes: string;
  public: boolean;
  /** AT Protocol accounts confirm that the activity is written to their public repository. */
  publicDisclosure: boolean;
}

/** What `POST /api/activities` takes. */
export interface ActivityPayload {
  title: string;
  sport: Sport;
  occurredAt: string;
  duration: number;
  distance: number | null;
  notes: string;
  visibility: Visibility;
}

/** The API's limits (`apps/api/src/index.ts` `saveActivity`), as the web form uses them. */
export const LIMITS = {
  title: 100,
  notes: 2000,
  minDuration: 1,
  maxDuration: 1440,
  maxDistance: 2000,
} as const;

/** Sports with nothing to measure in kilometres: the form hides distance and sends none. */
const NO_DISTANCE: readonly Sport[] = ['Strength', 'Tennis'];
export const hasDistance = (sport: Sport) => !NO_DISTANCE.includes(sport);

const pad = (n: number) => String(n).padStart(2, '0');

/** A local calendar day as `YYYY-MM-DD`. */
export const localDay = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** A local time of day as `HH:MM`. */
export const localTime = (date: Date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;

/** Today, or `days` before it, as `YYYY-MM-DD`. */
export function dayOffset(days: number, now = new Date()): string {
  const date = new Date(now);
  date.setDate(date.getDate() - days);
  return localDay(date);
}

/** Minutes from "45", "45.5", "45,5" or "1:05"; null when it is neither. */
export function parseDuration(text: string): number | null {
  const value = text.trim();
  const clock = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (clock) {
    const minutes = Number(clock[2]);
    return minutes < 60 ? Number(clock[1]) * 60 + minutes : null;
  }
  if (!/^\d+([.,]\d+)?$/.test(value)) return null;
  return Number(value.replace(',', '.'));
}

/** Kilometres, null for an empty field, NaN for something that is not a number. */
export function parseDistance(text: string): number | null {
  const value = text.trim();
  if (!value) return null;
  if (!/^\d+([.,]\d+)?$/.test(value)) return NaN;
  return Number(value.replace(',', '.'));
}

/** The local date and time as a Date, or null when either part is not a real one. */
export function parseWhen(day: string, time: string): Date | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day.trim());
  const t = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!d || !t) return null;
  const [year, month, date, hours, minutes] = [d[1], d[2], d[3], t[1], t[2]].map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  if (hours > 23 || minutes > 59) return null;
  const result = new Date(year, month - 1, date, hours, minutes);
  // Date normalizes what does not exist: 2026-02-31 rolls into March, a time skipped by a
  // daylight-saving change moves an hour on, and years 0-99 become 1900-1999. Reject all of them.
  return result.getFullYear() === year &&
    result.getMonth() === month - 1 &&
    result.getDate() === date &&
    result.getHours() === hours &&
    result.getMinutes() === minutes
    ? result
    : null;
}

/** Duration as the form shows it: whole minutes plainly, otherwise to a tenth. */
const durationText = (minutes: number) => String(Math.round(minutes * 10) / 10);

export function emptyActivity(now = new Date(), visibility: Visibility = 'private'): ActivityFormModel {
  return {
    title: '',
    sport: 'Running',
    date: localDay(now),
    time: localTime(now),
    duration: '',
    distance: '',
    notes: '',
    public: visibility === 'public',
    publicDisclosure: false,
  };
}

export function fromActivity(activity: Activity): ActivityFormModel {
  const when = new Date(activity.occurredAt);
  return {
    title: activity.title,
    sport: activity.sport,
    date: localDay(when),
    time: localTime(when),
    duration: durationText(activity.duration),
    distance: activity.distance === null ? '' : String(Number(activity.distance.toFixed(2))),
    notes: activity.notes,
    public: activity.visibility === 'public',
    publicDisclosure: true,
  };
}

/**
 * The edit to send for a valid form: only the fields that differ from the activity as it was
 * opened, so an unchanged time keeps its exact instant and an unchanged visibility is left alone.
 */
export function changedFields(
  opened: ActivityFormModel,
  model: ActivityFormModel,
): Partial<ActivityPayload> {
  const changes: Partial<ActivityPayload> = {};
  if (model.title.trim() !== opened.title.trim()) changes.title = model.title.trim();
  if (model.sport !== opened.sport) changes.sport = model.sport;
  if (model.date !== opened.date || model.time !== opened.time)
    changes.occurredAt = parseWhen(model.date, model.time)!.toISOString();
  if (parseDuration(model.duration) !== parseDuration(opened.duration))
    changes.duration = parseDuration(model.duration)!;
  const distance = hasDistance(model.sport) ? parseDistance(model.distance) : null;
  const openedDistance = hasDistance(opened.sport) ? parseDistance(opened.distance) : null;
  if (distance !== openedDistance) changes.distance = distance;
  if (model.notes.trim() !== opened.notes.trim()) changes.notes = model.notes.trim();
  if (model.public !== opened.public) changes.visibility = model.public ? 'public' : 'private';
  return changes;
}

/** The request body for a valid form. */
export function toPayload(model: ActivityFormModel): ActivityPayload {
  return {
    title: model.title.trim(),
    sport: model.sport,
    occurredAt: parseWhen(model.date, model.time)!.toISOString(),
    duration: parseDuration(model.duration)!,
    distance: hasDistance(model.sport) ? parseDistance(model.distance) : null,
    notes: model.notes.trim(),
    visibility: model.public ? 'public' : 'private',
  };
}
