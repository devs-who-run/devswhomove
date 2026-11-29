import type { Provider } from '@angular/core';
import { Dialogs, type NativeDialogs } from '@ng-native/device';
import { NativeNavigation } from '@ng-native/router';
import type { Activity, ActivityComment, Profile } from '@devs-who-move/shared-models';
import { testProviders, type Handler } from '../../testing/fakes.ts';

/** Test data and fakes shared by the feed and activity tests. */

export const viewer: Profile = {
  id: 'u1',
  username: 'ada',
  name: 'Ada Lovelace',
  avatar: '',
  bio: '',
  location: '',
  sports: [],
  visibility: 'public',
};

export function activity(overrides: Partial<Activity> = {}): Activity {
  return {
    id: 'a1',
    userId: 'u2',
    username: 'grace',
    name: 'Grace Hopper',
    avatar: '',
    title: 'Morning run',
    sport: 'Running',
    occurredAt: new Date().toISOString(),
    duration: 30,
    distance: 6,
    notes: 'Easy pace by the river.',
    visibility: 'public',
    source: 'web',
    kudos: 2,
    kudoed: false,
    comments: 1,
    ...overrides,
  };
}

export function comment(overrides: Partial<ActivityComment> = {}): ActivityComment {
  return {
    id: 'c1',
    body: 'Nice one!',
    createdAt: new Date().toISOString(),
    author: { id: 'u3', username: 'linus', name: 'Linus', avatar: '' },
    canDelete: false,
    ...overrides,
  };
}

/** A navigation that records where it was asked to go. */
export function fakeNavigation() {
  const pushed: unknown[] = [];
  let backs = 0;
  const navigation = {
    push: async (commands: unknown) => {
      pushed.push(commands);
      return true;
    },
    back: () => void backs++,
  };
  return {
    pushed,
    get backs() {
      return backs;
    },
    provider: { provide: NativeNavigation, useValue: navigation } as Provider,
  };
}

/** Dialogs that answer every confirmation with `answer`, and record the titles asked. */
export function fakeDialogs(answer = true) {
  const asked: string[] = [];
  const native: NativeDialogs = {
    platform: 'ios',
    alert: (title, _message, buttons) => {
      asked.push(title);
      const pick = buttons.find((button) => (answer ? button.style !== 'cancel' : button.style === 'cancel'));
      pick?.onPress?.();
    },
  };
  return { asked, provider: { provide: Dialogs.SOURCE, useValue: native } as Provider };
}

/** A route table for the fake API: `'GET /api/feed'` to a handler. */
export function routes(table: Record<string, (url: URL, init: RequestInit) => Response | Promise<Response>>): Handler {
  return (url, init) => table[`${init.method ?? 'GET'} ${url.pathname}`]?.(url, init);
}

export function setup(options: { token?: string | null; handler?: Handler; confirm?: boolean } = {}) {
  const fakes = testProviders({ token: options.token, handler: options.handler });
  const navigation = fakeNavigation();
  const dialogs = fakeDialogs(options.confirm ?? true);
  return {
    api: fakes.api,
    navigation,
    dialogs,
    providers: [...fakes.providers, navigation.provider, dialogs.provider],
  };
}

export const bodyOf = (init: RequestInit) => JSON.parse(String(init.body)) as unknown;
