import { Component, inject } from '@angular/core';
import { SafeAreaProvider, SafeAreaView } from '@ng-native/components';
import { StatusBar } from '@ng-native/device';
import { FeedScreen } from './feed-screen.ts';

/**
 * Element names are lowercase, and that is load-bearing rather than style: an uppercase name such
 * as <View> matches no component's selector, and the Metro transform fails the build on it.
 */
@Component({
  imports: [FeedScreen, SafeAreaProvider, SafeAreaView],
  selector: 'app-root',
  template: `
    <safe-area-provider>
      <safe-area-view class="screen">
        <app-feed-screen />
      </safe-area-view>
    </safe-area-provider>
  `,
  styles: `
    :host {
      flex: 1;
    }
    .screen {
      flex: 1;
      background-color: var(--page);
    }
  `,
})
export class App {
  constructor() {
    // Dark status bar icons in light mode and light ones in dark mode. Unclaimed, Android keeps
    // light icons whatever the scheme.
    inject(StatusBar).set({ style: 'auto' });
  }
}
