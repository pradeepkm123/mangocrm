import { useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Loader2 } from 'lucide-react'
import { ApiError, post } from '@/lib/api'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, Textarea } from '@/components/ui/form'
import { Callout } from './ui'
import { useReturnFocus } from './hooks'
import { isStale, refreshOld, useOldMeta } from './util'
import type { HandledUpload } from './types'

/**
 * Sends an upload back to the person who sent it, with the reason they will read in My uploads. Nothing more can be done with a returned
 * upload. The reason is said in the person's own words; the notice they get carries no file name and no amount.
 */
export function ReturnDialog({ upload, onClose, onReturned }: { upload: HandledUpload; onClose: () => void; onReturned: (u: HandledUpload) => void }) {
  useReturnFocus()
  const qc = useQueryClient()
  const meta = useOldMeta().data
  const max = meta?.limits.reason
  const [reason, setReason] = useState('')
  const [problem, setProblem] = useState('')
  const sent = useRef(false)

  const send = useMutation({
    mutationFn: (r: string) => post<HandledUpload>(`/old-data/${upload.id}/status`, { status: 'returned', reason: r }),
    onSuccess: (u) => {
      toast.success('The upload was returned to its sender')
      onReturned(u)
    },
    onError: (e) => {
      // Someone else returned, changed or took back the upload first: the panel behind this window must say how it stands now.
      if (isStale(e)) refreshOld(qc)
      const fe = e instanceof ApiError ? e.fieldErrors() : {}
      setProblem(fe.reason || (e as Error).message || 'The upload was not returned.')
    },
  })

  const submit = () => {
    if (sent.current) return
    const text = reason.trim()
    if (text.length < 3) {
      setProblem('Say why it is returned, so the sender knows what to send instead')
      return
    }
    setProblem('')
    sent.current = true
    send.mutateAsync(text).catch(() => undefined).finally(() => { sent.current = false })
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Return this upload"
      description="The sender reads your reason under My uploads and can send it again. A returned upload cannot be filed or read in."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button form="od-return-form" type="submit" className={cn(send.isPending && 'opacity-80')} aria-busy={send.isPending}>
            {send.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} Return it
          </Button>
        </>
      }
    >
      <form id="od-return-form" noValidate onSubmit={(e) => { e.preventDefault(); submit() }} className="space-y-4">
        <Field label="Why is it returned?" hint="For example: page 2 is cut off, or this is the wrong year. Do not write amounts or account numbers.">
          <Textarea autoFocus rows={4} value={reason} maxLength={max} onChange={(e) => { setReason(e.target.value); setProblem('') }} />
        </Field>
        {problem && <Callout tone="bad" role="alert">{problem}</Callout>}
      </form>
    </Dialog>
  )
}
