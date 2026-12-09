import { Dialog } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'

/** "Save this quotation?" — shown when leaving the editor with unsaved changes. */
export function UnsavedDialog({
  open,
  docName,
  canDraft,
  saving,
  onSave,
  onDraft,
  onDiscard,
  onKeep,
}: {
  open: boolean
  /** Lower-case document name, e.g. "quotation". */
  docName: string
  /** Save as draft is offered for new documents and drafts only. */
  canDraft: boolean
  saving: 'final' | 'draft' | null
  onSave: () => void
  onDraft: () => void
  onDiscard: () => void
  onKeep: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !saving && onKeep()} title={`Save this ${docName}?`} description="You have changes that are not saved yet." className="max-w-md">
      <div className="grid gap-2">
        <Button size="lg" loading={saving === 'final'} disabled={!!saving} onClick={onSave}>
          Save {docName}
        </Button>
        {canDraft && (
          <Button size="lg" variant="secondary" loading={saving === 'draft'} disabled={!!saving} onClick={onDraft}>
            Save as draft
          </Button>
        )}
        <Button size="lg" variant="ghost" className="text-bad hover:text-bad" disabled={!!saving} onClick={onDiscard}>
          Discard changes
        </Button>
        <Button size="lg" variant="ghost" disabled={!!saving} onClick={onKeep}>
          Keep editing
        </Button>
      </div>
    </Dialog>
  )
}
