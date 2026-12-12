# The Last Table Android prototype

Build with JDK 17, Gradle 9.9.4, Android SDK Platform 37.2 and Build Tools 36.0.0. From this directory, point `gameAssetsDir` at the extracted relative-path HTML5 export described in the [sample README](../../../games/the-last-table/README.md). The default path is the repository's `dist/the-last-table`.

The default APK supports Android 6.0 (API 23) and uses AndroidX WebKit 1.15.0. Builds with `-PprototypeMinSdk=24` or higher use WebKit 1.18.0, which requires Android 7.0 or later.

```sh
gradle :app:assembleDebug -PgameAssetsDir=/absolute/path/to/the-last-table
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

For a local release acceptance build, use the same Android debug keystore that signed the installed app and set `prototypeVersionCode` higher than the installed version. This example updates version code 2 to 3.

```sh
gradle :app:assembleRelease -PgameAssetsDir=/absolute/path/to/the-last-table -PlocalAcceptanceSigning=true -PprototypeVersionCode=3
adb install -r app/build/outputs/apk/release/app-release.apk
```

An in-place update preserves existing saves when the app ID and signing identity match. If USB installation is unavailable, open the signed APK with the handset's installer. The release build runs with Android and WebView debugging disabled. `localAcceptanceSigning` uses the debug key for local acceptance only.

## Distribution APK

Build an unsigned release with a higher version code, then sign it with a dedicated release keystore. Keep the key and a recoverable backup outside the project. `apksigner` prompts for the keystore password.

```sh
gradle :app:assembleRelease -PgameAssetsDir=/absolute/path/to/the-last-table -PprototypeVersionCode=6
apksigner sign --ks /secure/path/release.p12 --ks-key-alias release --out The-Last-Table-release.apk app/build/outputs/apk/release/app-release-unsigned.apk
apksigner verify --verbose --print-certs The-Last-Table-release.apk
```

A release signed by a new key requires a signing lineage from the installed prototype key to update prototype installs. Build the private migration APK with a version code between the installed build and the ordinary release. Use `-PprototypeMinSdk=33` to target Android 13 and later. Keep the ordinary distribution APK on the dedicated key. [Android signing tools documentation](https://developer.android.com/tools/apksigner#examples)

## Playing the game

Launch **The Last Table** from Android's launcher. Tap the picture or its black margins to advance dialogue. Tap the menu icon in the top-right corner or touch and hold during gameplay to open the game menu.

The APK includes the game files for offline play. It needs an Android System WebView with modern JavaScript and AndroidX WebKit's message listener support. The game confirms a save slot after Android has committed it to app-private storage. Slots created by the earlier prototype remain readable and move to native storage when saved again.
