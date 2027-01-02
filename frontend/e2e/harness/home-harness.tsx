/**
 * A tiny page for e2e/hrms-home.spec.ts: it mounts the landing page's layout components (AreaLanding) with any
 * cards the test hands it, so the spec can try 1 to 14 cards, 1 to 8 tiles and very long words, which the
 * real page cannot be made to show (its cards and tile labels are fixed in HrmsHome.tsx). It is compiled by
 * the spec itself; nothing here is part of the app.
 */
import '@/index.css'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { Boxes } from 'lucide-react'
import { PageHeader } from '@/components/ui/misc'
import { AreaLanding } from '@/features/hrms/AreaCards'

type Tile = { label: string; value: string | number; tone?: 'warn' | 'ok' }
type Card = { section: string; title: string; text: string; tiles: Tile[] }
type Recent = { id: string; action: string; summary: string; userName: string | null; createdAt: string }

let root: Root | undefined

;(window as unknown as { mountHome: (el: HTMLElement, cards: Card[], recent: Recent[]) => void }).mountHome = (el, cards, recent) => {
  root?.unmount()
  root = createRoot(el)
  const areas = cards.map((c, i) => ({ to: `/hrms/x${i}`, icon: Boxes, section: c.section as never, title: c.title, text: c.text, stats: c.tiles.map((t) => ({ label: t.label, value: t.value, tone: t.tone })) }))
  root.render(
    <MemoryRouter>
      <div className="page-in @container mx-auto w-full max-w-[1680px]">
        <PageHeader kicker="HR" title="Human Resources" subtitle="Test page" />
        <AreaLanding areas={areas} recent={recent} />
      </div>
    </MemoryRouter>,
  )
}
