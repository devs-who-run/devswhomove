import { Injectable, computed, inject, signal } from '@angular/core';
import { SecureStorage } from '@ng-native/expo/secure-store';
import { Api, errorMessage } from '../../core/api.ts';
import {
  HEALTH_CONNECT,
  SDK_STATUS,
  type HealthExerciseSession,
  type HealthPermission,
} from '../../core/health-connect.ts';
import { Session } from '../../core/session.ts';
import {
  LOOKBACK_DAYS,
  batches,
  emptyState,
  isWorkout,
  pruneSent,
  sourceFor,
  toImportItem,
  wantsDistance,
  type DeviceImportSource,
  type HealthSyncState,
  type ImportItem,
} from './health-import-model.ts';

/** Exercise sessions and their distance: the summary, nothing else. */
export const HEALTH_PERMISSIONS: HealthPermission[] = [
  { accessType: 'read', recordType: 'ExerciseSession' },
  { accessType: 'read', recordType: 'Distance' },
];

export type HealthAvailability = 'unsupported' | 'unavailable' | 'update-required' | 'available';

interface ImportResponse {
  results: { index: number; status: 'imported' | 'duplicate' | 'invalid' }[];
  /** The visibility the API applied. An API from before it took one leaves it out: private. */
  visibility?: 'public' | 'private';
}

const DAY_MS = 86_400_000;

/** What a finished sync says, by the visibility each imported workout was given. */
export function importMessage(imported: { public: number; private: number }): string {
  const total = imported.public + imported.private;
  if (total === 0) return 'No new workouts in Health Connect.';
  const count = `Imported ${total} ${total === 1 ? 'workout' : 'workouts'}.`;
  if (!imported.public) return `${count} ${total === 1 ? 'It is' : 'They are'} private.`;
  if (!imported.private) return `${count} ${total === 1 ? 'It is' : 'They are'} public.`;
  return `${count} ${imported.public} public and ${imported.private} private, as your profile changed during the sync.`;
}

/** Imported workouts are as visible as the profile they land on: public only for a public one. */
export const importVisibility = (viewer: { visibility?: string }): 'public' | 'private' =>
  viewer.visibility === 'public' ? 'public' : 'private';

/**
 * Imports workouts from Health Connect, where Samsung Health, Garmin Connect, Fitbit and most
 * fitness band apps write them, through the same `POST /api/imports` the web app's file import
 * uses. Imports take the profile's visibility and carry no route or health samples, and the API keeps one copy of a
 * workout that also arrives from Strava or a file.
 */
@Injectable({ providedIn: 'root' })
export class HealthSync {
  private readonly health = inject(HEALTH_CONNECT);
  private readonly api = inject(Api);
  private readonly session = inject(Session);
  /** Per account, so one account connecting keeps another's sent IDs. */
  private readonly stored = inject(SecureStorage).signal<Record<string, HealthSyncState>>(
    'dwm.healthConnect',
    {},
  );
  private initialized: Promise<boolean> | null = null;
  /** Bumped by `disconnect()`, so a sync already running stops before its next upload or save. */
  private generation = 0;
  /** A launch sync asked for while another sync ran; started when that one finishes. */
  private pending = false;

  readonly availability = signal<HealthAvailability>(this.health ? 'available' : 'unsupported');
  /** Whether Health Connect lets the app read exercise sessions. */
  readonly permitted = signal(false);
  readonly syncing = signal(false);
  readonly message = signal('');
  readonly error = signal('');

  /** The stored state, for the signed-in account only. */
  readonly state = computed(() => {
    const viewer = this.session.viewer();
    return viewer ? (this.stored()[viewer.id] ?? null) : null;
  });
  readonly enabled = computed(() => Boolean(this.state()?.enabled) && this.permitted());
  readonly lastSyncedAt = computed(() => this.state()?.lastSyncedAt ?? null);

