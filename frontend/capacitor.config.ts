import type { CapacitorConfig } from '@capacitor/cli'

/**
 * MangoFlo Android app (Capacitor). See docs/modules/android-app.md.
 *
 * The app opens the MangoFlo website (MANGOFLO_WEB_URL, default the live site), so every website
 * deploy reaches the phones without a new app. The native parts (call log sync, GPS with the screen
 * off, notifications, downloads, printing) come from the app itself.
 * MANGOFLO_WEB_URL=bundled packs this folder's build (`dist`) into the app instead.
 * Values are read by `npx cap sync`, so set them before syncing.
 */
const web = (process.env.MANGOFLO_WEB_URL ?? 'https://mangoflo.onrender.com').trim().replace(/\/+$/, '')
const bundled = web === 'bundled'
const remote = bundled ? null : new URL(web)

const config: CapacitorConfig = {
  appId: 'com.mangoflo.crm',
  appName: 'MangoFlo',
  // The live-site app only needs the small offline page; the bundled app needs the full build.
  webDir: bundled ? 'dist' : 'native/www',
  // cleartext stays off: `cap sync` would otherwise allow plain HTTP in the release network config.
  // Debug builds already allow http://localhost (android/app/src/debug), which is enough for testing.
  server: remote ? { url: remote.origin, cleartext: false, errorPath: 'offline.html' } : { androidScheme: 'https' },
  plugins: {
    // Alerts for the app in front are already shown in the app (bell, sound), so the phone shows
    // push notifications only when the app is in the background or closed.
    PushNotifications: { presentationOptions: [] },
  },
}

export default config
