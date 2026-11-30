import type { Sport } from '@devs-who-move/shared-models';
import type { HealthExerciseSession } from '../../core/health-connect.ts';

/** How far back each sync reads. Health Connect itself only shares 30 days before the first grant. */
export const LOOKBACK_DAYS = 30;

/** What `POST /api/imports` takes per call. */
export const MAX_IMPORT_BATCH = 200;

/** The import sources the API accepts from a device. Garmin Connect keeps its own label. */
export type DeviceImportSource = 'garmin' | 'file';

/** One workout as `POST /api/imports` takes it. */
export interface ImportItem {
  title: string;
  sport: Sport;
  occurredAt: string;
  /** Minutes. */
  duration: number;
  /** Kilometres. */
  distance: number | null;
  externalId: string;
}

const GARMIN_CONNECT = 'com.garmin.android.apps.connectmobile';

/** Health Connect's `RecordingMethod.RECORDING_METHOD_AUTOMATICALLY_RECORDED`. */
const AUTOMATICALLY_RECORDED = 2;

// Health Connect's `ExerciseType` numbers. Written out rather than imported, so the mapping can be
// tested in Node without loading the native module.
const EXERCISE_SPORTS: Record<number, Sport> = {
  56: 'Running', // RUNNING
  57: 'Running', // RUNNING_TREADMILL
  8: 'Cycling', // BIKING
  9: 'Cycling', // BIKING_STATIONARY
  79: 'Walking', // WALKING
  37: 'Walking', // HIKING
  73: 'Swimming', // SWIMMING_OPEN_WATER
  74: 'Swimming', // SWIMMING_POOL
  76: 'Tennis', // TENNIS
  70: 'Strength', // STRENGTH_TRAINING
  81: 'Strength', // WEIGHTLIFTING
  13: 'Strength', // CALISTHENICS
};

const SPORT_LABELS: Record<Sport, string> = {
  Running: 'Run',
  Cycling: 'Ride',
  Tennis: 'Tennis',
  Walking: 'Walk',
  Swimming: 'Swim',
  Strength: 'Strength session',
  Other: 'Workout',
};

/** Sports where a distance means something. */
const DISTANCE_SPORTS = new Set<Sport>(['Running', 'Cycling', 'Walking', 'Swimming']);

export const sportFor = (exerciseType: number): Sport => EXERCISE_SPORTS[exerciseType] ?? 'Other';

export const sourceFor = (dataOrigin: string | undefined): DeviceImportSource =>
  dataOrigin === GARMIN_CONNECT ? 'garmin' : 'file';

export const wantsDistance = (session: HealthExerciseSession) =>
  DISTANCE_SPORTS.has(sportFor(session.exerciseType));

/**
 * Whether a session is a workout the person recorded. Phones and bands also log walks they detect
 * on their own; importing every one of those would bury the real workouts.
 */
export const isWorkout = (session: HealthExerciseSession) =>
  Boolean(session.metadata?.id) && session.metadata?.recordingMethod !== AUTOMATICALLY_RECORDED;

const round = (value: number, places: number) => {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
};

/**
 * A session as the API stores it, or null when the API would refuse it: shorter than a minute,
 * longer than a day, undated or in the future. Only the summary is sent: no route, heart rate or
 * other health samples.
 */
export function toImportItem(
  session: HealthExerciseSession,
  distanceKm: number | null,
  now = Date.now(),
): ImportItem | null {
  const id = session.metadata?.id;
  const start = Date.parse(session.startTime);
  const end = Date.parse(session.endTime);
  if (!id || !Number.isFinite(start) || !Number.isFinite(end) || start > now + 60_000) return null;
  const duration = round((end - start) / 60_000, 2);
  if (duration < 1 || duration > 1440) return null;
  const sport = sportFor(session.exerciseType);
  const distance =
    distanceKm != null && Number.isFinite(distanceKm) && distanceKm > 0
      ? Math.min(round(distanceKm, 3), 2000)
      : null;
  return {
    title: (session.title?.trim() || SPORT_LABELS[sport]).slice(0, 100),
    sport,
    occurredAt: new Date(start).toISOString(),
    duration,
    distance,
    externalId: id.slice(0, 128),
  };
}

/** What the app remembers between syncs, per account. */
export interface HealthSyncState {
  userId: string;
  /** Whether the person turned the sync on here. Turning it off keeps Health Connect's grant. */
  enabled: boolean;
  /** Health Connect record IDs already sent, with their start time, so a deleted import stays deleted. */
  sent: Record<string, string>;
  lastSyncedAt: string | null;
}

export const emptyState = (userId: string): HealthSyncState => ({
  userId,
  enabled: false,
  sent: {},
  lastSyncedAt: null,
});

/** Forget IDs older than the lookback: they are never read again, and the keystore is small. */
export function pruneSent(sent: Record<string, string>, since: number): Record<string, string> {
  return Object.fromEntries(Object.entries(sent).filter(([, start]) => Date.parse(start) >= since));
}

/** Split into the API's per-call limit. */
export function batches<T>(items: readonly T[], size = MAX_IMPORT_BATCH): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
  return out;
}
