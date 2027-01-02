import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FileText, X } from 'lucide-react'
import { api, qs } from '@/lib/api'
import type { Page } from '@/lib/types'
import { AttachButton } from '@/components/media'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/form'

/** What distributors and dealers see on a product's page, besides its pictures, description and specifications. */
export type Attached = { fileId: string; name: string }
export type PageValue = { series: string; sellingPoints: string; manuals: Attached[]; installDocs: Attached[]; accessories: { id: string; name: string }[] }
export const blankPage: PageValue = { series: '', sellingPoints: '', manuals: [], installDocs: [], accessories: [] }

function Documents({ label, value, onChange }: { label: string; value: Attached[]; onChange: (v: Attached[]) => void }) {
  return (
    <Field label={label} hint="PDF files, up to 10 MB each." className="sm:col-span-2">
      <div className="grid gap-1.5">
        {value.map((d) => (
          <div key={d.fileId} className="flex items-center gap-2">
            <FileText className="h-4 w-4 shrink-0 text-faint" aria-hidden />
            <Input className="min-w-0 flex-1" value={d.name} maxLength={160} aria-label={`Name of ${d.name}`} onChange={(e) => onChange(value.map((x) => (x.fileId === d.fileId ? { ...x, name: e.target.value } : x)))} />
            <Button variant="ghost" size="icon" onClick={() => onChange(value.filter((x) => x.fileId !== d.fileId))} aria-label={`Remove ${d.name}`}>
              <X className="h-4 w-4" />
            </Button>
          </div>
        ))}
        {value.length < 10 && (
          <div>
            <AttachButton purpose="product.document" accept="application/pdf" label={`Add to ${label.toLowerCase()}`} onUploaded={(f) => onChange([...value, { fileId: f.id, name: f.name.replace(/\.pdf$/i, '').slice(0, 160) }])} />
          </div>
        )}
      </div>
    </Field>
  )
}

function Accessories({ value, onChange, selfId }: { value: PageValue['accessories']; onChange: (v: PageValue['accessories']) => void; selfId?: string }) {
  const [q, setQ] = useState('')
  const found = useQuery({ queryKey: ['billing', 'products', 'accessory', q], queryFn: () => api<Page<{ id: string; name: string }>>(`/products${qs({ q, limit: 8 })}`), enabled: q.trim().length >= 2 })
  const choices = (found.data?.data || []).filter((p) => p.id !== selfId && !value.some((a) => a.id === p.id))
  return (
    <Field label="Accessories" hint="Products of yours that go with this one." className="sm:col-span-2">
      <div className="grid gap-1.5">
        <div className="flex flex-wrap gap-1.5">
          {value.map((a) => (
            <span key={a.id} className="inline-flex items-center gap-1 rounded-full border border-line py-1 pl-3 pr-1 text-[12.5px] font-semibold">
              {a.name}
              <button type="button" className="grid h-6 w-6 place-items-center rounded-full hover:bg-hover" onClick={() => onChange(value.filter((x) => x.id !== a.id))} aria-label={`Remove accessory ${a.name}`}>
                <X className="h-3.5 w-3.5" />
              </button>
            </span>
          ))}
        </div>
        {value.length < 20 && <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a product to add" aria-label="Search an accessory" />}
        {q.trim().length >= 2 &&
          choices.map((p) => (
            <Button key={p.id} variant="soft" size="sm" className="w-fit" onClick={() => { onChange([...value, { id: p.id, name: p.name }]); setQ('') }}>
              {p.name}
            </Button>
          ))}
      </div>
    </Field>
  )
}

export function PageFields({ value, onChange, selfId }: { value: PageValue; onChange: (v: PageValue) => void; selfId?: string }) {
  const set = (p: Partial<PageValue>) => onChange({ ...value, ...p })
  return (
    <>
      <Field label="Series" hint="Products of one series sit on one row for dealers. Blank: grouped by brand." className="sm:col-span-2">
        <Input value={value.series} onChange={(e) => set({ series: e.target.value })} maxLength={80} />
      </Field>
      <Field label="Selling points" hint="One on each line." className="sm:col-span-2">
        <Textarea value={value.sellingPoints} onChange={(e) => set({ sellingPoints: e.target.value })} maxLength={2000} />
      </Field>
      <Documents label="User manual" value={value.manuals} onChange={(manuals) => set({ manuals })} />
      <Documents label="Installation documents" value={value.installDocs} onChange={(installDocs) => set({ installDocs })} />
      <Accessories value={value.accessories} onChange={(accessories) => set({ accessories })} selfId={selfId} />
    </>
  )
}