  /** Read what Health Connect allows without asking anything. */
  async refresh(): Promise<void> {
    if (!(await this.ready())) return;
    try {
      const granted = await this.health!.getGrantedPermissions();
      this.permitted.set(
        granted.some((p) => p.accessType === 'read' && p.recordType === 'ExerciseSession'),
      );
    } catch {
      this.permitted.set(false);
    }
  }

  /** Ask for access, turn the sync on and run it. */
  async connect(): Promise<void> {
    this.error.set('');
    this.message.set('');
    if (!(await this.ready())) {
      this.error.set(this.unavailableMessage());
      return;
    }
    const viewer = this.session.viewer();
    if (!viewer) return;
    let granted: HealthPermission[];
    try {
      granted = await this.health!.requestPermission(HEALTH_PERMISSIONS);
    } catch (error) {
      this.error.set(errorMessage(error));
      return;
    }
    const ok = granted.some((p) => p.accessType === 'read' && p.recordType === 'ExerciseSession');
    this.permitted.set(ok);
    if (!ok) {
      this.error.set('Allow DevsWhoMove to read exercise in Health Connect to import workouts.');
      return;
    }
    this.update(viewer.id, (state) => ({ ...state, enabled: true }));
    await this.sync();
  }

  /** Stop syncing here. Health Connect's grant stays until it is removed in Health Connect. */
  disconnect(): void {
    this.generation++;
    const viewer = this.session.viewer();
    if (viewer && this.state()) this.update(viewer.id, (state) => ({ ...state, enabled: false }));
    this.message.set('');
    this.error.set('');
  }

  openSettings(): void {
    this.health?.openHealthConnectSettings();
  }

  /** Sync if the person turned it on; quiet when there is nothing to do. For app start. */
  async syncIfEnabled(): Promise<void> {
    if (!this.health || !this.state()?.enabled) return;
    // A sync already running may belong to the account that just signed out: run again after it,
    // which checks the account and its setting afresh.
    if (this.syncing()) {
      this.pending = true;
      return;
    }
    const generation = this.generation;
    await this.refresh();
    // Stopped, or turned off by an account signed in meanwhile, while Health Connect answered.
    if (this.generation !== generation || !this.state()?.enabled || !this.permitted()) return;
    if (this.syncing()) {
      this.pending = true;
      return;
    }
    await this.sync();
  }

  /** Read the last 30 days of workouts and send the ones not sent before. */
  async sync(): Promise<void> {
    const viewer = this.session.viewer();
    const token = this.session.token();
    if (this.syncing() || !viewer || !this.health) return;
    this.syncing.set(true);
    this.error.set('');
    this.message.set('');
    const generation = this.generation;
    // Whether this sync still belongs to the signed-in account, and was not stopped meanwhile.
    const current = () =>
      this.session.token() === token &&
      this.session.viewer()?.id === viewer.id &&
      this.generation === generation;
    try {
      if (!(await this.ready())) throw new Error(this.unavailableMessage());
      const now = Date.now();
      const since = now - LOOKBACK_DAYS * DAY_MS;
      const sent = pruneSent(this.state()?.sent ?? {}, since);

      const sessions = (await this.readSessions(since, now)).filter(
        (session) => isWorkout(session) && !sent[session.metadata!.id!],
      );
      const bySource = new Map<DeviceImportSource, { item: ImportItem; start: string }[]>();
      for (const session of sessions) {
        const item = toImportItem(session, await this.distance(session), now);
        // A session the API would refuse is remembered too, so it is not read again every time.
        if (!item) {
          sent[session.metadata!.id!] = session.startTime;
          continue;
        }
        const source = sourceFor(session.metadata?.dataOrigin);
        bySource.set(source, [...(bySource.get(source) ?? []), { item, start: session.startTime }]);
      }

      // Counted per batch from what the API says it applied: the profile can change mid-sync.
      const imported = { public: 0, private: 0 };
      for (const [source, entries] of bySource) {
        for (const batch of batches(entries)) {
          // Checked before sending: no workouts go to an account that signed out, or after a stop.
          if (!current()) return;
          const response = await this.api.post<ImportResponse>('/api/imports', {
            source,
            visibility: importVisibility(this.session.viewer() ?? viewer),
            activities: batch.map((entry) => entry.item),
          });
          if (!current()) return;
          const applied = response.visibility === 'public' ? 'public' : 'private';
          for (const result of response.results) {
            const entry = batch[result.index];
            if (!entry) continue;
            sent[entry.item.externalId] = entry.start;
            if (result.status === 'imported') imported[applied]++;
          }
          // Saved per batch, so a failure part-way does not send the same workouts again. Only the
          // sent IDs change: a stop made meanwhile keeps `enabled: false`.
          const acknowledged = { ...sent };
          this.update(viewer.id, (state) => ({ ...state, sent: acknowledged }));
        }
      }
      if (!current()) return;
      const lastSyncedAt = new Date(now).toISOString();
      this.update(viewer.id, (state) => ({ ...state, sent, lastSyncedAt }));
      this.message.set(importMessage(imported));
    } catch (error) {
      if (current()) this.error.set(errorMessage(error));
    } finally {
      this.syncing.set(false);
      if (this.pending) {
        this.pending = false;
        void this.syncIfEnabled();
      }
    }
  }

