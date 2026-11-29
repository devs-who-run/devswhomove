import { SPORT_ICON_PATHS, drawRoute, type RouteSegments } from '@devs-who-move/shared-models';

/** The distances the Worker accepts, as the web app offers them. */
export const EXPLORE_RADII = [5, 10, 25, 50, 100] as const;
export const DEFAULT_RADIUS = 25;

/** Round to about 1 km before a position leaves the phone, as the web app does in the browser. */
export const coarse = (value: number) => Math.round(value * 100) / 100;

/** Plain names for OpenStreetMap route types. */
const ROUTE_KINDS: Record<string, string> = {
  running: 'Running route',
  fitness_trail: 'Fitness trail',
  hiking: 'Hiking route',
  foot: 'Walking route',
  walking: 'Walking route',
  bicycle: 'Cycling route',
  mtb: 'Mountain bike route',
};

export const routeKind = (kind: string) => ROUTE_KINDS[kind] ?? 'Route';

/** "Under 1 km away", or the distance to `digits` decimals. */
export function away(km: number, digits = 1): string {
  if (km < 1) return 'Under 1 km away';
  const factor = 10 ** digits;
  return `${Math.round(km * factor) / factor} km away`;
}

/** Minutes per kilometre, as "5:24 /km"; empty without a distance. */
export function pace(distance: number | null, duration: number): string {
  if (!distance) return '';
  const seconds = Math.round((duration * 60) / distance);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} /km`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "Mar 4", in the phone's time zone. */
export function shortDate(iso: string): string {
  const date = new Date(iso);
  return `${MONTHS[date.getMonth()]} ${date.getDate()}`;
}

/** The month and day for an event's date tile. */
export function dateTile(iso: string): { month: string; day: string } {
  const date = new Date(iso);
  return { month: MONTHS[date.getMonth()]!, day: String(date.getDate()).padStart(2, '0') };
}

/** "Sat 7:30 AM". */
export function dayAndTime(iso: string): string {
  const date = new Date(iso);
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${DAYS[date.getDay()]} ${hours % 12 || 12}:${minutes} ${hours < 12 ? 'AM' : 'PM'}`;
}

/** A route's outline as SVG markup for `<ng-icon [svg]>`, stroked in `currentColor`. */
export function routeSvg(segments: RouteSegments, size = 120): string | undefined {
  const drawing = drawRoute(segments, size, size, 10);
  if (!drawing.paths.length) return undefined;
  const paths = drawing.paths.map((d) => `<path d="${d}" />`).join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" fill="none" ` +
    `stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">` +
    `${paths}</svg>`
  );
}

/** A sport's icon as SVG markup, from the paths the web app and share cards use. */
export function sportSvg(sport: string): string {
  const path = SPORT_ICON_PATHS[sport] ?? SPORT_ICON_PATHS['Other']!;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" ` +
    `stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="${path}" /></svg>`
  );
}
