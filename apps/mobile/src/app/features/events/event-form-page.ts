import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormField, form, maxLength, required, submit, validate } from '@angular/forms/signals';
import { Pressable, ScrollView, Switch, Text, TextInput, View } from '@ng-native/components';
import { NativeHeader, NativeNavigation } from '@ng-native/router';
import { SPORTS, type Club, type Sport } from '@devs-who-move/shared-models';
import { Api, errorMessage } from '../../core/api.ts';
import { Session } from '../../core/session.ts';
import { SignedOut } from '../../shell/signed-out.ts';
import { conferenceLink } from './event-format.ts';

export interface EventFormModel {
  title: string;
  sport: Sport;
  /** YYYY-MM-DD, local. */
  date: string;
  /** HH:MM, 24-hour, local. */
  time: string;
  location: string;
  description: string;
  level: string;
  capacity: string;
  conferenceName: string;
  conferenceUrl: string;
  clubId: string;
  /** AT Protocol accounts confirm the event is saved as a public record. */
  publicDisclosure: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Tomorrow at 9:00, as the web form starts. */
export function emptyEvent(now = new Date()): EventFormModel {
  // The next calendar day, not 24 hours on: a daylight-saving change makes a day 23 or 25 hours.
  const tomorrow = new Date(now.getTime());
  tomorrow.setDate(tomorrow.getDate() + 1);
  return {
    title: '',
    sport: 'Running',
    date: `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`,
    time: '09:00',
    location: '',
    description: '',
    level: 'All levels welcome',
    capacity: '12',
    conferenceName: '',
    conferenceUrl: '',
    clubId: '',
    publicDisclosure: false,
  };
}

/** The local moment a date and a time name, or null when either is malformed. */
export function startsAt(date: string, time: string): Date | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  const t = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!d || !t) return null;
  const [year, month, day, hours, minutes] = [d[1], d[2], d[3], t[1], t[2]].map(Number) as number[];
  const result = new Date(year!, month! - 1, day, hours, minutes);
  // Reject roll-overs such as 2099-02-31 or 25:00.
  if (result.getMonth() !== month! - 1 || result.getDate() !== day || result.getHours() !== hours)
    return null;
  return result;
}

const error = (kind: string, message: string) => ({ kind, message });

