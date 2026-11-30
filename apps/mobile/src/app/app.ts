import { Component, effect, inject, untracked } from '@angular/core';
import { SafeAreaProvider } from '@ng-native/components';
import { StatusBar } from '@ng-native/device';
import { NativeStackOutlet } from '@ng-native/router';
import { Session } from './core/session.ts';
import { HealthSync } from './features/health/health-sync.ts';

/**
 * Element names are lowercase, and that is load-bearing rather than style: an uppercase name such
 * as <View> matches no component's selector, and the Metro transform fails the build on it.
 */
@Component({
  imports: [NativeStackOutlet, SafeAreaProvider],
  selector: 'app-root',
  host: { style: 'flex: 1' },
  template: `
    <safe-area-provider>
      <native-stack-outlet />
    </safe-area-provider>
  `,
})
export class App {
  private readonly session = inject(Session);
  private readonly health = inject(HealthSync);
  /** The account Health Connect was last synced for at launch, so each sign-in syncs once. */
  private healthSyncedFor: string | null = null;

  constructor() {
    // Dark status bar icons in light mode and light ones in dark mode. Unclaimed, Android keeps
    // light icons whatever the scheme.
    inject(StatusBar).set({ style: 'auto' });

    // Once the stored token is read back, load who it belongs to.
    effect(() => {
      if (this.session.ready()) untracked(() => void this.session.refresh());
    });

    // Once someone is signed in, bring in new workouts from Health Connect if they turned it on.
    effect(() => {
      const viewer = this.session.viewer();
      // Signed out: the next sign-in, even by the same account, syncs again.
      if (!viewer) {
        this.healthSyncedFor = null;
        return;
      }
      // The same sign-in, with its profile updated: already synced.
      if (viewer.id === this.healthSyncedFor) return;
      this.healthSyncedFor = viewer.id;
      untracked(() => void this.health.syncIfEnabled());
    });
  }
}
