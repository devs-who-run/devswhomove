import type { Routes } from '@angular/router';
import { ActivityDetailPage } from './features/activity/activity-detail-page.ts';
import { ActivityFormPage } from './features/activity-form/activity-form-page.ts';
import { ClubDetailPage } from './features/clubs/club-detail-page.ts';
import { ClubsPage } from './features/clubs/clubs-page.ts';
import { EventDetailPage } from './features/events/event-detail-page.ts';
import { EventFormPage } from './features/events/event-form-page.ts';
import { EventsPage } from './features/events/events-page.ts';
import { ExplorePage } from './features/explore/explore-page.ts';
import { FeedPage } from './features/feed/feed-page.ts';
import { ProfilePage } from './features/profile/profile-page.ts';
import { SettingsPage } from './features/settings/settings-page.ts';
import { SignInPage } from './shell/sign-in-page.ts';
import { TabStack } from './shell/tab-stack.ts';
import { TabsPage } from './shell/tabs-page.ts';

/**
 * The tabs are the root of one native stack; everything else is pushed over them, so the paths
 * here are the app's deep links too (`devswhomove://activities/123`).
 */
export const routes: Routes = [
  {
    path: '',
    component: TabsPage,
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'feed' },
      { path: 'feed', component: TabStack, children: [{ path: '', component: FeedPage }] },
      { path: 'explore', component: TabStack, children: [{ path: '', component: ExplorePage }] },
      { path: 'events', component: TabStack, children: [{ path: '', component: EventsPage }] },
      { path: 'clubs', component: TabStack, children: [{ path: '', component: ClubsPage }] },
      { path: 'me', component: TabStack, children: [{ path: '', component: ProfilePage }] },
    ],
  },
  { path: 'sign-in', component: SignInPage },
  { path: 'settings', component: SettingsPage },
  { path: 'activities/new', component: ActivityFormPage },
  { path: 'activities/:id/edit', component: ActivityFormPage },
  { path: 'activities/:id', component: ActivityDetailPage },
  { path: 'profile/:username', component: ProfilePage },
  { path: 'clubs/:slug', component: ClubDetailPage },
  { path: 'events/new', component: EventFormPage },
  { path: 'events/:id', component: EventDetailPage },
  { path: '**', redirectTo: 'feed' },
];
