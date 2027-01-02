import { NavLink } from 'react-router-dom'
import { cn } from '@/lib/utils'

/** The two pages of the policy area as links (each has its own address): the library, and the read-only overview of the HR settings. */
export function PolicyTabs() {
  const link = ({ isActive }: { isActive: boolean }) =>
    cn(
      'inline-flex min-h-9 items-center rounded-full px-4 text-[13px] font-bold whitespace-nowrap',
      isActive ? 'bg-accent text-accent-fg' : 'text-dim ring-1 ring-inset ring-edge hover:bg-hover hover:text-fg',
    )
  return (
    <nav aria-label="Policy pages" className="flex flex-wrap gap-2">
      <NavLink to="/hrms/policies" end className={link}>Policy library</NavLink>
      <NavLink to="/hrms/policies/settings" className={link}>HR settings overview</NavLink>
    </nav>
  )
}
