import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { PlugZap } from 'lucide-react'
import { put } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { Field, PasswordInput } from '@/components/ui/form'
import { KEY, count, type Connection } from './types'

/** The address box and its tips. On success every inventory query is fetched again. */
export function ConnectForm({ onDone, autoFocus }: { onDone?: () => void; autoFocus?: boolean }) {
  const qc = useQueryClient()
  const [uri, setUri] = useState('')
  const connect = useMutation({
    mutationFn: () => put<Connection>('/warehouse/connection', { uri: uri.trim() }),
    onSuccess: (r) => {
      const c = r.counts
      toast.success(c ? `Inventory connected: ${count(c.products)} products, ${count(c.warehouses)} warehouses, ${count(c.dispatches)} dispatch lines` : 'Inventory connected')
      setUri('')
      qc.invalidateQueries({ queryKey: [KEY] })
      onDone?.()
    },
  })
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        if (uri.trim().length >= 12) connect.mutate()
      }}
    >
      <Field
        label="Inventory database address"
        error={connect.error ? (connect.error as Error).message : undefined}
        hint="The connection string from MongoDB Atlas, ending with the database name. It is stored encrypted and never shown again."
      >
        <PasswordInput
          value={uri}
          autoFocus={autoFocus}
          autoComplete="off"
          spellCheck={false}
          placeholder="mongodb+srv://user:password@cluster.mongodb.net/database"
          onChange={(e) => {
            setUri(e.target.value)
            if (connect.error) connect.reset()
          }}
        />
      </Field>
      <ul className="list-disc space-y-1 pl-5 text-[13px] text-dim">
        <li>The CRM only reads this database. It never adds, changes or deletes anything in the inventory software.</li>
        <li>Use a database user that can only read: in MongoDB Atlas → Database Access, give it the “read” role on the inventory database.</li>
        <li>In Atlas → Network Access, allow the CRM’s server to connect.</li>
      </ul>
      <Button type="submit" loading={connect.isPending} disabled={uri.trim().length < 12}>
        <PlugZap className="h-4 w-4" /> Connect
      </Button>
    </form>
  )
}

export function ConnectDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Connect the inventory software" description="Paste the address of the inventory software’s database. The new address replaces the current one.">
      {open && <ConnectForm autoFocus onDone={() => onOpenChange(false)} />}
    </Dialog>
  )
}
