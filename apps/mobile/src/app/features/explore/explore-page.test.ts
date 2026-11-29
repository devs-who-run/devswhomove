import { render, screen, userEvent, waitFor } from '@ng-native/testing';
import { Location, type NativeLocation } from '@ng-native/expo/location';
import type { NativeBrowser } from '@ng-native/expo/browser';
import { NativeNavigation } from '@ng-native/router';
import { describe, expect, test } from 'vitest';
import type { ExploreResult, MappedRoutesResult, NearbyRoute } from '@devs-who-move/shared-models';
import { testProviders, type Handler } from '../../testing/fakes.ts';
import { ExplorePage } from './explore-page.ts';
import { away, pace, routeSvg } from './explore-format.ts';

type Answer = 'granted' | 'denied';

/** expo-location, somewhere in Berlin, answering the permission dialog with `answer`. */
function fakeLocation(
  answer: Answer,
  geocoded: Record<string, [number, number]> = {},
  delay: (address: string) => Promise<void> = async () => {},
) {
  let status: 'granted' | 'denied' | 'undetermined' = 'undetermined';
  const response = () => ({ status, granted: status === 'granted', canAskAgain: status !== 'denied' });
  const calls = { requested: 0, geocoded: [] as string[] };
  const native: NativeLocation = {
    getForegroundPermissionsAsync: async () => response(),
    requestForegroundPermissionsAsync: async () => {
      calls.requested++;
      status = answer;
      return response();
    },
    getCurrentPositionAsync: async () =>
      ({
        coords: {
          latitude: 52.52437,
          longitude: 13.41053,
          altitude: null,
          accuracy: 500,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
        },
        timestamp: 0,
      }) as never,
    watchPositionAsync: async () => ({ remove() {} }),
    geocodeAsync: async (address) => {
      calls.geocoded.push(address);
      await delay(address);
      const found = geocoded[address];
      return found ? [{ latitude: found[0], longitude: found[1] }] : [];
    },
  };
  return { native, calls };
}

const route: NearbyRoute = {
  id: 'a1',
  userId: 'u2',
  username: 'grace',
  name: 'Grace',
  avatar: '',
  title: 'Tempelhof loop',
  sport: 'Running',
  occurredAt: '2026-11-20T07:00:00.000Z',
  duration: 30,
  distance: 6,
  notes: '',
  visibility: 'public',
  source: 'web',
  distanceKm: 2.34,
  segments: [
    [
      [52.47, 13.4],
      [52.48, 13.41],
      [52.475, 13.42],
    ],
  ],
};

function exploreResult(params: URLSearchParams, extra: Partial<ExploreResult> = {}): ExploreResult {
  const lat = params.get('lat');
  const q = params.get('q') ?? '';
  return {
    origin: lat
      ? { lat: Number(lat), lng: Number(params.get('lng')), label: null, source: 'device' }
      : { lat: 52.5, lng: 13.4, label: 'Berlin, DE', source: 'network' },
    radius: Number(params.get('radius') ?? 25),
    query: q,
    place: q || 'Berlin',
    routes: [route],
    events: [],
    people: [
      {
        id: 'u3',
        username: 'linus',
        name: 'Linus',
        avatar: '',
        location: 'Berlin',
        sports: ['Cycling'],
      },
    ],
    ...extra,
  };
}

const mapped: MappedRoutesResult = {
  status: 'ok',
  routes: [
    {
      id: 'osm:relation/1',
      name: 'Mauerweg',
      kind: 'bicycle',
      lengthKm: 160,
      distanceKm: 3.2,
      segments: route.segments,
      url: 'https://www.openstreetmap.org/relation/1',
    },
  ],
};

const handler: Handler = (url) => {
  if (url.pathname === '/api/explore') return Response.json(exploreResult(url.searchParams));
  if (url.pathname === '/api/explore/mapped') return Response.json(mapped);
  return undefined;
};

async function setup(
  answer: Answer,
  geocoded: Record<string, [number, number]> = {},
  options: { handler?: Handler; delay?: (address: string) => Promise<void> } = {},
) {
  const location = fakeLocation(answer, geocoded, options.delay);
  const pushed: unknown[] = [];
  const opened: string[] = [];
  const browser: NativeBrowser = {
    openBrowserAsync: async (url) => {
      opened.push(url);
      return { type: 'opened' };
    },
    openAuthSessionAsync: async () => ({ type: 'cancel' }),
  };
  const fakes = testProviders({ token: null, handler: options.handler ?? handler, browser });
  await render(ExplorePage, {
    os: 'ios',
    providers: [
      ...fakes.providers,
      { provide: Location.SOURCE, useValue: location.native },
      {
        provide: NativeNavigation,
        useValue: { push: async (commands: unknown) => void pushed.push(commands) },
      },
    ],
  });
  const explore = () => fakes.api.calls.filter((call) => call.url.pathname === '/api/explore');
  const mappedCalls = () =>
    fakes.api.calls.filter((call) => call.url.pathname === '/api/explore/mapped');
  return { location, pushed, opened, explore, mappedCalls, user: userEvent.setup() };
}

