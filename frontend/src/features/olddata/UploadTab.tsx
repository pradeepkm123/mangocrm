import { useEffect, useRef, useState, type DragEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Camera, CheckCircle2, ImagePlus, Loader2, Upload, X } from 'lucide-react'
import { api, del, post } from '@/lib/api'
import { fmtBytes, shrinkImage } from '@/lib/files'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Field, Input, Textarea } from '@/components/ui/form'
import { ErrorState, Panel, Skeleton } from '@/components/ui/misc'
import { Callout, ChoiceChips, FileIcon, WRAP } from './ui'
import { useFocusTarget } from './hooks'
import { cleanName, checkFile, extOf, groupOf, plural, useOldMeta } from './util'
import type { KindKey, Meta, OwnUpload, StoredFile } from './types'

/**
 * Send in old data: what it is, the files, and a few words about it. Each file is looked at before it is sent (its kind, its size and its
 * first bytes) and told to the person in the server's own words when it would be refused; the server looks again at the whole file. The
 * files go one at a time to the server (a file that failed is told, the others stay sent) and only then are they named in one upload.
 * Nothing says "sent" before the server has said it.
 */

/** A phone's photograph over the limit is made smaller to fit, a few times over the size of the screen it is read on. */
const PHOTO = { side: 2400, quality: 0.85 }

type ItemStatus = 'checking' | 'ready' | 'refused' | 'sending' | 'sent' | 'failed'
type Item = { key: number; file: File; name: string; status: ItemStatus; problem?: string; stored?: StoredFile }

/** A picture over the size limit is re-made smaller when that is enough to fit; anything else goes on as it is (and is refused with its size). */
async function fitPhoto(file: File, max: number): Promise<File> {
  if (file.size <= max || !/^image\/(jpeg|png|webp)$/.test(file.type)) return file
  const blob = await shrinkImage(file, PHOTO.side, PHOTO.quality)
  if (blob === file || blob.size > max) return file
  return new File([blob], `${file.name.replace(/\.\w+$/, '')}.jpg`, { type: blob.type, lastModified: file.lastModified })
}

/** One file to the server: the file, its purpose and its own name (UTF-8: the name in the multipart header is not trusted). */
async function sendOne(file: File, up: Meta['upload']) {
  const form = new FormData()
  form.append('purpose', up.purpose)
  form.append(up.nameField, file.name)
  form.append(up.fileField, file, file.name)
  return (await api<{ data: StoredFile }>('/files', { method: 'POST', form })).data
}

