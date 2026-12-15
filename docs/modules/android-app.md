# MangoFlo Android app

The Android app lives in `frontend/android` (Capacitor 9). It opens the MangoFlo website, so every website deploy reaches the phones with no new app. The app adds what a browser tab cannot do:

| Feature | Where in MangoFlo | What the app does |
|---|---|---|
| Call leads from the phone's calls | Call leads → Phones → **This phone** | Reads the call log and sends calls to Call leads within seconds of each call |
| Field day route with the screen off | Field Visits → Person (Start day) | Records GPS in the background, with a "Field day running" notification |
| Notifications when the app is closed | Profile → This device; the bell | Firebase Cloud Messaging (optional, see below) |
| Downloads (CSV, backups, PDFs) | Every Export / CSV / PDF button | Saves to **Download/MangoFlo**, with "Open"; PDFs open in the phone's viewer |
| Printing | Every Print button | Android's print screen (which also offers "Save as PDF") |
| Back button | Everywhere | Hides the keyboard, then closes the open dialog or menu, then goes back a page; at the first page it minimises |
| Links | Phone numbers, WhatsApp, e-mail, maps | `tel:` opens the dialler, `wa.me` opens WhatsApp, other sites open in the browser |
| Photos and voice notes | Check-in photos, WhatsApp voice notes | Camera and microphone (Android asks the first time) |
| No connection | — | A "Can't reach MangoFlo" page that opens the site again when the phone is back online |

Nothing in the app changes the website's design. The website can tell it runs in the app (`isApp()` in `src/lib/app.ts`) and only then loads the native code (`src/lib/native.ts`, its own chunk). Browsers never download that code.

## Call leads from the phone

**Setting up.** A staff member signs in on the app and opens Call leads → Phones → This phone → **Set up this phone**. Android asks for two permissions:
- **Call logs**: required.
- **Phone** ("make and manage phone calls"): optional, only used to tell SIM 1 from SIM 2.

The app then registers the phone for the signed-in person (`POST /calls/devices`, the same as Register a phone) and keeps the device token on the phone only.

**What is sent, and when:**
- Calls from the last 24 hours are sent first.
- After that, each call is sent about 5 seconds after it ends (Android tells the app when the call log changes).
- The app also checks every 15 minutes and whenever it is opened.
- Everything goes to `POST /api/v1/calls/ingest` with `Authorization: Device <token>`, in batches of up to 500.
- Voicemail, blocked calls, calls answered on another device and private or unknown numbers are never sent.
- The CRM then applies its own rules (minimum length, incoming/outgoing/missed switches, SIM tracking).

**The panel shows:**
- When the phone last checked, and when it last sent calls (with counts).
- The permissions, and whether battery saving may delay calls (with a button to allow "No restrictions").
- **Sync now** and **Stop sending calls**.
- Stopping always works on the phone itself. The phone's entry under Staff phones is removed when the person it was set up for, or someone with `calls.manage`, stops it. Otherwise the entry stays there for them to remove.

**Errors:**
- If the token is signed out (401), the panel says so and offers to set the phone up again.
- If the plan lacks Leads (402) or the role lost access (403), the reason is shown and nothing more is sent until it is fixed.
- If the phone is offline, it tries again later.

## Field day in the background

When a field day starts (or the app opens during a running day), the app starts a location foreground service. It keeps a point every 20 seconds at most (a third of the "tracking interval" setting, between 5 and 20 seconds) and stores up to 2,000 points on the phone. The page sends them with the existing `POST /field/track` whenever it runs, so points recorded with the screen off arrive when the app is next opened. Ending the day stops the service. The server's track filtering is unchanged.

## WhatsApp

- The WhatsApp inbox (Cloud API) works in the app like on the website.
- New messages reach the phone as push notifications ("WhatsApp from …") once Firebase is set up.
- `wa.me` links open WhatsApp.
- What is not possible: no app can read chats or calls made in the personal WhatsApp or WhatsApp Business apps on a phone. Android gives no access to them, and WhatsApp calls are not in the call log. Only the Cloud API inbox is in MangoFlo.

## Build

