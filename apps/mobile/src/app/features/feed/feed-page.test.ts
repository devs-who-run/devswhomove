import { fireEvent, render, screen, userEvent, waitFor } from '@ng-native/testing';
import { describe, expect, test } from 'vitest';
import { Session } from '../../core/session.ts';
import { ActivityCard } from './activity-card.ts';
import { formatPace, formatRate, formatSpeed, formatWhen, initials, profileKey, weekSummary } from './activity-format.ts';
import { FeedPage } from './feed-page.ts';
import { activity, bodyOf, routes, setup, viewer } from './feed-testing.ts';

describe('activity format', () => {
  test('pace, speed, initials and profile keys', () => {
    expect(formatPace({ duration: 30, distance: 6 })).toBe('5:00 /km');
    expect(formatSpeed({ duration: 60, distance: 25.25 })).toBe('25.3 km/h');
    expect(formatRate({ sport: 'Tennis', duration: 60, distance: 1 })).toBeNull();
    expect(formatRate({ sport: 'Running', duration: 30, distance: null })).toBeNull();
    expect(initials('Ada  Lovelace King')).toBe('AL');
    expect(profileKey({ userId: 'did:plc:x', username: 'x.bsky.social' })).toBe('did:plc:x');
    expect(profileKey({ userId: 'u1', username: 'ada' })).toBe('ada');
    expect(formatWhen(new Date(2026, 10, 29, 7, 5).toISOString())).toBe('Nov 29, 7:05 AM');
    expect(formatWhen(new Date(2026, 0, 2, 0, 30).toISOString())).toBe('Jan 2, 12:30 AM');
  });

  test('the week runs Monday to Sunday', () => {
    const now = new Date(2026, 10, 25, 12); // a Wednesday
    const summary = weekSummary(
      [
        activity({ occurredAt: new Date(2026, 10, 23, 8).toISOString(), duration: 30, distance: 5 }),
        activity({ userId: 'u3', occurredAt: new Date(2026, 10, 25, 8).toISOString(), duration: 45, distance: null }),
        activity({ occurredAt: new Date(2026, 10, 22, 8).toISOString(), duration: 99 }),
      ],
      now,
    );
    expect(summary).toEqual({ count: 2, minutes: 75, distance: 5, people: 2 });
  });
});

describe('FeedPage', () => {
  test('signed out, it asks to sign in and loads nothing', async () => {
    const { providers, api } = setup();
    await render(FeedPage, { providers });
    expect(screen.getByText('Sign in to see your feed')).toBeTruthy();
    expect(screen.queryByText('Log')).toBeNull();
    expect(api.calls).toHaveLength(0);
  });

  test('loads the following feed and shows the cards', async () => {
    const { providers, api } = setup({
      token: 'dws_t',
      handler: routes({ 'GET /api/feed': () => Response.json({ activities: [activity()] }) }),
    });
    await render(FeedPage, { providers });
    expect(await screen.findByText('Morning run')).toBeTruthy();
    expect(api.calls[0]!.url.pathname).toBe('/api/feed');
    expect(api.calls[0]!.url.searchParams.get('scope')).toBe('following');
    expect(screen.getByText('Grace Hopper')).toBeTruthy();
    expect(screen.getAllByText('6 km')).toHaveLength(2); // the card and this week
    expect(screen.getAllByText('30 min')).toHaveLength(2);
    expect(screen.getByText('5:00 /km')).toBeTruthy();
    expect(screen.getByText('2 kudos')).toBeTruthy();
    expect(screen.getByText('1 comment')).toBeTruthy();
    expect(screen.getByText('This week')).toBeTruthy();
  });

  test('an empty feed says how to fill it, and Log opens the form', async () => {
    const { providers, navigation } = setup({
      token: 'dws_t',
      handler: routes({ 'GET /api/feed': () => Response.json({ activities: [] }) }),
    });
    await render(FeedPage, { providers });
    expect(await screen.findByText('Nothing here yet')).toBeTruthy();
    await userEvent.setup().press(screen.getByText('Log'));
    expect(navigation.pushed).toEqual(['/activities/new']);
  });

  test('pull to refresh loads the feed again', async () => {
    let title = 'Morning run';
    const { providers, api } = setup({
      token: 'dws_t',
      handler: routes({ 'GET /api/feed': () => Response.json({ activities: [activity({ title })] }) }),
    });
    await render(FeedPage, { providers });
    expect(await screen.findByText('Morning run')).toBeTruthy();
    title = 'Evening run';
    await fireEvent(screen.getByTestId('feed-refresh'), 'refresh');
    expect(await screen.findByText('Evening run')).toBeTruthy();
    expect(api.calls).toHaveLength(2);
  });

  test('an error offers a retry', async () => {
    let fail = true;
    const { providers, api } = setup({
      token: 'dws_t',
      handler: routes({
        'GET /api/feed': () =>
          fail
            ? Response.json({ error: 'The feed is down.' }, { status: 500 })
            : Response.json({ activities: [activity()] }),
      }),
    });
    await render(FeedPage, { providers });
    expect(await screen.findByText('The feed is down.')).toBeTruthy();
    fail = false;
    await userEvent.setup().press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Morning run')).toBeTruthy();
    expect(api.calls).toHaveLength(2);
  });
});

