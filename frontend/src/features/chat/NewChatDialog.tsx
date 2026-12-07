import { useEffect, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ArrowLeft, Users } from 'lucide-react'
import { post } from '@/lib/api'
import { Dialog } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Field, Input } from '@/components/ui/form'
import { errMsg } from '../shared'
import { usePeopleSearch, type ChatDetail } from './api'
import { PeoplePicker } from './People'

/** Start a direct message, or create a group with a name and members. */
export function NewChatDialog({ open, onOpenChange, onOpened }: { open: boolean; onOpenChange: (o: boolean) => void; onOpened: (id: string) => void }) {
  const qc = useQueryClient()
  const [mode, setMode] = useState<'dm' | 'group'>('dm')
  const [name, setName] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [nameError, setNameError] = useState<string>()
  const people = usePeopleSearch('', open)
  useEffect(() => {
    if (open) {
      setMode('dm')
      setName('')
      setPicked([])
      setNameError(undefined)
    }
  }, [open])
  const done = (c: ChatDetail) => {
    qc.invalidateQueries({ queryKey: ['chat', 'list'] })
    onOpenChange(false)
    onOpened(c.id)
  }
  const dm = useMutation({ mutationFn: (userId: string) => post<ChatDetail>('/chats/dm', { userId }), onSuccess: done, onError: errMsg })
  const group = useMutation({
    mutationFn: () => post<ChatDetail>('/chats', { name: name.trim(), memberIds: picked }),
    onSuccess: (c) => {
      toast.success(`Group “${c.name}” created`)
      done(c)
    },
    onError: errMsg,
  })
  const create = () => {
    if (!name.trim()) return setNameError('Give the group a name')
    if (!picked.length) return toast.error('Choose at least one person')
    group.mutate()
  }
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={mode === 'dm' ? 'New chat' : 'New group'}
      description={mode === 'dm' ? 'Message someone in your organization, or start a group.' : 'Name the group and choose who is in it. You will be its admin.'}
      footer={
        mode === 'group' ? (
          <>
            <Button variant="secondary" onClick={() => setMode('dm')}>
              <ArrowLeft className="h-4 w-4" /> Back
            </Button>
            <Button loading={group.isPending} onClick={create}>
              Create group{picked.length ? ` (${picked.length + 1})` : ''}
            </Button>
          </>
        ) : undefined
      }
    >
      {mode === 'dm' ? (
        <>
          <button type="button" onClick={() => setMode('group')} className="mb-3 flex w-full items-center gap-3 rounded-xl border border-line px-3 py-2.5 text-left hover:bg-hover">
            <span className="grid h-9 w-9 place-items-center rounded-full bg-tint text-accent">
              <Users className="h-5 w-5" />
            </span>
            <span>
              <b className="block text-[13.5px]">New group</b>
              <span className="text-xs text-dim">Talk to several people together</span>
            </span>
          </button>
          <PeoplePicker people={people.data} loading={people.isLoading || dm.isPending} onPick={(p) => dm.mutate(p.id)} emptyText="No colleagues yet. Invite your team from the Team page." />
        </>
      ) : (
        <div className="space-y-3">
          <Field label="Group name" error={nameError}>
            <Input value={name} onChange={(e) => { setName(e.target.value); setNameError(undefined) }} maxLength={80} placeholder="e.g. Site team, Sales" autoFocus />
          </Field>
          <PeoplePicker people={people.data} loading={people.isLoading} selected={picked} onToggle={(id, on) => setPicked((p) => (on ? [...p, id] : p.filter((x) => x !== id)))} />
        </div>
      )}
    </Dialog>
  )
}
