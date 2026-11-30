import { Component, computed, inject } from '@angular/core';
import { ActivityIndicator, Pressable, Text, View } from '@ng-native/components';
import { Browser } from '@ng-native/expo/browser';
import { Session } from '../../core/session.ts';
import { HealthSync } from './health-sync.ts';

const PLAY_STORE =
  'https://play.google.com/store/apps/details?id=com.google.android.apps.healthdata';

/** Connect Health Connect, sync now, or stop. Shown on Android only. */
@Component({
  imports: [ActivityIndicator, Pressable, Text, View],
  selector: 'app-health-connect-card',
  template: `
    <view class="card">
      <text class="title">Health Connect</text>
      <text class="muted">
        Import workouts from Samsung Health, Garmin Connect, Fitbit and other fitness bands. Only
        the sport, start time, duration and distance are sent. Imports stay private.
      </text>

      @if (atproto()) {
        <text class="muted">
          Importing is available for GitHub accounts. AT Protocol activities are public records, so
          workout imports are not written to your PDS.
        </text>
      } @else if (sync.availability() === 'unavailable' || sync.availability() === 'update-required') {
        <text class="muted">
          {{ sync.availability() === 'update-required' ? 'Health Connect needs an update.' : 'Health Connect is not installed.' }}
        </text>
        <pressable accessibilityRole="button" class="button" (press)="install()">
          <text class="button-label">{{ sync.availability() === 'update-required' ? 'Update Health Connect' : 'Get Health Connect' }}</text>
        </pressable>
      } @else if (sync.enabled()) {
        @if (lastSynced(); as when) {
          <text class="muted">Last synced {{ when }}.</text>
        }
        <pressable accessibilityRole="button" class="button" [disabled]="sync.syncing()" (press)="sync.sync()">
          @if (sync.syncing()) {
            <activity-indicator class="spinner-on-brand" />
          } @else {
            <text class="button-label">Sync now</text>
          }
        </pressable>
        <view class="row">
          <pressable accessibilityRole="button" class="secondary" (press)="sync.openSettings()">
            <text class="link-label">Manage access</text>
          </pressable>
          <pressable accessibilityRole="button" class="secondary" (press)="sync.disconnect()">
            <text class="link-label danger">Stop syncing</text>
          </pressable>
        </view>
      } @else {
        <pressable accessibilityRole="button" class="button" [disabled]="sync.syncing()" (press)="sync.connect()">
          @if (sync.syncing()) {
            <activity-indicator class="spinner-on-brand" />
          } @else {
            <text class="button-label">Connect Health Connect</text>
          }
        </pressable>
      }

      @if (sync.error()) {
        <text class="error" accessibilityRole="alert">{{ sync.error() }}</text>
      }
      @if (sync.message()) {
        <text class="notice" accessibilityRole="alert">{{ sync.message() }}</text>
      }
    </view>
  `,
  styles: `
    .card {
      gap: 8px;
      padding: 16px;
      border-width: 1px;
      border-color: var(--border);
      border-radius: 16px;
      background-color: var(--surface);
    }
    .title {
      color: var(--text);
      font-size: 15px;
      font-weight: 600;
    }
    .muted {
      color: var(--muted);
      font-size: 14px;
    }
    .button {
      min-height: 48px;
      margin-top: 4px;
      align-items: center;
      justify-content: center;
      border-radius: 12px;
      background-color: var(--brand);
    }
    .button:active {
      opacity: 0.8;
    }
    .button-label {
      color: var(--on-brand);
      font-size: 16px;
      font-weight: 700;
    }
    .spinner-on-brand {
      color: var(--on-brand);
    }
    .row {
      flex-direction: row;
      justify-content: space-between;
    }
    .secondary {
      padding: 10px 0;
    }
    .link-label {
      color: var(--brand);
      font-size: 15px;
      font-weight: 600;
    }
    .danger {
      color: var(--danger);
    }
    .error {
      color: var(--danger);
      font-size: 14px;
    }
    .notice {
      color: var(--brand);
      font-size: 14px;
    }
  `,
})
export class HealthConnectCard {
  protected readonly sync = inject(HealthSync);
  private readonly session = inject(Session);
  private readonly browser = inject(Browser);

  protected readonly atproto = computed(() => this.session.viewer()?.provider === 'atproto');
  protected readonly lastSynced = computed(() => {
    const at = this.sync.lastSyncedAt();
    return at
      ? new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
      : '';
  });

  constructor() {
    void this.sync.refresh();
  }

  protected async install(): Promise<void> {
    await this.browser.open(PLAY_STORE);
  }
}
