import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { AppState } from '@ng-native/device';
import {
  FormField,
  disabled,
  form,
  maxLength,
  readonly,
  required,
  submit,
  validate,
} from '@angular/forms/signals';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
} from '@ng-native/components';
import { NativeHeader, NativeNavigation, injectPageFocused } from '@ng-native/router';
import { SPORTS, type Activity, type Sport } from '@devs-who-move/shared-models';
import { Api, errorMessage } from '../../core/api.ts';
import { Session } from '../../core/session.ts';
import { SignedOut } from '../../shell/signed-out.ts';
import {
  LIMITS,
  dayOffset,
  emptyActivity,
  fromActivity,
  hasDistance,
  parseDistance,
  parseDuration,
  parseWhen,
  toPayload,
  type ActivityFormModel,
} from './activity-form-model.ts';

/**
 * Log an activity (`activities/new`) or change one (`activities/:id/edit`).
 *
 * The Worker's `PATCH /api/activities/:id` changes visibility and nothing else, so editing shows
 * the activity as logged, read-only, with the visibility switch the one thing that saves.
 */
@Component({
  imports: [
    ActivityIndicator,
    FormField,
    NativeHeader,
    Pressable,
    ScrollView,
    SignedOut,
    Switch,
    Text,
    TextInput,
    View,
  ],
  selector: 'app-activity-form-page',
  host: { style: 'flex: 1' },
  template: `
    <native-header [title]="editing() ? 'Edit activity' : 'Log activity'" />
    @if (!session.signedIn()) {
      <view class="screen">
        <app-signed-out title="Sign in to log activities" message="Sign in with GitHub or Bluesky to log your runs, rides and walks." />
      </view>
    } @else if (loading()) {
      <view class="screen center"><activity-indicator class="spinner" /></view>
    } @else if (loadError()) {
      <view class="screen center">
        <text class="error" accessibilityRole="alert">{{ loadError() }}</text>
      </view>
    } @else if (!ownActivity()) {
      <view class="screen center">
        <text class="muted">You can only edit your own activities.</text>
      </view>
    } @else {
      <scroll-view class="screen" keyboardShouldPersistTaps="handled">
        <view class="body">
          @if (editing()) {
            <text class="note">
              Only who can see an activity can be changed once it is logged.
            </text>
          }
          @if (atproto() && !editing()) {
            <view class="banner">
              <text class="banner-text">
                This activity will be written to your public PDS repository. Its title, sport, exact
                time, duration, distance and notes are public and may be copied permanently.
              </text>
            </view>
          }

          <text class="label">Give your session a title</text>
          <text-input
            class="input"
            placeholder="A little fresh air before standup"
            accessibilityLabel="Title"
            returnKeyType="next"
            [formField]="f.title"
          />
          @if (fieldError(f.title); as message) {
            <text class="error">{{ message }}</text>
          }

          <text class="label">Sport</text>
          <view class="chips">
            @for (sport of sports; track sport) {
              <pressable
                accessibilityRole="button"
                class="chip"
                [class.selected]="model().sport === sport"
                [accessibilityState]="{ selected: model().sport === sport, disabled: editing() }"
                [disabled]="editing() || saving()"
                (press)="chooseSport(sport)"
              >
                <text class="chip-label" [class.selected-label]="model().sport === sport">{{ sport }}</text>
              </pressable>
            }
          </view>

          <text class="label">When did you move?</text>
          @if (!editing()) {
            <view class="chips">
              <pressable
                accessibilityRole="button"
                class="chip"
                [class.selected]="model().date === today()"
                [accessibilityState]="{ selected: model().date === today() }"
                (press)="chooseDay(0)"
              >
                <text class="chip-label" [class.selected-label]="model().date === today()">Today</text>
              </pressable>
              <pressable
                accessibilityRole="button"
                class="chip"
                [class.selected]="model().date === yesterday()"
                [accessibilityState]="{ selected: model().date === yesterday() }"
                (press)="chooseDay(1)"
              >
                <text class="chip-label" [class.selected-label]="model().date === yesterday()">Yesterday</text>
              </pressable>
            </view>
          }
          <view class="row">
            <text-input
              class="input grow"
              placeholder="YYYY-MM-DD"
              accessibilityLabel="Date"
              keyboardType="numbers-and-punctuation"
              [formField]="f.date"
            />
            <text-input
              class="input time"
              placeholder="HH:MM"
              accessibilityLabel="Time"
              keyboardType="numbers-and-punctuation"
              [formField]="f.time"
            />
          </view>
          @if (fieldError(f.time); as message) {
            <text class="error">{{ message }}</text>
          }

          <view class="row">
            <view class="grow field">
              <text class="label">Moving time</text>
              <text-input
                class="input"
                placeholder="45 or 1:05"
                accessibilityLabel="Moving time in minutes"
                keyboardType="numbers-and-punctuation"
                [formField]="f.duration"
              />
            </view>
            @if (showDistance()) {
              <view class="grow field">
                <text class="label">Distance (km, optional)</text>
                <text-input
                  class="input"
                  placeholder="5.2"
                  accessibilityLabel="Distance in kilometres"
                  keyboardType="decimal-pad"
                  [formField]="f.distance"
                />
              </view>
            }
          </view>
          @if (fieldError(f.duration); as message) {
            <text class="error">{{ message }}</text>
          }
          @if (showDistance() && fieldError(f.distance); as message) {
            <text class="error">{{ message }}</text>
          }

          <text class="label">How did it feel?</text>
          <text-input
            class="input notes"
            placeholder="The little things are worth remembering."
            accessibilityLabel="Notes"
            multiline
            textAlignVertical="top"
            [formField]="f.notes"
          />
          @if (fieldError(f.notes); as message) {
            <text class="error">{{ message }}</text>
          }

          <view class="switch-row">
            <view class="switch-text">
              <text class="switch-title">Public</text>
              <text class="muted">
                {{ atproto() ? 'AT Protocol activities are always public.' : 'Private by default. Share only when you are ready.' }}
              </text>
            </view>
            <switch
              accessibilityLabel="Public"
              [formField]="f.public"
            />
          </view>
          @if (model().public && profileHidden() && !atproto()) {
            <view class="banner">
              <text class="banner-text">
                Your profile is private, so this activity stays hidden until you make your profile public.
              </text>
            </view>
          }
          @if (atproto() && !editing()) {
            <view class="switch-row">
              <text class="switch-title grow">I understand this activity will be public.</text>
              <switch accessibilityLabel="I understand this activity will be public" [formField]="f.publicDisclosure" />
            </view>
            @if (fieldError(f.publicDisclosure); as message) {
              <text class="error">{{ message }}</text>
            }
          }

          @if (error()) {
            <text class="error" accessibilityRole="alert">{{ error() }}</text>
          }

          <pressable
            accessibilityRole="button"
            class="button"
            [disabled]="saving() || (editing() && !activity())"
            (press)="save()"
          >
            @if (saving()) {
              <activity-indicator class="spinner-on-brand" />
            } @else {
              <text class="button-label">{{ editing() ? 'Save changes' : 'Log activity' }}</text>
            }
          </pressable>
        </view>
      </scroll-view>
    }
  `,
  styleUrl: './activity-form-page.css',
})
export class ActivityFormPage {
  /** From the route, via withComponentInputBinding. */
  readonly id = input<string>();

