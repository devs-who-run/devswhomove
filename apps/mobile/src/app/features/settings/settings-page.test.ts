import { render, screen, userEvent, waitFor } from '@ng-native/testing';
import { Dialogs, type NativeDialogs } from '@ng-native/device';
import type { NativeBrowser } from '@ng-native/expo/browser';
import { NativeNavigation } from '@ng-native/router';
import { describe, expect, test, vi } from 'vitest';
import type { Profile } from '@devs-who-move/shared-models';
import { Session } from '../../core/session.ts';
import { TEST_API, testProviders, type Handler } from '../../testing/fakes.ts';
import { SettingsPage } from './settings-page.ts';

const viewer: Profile = {
  id: 'u1',
  username: 'ada',
  name: 'Ada',
  avatar: '',
  bio: 'Runs before standup',
  location: 'London',
  sports: ['Running'],
  visibility: 'private',
  provider: 'github',
};

/** Dialogs that answer every confirmation with `answer`. */
const dialogs = (answer: boolean): NativeDialogs => ({
  platform: 'ios',
  alert: (_title, _message, buttons) => {
    const button = buttons.find((b) => (answer ? b.style !== 'cancel' : b.style === 'cancel'));
    button?.onPress?.();
  },
});

async function setup(
  options: { token?: string | null; profile?: Profile; handler?: Handler; confirm?: boolean } = {},
) {
  const opened: string[] = [];
  const browser: NativeBrowser = {
    openBrowserAsync: async (url) => {
      opened.push(url);
      return { type: 'opened' };
    },
    openAuthSessionAsync: async () => ({ type: 'cancel' }),
  };
  const fakes = testProviders({
    token: options.token === undefined ? 'dws_t' : options.token,
    browser,
    handler: options.handler ?? (() => Response.json({ ok: true })),
  });
  const navigation = { back: vi.fn(), reset: vi.fn(async () => true) };
  const result = await render(SettingsPage, {
    providers: [
      ...fakes.providers,
      { provide: NativeNavigation, useValue: navigation },
      { provide: Dialogs.SOURCE, useValue: dialogs(options.confirm ?? true) },
    ],
  });
  const session = result.componentRef.injector.get(Session);
  if (options.token !== null) session.viewer.set(options.profile ?? viewer);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { ...fakes, navigation, opened, session, user: userEvent.setup() };
}

const body = (init: RequestInit) => JSON.parse(String(init.body)) as Record<string, unknown>;

