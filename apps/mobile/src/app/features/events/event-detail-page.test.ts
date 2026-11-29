import { render, screen, userEvent, waitFor } from '@ng-native/testing';
import { describe, expect, test } from 'vitest';
import { Session } from '../../core/session.ts';
import { testProviders, type Handler } from '../../testing/fakes.ts';
import { EventDetailPage } from './event-detail-page.ts';
import { bodyOf, deferred, fakeBrowser, fakeDialogs, fakeNavigation, settle, sportEvent, viewer } from './testing.ts';

function setup(token: string | null, handler: Handler, confirm = true) {
  const browser = fakeBrowser();
  const fakes = testProviders({ token, handler, browser: browser.browser });
  const nav = fakeNavigation();
  const dialogs = fakeDialogs(confirm);
  return {
    ...fakes,
    nav,
    dialogs,
    opened: browser.opened,
    providers: [...fakes.providers, nav.provider, dialogs.provider],
  };
}

const hosted = sportEvent({
  id: 'e1',
  hostId: 'u1',
  conferenceName: 'NG-Conf',
  conferenceUrl: 'https://ng-conf.example/2099',
  clubSlug: 'angular-runners',
  clubName: 'Angular runners',
});

describe('EventDetailPage', () => {
  test('shows the event, and signed out a join goes to sign-in', async () => {
    const { providers, nav, api } = setup(null, (url) =>
      url.pathname === '/api/events' ? Response.json({ events: [sportEvent({ id: 'other' }), sportEvent()] }) : undefined,
    );
    await render(EventDetailPage, { inputs: { id: 'e1' }, providers });
    await waitFor(() => screen.getByText('North gate, city park'));
    expect(screen.getByText('Easy pace, coffee after.')).toBeTruthy();
    expect(screen.getByText('Grace')).toBeTruthy();
    expect(screen.getByText('7 spots left')).toBeTruthy();
    await userEvent.setup().press(screen.getByText('Count me in'));
    expect(nav.calls).toEqual([{ method: 'push', commands: ['/sign-in'] }]);
    // Attendees are the host's alone.
    expect(api.calls.some((call) => call.url.pathname.endsWith('/attendees'))).toBe(false);
  });

  test('joins and leaves', async () => {
    let joined = false;
    const { providers, api } = setup('dws_t', (url, init) => {
      if (url.pathname === '/api/events') return Response.json({ events: [sportEvent({ joined })] });
      if (url.pathname === '/api/events/e1/join') {
        joined = bodyOf(init)['join'] as boolean;
        return Response.json({ ok: true });
      }
      return undefined;
    });
    await render(EventDetailPage, { inputs: { id: 'e1' }, providers });
    const user = userEvent.setup();
    await waitFor(() => screen.getByText('Count me in'));
    await user.press(screen.getByText('Count me in'));
    await waitFor(() => screen.getByText('You’re going · Leave'));
    await user.press(screen.getByText('You’re going · Leave'));
    await waitFor(() => screen.getByText('Count me in'));
    const joins = api.calls.filter((call) => call.url.pathname.endsWith('/join'));
    expect(joins.map((call) => [call.init.method, bodyOf(call.init)])).toEqual([
      ['POST', { join: true }],
      ['POST', { join: false }],
    ]);
  });

  test('an older load does not replace the reload after a join', async () => {
    let joined = false;
    let gets = 0;
    const held = deferred();
    const { providers } = setup('dws_t', (url) => {
      if (url.pathname === '/api/events') {
        gets++;
        return gets === 2 ? held.response : Response.json({ events: [sportEvent({ joined })] });
      }
      if (url.pathname === '/api/events/e1/join') {
        joined = true;
        return Response.json({ ok: true });
      }
      return undefined;
    });
    const { componentRef } = await render(EventDetailPage, { inputs: { id: 'e1' }, providers });
    await waitFor(() => screen.getByText('Count me in'));
    const stale = componentRef.instance.load();
    await userEvent.setup().press(screen.getByText('Count me in'));
    await waitFor(() => screen.getByText('You’re going · Leave'));
    held.release(Response.json({ events: [sportEvent({ joined: false })] }));
    await stale;
    await settle();
    expect(screen.getByText('You’re going · Leave')).toBeTruthy();
  });

  test('the host sees attendees, opens the conference link and cancels after confirming', async () => {
    const { providers, api, nav, dialogs, opened } = setup('dws_t', (url, init) => {
      if (url.pathname === '/api/events') return Response.json({ events: [hosted] });
      if (url.pathname === '/api/events/e1/attendees')
        return Response.json({ attendees: [{ name: 'Linus', avatar: '' }] });
      if (url.pathname === '/api/events/e1' && init.method === 'POST') return Response.json({ ok: true });
      return undefined;
    });
    const { componentRef } = await render(EventDetailPage, { inputs: { id: 'e1' }, providers });
    componentRef.injector.get(Session).viewer.set(viewer);
    await waitFor(() => screen.getByText('Linus'));
    expect(screen.getByText('You')).toBeTruthy();
    expect(screen.queryByText('Count me in')).toBeNull();

    const user = userEvent.setup();
    await user.press(screen.getByText('NG-Conf'));
    expect(opened).toEqual(['https://ng-conf.example/2099']);
    await user.press(screen.getByText('Angular runners'));
    expect(nav.calls[0]).toEqual({ method: 'push', commands: ['/clubs', 'angular-runners'] });

    await user.press(screen.getByText('Cancel event'));
    await waitFor(() => expect(nav.calls.at(-1)).toEqual({ method: 'back' }));
    expect(dialogs.asked).toEqual(['Cancel "Sunrise 5k" for everyone?']);
    const cancel = api.calls.find((call) => call.url.pathname === '/api/events/e1')!;
    expect(cancel.init.method).toBe('POST');
  });

  test('declining the confirmation keeps the event', async () => {
    const { providers, api, dialogs } = setup(
      'dws_t',
      (url) => {
        if (url.pathname === '/api/events') return Response.json({ events: [hosted] });
        if (url.pathname === '/api/events/e1/attendees') return Response.json({ attendees: [] });
        return undefined;
      },
      false,
    );
    const { componentRef } = await render(EventDetailPage, { inputs: { id: 'e1' }, providers });
    componentRef.injector.get(Session).viewer.set(viewer);
    await waitFor(() => screen.getByText('No one has joined yet.'));
    await userEvent.setup().press(screen.getByText('Cancel event'));
    await waitFor(() => expect(dialogs.asked.length).toBe(1));
    expect(api.calls.some((call) => call.url.pathname === '/api/events/e1')).toBe(false);
  });

  test('a missing event says so', async () => {
    const { providers } = setup(null, (url) =>
      url.pathname === '/api/events' ? Response.json({ events: [] }) : undefined,
    );
    await render(EventDetailPage, { inputs: { id: 'gone' }, providers });
    await waitFor(() => screen.getByText('This event is no longer available.'));
  });
});
