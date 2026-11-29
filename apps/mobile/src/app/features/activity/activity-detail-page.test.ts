import { signal } from '@angular/core';
import { SCREEN_IN_FRONT } from '@ng-native/device';
import { render, screen, userEvent, waitFor } from '@ng-native/testing';
import { describe, expect, test } from 'vitest';
import type { ActivityComment } from '@devs-who-move/shared-models';
import { Session } from '../../core/session.ts';
import { TEST_API } from '../../testing/fakes.ts';
import { activity, bodyOf, comment, routes, setup, viewer } from '../feed/feed-testing.ts';
import { ActivityDetailPage } from './activity-detail-page.ts';

const calls = (api: { calls: { url: URL; init: RequestInit }[] }) =>
  api.calls.map((call) => `${call.init.method ?? 'GET'} ${call.url.pathname}`);

async function renderAsViewer(providers: unknown[], asViewer = true) {
  const result = await render(ActivityDetailPage, {
    providers: providers as never,
    inputs: { id: 'a1' },
  });
  if (asViewer) {
    result.componentRef.injector.get(Session).viewer.set(viewer);
    await result.detectChanges();
  }
  return result;
}

/** A promise to answer a request with later. */
function later<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

describe('ActivityDetailPage', () => {
  test('loads the activity, its photo and comments', async () => {
    const { providers, api } = setup({
      token: 'dws_t',
      handler: routes({
        'GET /api/activities/a1': () =>
          Response.json({
            activity: activity({ photo: '/api/activities/a1/photo?v=abc', importSource: 'garmin' }),
          }),
        'GET /api/activities/a1/comments': () => Response.json({ comments: [comment()] }),
      }),
    });
    await renderAsViewer(providers);
    expect(await screen.findByText('Easy pace by the river.')).toBeTruthy();
    expect(screen.getByText('Nice one!')).toBeTruthy();
    expect(screen.getByText('1 comment')).toBeTruthy();
    expect(screen.getByText('6 km')).toBeTruthy();
    expect(screen.getByText('· Imported from Garmin')).toBeTruthy();
    expect(calls(api).sort()).toEqual(['GET /api/activities/a1', 'GET /api/activities/a1/comments']);
    const photo = screen.getByLabelText('Photo from Morning run');
    expect(JSON.stringify(photo.props)).toContain(`${TEST_API}/api/activities/a1/photo?v=abc`);
    expect(JSON.stringify(photo.props)).toContain('Bearer dws_t');
    // Not the owner: no edit or delete.
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  test('signed out, it still shows a public activity and asks to sign in to comment', async () => {
    const { providers, navigation } = setup({
      handler: routes({
        'GET /api/activities/a1': () => Response.json({ activity: activity() }),
        'GET /api/activities/a1/comments': () => Response.json({ comments: [] }),
      }),
    });
    await renderAsViewer(providers, false);
    expect(await screen.findByText('No comments yet. Say something encouraging.')).toBeTruthy();
    expect(screen.queryByLabelText('Add a comment')).toBeNull();
    await userEvent.setup().press(screen.getByRole('button', { name: 'Sign in to give kudos and comment' }));
    expect(navigation.pushed).toEqual(['/sign-in']);
  });

  test('a missing activity shows the Worker error', async () => {
    const { providers } = setup({
      token: 'dws_t',
      handler: routes({
        'GET /api/activities/a1': () =>
          Response.json({ error: 'Activity is private or does not exist.' }, { status: 404 }),
      }),
    });
    await renderAsViewer(providers);
    expect(await screen.findByText('Activity is private or does not exist.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  test('gives kudos', async () => {
    const { providers, api } = setup({
      token: 'dws_t',
      handler: routes({
        'GET /api/activities/a1': () => Response.json({ activity: activity() }),
        'GET /api/activities/a1/comments': () => Response.json({ comments: [] }),
        'POST /api/activities/a1/kudos': () => Response.json({ kudos: 3, kudoed: true }),
      }),
    });
    await renderAsViewer(providers);
    await userEvent.setup().press(await screen.findByRole('button', { name: 'Give kudos' }));
    expect(await screen.findByRole('button', { name: 'Remove kudos' })).toBeTruthy();
    expect(screen.getByText('3 kudos · given')).toBeTruthy();
    const post = api.calls.find((call) => call.init.method === 'POST')!;
    expect(bodyOf(post.init)).toEqual({ kudos: true });
  });

  test('adds a comment and deletes your own', async () => {
    let comments: ActivityComment[] = [comment()];
    const { providers, api, dialogs } = setup({
      token: 'dws_t',
      handler: routes({
        'GET /api/activities/a1': () => Response.json({ activity: activity() }),
        'GET /api/activities/a1/comments': () => Response.json({ comments }),
        'POST /api/activities/a1/comments': (_url, init) => {
          const { body } = bodyOf(init) as { body: string };
          const added = comment({
            id: 'c2',
            body,
            author: { id: 'u1', username: 'ada', name: 'Ada Lovelace', avatar: '' },
            canDelete: true,
          });
          comments = [...comments, added];
          return Response.json({ comment: added }, { status: 201 });
        },
        'DELETE /api/activities/a1/comments/c2': () => {
          comments = comments.filter((item) => item.id !== 'c2');
          return Response.json({ ok: true });
        },
      }),
    });
    await renderAsViewer(providers);
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Add a comment'), '  Great run!  ');
    await user.press(screen.getByRole('button', { name: 'Post' }));
    expect(await screen.findByText('Great run!')).toBeTruthy();
    expect(screen.getByText('2 comments')).toBeTruthy();
    const post = api.calls.find((call) => call.init.method === 'POST')!;
    expect(bodyOf(post.init)).toEqual({ body: 'Great run!' });

    await user.press(screen.getByRole('button', { name: 'Delete comment: Great run!' }));
    await waitFor(() => expect(screen.queryByText('Great run!')).toBeNull());
    expect(dialogs.asked).toEqual(['Delete this comment?']);
    expect(calls(api)).toContain('DELETE /api/activities/a1/comments/c2');
    expect(screen.getByText('1 comment')).toBeTruthy();
  });

  test('the owner edits, and deletes after confirming', async () => {
    const { providers, api, navigation, dialogs } = setup({
      token: 'dws_t',
      handler: routes({
        'GET /api/activities/a1': () => Response.json({ activity: activity({ userId: 'u1' }) }),
        'GET /api/activities/a1/comments': () => Response.json({ comments: [] }),
        'DELETE /api/activities/a1': () => Response.json({ ok: true }),
      }),
    });
    await renderAsViewer(providers);
    const user = userEvent.setup();
    await user.press(await screen.findByRole('button', { name: 'Edit' }));
    expect(navigation.pushed).toEqual([['/activities', 'a1', 'edit']]);
    // No kudos on your own activity.
    await user.press(screen.getByRole('button', { name: 'Give kudos' }));
    expect(calls(api)).not.toContain('POST /api/activities/a1/kudos');

    await user.press(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(navigation.backs).toBe(1));
    expect(dialogs.asked).toEqual(['Delete "Morning run"?']);
    expect(calls(api)).toContain('DELETE /api/activities/a1');
  });

  test('cancelling the delete keeps the activity', async () => {
    const { providers, api, navigation } = setup({
      token: 'dws_t',
      confirm: false,
      handler: routes({
        'GET /api/activities/a1': () => Response.json({ activity: activity({ userId: 'u1' }) }),
        'GET /api/activities/a1/comments': () => Response.json({ comments: [] }),
      }),
    });
    await renderAsViewer(providers);
    await userEvent.setup().press(await screen.findByRole('button', { name: 'Delete' }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(navigation.backs).toBe(0);
    expect(calls(api)).not.toContain('DELETE /api/activities/a1');
  });

  test('text typed while a comment posts is kept', async () => {
    const posted = later<Response>();
    let comments: ActivityComment[] = [];
    const { providers } = setup({
      token: 'dws_t',
      handler: routes({
        'GET /api/activities/a1': () => Response.json({ activity: activity() }),
        'GET /api/activities/a1/comments': () => Response.json({ comments }),
        'POST /api/activities/a1/comments': () => {
          comments = [comment({ id: 'c2', body: 'First' })];
          return posted.promise;
        },
      }),
    });
    await renderAsViewer(providers);
    const user = userEvent.setup();
    const input = await screen.findByLabelText('Add a comment');
    await user.type(input, 'First');
    await user.press(screen.getByRole('button', { name: 'Post' }));
    await user.type(input, ' and second');
    posted.resolve(Response.json({ comment: comment({ id: 'c2', body: 'First' }) }, { status: 201 }));
    expect(await screen.findByText('First')).toBeTruthy();
    expect(screen.getByDisplayValue('First and second')).toBeTruthy();
  });

  test('comments that fail to load show an error and a retry, not an empty list', async () => {
    let fail = true;
    const { providers } = setup({
      token: 'dws_t',
      handler: routes({
        'GET /api/activities/a1': () => Response.json({ activity: activity() }),
        'GET /api/activities/a1/comments': () =>
          fail
            ? Response.json({ error: 'Comments are down.' }, { status: 500 })
            : Response.json({ comments: [comment()] }),
      }),
    });
    await renderAsViewer(providers);
    expect(await screen.findByText('Comments are down.')).toBeTruthy();
    expect(screen.queryByText('No comments yet. Say something encouraging.')).toBeNull();
    // The activity's own count stands in meanwhile.
    expect(screen.getByText('1 comment')).toBeTruthy();
    fail = false;
    await userEvent.setup().press(screen.getByRole('button', { name: 'Load comments again' }));
    expect(await screen.findByText('Nice one!')).toBeTruthy();
    expect(screen.queryByText('Comments are down.')).toBeNull();
  });

  test('a refresh that started before kudos were given does not undo them', async () => {
    let slow: ReturnType<typeof later<Response>> | null = null;
    const { providers } = setup({
      token: 'dws_t',
      handler: routes({
        'GET /api/activities/a1': () =>
          slow ? slow.promise : Response.json({ activity: activity() }),
        'GET /api/activities/a1/comments': () => Response.json({ comments: [] }),
        'POST /api/activities/a1/kudos': () => Response.json({ kudos: 3, kudoed: true }),
      }),
    });
    const result = await renderAsViewer(providers);
    const give = await screen.findByRole('button', { name: 'Give kudos' });
    slow = later<Response>();
    const refresh = result.componentRef.instance.load();
    await userEvent.setup().press(give);
    expect(await screen.findByText('3 kudos · given')).toBeTruthy();
    slow.resolve(Response.json({ activity: activity({ kudos: 2, kudoed: false, title: 'Refreshed run' }) }));
    await refresh;
    expect(await screen.findByText('Refreshed run')).toBeTruthy();
    expect(screen.getByText('3 kudos · given')).toBeTruthy();
  });

  test('coming back to the page, after Edit, loads it again', async () => {
    const focused = signal(true);
    let visibility: 'public' | 'private' = 'public';
    const { providers, api } = setup({
      token: 'dws_t',
      handler: routes({
        'GET /api/activities/a1': () =>
          Response.json({ activity: activity({ userId: 'u1', visibility }) }),
        'GET /api/activities/a1/comments': () => Response.json({ comments: [] }),
      }),
    });
    const result = await renderAsViewer([...providers, { provide: SCREEN_IN_FRONT, useValue: focused }]);
    expect(await screen.findByText('Public activity')).toBeTruthy();
    const loads = () => calls(api).filter((call) => call === 'GET /api/activities/a1').length;
    const before = loads();
    focused.set(false);
    await result.detectChanges();
    visibility = 'private';
    focused.set(true);
    await result.detectChanges();
    expect(await screen.findByText('Only you')).toBeTruthy();
    expect(loads()).toBe(before + 1);
  });
});
