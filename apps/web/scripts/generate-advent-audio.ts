// Generates the narrated advent calendar prompts with ElevenLabs text-to-speech.
//
//   ELEVENLABS_API_KEY=... ELEVENLABS_VOICE_ID=... pnpm run advent:audio
//
// Writes apps/web/public/advent/audio/day-01.mp3 … day-25.mp3, which are committed
// and served as static assets, so visitors never call ElevenLabs.
// Existing clips are kept; pass --force to regenerate them, or --day <n> for one day.
import { mkdir, rename, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { adventAudioPath, adventAudioScript, CHALLENGES } from '../src/app/advent-challenges.ts';

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

const { values } = parseArgs({
  options: {
    force: { type: 'boolean', default: false },
    day: { type: 'string' },
  },
});

const apiKey = process.env['ELEVENLABS_API_KEY'];
const voiceId = process.env['ELEVENLABS_VOICE_ID'];
const modelId = process.env['ELEVENLABS_MODEL_ID'] || 'eleven_multilingual_v2';
if (!apiKey || !voiceId) {
  console.error('Set ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID before generating advent audio.');
  process.exit(1);
}

const allDays = CHALLENGES.map((_, index) => index + 1);
const days = values.day === undefined ? allDays : [Number(values.day)];
if (!days.every((day) => allDays.includes(day))) {
  console.error(`--day must be a whole number from 1 to ${CHALLENGES.length}.`);
  process.exit(1);
}

async function exists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).size > 0;
  } catch {
    return false;
  }
}

let failed = 0;
for (const day of days) {
  const target = join(publicDir, adventAudioPath(day));
  if (!values.force && (await exists(target))) {
    console.log(`Day ${day}: already generated, skipped.`);
    continue;
  }
  const response = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`,
    {
      method: 'POST',
      headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({ text: adventAudioScript(day), model_id: modelId }),
    },
  );
  if (!response.ok || !response.headers.get('Content-Type')?.includes('audio/')) {
    failed++;
    console.error(`Day ${day}: ElevenLabs returned ${response.status}. ${await response.text()}`);
    continue;
  }
  const audio = Buffer.from(await response.arrayBuffer());
  await mkdir(dirname(target), { recursive: true });
  // Write beside the target first so an interrupted run never leaves a truncated clip.
  await writeFile(`${target}.partial`, audio);
  await rename(`${target}.partial`, target);
  console.log(`Day ${day}: wrote ${adventAudioPath(day)} (${Math.round(audio.length / 1024)} KB).`);
}

if (failed) {
  console.error(
    `${failed} clip(s) failed. Fix the error above and run again; finished clips are kept.`,
  );
  process.exit(1);
}
