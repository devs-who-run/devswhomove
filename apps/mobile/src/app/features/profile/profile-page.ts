import { Component, computed, inject, input, linkedSignal, resource, signal } from '@angular/core';
import {
  ActivityIndicator,
  Image,
  Pressable,
  RefreshControl,
  Text,
  View,
  VirtualList,
  VirtualListRow,
} from '@ng-native/components';
import { NativeHeader, NativeHeaderItem, NativeNavigation } from '@ng-native/router';
import type { Activity, ProfileSocial } from '@devs-who-move/shared-models';
import { Api, errorMessage } from '../../core/api.ts';
import { formatDuration } from '../../core/format.ts';
import { Session } from '../../core/session.ts';
import { SignedOut } from '../../shell/signed-out.ts';
import { ActivityCard } from '../feed/activity-card.ts';
import {
  initials,
  oneDecimal,
  streak,
  thisMonth,
  thisWeek,
  totals,
  type ProfileResponse,
} from './profile-stats.ts';

/**
 * A person's profile: the hero header, their totals and this week, Follow, and their activities.
 * With no `username` (the "me" tab) it is the signed-in viewer's own, with Settings and Log
 * activity. Both load `GET /api/profiles/:username`, as the web app does for its own profile too.
 */
@Component({
  imports: [
    ActivityCard,
    ActivityIndicator,
    Image,
    NativeHeader,
    NativeHeaderItem,
    Pressable,
    RefreshControl,
    SignedOut,
    Text,
    View,
    VirtualList,
    VirtualListRow,
  ],
  selector: 'app-profile-page',
  host: { style: 'flex: 1' },
  template: `
    <native-header [title]="title()">
      @if (own() && session.signedIn()) {
        <native-header-item type="right">
          <pressable
            accessibilityRole="button"
            accessibilityLabel="Settings"
            class="header-button"
            (press)="openSettings()"
          >
            <text class="header-label">Settings</text>
          </pressable>
        </native-header-item>
      }
    </native-header>

    @if (!identifier()) {
      @if (session.signedIn()) {
        <view class="screen centered"><activity-indicator class="spinner" /></view>
      } @else {
        <view class="screen">
          <app-signed-out
            title="Your profile"
            message="Sign in with GitHub or Bluesky to see your activities, stats and streak."
          />
        </view>
      }
    } @else if (profile.hasValue()) {
      @let data = profile.value();
      <virtual-list
        #list
        class="screen"
        [items]="data.activities"
        [keyExtractor]="byId"
        [estimatedItemHeight]="180"
      >
        <refresh-control [refreshing]="refreshing()" (refresh)="refresh()" />
        <view listHeader class="header">
          <view class="hero">
            <view class="hero-top">
              @if (data.profile.avatar) {
                <image
                  class="avatar"
                  [source]="{ uri: data.profile.avatar }"
                  accessibilityLabel="Avatar"
                  accessibilityIgnoresInvertColors
                />
              } @else {
                <view class="avatar initials-box">
                  <text class="initials">{{ initialsOf(data.profile.name) }}</text>
                </view>
              }
              <view class="identity">
                <text class="name" accessibilityRole="header">{{ data.profile.name }}</text>
                <text class="handle">&#64;{{ data.profile.username }}</text>
              </view>
            </view>

            @if (data.profile.bio) {
              <text class="bio">{{ data.profile.bio }}</text>
            }
            @if (data.profile.location) {
              <text class="meta">{{ data.profile.location }}</text>
            }
            @if (social(); as counts) {
              <text class="meta">
                {{ counts.followers }} {{ counts.followers === 1 ? 'follower' : 'followers' }} ·
                {{ counts.following }} following
              </text>
            }
            @if (own() && data.profile.visibility === 'private') {
              <text class="meta">Private profile</text>
            }
            @if (data.profile.sports.length) {
              <view class="sports">
                @for (sport of data.profile.sports; track sport) {
                  <text class="sport">{{ sport }}</text>
                }
              </view>
            }

            @if (canFollow()) {
              <pressable
                accessibilityRole="button"
                class="follow"
                [class.following]="social()?.viewerFollows"
                [accessibilityState]="{ selected: !!social()?.viewerFollows, disabled: following() }"
                [disabled]="following()"
                (press)="toggleFollow()"
              >
                @if (following()) {
                  <activity-indicator class="follow-spinner" />
                } @else {
                  <text class="follow-label" [class.following-label]="social()?.viewerFollows">
                    {{ social()?.viewerFollows ? 'Following' : 'Follow' }}
                  </text>
                }
              </pressable>
            }
            @if (followError()) {
              <text class="hero-error" accessibilityRole="alert">{{ followError() }}</text>
            }
          </view>

          @if (own()) {
            <pressable accessibilityRole="button" class="log" (press)="logActivity()">
              <text class="log-label">Log activity</text>
            </pressable>
          }

          <view class="stats">
            <view class="stat">
              <text class="stat-label">ACTIVITIES</text>
              <text class="stat-value">{{ stats().sessions }}</text>
            </view>
            <view class="stat">
              <text class="stat-label">KILOMETRES</text>
              <text class="stat-value">{{ stats().distance }}</text>
            </view>
            <view class="stat">
              <text class="stat-label">HOURS</text>
              <text class="stat-value">{{ stats().hours }}</text>
            </view>
            <view class="stat">
              <text class="stat-label">WAYS TO MOVE</text>
              <text class="stat-value">{{ stats().sports }}</text>
            </view>
          </view>

          <view class="week" [accessibilityLabel]="week().label" accessible>
            <view class="week-head">
              <text class="week-title">This week</text>
              <text class="week-summary">{{ week().summary }}</text>
            </view>
            <view class="bars">
              @for (day of week().days; track $index) {
                <view class="day">
                  <view class="track">
                    <view class="fill" [style]="{ height: day.height + '%' }"></view>
                  </view>
                  <text class="day-label" [class.today]="day.today">{{ day.label }}</text>
                </view>
              }
            </view>
            <view class="week-foot">
              <text class="week-fact">{{ week().month }} this month</text>
              <text class="week-fact">{{ week().streak }}</text>
            </view>
          </view>

          <text class="section">Activities</text>
        </view>

        @for (row of list.window(); track row.slot) {
          <view class="row" [virtualListRow]="row">
            <app-activity-card [activity]="row.item" />
          </view>
        }

        @if (!data.activities.length) {
          <view listFooter class="empty">
            <text class="empty-title">No activities yet</text>
            <text class="empty-body">
              {{ own() ? 'Log a run, ride or walk and it shows up here.' : 'Nothing shared here yet.' }}
            </text>
          </view>
        }
      </virtual-list>
    } @else if (profile.error()) {
      <view class="screen">
        <view class="empty">
          <text class="empty-title" accessibilityRole="alert">{{ loadError() }}</text>
          <pressable accessibilityRole="button" class="retry" (press)="profile.reload()">
            <text class="retry-label">Try again</text>
          </pressable>
        </view>
      </view>
    } @else {
      <view class="screen centered"><activity-indicator class="spinner" /></view>
    }
  `,
  styleUrl: './profile-page.css',
})
export class ProfilePage {
  /** From the route, via withComponentInputBinding. */
  readonly username = input<string>();

