import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import {
  ActivityIndicator,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  View,
} from '@ng-native/components';
import { Dialogs } from '@ng-native/device';
import { NativeHeader, NativeNavigation, injectPageFocused } from '@ng-native/router';
import type { Activity, Club, ClubDetail, ClubMember, SportEvent } from '@devs-who-move/shared-models';
import { Api, errorMessage } from '../../core/api.ts';
import { formatDistance, formatDuration } from '../../core/format.ts';
import { Session } from '../../core/session.ts';
import { eventPath, formatEventDate, isFull } from '../events/event-format.ts';
import { clubPath, memberCount, memberProfile } from './club-format.ts';

/** One club: who is in it, what they have been doing, its upcoming events, and Join/Leave. */
@Component({
  imports: [ActivityIndicator, Image, NativeHeader, Pressable, RefreshControl, ScrollView, Text, View],
  selector: 'app-club-detail-page',
  host: { style: 'flex: 1' },
  template: `
    <native-header [title]="detail()?.club?.name ?? 'Club'" />
    <scroll-view class="screen">
      <refresh-control [refreshing]="refreshing()" (refresh)="refresh()" />
      @let d = detail();
      @if (!d && !loadError()) {
        <activity-indicator class="spinner" />
      } @else if (!d) {
        <view class="empty">
          <text class="empty-title">We couldn’t find that club.</text>
          <text class="empty-body">{{ loadError() }}</text>
        </view>
      } @else {
        <view class="body">
          <text class="eyebrow">{{ d.club.sport ?? 'All sports' }}</text>
          <text class="title">{{ d.club.name }}</text>
          <text class="lede">{{ d.club.description || 'Developers who move together.' }}</text>
          <text class="muted">
            {{ members() }}{{ d.club.ownerName ? ' · Started by ' + d.club.ownerName : '' }}
          </text>

          @if (error() || reloadError(); as message) {
            <text class="error" accessibilityRole="alert">{{ message }}</text>
          }

          <view class="actions">
            @if (d.club.owned) {
              <pressable accessibilityRole="button" class="button outline" [disabled]="busy()" (press)="remove(d.club)">
                <text class="label danger">Delete club</text>
              </pressable>
            } @else {
              <pressable
                accessibilityRole="button"
                class="button"
                [class.primary]="!d.club.joined"
                [class.outline]="d.club.joined"
                [disabled]="busy()"
                (press)="toggleMembership(d.club)"
              >
                <text class="label" [class.on-brand]="!d.club.joined">
                  {{ d.club.joined ? 'Leave club' : 'Join club' }}
                </text>
              </pressable>
            }
            @if (d.club.joined) {
              <pressable accessibilityRole="button" class="button primary" (press)="hostEvent(d.club)">
                <text class="label on-brand">Host a club event</text>
              </pressable>
            }
          </view>

          <text class="section">Upcoming club events</text>
          <view class="card">
            @for (event of d.events; track event.id) {
              <view class="event">
                <pressable accessibilityRole="button" class="event-main" (press)="openEvent(event)">
                  <text class="item-title">{{ event.title }}</text>
                  <text class="muted">{{ when(event) }} · {{ event.location }}</text>
                  <text class="muted">{{ event.attendees }} / {{ event.capacity }} going</text>
                </pressable>
                @if (event.hostId !== viewerId()) {
                  <pressable
                    accessibilityRole="button"
                    class="text-button"
                    [disabled]="busy() || (!event.joined && full(event))"
                    (press)="toggleEvent(event)"
                  >
                    <text class="text-button-label">
                      {{ event.joined ? 'Leave event' : full(event) ? 'Full' : 'Count me in' }}
                    </text>
                  </pressable>
                }
              </view>
            } @empty {
              <text class="muted">No upcoming club events yet.</text>
            }
          </view>

          <text class="section">Members</text>
          <view class="card">
            @for (member of d.members; track member.id) {
              <pressable
                accessibilityRole="link"
                class="member"
                [accessibilityLabel]="member.name"
                (press)="openMember(member)"
              >
                @if (member.avatar) {
                  <image class="avatar" [source]="{ uri: member.avatar }" />
                } @else {
                  <view class="avatar"></view>
                }
                <text class="member-name">{{ member.name }}</text>
                @if (member.role === 'owner') {
                  <text class="muted">Owner</text>
                }
              </pressable>
            } @empty {
              <text class="muted">No members yet.</text>
            }
          </view>

          <text class="section">Club feed</text>
          @for (activity of d.activities; track activity.id) {
            <pressable
              accessibilityRole="button"
              class="card activity"
              [accessibilityLabel]="activity.title"
              (press)="openActivity(activity)"
            >
              <view class="activity-head">
                <text class="member-name">{{ activity.name }}</text>
                <text class="pill">{{ activity.sport }}</text>
              </view>
              <text class="item-title">{{ activity.title }}</text>
              <text class="muted">{{ metrics(activity) }}</text>
            </pressable>
          } @empty {
            <view class="card">
              <text class="item-title">Quiet start.</text>
              <text class="muted">Public activities from club members show up here.</text>
            </view>
          }
        </view>
      }
    </scroll-view>
  `,
  styleUrl: './club-detail-page.css',
})
export class ClubDetailPage {
  /** From the route, via withComponentInputBinding. */
  readonly slug = input.required<string>();

