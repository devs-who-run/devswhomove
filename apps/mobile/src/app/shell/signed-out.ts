import { Component, input } from '@angular/core';
import { Pressable, Text, View } from '@ng-native/components';
import { NativeRouterLink } from '@ng-native/router';

/**
 * What a screen that needs an account shows to someone signed out: a short reason and a button to
 * the sign-in screen. Every feature uses this, so the prompt reads the same everywhere.
 */
@Component({
  imports: [NativeRouterLink, Pressable, Text, View],
  selector: 'app-signed-out',
  template: `
    <view class="card">
      <text class="title">{{ title() }}</text>
      <text class="body">{{ message() }}</text>
      <pressable accessibilityRole="button" class="button" [nativeRouterLink]="['/sign-in']">
        <text class="label">Sign in</text>
      </pressable>
    </view>
  `,
  styles: `
    .card {
      align-items: center;
      gap: 8px;
      margin: 16px;
      padding: 24px;
      border-width: 1px;
      border-color: var(--border);
      border-radius: 16px;
      background-color: var(--surface);
    }
    .title {
      color: var(--text);
      font-size: 17px;
      font-weight: 700;
      text-align: center;
    }
    .body {
      color: var(--muted);
      font-size: 14px;
      text-align: center;
    }
    .button {
      margin-top: 8px;
      padding: 12px 24px;
      border-radius: 10px;
      background-color: var(--brand);
    }
    .label {
      color: var(--on-brand);
      font-size: 15px;
      font-weight: 600;
    }
  `,
})
export class SignedOut {
  readonly title = input('Sign in to continue');
  readonly message = input('Sign in with GitHub or Bluesky to see this.');
}
