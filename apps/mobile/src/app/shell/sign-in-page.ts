import { Component, inject, signal } from '@angular/core';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from '@ng-native/components';
import { NativeHeader, NativeNavigation } from '@ng-native/router';
import { Session, type SignInProvider } from '../core/session.ts';

@Component({
  imports: [ActivityIndicator, NativeHeader, Pressable, ScrollView, Text, TextInput, View],
  selector: 'app-sign-in-page',
  host: { style: 'flex: 1' },
  template: `
    <native-header title="Sign in" />
    <scroll-view class="screen" keyboardShouldPersistTaps="handled">
      <view class="body">
        <text class="title">Move with other developers</text>
        <text class="lede">
          Log runs, rides and walks, follow friends, and join events and clubs.
        </text>

        <pressable
          accessibilityRole="button"
          class="button primary"
          [disabled]="busy() !== null"
          (press)="signIn('github')"
        >
          @if (busy() === 'github') {
            <activity-indicator class="spinner-on-brand" />
          } @else {
            <text class="label on-brand">Continue with GitHub</text>
          }
        </pressable>

        <view class="divider"><text class="or">or use your AT Protocol handle</text></view>

        <text-input
          class="input"
          placeholder="you.bsky.social"
          autoCapitalize="none"
          autoCorrect="false"
          keyboardType="url"
          returnKeyType="go"
          accessibilityLabel="AT Protocol handle"
          [(value)]="handle"
          (submitEditing)="signIn('atproto')"
        />
        <pressable
          accessibilityRole="button"
          class="button secondary"
          [disabled]="busy() !== null || !handle().trim()"
          (press)="signIn('atproto')"
        >
          @if (busy() === 'atproto') {
            <activity-indicator class="spinner" />
          } @else {
            <text class="label">Continue with Bluesky</text>
          }
        </pressable>

        @if (error()) {
          <text class="error" accessibilityRole="alert">{{ error() }}</text>
        }
      </view>
    </scroll-view>
  `,
  styleUrl: './sign-in-page.css',
})
export class SignInPage {
  private readonly session = inject(Session);
  private readonly navigation = inject(NativeNavigation);

  protected readonly handle = signal('');
  protected readonly busy = signal<SignInProvider | null>(null);
  protected readonly error = signal('');

  protected async signIn(provider: SignInProvider): Promise<void> {
    if (this.busy() || (provider === 'atproto' && !this.handle().trim())) return;
    this.busy.set(provider);
    this.error.set('');
    try {
      const result = await this.session.signIn(provider, this.handle());
      // Land on the profile tab with nothing under it. A back would depend on what is under the
      // sign-in screen, and on Android the `devswhomove://auth` redirect can also arrive as a deep
      // link, so the stack is not always the one sign-in was opened from.
      if (result.status === 'signed-in') await this.navigation.reset(['/me']);
      else if (result.status === 'error') this.error.set(result.message);
    } finally {
      this.busy.set(null);
    }
  }
}
