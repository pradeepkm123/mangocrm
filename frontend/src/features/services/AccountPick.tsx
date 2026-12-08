import { useQuery } from '@tanstack/react-query'
import { get } from '@/lib/api'
import { Field, Select } from '@/components/ui/form'
import { useCan } from '@/store/auth'

type SvcAccount = { id: string; name: string; kind: 'cash' | 'bank'; isDefault: boolean }

/** Active bank & cash accounts (names only) for staff recording service and warranty money. */
export function useSvcAccounts() {
  const can = useCan()
  const allowed = ['services.edit', 'payments.create', 'warranty.edit'].some(can)
  return useQuery({ queryKey: ['service-accounts'], queryFn: () => get<SvcAccount[]>('/svc-accounts'), enabled: allowed, staleTime: 60_000 })
}

/** "Received into" picker. Empty = the default account for the payment mode. Hidden when no accounts exist. */
export function ReceivedInto({ value, onChange, mode, className }: { value: string; onChange: (v: string) => void; mode?: string; className?: string }) {
  const { data } = useSvcAccounts()
  if (!data?.length) return null
  const kind = mode === 'Cash' ? 'cash' : 'bank'
  const fallback = data.find((a) => a.kind === kind && a.isDefault) || data.find((a) => a.kind === kind)
  return (
    <Field label="Received into" className={className} hint={!value && fallback ? `Default for ${mode || 'this mode'}: ${fallback.name}` : undefined}>
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Default account</option>
        {data.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name} ({a.kind === 'cash' ? 'Cash' : 'Bank'})
          </option>
        ))}
      </Select>
    </Field>
  )
}
