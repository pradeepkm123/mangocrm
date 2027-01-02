/* oxlint-disable react/only-export-components -- an entry script of the contrast test (nothing imports it, so fast refresh never sees it) */
/**
 * A page of every shared piece of the interface, for e2e/ui-contrast.spec.ts: the badges, buttons, links, field hints, table headers and
 * the like, drawn by the real components with the app's own stylesheet, on the bare page, in a card, in a side sheet, in a dialog and as
 * toasts. The spec reads the contrast of what is painted, so a colour that falls short shows up here wherever it is used.
 * It is compiled by the spec itself; nothing here is part of the app.
 */
import '@/index.css'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, Link } from 'react-router-dom'
import { toast } from 'sonner'
import { Search } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Dialog, Sheet } from '@/components/ui/dialog'
import { Checkbox, Field, Input, Segmented, Select, Switch, Textarea } from '@/components/ui/form'
import { Badge, Empty, ErrorState, KV, PageHeader, Pagination, Panel, StatTabs, type Tone } from '@/components/ui/misc'
import { AppToaster } from '@/components/ui/toaster'

type Row = { id: string; name: string; status: string; when: string }
const ROWS: Row[] = [
  { id: '1', name: 'Laptop for the field team', status: 'Draft', when: '3 Jan 2027' },
  { id: '2', name: 'Second monitor', status: 'Needs confirmation', when: '4 Jan 2027' },
]
const COLUMNS: Column<Row>[] = [
  { key: 'name', header: 'Asset', fixed: true, sort: 'name', cell: (r) => <b>{r.name}</b> },
  { key: 'status', header: 'Status', cell: (r) => <Badge tone="warn">{r.status}</Badge> },
  { key: 'when', header: 'Added on', cell: (r) => r.when },
]
const TONES: Tone[] = ['neutral', 'ok', 'bad', 'warn', 'info', 'accent']

function Kit() {
  return (
    <div className="space-y-5 p-1" data-kit>
      <section aria-label="Badges" className="flex flex-wrap items-center gap-2">
        {TONES.map((t) => <Badge key={t} tone={t}>{t === 'neutral' ? 'Draft' : t === 'warn' ? 'Needs confirmation' : t === 'accent' ? 'Typed by HR' : `A ${t} badge`}</Badge>)}
      </section>
      <section aria-label="Buttons" className="flex flex-wrap items-center gap-2">
        <Button variant="primary">Primary</Button>
        <Button variant="dark">Dark</Button>
        <Button variant="secondary">Secondary</Button>
        <Button variant="ghost">Ghost</Button>
        <Button variant="ghost" className="text-bad">Ghost remove</Button>
        <Button variant="danger">Danger</Button>
        <Button variant="soft">Soft</Button>
        <Button variant="primary" size="sm">Small primary</Button>
        <Button variant="danger" size="sm">Small danger</Button>
        <Button variant="secondary" size="icon" aria-label="Search"><Search className="h-4 w-4" /></Button>
      </section>
      <section aria-label="On a banner" className="flex flex-wrap items-center gap-2 rounded-2xl bg-[image:var(--brand-grad)] p-3">
        <Button variant="light">On a banner</Button>
      </section>
      <section aria-label="Links" className="flex flex-wrap items-center gap-4 text-[13.5px]">
        <Link to="/x" className="font-bold text-accent underline">Open the asset</Link>
        <Link to="/x" className="text-xs font-bold text-accent hover:underline">See the whole history</Link>
        <span className="text-accent">Accent words</span>
        <span className="text-ok">Everything is fine</span>
        <span className="text-warn">A warning</span>
        <span className="text-bad">Something is wrong</span>
        <span className="text-info">Some information</span>
        <span className="text-dim">Dim words</span>
        <span className="text-faint">Faint words</span>
      </section>
      <section aria-label="Fields" className="grid gap-3 sm:grid-cols-2">
        <Field label="Subject" hint="12/150"><Input placeholder="In a few words" /></Field>
        <Field label="Description" hint="0/2000. A new line starts a new paragraph."><Textarea rows={2} placeholder="Tell us more" /></Field>
        <Field label="Kind" error="Choose what this is about"><Select defaultValue=""><option value="">Choose…</option><option>One</option></Select></Field>
        <div className="space-y-2"><Checkbox checked onChange={() => undefined} label="A ticked box" /><Switch checked={false} onChange={() => undefined} label="A switch" hint="What it does, in a few words" /></div>
      </section>
      <section aria-label="Table"><DataTable id="kit" rows={ROWS} columns={COLUMNS} sort="name" onSort={() => undefined} onRowClick={() => undefined} /></section>
      <section aria-label="Pieces" className="space-y-3">
        <Segmented value="a" onChange={() => undefined} label="Switch" options={[{ value: 'a', label: 'Chosen' }, { value: 'b', label: 'Other' }, { value: 'c', label: 'Not offered', disabled: true }]} />
        <StatTabs items={[{ key: 'a', label: 'Open', value: 4 }, { key: 'b', label: 'Closed', value: 12, color: 'var(--ok)' }]} active="a" onSelect={() => undefined} />
        <dl className="grid grid-cols-2 gap-3"><KV k="Held by" v="Asha Rao" /><KV k="Serial" v="DL5440-7K2M91" /></dl>
        <Pagination page={2} pages={4} total={75} onPage={() => undefined} />
        <ErrorState error={new Error('The server did not answer')} onRetry={() => undefined} />
        <Empty title="Nothing here yet">A list that has nothing to show says so in a few words.</Empty>
      </section>
    </div>
  )
}

let root: Root | undefined

/** Draws the kit in one of the places the app shows things: the page itself, a card, a side sheet, a dialog, or as a stack of toasts. */
;(window as unknown as { mountKit: (el: HTMLElement, where: string) => void }).mountKit = (el, where) => {
  root?.unmount()
  root = createRoot(el)
  const inner =
    where === 'card' ? (
      <Panel title="A card">
        <Kit />
      </Panel>
    ) : where === 'sheet' ? (
      <Sheet open onOpenChange={() => undefined} title="A side sheet" description="Details of one record" footer={<Button variant="secondary">Close</Button>}>
        <Kit />
      </Sheet>
    ) : where === 'dialog' ? (
      <Dialog open onOpenChange={() => undefined} className="max-w-3xl" title="A dialog" description="One thing to decide" footer={<><Button variant="secondary">Cancel</Button><Button>Confirm</Button></>}>
        <Kit />
      </Dialog>
    ) : where === 'toasts' ? (
      <>
        <AppToaster />
        <PageHeader title="Toasts" />
      </>
    ) : (
      <>
        <PageHeader kicker="Kicker" title="A page" subtitle="What the page is for" />
        <Kit />
      </>
    )
  root.render(<MemoryRouter>{inner}</MemoryRouter>)
  if (where === 'toasts') {
    setTimeout(() => {
      toast('A plain toast', { description: 'With a line under it', duration: Infinity })
      toast.success('Saved. Nothing is emailed.', { description: 'It is in the list now', duration: Infinity })
      toast.error('Could not save', { description: 'Try again in a minute', duration: Infinity })
      toast.warning('The last one is still open', { duration: Infinity })
      toast.info('A new version is ready', { duration: Infinity })
    }, 50)
  }
}
