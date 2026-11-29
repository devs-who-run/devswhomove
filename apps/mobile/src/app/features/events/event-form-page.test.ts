import { fireEvent, render, screen, userEvent, waitFor } from '@ng-native/testing';
import { describe, expect, test } from 'vitest';
import { Session } from '../../core/session.ts';
import { testProviders, type Handler } from '../../testing/fakes.ts';
import { EventFormPage, emptyEvent, startsAt } from './event-form-page.ts';
import { bodyOf, club, fakeNavigation, settle, viewer } from './testing.ts';

function setup(token: string | null, handler: Handler) {
  const fakes = testProviders({ token, handler });
  const nav = fakeNavigation();
  return { ...fakes, nav, providers: [...fakes.providers, nav.provider] };
}

const clubs = () =>
  Response.json({ clubs: [club({ id: 'c1', name: 'Angular runners', joined: true }), club({ id: 'c2', name: 'Not mine' })] });

describe('startsAt', () => {
  test('parses a local date and time, and rejects malformed ones', () => {
    expect(startsAt('2099-05-07', '09:30')?.getHours()).toBe(9);
    expect(startsAt('2099-02-31', '09:30')).toBeNull();
    expect(startsAt('2099-05-07', '25:00')).toBeNull();
    expect(startsAt('tomorrow', '09:30')).toBeNull();
    expect(emptyEvent(new Date(2099, 0, 31, 15)).date).toBe('2099-02-01');
    // The night before a spring-forward day (2027-03-14 in the US): 24 hours on would skip it.
    expect(emptyEvent(new Date(2027, 2, 13, 23, 30)).date).toBe('2027-03-14');
    expect(emptyEvent(new Date(2027, 10, 6, 23, 30)).date).toBe('2027-11-07');
  });
});

describe('EventFormPage', () => {
  test('signed out shows the sign-in prompt', async () => {
    const { providers } = setup(null, () => undefined);
    await render(EventFormPage, { providers });
    await settle();
    expect(screen.getByText('Sign in to host an event')).toBeTruthy();
    expect(screen.queryByText('Create event')).toBeNull();
  });

  test('validates before sending anything', async () => {
    const { providers, api } = setup('dws_t', (url) => (url.pathname === '/api/clubs' ? clubs() : undefined));
    await render(EventFormPage, { providers });
    const user = userEvent.setup();
    await waitFor(() => screen.getByText('Create event'));
    await user.clear(screen.getByLabelText('Total spots'));
    await user.type(screen.getByLabelText('Total spots'), '500');
    await user.type(screen.getByLabelText('Conference URL'), 'http://insecure.example');
    await user.press(screen.getByText('Create event'));
    await waitFor(() => screen.getByText('Give the event a title.'));
    expect(screen.getByText('Add a meeting area.')).toBeTruthy();
    expect(screen.getByText('Spots must be a whole number from 2 to 200.')).toBeTruthy();
    expect(screen.getByText('Add a conference name for the conference URL.')).toBeTruthy();
    expect(api.calls.filter((call) => call.url.pathname === '/api/events')).toEqual([]);
  });

  test('shows the description and conference-name length errors', async () => {
    const { providers, api } = setup('dws_t', () => undefined);
    await render(EventFormPage, { providers });
    const user = userEvent.setup();
    await waitFor(() => screen.getByText('Create event'));
    await fireEvent.changeText(screen.getByLabelText('Description'), 'x'.repeat(1001));
    await fireEvent.changeText(screen.getByLabelText('Conference name'), 'x'.repeat(101));
    await user.press(screen.getByText('Create event'));
    await waitFor(() => screen.getByText('The plan must be at most 1000 characters.'));
    expect(screen.getByText('Conference name must be at most 100 characters.')).toBeTruthy();
    expect(api.calls.filter((call) => call.url.pathname === '/api/events')).toEqual([]);
  });

  test('creates the event and replaces the form with it', async () => {
    const { providers, api, nav } = setup('dws_t', (url, init) => {
      if (url.pathname === '/api/clubs') return clubs();
      if (url.pathname === '/api/events' && init.method === 'POST')
        return Response.json({ id: 'new-id' }, { status: 201 });
      return undefined;
    });
    await render(EventFormPage, { providers });
    const user = userEvent.setup();
    await waitFor(() => screen.getByText('Angular runners'));
    expect(screen.queryByText('Not mine')).toBeNull();
    await user.type(screen.getByLabelText('Title'), 'Lunch ride');
    await user.press(screen.getByText('Cycling'));
    await user.clear(screen.getByLabelText('Date'));
    await user.type(screen.getByLabelText('Date'), '2099-05-07');
    await user.clear(screen.getByLabelText('Time'));
    await user.type(screen.getByLabelText('Time'), '12:15');
    await user.type(screen.getByLabelText('Meeting area'), 'Bike shed');
    await user.type(screen.getByLabelText('Conference name'), 'NG-Conf');
    await user.type(screen.getByLabelText('Conference URL'), 'https://ng-conf.example');
    await user.press(screen.getByText('Angular runners'));
    await user.press(screen.getByText('Create event'));
    await waitFor(() => expect(nav.calls).toEqual([{ method: 'replace', commands: ['/events', 'new-id'] }]));

    const post = api.calls.find((call) => call.url.pathname === '/api/events')!;
    expect(post.init.method).toBe('POST');
    expect(bodyOf(post.init)).toEqual({
      title: 'Lunch ride',
      sport: 'Cycling',
      startsAt: new Date(2099, 4, 7, 12, 15).toISOString(),
      location: 'Bike shed',
      description: '',
      level: 'All levels welcome',
      capacity: 12,
      conferenceName: 'NG-Conf',
      conferenceUrl: 'https://ng-conf.example',
      clubId: 'c1',
    });
  });

  test('shows the Worker error', async () => {
    const { providers, nav } = setup('dws_t', (url) =>
      url.pathname === '/api/events'
        ? Response.json({ error: 'Meeting area must be at most 150 characters.' }, { status: 400 })
        : undefined,
    );
    await render(EventFormPage, { providers });
    const user = userEvent.setup();
    await waitFor(() => screen.getByText('Create event'));
    await user.type(screen.getByLabelText('Title'), 'Run');
    await user.type(screen.getByLabelText('Meeting area'), 'Park');
    await user.press(screen.getByText('Create event'));
    await waitFor(() => screen.getByText('Meeting area must be at most 150 characters.'));
    expect(nav.calls).toEqual([]);
  });

  test('AT Protocol accounts confirm the event is public', async () => {
    const { providers, api } = setup('dws_t', () => undefined);
    const { componentRef } = await render(EventFormPage, { providers });
    componentRef.injector.get(Session).viewer.set({ ...viewer, provider: 'atproto' });
    const user = userEvent.setup();
    await waitFor(() => screen.getByText('I understand this event will be public.'));
    await user.type(screen.getByLabelText('Title'), 'Run');
    await user.type(screen.getByLabelText('Meeting area'), 'Park');
    await user.press(screen.getByText('Create event'));
    await waitFor(() => screen.getByText('Confirm the event will be public.'));
    expect(api.calls.filter((call) => call.url.pathname === '/api/events')).toEqual([]);
  });
});
