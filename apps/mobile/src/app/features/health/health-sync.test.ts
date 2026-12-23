import { render, screen, userEvent, waitFor } from '@ng-native/testing';
import { describe, expect, test } from 'vitest';
import type { Profile } from '@devs-who-move/shared-models';
import {
  HEALTH_CONNECT,
  type HealthConnectModule,
  type HealthExerciseSession,
  type HealthPermission,
} from '../../core/health-connect.ts';
import { Session } from '../../core/session.ts';
import { testProviders } from '../../testing/fakes.ts';
import { HealthConnectCard } from './health-connect-card.ts';
import { pruneSent, sourceFor, toImportItem } from './health-import-model.ts';
import { HealthSync, importMessage } from './health-sync.ts';

const viewer: Profile = {
  id: 'u1',
  username: 'ada',
  name: 'Ada',
  avatar: '',
  bio: '',
  location: '',
  sports: ['Running'],
  visibility: 'private',
  provider: 'github',
};

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const run: HealthExerciseSession = {
  startTime: minutesAgo(90),
  endTime: minutesAgo(60),
  exerciseType: 56,
  metadata: { id: 'hc-run', dataOrigin: 'com.sec.android.app.shealth', recordingMethod: 1 },
};
const garminRide: HealthExerciseSession = {
  startTime: minutesAgo(300),
  endTime: minutesAgo(240),
  exerciseType: 8,
  title: 'Morning ride',
  metadata: { id: 'hc-ride', dataOrigin: 'com.garmin.android.apps.connectmobile', recordingMethod: 1 },
};
const autoWalk: HealthExerciseSession = {
  startTime: minutesAgo(30),
  endTime: minutesAgo(15),
  exerciseType: 79,
  metadata: { id: 'hc-walk', dataOrigin: 'com.sec.android.app.shealth', recordingMethod: 2 },
};

function fakeHealth(options: { sessions?: HealthExerciseSession[]; grant?: boolean; sdk?: number } = {}) {
  let granted: HealthPermission[] = [];
  const module: HealthConnectModule = {
    getSdkStatus: async () => options.sdk ?? 3,
    initialize: async () => true,
    requestPermission: async (permissions) => {
      granted = options.grant === false ? [] : permissions;
      return granted;
    },
    getGrantedPermissions: async () => granted,
    openHealthConnectSettings: () => undefined,
    readRecords: async () => ({ records: options.sessions ?? [] }),
    aggregateRecord: async (request) => ({
      DISTANCE: { inKilometers: request.dataOriginFilter?.[0]?.includes('garmin') ? 30.5 : 5.01 },
    }),
  };
  return module;
}

async function setup(
  health: HealthConnectModule | null,
  onImport?: () => void,
  profile: Profile = viewer,
) {
  const posts: { source: string; visibility?: string; activities: { externalId: string; distance: number | null }[] }[] = [];
  const fakes = testProviders({
    token: 'dws_t',
    handler: (url, init) => {
      if (url.pathname !== '/api/imports') return undefined;
      const body = JSON.parse(String(init.body)) as (typeof posts)[number];
      posts.push(body);
      onImport?.();
      return Response.json({
        results: body.activities.map((_, index) => ({ index, status: 'imported' })),
        visibility: body.visibility,
      });
    },
  });
  const result = await render(HealthConnectCard, {
    providers: [...fakes.providers, { provide: HEALTH_CONNECT, useValue: health }],
  });
  const session = result.componentRef.injector.get(Session);
  session.viewer.set(profile);
  const sync = result.componentRef.injector.get(HealthSync);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { ...fakes, posts, session, sync, user: userEvent.setup() };
}

describe('Health Connect import model', () => {
  test('reports the visibility the API applied, and a mix when the profile changed', () => {
    expect(importMessage({ public: 0, private: 0 })).toBe('No new workouts in Health Connect.');
    expect(importMessage({ public: 0, private: 3 })).toBe('Imported 3 workouts. They are private.');
    expect(importMessage({ public: 2, private: 1 })).toBe(
      'Imported 3 workouts. 2 public and 1 private, as your profile changed during the sync.',
    );
  });

  test('maps a session to the summary the API stores', () => {
    expect(toImportItem(run, 5.01234)).toEqual({
      title: 'Run',
      sport: 'Running',
      occurredAt: run.startTime,
      duration: 30,
      distance: 5.012,
      externalId: 'hc-run',
    });
  });

  test('refuses sessions the API would reject', () => {
    expect(toImportItem({ ...run, endTime: run.startTime }, null)).toBeNull();
    expect(toImportItem({ ...run, metadata: {} }, null)).toBeNull();
    expect(toImportItem({ ...run, startTime: 'nope' }, null)).toBeNull();
  });

  test('labels Garmin Connect workouts as Garmin and the rest as device imports', () => {
    expect(sourceFor('com.garmin.android.apps.connectmobile')).toBe('garmin');
    expect(sourceFor('com.sec.android.app.shealth')).toBe('file');
  });

  test('forgets IDs older than the lookback', () => {
    const since = Date.parse('2026-11-01T00:00:00Z');
    expect(pruneSent({ a: '2026-10-01T00:00:00Z', b: '2026-11-02T00:00:00Z' }, since)).toEqual({
      b: '2026-11-02T00:00:00Z',
    });
  });
});

