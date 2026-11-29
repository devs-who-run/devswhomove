import { Component, input, resource } from '@angular/core';
import { ActivityIndicator, Pressable, Text, View, VirtualList, VirtualListRow } from '@ng-native/components';
import type { Activity } from '@devs-who-move/shared-models';
import { ActivityCard } from './activity-card.ts';
import { loadFeed } from './feed-api.ts';

@Component({
  imports: [ActivityCard, ActivityIndicator, Pressable, Text, View, VirtualList, VirtualListRow],
  selector: 'app-feed-screen',
  template: `
    <view class="screen">
      <text class="heading">Your feed</text>
      @let result = feed.value();
      @if (!result) {
        <activity-indicator class="spinner" />
      } @else if (result.status === 'signed-out') {
        <view class="empty">
          <text class="empty-title">Sign in to see your feed</text>
          <text class="empty-body">Activities from people you follow show up here.</text>
        </view>
      } @else if (result.status === 'error') {
        <view class="empty">
          <text class="empty-title">{{ result.message }}</text>
          <pressable accessibilityRole="button" class="button" (press)="feed.reload()">
            <text class="button-label">Try again</text>
          </pressable>
        </view>
      } @else if (result.activities.length === 0) {
        <view class="empty">
          <text class="empty-title">Nothing here yet</text>
          <text class="empty-body">Follow people on DevsWhoMove to fill your feed.</text>
        </view>
      } @else {
        <virtual-list
          #list
          class="list"
          [items]="result.activities"
          [keyExtractor]="byId"
          [estimatedItemHeight]="180"
        >
          @for (row of list.window(); track row.slot) {
            <view class="row" [virtualListRow]="row">
              <app-activity-card [activity]="row.item" />
            </view>
          }
        </virtual-list>
      }
    </view>
  `,
  styleUrl: './feed-screen.css',
})
export class FeedScreen {
  /** Swappable in tests. */
  readonly fetcher = input<typeof fetch>(fetch);

  protected readonly feed = resource({
    params: () => this.fetcher(),
    loader: ({ params }) => loadFeed(params),
  });

  protected readonly byId = (activity: Activity) => activity.id;
}
