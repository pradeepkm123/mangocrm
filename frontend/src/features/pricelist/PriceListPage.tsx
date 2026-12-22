import { useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { File as FileIcon, FileImage, FileSpreadsheet, FileText, FileUp, Lock, Tags, Trash2 } from 'lucide-react'
import { ApiError, api, del, get, put } from '@/lib/api'
import { uploadFile, fmtBytes } from '@/lib/files'
import { fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Badge, Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { DOCX, FileViewer, XLSX } from './FileViewer'

// `mime` can be missing while an older API is still answering (during a deploy): the name's ending says the type then.
type PriceList = { id: string; name: string; mime?: string; size: number; updatedAt: string; updatedBy: { id: string; name: string } | null } | null

const MAX_BYTES = 10 * 1024 * 1024

/**
 * The types the page shows, by file name ending. The type is taken from the name because browsers
 * and phones report some of them differently (Windows calls a CSV an Excel file; some phones send no
 * type at all); the server checks the file really is what its name says.
 */
const TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  xlsx: XLSX,
  csv: 'text/csv',
  docx: DOCX,
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  txt: 'text/plain',
}
const KINDS = 'PDF, Excel (.xlsx), CSV, Word (.docx), a picture (JPG, PNG or WebP) or a text file'
const ending = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? ''

/** What to say about a file the page cannot show, by its ending. */
function refusal(ext: string) {
  if (ext === 'xls' || ext === 'xlsm' || ext === 'xlsb' || ext === 'ods') return 'Save the sheet as an Excel Workbook (.xlsx) and upload that'
  if (ext === 'doc' || ext === 'odt' || ext === 'rtf') return 'Save the document as a Word Document (.docx) or a PDF and upload that'
  if (ext === 'ppt' || ext === 'pptx' || ext === 'odp') return 'Save the slides as a PDF and upload that'
  if (ext === 'heic' || ext === 'heif') return 'This photo type cannot be shown. Take a screenshot of it, or save it as JPG, and upload that'
  return `This type of file cannot be shown on the page. Upload a ${KINDS}`
}

function TypeIcon({ mime }: { mime: string }) {
  const Icon = mime === XLSX || mime === 'text/csv' ? FileSpreadsheet : mime.startsWith('image/') ? FileImage : mime === 'application/pdf' || mime === DOCX || mime === 'text/plain' ? FileText : FileIcon
  return <Icon className="h-5 w-5" />
}

/**
 * Price List: the company price list, shown on the page: a PDF, Excel sheet, CSV, Word file, picture
 * or text file. Only the Super Admin (price_list.manage) uploads, replaces or removes it; everyone else
 * can only view it.
 */
export default function PriceListPage() {
  const can = useCan()
  const manage = can('price_list.manage')
  const qc = useQueryClient()
  const confirm = useConfirm()
  const input = useRef<HTMLInputElement>(null)
  const q = useQuery({ queryKey: ['pricelist'], queryFn: () => get<PriceList>('/price-list') })
  const current = q.data ?? null
  const mime = current ? current.mime || TYPES[ending(current.name)] || '' : ''
  // Its own key: a "changed" refresh of the details does not download the same file again; a new file has a new id.
  const file = useQuery({
    queryKey: ['pricelist-file', current?.id],
    enabled: !!current,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      try {
        return await (await api<Response>('/price-list/file', { raw: true, signal })).blob()
      } catch (e) {
        // An API one version behind (while a deploy is under way) serves the price list, a PDF then, at /price-list/pdf.
        if (!(e instanceof ApiError) || e.status !== 404) throw e
        return (await api<Response>('/price-list/pdf', { raw: true, signal })).blob()
      }
    },
  })

  const done = (d: PriceList, msg: string) => {
    qc.setQueryData(['pricelist'], d)
    toast.success(msg)
  }
  const upload = useMutation({
    mutationFn: async ({ f, type }: { f: File; type: string }) => {
      const saved = await uploadFile(f.type === type ? f : new Blob([f], { type }), 'price_list', f.name)
      return put<PriceList>('/price-list', { fileId: saved.id })
    },
    onSuccess: (d) => done(d, current ? 'Price list replaced. Everyone sees the new one now.' : 'Price list added. Everyone can view it now.'),
    onError: errMsg,
  })
  const remove = useMutation({
    mutationFn: () => del('/price-list'),
    onSuccess: () => done(null, 'Price list removed'),
    onError: errMsg,
  })

  const pick = (f?: File) => {
    if (input.current) input.current.value = ''
    if (!f) return
    const ext = ending(f.name)
    const type = TYPES[ext]
    if (!type) return void toast.error(refusal(ext))
    if (!f.size) return void toast.error('This file is empty')
    if (f.size > MAX_BYTES) return void toast.error('The file must be 10 MB or smaller')
    upload.mutate({ f, type })
  }
  const askRemove = async () => {
    if ((await confirm({ title: 'Remove the price list?', body: 'Nobody will see a price list until you upload a new one.', confirm: 'Remove', danger: true })).ok) remove.mutate()
  }
  const uploadButton = (
    <Button loading={upload.isPending} disabled={remove.isPending} onClick={() => input.current?.click()}>
      <FileUp className="h-4 w-4" /> {current ? 'Replace file' : 'Upload file'}
    </Button>
  )

  return (
    <div className="page-in">
      <PageHeader
        kicker="Sales"
        title="Price List"
        subtitle={manage ? 'The company price list: a PDF, Excel sheet, Word file or picture. Only you can change it; everyone else can view it here.' : 'The company price list. Only the Super Admin can change it.'}
        actions={manage && (
          <>
            {current && (
              <Button variant="ghost" className="text-bad" loading={remove.isPending} disabled={upload.isPending} onClick={askRemove}>
                <Trash2 className="h-4 w-4" /> Remove
              </Button>
            )}
            {uploadButton}
          </>
        )}
      />
      {/* No type filter: a phone's picker then offers every file, and an unsupported one gets a clear reason. */}
      {manage && <input ref={input} type="file" hidden aria-label="Choose the price list file" onChange={(e) => pick(e.target.files?.[0])} />}
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : q.isPending ? (
        <SkeletonRows rows={3} />
      ) : !current ? (
        <Panel>
          <Empty title="No price list yet" icon={<Tags className="h-6 w-6" />} action={manage ? uploadButton : undefined}>
            {manage ? `Upload the price list as a ${KINDS}, up to 10 MB. Everyone in the company can view it here; only you can change it.` : 'The Super Admin has not put up the price list yet.'}
          </Empty>
        </Panel>
      ) : (
        <Panel pad={false} className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 md:px-5">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-tint text-accent" aria-hidden>
              <TypeIcon mime={mime} />
            </span>
            <div className="min-w-0 flex-1">
              <b className="block break-words text-[14px]">{current.name}</b>
              <span className="text-xs text-dim">
                {fmtBytes(current.size)} · Updated {fmtDateTime(current.updatedAt)}
                {current.updatedBy ? ` by ${current.updatedBy.name}` : ''}
              </span>
            </div>
            {!manage && (
              <Badge>
                <Lock className="h-3 w-3" /> View only
              </Badge>
            )}
          </div>
          {file.error ? (
            <div className="p-4">
              <ErrorState error={file.error} onRetry={file.refetch} />
            </div>
          ) : !file.data ? (
            <div className="p-4">
              <SkeletonRows rows={4} />
            </div>
          ) : (
            <FileViewer key={current.id} blob={file.data} mime={mime || file.data.type} name={current.name} label={`Price list: ${current.name}`} />
          )}
        </Panel>
      )}
    </div>
  )
}
