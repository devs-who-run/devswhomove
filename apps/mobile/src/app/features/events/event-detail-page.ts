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
import { Browser } from '@ng-native/expo/browser';
import { NativeHeader, NativeNavigation } from '@ng-native/router';
import type { EventAttendee, SportEvent } from '@devs-who-move/shared-models';
import { Api, errorMessage } from '../../core/api.ts';
import { Session } from '../../core/session.ts';
import {
  capacityPercent,
  conferenceLink,
  eventPath,
  formatEventDate,
  isFull,
  joinLabel,
  spotsLeft,
} from './event-format.ts';

/**
 * One event, with Join/Leave, and for its host the attendee list and a cancel. The API has no
 * single-event read, so the event is found in the upcoming list, as the web app does.
 */
@Component({
  imports: [ActivityIndicator, Image, NativeHeader, Pressable, RefreshControl, ScrollView, Text, View],
  selector: 'app-event-detail-page',
  host: { style: 'flex: 1' },
  template: `
    <native-header [title]="event()?.title ?? 'Event'" />
    <scroll-view class="screen">
      <refresh-control [refreshing]="refreshing()" (refresh)="refresh()" />
      @let e = event();
      @if (!loaded()) {
        <activity-indicator class="spinner" />
      } @else if (!e) {
        <view class="empty">
          <text class="empty-title">{{ error() || 'This event is no longer available.' }}</text>
          <text class="empty-body">It may have been cancelled or already happened.</text>
        </view>
      } @else {
        <view class="body">
          <text class="eyebrow">{{ e.sport }}</text>
          <text class="title">{{ e.title }}</text>
          <text class="when">{{ when() }}</text>

          <view class="card">
            <view class="row">
              <text class="row-label">Meeting area</text>
              <text class="row-value">{{ e.location }}</text>
            </view>
            <view class="row">
              <text class="row-label">Level</text>
              <text class="row-value">{{ e.level }}</text>
            </view>
            <view class="row">
              <text class="row-label">Host</text>
              <text class="row-value">{{ hosting() ? 'You' : e.hostName }}</text>
            </view>
            @if (e.clubSlug) {
              <pressable accessibilityRole="link" class="row" (press)="openClub(e.clubSlug)">
                <text class="row-label">Club</text>
                <text class="row-value link">{{ e.clubName }}</text>
              </pressable>
            }
            @if (e.conferenceName) {
              @if (conference(); as url) {
                <pressable accessibilityRole="link" class="row" (press)="openConference(url)">
                  <text class="row-label">Conference</text>
                  <text class="row-value link">{{ e.conferenceName }}</text>
                </pressable>
              } @else {
                <view class="row">
                  <text class="row-label">Conference</text>
                  <text class="row-value">{{ e.conferenceName }}</text>
                </view>
              }
            }
          </view>

          @if (e.description) {
            <text class="description">{{ e.description }}</text>
          }

          <view class="capacity">
            <view class="capacity-text">
              <text class="small">{{ e.attendees }} going</text>
              <text class="small">{{ spots() }}</text>
            </view>
            <view
              class="bar"
              accessibilityRole="image"
              [accessibilityLabel]="e.attendees + ' of ' + e.capacity + ' spots taken'"
            >
              <view class="bar-fill" [style]="{ width: percent() + '%' }"></view>
            </view>
          </view>

          @if (error()) {
            <text class="error" accessibilityRole="alert">{{ error() }}</text>
          }

          @if (hosting()) {
            <text class="section">Who’s going</text>
            @if (attendees(); as list) {
              <view class="card">
                @for (attendee of list; track $index) {
                  <view class="attendee">
                    @if (attendee.avatar) {
                      <image class="avatar" [source]="{ uri: attendee.avatar }" />
                    } @else {
                      <view class="avatar"></view>
                    }
                    <text class="attendee-name">{{ attendee.name }}</text>
                  </view>
                } @empty {
                  <text class="muted">No one has joined yet.</text>
                }
              </view>
            } @else {
              <activity-indicator class="spinner-small" />
            }
            <pressable
              accessibilityRole="button"
              class="button outline"
              [disabled]="busy()"
              (press)="cancel(e)"
            >
              <text class="label danger">Cancel event</text>
            </pressable>
          } @else {
            <pressable
              accessibilityRole="button"
              class="button"
              [class.primary]="!e.joined"
              [class.outline]="e.joined"
              [disabled]="busy() || (!e.joined && full())"
              (press)="toggleJoin(e)"
            >
              <text class="label" [class.on-brand]="!e.joined">{{ label() }}</text>
            </pressable>
          }
          <text class="note">
            Events are public. Times are shown in your local time zone.
          </text>
        </view>
      }
    </scroll-view>
  `,
  styleUrl: './event-detail-page.css',
})
export class EventDetailPage {
  /** From the route, via withComponentInputBinding. */
  readonly id = input.required<string>();

