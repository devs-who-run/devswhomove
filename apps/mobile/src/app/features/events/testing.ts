import type { Provider } from '@angular/core';
import { NativeNavigation } from '@ng-native/router';
import { Dialogs, type NativeDialogs } from '@ng-native/device';
import type { NativeBrowser } from '@ng-native/expo/browser';
import type { Club, Profile, SportEvent } from '@devs-who-move/shared-models';

/** A NativeNavigation that records where it was asked to go. */
export function fakeNavigation() {
  const calls: { method: 'push' | 'replace' | 'back'; commands?: unknown; options?: unknown }[] = [];
  const navigation = {
    calls,
    push: async (commands: unknown, options?: unknown) => (
      calls.push(options ? { method: 'push', commands, options } : { method: 'push', commands }), true
    ),
    replace: async (commands: unknown) => (calls.push({ method: 'replace', commands }), true),
    present: async (commands: unknown) => (calls.push({ method: 'push', commands }), true),
    back: () => void calls.push({ method: 'back' }),
    popTo: async () => true,
    popToRoot: async () => true,
    reset: async () => true,
  };
  return {
    calls,
    provider: { provide: NativeNavigation, useValue: navigation } as Provider,
  };
}

/** Dialogs that answer every confirmation with `answer`, and record the titles asked. */
export function fakeDialogs(answer: boolean) {
  const asked: string[] = [];
  const source: NativeDialogs = {
    platform: 'ios',
    alert: (title, _message, buttons) => {
      asked.push(title);
      const pick = buttons.find((button) => (answer ? button.style !== 'cancel' : button.style === 'cancel'));
      pick?.onPress?.();
    },
  };
  return { asked, provider: { provide: Dialogs.SOURCE, useValue: source } as Provider };
}

/** A browser that records the pages it opened. */
export function fakeBrowser() {
  const opened: string[] = [];
  const browser: NativeBrowser = {
    openBrowserAsync: async (url) => (opened.push(url), { type: 'opened' }),
    openAuthSessionAsync: async () => ({ type: 'cancel' }),
  };
  return { opened, browser };
}

export const viewer: Profile = {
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

export function sportEvent(overrides: Partial<SportEvent> = {}): SportEvent {
  return {
    id: 'e1',
    hostId: 'u2',
    hostName: 'Grace',
    title: 'Sunrise 5k',
    sport: 'Running',
    startsAt: '2099-05-07T09:00:00.000Z',
    location: 'North gate, city park',
    description: 'Easy pace, coffee after.',
    level: 'All levels welcome',
    capacity: 10,
    attendees: 3,
    joined: false,
    ...overrides,
  };
}

export function club(overrides: Partial<Club> = {}): Club {
  return {
    id: 'c1',
    slug: 'angular-runners',
    name: 'Angular runners',
    description: 'Devs who run.',
    sport: 'Running',
    owned: false,
    ownerName: 'Grace',
    members: 4,
    joined: false,
    ...overrides,
  };
}

/** Let pending fetches and the keychain read settle. */
export const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

export const bodyOf = (init: RequestInit) => JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;

/** A response the test releases when it chooses, to hold one request open while later ones finish. */
export function deferred() {
  let release!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => (release = resolve));
  return { response, release };
}
