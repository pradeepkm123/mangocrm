import { Fragment, useCallback, useDeferredValue, useState, type ReactNode } from 'react'
import { Segmented } from '@/components/ui/form'
import { Skeleton, SkeletonRows } from '@/components/ui/misc'
import { cn } from '@/lib/utils'
import { SearchBox } from '../billing/kit'
import { PdfViewer } from './PdfViewer'
import { CannotShow, Note, OutsideButton, ScrollBox, ZoomBar } from './ViewerParts'
import { MAX_ROWS, colName, readCsv, readDocx, readWorkbook, type Block, type Sheet } from './office'
import { useRead, useWidth } from './viewer-kit'

export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
export const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

type Props = { blob: Blob; name: string; label: string }

/**
 * The price list file on the page, whatever its type: a PDF (drawn with PDF.js), an Excel workbook or
 * CSV (as a table, every sheet, with a search box), a Word file (its text and tables), a picture or a
 * text file. Anything else gets a button to open it elsewhere. Give it a `key` per file.
 */
export function FileViewer({ mime, ...p }: Props & { mime: string }) {
  if (mime === 'application/pdf') return <PdfViewer {...p} />
  if (mime === XLSX) return <SheetViewer {...p} read={readWorkbook} what="Excel file" />
  if (mime === 'text/csv') return <SheetViewer {...p} read={readCsv} what="CSV file" />
  if (mime === DOCX) return <DocViewer {...p} />
  if (mime.startsWith('image/')) return <ImageViewer {...p} />
  if (mime === 'text/plain') return <TextViewer {...p} />
  return <CannotShow blob={p.blob} name={p.name} what="file" />
}

const count = (n: number, one: string) => `${n.toLocaleString('en-IN')} ${one}${n === 1 ? '' : 's'}`

/** `text` with every match of `q` (lower case) marked. */
function marked(text: string, q: string): ReactNode {
  if (!q) return text
  const lower = text.toLowerCase()
  const out: ReactNode[] = []
  let at = 0
  for (let i = lower.indexOf(q); i >= 0; i = lower.indexOf(q, at)) {
    out.push(text.slice(at, i), <mark key={i} className="rounded-sm bg-warn-d text-inherit ring-1 ring-warn/60">{text.slice(i, i + q.length)}</mark>)
    at = i + q.length
  }
  out.push(text.slice(at))
  return out
}