describe('ExplorePage', () => {
  test('with location granted, searches around the rounded device position', async () => {
    const { location, explore, mappedCalls, pushed, opened, user } = await setup('granted');

    await screen.findByText('Tempelhof loop');
    expect(location.calls.requested).toBe(1);
    expect(explore()).toHaveLength(1);
    const params = explore()[0]!.url.searchParams;
    expect(params.get('lat')).toBe('52.52');
    expect(params.get('lng')).toBe('13.41');
    expect(params.get('radius')).toBe('25');
    expect(params.has('sport')).toBe(false);
    expect(params.has('q')).toBe(false);
    expect(screen.getByText(/Within 25 km of your location/)).toBeTruthy();
    expect(screen.getByText('Stop using my location')).toBeTruthy();

    // Mapped routes are asked for at the origin the Worker answered with.
    await screen.findByText('Mauerweg');
    expect(mappedCalls()[0]!.url.searchParams.get('lat')).toBe('52.52');
    expect(screen.getByText('Linus')).toBeTruthy();

    await user.press(screen.getByRole('button', { name: /Tempelhof loop/ }));
    expect(pushed).toContainEqual(['/activities', 'a1']);
    await user.press(screen.getByRole('button', { name: 'Linus' }));
    expect(pushed).toContainEqual(['/profile', 'linus']);
    await user.press(screen.getByRole('link', { name: /Mauerweg/ }));
    expect(opened).toEqual(['https://www.openstreetmap.org/relation/1']);
  });

  test('with location denied, falls back to the network area and searches a place by name', async () => {
    const { location, explore, user } = await setup('denied', { Hamburg: [53.55108, 9.99368] });

    await screen.findByText('Tempelhof loop');
    expect(screen.getByText(/Location permission was declined/)).toBeTruthy();
    expect(explore()[0]!.url.searchParams.has('lat')).toBe(false);
    expect(screen.getByText(/Berlin, DE \(approximate\)/)).toBeTruthy();
    expect(screen.getByText('Use my location')).toBeTruthy();

    // Off Apple's OSes the geocoder needs the permission too, so the Worker matches by name.
    await user.type(screen.getByLabelText('Place'), 'Hamburg');
    await user.press(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(explore()).toHaveLength(2));
    const params = explore()[1]!.url.searchParams;
    expect(params.get('q')).toBe('Hamburg');
    expect(params.has('lat')).toBe(false);
    expect(location.calls.geocoded).toEqual([]);
    await screen.findByText('In Hamburg');

    // Asking again once refused points to Settings.
    await user.press(screen.getByRole('button', { name: 'Use my location' }));
    await screen.findByText(/Turn it on in Settings/);
    expect(explore()).toHaveLength(2);
  });

  test('a searched place is geocoded on the phone when it can be', async () => {
    const { location, explore, user } = await setup('granted', { Hamburg: [53.55108, 9.99368] });
    await screen.findByText('Tempelhof loop');

    await user.type(screen.getByLabelText('Place'), 'Hamburg');
    await user.press(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(explore()).toHaveLength(2));
    expect(location.calls.geocoded).toEqual(['Hamburg']);
    const params = explore()[1]!.url.searchParams;
    expect(params.get('q')).toBe('Hamburg');
    expect(params.get('lat')).toBe('53.55');
    expect(params.get('lng')).toBe('9.99');
    await screen.findByText(/Within 25 km of Hamburg/);

    // A place the geocoder does not know searches by name around the device position.
    await user.clear(screen.getByLabelText('Place'));
    await user.type(screen.getByLabelText('Place'), 'Nowhere');
    await user.press(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(explore()).toHaveLength(3));
    expect(explore()[2]!.url.searchParams.get('q')).toBe('Nowhere');
    expect(explore()[2]!.url.searchParams.get('lat')).toBe('52.52');
  });

  test('the sport and distance chips search again', async () => {
    const { explore, mappedCalls, user } = await setup('granted');
    await screen.findByText('Tempelhof loop');

    await user.press(screen.getByRole('button', { name: 'Cycling' }));
    await waitFor(() => expect(explore()).toHaveLength(2));
    expect(explore()[1]!.url.searchParams.get('sport')).toBe('Cycling');
    await waitFor(() =>
      expect(mappedCalls().at(-1)!.url.searchParams.get('sport')).toBe('Cycling'),
    );

    // Tennis has no OpenStreetMap routes, so nothing is looked up there.
    const before = mappedCalls().length;
    await user.press(screen.getByRole('button', { name: 'Tennis' }));
    await waitFor(() => expect(explore()).toHaveLength(3));
    await screen.findByText('Tennis routes shared by members');
    expect(mappedCalls()).toHaveLength(before);
    expect(screen.queryByText('Mapped routes nearby')).toBeNull();

    await user.press(screen.getByRole('button', { name: 'Within 50 km' }));
    await waitFor(() => expect(explore()).toHaveLength(4));
    expect(explore()[3]!.url.searchParams.get('radius')).toBe('50');
    expect(explore()[3]!.url.searchParams.get('sport')).toBe('Tennis');
  });
});

