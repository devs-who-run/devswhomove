import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import {
  ActivityIndicator,
  Image,
  Pressable,
  RefreshControl,
  ScrollView,
  Text,
  TextInput,
  View,
} from '@ng-native/components';
import { Dialogs } from '@ng-native/device';
import { NativeHeader, NativeNavigation, injectPageFocused } from '@ng-native/router';
import type { Activity, ActivityComment } from '@devs-who-move/shared-models';
import { Api, errorMessage } from '../../core/api.ts';
import { formatDistance, formatDuration } from '../../core/format.ts';
import { Session } from '../../core/session.ts';
import {
  formatRate,
  formatWhen,
  initials,
  plural,
  profileKey,
} from '../feed/activity-format.ts';

const IMPORT_LABELS: Record<string, string> = {
  strava: 'Strava',
  garmin: 'Garmin',
  'apple-health': 'Apple Health',
  file: 'a file',
};

/** One activity in full: its photo, numbers, kudos and comments, and the owner's edit and delete. */
@Component({
  imports: [
    ActivityIndicator,
    Image,
    NativeHeader,
    Pressable,
    RefreshControl,
    ScrollView,
    Text,
    TextInput,
    View,
  ],
  selector: 'app-activity-detail-page',
  template: `
    <native-header [title]="activity()?.title ?? 'Activity'" />
    <scroll-view class="screen" keyboardShouldPersistTaps="handled">
      <refresh-control [refreshing]="refreshing()" (refresh)="refresh()" />
      @if (activity(); as a) {
        <view class="body">
          <pressable
            class="person"
            accessibilityRole="link"
            [accessibilityLabel]="'Profile of ' + a.name"
            (press)="openProfile(a)"
          >
            @if (a.avatar) {
              <image class="avatar" [source]="{ uri: a.avatar }" accessibilityIgnoresInvertColors />
            } @else {
              <view class="avatar"><text class="initials">{{ initialsOf(a.name) }}</text></view>
            }
            <view class="names">
              <text class="name">{{ a.name }}</text>
              <text class="muted">&#64;{{ a.username }} · {{ when() }}</text>
            </view>
            <text class="sport">{{ a.sport }}</text>
          </pressable>

          <text class="title" accessibilityRole="header">{{ a.title }}</text>
          @if (a.notes) {
            <text class="notes">{{ a.notes }}</text>
          }
          @if (photo(); as photo) {
            <image
              class="photo"
              resizeMode="cover"
              [source]="photo"
              [accessibilityLabel]="'Photo from ' + a.title"
            />
          }

          <view class="metrics">
            @if (a.distance !== null) {
              <view class="metric">
                <text class="metric-label">Distance</text>
                <text class="metric-value">{{ distance() }}</text>
              </view>
            }
            <view class="metric">
              <text class="metric-label">Moving time</text>
              <text class="metric-value">{{ duration() }}</text>
            </view>
            @if (rate(); as rate) {
              <view class="metric">
                <text class="metric-label">{{ a.sport === 'Cycling' ? 'Avg. speed' : 'Avg. pace' }}</text>
                <text class="metric-value">{{ rate }}</text>
              </view>
            }
          </view>

          <view class="tags">
            <text class="muted">{{ a.visibility === 'private' ? 'Only you' : 'Public activity' }}</text>
            @if (a.source === 'agent') {
              <text class="muted">· Logged by an agent</text>
            }
            @if (importLabel(); as label) {
              <text class="muted">· Imported from {{ label }}</text>
            }
          </view>

          @if (own()) {
            <view class="actions">
              <pressable accessibilityRole="button" class="button secondary" (press)="edit()">
                <text class="label">Edit</text>
              </pressable>
              <pressable
                accessibilityRole="button"
                class="button danger"
                [disabled]="busy()"
                (press)="remove()"
              >
                <text class="label danger-label">Delete</text>
              </pressable>
            </view>
          }

          @if (error()) {
            <text class="error" accessibilityRole="alert">{{ error() }}</text>
          }

          @if (a.visibility === 'public') {
            <pressable
              class="kudos"
              [class.active]="kudoed()"
              accessibilityRole="button"
              [accessibilityLabel]="kudoed() ? 'Remove kudos' : 'Give kudos'"
              [accessibilityState]="{ selected: kudoed(), disabled: own() || busy() }"
              [disabled]="own() || busy()"
              (press)="toggleKudos()"
            >
              <text class="kudos-label" [class.active-label]="kudoed()">
                {{ kudos() }} kudos{{ own() ? '' : kudoed() ? ' · given' : ' · give kudos' }}
              </text>
            </pressable>

            <view class="comments">
              <text class="section-title" accessibilityRole="header">
                {{ plural(comments()?.length ?? a.comments ?? 0, 'comment') }}
              </text>
              @if (comments(); as list) {
                @for (comment of list; track comment.id) {
                  <view class="comment">
                    <view class="comment-head">
                      <text
                        pressable
                        class="comment-author"
                        accessibilityRole="link"
                        (press)="openAuthor(comment)"
                        >{{ comment.author.name }}</text
                      >
                      <text class="muted small">{{ whenOf(comment.createdAt) }}</text>
                    </view>
                    <text class="comment-body">{{ comment.body }}</text>
                    @if (comment.canDelete) {
                      <text
                        pressable
                        class="delete-comment"
                        accessibilityRole="button"
                        [accessibilityLabel]="'Delete comment: ' + comment.body"
                        (press)="removeComment(comment)"
                        >Delete</text
                      >
                    }
                  </view>
                } @empty {
                  <text class="muted">No comments yet. Say something encouraging.</text>
                }
              } @else if (commentsError()) {
                <text class="error" accessibilityRole="alert">{{ commentsError() }}</text>
                <pressable
                  accessibilityRole="button"
                  class="button secondary"
                  accessibilityLabel="Load comments again"
                  (press)="retryComments()"
                >
                  <text class="label">Try again</text>
                </pressable>
              } @else {
                <activity-indicator class="spinner" accessibilityLabel="Loading comments" />
              }

              @if (session.signedIn()) {
                <view class="comment-form">
                  <text-input
                    class="input"
                    placeholder="Cheer them on…"
                    accessibilityLabel="Add a comment"
                    maxLength="500"
                    multiline
                    [(value)]="draft"
                  />
                  <pressable
                    accessibilityRole="button"
                    class="button primary"
                    [disabled]="busy() || !draft().trim()"
                    (press)="addComment()"
                  >
                    <text class="label on-brand">Post</text>
                  </pressable>
                </view>
              } @else {
                <pressable accessibilityRole="button" class="button secondary" (press)="signIn()">
                  <text class="label">Sign in to give kudos and comment</text>
                </pressable>
              }
            </view>
          }
        </view>
      } @else if (loadError()) {
        <view class="empty">
          <text class="empty-title">This activity did not load</text>
          <text class="muted center" accessibilityRole="alert">{{ loadError() }}</text>
          <pressable accessibilityRole="button" class="button primary" (press)="load()">
            <text class="label on-brand">Try again</text>
          </pressable>
        </view>
      } @else {
        <activity-indicator class="spinner" accessibilityLabel="Loading activity" />
      }
    </scroll-view>
  `,
  styleUrl: './activity-detail-page.css',
})
export class ActivityDetailPage {
  /** From the route, via withComponentInputBinding. */
  readonly id = input.required<string>();

