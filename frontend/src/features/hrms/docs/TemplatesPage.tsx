import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { Download, FilePen, Plus } from 'lucide-react'
import { get, post } from '@/lib/api'
import { fmtDate } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/ui/form'
import { Badge, Empty, ErrorState, PageHeader, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { asId, plural } from '../util'
import { LetterSettings } from './LetterSettings'
import { TemplateEditor } from './TemplateEditor'
import { Callout } from './ui'
import type { DefaultsResult, Template, TemplateList } from './types'
import { useAsk } from './util'

type Tab = 'templates' | 'settings'

/**
 * Document Templates (HR and the Super Admin): the letter texts, and the company's letter settings on a second tab. Only an approved
 * template makes a letter; every edit goes back to draft and is approved again. A link (?template=<id>) opens that template.
 */
export default function TemplatesPage() {
  const [params, setParams] = useSearchParams()
  // The tab is the address's (?tab=settings), so a link to this page followed while already on it (a notice, a Help article) is followed.
  const tab: Tab = params.get('tab') === 'settings' ? 'settings' : 'templates'
  const linkedTemplate = asId(params.get('template'))
  const [edit, setEdit] = useState<string | null>(linkedTemplate)
  const [seenTemplate, setSeenTemplate] = useState(linkedTemplate)
  if (seenTemplate !== linkedTemplate) {
    setSeenTemplate(linkedTemplate)
    if (linkedTemplate) setEdit(linkedTemplate)
  }
  const [installed, setInstalled] = useState<DefaultsResult | null>(null)
  const qc = useQueryClient()
  const confirm = useAsk()
  const q = useQuery({ queryKey: ['hrms', 'templates'], queryFn: () => get<TemplateList>('/hrms/templates') })
  const d = q.data

  const install = useMutation({
    mutationFn: () => post<DefaultsResult>('/hrms/templates/defaults'),
    onSuccess: (r) => {
      setInstalled(r)
      toast.success(r.created.length ? `Added ${plural(r.created.length, 'standard template')} as drafts. Have them reviewed before you approve them.` : 'The standard set is already installed.')
      qc.invalidateQueries({ queryKey: ['hrms'] })
    },
    onError: errMsg,
  })
  const askInstall = async () => {
    const ok = (await confirm({
      title: 'Install the standard set of letter templates?',
      body: (
        <span className="block space-y-2">
          <span className="block">One plain, general draft for each kind of letter. <b>They are drafts, not legal advice: your own adviser should review each one before you approve it.</b> They make no letters until you approve them.</span>
          <span className="block">Pressing this again adds nothing: a kind of letter that already has its standard template is left alone.</span>
        </span>
      ),
      confirm: 'Install the drafts',
    })).ok
    if (ok) install.mutate()
  }
  const switchTab = (t: Tab) => {
    setParams((p) => { const n = new URLSearchParams(p); if (t === 'settings') n.set('tab', 'settings'); else n.delete('tab'); return n }, { replace: true })
  }
  const closeEditor = () => {
    setEdit(null)
    if (params.has('template')) setParams((p) => { const n = new URLSearchParams(p); n.delete('template'); return n }, { replace: true })
  }

  return (
    <div className="page-in">
      <PageHeader
        kicker="Human Resources"
        title="Document Templates"
        subtitle="The letters HR makes for employees: offer, appointment, agreement, salary revision, relieving and experience. Only an approved template makes a letter. Only HR and the Super Admin can see this page."
        actions={tab === 'templates' && (
          <>
            <Button variant="secondary" onClick={askInstall} loading={install.isPending}><Download className="h-4 w-4" aria-hidden /> Install the standard set</Button>
            <Button onClick={() => setEdit('new')} disabled={!d}><Plus className="h-4 w-4" aria-hidden /> New template</Button>
          </>
        )}
      />
      <div className="space-y-4">
        <Segmented
          tabs
          label="View"
          value={tab}
          onChange={switchTab}
          options={[{ value: 'templates', label: 'Templates' }, { value: 'settings', label: 'Letter settings' }]}
        />
        {tab === 'settings' ? <LetterSettings /> : (
          <>
            {installed && (
              <Callout tone="warn" role="status" title={installed.created.length ? `${plural(installed.created.length, 'standard template')} added as drafts` : 'Nothing was added'}>
                <p>{installed.notice}</p>
                {installed.skipped.length > 0 && <p className="mt-1 text-xs">Already there, left as they are: {installed.skipped.map((s) => s.typeLabel).join(', ')}.</p>}
                <Button size="sm" variant="ghost" className="mt-1 min-h-9" onClick={() => setInstalled(null)}>Dismiss</Button>
              </Callout>
            )}
            <Callout tone="info" title="Only an approved template makes a letter">
              A new template, and every edit of one, is a draft until it is approved. Editing an approved template saves a new version and puts it back to draft; the old text is kept in its earlier versions.
            </Callout>
            {q.error && !d ? <ErrorState error={q.error} onRetry={q.refetch} /> : !d ? <SkeletonRows rows={4} /> : (
              <div className="space-y-4">
                {!d.items.length && (
                  <Panel>
                    <Empty
                      title="No templates yet"
                      icon={<FilePen className="h-6 w-6" />}
                      action={<div className="flex flex-wrap justify-center gap-2"><Button onClick={askInstall} loading={install.isPending}><Download className="h-4 w-4" aria-hidden /> Install the standard set</Button><Button variant="secondary" onClick={() => setEdit('new')}><Plus className="h-4 w-4" aria-hidden /> New template</Button></div>}
                    >
                      Install the standard drafts and have them reviewed, or write your own. Nothing can be generated until a template is approved.
                    </Empty>
                  </Panel>
                )}
                {d.items.length > 0 && d.types.map((type) => {
                  const rows = d.items.filter((t) => t.type === type.key)
                  const approved = d.approved[type.key] || 0
                  return (
                    <Panel key={type.key} pad={false}>
                      <div className="flex flex-wrap items-center gap-2 px-4 pt-4 md:px-5">
                        <h3 className="text-[15px] font-extrabold">{type.label}</h3>
                        {approved > 0 ? <Badge tone="ok">{approved} approved</Badge> : <Badge tone="warn">No approved template: this letter cannot be made yet</Badge>}
                        {type.salary && <span className="text-xs text-faint">May print salary figures</span>}
                      </div>
                      {!rows.length ? (
                        <p className="px-4 py-3 text-[13px] text-dim md:px-5">No template for this letter yet.</p>
                      ) : (
                        <ul className="mt-2 divide-y divide-line" aria-label={`${type.label} templates`}>
                          {rows.map((t) => <TemplateRow key={t.id} t={t} onOpen={() => setEdit(t.id)} />)}
                        </ul>
                      )}
                      <div className="h-2" />
                    </Panel>
                  )
                })}
              </div>
            )}
          </>
        )}
      </div>
      {edit && d && <TemplateEditor id={edit} list={d} onClose={closeEditor} onOpen={setEdit} />}
    </div>
  )
}

function TemplateRow({ t, onOpen }: { t: Template; onOpen: () => void }) {
  return (
    <li>
      <button type="button" onClick={onOpen} aria-label={`${t.name}: open, ${t.status}, version ${t.version}`} className="flex min-h-11 w-full flex-col gap-1 px-4 py-3 text-left hover:bg-hover md:px-5">
        <span className="flex flex-wrap items-center gap-1.5">
          <b className="min-w-0 break-words text-[14px]">{t.name}</b>
          <Badge tone={t.status === 'approved' ? 'ok' : 'warn'}>{t.status === 'approved' ? 'Approved' : 'Draft'}</Badge>
          <Badge>Version {t.version}</Badge>
          {t.isDefault && <Badge tone="info">Standard wording</Badge>}
        </span>
        <span className="text-xs text-dim">
          {t.status === 'approved' ? `Approved ${fmtDate(t.approvedAt)}${t.approvedBy ? ` by ${t.approvedBy.name}` : ''}` : `Edited ${fmtDate(t.updatedAt)}${t.updatedBy ? ` by ${t.updatedBy.name}` : ''}; not approved`}
          {t.extras.length > 0 ? ` · asks for ${t.extras.length} ${t.extras.length === 1 ? 'value' : 'values'} when a letter is made` : ''}
        </span>
      </button>
    </li>
  )
}