  private readonly api = inject(Api);
  private readonly navigation = inject(NativeNavigation);
  protected readonly session = inject(Session);
  private readonly appState = inject(AppState);
  private readonly focused = injectPageFocused();

  protected readonly sports = SPORTS;
  protected readonly limits = LIMITS;
  protected readonly editing = computed(() => !!this.id());
  protected readonly atproto = computed(() => this.session.viewer()?.provider === 'atproto');
  protected readonly profileHidden = computed(
    () => this.session.viewer()?.visibility === 'private',
  );

  protected readonly model = signal<ActivityFormModel>(emptyActivity());
  protected readonly loading = signal(false);
  protected readonly loadError = signal('');
  protected readonly error = signal('');
  protected readonly saving = signal(false);
  /** The activity being edited, once loaded. */
  protected readonly activity = signal<Activity | null>(null);

  /** The current day as the shortcuts see it; moved on at midnight, on resume and on press. */
  private readonly clock = signal(new Date());
  protected readonly today = computed(() => dayOffset(0, this.clock()));
  protected readonly yesterday = computed(() => dayOffset(1, this.clock()));

  protected readonly f = form(this.model, (path) => {
    disabled(path.public, () => this.atproto() || this.saving());
    readonly(path.title, () => this.editing());
    readonly(path.date, () => this.editing());
    readonly(path.time, () => this.editing());
    readonly(path.duration, () => this.editing());
    readonly(path.distance, () => this.editing());
    readonly(path.notes, () => this.editing());

    required(path.title, { message: 'Give your session a title.' });
    maxLength(path.title, LIMITS.title, {
      message: `Title must be at most ${LIMITS.title} characters.`,
    });
    validate(path.title, ({ value }) =>
      value() && !value().trim() ? { kind: 'required', message: 'Give your session a title.' } : null,
    );
    validate(path.time, ({ value, valueOf }) => {
      const when = parseWhen(valueOf(path.date), value());
      if (!when) return { kind: 'date', message: 'Enter a date as YYYY-MM-DD and a time as HH:MM.' };
      if (when.getTime() > Date.now() + 60_000)
        return { kind: 'future', message: 'Activities cannot be in the future.' };
      return null;
    });
    validate(path.duration, ({ value }) => {
      const minutes = parseDuration(value());
      if (minutes === null || minutes < LIMITS.minDuration || minutes > LIMITS.maxDuration)
        return {
          kind: 'duration',
          message: `Enter a moving time between ${LIMITS.minDuration} and ${LIMITS.maxDuration} minutes, or as h:mm.`,
        };
      return null;
    });
    validate(path.distance, ({ value, valueOf }) => {
      if (!hasDistance(valueOf(path.sport))) return null;
      const km = parseDistance(value());
      if (km !== null && (Number.isNaN(km) || km > LIMITS.maxDistance))
        return { kind: 'distance', message: `Distance must be between 0 and ${LIMITS.maxDistance} km.` };
      return null;
    });
    maxLength(path.notes, LIMITS.notes, {
      message: `Notes must be at most ${LIMITS.notes} characters.`,
    });
    validate(path.publicDisclosure, ({ value }) =>
      this.atproto() && !this.editing() && !value()
        ? { kind: 'disclosure', message: 'Confirm that this activity will be public.' }
        : null,
    );
  });

