import { Component } from '@angular/core';
import { styleSheetOf } from '@ng-native/fabric';

/**
 * Carries the app-wide sheet. ng-native only lets the sheet passed to `mount()` as
 * `globalStyles` match `:root`, so the shared tokens are compiled here rather than in a
 * component's own styles, where `:root` would match nothing.
 *
 * Never rendered: Metro compiles `styleUrls` onto the class, and `styleSheetOf` reads it back.
 */
@Component({
  selector: 'app-global-styles',
  template: '',
  styleUrls: ['../../../libs/shared/design-tokens/src/tokens.css', './global.css'],
})
class GlobalStyles {}

export const globalStyles = styleSheetOf(GlobalStyles);
