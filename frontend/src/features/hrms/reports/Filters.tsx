import { Field, Input, Select } from '@/components/ui/form'
import { useBranches } from '../../settings/Branches'
import { PersonPicker } from '../assets/pickers'
import type { PickedPerson } from '../assets/types'
import { AnnouncementPicker, type PickedPost } from './pickers'
import type { FilterDef } from './types'
import type { Values } from './util'

export type Picks = { announcementId?: PickedPost | null; approverId?: PickedPerson | null }

/** The filters where the empty choice means the report's own default, not "any". */
const DEFAULTED = new Set(['by', 'who'])

function BranchSelect({ label, value, onChange, error }: { label: string; value: string; onChange: (v: string) => void; error?: string }) {
  // The branches are asked for only when a report that has a branch filter is open.
  const branches = useBranches()
  return (
    <Field label={label} error={error}>
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">All branches</option>
        {(branches.data || []).map((b) => <option key={b.id} value={b.id}>{b.name}{b.active ? '' : ' (closed)'}</option>)}
      </Select>
    </Field>
  )
}

/**
 * The filters of one report, drawn from what the catalogue says it takes (a filter the server adds shows up here with no change to the
 * page). A filter that is a person or an announcement is chosen from a search that asks the server only while it is used. The words
 * beside a field are the page's own check first and the server's own 422 after it.
 */
export function Filters({ defs, values, errors, picks, onChange, onPick }: {
  defs: FilterDef[]
  values: Values
  errors: Record<string, string>
  picks: Picks
  onChange: (key: string, value: string) => void
  onPick: (key: keyof Picks, pick: PickedPost | PickedPerson | null) => void
}) {
  if (!defs.length) return <p className="text-[13px] text-dim">This report has no filters: it covers the whole company.</p>
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {defs.map((f) => {
        const error = errors[f.key]
        const value = values[f.key] || ''
        if (f.type === 'date') {
          return (
            <Field key={f.key} label={f.label} error={error}>
              <Input type="date" value={value} onChange={(e) => onChange(f.key, e.target.value)} />
            </Field>
          )
        }
        if (f.type === 'enum') {
          return (
            <Field key={f.key} label={f.label} error={error}>
              <Select value={value} onChange={(e) => onChange(f.key, e.target.value)}>
                <option value="">{DEFAULTED.has(f.key) ? 'The default' : 'Any'}</option>
                {f.options.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
              </Select>
            </Field>
          )
        }
        if (f.type === 'bool') {
          return (
            <Field key={f.key} label={f.label} error={error}>
              <Select value={value} onChange={(e) => onChange(f.key, e.target.value)}>
                <option value="">Any</option>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </Select>
            </Field>
          )
        }
        if (f.type === 'int') {
          return (
            <Field key={f.key} label={f.label} error={error} hint={`A whole number from ${f.min} to ${f.max}. Leave it empty for the default.`}>
              <Input type="number" inputMode="numeric" min={f.min} max={f.max} step={1} value={value} onChange={(e) => onChange(f.key, e.target.value)} />
            </Field>
          )
        }
        // An id: a branch from the list, an announcement or a person from a search; any other is typed as the id it is.
        if (f.key === 'branchId') return <BranchSelect key={f.key} label={f.label} value={value} onChange={(v) => onChange(f.key, v)} error={error} />
        if (f.key === 'announcementId') {
          return (
            <Field key={f.key} label={f.label} error={error} className="sm:col-span-2 xl:col-span-2">
              <AnnouncementPicker
                label={`${f.label}: search`}
                value={picks.announcementId || null}
                invalid={Boolean(error)}
                onChange={(p) => { onPick('announcementId', p); onChange(f.key, p?.id || '') }}
              />
            </Field>
          )
        }
        if (f.key === 'approverId') {
          return (
            <Field key={f.key} label={f.label} error={error}>
              <PersonPicker
                label={`${f.label}: search`}
                value={picks.approverId || null}
                onlyActive={false}
                invalid={Boolean(error)}
                onChange={(p) => { onPick('approverId', p); onChange(f.key, p?.id || '') }}
              />
            </Field>
          )
        }
        return (
          <Field key={f.key} label={f.label} error={error} hint="The id of the record, as the report lists it.">
            <Input value={value} maxLength={24} autoComplete="off" onChange={(e) => onChange(f.key, e.target.value.trim())} />
          </Field>
        )
      })}
    </div>
  )
}
