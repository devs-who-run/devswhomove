import { render, screen, userEvent, waitFor } from '@ng-native/testing';
import { NativeNavigation } from '@ng-native/router';
import { describe, expect, test } from 'vitest';
import type { Activity, Profile, ProfileSocial } from '@devs-who-move/shared-models';
import { testProviders, type Handler } from '../../testing/fakes.ts';
import { Session } from '../../core/session.ts';
import { ProfilePage } from './profile-page.ts';
import { streak, thisMonth, thisWeek, totals } from './profile-stats.ts';

const ada: Profile = {
  id: 'u1',
  username: 'ada',
  name: 'Ada Lovelace',
  avatar: '',
  bio: 'Engines and long runs.',
  location: 'London',
  sports: ['Running'],
  visibility: 'public',
};
const grace: Profile = {
  id: 'u2',
  username: 'grace',
  name: 'Grace Hopper',
  avatar: '',
  bio: 'Nanoseconds on foot.',
  location: 'Arlington',
  sports: ['Cycling', 'Walking'],
  visibility: 'public',
};

function activity(id: string, who: Profile, title: string, distance: number | null = 5): Activity {
  return {
    id,
    userId: who.id,
    username: who.username,
    name: who.name,
    avatar: '',
    title,
    sport: who.sports[0]!,
    occurredAt: new Date().toISOString(),
    duration: 30,
    distance,
    notes: '',
    visibility: 'public',
    source: 'web',
  };
}

/** Wait for the keychain, then whatever the page loads. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(options: { token?: string | null; handler?: Handler }) {
  const pushed: unknown[] = [];
  const fakes = testProviders(options);
  const navigation = { push: async (commands: unknown) => void pushed.push(commands), back: () => {} };
  return {
    fakes,
    pushed,
    providers: [...fakes.providers, { provide: NativeNavigation, useValue: navigation }],
  };
}

/** A Worker with Ada signed in and both profiles readable. */
function worker(social: ProfileSocial = { followers: 3, following: 1, viewerFollows: false }): Handler {
  return (url, init) => {
    if (url.pathname === '/api/bootstrap') return Response.json({ viewer: ada, activities: [], events: [] });
    if (url.pathname === '/api/profiles/ada')
      return Response.json({
        profile: ada,
        activities: [activity('a1', ada, 'Morning tempo'), activity('a2', ada, 'Easy jog', 7)],
        social: { followers: 2, following: 4, viewerFollows: false },
      });
    if (url.pathname === '/api/profiles/grace')
      return Response.json({ profile: grace, activities: [activity('g1', grace, 'Harbour loop')], social });
    if (url.pathname === '/api/follows' && init.method === 'POST') {
      const { follow } = JSON.parse(String(init.body)) as { follow: boolean };
      return Response.json({
        followers: social.followers + (follow ? 1 : 0),
        following: social.following,
        viewerFollows: follow,
      });
    }
    return undefined;
  };
}

