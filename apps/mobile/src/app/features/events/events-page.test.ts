import { render, screen, userEvent, waitFor } from '@ng-native/testing';
import { describe, expect, test } from 'vitest';
import { testProviders, type Handler } from '../../testing/fakes.ts';
import { EventsPage } from './events-page.ts';
import { bodyOf, deferred, fakeNavigation, settle, sportEvent } from './testing.ts';

function setup(token: string | null, handler: Handler) {
  const fakes = testProviders({ token, handler });
  const nav = fakeNavigation();
  return { ...fakes, nav, providers: [...fakes.providers, nav.provider] };
}

describe('EventsPage', () => {
  test('lists upcoming events with date, sport, place and attendees', async () => {
    const { providers, api } = setup(null, (url) =>
      url.pathname === '/api/events'
        ? Response.json({ events: [sportEvent(), sportEvent({ id: 'e2', title: 'Hill reps', attendees: 10 })] })
        : undefined,
    );
    await render(EventsPage, { providers });
    await waitFor(() => screen.getByText('Sunrise 5k'));
    expect(screen.getByText('Hill reps')).toBeTruthy();
    expect(screen.getAllByText('Running').length).toBe(2);
    expect(screen.getAllByText('North gate, city park').length).toBe(2);
    expect(screen.getAllByText('3 going').length).toBe(1);
    expect(screen.getByText('7 spots left')).toBeTruthy();
    expect(screen.getByText('This one’s full')).toBeTruthy();
    expect(api.calls[0]!.url.pathname).toBe('/api/events');
    // Signed out: no "New" header item.
    expect(screen.queryByText('New')).toBeNull();
  });

  test('signed out, joining goes to sign-in', async () => {
    const { providers, nav, api } = setup(null, (url) =>
      url.pathname === '/api/events' ? Response.json({ events: [sportEvent()] }) : undefined,
    );
    await render(EventsPage, { providers });
    await waitFor(() => screen.getByText('Count me in'));
    await userEvent.setup().press(screen.getByText('Count me in'));
    expect(nav.calls).toEqual([{ method: 'push', commands: ['/sign-in'] }]);
    expect(api.calls.some((call) => call.url.pathname.endsWith('/join'))).toBe(false);
  });

  test('joins and leaves, then reloads', async () => {
    let joined = false;
    const { providers, api } = setup('dws_t', (url, init) => {
      if (url.pathname === '/api/events')
        return Response.json({ events: [sportEvent({ id: 'at://did:plc:x/e/1', joined, attendees: joined ? 4 : 3 })] });
      if (url.pathname === '/api/events/at%3A%2F%2Fdid%3Aplc%3Ax%2Fe%2F1/join' && init.method === 'POST') {
        joined = bodyOf(init)['join'] as boolean;
        return Response.json({ ok: true });
      }
      return undefined;
    });
    await render(EventsPage, { providers });
    const user = userEvent.setup();
    await waitFor(() => screen.getByText('Count me in'));
    await user.press(screen.getByText('Count me in'));
    await waitFor(() => screen.getByText('You’re going · Leave'));
    expect(screen.getByText('4 going')).toBeTruthy();
    await user.press(screen.getByText('You’re going · Leave'));
    await waitFor(() => screen.getByText('Count me in'));
    const joins = api.calls.filter((call) => call.url.pathname.endsWith('/join'));
    expect(joins.map((call) => bodyOf(call.init))).toEqual([{ join: true }, { join: false }]);
    expect((joins[0]!.init.headers as Record<string, string>)['Authorization']).toBe('Bearer dws_t');
  });

  test('shows the Worker error when joining fails', async () => {
    const { providers } = setup('dws_t', (url) => {
      if (url.pathname === '/api/events') return Response.json({ events: [sportEvent()] });
      return Response.json({ error: 'This event is full.' }, { status: 409 });
    });
    await render(EventsPage, { providers });
    await waitFor(() => screen.getByText('Count me in'));
    await userEvent.setup().press(screen.getByText('Count me in'));
    await waitFor(() => screen.getByText('This event is full.'));
  });

  test('New pushes the form, and a card opens the event', async () => {
    const { providers, nav } = setup('dws_t', (url) =>
      url.pathname === '/api/events' ? Response.json({ events: [sportEvent()] }) : undefined,
    );
    await render(EventsPage, { providers });
    const user = userEvent.setup();
    await waitFor(() => screen.getByText('Sunrise 5k'));
    await user.press(screen.getByText('New'));
    await user.press(screen.getByText('Sunrise 5k'));
    expect(nav.calls).toEqual([
      { method: 'push', commands: ['/events/new'] },
      { method: 'push', commands: ['/events', 'e1'] },
    ]);
  });

  test('empty state and load errors', async () => {
    let fail = true;
    const { providers } = setup(null, (url) =>
      url.pathname === '/api/events'
        ? fail
          ? Response.json({ error: 'Down for maintenance.' }, { status: 503 })
          : Response.json({ events: [] })
        : undefined,
    );
    await render(EventsPage, { providers });
    await waitFor(() => screen.getByText('Down for maintenance.'));
    fail = false;
    await userEvent.setup().press(screen.getByText('Try again'));
    await waitFor(() => screen.getByText('Be the reason someone gets outside.'));
  });

  test('a list fetched before a join does not overwrite the reload after it', async () => {
    let joined = false;
    let gets = 0;
    const held = deferred();
    const { providers } = setup('dws_t', (url, init) => {
      if (url.pathname === '/api/events') {
        gets++;
        return gets === 2 ? held.response : Response.json({ events: [sportEvent({ joined })] });
      }
      if (url.pathname === '/api/events/e1/join' && init.method === 'POST') {
        joined = true;
        return Response.json({ ok: true });
      }
      return undefined;
    });
    const { componentRef } = await render(EventsPage, { providers });
    await waitFor(() => screen.getByText('Count me in'));
    const stale = componentRef.instance.load();
    await userEvent.setup().press(screen.getByText('Count me in'));
    await waitFor(() => screen.getByText('You’re going · Leave'));
    held.release(Response.json({ events: [sportEvent({ joined: false })] }));
    await stale;
    await settle();
    expect(screen.getByText('You’re going · Leave')).toBeTruthy();
  });
});
