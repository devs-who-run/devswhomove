import { Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { FormField, disabled, form, maxLength, required, submit, validate } from '@angular/forms/signals';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
} from '@ng-native/components';
import { Dialogs } from '@ng-native/device';
import { Browser } from '@ng-native/expo/browser';
import { NativeHeader, NativeNavigation } from '@ng-native/router';
import { SPORTS, type Profile, type Sport } from '@devs-who-move/shared-models';
import { Api, errorMessage } from '../../core/api.ts';
import { API_URL } from '../../core/config.ts';
import { Session } from '../../core/session.ts';
import { SignedOut } from '../../shell/signed-out.ts';
import { HealthConnectCard } from '../health/health-connect-card.ts';
import { HealthSync } from '../health/health-sync.ts';
import { PROFILE_LIMITS, fromProfile, toProfileUpdate, type ProfileFormModel } from './settings-model.ts';

/** What the web app does that the phone app hands over to it, opened in the in-app browser. */
const WEB_LINKS = [
  { label: 'Import activities', detail: 'Strava, Garmin and workout files', path: '/profile' },
  { label: 'Agent tokens', detail: 'Let an AI agent log activities for you', path: '/agents' },
  { label: 'Download your data', detail: 'A copy of everything you have logged', path: '/profile' },
  { label: 'Delete account', detail: 'Permanently remove your account', path: '/profile' },
] as const;

@Component({
  imports: [
    ActivityIndicator,
    FormField,
    HealthConnectCard,
    NativeHeader,
    Pressable,
    ScrollView,
    SignedOut,
    Switch,
    Text,
    TextInput,
    View,
  ],
  selector: 'app-settings-page',
  host: { style: 'flex: 1' },
  template: `
    <native-header title="Settings" />
    @if (!session.signedIn()) {
      <view class="screen">
        <app-signed-out title="Sign in to change your settings" message="Sign in with GitHub or Bluesky to edit your profile." />
        <pressable accessibilityRole="link" class="privacy-link" accessibilityLabel="Privacy policy" (press)="openPrivacy()">
          <text class="link-label">Privacy policy</text>
        </pressable>
      </view>
    } @else if (!session.viewer()) {
      <view class="screen center"><activity-indicator class="spinner" /></view>
    } @else {
      <scroll-view class="screen" keyboardShouldPersistTaps="handled">
        <view class="body">
          <text class="section">Profile</text>
          <view class="card">
            <text class="label">Name</text>
            <text-input class="input" accessibilityLabel="Name" autoCapitalize="words" [formField]="f.name" />
            @if (fieldError(f.name); as message) {
              <text class="error">{{ message }}</text>
            }

            <text class="label">Bio</text>
            <text-input
              class="input multiline"
              accessibilityLabel="Bio"
              placeholder="What gets you moving?"
              multiline
              textAlignVertical="top"
              [formField]="f.bio"
            />
            @if (fieldError(f.bio); as message) {
              <text class="error">{{ message }}</text>
            }

            @if (!atproto()) {
              <text class="label">Location</text>
              <text-input class="input" accessibilityLabel="Location" placeholder="City, country" [formField]="f.location" />
              @if (fieldError(f.location); as message) {
                <text class="error">{{ message }}</text>
              }
            }

            <text class="label">Sports</text>
            <view class="chips">
              @for (sport of sports; track sport) {
                <pressable
                  accessibilityRole="button"
                  class="chip"
                  [class.selected]="model().sports.includes(sport)"
                  [accessibilityState]="{ selected: model().sports.includes(sport) }"
                  [disabled]="saving()"
                  (press)="toggleSport(sport)"
                >
                  <text class="chip-label" [class.selected-label]="model().sports.includes(sport)">{{ sport }}</text>
                </pressable>
              }
            </view>
            @if (fieldError(f.sports); as message) {
              <text class="error">{{ message }}</text>
            }

            <view class="switch-row">
              <view class="grow">
                <text class="switch-title">Public profile</text>
                <text class="muted">
                  {{ atproto() ? 'AT Protocol profiles are always public.' : 'When off, only you see your profile and activities.' }}
                </text>
              </view>
              <switch accessibilityLabel="Public profile" [formField]="f.public" />
            </view>

            @if (error()) {
              <text class="error" accessibilityRole="alert">{{ error() }}</text>
            }
            @if (notice()) {
              <text class="notice" accessibilityRole="alert">{{ notice() }}</text>
            }
            <pressable accessibilityRole="button" class="button" [disabled]="saving()" (press)="save()">
              @if (saving()) {
                <activity-indicator class="spinner-on-brand" />
              } @else {
                <text class="button-label">Save profile</text>
              }
            </pressable>
          </view>

          <text class="section">Appearance</text>
          <view class="card">
            <text class="muted">DevsWhoMove follows your phone's light or dark setting.</text>
          </view>

          @if (healthSupported()) {
            <text class="section">Workout sync</text>
            <app-health-connect-card />
          }

          <text class="section">On the web</text>
          <view class="card list">
            @for (link of links; track link.label; let last = $last) {
              <pressable
                accessibilityRole="link"
                class="link"
                [class.last]="last"
                [accessibilityLabel]="link.label"
                (press)="openWeb(link.path)"
              >
                <view class="grow">
                  <text class="link-label">{{ link.label }}</text>
                  <text class="muted">{{ link.detail }}</text>
                </view>
                <text class="chevron">›</text>
              </pressable>
            }
          </view>
          <text class="hint">These open devswhorun.dev. You may need to sign in there too.</text>

          <text class="section">About</text>
          <view class="card list">
            <pressable
              accessibilityRole="link"
              class="link last"
              accessibilityLabel="Privacy policy"
              (press)="openPrivacy()"
            >
              <view class="grow">
                <text class="link-label">Privacy policy</text>
                <text class="muted">What we collect, who sees it, and how to delete it</text>
              </view>
              <text class="chevron">›</text>
            </pressable>
          </view>

          <pressable accessibilityRole="button" class="button secondary" (press)="signOut()">
            <text class="label danger">Sign out</text>
          </pressable>
        </view>
      </scroll-view>
    }
  `,
  styleUrl: './settings-page.css',
})
export class SettingsPage {
  private readonly api = inject(Api);
  private readonly browser = inject(Browser);
  private readonly dialogs = inject(Dialogs);
  private readonly navigation = inject(NativeNavigation);
  private readonly webUrl = inject(API_URL);
  protected readonly session = inject(Session);

