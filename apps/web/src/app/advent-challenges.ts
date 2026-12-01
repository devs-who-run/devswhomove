// Shared by the advent calendar page and `apps/web/scripts/generate-advent-audio.ts`,
// so the narrated clips always say what the door shows.
export const CHALLENGES = [
  {
    title: 'A walk around the block',
    prompt: 'Take a comfortable 10-minute walk.',
    gentle: 'A few minutes outside is plenty.',
  },
  {
    title: 'Find your rhythm',
    prompt: 'Try an easy run, walk, or cycle at your own pace.',
    gentle: 'A relaxed stroll counts.',
  },
  {
    title: 'Desk-to-door stretch',
    prompt: 'Give your shoulders, hips, and back a gentle reset.',
    gentle: 'Choose a few stretches that feel good.',
  },
  {
    title: 'Leg day, your way',
    prompt: 'Try a short strength session with bodyweight or weights.',
    gentle: 'A few sit-to-stands or stairs count.',
  },
  {
    title: 'Take the scenic route',
    prompt: 'Walk or ride somewhere you do not usually go.',
    gentle: 'One new street is an adventure.',
  },
  {
    title: 'Move to a beat',
    prompt: 'Put on a song and move for its whole length.',
    gentle: 'One song, seated or standing.',
  },
  {
    title: 'Recovery is training',
    prompt: 'Take a rest day or do a little gentle mobility.',
    gentle: 'Rest is a complete answer today.',
  },
  {
    title: 'A little more fresh air',
    prompt: 'Take a brisk walk or easy jog outside.',
    gentle: 'Step outdoors for a few minutes.',
  },
  {
    title: 'Upper-body reset',
    prompt: 'Try a few comfortable push, pull, or reach movements.',
    gentle: 'Shoulder rolls and wall push-ups count.',
  },
  {
    title: 'Pedal or stroll',
    prompt: 'Go for an easy bike ride or a purposeful walk.',
    gentle: 'Move for 10 minutes, at any pace.',
  },
  {
    title: 'Play a little',
    prompt: 'Find a ball, racket, or playful way to move.',
    gentle: 'A few minutes of play is enough.',
  },
  {
    title: 'Take the stairs',
    prompt: 'Add a few flights of stairs or a gentle hill.',
    gentle: 'One flight, or a flat walk, counts.',
  },
  {
    title: 'Mid-month reset',
    prompt: 'Choose any movement that helps you feel good.',
    gentle: 'A short stretch break is a win.',
  },
  {
    title: 'Rest and recharge',
    prompt: 'Rest, or make room for a little easy movement.',
    gentle: 'Rest counts. No workout required.',
  },
  {
    title: 'Try something different',
    prompt: 'Choose a sport or movement you have not done lately.',
    gentle: 'Five curious minutes is enough.',
  },
  {
    title: 'Core, softly',
    prompt: 'Try a few comfortable balance or core movements.',
    gentle: 'Standing balance or a seated twist counts.',
  },
  {
    title: 'Walk and wonder',
    prompt: 'Take a walk without a destination or pace goal.',
    gentle: 'A short wander counts.',
  },
  {
    title: 'Strength in small steps',
    prompt: 'Try a few strength movements that work for you.',
    gentle: 'One set, or a few gentle reps.',
  },
  {
    title: 'Move with a friend',
    prompt: 'Invite someone for a walk, ride, or active catch-up.',
    gentle: 'A phone call while strolling counts.',
  },
  {
    title: 'Choose your distance',
    prompt: 'Walk, run, or ride for a little while, not a target.',
    gentle: 'Turn around whenever you like.',
  },
  {
    title: 'Winter recovery',
    prompt: 'Take a rest day or enjoy gentle mobility.',
    gentle: 'Rest is the challenge today.',
  },
  {
    title: 'A short circuit',
    prompt: 'Mix a few easy strength and movement exercises.',
    gentle: 'Two movements are a whole circuit.',
  },
  {
    title: 'Fresh-air break',
    prompt: 'Step away from your screen for a comfortable walk.',
    gentle: 'A few minutes outside counts.',
  },
  {
    title: 'Your favorite move',
    prompt: 'Repeat the movement that felt best this month.',
    gentle: 'Keep it easy and make it yours.',
  },
  {
    title: 'Celebrate showing up',
    prompt: 'Choose any movement, or take the rest you need.',
    gentle: 'You made it here. That counts.',
  },
] as const;

export type AdventChallenge = (typeof CHALLENGES)[number];

/** Where the narrated clip for a day (1–25) is served from `apps/web/public`. */
export function adventAudioPath(day: number): string {
  return `/advent/audio/day-${String(day).padStart(2, '0')}.mp3`;
}

/** The text read aloud for a day's door: the same words shown on the page. */
export function adventAudioScript(day: number): string {
  const challenge = CHALLENGES[day - 1];
  if (!challenge) throw new RangeError(`Advent day must be 1 to ${CHALLENGES.length}.`);
  return `Day ${day}. ${challenge.title}. ${challenge.prompt} Make it yours: ${challenge.gentle}`;
}
