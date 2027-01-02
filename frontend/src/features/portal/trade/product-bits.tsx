import { useRef, useState } from 'react'
import { FileText, Package } from 'lucide-react'
import { cn } from '@/lib/utils'

/** What a product's page is made of, shared by the partner's page and the page a shared link opens. */
export type Doc = { name: string; url: string }
export type Spec = { group: string; name: string; value: string }
export type About = { series: string; photos: string[]; sellingPoints: string; description: string; specs: Spec[]; manuals: Doc[]; installDocs: Doc[] }

export function Picture({ src, className }: { src: string | null | undefined; className?: string }) {
  return src ? (
    <img src={src} alt="" loading="lazy" className={cn('w-full rounded-xl bg-white object-contain', className)} />
  ) : (
    <span className={cn('grid w-full place-items-center rounded-xl bg-s2 text-faint', className)}>
      <Package className="h-8 w-8" aria-hidden />
    </span>
  )
}

/** The product's pictures, swiped or pressed through, with a dot for each. */
export function Carousel({ photos, name }: { photos: string[]; name: string }) {
  const track = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState(0)
  if (!photos.length) return <Picture src={null} className="aspect-[4/3] max-h-[380px]" />
  return (
    <div>
      <div
        ref={track}
        onScroll={(e) => setAt(Math.round(e.currentTarget.scrollLeft / Math.max(1, e.currentTarget.clientWidth)))}
        className="flex snap-x snap-mandatory overflow-x-auto rounded-xl bg-white [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {photos.map((src, i) => (
          <img key={src} src={src} alt={`${name}, picture ${i + 1} of ${photos.length}`} className="aspect-[4/3] max-h-[380px] w-full shrink-0 snap-center object-contain" />
        ))}
      </div>
      {photos.length > 1 && (
        <div className="mt-2 flex justify-center gap-1">
          {photos.map((src, i) => (
            <button key={src} type="button" aria-label={`Picture ${i + 1}`} aria-current={at === i} onClick={() => track.current?.scrollTo({ left: i * track.current.clientWidth, behavior: 'smooth' })} className="grid h-6 place-items-center px-1">
              <span className={cn('h-2 rounded-full', at === i ? 'w-6 bg-accent' : 'w-2 bg-line')} />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export type Tab = { key: string; label: string; body: React.ReactNode }

/** The page's tabs in one row that scrolls sideways. */
export function Tabs({ tabs }: { tabs: Tab[] }) {
  const [on, setOn] = useState(tabs[0].key)
  const shown = tabs.find((t) => t.key === on) || tabs[0]
  return (
    <section>
      <div role="tablist" aria-label="About this product" className="flex gap-1 overflow-x-auto pb-1 [scrollbar-width:thin]">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={shown.key === t.key}
            onClick={(e) => {
              setOn(t.key)
              e.currentTarget.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' })
            }}
            className={cn('press shrink-0 whitespace-nowrap rounded-full px-4 py-2 text-[13px] font-bold', shown.key === t.key ? 'bg-accent text-accent-fg' : 'text-dim hover:bg-hover')}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-label={shown.label} className="pt-3">
        {shown.body}
      </div>
    </section>
  )
}

export const Nothing = () => <p className="py-6 text-center text-[13.5px] text-faint">Nothing added yet.</p>

const Documents = ({ docs }: { docs: Doc[] }) =>
  !docs.length ? (
    <Nothing />
  ) : (
    <ul className="grid gap-2 sm:grid-cols-2">
      {docs.map((d) => (
        <li key={d.url}>
          <a href={d.url} target="_blank" rel="noreferrer" className="press flex items-center gap-3 rounded-panel border border-card-line bg-surface p-3 shadow-panel">
            <span className="grid h-12 w-11 shrink-0 place-items-center rounded-lg bg-accent text-accent-fg">
              <FileText className="h-5 w-5" aria-hidden />
            </span>
            <span className="min-w-0 text-[13.5px] font-semibold [overflow-wrap:anywhere]">{d.name}</span>
          </a>
        </li>
      ))}
    </ul>
  )

function Specifications({ specs }: { specs: Spec[] }) {
  if (!specs.length) return <Nothing />
  const groups = [...new Set(specs.map((s) => s.group))]
  return (
    <div className="space-y-4">
      {groups.map((g) => (
        <div key={g}>
          {g && <h3 className="mb-1 text-[14px] font-extrabold">{g}</h3>}
          <dl className="divide-y divide-line rounded-panel border border-card-line bg-surface px-4 shadow-panel">
            {specs
              .filter((s) => s.group === g)
              .map((s) => (
                <div key={s.name} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3 py-2 text-[13px] [overflow-wrap:anywhere]">
                  <dt className="text-dim">{s.name}</dt>
                  <dd className="border-l border-line pl-3 font-semibold">{s.value || 'Yes'}</dd>
                </div>
              ))}
          </dl>
        </div>
      ))}
    </div>
  )
}

const text = 'whitespace-pre-line text-[13.5px] leading-relaxed [overflow-wrap:anywhere]'

/** The tabs of what describes a product; `accessories` only where there is a catalogue to open them in. */
export function aboutTabs(a: About, accessories?: React.ReactNode): Tab[] {
  const points = a.sellingPoints.split('\n').map((l) => l.trim()).filter(Boolean)
  return [
    {
      key: 'selling',
      label: 'Selling Points',
      body: points.length ? (
        <ul className="list-disc space-y-1.5 pl-5 text-[13.5px] [overflow-wrap:anywhere]">
          {points.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      ) : (
        <Nothing />
      ),
    },
    { key: 'specs', label: 'Specifications', body: <Specifications specs={a.specs} /> },
    { key: 'description', label: 'Product Description', body: a.description ? <p className={text}>{a.description}</p> : <Nothing /> },
    { key: 'manual', label: 'User Manual', body: <Documents docs={a.manuals} /> },
    ...(accessories !== undefined ? [{ key: 'accessories', label: 'Accessories', body: accessories }] : []),
    { key: 'install', label: 'Installation Documents', body: <Documents docs={a.installDocs} /> },
  ]
}