  private readonly api = inject(Api);
  private readonly session = inject(Session);
  private readonly navigation = inject(NativeNavigation);
  private readonly dialogs = inject(Dialogs);
  private readonly focused = injectPageFocused();

  protected readonly detail = signal<ClubDetail | null>(null);
  protected readonly loadError = signal('');
  /** A reload that failed while the club was already showing; the next good load clears it. */
  protected readonly reloadError = signal('');
  /** Action failures (join, delete, an event join), kept apart from load failures. */
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly refreshing = signal(false);

  protected readonly viewerId = computed(() => this.session.viewer()?.id ?? null);
  protected readonly members = computed(() => {
    const club = this.detail()?.club;
    return club ? memberCount(club) : '';
  });
  protected readonly when = (event: SportEvent) => formatEventDate(event.startsAt);
  protected readonly full = isFull;
  protected readonly metrics = (activity: Activity) =>
    [formatDuration(activity.duration), activity.distance === null ? null : formatDistance(activity.distance)]
      .filter(Boolean)
      .join(' · ');

  /** Bumped by every load; a response from an older one is dropped. */
  private generation = 0;

  constructor() {
    // Load again when the page comes back into view, so an event joined on its own screen shows here.
    effect(() => {
      if (!this.session.ready() || !this.focused()) return;
      this.slug();
      this.session.token();
      untracked(() => void this.load());
    });
  }

  async load(): Promise<void> {
    const generation = ++this.generation;
    try {
      const detail = await this.api.get<ClubDetail>(clubPath(this.slug()));
      if (generation !== this.generation) return;
      this.detail.set(detail);
      this.loadError.set('');
      this.reloadError.set('');
    } catch (error) {
      if (generation !== this.generation) return;
      if (!this.detail()) this.loadError.set(errorMessage(error));
      else this.reloadError.set(errorMessage(error));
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

  private requireSignIn(): boolean {
    if (this.session.signedIn()) return true;
    void this.navigation.push(['/sign-in']);
    return false;
  }

  protected async toggleMembership(club: Club): Promise<void> {
    if (!this.requireSignIn()) return;
    if (!club.joined && this.session.viewer()?.visibility === 'private') {
      this.error.set('Make your profile public to join clubs.');
      return;
    }
    await this.action(async () => {
      await this.api.post(clubPath(club.slug, '/membership'), { join: !club.joined });
      await this.load();
    });
  }

  protected async remove(club: Club): Promise<void> {
    const yes = await this.dialogs.confirm(`Delete "${club.name}"?`, {
      message: 'Its events stay public without the club label.',
      confirm: 'Delete club',
      cancel: 'Keep it',
      destructive: true,
    });
    if (!yes) return;
    await this.action(async () => {
      await this.api.delete(clubPath(club.slug));
      this.navigation.back();
    });
  }

  protected async toggleEvent(event: SportEvent): Promise<void> {
    if (!this.requireSignIn()) return;
    await this.action(async () => {
      await this.api.post(eventPath(event.id, '/join'), { join: !event.joined });
      await this.load();
    });
  }

  protected hostEvent(club: Club): void {
    void this.navigation.push(['/events/new'], { queryParams: { club: club.id } });
  }

  protected openEvent(event: SportEvent): void {
    void this.navigation.push(['/events', event.id]);
  }

  protected openMember(member: ClubMember): void {
    void this.navigation.push(['/profile', memberProfile(member)]);
  }

  protected openActivity(activity: Activity): void {
    void this.navigation.push(['/activities', activity.id]);
  }

  private async action(work: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await work();
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }
}
