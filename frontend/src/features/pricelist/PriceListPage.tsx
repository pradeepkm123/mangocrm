import { useRef } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { FileText, FileUp, Lock, Tags, Trash2 } from 'lucide-react'
import { api, del, get, put } from '@/lib/api'
import { uploadFile, fmtBytes } from '@/lib/files'
import { fmtDateTime } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Badge, Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { useConfirm } from '@/components/ui/dialog'
import { errMsg } from '../shared'
import { PdfViewer } from './PdfViewer'

type PriceList = { id: string; name: string; size: number; updatedAt: string; updatedBy: { id: string; name: string } | null } | null

const MAX_BYTES = 10 * 1024 * 1024

/**
 * Price List: the company price list as a PDF, shown on the page. Only the Super Admin
 * (price_list.manage) uploads, replaces or removes it; everyone else can only view it.
 */
export default function PriceListPage() {
  const can = useCan()
  const manage = can('price_list.manage')
  const qc = useQueryClient()
  const confirm = useConfirm()
  const input = useRef<HTMLInputElement>(null)
  const q = useQuery({ queryKey: ['pricelist'], queryFn: () => get<PriceList>('/price-list') })
  const current = q.data ?? null
  // Its own key: a "changed" refresh of the details does not download the same PDF again; a new PDF has a new id.
  const pdf = useQuery({
    queryKey: ['pricelist-pdf', current?.id],
    enabled: !!current,
    staleTime: Infinity,
    queryFn: async ({ signal }) => (await api<Response>('/price-list/pdf', { raw: true, signal })).blob(),
  })

  const done = (d: PriceList, msg: string) => {
    qc.setQueryData(['pricelist'], d)
    toast.success(msg)
  }
  const upload = useMutation({
    mutationFn: async (f: File) => {
      // Some phones send a PDF without its type; the server checks the file really is a PDF.
      const file = await uploadFile(f.type === 'application/pdf' ? f : new Blob([f], { type: 'application/pdf' }), 'price_list', f.name)
      return put<PriceList>('/price-list', { fileId: file.id })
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
    if (f.type !== 'application/pdf' && !/\.pdf$/i.test(f.name)) return void toast.error('Choose a PDF file')
    if (f.size > MAX_BYTES) return void toast.error('The PDF must be 10 MB or smaller')
    upload.mutate(f)
  }
  const askRemove = async () => {
    if ((await confirm({ title: 'Remove the price list?', body: 'Nobody will see a price list until you upload a new one.', confirm: 'Remove', danger: true })).ok) remove.mutate()
  }
  const uploadButton = (
    <Button loading={upload.isPending} disabled={remove.isPending} onClick={() => input.current?.click()}>
      <FileUp className="h-4 w-4" /> {current ? 'Replace PDF' : 'Upload PDF'}
    </Button>
  )

  return (
    <div className="page-in">
      <PageHeader
        kicker="Sales"
        title="Price List"
        subtitle={manage ? 'The company price list as a PDF. Only you can change it; everyone else can view it here.' : 'The company price list. Only the Super Admin can change it.'}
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
      {manage && <input ref={input} type="file" accept="application/pdf,.pdf" hidden aria-label="Choose the price list PDF" onChange={(e) => pick(e.target.files?.[0])} />}
      {q.error ? (
        <ErrorState error={q.error} onRetry={q.refetch} />
      ) : q.isPending ? (
        <SkeletonRows rows={3} />
      ) : !current ? (
        <Panel>
          <Empty title="No price list yet" icon={<Tags className="h-6 w-6" />} action={manage ? uploadButton : undefined}>
            {manage ? 'Upload the price list as a PDF, up to 10 MB. Everyone in the company can view it here; only you can change it.' : 'The Super Admin has not put up the price list yet.'}
          </Empty>
        </Panel>
      ) : (
        <Panel pad={false} className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3 md:px-5">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-tint text-accent" aria-hidden>
              <FileText className="h-5 w-5" />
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
          {pdf.error ? (
            <div className="p-4">
              <ErrorState error={pdf.error} onRetry={pdf.refetch} />
            </div>
          ) : !pdf.data ? (
            <div className="p-4">
              <SkeletonRows rows={4} />
            </div>
          ) : (
            <PdfViewer key={current.id} blob={pdf.data} name={current.name} label={`Price list: ${current.name}`} />
          )}
        </Panel>
      )}
    </div>
  )
}
