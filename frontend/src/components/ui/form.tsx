import { createContext, forwardRef, useContext, useId, useState, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import { cn } from '@/lib/utils'

const base =
  'w-full rounded-xl border border-line bg-surface px-3 text-[13.5px] text-fg placeholder:text-faint outline-none transition focus:border-accent focus:ring-4 focus:ring-[var(--ring)] disabled:opacity-60 aria-[invalid=true]:border-bad'

/** Set by <Field> so the controls inside it are named by its label and described by its hint/error. */
const FieldCtx = createContext<{ labelId?: string; descId?: string; invalid?: boolean } | null>(null)
type A11y = Pick<InputHTMLAttributes<HTMLInputElement>, 'id' | 'aria-label' | 'aria-labelledby' | 'aria-describedby' | 'aria-invalid'>
// data-autofocus marks the field asked to take focus, so a Dialog opened inside another panel can still focus it (see ui/dialog.tsx).
function useFieldProps(p: A11y): A11y {
  const f = useContext(FieldCtx)
  if (!f) return {}
  const named = p.id || p['aria-label'] || p['aria-labelledby']
  return {
    'aria-labelledby': named ? p['aria-labelledby'] : f.labelId,
    'aria-describedby': p['aria-describedby'] ?? f.descId,
    'aria-invalid': p['aria-invalid'] ?? (f.invalid || undefined),
  }
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(({ className, ...p }, ref) => (
  <input ref={ref} className={cn(base, 'h-10', className)} {...p} {...useFieldProps(p)} data-autofocus={p.autoFocus || undefined} />
))
Input.displayName = 'Input'

/** A password box with a button that shows what was typed (the button's name stays; its pressed state changes). */
export const PasswordInput = forwardRef<HTMLInputElement, Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>>(({ className, ...p }, ref) => {
  const [shown, setShown] = useState(false)
  const Icon = shown ? EyeOff : Eye
  return (
    <div className="relative">
      <input ref={ref} type={shown ? 'text' : 'password'} className={cn(base, 'h-10 pr-11', className)} {...p} {...useFieldProps(p)} data-autofocus={p.autoFocus || undefined} />
      <button
        type="button"
        aria-label="Show password"
        aria-pressed={shown}
        onClick={() => setShown((v) => !v)}
        className="absolute inset-y-0 right-0 grid w-11 place-items-center rounded-r-xl text-faint outline-none transition hover:text-fg focus-visible:text-accent focus-visible:ring-4 focus-visible:ring-[var(--ring)]"
      >
        <Icon className="h-[18px] w-[18px]" />
      </button>
    </div>
  )
})
PasswordInput.displayName = 'PasswordInput'

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...p }, ref) => (
  <textarea ref={ref} className={cn(base, 'min-h-20 py-2 leading-relaxed', className)} {...p} {...useFieldProps(p)} data-autofocus={p.autoFocus || undefined} />
))
Textarea.displayName = 'Textarea'

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(({ className, children, ...p }, ref) => (
  <select ref={ref} className={cn(base, 'h-10 pr-8 cursor-pointer', className)} {...p} {...useFieldProps(p)} data-autofocus={p.autoFocus || undefined}>
    {children}
  </select>
))
Select.displayName = 'Select'

export function Label({ children, htmlFor, className, id }: { children: ReactNode; htmlFor?: string; className?: string; id?: string }) {
  return (
    <label id={id} htmlFor={htmlFor} className={cn('mb-1.5 block text-xs font-bold text-dim', className)}>
      {children}
    </label>
  )
}

/** Label + control + error/hint. */
export function Field({ label, error, hint, children, className, htmlFor }: { label?: ReactNode; error?: string; hint?: ReactNode; children: ReactNode; className?: string; htmlFor?: string }) {
  const uid = useId()
  const labelId = label && !htmlFor ? `${uid}-l` : undefined
  const descId = error || hint ? `${uid}-d` : undefined
  return (
    <FieldCtx.Provider value={{ labelId, descId, invalid: !!error }}>
      <div className={className}>
        {label && <Label id={labelId} htmlFor={htmlFor}>{label}</Label>}
        {children}
        {error ? <p id={descId} role="alert" className="mt-1 text-xs font-semibold text-bad">{error}</p> : hint ? <p id={descId} className="mt-1 text-xs text-faint">{hint}</p> : null}
      </div>
    </FieldCtx.Provider>
  )
}

/** Segmented control (reference uses these for priority and view switches). */
/** `disabled` on an option: shown but not pickable from here (e.g. a step the flow does not allow yet). */
export function Segmented<T extends string>({ value, onChange, options, className, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode; disabled?: boolean }[]; className?: string; /** The group's accessible name. */ label?: string }) {
  return (
    <div className={cn('inline-flex rounded-xl border border-line bg-s2 p-1', className)} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          disabled={o.disabled && value !== o.value}
          onClick={() => onChange(o.value)}
          className={cn('flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-bold text-dim transition disabled:cursor-not-allowed disabled:opacity-45', value === o.value && 'bg-surface text-fg shadow-panel')}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Checkbox({ checked, onChange, label, className, indeterminate }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; className?: string; indeterminate?: boolean }) {
  return (
    <label className={cn('inline-flex cursor-pointer items-center gap-2 text-[13px]', className)} onClick={(e) => e.stopPropagation()}>
      <input
        type="checkbox"
        className="h-4 w-4 cursor-pointer accent-[var(--accent)]"
        checked={checked}
        ref={(el) => {
          if (el) el.indeterminate = !!indeterminate
        }}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  )
}

/** On/off switch with an optional label and hint beside it. */
export function Switch({ checked, onChange, label, hint, disabled, className }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode; disabled?: boolean; className?: string }) {
  const uid = useId()
  return (
    <div className={cn('flex items-start gap-3', className)}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={`${uid}-l`}
        aria-describedby={hint ? `${uid}-h` : undefined}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn('relative mt-0.5 h-6 w-11 shrink-0 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--ring)] disabled:opacity-50', checked ? 'bg-accent' : 'bg-faint/40')}
      >
        <span className={cn('absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-[left]', checked ? 'left-[22px]' : 'left-0.5')} />
      </button>
      <div className="min-w-0">
        <span id={`${uid}-l`} className="block cursor-pointer text-[13.5px] font-bold" onClick={() => !disabled && onChange(!checked)}>
          {label}
        </span>
        {hint && <span id={`${uid}-h`} className="block text-xs text-faint">{hint}</span>}
      </div>
    </div>
  )
}
