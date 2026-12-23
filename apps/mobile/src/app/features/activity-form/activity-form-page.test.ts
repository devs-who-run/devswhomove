import type { Provider } from '@angular/core';
import { AppState, type AppStatus } from '@ng-native/device';
import { render, screen, userEvent, waitFor } from '@ng-native/testing';
import { NativeNavigation } from '@ng-native/router';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Activity, Profile } from '@devs-who-move/shared-models';
import { Session } from '../../core/session.ts';
import { testProviders, type Handler } from '../../testing/fakes.ts';
import { ImagePicker, type NativeImagePicker } from '@ng-native/expo/image-picker';
import { ActivityFormPage, photoType } from './activity-form-page.ts';
import {
  dayOffset,
  fromActivity,
  parseDistance,
  parseDuration,
  parseWhen,
  toPayload,
} from './activity-form-model.ts';

const viewer: Profile = {
  id: 'u1',
  username: 'ada',
  name: 'Ada',
  avatar: '',
  bio: '',
  location: '',
  sports: [],
  visibility: 'public',
  provider: 'github',
};

const activity: Activity = {
  id: 'a1',
  userId: 'u1',
  username: 'ada',
  name: 'Ada',
  avatar: '',
  title: 'Morning loop',
  sport: 'Cycling',
  occurredAt: '2026-11-20T07:30:00.000Z',
  duration: 65,
  distance: 21.5,
  notes: 'Windy',
  visibility: 'private',
  source: 'web',
};

async function setup(
  options: {
    token?: string | null;
    id?: string;
    handler?: Handler;
    viewer?: Profile | null;
    providers?: Provider[];
  } = {},
) {
  const fakes = testProviders({ token: options.token === undefined ? 'dws_t' : options.token, handler: options.handler ?? (() => Response.json({ id: 'new' }, { status: 201 })) });
  const back = vi.fn();
  const result = await render(ActivityFormPage, {
    inputs: options.id ? { id: options.id } : {},
    providers: [
      ...fakes.providers,
      { provide: NativeNavigation, useValue: { back } },
      ...(options.providers ?? []),
    ],
  });
  const session = result.componentRef.injector.get(Session);
  if (options.viewer !== null) session.viewer.set(options.viewer ?? viewer);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { ...fakes, back, user: userEvent.setup(), session };
}

const body = (init: RequestInit) => JSON.parse(String(init.body)) as Record<string, unknown>;

describe('activity form helpers', () => {
  test('parses durations, distances and dates', () => {
    expect(parseDuration('45')).toBe(45);
    expect(parseDuration('45,5')).toBe(45.5);
    expect(parseDuration('1:05')).toBe(65);
    expect(parseDuration('1:75')).toBeNull();
    expect(parseDuration('abc')).toBeNull();
    expect(parseDistance('')).toBeNull();
    expect(parseDistance('5,25')).toBe(5.25);
    expect(parseDistance('x')).toBeNaN();
    expect(parseWhen('2026-02-31', '10:00')).toBeNull();
    expect(parseWhen('2026-02-03', '24:00')).toBeNull();
    expect(parseWhen('2026-02-03', '7:05')?.getHours()).toBe(7);
    // A two-digit year is not 19xx.
    expect(parseWhen('0050-01-01', '10:00')).toBeNull();
  });

  test('rejects a local time skipped by a daylight-saving change', () => {
    const zone = process.env['TZ'];
    process.env['TZ'] = 'America/New_York';
    try {
      expect(parseWhen('2017-03-12', '02:30')).toBeNull();
      expect(parseWhen('2017-03-12', '03:30')?.getHours()).toBe(3);
    } finally {
      if (zone === undefined) delete process.env['TZ'];
      else process.env['TZ'] = zone;
    }
  });

  test('a sport without distance sends none', () => {
    const model = { ...fromActivity(activity), sport: 'Strength' as const };
    expect(toPayload(model).distance).toBeNull();
    expect(toPayload(fromActivity(activity))).toMatchObject({ duration: 65, distance: 21.5 });
  });
});

