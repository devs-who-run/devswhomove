import { Component, input, output } from '@angular/core';
import { Pressable, Text, View } from '@ng-native/components';
import { NgIcon } from '@ng-native/icons';
import { SPORTS, type Sport } from '@devs-who-move/shared-models';
import { sportSvg } from './explore-format.ts';

/** Sport chips, as the web app's `app-sport-filter`: one choice, "All" first. */
@Component({
  imports: [NgIcon, Pressable, Text, View],
  selector: 'app-sport-chips',
  template: `
    <view class="chips" accessibilityRole="radiogroup" [accessibilityLabel]="label()">
      <pressable
        accessibilityRole="button"
        class="chip"
        [class.selected]="selected() === 'All'"
        [accessibilityState]="{ selected: selected() === 'All' }"
        (press)="selectedChange.emit('All')"
      >
        <text class="chip-label" [class.selected-label]="selected() === 'All'">{{ allLabel() }}</text>
      </pressable>
      @for (sport of sports(); track sport) {
        <pressable
          accessibilityRole="button"
          class="chip"
          [class.selected]="selected() === sport"
          [accessibilityLabel]="sport"
          [accessibilityState]="{ selected: selected() === sport }"
          (press)="selectedChange.emit(sport)"
        >
          <ng-icon
            [svg]="icon(sport)"
            [size]="16"
            [color]="selected() === sport ? 'var(--on-brand)' : 'var(--text-soft)'"
          />
          <text class="chip-label" [class.selected-label]="selected() === sport">{{ sport }}</text>
        </pressable>
      }
    </view>
  `,
  styles: `
    .chips {
      flex-direction: row;
      flex-wrap: wrap;
      gap: 8px;
    }
    .chip {
      flex-direction: row;
      align-items: center;
      gap: 6px;
      min-height: 36px;
      padding: 0 12px;
      border-width: 1px;
      border-color: var(--border);
      border-radius: 18px;
      background-color: var(--surface);
    }
    .selected {
      border-color: var(--brand);
      background-color: var(--brand);
    }
    .chip-label {
      color: var(--text-soft);
      font-size: 14px;
      font-weight: 600;
    }
    .selected-label {
      color: var(--on-brand);
    }
  `,
})
export class SportChips {
  readonly selected = input.required<Sport | 'All'>();
  readonly label = input('Filter by sport');
  readonly allLabel = input('All sports');
  readonly sports = input<readonly Sport[]>(SPORTS);
  readonly selectedChange = output<Sport | 'All'>();

  protected readonly icon = sportSvg;
}