  private readonly api = inject(Api);
  private readonly session = inject(Session);
  private readonly navigation = inject(NativeNavigation);
  private readonly dialogs = inject(Dialogs);
  private readonly browser = inject(Browser);

  protected readonly event = signal<SportEvent | null>(null);
  protected readonly loaded = signal(false);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly refreshing = signal(false);
  protected readonly attendees = signal<EventAttendee[] | null>(null);

  protected readonly hosting = computed(() => {
    const event = this.event();
    const viewer = this.session.viewer();
    return !!event && !!viewer && event.hostId === viewer.id;
  });
  protected readonly when = computed(() => formatEventDate(this.event()!.startsAt));
  protected readonly spots = computed(() => spotsLeft(this.event()!));
  protected readonly percent = computed(() => capacityPercent(this.event()!));
  protected readonly full = computed(() => isFull(this.event()!));
  protected readonly label = computed(() => joinLabel(this.event()!));
  protected readonly conference = computed(() => conferenceLink(this.event()?.conferenceUrl));

  /** Bumped by every load; a response from an older one is dropped. */
  private generation = 0;

  constructor() {
    effect(() => {
      if (!this.session.ready()) return;
      this.id();
      this.session.token();
      untracked(() => void this.load());
    });
    // Only the host may read the attendee list.
    effect(() => {
      if (this.hosting()) untracked(() => void this.loadAttendees());
    });
  }

  async load(): Promise<void> {
    const generation = ++this.generation;
    try {
      const { events } = await this.api.get<{ events: SportEvent[] }>('/api/events');
      if (generation !== this.generation) return;
      this.event.set(events.find((event) => event.id === this.id()) ?? null);
      this.error.set('');
    } catch (error) {
      if (generation !== this.generation) return;
      this.error.set(errorMessage(error));
    }
    this.loaded.set(true);
  }

  private async loadAttendees(): Promise<void> {
    try {
      const { attendees } = await this.api.get<{ attendees: EventAttendee[] }>(
        eventPath(this.id(), '/attendees'),
      );
      this.attendees.set(attendees);
    } catch (error) {
      this.attendees.set([]);
      this.error.set(errorMessage(error));
    }
  }

  protected async refresh(): Promise<void> {
    this.refreshing.set(true);
    try {
      await this.load();
      if (this.hosting()) await this.loadAttendees();
    } finally {
      this.refreshing.set(false);
    }
  }

  protected async toggleJoin(event: SportEvent): Promise<void> {
    if (!this.session.signedIn()) {
      void this.navigation.push(['/sign-in']);
      return;
    }
    await this.action(async () => {
      await this.api.post(eventPath(event.id, '/join'), { join: !event.joined });
      await this.load();
    });
  }

  protected async cancel(event: SportEvent): Promise<void> {
    const yes = await this.dialogs.confirm(`Cancel "${event.title}" for everyone?`, {
      message: 'It will no longer be available to join.',
      confirm: 'Cancel event',
      cancel: 'Keep it',
      destructive: true,
    });
    if (!yes) return;
    await this.action(async () => {
      // The Worker cancels an event on a POST to the event itself.
      await this.api.post(eventPath(event.id));
      this.navigation.back();
    });
  }

  protected openConference(url: string): void {
    void this.browser.open(url);
  }

  protected openClub(slug: string): void {
    void this.navigation.push(['/clubs', slug]);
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
