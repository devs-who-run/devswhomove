import { Component, computed, input, output } from '@angular/core';
import { Pressable, Text, View } from '@ng-native/components';
import type { SportEvent } from '@devs-who-move/shared-models';
import { capacityPercent, dateTile, isFull, joinLabel, spotsLeft, weekdayTime } from './event-format.ts';

/** One upcoming event in the list: date, sport, place, who is going, and Join/Leave. */
@Component({
  imports: [Pressable, Text, View],
  selector: 'app-event-card',
  template: `
    @let e = event();
    <pressable
      class="card"
      accessibilityRole="button"
      [accessibilityLabel]="e.title"
      (press)="open.emit(e)"
    >
      <view class="band" [class.cycling]="e.sport === 'Cycling'" [class.tennis]="e.sport === 'Tennis'">
        <view class="tile">
          <text class="tile-month">{{ tile().month }}</text>
          <text class="tile-day">{{ tile().day }}</text>
        </view>
        <view class="when">
          <text class="sport">{{ e.sport }}</text>
          <text class="date">{{ when() }}</text>
        </view>
      </view>
      <view class="body">
        <text class="title">{{ e.title }}</text>
        @if (e.clubName) {
          <text class="meta">Club: {{ e.clubName }}</text>
        }
        @if (e.conferenceName) {
          <text class="meta">Conference: {{ e.conferenceName }}</text>
        }
        <text class="detail">{{ e.location }}</text>
        <text class="detail">{{ e.level }} · Hosted by {{ e.hostName }}</text>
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
        @if (hosting()) {
          <text class="host-note">You’re hosting</text>
        } @else {
          <pressable
            accessibilityRole="button"
            class="button"
            [class.primary]="!e.joined"
            [class.outline]="e.joined"
            [disabled]="busy() || (!e.joined && full())"
            (press)="join.emit(e)"
          >
            <text class="label" [class.on-brand]="!e.joined">{{ label() }}</text>
          </pressable>
        }
      </view>
    </pressable>
  `,
  styleUrl: './event-card.css',
})
export class EventCard {
  readonly event = input.required<SportEvent>();
  /** Whether the viewer hosts it: hosts cancel rather than leave. */
  readonly hosting = input(false);
  readonly busy = input(false);
  readonly open = output<SportEvent>();
  readonly join = output<SportEvent>();

  protected readonly tile = computed(() => dateTile(this.event().startsAt));
  protected readonly when = computed(() => weekdayTime(this.event().startsAt));
  protected readonly spots = computed(() => spotsLeft(this.event()));
  protected readonly percent = computed(() => capacityPercent(this.event()));
  protected readonly full = computed(() => isFull(this.event()));
  protected readonly label = computed(() => joinLabel(this.event()));
}
