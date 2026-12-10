import { Field, Select } from '@/components/ui/form'
import { usePeople } from '../shared'
import { availability, useWarrantyEngineers } from './warranty'

/**
 * "Service engineer taking care": each engineer with today's availability. Falls back to the people
 * list when the engineers list cannot be loaded; the engineer already on the case always stays in the list.
 */
export function EngineerSelect({ value, onChange, current, label = 'Service engineer taking care', empty = 'Not chosen', className }: { value: string; onChange: (id: string) => void; current?: { id: string; name: string } | null; label?: string; empty?: string; className?: string }) {
  const engineers = useWarrantyEngineers()
  const people = usePeople()
  const list: { id: string; name: string; note?: string }[] = engineers.data?.length ? engineers.data.map((e) => ({ id: e.id, name: e.name, note: availability(e) })) : (people.data || []).map((p) => ({ id: p.id, name: p.name }))
  if (current && !list.some((e) => e.id === current.id)) list.unshift({ id: current.id, name: current.name })
  const chosen = engineers.data?.find((e) => e.id === value)
  const away = chosen && (chosen.leave || chosen.permission?.now)
  return (
    <Field label={label} className={className} hint={chosen ? <span className={away ? 'font-bold text-warn' : undefined}>{availability(chosen)}{chosen.role ? ` · ${chosen.role}` : ''}</span> : undefined}>
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{empty}</option>
        {list.map((e) => (
          <option key={e.id} value={e.id}>
            {e.note ? `${e.name} — ${e.note}` : e.name}
          </option>
        ))}
      </Select>
    </Field>
  )
}
