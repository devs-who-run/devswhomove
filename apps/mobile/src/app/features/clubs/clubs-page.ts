import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormField, form, maxLength, required, submit } from '@angular/forms/signals';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  Text,
  TextInput,
  View,
  VirtualList,
  VirtualListRow,
} from '@ng-native/components';
import { NativeHeader, NativeHeaderItem, NativeNavigation, injectPageFocused } from '@ng-native/router';
import { SPORTS, type Club, type Sport } from '@devs-who-move/shared-models';
import { Api, errorMessage } from '../../core/api.ts';
import { Session } from '../../core/session.ts';
import { clubMeta, clubPath } from './club-format.ts';

interface ClubFormModel {
  name: string;
  description: string;
  sport: Sport | '';
}

const emptyClub = (): ClubFormModel => ({ name: '', description: '', sport: '' });

/** The 'clubs' tab: open clubs, biggest first, and starting one of your own. */
@Component({
  imports: [
    ActivityIndicator,
    FormField,
    NativeHeader,
    NativeHeaderItem,
    Pressable,
    RefreshControl,
    Text,
    TextInput,
    View,
    VirtualList,
    VirtualListRow,
  ],
  selector: 'app-clubs-page',
  host: { style: 'flex: 1' },
  template: `
    <native-header title="Clubs">
      @if (session.signedIn()) {
        <native-header-item type="right">
          <pressable
            accessibilityRole="button"
            accessibilityLabel="New club"
            class="header-button"
            (press)="toggleCreate()"
          >
            <text class="header-label">{{ creating() ? 'Close' : 'New' }}</text>
          </pressable>
        </native-header-item>
      }
    </native-header>
    <view class="screen">
      @if (clubs() === null && !error()) {
        <activity-indicator class="spinner" />
      } @else if (clubs() === null) {
        <view class="empty">
          <text class="empty-title">{{ error() }}</text>
          <pressable accessibilityRole="button" class="button" (press)="load()">
            <text class="button-label">Try again</text>
          </pressable>
        </view>
      } @else {
        <virtual-list
          #list
          class="list"
          keyboardShouldPersistTaps="handled"
          [items]="clubs()!"
          [keyExtractor]="bySlug"
          [estimatedItemHeight]="170"
          [contentPadding]="16"
          [rowGap]="12"
        >
          <refresh-control [refreshing]="refreshing()" (refresh)="refresh()" />
          <view listHeader class="intro">
            <text class="heading">Find your club</text>
            <text class="lede">Open clubs for developers who move. Join one, or start your own.</text>
            @if (privateProfile()) {
              <view class="callout">
                <text class="callout-title">Clubs are public.</text>
                <text class="callout-body">Make your profile public in Settings to join or start a club.</text>
              </view>
            }
            @if (creating()) {
              <view class="create">
                <text class="create-title">Start a club</text>
                <text class="field-label">Name</text>
                <text-input
                  class="input"
                  placeholder="Angular devs who run"
                  accessibilityLabel="Club name"
                  [formField]="f.name"
                />
                @if (f.name().touched() && f.name().errors()[0]; as problem) {
                  <text class="field-error">{{ problem.message }}</text>
                }
                <text class="field-label">Description (optional)</text>
                <text-input
                  class="input multiline"
                  multiline
                  placeholder="Who it is for, and when you usually move."
                  accessibilityLabel="Club description"
                  [formField]="f.description"
                />
                @if (f.description().touched() && f.description().errors()[0]; as problem) {
                  <text class="field-error">{{ problem.message }}</text>
                }
                <text class="field-label">Sport</text>
                <view class="chips">
                  <pressable
                    accessibilityRole="radio"
                    class="chip"
                    [class.chip-on]="model().sport === ''"
                    [accessibilityState]="{ checked: model().sport === '' }"
                    (press)="setSport('')"
                  >
                    <text class="chip-label" [class.chip-label-on]="model().sport === ''">All sports</text>
                  </pressable>
                  @for (sport of sports; track sport) {
                    <pressable
                      accessibilityRole="radio"
                      class="chip"
                      [class.chip-on]="model().sport === sport"
                      [accessibilityState]="{ checked: model().sport === sport }"
                      (press)="setSport(sport)"
                    >
                      <text class="chip-label" [class.chip-label-on]="model().sport === sport">{{ sport }}</text>
                    </pressable>
                  }
                </view>
                <pressable
                  accessibilityRole="button"
                  class="button wide"
                  [disabled]="f().submitting()"
                  (press)="createClub()"
                >
                  <text class="button-label">{{ f().submitting() ? 'Creating…' : 'Create club' }}</text>
                </pressable>
              </view>
            }
            @if (error()) {
              <text class="error" accessibilityRole="alert">{{ error() }}</text>
            }
            @if (clubs()!.length === 0) {
              <view class="empty">
                <text class="empty-title">No clubs yet.</text>
                <text class="empty-body">Start the first one, like “Angular devs who run”.</text>
              </view>
            }
          </view>
          @for (row of list.window(); track row.slot) {
            @let club = row.item;
            <view [virtualListRow]="row">
              <pressable
                class="card"
                accessibilityRole="button"
                [accessibilityLabel]="club.name"
                (press)="open(club)"
              >
                <text class="meta">{{ meta(club) }}</text>
                <text class="name">{{ club.name }}</text>
                @if (club.description) {
                  <text class="description" [numberOfLines]="3">{{ club.description }}</text>
                }
                @if (club.owned) {
                  <text class="owned">Your club</text>
                } @else {
                  <pressable
                    accessibilityRole="button"
                    class="action"
                    [class.primary]="!club.joined"
                    [class.outline]="club.joined"
                    [disabled]="busy() === club.slug"
                    (press)="toggleMembership(club)"
                  >
                    <text class="action-label" [class.on-brand]="!club.joined">
                      {{ club.joined ? 'Joined · Leave' : 'Join club' }}
                    </text>
                  </pressable>
                }
              </pressable>
            </view>
          }
        </virtual-list>
      }
    </view>
  `,
  styleUrl: './clubs-page.css',
})
export class ClubsPage {
  private readonly api = inject(Api);
  private readonly navigation = inject(NativeNavigation);
  protected readonly session = inject(Session);
  private readonly focused = injectPageFocused();

