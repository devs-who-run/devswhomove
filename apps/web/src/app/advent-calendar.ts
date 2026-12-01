import {
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { Icon } from './icon';
import { localDate } from './date';
import type { Activity, Profile } from '@devs-who-move/shared-models';
import { adventAudioPath, CHALLENGES } from './advent-challenges';

interface AdventDay {
  day: number;
  date: string;
  dateLabel: string;
  title: string;
  prompt: string;
  gentle: string;
  open: boolean;
  restDay: boolean;
  activityCount: number;
  complete: boolean;
  audioSrc: string;
}

@Component({
  selector: 'app-advent-calendar',
  imports: [Icon],
  templateUrl: './advent-calendar.html',
  styleUrls: ['./page-layout.css', './advent-calendar.css'],
})
export class AdventCalendar {
  readonly activities = input.required<Activity[]>();
  readonly viewer = input<Profile | null>(null);
  readonly loading = input(false);
  readonly error = input('');
  readonly logActivity = output<string>();
  readonly now = signal(new Date());
  readonly selectedDate = signal('');
  readonly restDates = signal<string[]>([]);
  readonly localError = signal('');
  readonly copied = signal(false);
  /** Dates whose narrated clip failed to load, so the player gives way to a note. */
  readonly audioUnavailable = signal<string[]>([]);
  private readonly destroyRef = inject(DestroyRef);
  readonly year = computed(() => this.now().getFullYear());

  readonly days = computed<AdventDay[]>(() => {
    const now = this.now();
    const today = localDate(now).slice(0, 10);
    const activityDates = new Map<string, number>();
    for (const activity of this.activities()) {
      const date = localDate(new Date(activity.occurredAt)).slice(0, 10);
      activityDates.set(date, (activityDates.get(date) ?? 0) + 1);
    }

    return CHALLENGES.map((challenge, index) => {
      const day = index + 1;
      const date = localDate(new Date(this.year(), 11, day)).slice(0, 10);
      const open = date <= today;
      const activityCount = open ? (activityDates.get(date) ?? 0) : 0;
      const restDay = day === 7 || day === 14 || day === 21 || day === 25;
      const complete = open && (activityCount > 0 || (restDay && this.restDates().includes(date)));
      return {
        day,
        date,
        dateLabel: new Date(this.year(), 11, day).toLocaleDateString(undefined, {
          month: 'long',
          day: 'numeric',
        }),
        title: challenge.title,
        prompt: challenge.prompt,
        gentle: challenge.gentle,
        open,
        restDay,
        activityCount,
        complete,
        audioSrc: adventAudioPath(day),
      };
    });
  });

  readonly unlockedDays = computed(() => this.days().filter((day) => day.open).length);
  readonly completedDays = computed(() => this.days().filter((day) => day.complete).length);
  readonly selectedDay = computed(() => {
    const days = this.days();
    const selected = days.find((day) => day.date === this.selectedDate());
    if (selected?.open) return selected;
    const today = localDate(this.now()).slice(0, 10);
    return (
      days.find((day) => day.date === today && day.open) ??
      [...days].reverse().find((day) => day.open) ??
      days[0]
    );
  });
  readonly seasonStatus = computed(() => {
    const now = this.now();
    const start = new Date(now.getFullYear(), 11, 1);
    const end = new Date(now.getFullYear(), 11, 25, 23, 59, 59, 999);
    if (now < start) return `The first door opens December 1, ${this.year()}.`;
    if (now > end) return `This year's calendar has ended. See you next December.`;
    return `Day ${now.getDate()} of 25.`;
  });

  constructor() {
    effect(() => {
      const viewer = this.viewer();
      const year = this.year();
      this.restDates.set(viewer ? this.readRestDays(viewer.id, year) : []);
    });
    const updateAtMidnight = () => {
      const now = new Date();
      this.now.set(now);
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timeout = window.setTimeout(updateAtMidnight, midnight.getTime() - now.getTime() + 10);
    };
    let timeout = window.setTimeout(
      updateAtMidnight,
      new Date(
        this.now().getFullYear(),
        this.now().getMonth(),
        this.now().getDate() + 1,
      ).getTime() -
        this.now().getTime() +
        10,
    );
    this.destroyRef.onDestroy(() => window.clearTimeout(timeout));

    // Keep check-ins in step with other tabs; `key` is null when storage is cleared.
    const syncRestDays = (event: StorageEvent) => {
      const viewer = this.viewer();
      if (!viewer) return;
      const key = this.storageKey(viewer.id, this.year());
      if (event.key === null || event.key === key) {
        this.restDates.set(this.readRestDays(viewer.id, this.year()));
      }
    };
    window.addEventListener('storage', syncRestDays);
    this.destroyRef.onDestroy(() => window.removeEventListener('storage', syncRestDays));
  }

  select(day: AdventDay): void {
    if (day.open) this.selectedDate.set(day.date);
  }

  markAudioUnavailable(day: AdventDay): void {
    this.audioUnavailable.update((dates) =>
      dates.includes(day.date) ? dates : [...dates, day.date],
    );
  }

  toggleRestDay(day: AdventDay): void {
    const viewer = this.viewer();
    if (!viewer || !day.open || !day.restDay) return;
    // Start from what is stored now so check-ins saved in other tabs are kept.
    const restDates = this.readRestDays(viewer.id, this.year());
    const next = restDates.includes(day.date)
      ? restDates.filter((date) => date !== day.date)
      : [...restDates, day.date];
    try {
      localStorage.setItem(this.storageKey(viewer.id, this.year()), JSON.stringify(next));
      this.restDates.set(next);
      this.localError.set('');
    } catch {
      this.localError.set('Your recovery check-in could not be saved in this browser.');
    }
  }

  async copyProgress(): Promise<void> {
    const message = `I completed ${this.completedDays()} of 25 days in the ${this.year()} Devs Who Move Advent Calendar. Every little move counts! ${window.location.origin}/advent`;
    try {
      await navigator.clipboard.writeText(message);
      this.copied.set(true);
      this.localError.set('');
    } catch {
      this.copied.set(false);
      this.localError.set(
        'Could not copy your progress. Please check clipboard access and try again.',
      );
    }
  }

  private storageKey(userId: string, year: number): string {
    return `devs-who-move:advent:${year}:${userId}`;
  }

  private readRestDays(userId: string, year: number): string[] {
    try {
      const parsed: unknown = JSON.parse(
        localStorage.getItem(this.storageKey(userId, year)) ?? '[]',
      );
      if (!Array.isArray(parsed)) throw new Error('Invalid recovery check-ins.');
      const validDates = new Set(
        CHALLENGES.map((_, index) => localDate(new Date(year, 11, index + 1)).slice(0, 10)),
      );
      return parsed.filter(
        (date): date is string => typeof date === 'string' && validDates.has(date),
      );
    } catch {
      this.localError.set('Could not load recovery check-ins saved in this browser.');
      return [];
    }
  }
}
