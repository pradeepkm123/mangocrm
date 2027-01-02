import type { ReactNode } from 'react'
import * as M from '@radix-ui/react-dropdown-menu'
import { cn } from '@/lib/utils'

export const Menu = M.Root
export const MenuTrigger = M.Trigger

export function MenuContent({ children, align = 'end', className }: { children: ReactNode; align?: 'start' | 'end' | 'center'; className?: string }) {
  return (
    <M.Portal>
      <M.Content align={align} sideOffset={6} className={cn('glass-frosted z-50 min-w-48 rounded-[18px] p-1.5', className)}>
        {children}
      </M.Content>
    </M.Portal>
  )
}

/** `onSelect` may call `e.preventDefault()` to keep the menu open; `className` adjusts one item (a link-like action in a header, say). */
export function MenuItem({ children, onSelect, danger, disabled, className }: { children: ReactNode; onSelect?: (e: Event) => void; danger?: boolean; disabled?: boolean; className?: string }) {
  return (
    <M.Item
      disabled={disabled}
      onSelect={onSelect}
      className={cn(
        'flex cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] font-semibold outline-none data-[disabled]:opacity-40 data-[highlighted]:bg-hover',
        danger && 'text-bad',
        className,
      )}
    >
      {children}
    </M.Item>
  )
}

export function MenuCheck({ children, checked, onChange }: { children: ReactNode; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <M.CheckboxItem
      checked={checked}
      onCheckedChange={(v) => onChange(!!v)}
      onSelect={(e) => e.preventDefault()}
      className="flex cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2 text-[13px] font-semibold outline-none data-[highlighted]:bg-hover"
    >
      <span className={cn('grid h-4 w-4 place-items-center rounded border border-line text-[10px]', checked && 'border-accent bg-accent text-white')}>{checked ? '✓' : ''}</span>
      {children}
    </M.CheckboxItem>
  )
}

export const MenuSep = () => <M.Separator className="my-1 h-px bg-line" />
export const MenuLabel = ({ children }: { children: ReactNode }) => <M.Label className="px-3 pb-1 pt-2 text-[11px] font-bold uppercase tracking-wider text-faint">{children}</M.Label>
