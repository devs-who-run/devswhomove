import { Component } from '@angular/core';
import { NativeStackOutlet } from '@ng-native/router';

/**
 * A tab's own stack. A tab screen has no header bar unless a stack is under it, so each tab's
 * page is the root of one of these, and its `<native-header>` gets a bar of its own.
 */
@Component({
  imports: [NativeStackOutlet],
  selector: 'app-tab-stack',
  host: { style: 'flex: 1' },
  template: `<native-stack-outlet />`,
})
export class TabStack {}
