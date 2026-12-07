import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { cn } from '@/lib/utils'

export type MapPoint = { lat: number; lng: number; label?: string; color?: string }

/**
 * OpenStreetMap view (Leaflet). Load it lazily so Leaflet stays out of the main bundle:
 *   const MapView = lazy(() => import('@/components/map'))
 * Markers are circle markers (no image assets). `path` draws a route polyline (e.g. a field
 * day's GPS track). The view fits all points and the path.
 */
export default function MapView({ points = [], path = [], height = 320, className }: { points?: MapPoint[]; path?: { lat: number; lng: number }[]; height?: number; className?: string }) {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<L.Map | null>(null)
  const layer = useRef<L.LayerGroup | null>(null)

  useEffect(() => {
    if (!el.current || map.current) return
    map.current = L.map(el.current, { zoomControl: true, attributionControl: true }).setView([20.6, 78.9], 4) // India
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map.current)
    layer.current = L.layerGroup().addTo(map.current)
    return () => {
      map.current?.remove()
      map.current = null
    }
  }, [])

  useEffect(() => {
    const m = map.current, g = layer.current
    if (!m || !g) return
    g.clearLayers()
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#6d4aff'
    const bounds: L.LatLngExpression[] = []
    if (path.length > 1) {
      L.polyline(path.map((p) => [p.lat, p.lng] as [number, number]), { color: accent, weight: 3, opacity: 0.8 }).addTo(g)
      path.forEach((p) => bounds.push([p.lat, p.lng]))
    }
    for (const p of points) {
      const mk = L.circleMarker([p.lat, p.lng], { radius: 8, color: '#fff', weight: 2, fillColor: p.color || accent, fillOpacity: 1 }).addTo(g)
      if (p.label) mk.bindTooltip(p.label)
      bounds.push([p.lat, p.lng])
    }
    if (bounds.length === 1) m.setView(bounds[0], 15)
    else if (bounds.length > 1) m.fitBounds(L.latLngBounds(bounds), { padding: [24, 24], maxZoom: 16 })
    setTimeout(() => m.invalidateSize(), 0)
  }, [points, path])

  return <div ref={el} style={{ height }} className={cn('z-0 overflow-hidden rounded-xl border border-line', className)} role="region" aria-label="Map" />
}
