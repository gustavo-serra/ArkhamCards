const fs = require('fs');
const path = require('path');

// Load environment variables from .env and .env.local files
function loadEnvFile(envPath, env) {
  if (!fs.existsSync(envPath)) {
    return false;
  }

  const envFile = fs.readFileSync(envPath, 'utf8');
  envFile.split('\n').forEach(line => {
    const match = line.match(/^([^=:#]+?)\s*=\s*(.*)?\s*$/);
    if (match) {
      const key = match[1].trim();
      let value = (match[2] || '').trim();

      // Remove quotes if present
      if (value.startsWith('"') && value.endsWith('"')) {
        value = value.substring(1, value.length - 1);
      } else if (value.startsWith(`'`) && value.endsWith(`'`)) {
        value = value.substring(1, value.length - 1);
      }

      env[key] = value;
    }
  });
  return true;
}

function loadEnv() {
  const env = {};
  const hasEnv = loadEnvFile(path.resolve(__dirname, '.env'), env);
  const hasEnvLocal = loadEnvFile(path.resolve(__dirname, '.env.local'), env);
  if (!hasEnv && !hasEnvLocal) {
    console.warn('.env file not found');
  }
  return env;
}

const env = loadEnv();

module.exports = {
  expo: {
    name: 'ArkhamCards',
    slug: 'arkhamcards',
    version: '6.4.0',
    jsEngine: 'hermes',
    orientation: 'default',
    userInterfaceStyle: 'automatic',
    scheme: 'arkhamcards',
    icon: './assets/app-icon.png',
    splash: {
      image: './assets/splash-logo.png',
      backgroundColor: '#513661',
      resizeMode: 'contain',
    },
    experiments: {
      reactCanary: false,
    },
    extra: {
      router: {
        origin: false,
      },
      eas: {
        projectId: '33fc527e-b434-45fe-97ba-d05543c3a653',
      },
      OAUTH_SITE: env.OAUTH_SITE || process.env.OAUTH_SITE,
      OAUTH_CLIENT_ID: env.OAUTH_CLIENT_ID || process.env.OAUTH_CLIENT_ID,
      OAUTH_CLIENT_SECRET: env.OAUTH_CLIENT_SECRET || process.env.OAUTH_CLIENT_SECRET,
      // Set to 'true' to use Patreon for audio access instead of Dissonant Voices
      USE_PATREON_AUDIO: env.USE_PATREON_AUDIO || process.env.USE_PATREON_AUDIO || 'false',
      ARKHAM_BUILD_CLIENT_ID: env.ARKHAM_BUILD_CLIENT_ID || process.env.ARKHAM_BUILD_CLIENT_ID,
      ARKHAM_BUILD_CLIENT_SECRET: env.ARKHAM_BUILD_CLIENT_SECRET || process.env.ARKHAM_BUILD_CLIENT_SECRET,
    },
    assetBundlePatterns: [
      'assets/*.ttf',
      'assets/!(app-icon|splash-logo|ic_launcher_foreground).png',
      'assets/*.jpg',
      'assets/*.jpeg',
      'assets/*.svg',
      'assets/*.json',
      'assets/generated/*.db',
      'assets/generated/*.txt',
    ],
    ios: {
      bundleIdentifier: 'com.arkhamcards.ArkhamCards',
      appleTeamId: '54773FU58P',
      supportsTablet: true,
      infoPlist: {
        CFBundleAllowMixedLocalizations: true,
        UIViewControllerBasedStatusBarAppearance: true,
        ITSAppUsesNonExemptEncryption: false,
        UIBackgroundModes: ['audio'],
        NSPhotoLibraryUsageDescription: 'Used to share images to social media',
      },
      entitlements: {
        'com.apple.developer.applesignin': ['Default'],
        'com.apple.developer.associated-domains': ['webcredentials:arkhamcards.com'],
      },
      googleServicesFile: './GoogleService-Info.plist',
    },
    android: {
      package: 'com.arkhamcards',
      adaptiveIcon: {
        foregroundImage: './assets/ic_launcher_foreground.png',
        backgroundColor: '#513661',
      },
      googleServicesFile: './google-services.json',
      permissions: [
        'android.permission.RECORD_AUDIO',
        'android.permission.MODIFY_AUDIO_SETTINGS',
      ],
      versionCode: 4200018,
    },
    locales: {
      'ko': './assets/i18n-app/ko.metadata.json',
    },
    plugins: [
      './plugins/withRNScreensFragmentFactory.js',
      './plugins/withFmtXcode16Fix.js',
      './plugins/withFixFindShadowNodeRace.js',
      '@react-native-vector-icons/icomoon',
      [
        'react-native-edge-to-edge',
        {
          android: {
            parentTheme: 'Default',
            enforceNavigationBarContrast: true,
          },
        },
      ],
      [
        'expo-asset',
        {
          assets: [
            './assets/generated',
          ],
        },
      ],
      '@react-native-google-signin/google-signin',
      '@react-native-firebase/app',
      '@react-native-firebase/auth',
      '@react-native-firebase/crashlytics',
      './plugins/withCrashlyticsNativeSymbols.js',
      [
        'expo-build-properties',
        {
          ios: {
            useFrameworks: 'static',
            deploymentTarget: '16.4',
            podfileProperties: {
              RNFirebaseAnalyticsWithoutAdIdSupport: true,
            },
          },
          android: {
            compileSdkVersion: 36,
            targetSdkVersion: 36,
            buildToolsVersion: '36.0.0',
            useLegacyPackaging: true,
          },
        },
      ],
      [
        'expo-plugin-ios-static-libraries',
        {
          libs: [
            'op-sqlite',
          ],
        },
      ],
      [
        'expo-splash-screen',
        {
          backgroundColor: '#513661',
          image: './assets/splash-logo.png',
          imageWidth: 200,
        },
      ],
      [
        'expo-font',
        {
          fonts: [
            // Text fonts (loaded via expo-font)
            './assets/AboutDead.ttf',
            './assets/Alegreya-Bold.ttf',
            './assets/Alegreya-BoldItalic.ttf',
            './assets/Alegreya-ExtraBold.ttf',
            './assets/Alegreya-ExtraBoldItalic.ttf',
            './assets/Alegreya-Italic.ttf',
            './assets/Alegreya-Medium.ttf',
            './assets/Alegreya-MediumItalic.ttf',
            './assets/Alegreya-Regular.ttf',
            './assets/AlegreyaSC-Medium.ttf',
            './assets/AnkeCalligraphicFG.ttf',
            './assets/Arkhamic.ttf',
            './assets/Caveat.ttf',
            './assets/Conkordia.ttf',
            './assets/cost.ttf',
            './assets/DMSerifDisplay-Italic.ttf',
            './assets/DMSerifDisplay-Regular.ttf',
            './assets/Teutonic RU.ttf',
            './assets/Teutonic.ttf',
            './assets/TT2020StyleE-Regular.ttf',
            // IcoMoon icon fonts are now bundled by @react-native-vector-icons/icomoon
            // via rnvi-fonts/icomoon/ — see scripts/copy-rnvi-fonts.js
          ],
        },
      ],
      'expo-audio',
      'expo-image',
    ],
  },
};
