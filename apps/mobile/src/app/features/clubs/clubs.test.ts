import { signal } from '@angular/core';
import { SCREEN_IN_FRONT } from '@ng-native/device';
import { render, screen, userEvent, waitFor, within } from '@ng-native/testing';
import { describe, expect, test } from 'vitest';
import type { ClubDetail } from '@devs-who-move/shared-models';
import { Session } from '../../core/session.ts';
import { testProviders, type Handler } from '../../testing/fakes.ts';
import {
  bodyOf,
  club,
  deferred,
  fakeDialogs,
  fakeNavigation,
  settle,
  sportEvent,
  viewer,
} from '../events/testing.ts';
import { ClubDetailPage } from './club-detail-page.ts';
import { ClubsPage } from './clubs-page.ts';

function setup(token: string | null, handler: Handler, confirm = true) {
  const fakes = testProviders({ token, handler });
  const nav = fakeNavigation();
  const dialogs = fakeDialogs(confirm);
  return { ...fakes, nav, dialogs, providers: [...fakes.providers, nav.provider, dialogs.provider] };
}

describe('ClubsPage', () => {
  test('lists clubs with member counts and joined state; signed out a join goes to sign-in', async () => {
    const { providers, nav, api } = setup(null, (url) =>
      url.pathname === '/api/clubs'
        ? Response.json({
            clubs: [club(), club({ id: 'c2', slug: 'walkers', name: 'Walkers', sport: null, members: 1, joined: true })],
          })
        : undefined,
    );
    await render(ClubsPage, { providers });
    await waitFor(() => screen.getByText('Angular runners'));
    expect(screen.getByText('Running · 4 members')).toBeTruthy();
    expect(screen.getByText('All sports · 1 member')).toBeTruthy();
    expect(screen.getByText('Joined · Leave')).toBeTruthy();
    expect(screen.queryByText('New')).toBeNull();
    await userEvent.setup().press(screen.getByText('Join club'));
    expect(nav.calls).toEqual([{ method: 'push', commands: ['/sign-in'] }]);
    expect(api.calls.some((call) => call.url.pathname.endsWith('/membership'))).toBe(false);
  });

  test('joins a club, and a card opens it', async () => {
    const { providers, api, nav } = setup('dws_t', (url, init) => {
      if (url.pathname === '/api/clubs') return Response.json({ clubs: [club()] });
      if (url.pathname === '/api/clubs/angular-runners/membership')
        return Response.json({ club: club({ joined: bodyOf(init)['join'] as boolean, members: 5 }) });
      return undefined;
    });
    await render(ClubsPage, { providers });
    const user = userEvent.setup();
    await waitFor(() => screen.getByText('Join club'));
    await user.press(screen.getByText('Join club'));
    await waitFor(() => screen.getByText('Joined · Leave'));
    expect(screen.getByText('Running · 5 members')).toBeTruthy();
    const membership = api.calls.find((call) => call.url.pathname.endsWith('/membership'))!;
    expect([membership.init.method, bodyOf(membership.init)]).toEqual(['POST', { join: true }]);
    await user.press(screen.getByText('Angular runners'));
    expect(nav.calls).toEqual([{ method: 'push', commands: ['/clubs', 'angular-runners'] }]);
  });

  test('owned clubs have no join button', async () => {
    const { providers } = setup('dws_t', (url) =>
      url.pathname === '/api/clubs' ? Response.json({ clubs: [club({ owned: true, joined: true })] }) : undefined,
    );
    await render(ClubsPage, { providers });
    await waitFor(() => screen.getByText('Your club'));
    expect(screen.queryByText('Join club')).toBeNull();
  });

  test('starts a club and opens it', async () => {
    const { providers, api, nav } = setup('dws_t', (url, init) => {
      if (url.pathname === '/api/clubs' && init.method === 'POST')
        return Response.json({ club: club({ slug: 'lunch-riders', name: 'Lunch riders', owned: true }) }, { status: 201 });
      if (url.pathname === '/api/clubs') return Response.json({ clubs: [] });
      return undefined;
    });
    await render(ClubsPage, { providers });
    const user = userEvent.setup();
    await waitFor(() => screen.getByText('No clubs yet.'));
    await user.press(screen.getByText('New'));
    await user.press(screen.getByText('Create club'));
    await waitFor(() => screen.getByText('Give the club a name.'));
    expect(api.calls.filter((call) => call.init.method === 'POST')).toEqual([]);

    await user.type(screen.getByLabelText('Club name'), 'Lunch riders');
    await user.type(screen.getByLabelText('Club description'), 'Noon spins.');
    await user.press(screen.getByText('Cycling'));
    await user.press(screen.getByText('Create club'));
    await waitFor(() => expect(nav.calls).toEqual([{ method: 'push', commands: ['/clubs', 'lunch-riders'] }]));
    const post = api.calls.find((call) => call.init.method === 'POST')!;
    expect(bodyOf(post.init)).toEqual({ name: 'Lunch riders', description: 'Noon spins.', sport: 'Cycling' });
  });

  test('the sport chips tell a screen reader which one is selected', async () => {
    const { providers } = setup('dws_t', (url) =>
      url.pathname === '/api/clubs' ? Response.json({ clubs: [] }) : undefined,
    );
    await render(ClubsPage, { providers });
    const user = userEvent.setup();
    await waitFor(() => screen.getByText('New'));
    await user.press(screen.getByText('New'));
    const initial = screen.getAllByRole('radio', { checked: true });
    expect(initial).toHaveLength(1);
    expect(within(initial[0]!).getByText('All sports')).toBeTruthy();
    await user.press(screen.getByText('Cycling'));
    const checked = screen.getAllByRole('radio', { checked: true });
    expect(checked).toHaveLength(1);
    expect(within(checked[0]!).getByText('Cycling')).toBeTruthy();
  });

  test('a list fetched before a join does not undo it', async () => {
    let gets = 0;
    const held = deferred();
    const { providers } = setup('dws_t', (url) => {
      if (url.pathname === '/api/clubs') {
        gets++;
        return gets === 2 ? held.response : Response.json({ clubs: [club()] });
      }
      if (url.pathname === '/api/clubs/angular-runners/membership')
        return Response.json({ club: club({ joined: true, members: 5 }) });
      return undefined;
    });
    const { componentRef } = await render(ClubsPage, { providers });
    await waitFor(() => screen.getByText('Join club'));
    const stale = componentRef.instance.load();
    await userEvent.setup().press(screen.getByText('Join club'));
    await waitFor(() => screen.getByText('Joined · Leave'));
    held.release(Response.json({ clubs: [club()] }));
    await stale;
    await settle();
    expect(screen.getByText('Joined · Leave')).toBeTruthy();
    expect(screen.getByText('Running · 5 members')).toBeTruthy();
  });

  test('a private profile is told to go public before joining', async () => {
    const { providers, api } = setup('dws_t', (url) =>
      url.pathname === '/api/clubs' ? Response.json({ clubs: [club()] }) : undefined,
    );
    const { componentRef } = await render(ClubsPage, { providers });
    componentRef.injector.get(Session).viewer.set({ ...viewer, visibility: 'private' });
    await waitFor(() => screen.getByText('Clubs are public.'));
    await userEvent.setup().press(screen.getByText('Join club'));
    await waitFor(() => screen.getByText('Make your profile public to join clubs.'));
    expect(api.calls.some((call) => call.url.pathname.endsWith('/membership'))).toBe(false);
  });
});

