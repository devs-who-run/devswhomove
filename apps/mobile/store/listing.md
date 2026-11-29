# Google Play listing

Copy these into Play Console → Grow users → Store presence → Main store listing.
Limits are Play's; counts include spaces.

## App name (max 30)

DevsWhoMove

## Short description (max 80)

Log runs, rides and walks, follow friends, and join events with other developers.

## Full description (max 4000)

DevsWhoMove is a friendly place for developers who want to move more. No qualifying pace, no gatekeeping: every starting point is welcome.

Log your activity
• Record runs, rides, walks, swims, strength sessions, tennis and more
• Add the time, duration, distance and a note
• Keep an activity private, or share it with the community

Follow people and cheer them on
• See what the people you follow did this week
• Give kudos and leave comments
• Check your own stats, weekly progress and streak on your profile

Find people and places to move
• Explore routes shared by members near you
• Discover walking, hiking and cycling routes mapped in OpenStreetMap
• Search a city or use your location (shared only to about 1 km)

Move together
• Join events, from a gentle walk to a conference run
• Host your own event with a capacity and skill level
• Join or start a club for your team, city or meetup

Sign in with GitHub or with your Bluesky (AT Protocol) handle. Your profile follows the same design and data as devswhorun.dev, so the app and the website stay in step.

Imports from Strava and Garmin, agent tokens, data export and account deletion are on the website and linked from Settings.

## Category and tags

- App category: Health & Fitness
- Tags (pick up to 5 in Play Console): Running, Walking, Cycling, Social, Fitness tracking

## Contact details

- Website: https://devswhorun.dev
- Email: required by Play. Use a support address, not a personal one.
- Privacy policy: https://devswhorun.dev/privacy (`/privacy.html` redirects there)

## Graphics

| Asset | File | Play requirement |
| --- | --- | --- |
| App icon | `../assets/icon.png` (downscale to 512×512) | 512×512 PNG, max 1 MB |
| Feature graphic | `feature-graphic.png` | 1024×500 PNG/JPEG |
| Phone screenshots | `screenshots/*.png` (1080×1920) | 2–8, 16:9 or 9:16, 320–3840 px |

Regenerate the icon and feature graphic with `pnpm nx generate-assets mobile`.

The screenshots were taken signed out against production, so they show only public content.
They deliberately leave out club member lists and other people's activities: don't put other
members' names or photos in store graphics without their permission.

To take more, set the emulator to a Play-friendly size, capture, and reset it:

```bash
adb shell wm size 1080x1920
adb exec-out screencap -p > apps/mobile/store/screenshots/NN-name.png
adb shell wm size reset
```

## Data safety (draft answers)

Drafted from the privacy policy (`apps/web/public/privacy.html`) and the code it was checked
against. Play asks about data the app collects, including through your account on the
service, so web features count too.

- Data collected:
  - Personal info → Name, User IDs: the GitHub or Bluesky profile (name, username, avatar,
    bio), plus the optional location text and sports on the profile.
  - Health and fitness → Fitness info: activities the user logs, imports (Strava, Garmin,
    Apple Health, files) or creates through an agent token.
  - Location → Approximate location: Explore, only when the user allows it, rounded to about
    1 km and not stored.
  - Location → Precise location: only if the user adds a route to an activity on the web. The
    track is trimmed at the ends, hidden by default, and its start is rounded to about 100 m.
  - Messages → Other in-app messages: comments.
  - Photos and videos → Photos: activity photos added on the web, with metadata removed.
  - App activity → Other actions: follows, kudos, event RSVPs and club memberships.
- Is data shared with third parties? No. Cloudflare (hosting) and the OpenStreetMap lookups
  are service providers. Publishing a Bluesky user's activities to their own PDS is something
  the user chose, which Play doesn't count as sharing.
- Is all data encrypted in transit? Yes.
- Can users ask for their data to be deleted? Yes: Settings → Delete account (opens the
  website), which removes the account and its data.
- Not collected: contacts, financial info, device or advertising IDs, analytics or crash
  logs, and no ads.

Things to settle before submitting (also raised while writing the policy):
1. Who is legally responsible. The policy says "the project maintainers". Play and GDPR may
   need a named person or entity, and possibly a postal address.
2. A private contact email for privacy requests. The policy currently sends people to GitHub
   issues.
3. Activities created through an agent token default to public. Keep that, or make them
   private by default?
4. Rate-limit rows (hashed IPs) are never pruned on a schedule. A cron cleanup would let the
   policy give a fixed retention period.
5. Whether Cloudflare Web Analytics and bot management are actually on. The policy words
   both conservatively.