describe('ProfilePage', () => {
  test('signed out, the own profile asks to sign in', async () => {
    const { providers } = setup({ token: null });
    await render(ProfilePage, { providers });
    await settle();
    expect(await screen.findByText('Your profile')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
  });

  test('the own profile shows the viewer, totals, activities and its actions', async () => {
    const { providers, pushed, fakes } = setup({ token: 'dws_saved', handler: worker() });
    const { injector } = (await render(ProfilePage, { providers })).componentRef;
    await settle();
    await injector.get(Session).refresh();

    expect(await screen.findByRole('header', { name: 'Ada Lovelace' })).toBeTruthy();
    expect(screen.getAllByText('@ada').length).toBeGreaterThan(0);
    expect(screen.getByText('Engines and long runs.')).toBeTruthy();
    expect(screen.getByText('London')).toBeTruthy();
    expect(screen.getAllByText('Running').length).toBeGreaterThan(0);
    expect(screen.getByText('Morning tempo')).toBeTruthy();
    expect(screen.getByText('Easy jog')).toBeTruthy();
    expect(screen.getByText('12')).toBeTruthy(); // kilometres
    expect(screen.getByText('1-day streak')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Follow' })).toBeNull();
    expect(fakes.api.calls.some((call) => call.url.pathname === '/api/profiles/ada')).toBe(true);

    const user = userEvent.setup();
    await user.press(screen.getByRole('button', { name: 'Log activity' }));
    await user.press(screen.getByRole('button', { name: 'Settings' }));
    expect(pushed).toEqual(['/activities/new', '/settings']);
  });

  test('another profile can be followed and unfollowed', async () => {
    const { providers, fakes } = setup({ token: 'dws_saved', handler: worker() });
    const { componentRef } = await render(ProfilePage, { providers, inputs: { username: 'grace' } });
    await settle();
    await componentRef.injector.get(Session).refresh();

    expect(await screen.findByRole('header', { name: 'Grace Hopper' })).toBeTruthy();
    expect(screen.getByText('Harbour loop')).toBeTruthy();
    expect(screen.getByText(/3 followers/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Log activity' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();

    const user = userEvent.setup();
    await user.press(await screen.findByRole('button', { name: 'Follow' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Following' })).toBeTruthy());
    expect(screen.getByText(/4 followers/)).toBeTruthy();

    await user.press(screen.getByRole('button', { name: 'Following' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Follow' })).toBeTruthy());

    const follows = fakes.api.calls.filter((call) => call.url.pathname === '/api/follows');
    expect(follows.map((call) => JSON.parse(String(call.init.body)))).toEqual([
      { userId: 'u2', follow: true },
      { userId: 'u2', follow: false },
    ]);
  });

  test('a follow the Worker refuses shows its message', async () => {
    const base = worker();
    const { providers } = setup({
      token: 'dws_saved',
      handler: (url, init) =>
        url.pathname === '/api/follows'
          ? Response.json({ error: 'Make your profile public to follow people.' }, { status: 403 })
          : base(url, init),
    });
    const { componentRef } = await render(ProfilePage, { providers, inputs: { username: 'grace' } });
    await settle();
    await componentRef.injector.get(Session).refresh();

    await userEvent.setup().press(await screen.findByRole('button', { name: 'Follow' }));
    expect(await screen.findByText('Make your profile public to follow people.')).toBeTruthy();
  });

  test('signing out reloads another profile without the old follow state', async () => {
    const { providers, fakes } = setup({
      token: 'dws_saved',
      handler: worker({ followers: 3, following: 1, viewerFollows: true }),
    });
    const { componentRef } = await render(ProfilePage, { providers, inputs: { username: 'grace' } });
    await settle();
    const session = componentRef.injector.get(Session);
    await session.refresh();
    expect(await screen.findByRole('button', { name: 'Following' })).toBeTruthy();
    const loads = () => fakes.api.calls.filter((call) => call.url.pathname === '/api/profiles/grace');
    expect(loads()).toHaveLength(1);

    session.clear();
    await waitFor(() => expect(loads()).toHaveLength(2));
    expect(loads()[1]!.init.headers).not.toHaveProperty('Authorization');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Following' })).toBeNull());
  });

  test('a follow answered after sign-out is dropped', async () => {
    const base = worker();
    let answer: (response: Response) => void = () => {};
    const { providers } = setup({
      token: 'dws_saved',
      handler: (url, init) =>
        url.pathname === '/api/follows'
          ? new Promise<Response>((resolve) => (answer = resolve))
          : base(url, init),
    });
    const { componentRef } = await render(ProfilePage, { providers, inputs: { username: 'grace' } });
    await settle();
    const session = componentRef.injector.get(Session);
    await session.refresh();

    await userEvent.setup().press(await screen.findByRole('button', { name: 'Follow' }));
    session.token.set('dws_other');
    session.viewer.set(grace);
    await settle();
    answer(Response.json({ followers: 4, following: 1, viewerFollows: true }));
    await settle();
    await settle();
    expect(screen.queryByText(/4 followers/)).toBeNull();
  });

  test('signed out, another profile shows without Follow', async () => {
    const { providers } = setup({ token: null, handler: worker() });
    await render(ProfilePage, { providers, inputs: { username: 'grace' } });
    expect(await screen.findByRole('header', { name: 'Grace Hopper' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Follow' })).toBeNull();
  });

  test('a missing profile shows the Worker message and retries', async () => {
    const { providers, fakes } = setup({
      token: null,
      handler: () => Response.json({ error: 'Profile is private or does not exist.' }, { status: 404 }),
    });
    await render(ProfilePage, { providers, inputs: { username: 'nobody' } });
    expect(await screen.findByText('Profile is private or does not exist.')).toBeTruthy();
    await userEvent.setup().press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() =>
      expect(fakes.api.calls.filter((call) => call.url.pathname === '/api/profiles/nobody')).toHaveLength(2),
    );
  });
});

describe('profile stats', () => {
  const wednesday = new Date(2026, 10, 25, 12);
  const at = (days: number, distance: number | null = 5) => ({
    ...activity(`d${days}`, ada, 'x', distance),
    occurredAt: new Date(2026, 10, 25 - days, 8).toISOString(),
  });

  test('totals, week, month and streak', () => {
    const list = [at(0), at(1, null), at(2), at(5), at(30)];
    expect(totals(list)).toEqual({ sessions: 5, distance: 20, minutes: 150, sports: 1 });
    const week = thisWeek(list, wednesday);
    expect(week.sessions).toBe(3); // Monday to Wednesday; last Thursday is the week before
    expect(week.days.map((day) => day.minutes)).toEqual([30, 30, 30, 0, 0, 0, 0]);
    expect(week.days[2]!.today).toBe(true);
    expect(thisMonth(list, wednesday)).toBe(4);
    expect(streak(list, wednesday)).toBe(3);
    expect(streak([at(1), at(2)], wednesday)).toBe(2);
    expect(streak([at(2)], wednesday)).toBe(0);
  });
});