  protected readonly session = inject(Session);
  private readonly api = inject(Api);
  private readonly navigation = inject(NativeNavigation);
  private readonly dialogs = inject(Dialogs);
  private readonly focused = injectPageFocused();

  protected readonly activity = signal<Activity | null>(null);
  /** Null while loading, and when the comments did not load (`commentsError` says why). */
  protected readonly comments = signal<ActivityComment[] | null>(null);
  protected readonly commentsError = signal('');
  protected readonly loadError = signal('');
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly refreshing = signal(false);
  protected readonly kudos = signal(0);
  protected readonly kudoed = signal(false);
  protected readonly draft = signal('');
  private request = 0;
  /** Bumped by every acknowledged kudos change, so an older load cannot overwrite it. */
  private kudosVersion = 0;

  protected readonly plural = plural;
  protected readonly initialsOf = initials;
  protected readonly whenOf = formatWhen;
  protected readonly own = computed(
    () => !!this.activity() && this.activity()!.userId === this.session.viewer()?.id,
  );
  protected readonly when = computed(() => formatWhen(this.activity()?.occurredAt ?? ''));
  protected readonly duration = computed(() => formatDuration(this.activity()?.duration ?? 0));
  protected readonly distance = computed(() => formatDistance(this.activity()?.distance ?? 0));
  protected readonly rate = computed(() => {
    const activity = this.activity();
    return activity ? formatRate(activity) : null;
  });
  protected readonly importLabel = computed(() => {
    const source = this.activity()?.importSource;
    return source ? IMPORT_LABELS[source] : '';
  });
  /** The photo, with the bearer token so the owner sees a private activity's photo too. */
  protected readonly photo = computed(() => {
    const activity = this.activity();
    if (!activity?.photo) return null;
    const token = this.session.token();
    return {
      uri: this.api.url(activity.photo),
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    };
  });

