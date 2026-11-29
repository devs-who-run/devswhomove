import { Component, computed, inject, input, linkedSignal } from '@angular/core';
import { Image, Pressable, Text, View } from '@ng-native/components';
import { NativeNavigation } from '@ng-native/router';
import type { Activity } from '@devs-who-move/shared-models';
import { Api, errorMessage } from '../../core/api.ts';
import { formatDistance, formatDuration } from '../../core/format.ts';
import { Session } from '../../core/session.ts';
import { formatRate, formatWhen, initials, plural, profileKey } from './activity-format.ts';

/**
 * One activity in a list: who, what, the numbers, and kudos and comment counts. Pressing it opens
 * the activity; pressing the person opens their profile. Used by the feed and the profile.
 */
@Component({
  imports: [Image, Pressable, Text, View],
  selector: 'app-activity-card',
  template: `
    @let a = activity();
    <pressable
      class="card"
      accessibilityRole="button"
      [accessibilityLabel]="a.name + ': ' + a.title"
      (press)="open()"
    >
      <view class="person">
        <pressable
          class="who"
          accessibilityRole="link"
          [accessibilityLabel]="'Profile of ' + a.name"
          (press)="openProfile()"
        >
          @if (a.avatar) {
            <image class="avatar" [source]="{ uri: a.avatar }" accessibilityIgnoresInvertColors />
          } @else {
            <view class="avatar"><text class="initials">{{ initials() }}</text></view>
          }
          <view class="names">
            <text class="name" numberOfLines="1">{{ a.name }}</text>
            <text class="handle" numberOfLines="1">&#64;{{ a.username }} · {{ when() }}</text>
          </view>
        </pressable>
        <text class="sport">{{ a.sport }}</text>
      </view>
      <text class="title">{{ a.title }}</text>
      @if (a.notes) {
        <text class="notes" numberOfLines="4">{{ a.notes }}</text>
      }
      <view class="metrics">
        @if (distance(); as distance) {
          <view class="metric">
            <text class="metric-label">Distance</text>
            <text class="metric-value">{{ distance }}</text>
          </view>
        }
        <view class="metric">
          <text class="metric-label">Moving time</text>
          <text class="metric-value">{{ duration() }}</text>
        </view>
        @if (rate(); as rate) {
          <view class="metric">
            <text class="metric-label">{{ a.sport === 'Cycling' ? 'Avg. speed' : 'Avg. pace' }}</text>
            <text class="metric-value">{{ rate }}</text>
          </view>
        }
      </view>
      @if (a.visibility === 'public') {
        <view class="social">
          <pressable
            class="chip"
            [class.active]="kudoed()"
            accessibilityRole="button"
            [accessibilityLabel]="kudoed() ? 'Remove kudos' : 'Give kudos'"
            [accessibilityState]="{ selected: kudoed(), disabled: own() || busy() }"
            [disabled]="own() || busy()"
            (press)="toggleKudos()"
          >
            <text class="chip-label" [class.active-label]="kudoed()">{{ kudos() }} kudos</text>
          </pressable>
          <view class="chip">
            <text class="chip-label">{{ plural(a.comments ?? 0, 'comment') }}</text>
          </view>
        </view>
      } @else {
        <text class="private">Only you</text>
      }
      @if (error()) {
        <text class="error" accessibilityRole="alert">{{ error() }}</text>
      }
    </pressable>
  `,
  styleUrl: './activity-card.css',
})
export class ActivityCard {
  readonly activity = input.required<Activity>();

  private readonly api = inject(Api);
  private readonly session = inject(Session);
  private readonly navigation = inject(NativeNavigation);

  protected readonly plural = plural;
  protected readonly kudos = linkedSignal(() => this.activity().kudos ?? 0);
  protected readonly kudoed = linkedSignal(() => !!this.activity().kudoed);
  protected readonly error = linkedSignal({ source: this.activity, computation: () => '' });
  /** Reset with the activity: a list recycles a card for another one. */
  protected readonly busy = linkedSignal({ source: this.activity, computation: () => false });
  protected readonly own = computed(() => this.activity().userId === this.session.viewer()?.id);

  protected readonly duration = computed(() => formatDuration(this.activity().duration));
  protected readonly distance = computed(() => {
    const { distance } = this.activity();
    return distance === null ? null : formatDistance(distance);
  });
  protected readonly rate = computed(() => formatRate(this.activity()));
  protected readonly when = computed(() => formatWhen(this.activity().occurredAt));
  protected readonly initials = computed(() => initials(this.activity().name));

  protected open(): void {
    void this.navigation.push(['/activities', this.activity().id]);
  }

  protected openProfile(): void {
    void this.navigation.push(['/profile', profileKey(this.activity())]);
  }

  protected async toggleKudos(): Promise<void> {
    if (this.busy() || this.own()) return;
    if (!this.session.signedIn()) {
      this.error.set('Sign in to give kudos.');
      return;
    }
    // The card this request is for; a result that comes back after it shows another is dropped.
    const target = this.activity();
    const current = () => this.activity() === target;
    this.busy.set(true);
    this.error.set('');
    try {
      const result = await this.api.post<{ kudos: number; kudoed: boolean }>(
        `/api/activities/${encodeURIComponent(target.id)}/kudos`,
        { kudos: !this.kudoed() },
      );
      if (!current()) return;
      this.kudos.set(result.kudos);
      this.kudoed.set(result.kudoed);
    } catch (error) {
      if (current()) this.error.set(errorMessage(error));
    } finally {
      if (current()) this.busy.set(false);
    }
  }
}
