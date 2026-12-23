import { signal, type WritableSignal } from '@angular/core';
import { errorMessage, request } from './api';
import type { Participation } from './activity-social';
import type { Modal } from './app-dialog';
import type { Page } from './app-topbar';
import { conferenceLink } from './conference-link';
import { localDate } from './date';
import type {
  Activity,
  Club,
  ClubDetail,
  Profile,
  Sport,
  SportEvent,
  Visibility,
} from '@devs-who-move/shared-models';
import { preparePhoto } from './photo';
import { RouteImport } from './route-import';

interface DialogContext {
  viewer: () => Profile | null;
  profileHidden: () => boolean;
  page: () => Page;
  clubs: () => Club[];
  clubDetail: () => ClubDetail | null;
  participation: () => Participation;
  signedIn: () => boolean;
  saving: WritableSignal<boolean>;
  error: WritableSignal<string>;
  notice: WritableSignal<string>;
  show: () => void;
  close: () => void;
  load: () => Promise<void>;
  refreshClub: () => Promise<void>;
  navigateEvents: () => void;
  navigateToClub: (slug: string) => void;
}

export class DialogState {
  constructor(private readonly context: DialogContext) {}
  readonly modal = signal<Modal>(null);
  atprotoHandle = '';
  readonly photo = signal<Blob | null>(null);
  readonly photoPreview = signal('');
  readonly photoBusy = signal(false);
  readonly routeImport = new RouteImport();
  private photoRequest = 0;
  readonly publicDisclosure = signal(false);
  readonly editingEvent = signal<string | null>(null);
  /** The activity the activity dialog is editing; null when it logs a new one. */
  readonly editingActivity = signal<Activity | null>(null);
  /** A photo uploaded for a publish that failed, which could not be taken back off. */
  private strandedPhoto = false;
  /** The activity dialog's values as an edit opened, to send only what changed. */
  private editingActivityForm = this.emptyActivity();
  preparePhoto = preparePhoto;
  private editingClubId: string | null = null;

  activityForm = this.emptyActivity();
  eventForm = this.emptyEvent();
  clubForm = this.emptyClub();
  profileForm = {
    name: '',
    bio: '',
    location: '',
    visibility: 'private' as Visibility,
    sports: [] as Sport[],
  };

  private emptyActivity() {
    return {
      title: '',
      sport: 'Running' as Sport,
      occurredAt: localDate(new Date()),
      duration: 30,
      distance: null as number | null,
      steps: null as number | null,
      notes: '',
      visibility: 'private' as Visibility,
    };
  }

  private emptyEvent() {
    const tomorrow = new Date(Date.now() + 86400_000);
    tomorrow.setHours(9, 0, 0, 0);
    return {
      title: '',
      sport: 'Running' as Sport,
      startsAt: localDate(tomorrow),
      location: '',
      description: '',
      level: 'All levels welcome',
      capacity: 12,
      conferenceName: '',
      conferenceUrl: '',
      clubId: '',
    };
  }

  private emptyClub() {
    return { name: '', description: '', sport: '' as Sport | '' };
  }

  /** Clubs an event can be linked to: joined clubs plus the event's current club. */
  eventClubOptions(): Club[] {
    return this.context.clubs().filter((club) => club.joined || club.id === this.eventForm.clubId);
  }

  openAtprotoLogin(): void {
    this.atprotoHandle = '';
    this.modal.set('atproto-login');
    this.context.show();
  }

  beginAtprotoLogin(): void {
    const handle = this.atprotoHandle.trim();
    if (!handle || handle.length > 253) {
      this.context.error.set('Enter a valid AT Protocol handle or DID.');
      return;
    }
    window.location.assign(`/auth/atproto?${new URLSearchParams({ handle })}`);
  }

  openModal(modal: Exclude<Modal, null>): void {
    if (!this.context.signedIn()) return;
    this.context.error.set('');
    this.context.notice.set('');
    this.publicDisclosure.set(false);
    if (modal === 'activity') {
      this.strandedPhoto = false;
      this.activityForm = this.emptyActivity();
      this.editingActivity.set(null);
      if (this.context.viewer()?.provider === 'atproto') this.activityForm.visibility = 'public';
      this.removePhoto();
      this.routeImport.reset();
    }
    if (modal === 'event') {
      this.eventForm = this.emptyEvent();
      this.editingEvent.set(null);
      this.editingClubId = null;
      const club = this.context.clubDetail()?.club;
      if (this.context.page() === 'clubs' && club?.joined) this.eventForm.clubId = club.id;
    }
    if (modal === 'club') {
      if (this.context.participation() !== 'ok') {
        this.context.error.set('Make your profile public to create a club.');
        return;
      }
      this.clubForm = this.emptyClub();
    }
    if (modal === 'profile') {
      const user = this.context.viewer()!;
      this.profileForm = {
        name: user.name,
        bio: user.bio,
        location: user.location,
        visibility: user.provider === 'atproto' ? 'public' : user.visibility,
        sports: [...user.sports],
      };
    }
    this.modal.set(modal);
    this.context.show();
  }

