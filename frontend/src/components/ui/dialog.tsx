import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as D from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from './button'
import { Field, Textarea } from './form'
import { SheetCtx, type SheetCtxValue, watchSheetHeader } from './sheet-state'

type DialogProps = { open: boolean; onOpenChange: (o: boolean) => void; title: ReactNode; description?: ReactNode; children: ReactNode; footer?: ReactNode; className?: string; onCloseAutoFocus?: (e: Event) => void }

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

export function Dialog({ open, onOpenChange, title, description, children, footer, className, onCloseAutoFocus }: DialogProps) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="scrim fixed inset-0 z-50 bg-[var(--scrim)] backdrop-blur-[3px]" />
        <D.Content
          onOpenAutoFocus={focusMarked}
          onCloseAutoFocus={onCloseAutoFocus}
          onPointerDownOutside={keepForGuide}
          onInteractOutside={keepForGuide}
          className={cn(
            'fixed left-1/2 top-1/2 z-50 flex max-h-[92vh] w-[calc(100vw-24px)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col rounded-[28px] glass-frosted dlg outline-none',
            className,
          )}
        >
          <div className="flex items-start gap-3 border-b border-line px-6 py-4">
            <div className="min-w-0 flex-1">
              <D.Title className="text-lg font-extrabold tracking-tight">{title}</D.Title>
              {description ? <D.Description className="mt-0.5 text-[13px] text-dim">{description}</D.Description> : <D.Description className="sr-only">Dialog</D.Description>}
            </div>
            <D.Close className="rounded-lg p-2 text-faint hover:bg-hover hover:text-fg sm:p-1.5" aria-label="Close">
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

// ---------- Side sheets ----------
/** A button for the footer of a <Sheet> that closes it the way Escape does: asking first when the sheet holds edits (a plain onClose would throw them away unasked). */
export function SheetCloseButton({ children = 'Close', variant = 'secondary' }: { children?: ReactNode; variant?: 'secondary' | 'ghost' }) {
  const ctx = useContext(SheetCtx)
  return (
    <Button variant={variant} onClick={() => ctx?.requestClose()}>
      {children}
    </Button>
  )
}

/**
 * Right-hand drawer for record details. `isDirty` (or a form inside it calling useSheetDirty) says it holds edits that are not saved: Escape,
 * a click outside, its Close button and <SheetCloseButton> then ask "Throw away what you wrote?" and close only when the answer is yes.
 * Closing from the code (after a save, say) is the page's own `onOpenChange(false)` and asks nothing.
 */
export function Sheet({ open, onOpenChange, title, description, children, footer, className, isDirty }: DialogProps & { isDirty?: boolean }) {
  const confirm = useConfirm()
  const marks = useRef(new Set<string>())
  const latest = useRef({ isDirty, onOpenChange })
  useEffect(() => {
    latest.current = { isDirty, onOpenChange }
  })
  const asking = useRef(false)
  const requestClose = useCallback(async () => {
    if (!(latest.current.isDirty || marks.current.size)) return latest.current.onOpenChange(false)
    if (asking.current) return
    asking.current = true
    try {
      const answer = await confirm({ title: 'Throw away what you wrote?', body: 'Nothing has been saved yet. What you typed or chose here will be lost.', confirm: 'Throw it away', cancel: 'Keep writing', danger: true })
      if (answer.ok) latest.current.onOpenChange(false)
    } finally {
      asking.current = false
    }
  }, [confirm])
  const ctx = useMemo<SheetCtxValue>(() => ({ mark: (key, dirty) => void (dirty ? marks.current.add(key) : marks.current.delete(key)), requestClose: () => void requestClose() }), [requestClose])
  return (
    <SheetCtx.Provider value={ctx}>
      <D.Root open={open} onOpenChange={(o) => (o ? onOpenChange(true) : void requestClose())}>
        <D.Portal>
          <D.Overlay className="scrim fixed inset-0 z-50 bg-[var(--scrim)] backdrop-blur-[2px]" />
          <D.Content onPointerDownOutside={keepForGuide} onInteractOutside={keepForGuide} className={cn('sheet app-frame fixed inset-y-0 right-0 z-50 flex w-full max-w-2xl flex-col shadow-pop outline-none md:inset-y-3 md:right-3 md:overflow-hidden md:rounded-[30px] md:border md:border-edge', className)}>
            <div ref={watchSheetHeader} className="flex items-start gap-3 border-b border-line bg-surface px-6 py-4">
              <div className="min-w-0 flex-1">
                <D.Title className="truncate text-lg font-extrabold tracking-tight">{title}</D.Title>
                {description ? <D.Description className="mt-0.5 text-[13px] text-dim">{description}</D.Description> : <D.Description className="sr-only">Details</D.Description>}
              </div>
              <D.Close className="rounded-lg p-2 text-faint hover:bg-hover hover:text-fg sm:p-1.5" aria-label="Close">
                <X className="h-5 w-5" />
              </D.Close>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
            {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line bg-surface px-6 py-3">{footer}</div>}
          </D.Content>
        </D.Portal>
      </D.Root>
    </SheetCtx.Provider>
  )
}

// ---------- Confirmation dialogs (promise based) ----------
type ConfirmOpts = { title: string; body?: ReactNode; confirm?: string; /** The words on the button that says no (Cancel unless told otherwise). */ cancel?: string; danger?: boolean; reason?: { label: string; required?: boolean } }
type ConfirmResult = { ok: boolean; reason?: string }
const ConfirmCtx = createContext<(o: ConfirmOpts) => Promise<ConfirmResult>>(async () => ({ ok: false }))

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [opts, setOpts] = useState<ConfirmOpts | null>(null)
  const [reason, setReason] = useState('')
  const resolver = useRef<(r: ConfirmResult) => void>(undefined)
  // The control that was in use when the question was asked: the question has no trigger of its own, so focus goes back there.
  const opener = useRef<HTMLElement | null>(null)
  // The last control that had focus inside a dialog or a side sheet. A click on the page beside a sheet takes focus off its field (to the page) before the
  // question is asked (Radix reports the click outside only when the click is over), so with nothing focused the field is found here, and gets focus back
  // when the answer is "keep writing".
  const lastInDialog = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const note = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest('[role="dialog"]')) lastInDialog.current = e.target
    }
    document.addEventListener('focusin', note, true)
    return () => document.removeEventListener('focusin', note, true)
  }, [])
  const ask = useCallback((o: ConfirmOpts) => {
    const at = document.activeElement
    const back = at instanceof HTMLElement && at !== document.body ? at : lastInDialog.current
    opener.current = back?.isConnected ? back : null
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
        onCloseAutoFocus={(e) => {
          const el = opener.current
          opener.current = null
          // The control may have gone or be switched off by the answer: then focus is left to the browser.
          if (el && el.isConnected && !(el as HTMLButtonElement).disabled) {
            e.preventDefault()
            el.focus()
          }
        }}
        footer={
          <>
            <Button variant="secondary" onClick={() => close({ ok: false })}>
              {opts?.cancel || 'Cancel'}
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
