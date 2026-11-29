import { Component, computed, input } from '@angular/core';
import { Image, Text, View } from '@ng-native/components';
import type { Activity } from '@devs-who-move/shared-models';
import { formatDistance, formatDuration } from '../../core/format.ts';

@Component({
  imports: [Image, Text, View],
  selector: 'app-activity-card',
  template: `
    <view class="card">
      <view class="person">
        @if (activity().avatar) {
          <image class="avatar" [source]="{ uri: activity().avatar }" accessibilityIgnoresInvertColors />
        }
        <view class="who">
          <text class="name">{{ activity().name }}</text>
          <text class="handle">@{{ activity().username }}</text>
        </view>
        <text class="sport">{{ activity().sport }}</text>
      </view>
      <text class="title">{{ activity().title }}</text>
      @if (activity().notes) {
        <text class="notes">{{ activity().notes }}</text>
      }
      <view class="metrics">
        <text class="metric">{{ duration() }}</text>
        @if (distance(); as distance) {
          <text class="metric">{{ distance }}</text>
        }
      </view>
    </view>
  `,
  styleUrl: './activity-card.css',
})
export class ActivityCard {
  readonly activity = input.required<Activity>();

  protected readonly duration = computed(() => formatDuration(this.activity().duration));
  protected readonly distance = computed(() => {
    const { distance } = this.activity();
    return distance === null ? null : formatDistance(distance);
  });
}
