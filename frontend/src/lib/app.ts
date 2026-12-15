/**
 * True inside the MangoFlo Android app. The app injects `window.Capacitor` before the page loads,
 * so this needs no import; the native code itself (`./native`) is loaded only inside the app.
 */
export const isApp = (): boolean =>
  typeof window !== 'undefined' && Boolean((window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor?.isNativePlatform?.())

export const loadNative = () => import('./native')
