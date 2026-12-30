# Releasing the mobile apps

The Android and iOS apps are released separately from the server. Server releases are tagged
`v<version>` and build the Docker image (`docker.yml`); mobile releases are tagged
`mobile-v<version>` and run `.github/workflows/mobile-release.yml`; `docker.yml` ignores releases
whose tag starts with `mobile-v`. The apps carry the server's version (`version` in `package.json`):
a mobile release is tagged with the number of the server release it belongs to.

## Release steps

1. Merge everything to `main` and wait for the `mobile-android-gate` and `mobile-ios-gate` checks.
2. Keep the API the apps are built with: `bun run mobile:release-api`, and commit the file to `main` (with the
   version bump, for instance). Every later server is checked against it, and the workflow stops when it is missing or
   not the API of the commit it builds (`.claude/rules/api-versions.md`). In the same commit set the version in `LATEST_APPS`
   (`src/lib/api/app-releases.ts`) for the platforms you release: from the next server release on, older apps say that they are outdated.
3. Push the tag. The version is `x.y` or `x.y.z`:

   ```bash
   git tag mobile-v1.2.0
   git push origin mobile-v1.2.0
   ```

4. The workflow `Mobile Release` starts. Its `prepare` job creates the GitHub release
   `mobile-v1.2.0` (marked not-latest, so the server release stays the repository's latest one) if
   it does not exist yet, then:
   - **Android** builds a signed AAB and a signed universal APK, keeps both as workflow artifacts,
     attaches the APK as `hauswart-1.2.0.apk` to the GitHub release (for self-hosters who sideload)
     and uploads the AAB to the Google Play internal testing track.
   - **iOS** builds, signs and uploads the app to TestFlight; the IPA is kept as workflow artifact.
5. Promote the build in Google Play Console (internal testing to production) and in App Store
   Connect (TestFlight to App Store review) by hand.
   The texts of the App Store listing and the notes for the review are in `store/listing.md`.

**Versions.** The version without the prefix is the Android `versionName` and the iOS
`MARKETING_VERSION` (Gradle properties `APP_VERSION`, `BUILD_NUMBER`). The workflow run number is
the iOS build number and is folded into the Android `versionCode`, so a re-run always increases
it.

**Retrying one platform.** Re-running failed jobs uses the workflow file from the tag. To retry with
a fix from `main`, start `Mobile Release` from the Actions tab with the input `version` (`1.2.0`;
empty takes the version in `package.json`) and `platforms` (`android` or `ios`, default `both`).
The workflow builds the branch it was started from. With Android in the run the tag must already
exist.

**TestFlight only.** A run with `platforms` = `ios` needs no tag and creates no GitHub release, so
nothing reaches Google Play and no APK is published:

```bash
gh workflow run mobile-release.yml --ref main -f platforms=ios
```

**Missing secrets never fail the run.** Each store step is skipped with a notice in the run summary
when its secrets are not set:

- without the four `ANDROID_*` signing secrets the Android build is unsigned and only kept as an
  artifact (no release attachment, no Play upload),
- without `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` only the Play upload is skipped,
- without all seven iOS secrets the iOS job is skipped. When only the profile of an extension
  (`IOS_PROFILE_WIDGETS_BASE64`, `IOS_PROFILE_SHARE_BASE64`) is missing, the job stops within a minute and says so.

## Store screenshots

The workflow `Mobile Store Screenshots` (`mobile-screenshots.yml`, started by hand from the Actions
tab) takes the screenshots for both stores, in English and German, light and one dark:

1. It builds the server and starts one per language on an empty data directory, which
   `scripts/demo.ts` fills with an invented household (the example seed plus finished tasks, costs,
   defects, parts, contacts and an appointment).
2. It builds the debug apps and starts them once per line of `mobile/scripts/screenshots/screens.txt`.
   A debug build that is started with `screenshot_*` arguments signs in to that server by itself and
   opens the screen it is given; nothing is tapped. The run fails when the app does not sign in.
3. The results are the artifacts `store-screenshots-ios` (iPhone Pro Max, 1320 x 2868, the 6.9 inch
   slot of App Store Connect) and `store-screenshots-android` (1080 x 2160), each with a folder per
   language.
4. `mobile/store/render.ts` turns them into the images for the listings, the artifact `store-assets`:
   every slide of `mobile/store/slides.ts` with its headline and the screen in a phone frame
   (`ios-6.9/<language>/`, 1320 x 2868, and `play-phone/<language>/`, 1080 x 1920) and the feature
   graphic of Google Play (`play-feature/<language>.png`, 1024 x 500), and the two images of the App
   Store's "Header and Search Results" (`app-store/<language>/header.png`, 3840 x 1646, and
   `search.png`, 3840 x 2560; their texts are `appStore` in `slides.ts`). All are PNGs without an alpha
   channel, which App Store Connect requires. Upload them to the store listings by hand or with the
   App Store Connect API.