describe('SettingsPage', () => {
  test('signed out shows the sign-in prompt', async () => {
    await setup({ token: null });
    expect(screen.getByText('Sign in to change your settings')).toBeTruthy();
  });

  test('saves the profile and updates the viewer', async () => {
    const { api, session, user } = await setup();
    expect(screen.getByDisplayValue('Ada')).toBeTruthy();
    expect(screen.getByDisplayValue('London')).toBeTruthy();

    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), ' Ada L ');
    await user.press(screen.getByRole('button', { name: 'Cycling' }));
    await user.press(screen.getByRole('button', { name: 'Running' }));
    await user.press(screen.getByRole('switch', { name: 'Public profile' }));
    await user.press(screen.getByRole('button', { name: 'Save profile' }));

    expect(await screen.findByText('Profile updated. Your privacy, your call.')).toBeTruthy();
    const call = api.calls[0]!;
    expect(call.url.pathname).toBe('/api/me');
    expect(call.init.method).toBe('PATCH');
    expect(body(call.init)).toEqual({
      name: 'Ada L',
      bio: 'Runs before standup',
      location: 'London',
      sports: ['Cycling'],
      visibility: 'public',
    });
    expect(session.viewer()).toMatchObject({ name: 'Ada L', sports: ['Cycling'], visibility: 'public' });
  });

  test('the text fields wait while a save is pending', async () => {
    let answer: (response: Response) => void = () => {};
    const { user } = await setup({
      handler: () => new Promise<Response>((resolve) => (answer = resolve)),
    });
    const editable = (label: string) => screen.getByLabelText(label).props.editable;
    await user.press(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(editable('Name')).toBe(false));
    expect(editable('Bio')).toBe(false);
    expect(editable('Location')).toBe(false);
    answer(Response.json({ ok: true }));
    await waitFor(() => expect(editable('Name')).not.toBe(false));
  });

  test('a save answered after sign-out leaves the session alone', async () => {
    let answer: (response: Response) => void = () => {};
    const { session, user } = await setup({
      handler: (url) =>
        url.pathname === '/api/me' ? new Promise<Response>((resolve) => (answer = resolve)) : Response.json({}),
    });
    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), 'Ada L');
    await user.press(screen.getByRole('button', { name: 'Save profile' }));

    session.clear();
    answer(Response.json({ ok: true }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(session.viewer()).toBeNull();
  });

  test('a save answered after an account switch keeps the new viewer', async () => {
    let answer: (response: Response) => void = () => {};
    const { session, user } = await setup({
      handler: (url) =>
        url.pathname === '/api/me' ? new Promise<Response>((resolve) => (answer = resolve)) : Response.json({}),
    });
    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), 'Ada L');
    await user.press(screen.getByRole('button', { name: 'Save profile' }));

    const grace: Profile = { ...viewer, id: 'u2', username: 'grace', name: 'Grace' };
    session.token.set('dws_other');
    session.viewer.set(grace);
    answer(Response.json({ ok: true }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(session.viewer()).toEqual(grace);
    expect(screen.queryByText('Profile updated. Your privacy, your call.')).toBeNull();
  });

  test('validates the name and shows the Worker error', async () => {
    const { api, user } = await setup({
      handler: () => Response.json({ error: 'Bio must be 0–300 characters.' }, { status: 400 }),
    });
    await user.clear(screen.getByLabelText('Name'));
    await user.press(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText('Enter your name.')).toBeTruthy();
    expect(api.calls).toHaveLength(0);

    await user.type(screen.getByLabelText('Name'), 'Ada');
    await user.press(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText('Bio must be 0–300 characters.')).toBeTruthy();
  });

  test('AT Protocol profiles stay public and keep no location', async () => {
    const { api, user } = await setup({
      profile: { ...viewer, provider: 'atproto', visibility: 'public' },
    });
    expect(screen.queryByLabelText('Location')).toBeNull();
    await user.press(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(api.calls).toHaveLength(1));
    expect(body(api.calls[0]!.init)).toMatchObject({ visibility: 'public', location: 'London' });
  });

  test('opens the web app for imports and tokens', async () => {
    const { opened, user } = await setup();
    await user.press(screen.getByRole('link', { name: 'Import activities' }));
    await user.press(screen.getByRole('link', { name: 'Agent tokens' }));
    expect(opened).toEqual([`${TEST_API}/profile`, `${TEST_API}/agents`]);
  });

  test('opens the privacy policy', async () => {
    const { opened, user } = await setup();
    await user.press(screen.getByRole('link', { name: 'Privacy policy' }));
    expect(opened).toEqual([`${TEST_API}/privacy.html`]);
  });

  test('offers the privacy policy when signed out', async () => {
    const { opened, user } = await setup({ token: null });
    await user.press(screen.getByRole('link', { name: 'Privacy policy' }));
    expect(opened).toEqual([`${TEST_API}/privacy.html`]);
  });

  test('sign out clears the session and returns to the feed', async () => {
    const { api, navigation, session, user } = await setup();
    await user.press(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(navigation.reset).toHaveBeenCalledWith(['/feed']));
    expect(session.token()).toBeNull();
    expect(api.calls[0]!.url.pathname).toBe('/api/logout');
  });

  test('cancelling sign out keeps the session', async () => {
    const { navigation, session, user } = await setup({ confirm: false });
    await user.press(screen.getByRole('button', { name: 'Sign out' }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(navigation.reset).not.toHaveBeenCalled();
    expect(session.token()).toBe('dws_t');
  });
});
