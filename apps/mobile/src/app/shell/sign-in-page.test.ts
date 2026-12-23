import { render, screen, userEvent, waitFor } from '@ng-native/testing';
import { NativeNavigation } from '@ng-native/router';
import { describe, expect, test, vi } from 'vitest';
import { Session, type SignInResult } from '../core/session.ts';
import { SignInPage } from './sign-in-page.ts';

async function setup(result: SignInResult) {
  const reset = vi.fn(async () => true);
  const back = vi.fn();
  const signIn = vi.fn(async () => result);
  await render(SignInPage, {
    providers: [
      { provide: Session, useValue: { signIn } },
      { provide: NativeNavigation, useValue: { reset, back } },
    ],
  });
  return { reset, back, signIn, user: userEvent.setup() };
}

describe('SignInPage', () => {
  test('a successful sign-in lands on the profile tab', async () => {
    const { reset, back, signIn, user } = await setup({ status: 'signed-in' });
    await user.press(screen.getByRole('button', { name: 'Continue with GitHub' }));
    await waitFor(() => expect(reset).toHaveBeenCalledWith(['/me']));
    expect(signIn).toHaveBeenCalledWith('github', '');
    expect(back).not.toHaveBeenCalled();
  });

  test('an error stays on the sign-in screen and says why', async () => {
    const { reset, user } = await setup({ status: 'error', message: 'Sign-in expired.' });
    await user.press(screen.getByRole('button', { name: 'Continue with GitHub' }));
    expect(await screen.findByText('Sign-in expired.')).toBeTruthy();
    expect(reset).not.toHaveBeenCalled();
  });

  test('closing the browser stays put', async () => {
    const { reset, signIn, user } = await setup({ status: 'cancelled' });
    await user.press(screen.getByRole('button', { name: 'Continue with GitHub' }));
    await waitFor(() => expect(signIn).toHaveBeenCalled());
    expect(reset).not.toHaveBeenCalled();
  });
});
