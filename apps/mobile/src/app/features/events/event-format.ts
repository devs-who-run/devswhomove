import type { SportEvent } from '@devs-who-move/shared-models';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** The API path for an event. AT Protocol event ids are `at://` URIs, so the id is encoded. */
export const eventPath = (id: string, rest = '') => `/api/events/${encodeURIComponent(id)}${rest}`;

/** "9:05 AM", in local time. */
export function formatTime(date: Date): string {
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours % 12 || 12}:${minutes} ${hours < 12 ? 'AM' : 'PM'}`;
}

/** The date tile on an event card: "MAY" and "07". */
export function dateTile(startsAt: string): { month: string; day: string } {
  const date = new Date(startsAt);
  return { month: MONTHS[date.getMonth()]!.toUpperCase(), day: String(date.getDate()).padStart(2, '0') };
}

/** "Sat · 9:00 AM", as the web card's second line. */
export function weekdayTime(startsAt: string): string {
  const date = new Date(startsAt);
  return `${DAYS[date.getDay()]} · ${formatTime(date)}`;
}

/** "Sat, May 7 · 9:00 AM", for the detail screen and club event lists. */
export function formatEventDate(startsAt: string): string {
  const date = new Date(startsAt);
  return `${DAYS[date.getDay()]}, ${MONTHS[date.getMonth()]} ${date.getDate()} · ${formatTime(date)}`;
}

export const isFull = (event: SportEvent) => event.attendees >= event.capacity;

/** "Full", or "3 spots left". */
export function spotsLeft(event: SportEvent): string {
  const left = event.capacity - event.attendees;
  if (left <= 0) return 'Full';
  return `${left} ${left === 1 ? 'spot' : 'spots'} left`;
}

/** How far the capacity bar is filled, 0 to 100. */
export function capacityPercent(event: SportEvent): number {
  return event.capacity > 0 ? Math.min(100, (event.attendees / event.capacity) * 100) : 0;
}

/** The label of the join button for someone who is not the host. */
export function joinLabel(event: SportEvent): string {
  if (event.joined) return 'You’re going · Leave';
  return isFull(event) ? 'This one’s full' : 'Count me in';
}

/** A conference link that is safe to open, as the web app's `conferenceLink`. Null otherwise. */
export function conferenceLink(value?: string | null): string | null {
  if (
    !value ||
    value.length > 2048 ||
    !/^https:\/\/[^/?#]+/i.test(value) ||
    /^https:\/\/[^/?#]*@/i.test(value) ||
    /[\s\\\u0000-\u001f\u007f]/.test(value)
  )
    return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname && !url.username && !url.password
      ? value
      : null;
  } catch {
    return null;
  }
}