describe('ActivityFormPage', () => {
  test('signed out shows the sign-in prompt', async () => {
    await setup({ token: null });
    expect(screen.getByText('Sign in to log activities')).toBeTruthy();
  });

  test('logs an activity and goes back', async () => {
    const { api, back, user } = await setup();
    expect(screen.getByText('Log activity', { exact: false })).toBeTruthy();
    await user.type(screen.getByLabelText('Title'), '  Lunch run ');
    await user.press(screen.getByRole('button', { name: 'Yesterday' }));
    await user.clear(screen.getByLabelText('Time'));
    await user.type(screen.getByLabelText('Time'), '12:30');
    await user.type(screen.getByLabelText('Moving time in minutes'), '1:05');
    await user.type(screen.getByLabelText('Distance in kilometres'), '10,5');
    await user.type(screen.getByLabelText('Notes'), 'Easy');
    await user.press(screen.getByRole('button', { name: 'Log activity' }));

    await waitFor(() => expect(back).toHaveBeenCalled());
    const call = api.calls[0]!;
    expect(call.url.pathname).toBe('/api/activities');
    expect(call.init.method).toBe('POST');
    const sent = body(call.init);
    expect(sent).toMatchObject({
      title: 'Lunch run',
      sport: 'Running',
      duration: 65,
      distance: 10.5,
      notes: 'Easy',
      visibility: 'private',
    });
    expect(sent['occurredAt']).toBe(parseWhen(dayOffset(1), '12:30')!.toISOString());
  });

  test('hides distance for strength and sends null', async () => {
    const { api, back, user } = await setup();
    await user.type(screen.getByLabelText('Title'), 'Gym');
    await user.press(screen.getByRole('button', { name: 'Strength' }));
    expect(screen.queryByLabelText('Distance in kilometres')).toBeNull();
    await user.type(screen.getByLabelText('Moving time in minutes'), '40');
    await user.press(screen.getByRole('switch', { name: 'Public' }));
    await user.press(screen.getByRole('button', { name: 'Log activity' }));
    await waitFor(() => expect(back).toHaveBeenCalled());
    expect(body(api.calls[0]!.init)).toMatchObject({
      sport: 'Strength',
      distance: null,
      visibility: 'public',
    });
  });

  test('shows validation errors and sends nothing', async () => {
    const { api, back, user } = await setup();
    await user.type(screen.getByLabelText('Moving time in minutes'), '2000');
    await user.type(screen.getByLabelText('Distance in kilometres'), 'far');
    await user.press(screen.getByRole('button', { name: 'Log activity' }));
    expect(await screen.findByText('Give your session a title.')).toBeTruthy();
    expect(screen.getByText(/moving time between 1 and 1440/i)).toBeTruthy();
    expect(screen.getByText('Distance must be between 0 and 2000 km.')).toBeTruthy();
    expect(api.calls).toHaveLength(0);
    expect(back).not.toHaveBeenCalled();
  });

  test('rejects a time in the future', async () => {
    const { api, user } = await setup();
    await user.type(screen.getByLabelText('Title'), 'Later');
    await user.clear(screen.getByLabelText('Date'));
    await user.type(screen.getByLabelText('Date'), dayOffset(-2));
    await user.type(screen.getByLabelText('Moving time in minutes'), '30');
    await user.press(screen.getByRole('button', { name: 'Log activity' }));
    expect(await screen.findByText('Activities cannot be in the future.')).toBeTruthy();
    expect(api.calls).toHaveLength(0);
  });

  test('shows the Worker error', async () => {
    const { back, user } = await setup({
      handler: () => Response.json({ error: 'Title must be 1–100 characters.' }, { status: 400 }),
    });
    await user.type(screen.getByLabelText('Title'), 'Run');
    await user.type(screen.getByLabelText('Moving time in minutes'), '30');
    await user.press(screen.getByRole('button', { name: 'Log activity' }));
    expect(await screen.findByText('Title must be 1–100 characters.')).toBeTruthy();
    expect(back).not.toHaveBeenCalled();
  });

  test('edit loads the activity, prefilled, and patches visibility', async () => {
    const { api, back, user } = await setup({
      id: 'a1',
      handler: (url, init) => {
        if (url.pathname === '/api/activities/a1' && (init.method ?? 'GET') === 'GET')
          return Response.json({ activity });
        if (url.pathname === '/api/activities/a1' && init.method === 'PATCH')
          return Response.json({ ok: true });
        return undefined;
      },
    });
    expect(await screen.findByDisplayValue('Morning loop')).toBeTruthy();
    expect(screen.getByDisplayValue('65')).toBeTruthy();
    expect(screen.getByDisplayValue('21.5')).toBeTruthy();
    expect(screen.getByDisplayValue('Windy')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cycling', selected: true })).toBeTruthy();

    await user.press(screen.getByRole('switch', { name: 'Public' }));
    await user.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(back).toHaveBeenCalled());
    const patch = api.calls.find((call) => call.init.method === 'PATCH')!;
    expect(patch.url.pathname).toBe('/api/activities/a1');
    expect(body(patch.init)).toEqual({ visibility: 'public' });
  });

  test('edit changes the details, sending only what changed', async () => {
    const { api, back, user } = await setup({
      id: 'a1',
      handler: (url, init) => {
        if (url.pathname === '/api/activities/a1' && (init.method ?? 'GET') === 'GET')
          return Response.json({ activity });
        if (init.method === 'PATCH') return Response.json({ ok: true });
        return undefined;
      },
    });
    const title = await screen.findByDisplayValue('Morning loop');
    await user.clear(title);
    await user.type(title, 'Evening loop');
    await user.press(screen.getByRole('button', { name: 'Running' }));
    await user.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(back).toHaveBeenCalled());
    const patch = api.calls.find((call) => call.init.method === 'PATCH')!;
    // The time, duration, distance, notes and visibility are unchanged, so they are not sent.
    expect(body(patch.init)).toEqual({ title: 'Evening loop', sport: 'Running' });
  });

  test('edit refuses invalid details and sends nothing', async () => {
    const { api, back, user } = await setup({
      id: 'a1',
      handler: (url, init) =>
        (init.method ?? 'GET') === 'GET' ? Response.json({ activity }) : undefined,
    });
    await user.clear(await screen.findByDisplayValue('65'));
    await user.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Enter a moving time between/)).toBeTruthy();
    expect(api.calls.some((call) => call.init.method === 'PATCH')).toBe(false);
    expect(back).not.toHaveBeenCalled();
  });

  test('a Strava activity keeps its details read-only', async () => {
    const { api, back, user } = await setup({
      id: 'a1',
      handler: (url, init) => {
        if ((init.method ?? 'GET') === 'GET')
          return Response.json({ activity: { ...activity, importSource: 'strava' } });
        return Response.json({ ok: true });
      },
    });
    expect(await screen.findByText(/updated from Strava/)).toBeTruthy();
    await user.press(screen.getByRole('button', { name: 'Running' }));
    await user.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(back).toHaveBeenCalled());
    expect(api.calls.some((call) => call.init.method === 'PATCH')).toBe(false);
  });

  test('Today and Yesterday follow the clock past midnight, keeping the date entered', async () => {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    vi.setSystemTime(new Date(2026, 10, 28, 23, 59));
    let emit: (state: AppStatus) => void = () => undefined;
    const source = { current: (): AppStatus => 'active', subscribe: (listener: typeof emit) => ((emit = listener), () => undefined) };
    const { user } = await setup({ providers: [{ provide: AppState.SOURCE, useValue: source }] });
    expect(screen.getByRole('button', { name: 'Today', selected: true })).toBeTruthy();

    vi.setSystemTime(new Date(2026, 10, 29, 0, 1));
    emit('background');
    await new Promise((resolve) => setTimeout(resolve, 0));
    emit('active');
    // The day entered is kept, and is now yesterday.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Yesterday', selected: true })).toBeTruthy());
    expect(screen.getByDisplayValue('2026-11-28')).toBeTruthy();

    await user.press(screen.getByRole('button', { name: 'Today' }));
    expect(await screen.findByDisplayValue('2026-11-29')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Today', selected: true })).toBeTruthy();
  });

  test('a restored session waits for the profile, then asks an AT Protocol account to confirm', async () => {
    const atproto: Profile = { ...viewer, provider: 'atproto' };
    const { api, back, user, session } = await setup({
      viewer: null,
      handler: (url) =>
        url.pathname === '/api/bootstrap'
          ? Response.json({ viewer: atproto })
          : Response.json({ id: 'new' }, { status: 201 }),
    });
    await user.type(screen.getByLabelText('Title'), 'Run');
    await user.type(screen.getByLabelText('Moving time in minutes'), '30');
    await user.press(screen.getByRole('switch', { name: 'Public' }));
    await user.press(screen.getByRole('button', { name: 'Log activity' }));
    expect(await screen.findByText('Confirm that this activity will be public.')).toBeTruthy();
    expect(session.viewer()?.provider).toBe('atproto');
    expect(api.calls.map((call) => call.url.pathname)).toEqual(['/api/bootstrap']);
    expect(back).not.toHaveBeenCalled();
  });

  test('without a profile it creates nothing', async () => {
    const { api, back, user } = await setup({
      viewer: null,
      handler: () => Response.json({ error: 'Offline.' }, { status: 503 }),
    });
    await user.type(screen.getByLabelText('Title'), 'Run');
    await user.type(screen.getByLabelText('Moving time in minutes'), '30');
    await user.press(screen.getByRole('button', { name: 'Log activity' }));
    expect(await screen.findByText(/Your profile has not loaded yet/)).toBeTruthy();
    expect(api.calls.map((call) => call.url.pathname)).toEqual(['/api/bootstrap']);
    expect(back).not.toHaveBeenCalled();
  });
});