/** Host an event: the web app's event form, validated as it and the Worker validate. */
@Component({
  imports: [FormField, NativeHeader, Pressable, ScrollView, SignedOut, Switch, Text, TextInput, View],
  selector: 'app-event-form-page',
  host: { style: 'flex: 1' },
  template: `
    <native-header title="New event" />
    @if (!session.signedIn()) {
      <view class="screen">
        <app-signed-out title="Sign in to host an event" message="Events are hosted by signed-in members." />
      </view>
    } @else {
      <scroll-view class="screen" keyboardShouldPersistTaps="handled">
        <view class="body">
          <text class="help">
            Events are public, including the host name. Use an approximate meeting area, not a
            private address.
          </text>

          <text class="field-label">What are we doing?</text>
          <text-input
            class="input"
            placeholder="The no-standup run club"
            accessibilityLabel="Title"
            [formField]="f.title"
          />
          @if (firstError(f.title); as message) {
            <text class="field-error">{{ message }}</text>
          }

          <text class="field-label">Sport</text>
          <view class="chips" accessibilityRole="radiogroup">
            @for (sport of sports; track sport) {
              <pressable
                accessibilityRole="radio"
                class="chip"
                [class.chip-on]="model().sport === sport"
                [accessibilityState]="{ selected: model().sport === sport }"
                (press)="setSport(sport)"
              >
                <text class="chip-label" [class.chip-label-on]="model().sport === sport">{{ sport }}</text>
              </pressable>
            }
          </view>

          <view class="pair">
            <view class="half">
              <text class="field-label">Date</text>
              <text-input
                class="input"
                placeholder="YYYY-MM-DD"
                accessibilityLabel="Date"
                keyboardType="numbers-and-punctuation"
                [formField]="f.date"
              />
            </view>
            <view class="half">
              <text class="field-label">Time (local)</text>
              <text-input
                class="input"
                placeholder="HH:MM"
                accessibilityLabel="Time"
                keyboardType="numbers-and-punctuation"
                [formField]="f.time"
              />
            </view>
          </view>
          @if (firstError(f.date) || firstError(f.time); as message) {
            <text class="field-error">{{ message }}</text>
          }

          <text class="field-label">Meeting area</text>
          <text-input
            class="input"
            placeholder="e.g. North entrance, city park"
            accessibilityLabel="Meeting area"
            [formField]="f.location"
          />
          @if (firstError(f.location); as message) {
            <text class="field-error">{{ message }}</text>
          }

          <view class="pair">
            <view class="half">
              <text class="field-label">Pace / level</text>
              <text-input class="input" accessibilityLabel="Level" [formField]="f.level" />
            </view>
            <view class="half">
              <text class="field-label">Total spots</text>
              <text-input
                class="input"
                accessibilityLabel="Total spots"
                keyboardType="number-pad"
                [formField]="f.capacity"
              />
            </view>
          </view>
          @if (firstError(f.level) || firstError(f.capacity); as message) {
            <text class="field-error">{{ message }}</text>
          }

          <text class="field-label">The plan</text>
          <text-input
            class="input multiline"
            multiline
            placeholder="Duration, equipment, weather plans, and anything that helps someone feel welcome."
            accessibilityLabel="Description"
            [formField]="f.description"
          />
          @if (firstError(f.description); as message) {
            <text class="field-error">{{ message }}</text>
          }

          <text class="field-label">Conference name (optional)</text>
          <text-input
            class="input"
            placeholder="e.g. NG-Conf"
            accessibilityLabel="Conference name"
            [formField]="f.conferenceName"
          />
          @if (firstError(f.conferenceName); as message) {
            <text class="field-error">{{ message }}</text>
          }
          <text class="field-label">Conference URL (optional, HTTPS)</text>
          <text-input
            class="input"
            placeholder="https://example.com/conference"
            accessibilityLabel="Conference URL"
            autoCapitalize="none"
            autoCorrect="false"
            keyboardType="url"
            [formField]="f.conferenceUrl"
          />
          @if (firstError(f.conferenceUrl); as message) {
            <text class="field-error">{{ message }}</text>
          }

          @if (clubs().length) {
            <text class="field-label">Club (optional)</text>
            <view class="chips">
              <pressable
                accessibilityRole="radio"
                class="chip"
                [class.chip-on]="!model().clubId"
                (press)="setClub('')"
              >
                <text class="chip-label" [class.chip-label-on]="!model().clubId">No club</text>
              </pressable>
              @for (club of clubs(); track club.id) {
                <pressable
                  accessibilityRole="radio"
                  class="chip"
                  [class.chip-on]="model().clubId === club.id"
                  (press)="setClub(club.id)"
                >
                  <text class="chip-label" [class.chip-label-on]="model().clubId === club.id">{{ club.name }}</text>
                </pressable>
              }
            </view>
          }

          @if (atproto()) {
            <view class="notice">
              <text class="notice-text">
                Event details are saved as public records on your PDS. Use a public meeting point.
              </text>
              <view class="switch-row">
                <switch accessibilityLabel="I understand this event will be public" [formField]="f.publicDisclosure" />
                <text class="switch-label">I understand this event will be public.</text>
              </view>
              @if (firstError(f.publicDisclosure); as message) {
                <text class="field-error">{{ message }}</text>
              }
            </view>
          }

          @if (failure()) {
            <text class="error" accessibilityRole="alert">{{ failure() }}</text>
          }
          <pressable
            accessibilityRole="button"
            class="button"
            [disabled]="f().submitting()"
            (press)="save()"
          >
            <text class="button-label">{{ f().submitting() ? 'Creating…' : 'Create event' }}</text>
          </pressable>
        </view>
      </scroll-view>
    }
  `,
  styleUrl: './event-form-page.css',
})
export class EventFormPage {
  /** A club to post to, from `/events/new?club=<id>`. */
  readonly club = input<string>();

  private readonly api = inject(Api);
  private readonly navigation = inject(NativeNavigation);
  protected readonly session = inject(Session);