  constructor() {
    effect(() => {
      this.id();
      this.session.token();
      untracked(() => void this.load());
    });
    // Coming back from Edit (or anywhere stacked on top), show what changed there.
    let wasFocused = true;
    effect(() => {
      const focused = this.focused();
      if (focused && !wasFocused && untracked(this.activity)) void this.load();
      wasFocused = focused;
    });
  }

  private path(suffix = ''): string {
    return `/api/activities/${encodeURIComponent(this.id())}${suffix}`;
  }

  async load(): Promise<void> {
    const request = ++this.request;
    const kudosVersion = this.kudosVersion;
    this.loadError.set('');
    try {
      const [{ activity }, comments] = await Promise.all([
        this.api.get<{ activity: Activity }>(this.path()),
        this.api
          .get<{ comments: ActivityComment[] }>(this.path('/comments'))
          .then((result) => ({ ok: true as const, list: result.comments }))
          .catch((error: unknown) => ({ ok: false as const, error: errorMessage(error) })),
      ]);
      if (request !== this.request) return;
      this.activity.set(activity);
      // A kudos change acknowledged while this was loading is newer than this snapshot.
      if (kudosVersion === this.kudosVersion) {
        this.kudos.set(activity.kudos ?? 0);
        this.kudoed.set(!!activity.kudoed);
      }
      if (comments.ok) {
        this.comments.set(comments.list);
        this.commentsError.set('');
      } else {
        this.comments.set(null);
        this.commentsError.set(comments.error);
      }
    } catch (error) {
      if (request === this.request) {
        this.activity.set(null);
        this.loadError.set(errorMessage(error));
      }
    }
  }

  private async reloadComments(): Promise<void> {
    const { comments } = await this.api.get<{ comments: ActivityComment[] }>(
      this.path('/comments'),
    );
    this.comments.set(comments);
    this.commentsError.set('');
  }

  protected async retryComments(): Promise<void> {
    this.commentsError.set('');
    try {
      await this.reloadComments();
    } catch (error) {
      this.commentsError.set(errorMessage(error));
    }
  }

  protected async refresh(): Promise<void> {
    this.refreshing.set(true);
    try {
      await this.load();
    } finally {
      this.refreshing.set(false);
    }
  }

  protected async toggleKudos(): Promise<void> {
    if (this.own()) return;
    if (!this.session.signedIn()) {
      this.error.set('Sign in to give kudos and comment.');
      return;
    }
    await this.run(async () => {
      const result = await this.api.post<{ kudos: number; kudoed: boolean }>(this.path('/kudos'), {
        kudos: !this.kudoed(),
      });
      this.kudosVersion++;
      this.kudos.set(result.kudos);
      this.kudoed.set(result.kudoed);
    });
  }

  protected async addComment(): Promise<void> {
    const typed = this.draft();
    const body = typed.trim();
    if (!body) return;
    await this.run(async () => {
      const { comment } = await this.api.post<{ comment: ActivityComment }>(
        this.path('/comments'),
        { body },
      );
      // Not into a list that failed to load: the reload below brings the real one.
      this.comments.update((comments) => (comments ? [...comments, comment] : comments));
      // Keep anything typed while this one was posting.
      if (this.draft() === typed) this.draft.set('');
      await this.reloadComments().catch(() => undefined);
    });
  }

  protected async removeComment(comment: ActivityComment): Promise<void> {
    const sure = await this.dialogs.confirm('Delete this comment?', {
      confirm: 'Delete',
      destructive: true,
    });
    if (!sure) return;
    await this.run(async () => {
      await this.api.delete(this.path(`/comments/${encodeURIComponent(comment.id)}`));
      this.comments.update((comments) => comments?.filter((item) => item.id !== comment.id) ?? null);
    });
  }

  protected edit(): void {
    void this.navigation.push(['/activities', this.id(), 'edit']);
  }

  protected async remove(): Promise<void> {
    const activity = this.activity();
    if (!activity) return;
    const sure = await this.dialogs.confirm(`Delete "${activity.title}"?`, {
      message: 'This cannot be undone.',
      confirm: 'Delete',
      destructive: true,
    });
    if (!sure) return;
    let deleted = false;
    await this.run(async () => {
      await this.api.delete(this.path());
      deleted = true;
    });
    if (deleted) this.navigation.back();
  }

  protected openProfile(activity: Activity): void {
    void this.navigation.push(['/profile', profileKey(activity)]);
  }

  protected openAuthor(comment: ActivityComment): void {
    void this.navigation.push(['/profile', profileKey(comment.author)]);
  }

  protected signIn(): void {
    void this.navigation.push('/sign-in');
  }

  private async run(work: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await work();
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }
}
