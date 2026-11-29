/** "45 min" under an hour, "1h 05m" from then on, as the web app and share cards show it. */
export function formatDuration(minutes: number): string {
  const total = Math.round(minutes);
  if (total < 60) return `${total} min`;
  return `${Math.floor(total / 60)}h ${String(total % 60).padStart(2, '0')}m`;
}

/** Kilometres to at most two decimals, without trailing zeros. */
export function formatDistance(km: number): string {
  return `${Number(km.toFixed(2))} km`;
}