  protected readonly sports = SPORTS;
  protected readonly clubs = signal<Club[] | null>(null);
  protected readonly error = signal('');
  protected readonly refreshing = signal(false);
  protected readonly busy = signal<string | null>(null);
  protected readonly creating = signal(false);
  protected readonly privateProfile = computed(() => this.session.viewer()?.visibility === 'private');

  protected readonly model = signal<ClubFormModel>(emptyClub());
  protected readonly f = form(this.model, (p) => {
    required(p.name, { message: 'Give the club a name.' });
    maxLength(p.name, 60, { message: 'Club name must be at most 60 characters.' });
    maxLength(p.description, 300, { message: 'Description must be at most 300 characters.' });
  });

  /** Bumped by every load and membership change; a list response from an older one is dropped. */
  private generation = 0;

  protected readonly bySlug = (club: Club) => club.slug;
  protected readonly meta = clubMeta;

  constructor() {
    effect(() => {
      if (!this.session.ready() || !this.focused()) return;
      this.session.token();
      untracked(() => void this.load());
    });
  }

  async load(): Promise<void> {
    const generation = ++this.generation;
    try {
      const { clubs } = await this.api.get<{ clubs: Club[] }>('/api/clubs');
      if (generation !== this.generation) return;
      this.clubs.set(clubs);
      this.error.set('');
    } catch (error) {
      if (generation === this.generation) this.error.set(errorMessage(error));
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

  protected open(club: Club): void {
    void this.navigation.push(['/clubs', club.slug]);
  }

  protected toggleCreate(): void {
    if (!this.creating() && this.privateProfile()) {
      this.error.set('Make your profile public to create a club.');
      return;
    }
    this.error.set('');
    this.model.set(emptyClub());
    this.f().reset();
    this.creating.update((open) => !open);
  }

  protected setSport(sport: Sport | ''): void {
    this.model.update((value) => ({ ...value, sport }));
  }

  protected async createClub(): Promise<void> {
    this.error.set('');
    await submit(this.f, async () => {
      const value = this.model();
      try {
        const { club } = await this.api.post<{ club: Club }>('/api/clubs', {
          name: value.name.trim(),
          description: value.description.trim(),
          sport: value.sport || null,
        });
        this.creating.set(false);
        this.model.set(emptyClub());
        void this.load();
        void this.navigation.push(['/clubs', club.slug]);
      } catch (error) {
        this.error.set(errorMessage(error));
      }
      return undefined;
    });
  }

  protected async toggleMembership(club: Club): Promise<void> {
    if (!this.session.signedIn()) {
      void this.navigation.push(['/sign-in']);
      return;
    }
    if (!club.joined && this.privateProfile()) {
      this.error.set('Make your profile public to join clubs.');
      return;
    }
    if (this.busy()) return;
    this.busy.set(club.slug);
    this.error.set('');
    try {
      const { club: updated } = await this.api.post<{ club: Club }>(clubPath(club.slug, '/membership'), {
        join: !club.joined,
      });
      // A list fetched before this change would put the old membership back.
      this.generation++;
      this.clubs.update((clubs) => clubs?.map((item) => (item.slug === club.slug ? updated : item)) ?? null);
    } catch (error) {
      this.error.set(errorMessage(error));
    } finally {
      this.busy.set(null);
    }
  }
}