  makeProfilePublic(): void {
    this.openModal('profile');
    if (this.modal() === 'profile') this.profileForm.visibility = 'public';
  }

  closeModal(): void {
    if (this.context.saving()) return;
    if (this.strandedPhoto) {
      // Closing leaves the photo where the profile shows it, with its Remove photo button.
      this.strandedPhoto = false;
      void this.context.load();
    }
    this.context.close();
    this.modal.set(null);
    this.photoRequest++;
    this.photoBusy.set(false);
    this.removePhoto();
    this.routeImport.reset();
  }

  async choosePhoto(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const requestId = ++this.photoRequest;
    this.context.error.set('');
    this.photoBusy.set(true);
    try {
      const photo = await this.preparePhoto(file);
      if (requestId !== this.photoRequest) return;
      this.removePhoto();
      this.photo.set(photo);
      this.photoPreview.set(URL.createObjectURL(photo));
    } catch (error) {
      if (requestId === this.photoRequest) this.context.error.set(this.message(error));
    } finally {
      if (requestId === this.photoRequest) this.photoBusy.set(false);
    }
  }

  removePhoto(): void {
    if (this.photoPreview()) URL.revokeObjectURL(this.photoPreview());
    this.photo.set(null);
    this.photoPreview.set('');
  }

  private async uploadPhoto(activityId: string, photo: Blob): Promise<void> {
    const response = await fetch(`/api/activities/${encodeURIComponent(activityId)}/photo`, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: { 'Content-Type': photo.type || 'image/jpeg' },
      body: photo,
    });
    if (!response.ok) {
      const result = (await response.json().catch(() => ({}))) as { error?: string };
      throw new Error(result.error || 'The photo upload failed.');
    }
  }

  toggleSport(sport: Sport): void {
    this.profileForm.sports = this.profileForm.sports.includes(sport)
      ? this.profileForm.sports.filter((item) => item !== sport)
      : [...this.profileForm.sports, sport];
  }

  async save(): Promise<void> {
    if (this.context.saving()) return;
    if (
      this.context.viewer()?.provider === 'atproto' &&
      this.modal() !== 'club' &&
      !this.publicDisclosure()
    ) {
      this.context.error.set('Confirm that this will be publicly visible before saving.');
      return;
    }
    this.context.saving.set(true);
    this.context.error.set('');
    try {
      const editingActivity = this.editingActivity();
      if (this.modal() === 'activity' && editingActivity) {
        await this.updateActivity(editingActivity);
      } else if (this.modal() === 'activity') {
        const { steps, ...activityForm } = this.activityForm;
        const { id } = await this.api<{ id: string }>('/api/activities', 'POST', {
          ...activityForm,
          ...(activityForm.sport === 'Walking' && steps != null ? { steps } : {}),
          occurredAt: new Date(this.activityForm.occurredAt).toISOString(),
        });
        const photo = this.photo();
        const failures: string[] = [];
        if (photo) {
          try {
            await this.uploadPhoto(id, photo);
          } catch (error) {
            failures.push(`the photo didn’t upload: ${this.message(error)}`);
          }
        }
        const segments =
          this.context.viewer()?.provider === 'atproto' ? null : this.routeImport.segments();
        if (segments?.length) {
          try {
            await this.api(`/api/activities/${encodeURIComponent(id)}/route`, 'PUT', {
              segments,
              visibility: this.routeImport.visibility(),
            });
          } catch (error) {
            failures.push(`the route didn’t save: ${this.message(error)}`);
          }
        }
        this.context.notice.set(
          failures.length
            ? `Activity logged, but ${failures.join(' and ')}`
            : 'Activity logged. Every little move counts.',
        );
      } else if (this.modal() === 'event') {
        const conferenceName = this.eventForm.conferenceName.trim();
        const conferenceUrl = this.eventForm.conferenceUrl.trim();
        if (conferenceName.length > 100)
          throw new Error('Conference name must be at most 100 characters.');
        if (conferenceUrl && !conferenceName)
          throw new Error('Add a conference name for the conference URL.');
        if (conferenceUrl && !conferenceLink(conferenceUrl))
          throw new Error('Conference URL must be a safe HTTPS URL without credentials.');
        const editing = this.editingEvent();
        const { clubId, ...event } = this.eventForm;
        await this.api(
          editing ? `/api/events/${encodeURIComponent(editing)}` : '/api/events',
          editing ? 'PATCH' : 'POST',
          {
            ...event,
            ...(!editing || (clubId || null) !== this.editingClubId
              ? { clubId: clubId || null }
              : {}),
            conferenceName: conferenceName || null,
            conferenceUrl: conferenceUrl || null,
            startsAt: new Date(this.eventForm.startsAt).toISOString(),
          },
        );
        this.context.notice.set(
          editing
            ? 'Event updated. Everyone going will see the latest details.'
            : 'Event created. You are on the list as host.',
        );
        if (this.context.page() !== 'clubs') this.context.navigateEvents();
      } else if (this.modal() === 'club') {
        const { club } = await this.api<{ club: Club }>('/api/clubs', 'POST', {
          ...this.clubForm,
          sport: this.clubForm.sport || null,
        });
        this.context.notice.set(`${club.name} is ready. Invite your people.`);
        this.context.navigateToClub(club.slug);
      } else {
        await this.api('/api/me', 'PATCH', this.profileForm);
        this.context.notice.set('Profile updated. Your privacy, your call.');
      }
      await this.context.load();
      await this.context.refreshClub();
      this.context.saving.set(false);
      this.closeModal();
    } catch (error) {
      this.context.error.set(this.message(error));
    } finally {
      this.context.saving.set(false);
    }
  }

  /** Open the activity dialog filled in with an activity of the viewer's, to change it. */
  editActivity(activity: Activity): void {
    this.openModal('activity');
    if (this.modal() !== 'activity') return;
    this.editingActivity.set(activity);
    this.activityForm = this.editingActivityForm = {
      title: activity.title,
      sport: activity.sport,
      occurredAt: localDate(new Date(activity.occurredAt)),
      duration: activity.duration,
      distance: activity.distance,
      steps: activity.steps ?? null,
      notes: activity.notes,
      visibility: activity.visibility,
    };
    this.activityForm = { ...this.editingActivityForm };
  }

  /**
   * Save the activity dialog's changes, then the photo if one was chosen. Only the fields changed
   * here are sent, so an unchanged time keeps its exact instant and an unchanged visibility never
   * overwrites one changed elsewhere since the dialog opened.
   */
  private async updateActivity(activity: Activity): Promise<void> {
    const form = this.activityForm;
    const opened = this.editingActivityForm;
    const changes: Record<string, unknown> = {};
    if (form.title !== opened.title) changes['title'] = form.title;
    if (form.sport !== opened.sport) changes['sport'] = form.sport;
    if (form.occurredAt !== opened.occurredAt)
      changes['occurredAt'] = new Date(form.occurredAt).toISOString();
    if (form.duration !== opened.duration) changes['duration'] = form.duration;
    if (form.distance !== opened.distance) changes['distance'] = form.distance;
    if (form.notes !== opened.notes) changes['notes'] = form.notes;
    if (form.sport !== opened.sport || form.steps !== opened.steps)
      changes['steps'] = form.sport === 'Walking' ? form.steps : null;
    const publishing = form.visibility === 'public' && opened.visibility !== 'public';
    if (form.visibility !== opened.visibility) changes['visibility'] = form.visibility;
    if (
      publishing &&
      !window.confirm(
        this.context.profileHidden()
          ? 'Make this activity public? Your profile is private, so it stays hidden until you make your profile public.'
          : 'Make this activity public? It will appear in the community feed.',
      )
    )
      throw new Error('Nothing was saved. Set the activity back to private, or confirm to share it.');

    const photo = this.photo();
    // A new photo goes up before the activity is published, so it is never public half-saved.
    const photoPath = `/api/activities/${encodeURIComponent(activity.id)}/photo`;
    // A photo left behind by a failed publish that could not be taken back, and since removed
    // here: it goes before anything else, above all before a publish.
    if (this.strandedPhoto && !photo) {
      await this.api(photoPath, 'DELETE');
      this.strandedPhoto = false;
    }
    const staged = !!photo && publishing;
    if (staged) await this.uploadPhoto(activity.id, photo);
    if (Object.keys(changes).length) {
      try {
        await this.api(`/api/activities/${encodeURIComponent(activity.id)}`, 'PATCH', changes);
      } catch (error) {
        // The photo went up only to be published with the activity: take it back off, so it is
        // not left on the activity for a later publish the owner did not approve. The dialog keeps
        // it, so saving again uploads it again.
        if (staged) {
          try {
            await this.api(photoPath, 'DELETE');
          } catch {
            this.strandedPhoto = true;
            throw new Error(`Nothing was saved, and the photo uploaded for it couldn’t be taken back off, so it is still on this activity. Remove it before you make the activity public.`);
          }
        }
        throw error;
      }
    }
    this.strandedPhoto = false;
    if (photo && !publishing) {
      try {
        await this.uploadPhoto(activity.id, photo);
      } catch (error) {
        this.context.notice.set(`Activity updated, but the photo didn’t upload: ${this.message(error)}`);
        return;
      }
    }
    this.context.notice.set('Activity updated.');
  }

  editEvent(event: SportEvent): void {
    this.openModal('event');
    if (this.modal() !== 'event') return;
    this.editingEvent.set(event.id);
    this.eventForm = {
      title: event.title,
      sport: event.sport,
      startsAt: localDate(new Date(event.startsAt)),
      location: event.location,
      description: event.description,
      level: event.level,
      capacity: event.capacity,
      conferenceName: event.conferenceName ?? '',
      conferenceUrl: event.conferenceUrl ?? '',
      clubId: event.clubId ?? '',
    };
    this.editingClubId = event.clubId ?? null;
  }

  private api<T>(path: string, method = 'GET', data?: unknown): Promise<T> {
    return request<T>(path, method, data);
  }

  private message(error: unknown): string {
    return errorMessage(error);
  }
}