/** An Excel workbook or CSV file as a grid: column letters and row numbers like Excel, every sheet, a search box. */
function SheetViewer({ blob, name, label, read, what }: Props & { read: (b: Blob) => Promise<Sheet[]>; what: string }) {
  const got = useRead(blob, read)
  const [tab, setTab] = useState('0')
  const [find, setFind] = useState('')
  const [zoom, setZoom] = useState(1)
  const q = useDeferredValue(find.trim().toLowerCase())
  if (got?.failed) return <CannotShow blob={blob} name={name} what={what} />
  const sheets = got?.data
  const sheet = sheets?.[Number(tab)] ?? sheets?.[0]
  const hit = (r: Sheet['rows'][number]) => r.cells.some((c) => c.text.toLowerCase().includes(q))
  const found = sheet && q ? sheet.rows.filter(hit).length : 0
  // While searching, the first row (usually the column names) stays, then the rows that match.
  const rows = sheet && q ? (found ? sheet.rows.filter((r, i) => i === 0 || hit(r)) : []) : sheet?.rows
  const cols = Array.from({ length: sheet?.cols ?? 0 }, (_, i) => i)
  const status = !sheet ? `Opening the ${what}…` : q ? `${count(found, 'row')} of ${count(sheet.rows.length, 'row')} match` : count(sheet.total, 'row')
  return (
    <div>
      <ZoomBar status={status} zoom={zoom} onZoom={setZoom} ready={!!sheet} reset="Normal size">
        <SearchBox value={find} onChange={setFind} placeholder="Find in the price list…" className="max-w-sm basis-full sm:basis-auto" />
      </ZoomBar>
      {sheets && sheets.length > 1 && (
        <div className="overflow-x-auto border-b border-line px-4 py-2">
          <Segmented label="Sheets" value={String(sheets.indexOf(sheet!))} onChange={setTab} options={sheets.map((s, i) => ({ value: String(i), label: s.name }))} />
        </div>
      )}
      {sheet && sheet.total > sheet.rows.length && (
        <Note action={<OutsideButton blob={blob} name={name} variant="ghost" />}>
          Showing the first {MAX_ROWS.toLocaleString('en-IN')} rows of {sheet.total.toLocaleString('en-IN')}. Open the whole file to see the rest.
        </Note>
      )}
      <ScrollBox label={sheet ? `${label}, sheet ${sheet.name}` : label} className="bg-surface">
        {!sheet || !rows ? (
          <div className="p-4">
            <SkeletonRows rows={8} />
          </div>
        ) : !rows.length ? (
          <p className="px-6 py-14 text-center text-[13px] text-dim">{q ? `No row has “${find.trim()}” in it.` : 'This sheet is empty.'}</p>
        ) : (
          <table className="w-max border-separate border-spacing-0" style={{ fontSize: 13 * zoom }}>
            <thead>
              <tr>
                <th className="sticky left-0 top-0 z-20 border-b border-r border-line bg-s2" aria-label="Row number" />
                {cols.map((i) => (
                  <th key={i} scope="col" className="sticky top-0 z-10 min-w-[4em] border-b border-r border-line bg-s2 px-2 py-1 text-center text-[0.85em] font-bold text-faint">
                    {colName(i)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.n} className="hover:bg-s2/60">
                  <th scope="row" className="sticky left-0 z-10 border-b border-r border-line bg-s2 px-2 py-1 text-right text-[0.85em] font-bold tabular-nums text-faint">
                    {r.n}
                  </th>
                  {cols.map((i) => {
                    const c = r.cells[i]
                    return (
                      <td key={i} className={cn('border-b border-r border-line px-2 py-1 align-top', c?.num ? 'whitespace-nowrap text-right tabular-nums' : 'whitespace-pre-wrap break-words')}>
                        {/* Columns take the width they need; long text wraps at about 28 characters' width. */}
                        {c && <div className="max-w-[28em]">{marked(c.text, q)}</div>}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </ScrollBox>
    </div>
  )
}

/** The white sheet of paper a Word or text file is shown on (white in dark mode too, like the PDF pages). */
function Paper({ zoom, size = 14, children }: { zoom: number; size?: number; children: ReactNode }) {
  return (
    <div className="p-3 md:p-4">
      <div className="mx-auto rounded-md bg-white px-5 py-6 text-[#1f2328] shadow-panel md:px-12 md:py-10" style={{ fontSize: size * zoom, maxWidth: 860 * zoom }}>
        {children}
      </div>
    </div>
  )
}

const numberish = (t: string) => /^[\s₹$€£]*(Rs\.?\s*)?-?[\d,]*\.?\d+\s*%?$/i.test(t)

function DocBlock({ b }: { b: Block }) {
  if (b.kind === 'table')
    return (
      <div className="my-4 overflow-x-auto">
        <table className="w-full border-collapse text-[0.95em]">
          <tbody>
            {b.rows.map((row, i) => (
              <tr key={i} className={cn(i === 0 && b.rows.length > 1 && 'bg-[#f6f8fa] font-bold')}>
                {row.map((cell, j) => (
                  <td key={j} className={cn('border border-[#d0d7de] px-2 py-1 align-top', numberish(cell) ? 'whitespace-nowrap text-right tabular-nums' : 'whitespace-pre-wrap')}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  const text = b.runs.map((r, i) => (r.bold ? <b key={i}>{r.text}</b> : <Fragment key={i}>{r.text}</Fragment>))
  if (b.style === 'title') return <h2 className="mb-3 text-[1.8em] font-extrabold leading-tight">{text}</h2>
  if (b.style === 'h1') return <h3 className="mb-2 mt-5 text-[1.35em] font-bold leading-snug">{text}</h3>
  if (b.style === 'h2') return <h4 className="mb-2 mt-4 text-[1.12em] font-bold leading-snug">{text}</h4>
  return <p className="mb-2 min-h-[1em] whitespace-pre-wrap leading-relaxed">{text}</p>
}

/** A Word (.docx) file: its headings, text and tables on a page. Pictures are left out, and it says so. */
function DocViewer({ blob, name, label }: Props) {
  const got = useRead(blob, readDocx)
  const [zoom, setZoom] = useState(1)
  if (got?.failed) return <CannotShow blob={blob} name={name} what="Word file" />
  const doc = got?.data
  return (
    <div>
      <ZoomBar status={doc ? 'Word file' : 'Opening the Word file…'} zoom={zoom} onZoom={setZoom} ready={!!doc} reset="Normal size" />
      {doc?.pictures && <Note action={<OutsideButton blob={blob} name={name} variant="ghost" />}>Pictures in this Word file are not shown here.</Note>}
      <ScrollBox label={label}>
        {!doc ? (
          <div className="mx-auto max-w-[720px] p-4">
            <Skeleton className="aspect-[1/1.414] w-full rounded-lg" />
          </div>
        ) : !doc.blocks.length ? (
          <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
            <p className="text-[13px] text-dim">This Word file has no text to show here.</p>
            <OutsideButton blob={blob} name={name} />
          </div>
        ) : (
          <Paper zoom={zoom}>
            {doc.blocks.map((b, i) => (
              <DocBlock key={i} b={b} />
            ))}
          </Paper>
        )}
      </ScrollBox>
    </div>
  )
}

/** A picture (a photo or scan of the price list): fits the width, never blown up past its own size. */
function ImageViewer({ blob, name, label }: Props) {
  const [natural, setNatural] = useState(0)
  const [failed, setFailed] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  const width = useWidth(box)
  // The picture's address lives as long as the <img>.
  const show = useCallback(
    (img: HTMLImageElement | null) => {
      if (!img) return
      const url = URL.createObjectURL(blob)
      img.src = url
      return () => URL.revokeObjectURL(url)
    },
    [blob],
  )
  if (failed) return <CannotShow blob={blob} name={name} what="picture" />
  const fit = natural && width ? Math.min(natural, width - 32) : 0
  return (
    <div>
      <ZoomBar status={natural ? 'Picture' : 'Opening the picture…'} zoom={zoom} onZoom={setZoom} ready={!!natural} reset="Fit" />
      <ScrollBox label={label} boxRef={setBox}>
        {!fit && (
          <div className="mx-auto max-w-[720px] p-4">
            <Skeleton className="aspect-[4/3] w-full rounded-lg" />
          </div>
        )}
        <div className={cn('w-max min-w-full p-4', !fit && 'h-0 overflow-hidden p-0')}>
          <img
            ref={show}
            alt={label}
            onLoad={(e) => setNatural(e.currentTarget.naturalWidth || 1)}
            onError={() => setFailed(true)}
            className="mx-auto block h-auto max-w-none rounded-md bg-white shadow-panel"
            style={{ width: fit ? Math.round(fit * zoom) : 0 }}
          />
        </div>
      </ScrollBox>
    </div>
  )
}

/** Text files this big are cut short on the page (the whole file opens elsewhere). */
const MAX_TEXT = 300_000
const readText = (b: Blob) => b.text()

/** A plain text file, as written (line breaks and spacing kept). */
function TextViewer({ blob, name, label }: Props) {
  const got = useRead(blob, readText)
  const [zoom, setZoom] = useState(1)
  if (got?.failed) return <CannotShow blob={blob} name={name} what="text file" />
  const text = got?.data
  const lines = text ? text.replace(/\r?\n$/, '').split('\n').length : 0
  return (
    <div>
      <ZoomBar status={text === undefined ? 'Opening the text file…' : count(lines, 'line')} zoom={zoom} onZoom={setZoom} ready={text !== undefined} reset="Normal size" />
      {text && text.length > MAX_TEXT && <Note action={<OutsideButton blob={blob} name={name} variant="ghost" />}>This file is long, so only its start is shown here.</Note>}
      <ScrollBox label={label}>
        {text === undefined ? (
          <div className="p-4">
            <SkeletonRows rows={8} />
          </div>
        ) : (
          <Paper zoom={zoom} size={13}>
            <pre className="whitespace-pre-wrap break-words font-mono leading-relaxed">{text.slice(0, MAX_TEXT).replace(/^\uFEFF/, '') || 'This file is empty.'}</pre>
          </Paper>
        )}
      </ScrollBox>
    </div>
  )
}