describe('activity photos', () => {
  const picker = (asset: { uri: string; mimeType?: string; fileSize?: number } | null) =>
    ({
      launchImageLibraryAsync: async () =>
        asset ? { canceled: false, assets: [{ width: 1, height: 1, ...asset }] } : { canceled: true, assets: null },
    }) as unknown as NativeImagePicker;
  const photo = { uri: 'file:///cache/p.jpg', mimeType: 'image/jpeg', fileSize: 1000 };
  const photoProviders = (asset: { uri: string; mimeType?: string; fileSize?: number } = photo) => [{ provide: ImagePicker.SOURCE, useValue: picker(asset) }];

  test('maps picked files to upload types', () => {
    expect(photoType('image/jpeg', 'x')).toBe('image/jpeg');
    expect(photoType('image/heic', 'x.heic')).toBeNull();
    expect(photoType(undefined, 'file:///a/b.PNG')).toBe('image/png');
    expect(photoType(null, 'file:///a/b.webp?x=1')).toBe('image/webp');
    expect(photoType(null, 'file:///a/b')).toBeNull();
  });

  test('logs an activity, then uploads its photo', async () => {
    const { api, back, user } = await setup({
      providers: photoProviders(),
      handler: (url, init) => {
        if (url.protocol === 'file:') return new Response(new Uint8Array([0xff, 0xd8, 0xff]));
        if (init.method === 'PUT') return Response.json({ photo: '/api/activities/new/photo?v=1' });
        return Response.json({ id: 'new' }, { status: 201 });
      },
    });
    await user.type(screen.getByLabelText('Title'), 'Run');
    await user.type(screen.getByLabelText('Moving time in minutes'), '30');
    await user.press(screen.getByRole('button', { name: 'Add a photo' }));
    expect(await screen.findByLabelText('Activity photo')).toBeTruthy();
    await user.press(screen.getByRole('button', { name: 'Log activity' }));
    await waitFor(() => expect(back).toHaveBeenCalled());
    const put = api.calls.find((call) => call.init.method === 'PUT')!;
    expect(put.url.pathname).toBe('/api/activities/new/photo');
    expect((put.init.headers as Record<string, string>)['Content-Type']).toBe('image/jpeg');
    expect((put.init.headers as Record<string, string>)['Authorization']).toBe('Bearer dws_t');
  });

  test('a failed photo upload keeps the activity and retries only the photo', async () => {
    let fail = true;
    const { api, back, user } = await setup({
      providers: photoProviders(),
      handler: (url, init) => {
        if (url.protocol === 'file:') return new Response(new Uint8Array([0xff, 0xd8, 0xff]));
        if (init.method === 'PUT')
          return fail
            ? Response.json({ error: 'Upload a valid JPEG, PNG or WebP image.' }, { status: 400 })
            : Response.json({ photo: '/p' });
        return Response.json({ id: 'new' }, { status: 201 });
      },
    });
    await user.type(screen.getByLabelText('Title'), 'Run');
    await user.type(screen.getByLabelText('Moving time in minutes'), '30');
    await user.press(screen.getByRole('button', { name: 'Add a photo' }));
    await user.press(screen.getByRole('button', { name: 'Log activity' }));
    expect(await screen.findByText(/Your activity was logged, but the photo did not upload/)).toBeTruthy();
    expect(back).not.toHaveBeenCalled();
    fail = false;
    await user.press(screen.getByRole('button', { name: 'Retry photo upload' }));
    await waitFor(() => expect(back).toHaveBeenCalled());
    expect(api.calls.filter((call) => call.init.method === 'POST')).toHaveLength(1);
  });

  test('refuses a photo over 5 MB', async () => {
    const { user } = await setup({ providers: photoProviders({ ...photo, fileSize: 6 * 1024 * 1024 }) });
    await user.press(screen.getByRole('button', { name: 'Add a photo' }));
    expect(await screen.findByText('That photo is over 5 MB. Choose a smaller one.')).toBeTruthy();
  });

  test('editing removes the saved photo', async () => {
    const { api, back, user } = await setup({
      id: 'a1',
      providers: photoProviders(),
      handler: (url, init) => {
        if (init.method === 'DELETE') return Response.json({ photo: null });
        if (init.method === 'PATCH') return Response.json({ ok: true });
        return Response.json({ activity: { ...activity, photo: '/api/activities/a1/photo?v=1' } });
      },
    });
    await user.press(await screen.findByRole('button', { name: 'Remove photo' }));
    await user.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(back).toHaveBeenCalled());
    const del = api.calls.find((call) => call.init.method === 'DELETE')!;
    expect(del.url.pathname).toBe('/api/activities/a1/photo');
  });

  test('a photo with no reported size is checked once read, before any upload', async () => {
    const { api, user } = await setup({
      providers: photoProviders({ uri: 'file:///cache/big.jpg', mimeType: 'image/jpeg' }),
      handler: (url, init) => {
        if (url.protocol === 'file:') return new Response(new Uint8Array(6 * 1024 * 1024));
        if (init.method === 'PUT') return Response.json({ photo: '/p' });
        return Response.json({ id: 'new' }, { status: 201 });
      },
    });
    await user.type(screen.getByLabelText('Title'), 'Run');
    await user.type(screen.getByLabelText('Moving time in minutes'), '30');
    await user.press(screen.getByRole('button', { name: 'Add a photo' }));
    await user.press(screen.getByRole('button', { name: 'Log activity' }));
    expect(await screen.findByText(/That photo is over 5 MB/)).toBeTruthy();
    expect(api.calls.some((call) => call.init.method === 'PUT')).toBe(false);
    // Only the photo can be retried now: the logged activity's details are locked.
    expect(screen.getByRole('button', { name: 'Retry photo upload' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Today' })).toBeNull();
  });

  test('waits for the profile before offering a photo', async () => {
    await setup({
      providers: photoProviders(),
      viewer: null,
      handler: () => Response.json({ error: 'Offline.' }, { status: 503 }),
    });
    expect(screen.queryByRole('button', { name: 'Add a photo' })).toBeNull();
  });

  test('a failed publish takes back the photo uploaded for it', async () => {
    const { api, back, user } = await setup({
      id: 'a1',
      providers: photoProviders(),
      handler: (url, init) => {
        if (url.protocol === 'file:') return new Response(new Uint8Array([0xff, 0xd8, 0xff]));
        if (init.method === 'PUT') return Response.json({ photo: '/p' });
        if (init.method === 'PATCH') return Response.json({ error: 'Try later.' }, { status: 503 });
        if (init.method === 'DELETE') return Response.json({ photo: null });
        return Response.json({ activity });
      },
    });
    await screen.findByDisplayValue('Morning loop');
    await user.press(screen.getByRole('switch', { name: 'Public' }));
    await user.press(screen.getByRole('button', { name: 'Add a photo' }));
    await user.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Try later.')).toBeTruthy();
    const methods = api.calls.filter((call) => call.url.pathname.startsWith('/api/')).map((call) => call.init.method ?? 'GET');
    expect(methods).toEqual(['GET', 'PUT', 'PATCH', 'DELETE']);
    expect(back).not.toHaveBeenCalled();
  });

  test('says so when the photo for a failed publish cannot be taken back, and removes it next', async () => {
    let deletes = 0;
    const { api, back, user } = await setup({
      id: 'a1',
      providers: photoProviders(),
      handler: (url, init) => {
        if (url.protocol === 'file:') return new Response(new Uint8Array([0xff, 0xd8, 0xff]));
        if (init.method === 'PUT') return Response.json({ photo: '/p' });
        if (init.method === 'PATCH')
          return deletes ? Response.json({ ok: true }) : Response.json({ error: 'Try later.' }, { status: 503 });
        if (init.method === 'DELETE')
          return ++deletes === 1
            ? Response.json({ error: 'Offline.' }, { status: 503 })
            : Response.json({ photo: null });
        return Response.json({ activity });
      },
    });
    await screen.findByDisplayValue('Morning loop');
    await user.press(screen.getByRole('switch', { name: 'Public' }));
    await user.press(screen.getByRole('button', { name: 'Add a photo' }));
    await user.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/couldn't be taken back off/)).toBeTruthy();
    // Removing the photo and saving deletes it before publishing.
    await user.press(screen.getByRole('button', { name: 'Remove photo' }));
    await user.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(back).toHaveBeenCalled());
    const writes = api.calls.filter((call) => call.init.method && call.init.method !== 'GET').map((call) => call.init.method);
    expect(writes).toEqual(['PUT', 'PATCH', 'DELETE', 'DELETE', 'PATCH']);
  });

  test('after a save whose photo failed, setting a field back is still sent', async () => {
    let uploads = 0;
    const { api, back, user } = await setup({
      id: 'a1',
      providers: photoProviders(),
      handler: (url, init) => {
        if (url.protocol === 'file:') return new Response(new Uint8Array([0xff, 0xd8, 0xff]));
        if (init.method === 'PUT')
          return ++uploads === 1
            ? Response.json({ error: 'Upload failed.' }, { status: 500 })
            : Response.json({ photo: '/p' });
        if (init.method === 'PATCH') return Response.json({ ok: true });
        return Response.json({ activity: { ...activity, visibility: 'public' } });
      },
    });
    await screen.findByDisplayValue('Morning loop');
    await user.press(screen.getByRole('switch', { name: 'Public' }));
    await user.press(screen.getByRole('button', { name: 'Add a photo' }));
    await user.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Upload failed.')).toBeTruthy();
    // Back to public, as the activity was when the screen opened: it must still be saved.
    await user.press(screen.getByRole('switch', { name: 'Public' }));
    await user.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(back).toHaveBeenCalled());
    const patches = api.calls.filter((call) => call.init.method === 'PATCH').map((call) => body(call.init));
    expect(patches).toEqual([{ visibility: 'private' }, { visibility: 'public' }]);
  });

  test('AT Protocol accounts get no photo picker', async () => {
    await setup({ providers: photoProviders(), viewer: { ...viewer, provider: 'atproto' } });
    expect(screen.queryByRole('button', { name: 'Add a photo' })).toBeNull();
  });
});

afterEach(() => {
  vi.useRealTimers();
});
