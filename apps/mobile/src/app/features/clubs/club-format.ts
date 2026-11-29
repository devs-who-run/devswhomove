import type { Club, ClubMember } from '@devs-who-move/shared-models';

/** The API path for a club. */
export const clubPath = (slug: string, rest = '') => `/api/clubs/${encodeURIComponent(slug)}${rest}`;

export const memberCount = (club: Club) => `${club.members} ${club.members === 1 ? 'member' : 'members'}`;

/** "Running · 4 members", or "All sports · 1 member". */
export const clubMeta = (club: Club) => `${club.sport ?? 'All sports'} · ${memberCount(club)}`;

/** The profile a member links to: AT Protocol members by DID, as the web app does. */
export const memberProfile = (member: ClubMember) =>
  member.id.startsWith('did:') ? member.id : member.username;