  protected readonly sports = SPORTS;
  protected readonly links = WEB_LINKS;
  private readonly health = inject(HealthSync);
  /** Health Connect is Android's; the section is not shown on iOS. */
  protected readonly healthSupported = computed(() => this.health.availability() !== 'unsupported');
  protected readonly atproto = computed(() => this.session.viewer()?.provider === 'atproto');
  protected readonly saving = signal(false);
  protected readonly error = signal('');
  protected readonly notice = signal('');

  /** The form follows the signed-in profile until it is edited. */
  protected readonly model = linkedSignal<Profile | null, ProfileFormModel>({
    source: () => this.session.viewer(),
    computation: (viewer) => fromProfile(viewer),
  });

  protected readonly f = form(this.model, (path) => {
    required(path.name, { message: 'Enter your name.' });
    validate(path.name, ({ value }) =>
      value() && !value().trim() ? { kind: 'required', message: 'Enter your name.' } : null,
    );
    maxLength(path.name, PROFILE_LIMITS.name, {
      message: `Name must be at most ${PROFILE_LIMITS.name} characters.`,
    });
    maxLength(path.bio, PROFILE_LIMITS.bio, {
      message: `Bio must be at most ${PROFILE_LIMITS.bio} characters.`,
    });
    maxLength(path.location, PROFILE_LIMITS.location, {
      message: `Location must be at most ${PROFILE_LIMITS.location} characters.`,
    });
    validate(path.sports, ({ value }) =>
      value().length > PROFILE_LIMITS.sports
        ? { kind: 'sports', message: 'Choose up to seven sports.' }
        : null,
    );
    // Saving updates the viewer, which rebuilds this form from it: a field edited while the
    // request is out would lose the edit, so the fields wait for the answer.
    disabled(path.name, () => this.saving());
    disabled(path.bio, () => this.saving());
    disabled(path.location, () => this.saving());
    disabled(path.public, () => this.atproto() || this.saving());
  });

  protected fieldError(field: { (): { touched(): boolean; errors(): { message?: string }[] } }) {
    const state = field();
    return state.touched() ? (state.errors()[0]?.message ?? '') : '';
  }

  protected toggleSport(sport: Sport): void {
    this.f.sports().value.update((sports) =>
      sports.includes(sport) ? sports.filter((item) => item !== sport) : [...sports, sport],
    );
  }

  protected async save(): Promise<void> {
    if (this.saving()) return;
    this.error.set('');
    this.notice.set('');
    await submit(this.f, async () => {
      const viewer = this.session.viewer();
      const token = this.session.token();
      if (!viewer) return undefined;
      const update = toProfileUpdate(this.model(), viewer);
      // Only the session that sent the update may apply its answer: after a sign-out, or with
      // another account signed in, the completion is stale and is dropped.
      const current = () => this.session.token() === token && this.session.viewer()?.id === viewer.id;
      this.saving.set(true);
      try {
        await this.api.patch('/api/me', update);
        if (!current()) return undefined;
        this.session.viewer.update((now) => (now ? { ...now, ...update } : now));
        this.notice.set('Profile updated. Your privacy, your call.');
      } catch (error) {
        if (current()) this.error.set(errorMessage(error));
      } finally {
        this.saving.set(false);
      }
      return undefined;
    });
  }

  protected async openWeb(path: string): Promise<void> {
    await this.browser.open(`${this.webUrl}${path}`);
  }

  /** The public privacy policy, a static page served by the Worker beside the web app. */
  protected async openPrivacy(): Promise<void> {
    await this.browser.open(`${this.webUrl}/privacy.html`);
  }

  protected async signOut(): Promise<void> {
    if (
      this.dialogs.available() &&
      !(await this.dialogs.confirm('Sign out?', { confirm: 'Sign out', destructive: true }))
    )
      return;
    await this.session.signOut();
    await this.navigation.reset(['/feed']);
  }
}
