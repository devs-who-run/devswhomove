import type { Provider } from '@angular/core';
import { AppState, type AppStatus } from '@ng-native/device';
import { render, screen, userEvent, waitFor } from '@ng-native/testing';
import { NativeNavigation } from '@ng-native/router';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Activity, Profile } from '@devs-who-move/shared-models';
import { Session } from '../../core/session.ts';
import { testProviders, type Handler } from '../../testing/fakes.ts';
import { ActivityFormPage } from './activity-form-page.ts';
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

afterEach(() => {
  vi.useRealTimers();
});