  /** Change one account's stored state, starting from what is stored now. */
  private update(userId: string, change: (state: HealthSyncState) => HealthSyncState): void {
    this.stored.update((all) => ({ ...all, [userId]: change(all[userId] ?? emptyState(userId)) }));
  }

  /** Check the SDK once, and initialize it. False when Health Connect cannot be used. */
  private ready(): Promise<boolean> {
    if (!this.health) return Promise.resolve(false);
    this.initialized ??= (async () => {
      const status = await this.health!.getSdkStatus().catch(() => SDK_STATUS.unavailable);
      if (status === SDK_STATUS.updateRequired) {
        this.availability.set('update-required');
        return false;
      }
      if (status !== SDK_STATUS.available) {
        this.availability.set('unavailable');
        return false;
      }
      this.availability.set('available');
      return this.health!.initialize().catch(() => false);
    })();
    // A failed check is tried again next time: the person may have just installed Health Connect.
    return this.initialized.then((ok) => {
      if (!ok) this.initialized = null;
      return ok;
    });
  }

  private unavailableMessage(): string {
    return this.availability() === 'update-required'
      ? 'Update Health Connect from the Play Store, then try again.'
      : 'Health Connect is not available on this phone.';
  }

  private async readSessions(since: number, now: number): Promise<HealthExerciseSession[]> {
    const records: HealthExerciseSession[] = [];
    let pageToken: string | undefined;
    do {
      const page = await this.health!.readRecords('ExerciseSession', {
        timeRangeFilter: {
          operator: 'between',
          startTime: new Date(since).toISOString(),
          endTime: new Date(now).toISOString(),
        },
        pageSize: 500,
        pageToken,
      });
      records.push(...page.records);
      pageToken = page.pageToken || undefined;
    } while (pageToken);
    return records;
  }

  /**
   * The distance the same app recorded during the session, in km. Read from that app alone, so a
   * phone counting steps beside the watch does not add to it.
   */
  private async distance(session: HealthExerciseSession): Promise<number | null> {
    if (!wantsDistance(session)) return null;
    try {
      const result = await this.health!.aggregateRecord({
        recordType: 'Distance',
        timeRangeFilter: { operator: 'between', startTime: session.startTime, endTime: session.endTime },
        dataOriginFilter: session.metadata?.dataOrigin ? [session.metadata.dataOrigin] : undefined,
      });
      return result.DISTANCE?.inKilometers ?? null;
    } catch {
      return null;
    }
  }
}