Needs Android Studio (for the SDK) and JDK 21 (Android Studio's own `jbr` works).

```bash
cd frontend
npm install
npx cap sync android            # writes the app's settings; run again after changing them
cd android
./gradlew assembleDebug         # app/build/outputs/apk/debug/app-debug.apk (for testing)
./gradlew assembleRelease       # app/build/outputs/apk/release/ (needs signing, below)
```

| Setting | Default | How to change it |
|---|---|---|
| Website the app opens | `https://mangoflo.onrender.com` | `MANGOFLO_WEB_URL=https://… npx cap sync android`. `bundled` packs `frontend/dist` into the app instead (then rebuild the website first) |
| API the phone sends calls to | `https://mangocrmbackend.onrender.com` | `./gradlew assembleRelease -PmangofloApiUrl=https://…` |
| Version | 2 / 1.0.1 | `-PmangofloVersionCode=3 -PmangofloVersionName=1.0.2`. Raise the code for every release, or phones refuse the update |

The website the app opens must be the build that contains this code. An older website still opens, but without the phone features.

**Signing a release.** Create a keystore once and keep it safe: every update must be signed with the same key.

```bash
keytool -genkey -v -keystore mangoflo-release.jks -alias mangoflo -keyalg RSA -keysize 2048 -validity 10000
```

Then create `frontend/android/keystore.properties` (it is ignored by git; never commit it or the `.jks` file):

```properties
storeFile=../mangoflo-release.jks
storePassword=…
keyAlias=mangoflo
keyPassword=…
```

Without the file the release APK is built unsigned.

## Notifications (Firebase), optional

Without Firebase the app works and says "Not available in this version of the app" under Profile → This device. To turn notifications on:

1. In the Firebase console, create a project and add an Android app with package name `com.mangoflo.crm`.
2. Download `google-services.json` into `frontend/android/app/` (ignored by git) and rebuild the app. The Gradle build applies the Google services plugin only when this file is present.
3. In Project settings → Service accounts, generate a private key (a JSON file). Put its content, or the content in base64, in the API's `FCM_SERVICE_ACCOUNT` environment variable (on Render: Environment, as a secret). Restart the API.
4. In the app, Profile → This device → Turn on. The app asks Android for the notification permission and registers the phone (`POST /push/native`). Every CRM notification for that person is then also sent to the phone. Tapping one opens the linked page.

The API signs its own Google access token (RS256, `node:crypto`), so no Firebase library is needed. Tokens Firebase reports as gone are deleted. Signing out removes the phone's token first.

## Installing on staff phones

- Upload the APK somewhere staff can reach (company drive, website) and set `CALLS_APP_DOWNLOAD_URL` on the API. Call leads → Phones then shows "Download app".
- Android asks to allow installing from that source once.
- On Android 13 and later, a sideloaded app's "Call logs" permission may be greyed out as a restricted setting. Open Android Settings → Apps → MangoFlo → ⋮ → **Allow restricted settings**, then allow Call logs. The panel says this when Android blocks the request.
- Google Play: the call-log permission is restricted on Play and needs Google's approval through a Permissions Declaration, as does the battery-optimisation request. Until then, install the APK directly or through managed Google Play for the company.
- Phones by Xiaomi, Oppo, Vivo, Realme, Samsung and others stop background work aggressively. Set Battery to "No restrictions" for MangoFlo (the panel has a button), or calls are sent only when the app is opened.

## Testing on an emulator

```bash
cd frontend
VITE_API_URL=http://localhost:4000 npx vite build --outDir /tmp/app-web --emptyOutDir
npx vite preview --host 127.0.0.1 --outDir /tmp/app-web --port 5180 --strictPort   # keep running
MANGOFLO_WEB_URL=http://localhost:5180 npx cap sync android
cd android && ./gradlew assembleDebug -PmangofloApiUrl=http://localhost:4000
adb reverse tcp:5180 tcp:5180 && adb reverse tcp:4000 tcp:4000
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

- Run the API locally with `USE_MEMORY_DB=true`, and set `CORS_ORIGINS` and `APP_URL` to `http://localhost:5180`.
- Only debug builds may use plain `http://` to `localhost`, `127.0.0.1` and `10.0.2.2` (`app/src/debug/res/xml/network_security_config.xml`). Release builds use HTTPS only.
- Test calls: `adb shell content insert --uri content://call_log/calls --bind number:s:9876500001 --bind type:i:1 --bind duration:i:95 --bind date:l:<epoch ms>`.
- Test GPS: `adb emu geo fix <lng> <lat>`.
- Afterwards run `npx cap sync android` without `MANGOFLO_WEB_URL`, so the app points at the live site again.

## Known limits

- **iPhone:** iOS does not let apps read the call log, so there is no iPhone app.
- **Force stop:** a phone that was force-stopped (Settings → Force stop) sends nothing until the app is opened again; this is Android's rule.
- **Phone-level notifications:** these need the Firebase setup above. Until then, alerts show in the app (bell and sound) only.
- **What was tested:** an Android 17 emulator (Pixel 6 image), not yet a real phone. Covered:
  - sign-in and staying signed in;
  - call setup with the real permission prompts, the 24-hour backfill, and automatic sending after a call;
  - stopping, including by a different user;
  - background GPS with the screen off;
  - CSV download, print, back button, and dialler and WhatsApp links;
  - microphone and the offline page.
- **Not tested:** Firebase push end to end (needs a Firebase project).

## Files

| Path | What |
|---|---|
| `frontend/capacitor.config.ts` | App id, name, website address |
| `frontend/native/www/offline.html` | The "Can't reach MangoFlo" page |
| `frontend/android/app/src/main/java/com/mangoflo/crm/` | `MainActivity`; `CallSync*`, `CallLogReader` (call log); `TrackingService`, `TrackStore`, `FieldTrackerPlugin` (GPS); `AppToolsPlugin` (files, print, settings); `Http` |
| `frontend/src/lib/app.ts`, `frontend/src/lib/native.ts` | `isApp()`, and the bridge to the native code (loaded only in the app) |
| `frontend/src/components/NativeBridge.tsx` | Back button, notification taps, print, resuming a field day |
| `frontend/src/features/calls/ThisPhone.tsx` | The This phone panel |
| `backend/src/modules/push/fcm.js`, `backend/src/modules/push/index.js` | Phone notifications: `GET /push/native`, `POST /push/native`, `POST /push/native/unregister` |
