import { Component, input } from '@angular/core';
import { Text, View } from '@ng-native/components';
import { NativeHeader } from '@ng-native/router';

/** Placeholder: replaced by the activity-form feature. */
@Component({
  imports: [NativeHeader, Text, View],
  selector: 'app-activity-form-page',
  host: { style: 'flex: 1' },
  template: `
    <native-header title="Log activity" />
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
export class ActivityFormPage {
  /** From the route, via withComponentInputBinding. */
  readonly id = input<string>();
}
