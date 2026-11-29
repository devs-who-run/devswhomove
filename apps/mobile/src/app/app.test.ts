import { render, screen, userEvent } from '@ng-native/testing';
import type { Activity } from '@devs-who-move/shared-models';
import { describe, expect, test } from 'vitest';
import { globalStyles } from '../theme.ts';
import { ActivityCard } from './activity-card.ts';
import { FeedScreen } from './feed-screen.ts';
import { formatDistance, formatDuration } from './format.ts';

const activity: Activity = {
  id: 'a1',
  userId: 'u1',
  username: 'ada',
  name: 'Ada Lovelace',
  avatar: '',
  title: 'Lunch run',
  sport: 'Running',
  occurredAt: '2026-11-28T12:00:00Z',
  duration: 65,
  distance: 10.5,
  notes: 'Easy pace',
  visibility: 'public',
  source: 'web',
};

const respond = (status: number, body: unknown = {}) =>
  (async () => Response.json(body, { status })) as unknown as typeof fetch;

/** The props the engine committed for a text node. */
const props = (text: string) => (screen.getByText(text) as unknown as { props: Record<string, unknown> }).props;

describe('format', () => {
  test('durations', () => {
    expect(formatDuration(45)).toBe('45 min');
    expect(formatDuration(65)).toBe('1h 05m');
  });
  test('distances', () => {
    expect(formatDistance(10.5)).toBe('10.5 km');
    expect(formatDistance(5)).toBe('5 km');
  });
});

describe('ActivityCard', () => {
  test('shows the activity with shared light tokens', async () => {
    await render(ActivityCard, { inputs: { activity }, globalStyles });

    expect(screen.getByText('Lunch run')).toBeTruthy();
    expect(screen.getByText('1h 05m')).toBeTruthy();
    expect(screen.getByText('10.5 km')).toBeTruthy();
    // --text and --brand-text from libs/shared/design-tokens.
    expect(props('Lunch run')['color']).toBe('rgb(31, 45, 39)');
    expect(props('Running')['color']).toBe('rgb(35, 77, 60)');
  });
});

describe('FeedScreen', () => {
  test('lists the feed', async () => {
    await render(FeedScreen, { inputs: { fetcher: respond(200, { activities: [activity] }) }, globalStyles });
    expect(await screen.findByText('Lunch run')).toBeTruthy();
  });

  test('asks a signed-out viewer to sign in', async () => {
    await render(FeedScreen, { inputs: { fetcher: respond(401) }, globalStyles });
    expect(await screen.findByText('Sign in to see your feed')).toBeTruthy();
  });

  test('retries after an error', async () => {
    let calls = 0;
    const fetcher = (async () => {
      calls += 1;
      return calls === 1 ? Response.json({}, { status: 500 }) : Response.json({ activities: [] });
    }) as unknown as typeof fetch;
    await render(FeedScreen, { inputs: { fetcher }, globalStyles });

    await userEvent.setup().press(await screen.findByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('Nothing here yet')).toBeTruthy();
  });
});
