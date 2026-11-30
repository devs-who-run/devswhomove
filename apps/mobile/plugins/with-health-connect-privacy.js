// Health Connect links to an app's privacy policy from its permission screen: through Android 13
// with the ACTION_SHOW_PERMISSIONS_RATIONALE intent, and from Android 14 with VIEW_PERMISSION_USAGE
// through an activity alias. react-native-health-connect's own plugin points both at MainActivity,
// which only opens the app. This adds a small activity that opens the privacy policy instead, the
// same page Settings → Privacy policy opens, and points both at it.
//
// List it BEFORE react-native-health-connect in app.json's plugins: Expo runs manifest mods
// last-listed first, so this one then runs after the library's and has the last word.
const fs = require('node:fs');
const path = require('node:path');
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require('expo/config-plugins');

const RATIONALE_ACTION = 'androidx.health.ACTION_SHOW_PERMISSIONS_RATIONALE';
const ALIAS = 'ViewPermissionUsageActivity';
const ACTIVITY = '.HealthPrivacyActivity';

const privacyUrl = () =>
  `${(process.env.EXPO_PUBLIC_API_URL || 'https://devswhorun.dev').replace(/\/$/, '')}/privacy.html`;

const hasAction = (filter, name) =>
  (filter.action || []).some((action) => action.$['android:name'] === name);

function withManifest(config) {
  return withAndroidManifest(config, (config) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(config.modResults);
    const main = AndroidConfig.Manifest.getMainActivityOrThrow(config.modResults);

    // The rationale intent goes to the privacy activity, not the app.
    main['intent-filter'] = (main['intent-filter'] || []).filter(
      (filter) => !hasAction(filter, RATIONALE_ACTION),
    );
    application.activity = (application.activity || []).filter(
      (activity) => activity.$['android:name'] !== ACTIVITY,
    );
    application.activity.push({
      $: {
        'android:name': ACTIVITY,
        'android:exported': 'true',
        'android:theme': '@android:style/Theme.NoDisplay',
      },
      'intent-filter': [{ action: [{ $: { 'android:name': RATIONALE_ACTION } }] }],
    });

    // Android 14 and later reach it through the alias, guarded by START_VIEW_PERMISSION_USAGE.
    application['activity-alias'] = (application['activity-alias'] || []).filter(
      (alias) => alias.$['android:name'] !== ALIAS,
    );
    application['activity-alias'].push({
      $: {
        'android:name': ALIAS,
        'android:exported': 'true',
        'android:targetActivity': ACTIVITY,
        'android:permission': 'android.permission.START_VIEW_PERMISSION_USAGE',
      },
      'intent-filter': [
        {
          action: [{ $: { 'android:name': 'android.intent.action.VIEW_PERMISSION_USAGE' } }],
          category: [{ $: { 'android:name': 'android.intent.category.HEALTH_PERMISSIONS' } }],
        },
      ],
    });
    return config;
  });
}

function withActivitySource(config) {
  return withDangerousMod(config, [
    'android',
    (config) => {
      const pkg = config.android?.package;
      if (!pkg) throw new Error('with-health-connect-privacy needs expo.android.package.');
      const dir = path.join(
        config.modRequest.platformProjectRoot,
        'app/src/main/java',
        ...pkg.split('.'),
      );
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'HealthPrivacyActivity.kt'),
        `package ${pkg}

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle

/** Opens the privacy policy when Health Connect asks why the app reads health data. */
class HealthPrivacyActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    try {
      startActivity(
        Intent(Intent.ACTION_VIEW, Uri.parse(${JSON.stringify(privacyUrl())}))
          .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
      )
    } catch (_: Exception) {
      // No browser: there is nothing else to show.
    }
    finish()
  }
}
`,
      );
      return config;
    },
  ]);
}

module.exports = (config) => withActivitySource(withManifest(config));