  protected readonly session = inject(Session);
  private readonly api = inject(Api);
  private readonly navigation = inject(NativeNavigation);

  /** Whose profile this is: the route's username, or the viewer's own identifier. */
  protected readonly identifier = computed(() => {
    const username = this.username();
    if (username) return username;
    const viewer = this.session.viewer();
    if (!viewer) return undefined;
    return viewer.provider === 'atproto' ? viewer.id : viewer.username;
  });

  protected readonly own = computed(() => {
    const username = this.username();
    const viewer = this.session.viewer();
    return !username || (!!viewer && (username === viewer.username || username === viewer.id));
  });

  /**
   * Keyed on the session token as well as the identifier: signing out or switching accounts
   * reloads the profile, so the follow state in `social` is always the current viewer's.
   */
  protected readonly profile = resource({
    params: () => {
      const id = this.identifier();
      return id ? { id, token: this.session.token() } : undefined;
    },
    loader: ({ params }) =>
      this.api.get<ProfileResponse>(`/api/profiles/${encodeURIComponent(params.id)}`),
  });

  /** The follow counts, replaced by what a follow or an unfollow answers. */
  protected readonly social = linkedSignal<ProfileSocial | null>(() =>
    this.profile.hasValue() ? (this.profile.value().social ?? null) : null,
  );

  protected readonly canFollow = computed(
    () => this.session.signedIn() && !!this.session.viewer() && !this.own() && this.profile.hasValue(),
  );
  protected readonly following = signal(false);
  protected readonly followError = signal('');

  protected readonly refreshing = computed(() => this.profile.status() === 'reloading');

  protected readonly title = computed(() => {
    if (this.own()) return 'You';
    return this.profile.hasValue() ? this.profile.value().profile.name : 'Profile';
  });

  protected readonly loadError = computed(() => errorMessage(this.profile.error()));

  private readonly activities = computed<Activity[]>(() =>
    this.profile.hasValue() ? this.profile.value().activities : [],
  );

  protected readonly stats = computed(() => {
    const all = totals(this.activities());
    return {
      sessions: all.sessions,
      distance: oneDecimal(all.distance),
      hours: oneDecimal(all.minutes / 60),
      sports: all.sports,
    };
  });

  protected readonly week = computed(() => {
    const today = new Date();
    const activities = this.activities();
    const week = thisWeek(activities, today);
    const days = streak(activities, today);
    const summary =
      week.sessions === 0
        ? 'Nothing yet'
        : `${week.sessions} · ${formatDuration(week.minutes)}` +
          (week.distance ? ` · ${oneDecimal(week.distance)} km` : '');
    return {
      ...week,
      summary,
      month: thisMonth(activities, today),
      streak: days === 1 ? '1-day streak' : `${days}-day streak`,
      label: `This week: ${summary}. ${week.days
        .map((day) => `${day.name} ${day.minutes} minutes`)
        .join(', ')}.`,
    };
  });

  protected readonly byId = (activity: Activity) => activity.id;
  protected readonly initialsOf = initials;

  protected refresh(): void {
    this.profile.reload();
  }

  protected async toggleFollow(): Promise<void> {
    if (!this.profile.hasValue() || this.following()) return;
    const target = this.profile.value().profile;
    const token = this.session.token();
    this.following.set(true);
    this.followError.set('');
    try {
      const social = await this.api.post<ProfileSocial>('/api/follows', {
        userId: target.id,
        follow: !this.social()?.viewerFollows,
      });
      // An answer for a session that has since ended or changed describes someone else's follows.
      if (this.session.token() === token) this.social.set(social);
    } catch (error) {
      if (this.session.token() === token) this.followError.set(errorMessage(error));
    } finally {
      this.following.set(false);
    }
  }

  protected openSettings(): void {
    void this.navigation.push('/settings');
  }

  protected logActivity(): void {
    void this.navigation.push('/activities/new');
  }
}