describe('ExplorePage stale searches', () => {
  /** The Worker, failing /api/explore while `failing.on` is set. */
  function flaky() {
    const failing = { on: false };
    const flakyHandler: Handler = (url, init) =>
      failing.on && url.pathname === '/api/explore'
        ? Response.json({ error: 'Explore is down.' }, { status: 503 })
        : handler(url, init);
    return { failing, handler: flakyHandler };
  }

  test('a failed sport search keeps the shown results under their own sport', async () => {
    const { failing, handler: flakyHandler } = flaky();
    const { user } = await setup('granted', {}, { handler: flakyHandler });
    await screen.findByText('Routes shared by members');

    failing.on = true;
    await user.press(screen.getByRole('button', { name: 'Cycling' }));
    await screen.findByText('Explore is down.');
    expect(screen.getByText('Routes shared by members')).toBeTruthy();
    expect(screen.queryByText('Cycling routes shared by members')).toBeNull();
  });

  test('a failed place search keeps the shown area label', async () => {
    const { failing, handler: flakyHandler } = flaky();
    const { user } = await setup('granted', { Hamburg: [53.55108, 9.99368] }, { handler: flakyHandler });
    await screen.findByText(/Within 25 km of your location/);

    failing.on = true;
    await user.type(screen.getByLabelText('Place'), 'Hamburg');
    await user.press(screen.getByRole('button', { name: 'Search' }));
    await screen.findByText('Explore is down.');
    expect(screen.getByText(/Within 25 km of your location/)).toBeTruthy();
    expect(screen.queryByText(/Within 25 km of Hamburg/)).toBeNull();
  });

  test('the place sent is the one geocoded, even if the text changes meanwhile', async () => {
    const pending: Record<string, () => void> = {};
    const { explore, user } = await setup(
      'granted',
      { Hamburg: [53.55108, 9.99368], Munich: [48.13743, 11.57549] },
      { delay: (address) => new Promise((resolve) => (pending[address] = resolve)) },
    );
    await screen.findByText('Tempelhof loop');

    await user.type(screen.getByLabelText('Place'), 'Hamburg');
    await user.press(screen.getByRole('button', { name: 'Search' }));
    await user.clear(screen.getByLabelText('Place'));
    await user.type(screen.getByLabelText('Place'), 'Berlin');
    pending['Hamburg']!();
    await waitFor(() => expect(explore()).toHaveLength(2));
    let params = explore()[1]!.url.searchParams;
    expect(params.get('q')).toBe('Hamburg');
    expect(params.get('lat')).toBe('53.55');

    // A sport change reuses the searched place, not the unsent text.
    await user.press(screen.getByRole('button', { name: 'Cycling' }));
    await waitFor(() => expect(explore()).toHaveLength(3));
    params = explore()[2]!.url.searchParams;
    expect(params.get('q')).toBe('Hamburg');
    expect(params.get('lat')).toBe('53.55');
  });

  test('an earlier geocode that answers last is dropped', async () => {
    const pending: Record<string, () => void> = {};
    const { explore, user } = await setup(
      'granted',
      { Hamburg: [53.55108, 9.99368], Munich: [48.13743, 11.57549] },
      { delay: (address) => new Promise((resolve) => (pending[address] = resolve)) },
    );
    await screen.findByText('Tempelhof loop');

    await user.type(screen.getByLabelText('Place'), 'Hamburg');
    await user.press(screen.getByRole('button', { name: 'Search' }));
    await user.clear(screen.getByLabelText('Place'));
    await user.type(screen.getByLabelText('Place'), 'Munich');
    await user.press(screen.getByRole('button', { name: 'Search' }));
    pending['Munich']!();
    await screen.findByText(/Within 25 km of Munich/);
    pending['Hamburg']!();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(explore()).toHaveLength(2);
    expect(explore()[1]!.url.searchParams.get('q')).toBe('Munich');
    expect(screen.getByText(/Within 25 km of Munich/)).toBeTruthy();
  });
});

describe('explore format', () => {
  test('distances, pace and outlines', () => {
    expect(away(0.4)).toBe('Under 1 km away');
    expect(away(2.34)).toBe('2.3 km away');
    expect(away(3.6, 0)).toBe('4 km away');
    expect(pace(5, 27)).toBe('5:24 /km');
    expect(pace(null, 27)).toBe('');
    expect(routeSvg(route.segments)).toMatch(/^<svg .*<path d="M[\d.]+ [\d.]+ L/);
    expect(routeSvg([])).toBeUndefined();
  });
});
