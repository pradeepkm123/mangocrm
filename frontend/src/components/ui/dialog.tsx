import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import * as D from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from './button'
import { Field, Textarea } from './form'

type DialogProps = { open: boolean; onOpenChange: (o: boolean) => void; title: ReactNode; description?: ReactNode; children: ReactNode; footer?: ReactNode; className?: string }

/**
 * A field with autoFocus is focused by React while the dialog mounts. Inside another open panel (the
 * ticket, invoice or customer quick views) that panel's focus trap takes focus back first, and Radix then
 * focuses the dialog's first button (Close). Form fields mark themselves with data-autofocus
 * (ui/form.tsx), so focus that field once this dialog's own trap is active.
 */
const focusMarked = (e: Event) => {
  const el = (e.currentTarget as HTMLElement).querySelector<HTMLElement>('[data-autofocus]')
  if (!el) return
  e.preventDefault()
  el.focus()
}

/**
 * MangoFlo Guide's walkthrough card sits outside any open dialog; a click on it must not count as a
 * click outside that closes the dialog the walkthrough is guiding the person through.
 */
const keepForGuide = (e: { target: EventTarget | null; preventDefault: () => void }) => {
  // Radix checks after the click, when the card may already show the next step (the pressed button is
  // gone from the page), so the card also notes when it was pressed.
  const pressed = Date.now() - Number(document.body.dataset.guidePress || 0) < 1500
  if (pressed || (e.target as Element | null)?.closest?.('[data-guide-ui]')) e.preventDefault()
}

export function Dialog({ open, onOpenChange, title, description, children, footer, className }: DialogProps) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-[rgba(23,23,60,0.35)] backdrop-blur-[3px] data-[state=open]:animate-in" />
        <D.Content
          onOpenAutoFocus={focusMarked}
          onPointerDownOutside={keepForGuide}
          onInteractOutside={keepForGuide}
          className={cn(
            'fixed left-1/2 top-1/2 z-50 flex max-h-[92vh] w-[calc(100vw-24px)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col rounded-[28px] border border-card-line bg-surface shadow-pop outline-none',
            className,
          )}
        >
          <div className="flex items-start gap-3 border-b border-line px-6 py-4">
            <div className="min-w-0 flex-1">
              <D.Title className="text-lg font-extrabold tracking-tight">{title}</D.Title>
              {description ? <D.Description className="mt-0.5 text-[13px] text-dim">{description}</D.Description> : <D.Description className="sr-only">Dialog</D.Description>}
            </div>
            <D.Close className="rounded-lg p-1.5 text-faint hover:bg-hover hover:text-fg" aria-label="Close">
              <X className="h-5 w-5" />
            </D.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
          {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line px-6 py-3">{footer}</div>}
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}

/** Right-hand drawer for record details. */
export function Sheet({ open, onOpenChange, title, description, children, footer, className }: DialogProps) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-[rgba(23,23,60,0.3)] backdrop-blur-[2px]" />
        <D.Content onPointerDownOutside={keepForGuide} onInteractOutside={keepForGuide} className={cn('fixed inset-y-0 right-0 z-50 flex w-full max-w-2xl flex-col bg-bg shadow-pop outline-none md:inset-y-3 md:right-3 md:overflow-hidden md:rounded-[30px]', className)}>
          <div className="flex items-start gap-3 border-b border-line bg-surface px-6 py-4">
            <div className="min-w-0 flex-1">
              <D.Title className="truncate text-lg font-extrabold tracking-tight">{title}</D.Title>
              {description ? <D.Description className="mt-0.5 text-[13px] text-dim">{description}</D.Description> : <D.Description className="sr-only">Details</D.Description>}
            </div>
            <D.Close className="rounded-lg p-1.5 text-faint hover:bg-hover hover:text-fg" aria-label="Close">
              <X className="h-5 w-5" />
            </D.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
          {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line bg-surface px-6 py-3">{footer}</div>}
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}

// ---------- Confirmation dialogs (promise based) ----------
type ConfirmOpts = { title: string; body?: ReactNode; confirm?: string; danger?: boolean; reason?: { label: string; required?: boolean } }
type ConfirmResult = { ok: boolean; reason?: string }
const ConfirmCtx = createContext<(o: ConfirmOpts) => Promise<ConfirmResult>>(async () => ({ ok: false }))

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [opts, setOpts] = useState<ConfirmOpts | null>(null)
  const [reason, setReason] = useState('')
  const resolver = useRef<(r: ConfirmResult) => void>(undefined)
  const ask = useCallback((o: ConfirmOpts) => {
    setOpts(o)
    setReason('')
    return new Promise<ConfirmResult>((res) => (resolver.current = res))
  }, [])
  const close = (r: ConfirmResult) => {
    resolver.current?.(r)
    setOpts(null)
  }
  const blocked = !!opts?.reason?.required && !reason.trim()
  return (
    <ConfirmCtx.Provider value={ask}>
      {children}
      <Dialog
        open={!!opts}
        onOpenChange={(o) => !o && close({ ok: false })}
        title={opts?.title}
        footer={
          <>
            <Button variant="secondary" onClick={() => close({ ok: false })}>
              Cancel
            </Button>
            <Button variant={opts?.danger ? 'danger' : 'primary'} disabled={blocked} onClick={() => close({ ok: true, reason: reason.trim() || undefined })}>
              {opts?.confirm || 'Confirm'}
            </Button>
          </>
        }
      >
        {opts?.body && <div className="text-[13.5px] text-dim">{opts.body}</div>}
        {opts?.reason && (
          <Field label={opts.reason.label} className={opts.body ? 'mt-4' : ''}>
            <Textarea autoFocus value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
          </Field>
        )}
      </Dialog>
    </ConfirmCtx.Provider>
  )
}

export const useConfirm = () => useContext(ConfirmCtx)
