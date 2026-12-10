import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Pencil, Plus, X } from 'lucide-react'
import { ApiError, get, put } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Input } from '@/components/ui/form'
import { ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'
import { useSession } from '../auth/session'

/** GET/PUT /settings/lists: the fixed choices staff pick from. Editing needs settings.lists or settings.manage. */
type Lists = { leadSources: string[]; interests: string[]; callReasons: string[]; canEdit: boolean }
type Key = 'leadSources' | 'interests' | 'callReasons'

const GROUPS: { key: Key; label: string; hint: string; max: number; maxLen: number; min: number; placeholder: string }[] = [
  { key: 'leadSources', label: 'Lead sources', hint: 'Where the lead came from.', max: 50, maxLen: 60, min: 1, placeholder: 'e.g. Trade fair' },
  { key: 'interests', label: 'Interested in', hint: 'What the customer wants. Empty lets staff type anything.', max: 50, maxLen: 140, min: 0, placeholder: 'e.g. CCTV installation' },
  { key: 'callReasons', label: 'Call reasons', hint: 'Why an unknown number on Call leads can be ignored.', max: 30, maxLen: 120, min: 1, placeholder: 'e.g. Wrong number' },
]

export const useLists = (enabled = true) => useQuery({ queryKey: ['settings-lists'], queryFn: () => get<Lists>('/settings/lists'), enabled })

function Chips({ values, empty }: { values: string[]; empty: string }) {
  if (!values.length) return <p className="text-[13px] text-faint">{empty}</p>
  return (
    <div className="flex flex-wrap gap-1.5">
      {values.map((x) => (
        <span key={x} className="rounded-lg bg-s2 px-2 py-1 text-xs font-bold">{x}</span>
      ))}
    </div>
  )
}

/** Settings (and Profile, for people with only settings.lists): the three lists as chips, with Edit. */
export function ListsPanel({ className }: { className?: string }) {
  const lists = useLists()
  const [open, setOpen] = useState(false)
  const d = lists.data
  return (
    <Panel
      title="Lead sources, interests & call reasons"
      className={className}
      actions={d?.canEdit && <Button size="sm" variant="secondary" onClick={() => setOpen(true)}><Pencil className="h-3.5 w-3.5" /> Edit</Button>}
    >
      {lists.error ? (
        <ErrorState error={lists.error} onRetry={() => lists.refetch()} />
      ) : !d ? (
        <SkeletonRows rows={3} />
      ) : (
        <div className="grid gap-4">
          <p className="text-[13px] text-dim">The choices in the Source and Interested-in lists, and the reasons shown when ignoring a call. Only admins and staff given “Settings lists” can change them.</p>
          {GROUPS.map((g) => (
            <div key={g.key}>
              <b className="mb-1.5 block text-[12px] font-bold uppercase tracking-wider text-faint">{g.label}</b>
              <Chips values={d[g.key]} empty={g.key === 'interests' ? 'None yet: staff type what the customer wants.' : 'None yet.'} />
            </div>
          ))}
        </div>
      )}
      {open && d && <ListsDialog lists={d} onClose={() => setOpen(false)} />}
    </Panel>
  )
}

function ChipEditor({ group, values, onChange, error }: { group: (typeof GROUPS)[number]; values: string[]; onChange: (v: string[]) => void; error?: string }) {
  const [v, setV] = useState('')
  const id = `list-${group.key}`
  const text = v.trim().replace(/\s+/g, ' ')
  const dup = !!text && values.some((x) => x.toLowerCase() === text.toLowerCase())
  const full = values.length >= group.max
  const add = () => {
    if (!text || dup || full) return
    onChange([...values, text])
    setV('')
  }
  return (
    <section aria-labelledby={`${id}-label`}>
      <div className="mb-1.5 flex items-baseline gap-2">
        <b id={`${id}-label`} className="text-[13.5px]">{group.label}</b>
        <span className="text-xs text-faint">{group.hint}</span>
      </div>
      <div className="mb-2 flex flex-wrap gap-1.5">
        {values.map((x) => (
          <span key={x} className="inline-flex items-center gap-1 rounded-lg bg-s2 px-2 py-1 text-xs font-bold">
            {x}
            <button type="button" onClick={() => onChange(values.filter((y) => y !== x))} aria-label={`Remove ${x}`} className="rounded text-faint hover:text-bad focus-visible:text-bad">
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        {!values.length && <span className="text-xs text-faint">Nothing here yet.</span>}
      </div>
      <div className="flex gap-2">
        <Input
          value={v}
          maxLength={group.maxLen}
          aria-label={`Add to ${group.label}`}
          aria-invalid={dup || !!error || undefined}
          onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), add())}
          placeholder={full ? `Up to ${group.max} items` : `Add new… (${group.placeholder})`}
          disabled={full}
        />
        <Button variant="secondary" onClick={add} disabled={!text || dup || full}><Plus className="h-4 w-4" /> Add</Button>
      </div>
      {(dup || error) && <p role="alert" className="mt-1 text-xs font-semibold text-bad">{dup ? 'Already in the list' : error}</p>}
    </section>
  )
}

export function ListsDialog({ lists, onClose }: { lists: Lists; onClose: () => void }) {
  const qc = useQueryClient()
  const { reloadProfile } = useSession()
  const [v, setV] = useState<Record<Key, string[]>>({ leadSources: lists.leadSources, interests: lists.interests, callReasons: lists.callReasons })
  const [errors, setErrors] = useState<Partial<Record<Key, string>>>({})
  const save = useMutation({
    mutationFn: () => put<Lists>('/settings/lists', v),
    onSuccess: async () => {
      toast.success('Lists saved')
      qc.invalidateQueries({ queryKey: ['settings-lists'] })
      qc.invalidateQueries({ queryKey: ['org'] })
      qc.invalidateQueries({ queryKey: ['calls'] })
      await reloadProfile()
      onClose()
    },
    onError: (e) => {
      if (e instanceof ApiError) {
        const fe = e.fieldErrors()
        const mine = Object.fromEntries(Object.entries(fe).filter(([k]) => GROUPS.some((g) => k === g.key || k.startsWith(`${g.key}.`))).map(([k, m]) => [k.split('.')[0], m]))
        if (Object.keys(mine).length) setErrors(mine)
      }
      errMsg(e)
    },
  })
  const missing = GROUPS.filter((g) => v[g.key].length < g.min)
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      className="max-w-2xl"
      title="Settings lists"
      description="These are the choices staff pick from. Staff can't add new ones themselves."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button loading={save.isPending} disabled={missing.length > 0} onClick={() => save.mutate()}>Save</Button>
        </>
      }
    >
      <div className="grid gap-6">
        {GROUPS.map((g) => (
          <ChipEditor
            key={g.key}
            group={g}
            values={v[g.key]}
            onChange={(x) => { setV({ ...v, [g.key]: x }); setErrors({ ...errors, [g.key]: undefined }) }}
            error={errors[g.key] || (v[g.key].length < g.min ? 'Keep at least one.' : undefined)}
          />
        ))}
      </div>
    </Dialog>
  )
}
