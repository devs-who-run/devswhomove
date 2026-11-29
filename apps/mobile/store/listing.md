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
- Privacy policy: https://devswhorun.dev/privacy.html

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

Check these against the privacy policy before submitting.

- Data collected:
  - Personal info → Name, User IDs (GitHub or Bluesky profile: name, username, avatar, bio)
  - Health and fitness → Fitness info (activities the user logs or imports)
  - Location → Approximate location (only when the user allows it on Explore, rounded to ~1 km, used for the request and not stored)
  - Messages → Other in-app messages (comments)
  - Photos → Photos (activity photos, when added on the web)
- Shared with third parties: no (Cloudflare hosts the service as a processor).
- Encrypted in transit: yes.
- Users can request deletion: yes, from Settings → Delete account (opens the website).
- Not collected: contacts, financial info, precise location, device identifiers for ads, analytics.
