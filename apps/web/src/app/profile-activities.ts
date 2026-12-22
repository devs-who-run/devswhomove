import { ActivityRoute } from './activity-route';
import { DatePipe, DecimalPipe } from '@angular/common';
import { Component, input, output } from '@angular/core';
import { ActivityActions } from './activity-actions';
import { Icon } from './icon';
import type { Activity, Profile } from '@devs-who-move/shared-models';

@Component({
  selector: 'app-profile-activities',
  imports: [ActivityRoute, DatePipe, DecimalPipe, Icon],
  templateUrl: './profile-activities.html',
  styleUrls: ['./page-layout.css', './profile-activities.css'],
})
export class ProfileActivities {
  readonly actions = input.required<ActivityActions>();
  readonly activities = input.required<Activity[]>();
  readonly totalActivities = input.required<Activity[]>();
  readonly profile = input.required<Profile>();
  readonly viewer = input<Profile | null>(null);
  readonly remote = input(false);
  readonly saving = input(false);
  readonly logActivity = output<void>();
  /** An activity of the viewer's to change, in the activity dialog. */
  readonly editActivity = output<Activity>();
}