function detail(overrides: Partial<ClubDetail> = {}): ClubDetail {
  return {
    club: club(),
    members: [
      { id: 'u2', username: 'grace', name: 'Grace', avatar: '', role: 'owner' },
      { id: 'did:plc:abc', username: 'linus.bsky.social', name: 'Linus', avatar: '', role: 'member' },
    ],
    activities: [
      {
        id: 'a1',
        userId: 'u2',
        username: 'grace',
        name: 'Grace',
        avatar: '',
        title: 'Tempo run',
        sport: 'Running',
        occurredAt: '2099-01-01T07:00:00.000Z',
        duration: 45,
        distance: 8.5,
        notes: '',
        visibility: 'public',
        source: 'web',
      },
    ],
    events: [sportEvent({ title: 'Club long run', clubSlug: 'angular-runners' })],
    ...overrides,
  };
}

describe('ClubDetailPage', () => {
  test('shows the club, members, events and activity; members open profiles', async () => {
    const { providers, nav, api } = setup(null, (url) =>
      url.pathname === '/api/clubs/angular-runners' ? Response.json(detail()) : undefined,
    );
    await render(ClubDetailPage, { inputs: { slug: 'angular-runners' }, providers });
    await waitFor(() => screen.getByText('Devs who run.'));
    expect(screen.getByText('4 members · Started by Grace')).toBeTruthy();
    expect(screen.getByText('Club long run')).toBeTruthy();
    expect(screen.getByText('Tempo run')).toBeTruthy();
    expect(screen.getByText('45 min · 8.5 km')).toBeTruthy();
    expect(screen.getByText('Owner')).toBeTruthy();
    expect(api.calls[0]!.url.pathname).toBe('/api/clubs/angular-runners');

    const user = userEvent.setup();
    await user.press(screen.getByLabelText('Grace'));
    await user.press(screen.getByLabelText('Linus'));
    await user.press(screen.getByText('Join club'));
    expect(nav.calls).toEqual([
      { method: 'push', commands: ['/profile', 'grace'] },
      { method: 'push', commands: ['/profile', 'did:plc:abc'] },
      { method: 'push', commands: ['/sign-in'] },
    ]);
  });

  test('joins and leaves the club, and a member can host a club event', async () => {
    let joined = false;
    const { providers, api, nav } = setup('dws_t', (url, init) => {
      if (url.pathname === '/api/clubs/angular-runners') return Response.json(detail({ club: club({ joined }) }));
      if (url.pathname === '/api/clubs/angular-runners/membership') {
        joined = bodyOf(init)['join'] as boolean;
        return Response.json({ club: club({ joined }) });
      }
      return undefined;
    });
    await render(ClubDetailPage, { inputs: { slug: 'angular-runners' }, providers });
    const user = userEvent.setup();
    await waitFor(() => screen.getByText('Join club'));
    await user.press(screen.getByText('Join club'));
    await waitFor(() => screen.getByText('Leave club'));
    await user.press(screen.getByText('Host a club event'));
    expect(nav.calls).toEqual([{ method: 'push', commands: ['/events/new'], options: { queryParams: { club: 'c1' } } }]);
    await user.press(screen.getByText('Leave club'));
    await waitFor(() => screen.getByText('Join club'));
    const calls = api.calls.filter((call) => call.url.pathname.endsWith('/membership'));
    expect(calls.map((call) => bodyOf(call.init))).toEqual([{ join: true }, { join: false }]);
  });

  test('joins a club event from the club', async () => {
    const { providers, api } = setup('dws_t', (url) => {
      if (url.pathname === '/api/clubs/angular-runners') return Response.json(detail());
      if (url.pathname === '/api/events/e1/join') return Response.json({ ok: true });
      return undefined;
    });
    await render(ClubDetailPage, { inputs: { slug: 'angular-runners' }, providers });
    await waitFor(() => screen.getByText('Count me in'));
    await userEvent.setup().press(screen.getByText('Count me in'));
    await waitFor(() => expect(api.calls.some((call) => call.url.pathname === '/api/events/e1/join')).toBe(true));
    const join = api.calls.find((call) => call.url.pathname === '/api/events/e1/join')!;
    expect(bodyOf(join.init)).toEqual({ join: true });
  });

  test('the owner deletes the club after confirming', async () => {
    const { providers, api, nav, dialogs } = setup('dws_t', (url, init) => {
      if (url.pathname === '/api/clubs/angular-runners' && init.method === 'DELETE') return Response.json({ ok: true });
      if (url.pathname === '/api/clubs/angular-runners')
        return Response.json(detail({ club: club({ owned: true, joined: true }) }));
      return undefined;
    });
    const { componentRef } = await render(ClubDetailPage, { inputs: { slug: 'angular-runners' }, providers });
    componentRef.injector.get(Session).viewer.set(viewer);
    await waitFor(() => screen.getByText('Delete club'));
    expect(screen.queryByText('Leave club')).toBeNull();
    await userEvent.setup().press(screen.getByText('Delete club'));
    await waitFor(() => expect(nav.calls).toEqual([{ method: 'back' }]));
    expect(dialogs.asked).toEqual(['Delete "Angular runners"?']);
    expect(api.calls.some((call) => call.init.method === 'DELETE')).toBe(true);
  });

  test('a failed refresh shows its error, and the next good load clears it', async () => {
    let fail = false;
    const { providers } = setup(null, (url) =>
      url.pathname === '/api/clubs/angular-runners'
        ? fail
          ? Response.json({ error: 'Down for maintenance.' }, { status: 503 })
          : Response.json(detail())
        : undefined,
    );
    const { componentRef } = await render(ClubDetailPage, { inputs: { slug: 'angular-runners' }, providers });
    await waitFor(() => screen.getByText('Devs who run.'));
    fail = true;
    await componentRef.instance.load();
    await waitFor(() => screen.getByText('Down for maintenance.'));
    fail = false;
    await componentRef.instance.load();
    await waitFor(() => expect(screen.queryByText('Down for maintenance.')).toBeNull());
    expect(screen.getByText('Devs who run.')).toBeTruthy();
  });

  test('reloads when the page is in front again, so an event joined on its own screen shows', async () => {
    let joined = false;
    const inFront = signal(true);
    const { providers, api } = setup('dws_t', (url) =>
      url.pathname === '/api/clubs/angular-runners'
        ? Response.json(detail({ events: [sportEvent({ title: 'Club long run', joined })] }))
        : undefined,
    );
    await render(ClubDetailPage, {
      inputs: { slug: 'angular-runners' },
      providers: [...providers, { provide: SCREEN_IN_FRONT, useValue: inFront }],
    });
    await waitFor(() => screen.getByText('Count me in'));
    inFront.set(false);
    joined = true;
    await settle();
    inFront.set(true);
    await waitFor(() => screen.getByText('Leave event'));
    expect(api.calls.filter((call) => call.url.pathname === '/api/clubs/angular-runners')).toHaveLength(2);
  });

  test('an older load does not replace the reload after joining', async () => {
    let joined = false;
    let gets = 0;
    const held = deferred();
    const { providers } = setup('dws_t', (url, init) => {
      if (url.pathname === '/api/clubs/angular-runners') {
        gets++;
        return gets === 2 ? held.response : Response.json(detail({ club: club({ joined }) }));
      }
      if (url.pathname === '/api/clubs/angular-runners/membership') {
        joined = bodyOf(init)['join'] as boolean;
        return Response.json({ club: club({ joined }) });
      }
      return undefined;
    });
    const { componentRef } = await render(ClubDetailPage, { inputs: { slug: 'angular-runners' }, providers });
    await waitFor(() => screen.getByText('Join club'));
    const stale = componentRef.instance.load();
    await userEvent.setup().press(screen.getByText('Join club'));
    await waitFor(() => screen.getByText('Leave club'));
    held.release(Response.json(detail({ club: club({ joined: false }) })));
    await stale;
    await settle();
    expect(screen.getByText('Leave club')).toBeTruthy();
  });

  test('an unknown club says so', async () => {
    const { providers } = setup(null, () => Response.json({ error: 'Club not found.' }, { status: 404 }));
    await render(ClubDetailPage, { inputs: { slug: 'nope' }, providers });
    await waitFor(() => screen.getByText('Club not found.'));
    expect(screen.getByText('We couldn’t find that club.')).toBeTruthy();
  });
});
