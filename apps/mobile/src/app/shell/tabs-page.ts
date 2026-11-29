import { Component } from '@angular/core';
import { NativeHeader, NativeTab, NativeTabsOutlet } from '@ng-native/router';
import {
  heroCalendarDays,
  heroHome,
  heroMap,
  heroUser,
  heroUserGroup,
} from '@ng-icons/heroicons/outline';

/** The app's five sections, as a native tab bar. Each tab keeps its own screen mounted. */
@Component({
  imports: [NativeHeader, NativeTab, NativeTabsOutlet],
  selector: 'app-tabs-page',
  host: { style: 'flex: 1' },
  template: `
    <native-header [hidden]="true" />
    <native-tabs-outlet>
      <native-tab path="feed" title="Feed" [icon]="{ svg: icons.feed }" />
      <native-tab path="explore" title="Explore" [icon]="{ svg: icons.explore }" />
      <native-tab path="events" title="Events" [icon]="{ svg: icons.events }" />
      <native-tab path="clubs" title="Clubs" [icon]="{ svg: icons.clubs }" />
      <native-tab path="me" title="Profile" [icon]="{ svg: icons.me }" />
    </native-tabs-outlet>
  `,
})
export class TabsPage {
  protected readonly icons = {
    feed: heroHome,
    explore: heroMap,
    events: heroCalendarDays,
    clubs: heroUserGroup,
    me: heroUser,
  };
}