To add a screen, add a line to `screens.txt`; when it shows a single entry, add its address to
`links` in `scripts/demo.ts`. To show it in the stores, add a slide with its headline in both
languages to `slides.ts`. The workflow also runs on a pull request that changes the capture, the
demo household or the example seeds. Locally, with a booted simulator or a running emulator that
has the debug app installed and after `bun run build`: `mobile/scripts/screenshots/ios.sh <udid> <dir>`
or `mobile/scripts/screenshots/android.sh <dir>`, then
`bun mobile/store/render.ts --ios <dir> --android <dir> --out <dir>`.

## Secrets

All of them are repository secrets (Settings, Secrets and variables, Actions). The workflows read
no repository variables; `GITHUB_TOKEN` is the built-in one.

| Name                               | Used for               | What it is and how to create it                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ANDROID_KEYSTORE_BASE64`          | Android signing        | The upload keystore, base64 on one line. Create it once with `keytool -genkeypair -v -keystore upload.jks -alias hauswart -keyalg RSA -keysize 2048 -validity 10000`, then `base64 -w0 upload.jks \| gh secret set ANDROID_KEYSTORE_BASE64`. Keep the file and its passwords somewhere safe: the key signs every APK and is the upload key Play checks. Never commit it (`*.jks` is ignored). |
| `ANDROID_KEYSTORE_PASSWORD`        | Android signing        | The keystore password chosen in `keytool`.                                                                                                                                                                                                                                                                                                                                                    |
| `ANDROID_KEY_ALIAS`                | Android signing        | The key alias (`hauswart` in the command above).                                                                                                                                                                                                                                                                                                                                              |
| `ANDROID_KEY_PASSWORD`             | Android signing        | The password of that key (the same as the keystore password for a PKCS12 keystore).                                                                                                                                                                                                                                                                                                           |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | Google Play upload     | Optional. The JSON key of a service account, pasted as plain text. In Google Cloud create a project, enable the Google Play Android Developer API, create a service account and a JSON key; in Play Console, Users and permissions, invite the service account's email address and grant it release permissions for the app.                                                                  |
| `APP_STORE_CONNECT_API_KEY_BASE64` | iOS signing and upload | The `.p8` App Store Connect API key, base64 on one line. App Store Connect, Users and Access, Integrations, App Store Connect API, generate a key with the role Admin or App Manager (the `.p8` can be downloaded only once), then `openssl base64 -A -in AuthKey_XXXXXXXXXX.p8 \| gh secret set APP_STORE_CONNECT_API_KEY_BASE64`.                                                           |
| `APP_STORE_CONNECT_KEY_ID`         | iOS signing and upload | The Key ID shown next to that API key.                                                                                                                                                                                                                                                                                                                                                        |
| `APP_STORE_CONNECT_ISSUER_ID`      | iOS signing and upload | The Issuer ID shown above the API key list.                                                                                                                                                                                                                                                                                                                                                   |
| `APPLE_TEAM_ID`                    | iOS signing            | The 10-character team ID (developer.apple.com, Membership details). The job injects it into `iosApp/ExportOptions.plist`, which does not store it.                                                                                                                                                                                                                                            |
| `IOS_DIST_CERT_P12_BASE64`         | iOS export signing     | An Apple Distribution certificate with its private key as `.p12`, base64 on one line. Create a certificate signing request in Keychain Access, create an "Apple Distribution" certificate in the developer portal with it, install it, export it from Keychain Access as `.p12`, then `openssl base64 -A -in dist.p12 \| gh secret set IOS_DIST_CERT_P12_BASE64`.                             |
| `IOS_DIST_CERT_PASSWORD`           | iOS export signing     | The password chosen when exporting the `.p12`.                                                                                                                                                                                                                                                                                                                                                |
| `IOS_PROFILE_APP_BASE64`           | iOS export signing     | The App Store provisioning profile for `ch.orellbuehler.hauswart`, with the exact name `Hauswart App Store` (the name `iosApp/ExportOptions.plist` refers to), created with the Apple Distribution certificate above. Download it, then `openssl base64 -A -in Hauswart_App_Store.mobileprovision \| gh secret set IOS_PROFILE_APP_BASE64`.                                                   |
| `IOS_PROFILE_WIDGETS_BASE64`       | iOS export signing     | The same for the widgets: the App Store profile for `ch.orellbuehler.hauswart.widgets`, named `Hauswart Widgets App Store`. `openssl base64 -A -in Hauswart_Widgets_App_Store.mobileprovision \| gh secret set IOS_PROFILE_WIDGETS_BASE64`.                                                                                                                                                   |
| `IOS_PROFILE_SHARE_BASE64`         | iOS export signing     | The same for the share sheet: the App Store profile for `ch.orellbuehler.hauswart.share`, named `Hauswart Share App Store`. `openssl base64 -A -in Hauswart_Share_App_Store.mobileprovision \| gh secret set IOS_PROFILE_SHARE_BASE64`.                                                                                                                                                       |

The iOS job compares every stored profile with the export options and the entitlements file of its
target (`mobile/scripts/ios/check-profile.sh`) before it builds, and stops within a minute with a
clear message when a profile is missing, expired, misnamed, for another app or lacks an entitlement
or the app group. When the app gains a capability, enable it on the App ID, regenerate the profile
and update its secret. Cloud signing during the archive step creates throwaway
development certificates; the job revokes them afterwards with
`mobile/scripts/ios/revoke-ci-certs.mjs`. Run that script by hand (without `--apply` it only
lists) if an archive ever fails with "maximum number of certificates".

## One-time setup

### Google Play Console

1. Create the app with the package name `ch.orellbuehler.hauswart` and complete the store listing,
   content rating, data safety and app access declarations that Play requires before any release.
2. Keep Play App Signing enabled (the default). The keystore above is the upload key.
3. **Upload the first build by hand.** The Play API cannot create the app's first release, and a
   brand-new app can refuse a release with status `completed`. Download the signed `release-aab`
   artifact of a workflow run (a dispatch with `platforms` = `android` works without a store
   account) and upload it in Play Console as a release on the internal testing track, adding the
   testers. From then on the workflow uploads to that track.
4. Set up the service account described in the secrets table and invite it to the app.

### Apple Developer and App Store Connect

1. In the developer portal, under Identifiers, register the app group
   `group.ch.orellbuehler.hauswart`, then the App IDs `ch.orellbuehler.hauswart`,
   `ch.orellbuehler.hauswart.widgets` and `ch.orellbuehler.hauswart.share` (explicit). Switch on
   "App Groups" for all three and choose that group with "Configure", and "Push Notifications" for `ch.orellbuehler.hauswart`
   (without "Configure": the certificates offered there are not needed). The key that sends the pushes belongs to the server, see
   "Push in the iPhone app" in the README.
2. In App Store Connect create the app record (New App, platform iOS) with that bundle ID and a
   name and SKU of your choice.
3. Create the Apple Distribution certificate and the App Store profiles `Hauswart App Store`,
   `Hauswart Widgets App Store` and `Hauswart Share App Store` as described in the secrets table, and the App Store Connect API key.
   A profile does not learn of a capability that was added later: generate it again after the change
   and update its secret.
4. Set the secrets. Push a `mobile-v*` tag: the first TestFlight upload appears under TestFlight in
   App Store Connect after processing (usually within half an hour). Add internal testers there;
   they get the build through the TestFlight app. If App Store Connect asks about export
   compliance for a build, answer it once, or declare it in the app's Info.plist.

### Privacy manifests and licences

`PrivacyInfo.xcprivacy` exists for the app and for the share sheet, because the shared framework reads `NSUserDefaults`. The widgets have none:
they use nothing Apple asks a reason for. A permission needs its text three times: in `iosApp/project.yml` and in both `InfoPlist.strings`.
A library that is added to an app is added to `feature/settings/Licenses.kt` with the notice of its licence.

### Background modes (iOS)

The app declares two background modes in `iosApp/project.yml`: `fetch` (the refresh that plans the local reminders) and `processing` (a
`BGProcessingTask`, identifier `ch.orellbuehler.hauswart.outbox`, which sends the entries and changes made without the server while the app is
closed). Both identifiers are listed under `BGTaskSchedulerPermittedIdentifiers`. `processing` needs no capability in the developer portal, but App
Store Connect may ask why the app uses it when the build is submitted for review: "sends the entries and changes the person made without a
connection once the network is back". iOS decides when such a task runs (never after the person force-quits the app).
