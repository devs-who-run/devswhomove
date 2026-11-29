import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  Text,
  View,
  VirtualList,
  VirtualListRow,
} from '@ng-native/components';
import { NativeHeader, NativeHeaderItem, NativeNavigation, injectPageFocused } from '@ng-native/router';
import type { Activity } from '@devs-who-move/shared-models';
import { Api, errorMessage } from '../../core/api.ts';
import { formatDistance, formatDuration } from '../../core/format.ts';
import { Session } from '../../core/session.ts';
import { SignedOut } from '../../shell/signed-out.ts';
import { ActivityCard } from './activity-card.ts';
import { plural, weekSummary } from './activity-format.ts';

/** The 'feed' tab: what the people the viewer follows have logged, newest first. */
@Component({
  imports: [
    ActivityCard,
    ActivityIndicator,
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
  selector: 'app-feed-page',
  template: `
    <native-header title="Your feed">
      @if (session.signedIn()) {
        <native-header-item type="right">
          <pressable accessibilityRole="button" accessibilityLabel="Log an activity" (press)="log()">
            <text class="header-button">Log</text>
          </pressable>
        </native-header-item>
      }
    </native-header>
    <view class="screen">
      @if (!session.signedIn()) {
        <app-signed-out
          title="Sign in to see your feed"
          message="Activities from the people you follow show up here."
        />
      } @else if (activities(); as activities) {
        <virtual-list
          #list
          class="list"
          [items]="activities"
          [keyExtractor]="byId"
          [estimatedItemHeight]="220"
          [contentPadding]="16"
        >
          <refresh-control testID="feed-refresh" [refreshing]="refreshing()" (refresh)="refresh()" />
          <view listHeader class="header">
            @if (error()) {
              <text class="error" accessibilityRole="alert">{{ error() }}</text>
            }
            @if (activities.length) {
              <view class="week" accessibilityRole="summary">
                <text class="week-title">This week</text>
                <view class="week-stats">
                  <view class="stat">
                    <text class="stat-value">{{ week().count }}</text>
                    <text class="stat-label">{{ week().count === 1 ? 'activity' : 'activities' }}</text>
                  </view>
                  <view class="stat">
                    <text class="stat-value">{{ weekTime() }}</text>
                    <text class="stat-label">moving</text>
                  </view>
                  <view class="stat">
                    <text class="stat-value">{{ weekDistance() }}</text>
                    <text class="stat-label">distance</text>
                  </view>
                </view>
                <text class="week-note">From {{ plural(week().people, 'person', 'people') }} you follow</text>
              </view>
            } @else {
              <view class="empty">
                <text class="empty-title">Nothing here yet</text>
                <text class="empty-body">
                  Follow people on DevsWhoMove and their activities show up here.
                </text>
                <pressable accessibilityRole="button" class="button" (press)="log()">
                  <text class="button-label">Log an activity</text>
                </pressable>
              </view>
            }
          </view>
          @for (row of list.window(); track row.slot) {
            <view class="row" [virtualListRow]="row">
              <app-activity-card [activity]="row.item" />
            </view>
          }
        </virtual-list>
      } @else if (error()) {
        <view class="empty">
          <text class="empty-title">Your feed did not load</text>
          <text class="empty-body" accessibilityRole="alert">{{ error() }}</text>
          <pressable accessibilityRole="button" class="button" (press)="load()">
            <text class="button-label">Try again</text>
          </pressable>
        </view>
      } @else {
        <activity-indicator class="spinner" accessibilityLabel="Loading your feed" />
      }
    </view>
  `,
  styleUrl: './feed-page.css',
})
export class FeedPage {
  protected readonly session = inject(Session);
  private readonly api = inject(Api);
  private readonly navigation = inject(NativeNavigation);
  private readonly focused = injectPageFocused();

  /** Null until the first load comes back. */
  protected readonly activities = signal<Activity[] | null>(null);
  protected readonly error = signal('');
  protected readonly refreshing = signal(false);
  private request = 0;

  protected readonly plural = plural;
  protected readonly week = computed(() => weekSummary(this.activities() ?? []));
  protected readonly weekTime = computed(() => formatDuration(this.week().minutes));
  protected readonly weekDistance = computed(() => formatDistance(this.week().distance));
  protected readonly byId = (activity: Activity) => activity.id;

  constructor() {
    // Load for whoever is signed in, and forget the feed when they sign out.
    effect(() => {
      const token = this.session.token();
      untracked(() => {
        this.activities.set(null);
        this.error.set('');
        if (token) void this.load();
      });
    });
    // Coming back from an activity, pick up kudos and comments given there.
    let wasFocused = true;
    effect(() => {
      const focused = this.focused();
      if (focused && !wasFocused && untracked(this.activities)) void this.load();
      wasFocused = focused;
    });
  }

  async load(): Promise<void> {
    const request = ++this.request;
    this.error.set('');
    try {
      const { activities } = await this.api.get<{ activities: Activity[] }>('/api/feed', {
        scope: 'following',
      });
      if (request === this.request) this.activities.set(activities);
    } catch (error) {
      if (request === this.request) this.error.set(errorMessage(error));
    }
  }

  protected async refresh(): Promise<void> {
    this.refreshing.set(true);
    try {
      await this.load();
    } finally {
      this.refreshing.set(false);
    }
  }

  protected log(): void {
    void this.navigation.push('/activities/new');
  }
}
