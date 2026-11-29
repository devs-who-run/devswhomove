import { Component, computed, inject, signal } from '@angular/core';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from '@ng-native/components';
import { Browser } from '@ng-native/expo/browser';
import { Location } from '@ng-native/expo/location';
import { NgIcon } from '@ng-native/icons';
import { NativeHeader, NativeNavigation } from '@ng-native/router';
import type {
  ExploreResult,
  MappedRoutesResult,
  NearbyRoute,
  Sport,
} from '@devs-who-move/shared-models';
import { Api, errorMessage } from '../../core/api.ts';
import { formatDistance, formatDuration } from '../../core/format.ts';
import {
  DEFAULT_RADIUS,
  EXPLORE_RADII,
  away,
  coarse,
  dateTile,
  dayAndTime,
  pace,
  routeKind,
  routeSvg,
  shortDate,
  sportSvg,
} from './explore-format.ts';
import { SportChips } from './sport-chips.ts';

/** Sports that OpenStreetMap route types cover. */
const MAPPED_SPORTS: readonly (Sport | 'All')[] = ['All', 'Running', 'Walking', 'Cycling'];

const OSM_COPYRIGHT = 'https://www.openstreetmap.org/copyright';

interface Point {
  lat: number;
  lng: number;
}

/**
 * Public routes near you, upcoming events, and people by place name: the web app's Explore page.
 *
 * The device position is asked for when the tab opens, rounded to about 1 km and never stored.
 * Without it the Worker falls back to Cloudflare's approximate network location, and a place
 * search is geocoded on the phone where it can be, or matched by name on the Worker where not.
 * The API answers signed-out requests too, so there is no sign-in prompt here.
 */
@Component({
  imports: [
    ActivityIndicator,
    Image,
    NativeHeader,
    NgIcon,
    Pressable,
    ScrollView,
    SportChips,
    Text,
    TextInput,
    View,
  ],
  selector: 'app-explore-page',
  host: { style: 'flex: 1' },
  templateUrl: './explore-page.html',
  styleUrl: './explore-page.css',
})
export class ExplorePage {
  private readonly api = inject(Api);
  private readonly location = inject(Location);
  private readonly browser = inject(Browser);
  private readonly navigation = inject(NativeNavigation);

  protected readonly radii = EXPLORE_RADII;
  protected readonly sport = signal<Sport | 'All'>('All');
  protected readonly radius = signal<number>(DEFAULT_RADIUS);
  protected readonly place = signal('');
  /** The device position, coarse. */
  protected readonly fix = signal<Point | null>(null);
  /** Where the searched place geocoded to, with its name. */
  protected readonly placed = signal<(Point & { label: string }) | null>(null);
  protected readonly locating = signal(false);
  protected readonly loading = signal(false);
  protected readonly error = signal('');
  protected readonly locationNote = signal('');
  protected readonly result = signal<ExploreResult | null>(null);
  /** OpenStreetMap routes, loaded after the main results because Overpass can be slow. */
  protected readonly mapped = signal<MappedRoutesResult | null>(null);
  protected readonly mappedLoading = signal(false);
  protected readonly mappedApplies = computed(() => MAPPED_SPORTS.includes(this.sport()));
  private request = 0;

  protected readonly widerRadius = computed(
    () => EXPLORE_RADII.find((option) => option > (this.result()?.radius ?? this.radius())) ?? null,
  );

  protected readonly areaLabel = computed(() => {
    const origin = this.result()?.origin;
    if (!origin) return null;
    const placed = this.placed();
    if (placed) return placed.label;
    if (origin.source === 'device') return 'your location';
    return origin.label ? `${origin.label} (approximate)` : 'your approximate area';
  });

  protected readonly sportLower = computed(() =>
    this.sport() === 'All' ? '' : `${this.sport().toLowerCase()} `,
  );

  protected readonly away = away;
  protected readonly pace = pace;
  protected readonly kind = routeKind;
  protected readonly shortDate = shortDate;
  protected readonly dateTile = dateTile;
  protected readonly dayAndTime = dayAndTime;
  protected readonly duration = formatDuration;
  protected readonly distance = formatDistance;
  protected readonly sportIcon = sportSvg;
  /** Outlines drawn once per route, not on every change detection. */
  private readonly outlines = new Map<string, string | undefined>();

  constructor() {
    void this.start();
  }

  private async start(): Promise<void> {
    await this.locate();
    await this.search();
  }

