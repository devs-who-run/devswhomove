import { Component, input } from '@angular/core';
import { Text, View } from '@ng-native/components';
import { NativeHeader } from '@ng-native/router';

/** Placeholder: replaced by the events feature. */
@Component({
  imports: [NativeHeader, Text, View],
  selector: 'app-event-detail-page',
  host: { style: 'flex: 1' },
  template: `
    <native-header title="Event" />
    <view class="screen"><text class="soon">Coming soon</text></view>
  `,
  styles: `
    .screen {
      flex: 1;
      align-items: center;
      justify-content: center;
      background-color: var(--page);
    }
    .soon {
      color: var(--muted);
    }
  `,
})
export class EventDetailPage {
  /** From the route, via withComponentInputBinding. */
  readonly id = input.required<string>();
}
