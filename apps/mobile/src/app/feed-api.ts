import type { Activity } from '@devs-who-move/shared-models';

/** The API the mobile app talks to. Set EXPO_PUBLIC_API_URL to point at a local worker. */
export const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? 'https://devswhorun.dev').replace(/\/$/, '');

export type FeedResult =
  | { status: 'ok'; activities: Activity[] }
  | { status: 'signed-out' }
  | { status: 'error'; message: string };

/** The activities of the people the viewer follows, the same feed as the web app's. */
export async function loadFeed(fetcher: typeof fetch = fetch): Promise<FeedResult> {
  try {
    const response = await fetcher(`${API_URL}/api/feed?scope=following`, {
      headers: { accept: 'application/json' },
    });
    if (response.status === 401) return { status: 'signed-out' };
    if (!response.ok) return { status: 'error', message: `The feed failed to load (${response.status}).` };
    const { activities } = (await response.json()) as { activities: Activity[] };
    return { status: 'ok', activities };
  } catch {
    return { status: 'error', message: 'Could not reach DevsWhoMove. Check your connection.' };
  }
}
