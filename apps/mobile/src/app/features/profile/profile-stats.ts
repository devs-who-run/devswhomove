import type { Activity, Profile, ProfileSocial } from '@devs-who-move/shared-models';

/** What `GET /api/profiles/:username` answers. */
export interface ProfileResponse {
  profile: Profile;
  activities: Activity[];
  social?: ProfileSocial;
}

export interface ProfileTotals {
  sessions: number;
  /** Kilometres. */
  distance: number;
  /** Minutes. */
  minutes: number;
  sports: number;
}

/** Totals over every activity, as the web profile header shows them. */
export function totals(activities: readonly Activity[]): ProfileTotals {
  return {
    sessions: activities.length,
    distance: activities.reduce((sum, activity) => sum + (activity.distance || 0), 0),
    minutes: activities.reduce((sum, activity) => sum + activity.duration, 0),
    sports: new Set(activities.map((activity) => activity.sport)).size,
  };
}

/** Midnight of the Monday that starts `today`'s week, local time. */
export function weekStart(today: Date): Date {
  const start = new Date(today);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  return start;
}

const DAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export interface WeekDay {
  label: string;
  name: string;
  minutes: number;
  /** 0 to 100, against the busiest day or an hour, whichever is more. */
  height: number;
  today: boolean;
}

export interface WeekSummary {
  sessions: number;
  minutes: number;
  distance: number;
  days: WeekDay[];
}

/** This week, Monday to Sunday, as the web feed's week banner counts it. */
export function thisWeek(activities: readonly Activity[], today: Date): WeekSummary {
  const start = weekStart(today);
  const end = new Date(start);
  end.setDate(start.getDate() + 7);
  const week = activities.filter((activity) => {
    const at = new Date(activity.occurredAt);
    return at >= start && at < end;
  });
  const minutes = Array<number>(7).fill(0);
  for (const activity of week) minutes[(new Date(activity.occurredAt).getDay() + 6) % 7]! += activity.duration;
  const max = Math.max(60, ...minutes);
  const todayIndex = (today.getDay() + 6) % 7;
  return {
    sessions: week.length,
    minutes: week.reduce((sum, activity) => sum + activity.duration, 0),
    distance: week.reduce((sum, activity) => sum + (activity.distance || 0), 0),
    days: minutes.map((value, index) => ({
      label: DAYS[index]!,
      name: DAY_NAMES[index]!,
      minutes: value,
      height: Math.round((value / max) * 100),
      today: index === todayIndex,
    })),
  };
}

/** Activities this calendar month. */
export function thisMonth(activities: readonly Activity[], today: Date): number {
  return activities.filter((activity) => {
    const at = new Date(activity.occurredAt);
    return at.getFullYear() === today.getFullYear() && at.getMonth() === today.getMonth();
  }).length;
}

const dayKey = (date: Date) => `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

/** Consecutive days with movement, ending today, or yesterday so the streak survives until tonight. */
export function streak(activities: readonly Activity[], today: Date): number {
  const days = new Set(activities.map((activity) => dayKey(new Date(activity.occurredAt))));
  const cursor = new Date(today);
  if (!days.has(dayKey(cursor))) cursor.setDate(cursor.getDate() - 1);
  let count = 0;
  while (days.has(dayKey(cursor))) {
    count++;
    cursor.setDate(cursor.getDate() - 1);
  }
  return count;
}

/** Up to two initials, for a profile with no avatar. */
export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
}

/** A number to at most one decimal, without a trailing zero. */
export const oneDecimal = (value: number) => String(Number(value.toFixed(1)));