  protected readonly sports = SPORTS;
  protected readonly model = signal<EventFormModel>(emptyEvent());
  protected readonly clubs = signal<Club[]>([]);
  protected readonly failure = signal('');
  protected readonly atproto = computed(() => this.session.viewer()?.provider === 'atproto');

  protected readonly f = form(this.model, (p) => {
    required(p.title, { message: 'Give the event a title.' });
    maxLength(p.title, 100, { message: 'Title must be at most 100 characters.' });
    required(p.date, { message: 'Pick a date.' });
    required(p.time, { message: 'Pick a time.' });
    validate(p.date, ({ value, valueOf }) => {
      if (!value()) return null;
      const when = startsAt(value(), valueOf(p.time));
      if (!when) return error('date', 'Use a date like 2025-05-07 and a time like 09:30.');
      if (when.getTime() <= Date.now()) return error('past', 'Choose a time in the future.');
      return null;
    });
    required(p.location, { message: 'Add a meeting area.' });
    maxLength(p.location, 150, { message: 'Meeting area must be at most 150 characters.' });
    required(p.level, { message: 'Add a pace or level.' });
    maxLength(p.level, 60, { message: 'Level must be at most 60 characters.' });
    required(p.capacity, { message: 'Add the number of spots.' });
    validate(p.capacity, ({ value }) => {
      const n = Number(value());
      if (!value()) return null;
      return /^\d+$/.test(value().trim()) && n >= 2 && n <= 200
        ? null
        : error('capacity', 'Spots must be a whole number from 2 to 200.');
    });
    maxLength(p.description, 1000, { message: 'The plan must be at most 1000 characters.' });
    maxLength(p.conferenceName, 100, { message: 'Conference name must be at most 100 characters.' });
    maxLength(p.conferenceUrl, 2048, { message: 'Conference URL must be at most 2048 characters.' });
    validate(p.conferenceUrl, ({ value, valueOf }) => {
      const url = value().trim();
      if (!url) return null;
      if (!valueOf(p.conferenceName).trim())
        return error('conference', 'Add a conference name for the conference URL.');
      return conferenceLink(url) ? null : error('url', 'Conference URL must be a safe HTTPS URL without credentials.');
    });
    validate(p.publicDisclosure, ({ value }) =>
      this.atproto() && !value() ? error('disclosure', 'Confirm the event will be public.') : null,
    );
  });

  constructor() {
    // Clubs an event can be posted to: the ones the viewer has joined.
    effect(() => {
      if (!this.session.signedIn()) return;
      untracked(() => void this.loadClubs());
    });
  }

  private async loadClubs(): Promise<void> {
    try {
      const { clubs } = await this.api.get<{ clubs: Club[] }>('/api/clubs');
      const joined = clubs.filter((club) => club.joined);
      this.clubs.set(joined);
      const wanted = this.club();
      if (wanted && joined.some((club) => club.id === wanted)) this.setClub(wanted);
    } catch {
      // Posting to a club is optional; the form works without the list.
    }
  }

  protected firstError(field: () => { touched(): boolean; errors(): readonly { message?: string }[] }): string {
    const state = field();
    return state.touched() ? (state.errors()[0]?.message ?? '') : '';
  }

  protected setSport(sport: Sport): void {
    this.model.update((value) => ({ ...value, sport }));
  }

  protected setClub(clubId: string): void {
    this.model.update((value) => ({ ...value, clubId }));
  }

  protected async save(): Promise<void> {
    this.failure.set('');
    await submit(this.f, async () => {
      const value = this.model();
      try {
        const { id } = await this.api.post<{ id: string }>('/api/events', {
          title: value.title.trim(),
          sport: value.sport,
          startsAt: startsAt(value.date, value.time)!.toISOString(),
          location: value.location.trim(),
          description: value.description.trim(),
          level: value.level.trim(),
          capacity: Number(value.capacity),
          conferenceName: value.conferenceName.trim() || null,
          conferenceUrl: value.conferenceUrl.trim() || null,
          clubId: value.clubId || null,
        });
        await this.navigation.replace(['/events', id]);
      } catch (failure) {
        this.failure.set(errorMessage(failure));
      }
      return undefined;
    });
  }
}
