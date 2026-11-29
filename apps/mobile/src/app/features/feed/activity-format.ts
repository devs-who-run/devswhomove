import type { Activity } from '@devs-who-move/shared-models';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Nov 29, 7:05 AM", as the web app's `date: 'MMM d, h:mm a'`, in the device's time zone. */
export function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${MONTHS[date.getMonth()]} ${date.getDate()}, ${hours % 12 || 12}:${minutes} ${hours < 12 ? 'AM' : 'PM'}`;
}

/** Minutes per kilometre as "5:30", for runs and walks with a distance. */
export function formatPace(activity: Pick<Activity, 'duration' | 'distance'>): string | null {
  if (!activity.distance) return null;
  const seconds = Math.round((activity.duration * 60) / activity.distance);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} /km`;
}

/** Kilometres per hour to one decimal, for rides with a distance. */
export function formatSpeed(activity: Pick<Activity, 'duration' | 'distance'>): string | null {
  if (!activity.distance || !activity.duration) return null;
  return `${Number(((activity.distance / activity.duration) * 60).toFixed(1))} km/h`;
}

/** The pace or speed that suits the sport, as the web card picks it. */
export function formatRate(activity: Pick<Activity, 'sport' | 'duration' | 'distance'>): string | null {
  if (activity.sport === 'Running' || activity.sport === 'Walking') return formatPace(activity);
  if (activity.sport === 'Cycling') return formatSpeed(activity);
  return null;
}

/** "AL" for "Ada Lovelace", for an avatar without a picture. */
export function initials(name: string): string {
  return name
    .split(' ')
    .filter(Boolean)
    .map((part) => part[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
}

/** The profile path segment the web app links to: the DID for AT Protocol people, else the username. */
export function profileKey(person: { id?: string; userId?: string; username: string }): string {
  const id = person.userId ?? person.id ?? '';
  return id.startsWith('did:') ? id : person.username;
}

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/** This week's (Monday to Sunday) activities, minutes and kilometres, as the web feed's banner. */
export function weekSummary(activities: readonly Activity[], now = new Date()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  const end = new Date(start);
  end.setDate(start.getDate() + 7);
  const week = activities.filter((activity) => {
    const at = new Date(activity.occurredAt);
    return at >= start && at < end;
  });
  return {
    count: week.length,
    minutes: week.reduce((sum, activity) => sum + activity.duration, 0),
    distance: week.reduce((sum, activity) => sum + (activity.distance ?? 0), 0),
    people: new Set(week.map((activity) => activity.userId)).size,
  };
}
