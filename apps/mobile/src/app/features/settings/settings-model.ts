import type { Profile, Sport, Visibility } from '@devs-who-move/shared-models';

/** What the settings form edits. */
export interface ProfileFormModel {
  name: string;
  bio: string;
  location: string;
  sports: Sport[];
  public: boolean;
}

/** What `PATCH /api/me` takes. */
export interface ProfileUpdate {
  name: string;
  bio: string;
  location: string;
  sports: Sport[];
  visibility: Visibility;
}

/** The Worker's limits for `PATCH /api/me`. */
export const PROFILE_LIMITS = { name: 80, bio: 300, location: 80, sports: 7 } as const;

export function fromProfile(profile: Profile | null): ProfileFormModel {
  return {
    name: profile?.name ?? '',
    bio: profile?.bio ?? '',
    location: profile?.location ?? '',
    sports: [...(profile?.sports ?? [])],
    public: profile?.provider === 'atproto' || profile?.visibility === 'public',
  };
}

export function toProfileUpdate(model: ProfileFormModel, profile: Profile): ProfileUpdate {
  const atproto = profile.provider === 'atproto';
  return {
    name: model.name.trim(),
    bio: model.bio.trim(),
    location: atproto ? profile.location : model.location.trim(),
    sports: model.sports,
    visibility: atproto || model.public ? 'public' : 'private',
  };
}