  protected outline(id: string, segments: NearbyRoute['segments']): string | undefined {
    if (!this.outlines.has(id)) this.outlines.set(id, routeSvg(segments));
    return this.outlines.get(id);
  }

  protected setSport(sport: Sport | 'All'): void {
    if (sport === this.sport()) return;
    this.sport.set(sport);
    void this.search();
  }

  protected setRadius(radius: number): void {
    if (radius === this.radius() && this.result()?.radius === radius) return;
    this.radius.set(radius);
    void this.search();
  }

  protected async useMyLocation(): Promise<void> {
    if (await this.locate()) {
      this.placed.set(null);
      this.place.set('');
      await this.search();
    }
  }

  protected clearLocation(): void {
    this.fix.set(null);
    this.locationNote.set('');
    void this.search();
  }

  /** Search the typed place: geocoded on the phone where it can be, and by name either way. */
  protected async searchPlace(): Promise<void> {
    const place = this.place().trim();
    this.placed.set(null);
    if (place) {
      let found: { latitude: number; longitude: number }[] = [];
      try {
        found = await this.location.geocode(place);
      } catch {
        // No geocoder: the Worker still matches events and people by name.
      }
      const best = found[0];
      if (best)
        this.placed.set({ lat: coarse(best.latitude), lng: coarse(best.longitude), label: place });
    }
    await this.search();
  }

  /** Read the device position once. True when there is one. */
  private async locate(): Promise<boolean> {
    if (!this.location.available()) {
      this.locationNote.set('This phone can’t share a location. Search a place instead.');
      return false;
    }
    this.locating.set(true);
    this.locationNote.set('');
    let position: { latitude: number; longitude: number } | null = null;
    let failed = false;
    let wasBlocked = false;
    try {
      // Refused before, with no dialog left to show: only Settings can turn it on.
      await this.location.permission.check();
      wasBlocked = this.location.permission.blocked();
      position = await this.location.current('low');
    } catch {
      failed = true;
    } finally {
      this.locating.set(false);
    }
    if (position) {
      this.fix.set({ lat: coarse(position.latitude), lng: coarse(position.longitude) });
      return true;
    }
    const permission = this.location.permission;
    // `current()` may have just shown the dialog; read the answer rather than the state before it.
    await permission.check().catch(() => undefined);
    this.locationNote.set(
      failed || permission.granted()
        ? 'We couldn’t find your location. Showing your approximate area instead.'
        : wasBlocked
          ? 'Location is off for DevsWhoMove. Turn it on in Settings, or search a place instead.'
          : 'Location permission was declined. Showing your approximate area instead, or search a place.',
    );
    return false;
  }

  protected async search(): Promise<void> {
    const current = ++this.request;
    this.mappedLoading.set(false);
    const origin = this.placed() ?? this.fix();
    const query = this.place().trim();
    this.loading.set(true);
    try {
      const result = await this.api.get<ExploreResult>('/api/explore', {
        radius: this.radius(),
        lat: origin?.lat,
        lng: origin?.lng,
        sport: this.sport() === 'All' ? undefined : this.sport(),
        q: query || undefined,
      });
      if (current !== this.request) return;
      this.result.set(result);
      this.error.set('');
      void this.loadMapped(current, result);
    } catch (error) {
      if (current === this.request) this.error.set(errorMessage(error));
    } finally {
      if (current === this.request) this.loading.set(false);
    }
  }

  private async loadMapped(current: number, result: ExploreResult): Promise<void> {
    this.mapped.set(null);
    if (!result.origin || !this.mappedApplies()) return;
    this.mappedLoading.set(true);
    try {
      const mapped = await this.api.get<MappedRoutesResult>('/api/explore/mapped', {
        lat: result.origin.lat,
        lng: result.origin.lng,
        radius: result.radius,
        sport: this.sport() === 'All' ? undefined : this.sport(),
      });
      if (current === this.request) this.mapped.set(mapped);
    } catch {
      if (current === this.request) this.mapped.set({ status: 'unavailable', routes: [] });
    } finally {
      if (current === this.request) this.mappedLoading.set(false);
    }
  }

  protected openActivity(id: string): void {
    void this.navigation.push(['/activities', id]);
  }

  protected openProfile(username: string): void {
    void this.navigation.push(['/profile', username]);
  }

  protected openEvent(id: string): void {
    void this.navigation.push(['/events', id]);
  }

  protected openUrl(url: string): void {
    void this.browser.open(url);
  }

  protected openCopyright(): void {
    this.openUrl(OSM_COPYRIGHT);
  }
}