describe('ActivityCard', () => {
  test('pressing the card opens the activity, the person their profile', async () => {
    const { providers, navigation } = setup({ token: 'dws_t' });
    await render(ActivityCard, { providers, inputs: { activity: activity() } });
    const user = userEvent.setup();
    await user.press(screen.getByRole('button', { name: 'Grace Hopper: Morning run' }));
    await user.press(screen.getByRole('link', { name: 'Profile of Grace Hopper' }));
    expect(navigation.pushed).toEqual([
      ['/activities', 'a1'],
      ['/profile', 'grace'],
    ]);
  });

  test('gives and takes back kudos', async () => {
    const { providers, api } = setup({
      token: 'dws_t',
      handler: routes({
        'POST /api/activities/a1/kudos': (_url, init) => {
          const { kudos } = bodyOf(init) as { kudos: boolean };
          return Response.json({ kudos: kudos ? 3 : 2, kudoed: kudos });
        },
      }),
    });
    await render(ActivityCard, { providers, inputs: { activity: activity() } });
    const user = userEvent.setup();
    await user.press(screen.getByRole('button', { name: 'Give kudos' }));
    expect(await screen.findByText('3 kudos')).toBeTruthy();
    await user.press(screen.getByRole('button', { name: 'Remove kudos' }));
    expect(await screen.findByText('2 kudos')).toBeTruthy();
    expect(api.calls.map((call) => bodyOf(call.init))).toEqual([{ kudos: true }, { kudos: false }]);
  });

  test('no kudos on your own activity, and signed out asks to sign in', async () => {
    const own = setup({ token: 'dws_t' });
    const result = await render(ActivityCard, {
      providers: own.providers,
      inputs: { activity: activity({ userId: 'u1' }) },
    });
    result.componentRef.injector.get(Session).viewer.set(viewer);
    await result.detectChanges();
    await userEvent.setup().press(screen.getByRole('button', { name: 'Give kudos' }));
    expect(own.api.calls).toHaveLength(0);

    const out = setup();
    await render(ActivityCard, { providers: out.providers, inputs: { activity: activity() } });
    await userEvent.setup().press(screen.getByRole('button', { name: 'Give kudos' }));
    await waitFor(() => expect(screen.getByText('Sign in to give kudos.')).toBeTruthy());
    expect(out.api.calls).toHaveLength(0);
  });

  test('a kudos result that comes back after the card shows another activity is dropped', async () => {
    let answer!: (response: Response) => void;
    const { providers, api } = setup({
      token: 'dws_t',
      handler: routes({
        'POST /api/activities/a1/kudos': () => new Promise<Response>((resolve) => (answer = resolve)),
      }),
    });
    const result = await render(ActivityCard, { providers, inputs: { activity: activity() } });
    await userEvent.setup().press(screen.getByRole('button', { name: 'Give kudos' }));
    await waitFor(() => expect(api.calls).toHaveLength(1));
    // The list recycles this card for another activity while the request is out.
    result.componentRef.setInput('activity', activity({ id: 'a2', title: 'Evening ride', kudos: 7 }));
    await result.detectChanges();
    expect(screen.getByText('7 kudos')).toBeTruthy();
    answer(Response.json({ kudos: 3, kudoed: true }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    await result.detectChanges();
    expect(screen.getByText('7 kudos')).toBeTruthy();
    const give = screen.getByRole('button', { name: 'Give kudos' });
    expect(give.props['accessibilityState']).toMatchObject({ selected: false, disabled: false });
  });
});