export function UploadTab({ active, onSeeMine }: { active: boolean; onSeeMine: () => void }) {
  const qc = useQueryClient()
  const metaQ = useOldMeta()
  const meta = metaQ.data

  const [kind, setKind] = useState<KindKey | ''>('')
  const [kindError, setKindError] = useState('')
  const [party, setParty] = useState('')
  const [period, setPeriod] = useState('')
  const [note, setNote] = useState('')
  const [items, setItems] = useState<Item[]>([])
  const [notice, setNotice] = useState('')
  const [problem, setProblem] = useState('')
  const [sending, setSending] = useState(false)
  const [progress, setProgress] = useState('')
  const [drag, setDrag] = useState(false)
  const [done, setDone] = useState<{ kindLabel: string; files: number } | null>(null)

  const running = useRef(false)
  const nextKey = useRef(1)
  const itemsRef = useRef<Item[]>([])
  useEffect(() => {
    itemsRef.current = items
  })
  const chooser = useRef<HTMLInputElement>(null)
  const dropZone = useRef<HTMLButtonElement>(null)
  const camera = useRef<HTMLInputElement>(null)
  const gallery = useRef<HTMLInputElement>(null)
  const kinds = useRef<HTMLDivElement>(null)
  const result = useFocusTarget<HTMLHeadingElement>()

  // Files that reached the server and were never put in an upload are taken back when the person leaves the page.
  useEffect(
    () => () => {
      for (const i of itemsRef.current) if (i.stored) del(`/files/${i.stored.id}`).catch(() => undefined)
    },
    [],
  )

  // A file dropped beside the zone would be opened by the browser in place of this page, and everything chosen so far would be lost: while the
  // form is shown, a file dropped anywhere on the page is taken as dropped on the zone.
  const shown = useRef(false)
  const take = useRef<(files: File[]) => void>(() => undefined)
  useEffect(() => {
    if (!active) return
    const files = (e: globalThis.DragEvent) => Array.from(e.dataTransfer?.types || []).includes('Files')
    const over = (e: globalThis.DragEvent) => {
      if (files(e)) e.preventDefault()
    }
    const drop = (e: globalThis.DragEvent) => {
      if (!files(e)) return
      e.preventDefault()
      if (shown.current) take.current(Array.from(e.dataTransfer?.files || []))
    }
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    return () => {
      window.removeEventListener('dragover', over)
      window.removeEventListener('drop', drop)
    }
  }, [active])

  const patch = (key: number, p: Partial<Item>) => setItems((list) => list.map((i) => (i.key === key ? { ...i, ...p } : i)))

  const addFiles = async (chosen: File[]) => {
    if (!meta || !chosen.length) return
    if (running.current) {
      // What is added while the others are on their way would not be in that upload, and would be cleared with it.
      setNotice('Files cannot be added while the others are being sent. Wait for the result, then add more.')
      return
    }
    setNotice('')
    setProblem('')
    const have = itemsRef.current
    const room = meta.limits.files - have.length
    const fresh: Item[] = []
    let over = 0
    let same = 0
    for (const f of chosen) {
      if (have.concat(fresh).some((i) => i.file.name === f.name && i.file.size === f.size && i.file.lastModified === f.lastModified)) {
        same += 1
        continue
      }
      if (fresh.length >= room) {
        over += 1
        continue
      }
      fresh.push({ key: nextKey.current++, file: f, name: cleanName(f.name), status: 'checking' })
    }
    const said = [over ? `Only ${meta.limits.files} files go in one upload: ${plural(over, 'file')} ${over === 1 ? 'was' : 'were'} not added.` : '', same ? `${plural(same, 'file')} ${same === 1 ? 'was' : 'were'} already on the list.` : ''].filter(Boolean)
    setNotice(said.join(' '))
    if (!fresh.length) return
    setItems((l) => [...l, ...fresh])
    await Promise.all(
      fresh.map(async (it) => {
        const file = await fitPhoto(it.file, meta.limits.fileBytes)
        const why = await checkFile(file, meta).catch(() => null)
        patch(it.key, { file, name: cleanName(file.name), status: why ? 'refused' : 'ready', problem: why ?? undefined })
      }),
    )
  }

  useEffect(() => {
    take.current = (files) => void addFiles(files)
    shown.current = !done && Boolean(meta)
  })

  const pick = (list: FileList | null, input: HTMLInputElement | null) => {
    const chosen = list ? Array.from(list) : []
    // The same file can be chosen again after it was removed.
    if (input) input.value = ''
    void addFiles(chosen)
  }

  const remove = (it: Item) => {
    if (running.current) return
    if (it.stored) del(`/files/${it.stored.id}`).catch(() => undefined)
    setItems((l) => l.filter((i) => i.key !== it.key))
    // The control that was pressed goes with the file: focus goes to the button that adds more.
    requestAnimationFrame(() => dropZone.current?.focus())
  }

  const send = async () => {
    if (running.current || !meta) return
    if (!kind) {
      setKindError('Choose what you are sending, so that Finance knows how to read it.')
      kinds.current?.querySelector<HTMLElement>('[role="radio"]')?.focus()
      return
    }
    running.current = true
    setSending(true)
    setProblem('')
    setKindError('')
    try {
      const list = itemsRef.current.filter((i) => i.status === 'ready' || i.status === 'failed' || i.status === 'sent')
      const ids: string[] = []
      let failed = 0
      let n = 0
      for (const it of list) {
        n += 1
        if (it.stored) {
          ids.push(it.stored.id)
          continue
        }
        setProgress(`Sending file ${n} of ${list.length}…`)
        patch(it.key, { status: 'sending', problem: undefined })
        try {
          const stored = await sendOne(it.file, meta.upload)
          ids.push(stored.id)
          patch(it.key, { status: 'sent', stored })
        } catch (e) {
          failed += 1
          patch(it.key, { status: 'failed', problem: (e as Error).message || 'The file could not be sent.' })
        }
      }
      if (failed) {
        setProblem(`${plural(failed, 'file')} could not be sent (see the list). The others are on the server and wait. Press Send again to send only ${failed === 1 ? 'that one' : 'those'}; nothing is sent as an upload until every file has gone.`)
        return
      }
      setProgress('Putting the files in your upload…')
      const made = await post<OwnUpload>('/old-data', {
        kind,
        fileIds: ids,
        ...(party.trim() ? { partyName: party.trim() } : {}),
        ...(period.trim() ? { period: period.trim() } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      })
      // The files are in the upload now: they are not taken back when the page is left.
      setItems([])
      setKind('')
      setParty('')
      setPeriod('')
      setNote('')
      setNotice('')
      setDone({ kindLabel: made.kindLabel, files: made.files.length })
      toast.success('Your old data was sent')
      qc.invalidateQueries({ queryKey: ['olddata'] })
      result.focus()
    } catch (e) {
      setProblem((e as Error).message || 'The upload could not be made.')
    } finally {
      running.current = false
      setSending(false)
      setProgress('')
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    // The page's own listener would take the same files again.
    e.stopPropagation()
    setDrag(false)
    void addFiles(Array.from(e.dataTransfer.files || []))
  }

  if (metaQ.isError) return <div hidden={!active}><ErrorState error={metaQ.error} onRetry={() => metaQ.refetch()} /></div>
  if (!meta) {
    return (
      <div hidden={!active} className="space-y-3" aria-busy="true" aria-label="Loading">
        <Skeleton className="h-28" />
        <Skeleton className="h-48" />
      </div>
    )
  }

  const accept = meta.formats.extensions.map((e) => `.${e}`).join(',')
  const refused = items.filter((i) => i.status === 'refused')
  const checking = items.some((i) => i.status === 'checking')
  const sendable = items.filter((i) => i.status !== 'refused')
  const mb = Number((meta.limits.fileBytes / 1024 / 1024).toFixed(1))
  const whyNot = !items.length ? '' : refused.length ? `Remove the ${plural(refused.length, 'file')} marked “Not accepted” before sending.` : checking ? 'Checking the files…' : ''

  if (done) {
    return (
      <div hidden={!active} className="space-y-4">
        <Callout tone="ok" role="status">
          <h2 ref={result.ref} tabIndex={-1} className="flex items-center gap-2 text-[15px] font-extrabold outline-none">
            <CheckCircle2 className="h-5 w-5 shrink-0 text-ok" aria-hidden />
            <span className={WRAP}>Sent: {plural(done.files, 'file')} received as “{done.kindLabel}”</span>
          </h2>
          <p className="mt-1">Finance and the Super Admin will look at it. Follow where it stands under <b>My uploads</b>. You cannot open the files again from here, but you can send more, and you can take an upload back until Finance has started on it.</p>
        </Callout>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => { setDone(null); requestAnimationFrame(() => kinds.current?.querySelector<HTMLElement>('[role="radio"]')?.focus()) }}>Send more</Button>
          <Button variant="secondary" onClick={onSeeMine}>See my uploads</Button>
        </div>
      </div>
    )
  }

  return (
    <div hidden={!active}>
      <form
        noValidate
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        <h2 className="text-[17px] font-extrabold tracking-tight">Send old data</h2>
        <Panel title="What are you sending?">
          <div ref={kinds}>
            <ChoiceChips<KindKey>
              label="What are you sending?"
              value={kind}
              onChange={(k) => {
                setKind(k)
                setKindError('')
              }}
              options={meta.kinds.map((k) => ({ value: k.key, label: k.label }))}
            />
          </div>
          {kindError ? <p role="alert" className="mt-2 text-xs font-semibold text-bad">{kindError}</p> : <p className="mt-2 text-xs text-dim">Choose the one that fits best. Finance reads a spreadsheet by what it is.</p>}
        </Panel>

        <Panel title="Choose the files">
          <button
            ref={dropZone}
            type="button"
            onClick={() => chooser.current?.click()}
            onDragOver={(e) => {
              e.preventDefault()
              setDrag(true)
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={onDrop}
            className={cn(
              'flex min-h-36 w-full flex-col items-center justify-center gap-2 rounded-3xl border-2 border-dashed px-6 py-8 text-center outline-none transition focus-visible:ring-4 focus-visible:ring-[var(--ring)]',
              drag ? 'border-accent bg-tint' : 'border-line hover:border-accent hover:bg-hover',
            )}
          >
            <span className="grid h-12 w-12 place-items-center rounded-2xl bg-tint text-accent"><Upload className="h-6 w-6" aria-hidden /></span>
            <span className="text-[15px] font-extrabold">Choose files, or drop them here</span>
            <span className="text-xs text-dim">PDF, Excel, CSV, Word, text or pictures · several at once</span>
          </button>
          <input ref={chooser} type="file" multiple accept={accept} className="sr-only" aria-label="Choose files" tabIndex={-1} onChange={(e) => pick(e.target.files, e.target)} />

          <div className="mt-3 flex flex-wrap gap-2 md:hidden">
            <Button variant="secondary" size="sm" onClick={() => camera.current?.click()}>
              <Camera className="h-4 w-4" aria-hidden /> Take a photo
            </Button>
            <Button variant="secondary" size="sm" onClick={() => gallery.current?.click()}>
              <ImagePlus className="h-4 w-4" aria-hidden /> Choose photos
            </Button>
            <input ref={camera} type="file" accept="image/*" capture="environment" className="sr-only" aria-label="Take a photo with the camera" tabIndex={-1} onChange={(e) => pick(e.target.files, e.target)} />
            <input ref={gallery} type="file" accept="image/*" multiple className="sr-only" aria-label="Choose photos from the gallery" tabIndex={-1} onChange={(e) => pick(e.target.files, e.target)} />
          </div>

          <p className="mt-3 text-xs text-dim">
            Up to {plural(meta.limits.files, 'file')} in one upload, each up to {mb} MB. Accepted: {meta.formats.text}. {meta.formats.refused}
          </p>
          {notice && <p role="status" className={cn('mt-2 text-xs font-semibold text-warn', WRAP)}>{notice}</p>}

          {items.length > 0 && (
            <ul className="mt-4 space-y-2" aria-label="Chosen files">
              {items.map((it) => (
                <li key={it.key} className="flex items-start gap-3 rounded-2xl border border-line bg-s2 px-3 py-2.5">
                  <FileIcon meta={meta} name={it.name} className="mt-0.5" />
                  <div className="min-w-0 flex-1">
                    <b className={cn('block text-[13.5px]', WRAP)}>{it.name}</b>
                    <span className="block text-xs text-dim">
                      {groupOf(meta, extOf(it.name)) || 'File'} · {fmtBytes(it.file.size)}
                    </span>
                    <ItemStatusLine it={it} />
                  </div>
                  <button
                    type="button"
                    onClick={() => remove(it)}
                    disabled={sending}
                    aria-label={`Remove ${it.name}`}
                    className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-dim hover:bg-hover hover:text-fg disabled:opacity-40"
                  >
                    <X className="h-4 w-4" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="About it (optional)">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Party" hint="Whose papers these are: a customer, vendor or bank.">
              <Input value={party} maxLength={meta.limits.partyName} onChange={(e) => setParty(e.target.value)} placeholder="e.g. Hari Stores" />
            </Field>
            <Field label="Period or date" hint="For example FY 2018-19, or March 2019.">
              <Input value={period} maxLength={meta.limits.period} onChange={(e) => setPeriod(e.target.value)} />
            </Field>
          </div>
          <Field label="Note" className="mt-4">
            <Textarea rows={3} value={note} maxLength={meta.limits.note} onChange={(e) => setNote(e.target.value)} placeholder="Anything Finance should know: boxes, pages missing, which book." />
          </Field>
        </Panel>

        {problem && <Callout tone="bad" role="alert" title="Not sent yet">{problem}</Callout>}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" size="lg" className={cn(sending && 'opacity-80')} aria-busy={sending} disabled={!sendable.length || Boolean(whyNot)} aria-describedby={whyNot ? 'od-why' : undefined}>
            {sending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
            {sending ? 'Sending…' : sendable.length ? `Send ${plural(sendable.length, 'file')}` : 'Send'}
          </Button>
          <p className="text-xs text-dim" aria-live="polite">
            <span id="od-why">{whyNot}</span>
            {progress}
          </p>
        </div>
      </form>
    </div>
  )
}

function ItemStatusLine({ it }: { it: Item }) {
  if (it.status === 'checking') return <span className="text-xs text-dim">Checking…</span>
  if (it.status === 'ready') return <span className="text-xs font-semibold text-ok">Looks fine, ready to send</span>
  if (it.status === 'sending') return <span className="inline-flex items-center gap-1 text-xs font-semibold text-info"><Loader2 className="h-3 w-3 animate-spin" aria-hidden />Sending…</span>
  if (it.status === 'sent') return <span className="inline-flex items-center gap-1 text-xs font-semibold text-ok"><CheckCircle2 className="h-3.5 w-3.5" aria-hidden />Uploaded, waiting to be sent in</span>
  return (
    <span role="alert" className={cn('mt-0.5 block text-xs font-semibold text-bad', WRAP)}>
      <span className="font-extrabold">{it.status === 'refused' ? 'Not accepted: ' : 'Not sent: '}</span>
      {it.problem}
    </span>
  )
}
