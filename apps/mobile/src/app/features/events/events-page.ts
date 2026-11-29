import { Component, effect, inject, signal, untracked } from '@angular/core';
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
import type { SportEvent } from '@devs-who-move/shared-models';
import { Api, errorMessage } from '../../core/api.ts';
import { Session } from '../../core/session.ts';
import { EventCard } from './event-card.ts';
import { eventPath } from './event-format.ts';

/** The 'events' tab: every upcoming public event, soonest first. */
@Component({
  imports: [
    ActivityIndicator,
    EventCard,
    NativeHeader,
    NativeHeaderItem,
    Pressable,
    RefreshControl,
    Text,
    View,
    VirtualList,
    VirtualListRow,
  ],
  selector: 'app-events-page',
  host: { style: 'flex: 1' },
  template: `
    <native-header title="Events">
      @if (session.signedIn()) {
        <native-header-item type="right">
          <pressable
            accessibilityRole="button"
            accessibilityLabel="New event"
            class="header-button"
            (press)="create()"
          >
            <text class="header-label">New</text>
          </pressable>
        </native-header-item>
      }
    </native-header>
    <view class="screen">
      @if (events() === null && !error()) {
        <activity-indicator class="spinner" />
      } @else if (events() === null) {
        <view class="empty">
          <text class="empty-title">{{ error() }}</text>
          <pressable accessibilityRole="button" class="button" (press)="load()">
            <text class="button-label">Try again</text>
          </pressable>
        </view>
      } @else {
        <virtual-list
          #list
          class="list"
          [items]="events()!"
          [keyExtractor]="byId"
          [estimatedItemHeight]="300"
          [contentPadding]="16"
          [rowGap]="12"
        >
          <refresh-control [refreshing]="refreshing()" (refresh)="refresh()" />
          <view listHeader class="intro">
            <text class="heading">Move together</text>
            <text class="lede">No qualifying pace. No gatekeeping. Every starting point is welcome.</text>
            @if (error()) {
              <text class="error" accessibilityRole="alert">{{ error() }}</text>
            }
            @if (events()!.length === 0) {
              <view class="empty">
                <text class="empty-title">Be the reason someone gets outside.</text>
                <text class="empty-body">No upcoming events yet. Start with a simple invitation.</text>
                <pressable accessibilityRole="button" class="button" (press)="create()">
                  <text class="button-label">Host the first one</text>
                </pressable>
              </view>
            }
          </view>
          @for (row of list.window(); track row.slot) {
            <view [virtualListRow]="row">
              <app-event-card
                [event]="row.item"
                [hosting]="row.item.hostId === session.viewer()?.id"
                [busy]="busy() === row.item.id"
                (open)="open($event)"
                (join)="toggleJoin($event)"
              />
            </view>
          }
          <text listFooter class="note">
            Events are public. Times are shown in your local time zone.
          </text>
        </virtual-list>
      }
    </view>
  `,
  styleUrl: './events-page.css',
})
export class EventsPage {
  private readonly api = inject(Api);
  private readonly navigation = inject(NativeNavigation);
  protected readonly session = inject(Session);
  private readonly focused = injectPageFocused();

  protected readonly events = signal<SportEvent[] | null>(null);
  protected readonly error = signal('');
  protected readonly refreshing = signal(false);
  protected readonly busy = signal<string | null>(null);

  /** Bumped by every load; a response from an older one is dropped. */
  private generation = 0;

  protected readonly byId = (event: SportEvent) => event.id;

  constructor() {
    // Load when the tab shows, and again when it comes back into view or the account changes,
    // so a join made on the detail screen shows here too.
    effect(() => {
      if (!this.session.ready() || !this.focused()) return;
      this.session.token();
      untracked(() => void this.load());
    });
  }

  async load(): Promise<void> {
    const generation = ++this.generation;
    try {
      const { events } = await this.api.get<{ events: SportEvent[] }>('/api/events');
      if (generation !== this.generation) return;
      this.events.set(events);
      this.error.set('');
    } catch (error) {
      if (generation === this.generation) this.error.set(errorMessage(error));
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

  protected create(): void {
    void this.navigation.push(this.session.signedIn() ? ['/events/new'] : ['/sign-in']);
  }

  protected open(event: SportEvent): void {
    void this.navigation.push(['/events', event.id]);
  }

  protected async toggleJoin(event: SportEvent): Promise<void> {
    if (!this.session.signedIn()) {
      void this.navigation.push(['/sign-in']);
      return;
    }
    if (this.busy()) return;
    this.busy.set(event.id);
    this.error.set('');
    try {
      await this.api.post(eventPath(event.id, '/join'), { join: !event.joined });
      await this.load();
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.busy.set(null);
    }
  }
}
