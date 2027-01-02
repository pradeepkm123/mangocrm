import { useState } from 'react'
import { Lock, MessageCircleReply, Send } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { useSheetDirty } from '@/components/ui/sheet-state'
import { Checkbox, Segmented, Textarea } from '@/components/ui/form'
import { useConfirmBack } from './hooks'
import { Counter } from './ui'

export type Mode = 'reply' | 'note'

/** The message box of an officer, with two modes that cannot be mixed up: a reply the employee reads, or an internal note only HR reads. */
export function Composer({ max, canReply, closedNote, signedAs, canWait, busy, onReply, onNote }: {
  max: number
  canReply: boolean
  /** Why the employee cannot be replied to now (shown instead of the reply box). */
  closedNote?: string
  /** What the employee reads under a reply: HR, Super Admin or Escalation contact. */
  signedAs: string
  /** The statuses that allow asking the employee to answer are the caller's to decide: true shows the choice. */
  canWait: boolean
  busy: boolean
  onReply: (text: string, waitForEmployee: boolean) => Promise<boolean>
  onNote: (text: string) => Promise<boolean>
}) {
  const confirm = useConfirmBack()
  const [mode, setMode] = useState<Mode>(canReply ? 'reply' : 'note')
  // One draft for each mode, so words written as a note can never be sent as a reply by switching the tab.
  const [drafts, setDrafts] = useState<Record<Mode, string>>({ reply: '', note: '' })
  // A reply or a note that is written and not sent: closing the ticket asks first.
  useSheetDirty(Boolean(drafts.reply.trim() || drafts.note.trim()))
  const [wait, setWait] = useState(false)
  const text = drafts[mode]
  const set = (v: string) => setDrafts((d) => ({ ...d, [mode]: v }))
  const reply = mode === 'reply'

  const send = async () => {
    const t = text.trim()
    if (!t) return
    if (reply) {
      const ok = await confirm({
        title: 'Send this to the employee?',
        body: (
          <div className="space-y-2">
            <p>The employee reads it exactly as written, and is told in the app. Nothing is emailed. It is signed “{signedAs}”. It cannot be taken back.{wait ? ' The ticket will wait for their answer.' : ''}</p>
            <blockquote className="max-h-40 overflow-y-auto whitespace-pre-line break-words rounded-xl bg-s2 px-3 py-2 text-fg">{t}</blockquote>
            <p className="text-xs">If this is only for HR, press Cancel and use Internal note.</p>
          </div>
        ),
        confirm: 'Send to the employee',
      })
      if (!ok.ok) return
    }
    const done = reply ? await onReply(t, wait && canWait) : await onNote(t)
    if (done) {
      setDrafts((d) => ({ ...d, [mode]: '' }))
      if (reply) setWait(false)
    }
  }

  return (
    <section aria-label="Write a message" className={cn('space-y-2.5 rounded-2xl p-3.5', reply ? 'border border-accent/40 bg-tint' : 'border-2 border-dashed border-warn/60 bg-warn-d')}>
      <Segmented
        label="Kind of message"
        className="max-sm:[&_button]:h-9"
        value={mode}
        onChange={setMode}
        options={[
          { value: 'reply', label: 'Reply to the employee' },
          { value: 'note', label: 'Internal note' },
        ]}
      />
      {reply ? (
        canReply ? (
          <p className="flex items-start gap-2 text-xs text-dim"><MessageCircleReply className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden /> <span><b>The employee reads this.</b> It is signed “{signedAs}” and they are told in the app. Nothing is emailed.</span></p>
        ) : (
          <p className="rounded-xl bg-s2 px-3 py-2 text-[13px] text-dim">{closedNote || 'There is nobody to reply to now.'} You can still leave an internal note.</p>
        )
      ) : (
        <p className="flex items-start gap-2 text-xs text-warn"><Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> <span><b>Only HR sees this note.</b> The employee never reads it and is not told. Other officers who may see this ticket can.</span></p>
      )}
      {(!reply || canReply) && (
        <>
          <Textarea
            rows={4}
            value={text}
            onChange={(e) => set(e.target.value)}
            maxLength={max}
            aria-label={reply ? 'Your reply to the employee' : 'Your internal note'}
            placeholder={reply ? 'Write what the employee should read' : 'Write what only HR should read'}
          />
          {reply && canWait && <Checkbox checked={wait} onChange={setWait} label="Ask the employee to answer: the ticket waits for their reply" className="py-1 max-sm:py-2.5" />}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Counter n={text.length} max={max} />
            <Button onClick={() => void send()} loading={busy} disabled={!text.trim()} variant={reply ? 'primary' : 'dark'}>
              {reply ? <Send className="h-4 w-4" /> : <Lock className="h-4 w-4" />} {reply ? 'Send reply' : 'Save internal note'}
            </Button>
          </div>
        </>
      )}
    </section>
  )
}