  constructor() {
    // AT Protocol activities are always public.
    effect(() => {
      if (this.atproto()) untracked(() => this.f.public().value.set(true));
    });
    effect(() => {
      const id = this.id();
      if (id && this.session.signedIn()) untracked(() => void this.load(id));
    });
    // Keep Today and Yesterday right when the form stays open past midnight.
    effect((onCleanup) => {
      const now = this.clock();
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      const timer = setTimeout(
        () => this.clock.set(new Date()),
        midnight.getTime() - now.getTime() + 1000,
      );
      onCleanup(() => clearTimeout(timer));
    });
    // A timer does not run while the app is in the background: check again on the way back.
    effect(() => {
      if (this.appState.active() && this.focused()) untracked(() => this.tick());
    });
  }

  /** Move the clock on only when the day has changed, so nothing else recomputes. */
  private tick(): void {
    const now = new Date();
    if (dayOffset(0, now) !== dayOffset(0, untracked(this.clock))) this.clock.set(now);
  }

  /** The first error of a field, once it has been touched or the form submitted. */
  protected fieldError(field: { (): { touched(): boolean; errors(): { message?: string }[] } }) {
    const state = field();
    return state.touched() ? (state.errors()[0]?.message ?? '') : '';
  }

  protected chooseSport(sport: Sport): void {
    if (this.editing() || this.saving()) return;
    this.f.sport().value.set(sport);
  }

  /** Today (0) or yesterday (1), from the clock as it is when pressed. */
  protected chooseDay(daysAgo: number): void {
    if (this.editing() || this.saving()) return;
    this.tick();
    this.f.date().value.set(dayOffset(daysAgo));
  }

  protected readonly showDistance = computed(() => hasDistance(this.model().sport));

  protected readonly ownActivity = computed(() => {
    const activity = this.activity();
    const viewer = this.session.viewer();
    return !activity || !viewer || activity.userId === viewer.id;
  });

  private async load(id: string): Promise<void> {
    this.loading.set(true);
    this.loadError.set('');
    try {
      const { activity } = await this.api.get<{ activity: Activity }>(
        `/api/activities/${encodeURIComponent(id)}`,
      );
      this.activity.set(activity);
      this.model.set(fromActivity(activity));
    } catch (error) {
      this.loadError.set(errorMessage(error));
    } finally {
      this.loading.set(false);
    }
  }

  protected async save(): Promise<void> {
    if (this.saving()) return;
    this.error.set('');
    const id = this.id();
    if (id) {
      if (!this.activity()) return;
      await this.run(() =>
        this.api.patch(`/api/activities/${encodeURIComponent(id)}`, {
          visibility: this.model().public ? 'public' : 'private',
        }),
      );
      return;
    }
    // The disclosure rule depends on the account's provider, which a token read back from storage
    // does not say until the profile loads: never create an activity before knowing it.
    if (!this.session.viewer()) {
      this.saving.set(true);
      try {
        await this.session.refresh();
      } finally {
        this.saving.set(false);
      }
      if (!this.session.viewer()) {
        if (this.session.signedIn())
          this.error.set('Your profile has not loaded yet. Check your connection and try again.');
        return;
      }
    }
    await submit(this.f, async () => {
      await this.run(() => this.api.post<{ id: string }>('/api/activities', toPayload(this.model())));
      return undefined;
    });
  }

  private async run(work: () => Promise<unknown>): Promise<void> {
    this.saving.set(true);
    try {
      await work();
      this.navigation.back();
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.saving.set(false);
    }
  }
}
