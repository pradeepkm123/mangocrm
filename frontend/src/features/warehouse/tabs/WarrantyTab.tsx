import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { get, qs } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/form'
import { ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { KEY, type WarrantyCheck } from '../types'
import { WarrantyResult } from '../WarrantyResult'

/** Warranty of any unit by its serial number or barcode (`?code=` checks one straight away, as Help links do). */
export default function WarrantyTab() {
  const [sp] = useSearchParams()
  const linked = (sp.get('code') || '').trim().slice(0, 300)
  const [text, setText] = useState(linked)
  const [code, setCode] = useState(linked.length >= 3 ? linked : '')
  // Another link while the tab is open (Help's "See its history"): check that one instead.
  const [seen, setSeen] = useState(linked)
  if (linked !== seen) {
    setSeen(linked)
    if (linked.length >= 3) {
      setText(linked)
      setCode(linked)
    }
  }
  const q = useQuery({ queryKey: [KEY, 'warranty', code], queryFn: () => get<WarrantyCheck>(`/warehouse/warranty${qs({ code })}`), enabled: code.length >= 3, retry: false })
  const typed = text.trim()

  return (
    <div className="max-w-3xl space-y-4">
      <Panel>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (typed.length >= 3) {
              if (typed === code) q.refetch()
              else setCode(typed)
            }
          }}
        >
          <Field label="Serial number or barcode" className="min-w-56 flex-1">
            <Input value={text} onChange={(e) => setText(e.target.value)} autoFocus autoComplete="off" spellCheck={false} placeholder="e.g. CV2410A00123" />
          </Field>
          <Button type="submit" disabled={typed.length < 3} loading={q.isFetching}>
            <Search className="h-4 w-4" /> Check warranty
          </Button>
        </form>
        <p className="mt-2 text-xs text-faint">Type it or scan it. A QR code’s text works too: the part before the first comma is used.</p>
      </Panel>
      {!code ? null : q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data ? <SkeletonRows rows={3} /> : <WarrantyResult r={q.data} />}
    </div>
  )
}