describe('Health Connect sync', () => {
  test('connecting imports recorded workouts by source, and skips auto-detected walks', async () => {
    const { posts, user } = await setup(fakeHealth({ sessions: [run, garminRide, autoWalk] }));
    await user.press(screen.getByRole('button', { name: 'Connect Health Connect' }));
    await waitFor(() => expect(screen.getByText(/Imported 2 workouts/)).toBeTruthy());

    expect(posts.map((post) => post.source).sort()).toEqual(['file', 'garmin']);
    const sent = posts.flatMap((post) => post.activities);
    expect(sent.map((item) => item.externalId).sort()).toEqual(['hc-ride', 'hc-run']);
    expect(sent.find((item) => item.externalId === 'hc-ride')?.distance).toBe(30.5);
    expect(screen.getByRole('button', { name: 'Sync now' })).toBeTruthy();
    // The test profile is private, so the imports are too.
    expect(posts.every((post) => post.visibility === 'private')).toBe(true);
    expect(screen.getByText('Imported 2 workouts. They are private.')).toBeTruthy();
  });

  test('a public profile imports public workouts', async () => {
    const { posts, user } = await setup(fakeHealth({ sessions: [run] }), undefined, {
      ...viewer,
      visibility: 'public',
    });
    await user.press(screen.getByRole('button', { name: 'Connect Health Connect' }));
    await waitFor(() => expect(screen.getByText('Imported 1 workout. It is public.')).toBeTruthy());
    expect(posts.map((post) => post.visibility)).toEqual(['public']);
  });

  test('a second sync does not send the same workouts again', async () => {
    const { posts, sync, user } = await setup(fakeHealth({ sessions: [run] }));
    await user.press(screen.getByRole('button', { name: 'Connect Health Connect' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    await sync.sync();
    expect(posts).toHaveLength(1);
    expect(sync.message()).toBe('No new workouts in Health Connect.');
  });

  test('stopping during a sync sends no further batches and stays stopped', async () => {
    // 201 workouts from one app make two batches; the stop lands while the first is uploading.
    const sessions = Array.from({ length: 201 }, (_, index) => ({
      ...run,
      startTime: minutesAgo(10_000 - index * 40),
      endTime: minutesAgo(10_000 - index * 40 - 30),
      metadata: { ...run.metadata, id: `hc-${index}` },
    }));
    let stop = () => undefined as void;
    const { posts, sync, user } = await setup(fakeHealth({ sessions }), () => stop());
    stop = () => sync.disconnect();
    await user.press(screen.getByRole('button', { name: 'Connect Health Connect' }));
    await waitFor(() => expect(sync.syncing()).toBe(false));
    expect(posts).toHaveLength(1);
    expect(sync.state()?.enabled).toBe(false);
  });

  test('no workouts are sent once the account has signed out', async () => {
    const sessions = [run];
    const { posts, session, sync, user } = await setup(fakeHealth({ sessions }));
    await user.press(screen.getByRole('button', { name: 'Connect Health Connect' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    // A new workout is read, and the account signs out before it is uploaded.
    sessions.push({ ...run, metadata: { ...run.metadata, id: 'hc-later' } });
    const reading = sync.sync();
    session.token.set(null);
    await reading;
    expect(posts).toHaveLength(1);
  });

  test('each account keeps its own sent workouts', async () => {
    const { posts, session, sync, user } = await setup(fakeHealth({ sessions: [run] }));
    await user.press(screen.getByRole('button', { name: 'Connect Health Connect' }));
    await waitFor(() => expect(posts).toHaveLength(1));

    session.viewer.set({ ...viewer, id: 'u2' });
    await sync.connect();
    expect(posts).toHaveLength(2);

    session.viewer.set(viewer);
    await sync.sync();
    expect(posts).toHaveLength(2);
  });

  test('a sign-in during a running sync syncs the new account once that sync ends', async () => {
    const sessions = [run];
    let signIn = () => undefined as void;
    const { posts, session, sync, user } = await setup(fakeHealth({ sessions }), () => signIn());
    // Both accounts have turned the sync on.
    await user.press(screen.getByRole('button', { name: 'Connect Health Connect' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    session.viewer.set({ ...viewer, id: 'u2' });
    await sync.connect();
    session.viewer.set(viewer);
    sessions.push({ ...run, metadata: { ...run.metadata, id: 'hc-new' } });
    posts.length = 0;

    // While u1 is uploading, u2 signs in and the app asks for its launch sync.
    signIn = () => {
      signIn = () => undefined;
      session.viewer.set({ ...viewer, id: 'u2' });
      void sync.syncIfEnabled();
    };
    await user.press(screen.getByRole('button', { name: 'Sync now' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]?.activities.map((item) => item.externalId)).toEqual(['hc-new']);
    await waitFor(() => expect(sync.syncing()).toBe(false));
  });

  test('stopping while the launch sync checks Health Connect sends nothing', async () => {
    const sessions = [run];
    const health = fakeHealth({ sessions });
    const { posts, sync, user } = await setup(health);
    await user.press(screen.getByRole('button', { name: 'Connect Health Connect' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    sessions.push({ ...run, metadata: { ...run.metadata, id: 'hc-new' } });

    // The stop lands while the launch path waits for Health Connect's granted permissions.
    const granted = health.getGrantedPermissions.bind(health);
    health.getGrantedPermissions = async () => {
      sync.disconnect();
      return granted();
    };
    await sync.syncIfEnabled();
    expect(posts).toHaveLength(1);
  });

  test('says so when access is declined', async () => {
    const { posts, user } = await setup(fakeHealth({ sessions: [run], grant: false }));
    await user.press(screen.getByRole('button', { name: 'Connect Health Connect' }));
    await waitFor(() => expect(screen.getByText(/Allow DevsWhoMove to read exercise/)).toBeTruthy());
    expect(posts).toHaveLength(0);
  });

  test('offers Health Connect from the Play Store when it is missing', async () => {
    await setup(fakeHealth({ sdk: 1 }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Get Health Connect' })).toBeTruthy());
  });

  test('is unsupported without the native module', async () => {
    const { sync } = await setup(null);
    expect(sync.availability()).toBe('unsupported');
  });
});
