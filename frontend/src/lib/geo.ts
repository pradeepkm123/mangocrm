export type GeoPoint = { lat: number; lng: number; accuracy?: number; at?: string }

/** Browser geolocation as a promise, with messages people can act on. Requires HTTPS (or localhost). */
export function getPosition(opts: PositionOptions = { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 }): Promise<GeoPoint> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) return reject(new Error('This device does not support location.'))
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy), at: new Date(p.timestamp).toISOString() }),
      (e) =>
        reject(
          new Error(
            e.code === e.PERMISSION_DENIED
              ? 'Location permission is blocked. Allow location for this site in your browser settings and try again.'
              : e.code === e.TIMEOUT
                ? 'Could not get your location in time. Move to an open area and try again.'
                : 'Your location is not available right now.',
          ),
        ),
      opts,
    )
  })
}

/** Watch position changes; returns a function that stops watching. */
export function watchPosition(onPoint: (p: GeoPoint) => void, onError?: (e: Error) => void) {
  if (!('geolocation' in navigator)) {
    onError?.(new Error('This device does not support location.'))
    return () => {}
  }
  const id = navigator.geolocation.watchPosition(
    (p) => onPoint({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy), at: new Date(p.timestamp).toISOString() }),
    () => onError?.(new Error('Location tracking stopped.')),
    { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 },
  )
  return () => navigator.geolocation.clearWatch(id)
}

/** Great-circle distance in kilometres. */
export function haversineKm(a: GeoPoint, b: GeoPoint) {
  const R = 6371
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat)
  const dLng = toRad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

export const mapsLink = (p: GeoPoint) => `https://www.google.com/maps?q=${p.lat},${p.lng}`
