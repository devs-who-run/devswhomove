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
  Image,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
} from '@ng-native/components';
import { ImagePicker, type PickerOptions } from '@ng-native/expo/image-picker';
import { NativeHeader, NativeNavigation, injectPageFocused } from '@ng-native/router';
import { SPORTS, type Activity, type Sport } from '@devs-who-move/shared-models';
import { Api, ApiError, errorMessage } from '../../core/api.ts';
import { Session } from '../../core/session.ts';
import { SignedOut } from '../../shell/signed-out.ts';
import {
  LIMITS,
  changedFields,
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
 * Editing changes the details, visibility and photo of a GitHub account's activity, sending only
 * what changed. An AT Protocol activity, or one from Strava, shows its details read-only: only who
 * can see it, and the photo, can change.
 *
 * One photo per activity, as the web app and `PUT /api/activities/:id/photo` take it. A new
 * activity's photo is uploaded once the activity exists. AT Protocol accounts have none.
 */
@Component({
  imports: [
    ActivityIndicator,
    FormField,
    Image,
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
          @if (editing() && detailsLocked()) {
            <text class="note">
              {{
                activity()?.importSource === 'strava'
                  ? 'Activities from Strava are updated from Strava, so only who can see this one can change here.'
                  : 'Only who can see an activity can be changed once it is logged.'
              }}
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
                [accessibilityState]="{ selected: model().sport === sport, disabled: detailsLocked() }"
                [disabled]="detailsLocked() || saving()"
                (press)="chooseSport(sport)"
              >
                <text class="chip-label" [class.selected-label]="model().sport === sport">{{ sport }}</text>
              </pressable>
            }
          </view>

          <text class="label">When did you move?</text>
          @if (!detailsLocked()) {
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

          @if (photosSupported()) {
            <text class="label">Photo (optional)</text>
            @if (photoPreview(); as preview) {
              <image
                class="photo"
                resizeMode="cover"
                accessibilityLabel="Activity photo"
                [source]="preview"
              />
              <view class="row">
                <pressable accessibilityRole="button" class="chip" [disabled]="saving()" (press)="pickPhoto()">
                  <text class="chip-label">Change photo</text>
                </pressable>
                <pressable accessibilityRole="button" class="chip" [disabled]="saving()" (press)="clearPhoto()">
                  <text class="chip-label danger">Remove photo</text>
                </pressable>
              </view>
            } @else {
              <pressable accessibilityRole="button" accessibilityLabel="Add a photo" class="photo-picker" [disabled]="saving()" (press)="pickPhoto()">
                <text class="chip-label">Add a photo</text>
                <text class="muted">JPEG, PNG or WebP, up to 5 MB.</text>
              </pressable>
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
              <text class="button-label">{{ createdId() ? 'Retry photo upload' : editing() ? 'Save changes' : 'Log activity' }}</text>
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
  private readonly picker = inject(ImagePicker);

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
  /** A photo picked here and not yet uploaded. */
  protected readonly pickedPhoto = signal<PickedPhoto | null>(null);
  /** The saved photo was removed here; deleted on save. */
  protected readonly photoRemoved = signal(false);
  /** A new activity that was logged while its photo failed to upload. */
  protected readonly createdId = signal<string | null>(null);

  /**
   * Photos are for GitHub accounts, so they wait for the profile: a restored session has no
   * provider until it loads, and an AT Protocol account's upload would be refused.
   */
  protected readonly photosSupported = computed(() => {
    const viewer = this.session.viewer();
    return !!viewer && viewer.provider !== 'atproto' && this.picker.available();
  });
  /**
   * The activity's details cannot change: when editing, as the edit screen shows them read-only,
   * and once a new activity was logged but its photo failed, when only the photo is retried.
   */
  protected readonly detailsLocked = computed(
    () => this.createdId() !== null || (this.editing() && !this.detailsEditable()),
  );
  /**
   * Whether an edit can change the details, as the API allows: a GitHub account's own activity,
   * except one from Strava, which Strava keeps up to date.
   */
  private readonly detailsEditable = computed(() => {
    const activity = this.activity();
    return !!activity && !this.atproto() && activity.importSource !== 'strava';
  });
  /** The form as an edit opened, to send only what changed. */
  private readonly opened = signal<ActivityFormModel | null>(null);
  /** What the photo slot shows: the one just picked, else the saved one, with the bearer token. */
  protected readonly photoPreview = computed(() => {
    const picked = this.pickedPhoto();
    if (picked) return { uri: picked.uri };
    const saved = this.activity()?.photo;
    if (!saved || this.photoRemoved()) return null;
    const token = this.session.token();
    return {
      uri: this.api.url(saved),
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    };
  });

  /** The current day as the shortcuts see it; moved on at midnight, on resume and on press. */
  private readonly clock = signal(new Date());
  protected readonly today = computed(() => dayOffset(0, this.clock()));
  protected readonly yesterday = computed(() => dayOffset(1, this.clock()));

  protected readonly f = form(this.model, (path) => {
    disabled(path.public, () => this.atproto() || this.saving() || this.createdId() !== null);
    readonly(path.title, () => this.detailsLocked());
    readonly(path.date, () => this.detailsLocked());
    readonly(path.time, () => this.detailsLocked());
    readonly(path.duration, () => this.detailsLocked());
    readonly(path.distance, () => this.detailsLocked());
    readonly(path.notes, () => this.detailsLocked());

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
    if (this.detailsLocked() || this.saving()) return;
    this.f.sport().value.set(sport);
  }

  /** Today (0) or yesterday (1), from the clock as it is when pressed. */
  protected chooseDay(daysAgo: number): void {
    if (this.detailsLocked() || this.saving()) return;
    this.tick();
    this.f.date().value.set(dayOffset(daysAgo));
  }

  protected async pickPhoto(): Promise<void> {
    if (this.saving()) return;
    this.error.set('');
    let assets;
    try {
      assets = await this.picker.pick({
        mediaTypes: ['images'],
        quality: 0.8,
        // iOS hands HEIC over as JPEG, which the API takes. A string, so tests need no native enum.
        preferredAssetRepresentationMode:
          'compatible' as PickerOptions['preferredAssetRepresentationMode'],
      });
    } catch {
      this.error.set('Could not open your photos. Please try again.');
      return;
    }
    const [asset] = assets;
    if (!asset) return;
    const type = photoType(asset.mimeType, asset.uri);
    if (!type) {
      this.error.set('Choose a JPEG, PNG or WebP photo.');
      return;
    }
    if (asset.fileSize && asset.fileSize > MAX_PHOTO_BYTES) {
      this.error.set('That photo is over 5 MB. Choose a smaller one.');
      return;
    }
    this.pickedPhoto.set({ uri: asset.uri, type });
  }

  protected clearPhoto(): void {
    if (this.saving()) return;
    this.pickedPhoto.set(null);
    // Recorded even with no saved photo: an upload whose answer was lost may have stored one, and
    // deleting a photo that is not there is harmless.
    this.photoRemoved.set(true);
  }

  /** Upload the picked photo, or delete the removed one, for the activity with this id. */
  private async savePhoto(id: string): Promise<void> {
    if (!this.photosSupported()) return;
    const path = `/api/activities/${encodeURIComponent(id)}/photo`;
    const picked = this.pickedPhoto();
    let saved: string | undefined;
    if (picked) ({ photo: saved } = await this.api.putFile<{ photo: string }>(path, picked.uri, picked.type, MAX_PHOTO_BYTES));
    else if (this.photoRemoved()) await this.api.delete(path);
    else return;
    // Saved: the slot now shows what the server holds, so a retry does not send it again.
    this.pickedPhoto.set(null);
    this.photoRemoved.set(false);
    this.activity.update((activity) => (activity ? { ...activity, photo: saved } : activity));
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
      this.opened.set(fromActivity(activity));
    } catch (error) {
      this.loadError.set(errorMessage(error));
    } finally {
      this.loading.set(false);
    }
  }

  protected async save(): Promise<void> {
    if (this.saving()) return;
    this.error.set('');
    const created = this.createdId();
    if (created) {
      await this.run(async () => {
        try {
          await this.savePhoto(created);
        } catch (error) {
          this.error.set(`Your activity was logged, but the photo did not upload: ${errorMessage(error)}`);
          throw new PhotoUploadFailed();
        }
      });
      return;
    }
    const id = this.id();
    if (id) {
      const opened = this.opened();
      if (!this.activity() || !opened) return;
      await submit(this.f, async () => {
        const changes = this.detailsEditable()
          ? changedFields(opened, this.model())
          : this.model().public !== opened.public
            ? { visibility: this.model().public ? ('public' as const) : ('private' as const) }
            : {};
        // Publishing goes last, so a photo removed or replaced in the same save is never public;
        // making it private goes first, for the same reason.
        const publishing = changes.visibility === 'public';
        const submitted = this.model();
        await this.run(async () => {
          // A photo saved for a publish that then fails stays on the still-private activity, as
          // the owner chose it for it: nothing is deleted on a guess about what the server did.
          const staged = publishing && (!!this.pickedPhoto() || this.photoRemoved());
          if (publishing) await this.savePhoto(id);
          if (Object.keys(changes).length) {
            try {
              await this.api.patch(`/api/activities/${encodeURIComponent(id)}`, changes);
            } catch (error) {
              if (!staged) throw error;
              // Only an answer from the server says the publish did not happen; with none, it may have.
              throw new Error(
                error instanceof ApiError && error.status !== 0
                  ? `The photo was saved, but nothing else was, so the activity is still private: ${errorMessage(error)}`
                  : `The photo was saved, but no answer came back for the rest, so the activity may or may not be public now. Go back to see how it was saved: ${errorMessage(error)}`,
              );
            }
            // Saved: what is saved now is the baseline, so a retry of the photo alone, or a field
            // set back to its old value, is still sent.
            this.opened.set(submitted);
          }
          if (!publishing) await this.savePhoto(id);
        });
        return undefined;
      });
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
      await this.run(async () => {
        const created = await this.api.post<{ id: string }>(
          '/api/activities',
          toPayload(this.model()),
        );
        if (!this.pickedPhoto() || !this.photosSupported()) return;
        try {
          await this.savePhoto(created.id);
        } catch (error) {
          // The activity is logged; only the photo failed. Remember it, so pressing again retries
          // the photo rather than logging the activity a second time.
          this.createdId.set(created.id);
          this.error.set(`Your activity was logged, but the photo did not upload: ${errorMessage(error)}`);
          throw new PhotoUploadFailed();
        }
      });
      return undefined;
    });
  }

  private async run(work: () => Promise<unknown>): Promise<void> {
    this.saving.set(true);
    try {
      await work();
      this.navigation.back();
    } catch (error) {
      if (!(error instanceof PhotoUploadFailed)) this.error.set(errorMessage(error));
    } finally {
      this.saving.set(false);
    }
  }
}

interface PickedPhoto {
  uri: string;
  type: PhotoType;
}

type PhotoType = 'image/jpeg' | 'image/png' | 'image/webp';

/** The API's own limit, `MAX_PHOTO_BYTES`. */
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

/** Thrown after a new activity's photo fails, once the error is shown and the edit screen opened. */
class PhotoUploadFailed extends Error {}

/** The upload type for a picked photo, from its MIME type or else its file name; null if unsupported. */
export function photoType(mimeType: string | null | undefined, uri: string): PhotoType | null {
  const mime = mimeType?.toLowerCase();
  if (mime === 'image/jpeg' || mime === 'image/jpg') return 'image/jpeg';
  if (mime === 'image/png' || mime === 'image/webp') return mime;
  if (mime) return null;
  const extension = /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(uri)?.[1]?.toLowerCase();
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg';
  if (extension === 'png') return 'image/png';
  if (extension === 'webp') return 'image/webp';
  return null;
}
