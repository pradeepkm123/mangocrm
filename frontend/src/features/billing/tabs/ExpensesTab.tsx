import { useEffect, useMemo, useState } from 'react'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { Plus, Tags, Trash2, X } from 'lucide-react'
import { ApiError, api, del, get, patch, post, put, qs } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { fmtDate, toRupees, ymd } from '@/lib/utils'
import { useAuth, useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { Checkbox, Field, Input, Select } from '@/components/ui/form'
import { DataTable, type Column } from '@/components/ui/data-table'
import { Badge, Empty, ErrorState, Pagination, Panel } from '@/components/ui/misc'
import { Dialog, useConfirm } from '@/components/ui/dialog'
import { AttachButton, FileList } from '@/components/media'
import { errMsg, usePeople } from '../../shared'
import { AccountSelect, DateRange, GST_RATES, MODES, SearchBox, isoOf, money, refId, refName, refreshBilling, rupeeInput, ymdOf, type Range } from '../kit'
import type { Expense } from '../types'

type Meta = { total: number; page: number; limit: number; pages: number; amount: number; byCategory: { category: string; total: number; gst: number; n: number }[] }

/** Business expenses by category, paid from cash or bank, with optional input GST and receipts. */
export default function ExpensesTab() {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const [f, setF] = useState({ q: '', category: '', from: `${ymd().slice(0, 7)}-01`, to: ymd(), page: 1 })
  const [edit, setEdit] = useState<Expense | 'new' | null>(null)
  const [cats, setCats] = useState(false)
  const [sp, setSp] = useSearchParams()
  // ?add=1 (Create new › Expense) opens the new-expense form once
  useEffect(() => {
    if (sp.get('add') !== '1') return
    if (can('expenses.create')) setEdit('new')
    setSp(new URLSearchParams({ tab: 'expenses' }), { replace: true })
  }, [sp, setSp, can])
  const categories = useQuery({ queryKey: ['billing', 'expense-categories'], queryFn: () => get<string[]>('/billing/expense-categories') })
  const list = useQuery({
    queryKey: ['billing', 'expenses', f],
    queryFn: () => api<{ data: Expense[]; meta: Meta }>(`/billing/expenses${qs({ ...f, limit: 50 })}`),
    placeholderData: keepPreviousData,
  })
  const remove = useMutation({
    mutationFn: (id: string) => del(`/billing/expenses/${id}`),
    onSuccess: () => {
      toast.success('Expense deleted')
      refreshBilling(qc)
    },
    onError: errMsg,
  })
  const columns = useMemo<Column<Expense>[]>(
    () => [
      { key: 'date', header: 'Date', cell: (e) => fmtDate(e.date) },
      { key: 'category', header: 'Category', fixed: true, cell: (e) => <Badge>{e.category}</Badge> },
      { key: 'payee', header: 'Paid to', cell: (e) => <div className="min-w-0"><b className="block truncate">{e.payee || refName(e.vendorId) || '—'}</b>{e.description && <span className="block truncate text-xs text-dim">{e.description}</span>}</div> },
      { key: 'mode', header: 'Paid from', cell: (e) => <span className="text-dim">{[e.mode, refName(e.accountId)].filter(Boolean).join(' · ')}</span> },
      { key: 'paidBy', header: 'Paid by', cell: (e) => <span className="text-dim">{refName(e.paidById) || '—'}</span>, hidden: true },
      { key: 'gst', header: 'GST', className: 'text-right', cell: (e) => (e.gstRate ? <span className="tabular-nums text-dim">{money(e.cgst + e.sgst + e.igst)}</span> : <span className="text-faint">—</span>) },
      { key: 'receipts', header: 'Receipt', cell: (e) => (e.receipts?.length ? <a className="text-xs font-bold text-accent hover:underline" href={e.receipts[0].url} target="_blank" rel="noreferrer" onClick={(x) => x.stopPropagation()}>View{e.receipts.length > 1 ? ` (${e.receipts.length})` : ''}</a> : <span className="text-faint">—</span>), hidden: true },
      { key: 'total', header: 'Total', className: 'text-right', cell: (e) => <b className="tabular-nums">{money(e.total)}</b> },
      ...(can('expenses.delete')
        ? [
            {
              key: 'x',
              header: '',
              fixed: true,
              cell: (e: Expense) => (
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={`Delete expense of ${money(e.total)}`}
                  onClick={async (x) => {
                    x.stopPropagation()
                    if ((await confirm({ title: 'Delete this expense?', confirm: 'Delete', danger: true })).ok) remove.mutate(e.id)
                  }}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              ),
            },
          ]
        : []),
    ],
    [can, confirm, remove],
  )
  const m = list.data?.meta
  return (
    <div className="space-y-3">
      {m && !!m.byCategory.length && (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setF({ ...f, category: '', page: 1 })} className={`rounded-xl border px-3 py-2 text-left text-xs ${!f.category ? 'border-accent bg-tint' : 'border-line bg-surface'}`}>
            <span className="block font-bold text-dim">All categories</span>
            <b className="tabular-nums">{money(m.amount)}</b>
          </button>
          {m.byCategory.map((c) => (
            <button key={c.category} type="button" onClick={() => setF({ ...f, category: f.category === c.category ? '' : c.category, page: 1 })} className={`rounded-xl border px-3 py-2 text-left text-xs ${f.category === c.category ? 'border-accent bg-tint' : 'border-line bg-surface'}`}>
              <span className="block font-bold text-dim">{c.category}</span>
              <b className="tabular-nums">{money(c.total)}</b>
            </button>
          ))}
          {can('expenses.edit') && (
            <button type="button" onClick={() => setCats(true)} className="rounded-xl border border-dashed border-line px-3 py-2 text-left text-xs font-bold text-accent hover:border-accent hover:bg-tint">
              <Plus className="mb-0.5 h-4 w-4" /> Add category
            </button>
          )}
        </div>
      )}
      <Panel>
        {list.error ? (
          <ErrorState error={list.error} onRetry={list.refetch} />
        ) : (
          <>
            <DataTable
              id="billing-expenses"
              rows={list.data?.data}
              columns={columns}
              loading={list.isLoading}
              onRowClick={can('expenses.edit') ? (e) => setEdit(e) : undefined}
              toolbar={
                <div className="flex w-full flex-wrap items-end gap-2">
                  <SearchBox value={f.q} onChange={(q) => setF({ ...f, q, page: 1 })} placeholder="Search payee, note or reference…" />
                  <Field label="Category" className="w-44">
                    <Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value, page: 1 })}>
                      <option value="">All categories</option>
                      {categories.data?.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </Select>
                  </Field>
                  <DateRange allowAll value={f.from ? { from: f.from, to: f.to } : { from: '', to: '' }} onChange={(r: Range) => setF({ ...f, from: r.from, to: r.from ? r.to : '', page: 1 })} />
                  {can('expenses.edit') && (
                    <Button variant="secondary" onClick={() => setCats(true)}>
                      <Tags className="h-4 w-4" /> Categories
                    </Button>
                  )}
                  {can('expenses.create') && (
                    <Button onClick={() => setEdit('new')}>
                      <Plus className="h-4 w-4" /> Expense
                    </Button>
                  )}
                </div>
              }
              empty={<Empty title="No expenses in this period">Record rent, power, fuel and other costs to see real profit.</Empty>}
            />
            {list.data && (
              <Pagination page={list.data.meta.page} pages={list.data.meta.pages} total={list.data.meta.total} onPage={(page) => setF({ ...f, page })} />
            )}
          </>
        )}
      </Panel>
      <ExpenseForm expense={edit === 'new' ? null : edit} open={edit !== null} onOpenChange={(o) => !o && setEdit(null)} categories={categories.data || []} />
      <CategoriesDialog open={cats} onOpenChange={setCats} categories={categories.data || []} />
    </div>
  )
}

const blank = { date: ymd(), category: '', payee: '', description: '', amount: '', gstRate: '0', gstIncluded: false, interState: false, supplierGstin: '', mode: 'Cash', accountId: '', reference: '', paidById: '' }

function ExpenseForm({ expense, open, onOpenChange, categories }: { expense: Expense | null; open: boolean; onOpenChange: (o: boolean) => void; categories: string[] }) {
  const qc = useQueryClient()
  const can = useCan()
  const me = useAuth((s) => s.profile?.user.id) || ''
  const people = usePeople()
  const [v, setV] = useState(blank)
  const [files, setFiles] = useState<FileRef[]>([])
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [newCat, setNewCat] = useState<string | null>(null)
  useEffect(() => {
    if (!open) return
    setErrors({})
    setNewCat(null)
    if (expense) {
      setV({
        date: ymdOf(expense.date),
        category: expense.category,
        payee: expense.payee || '',
        description: expense.description || '',
        amount: toRupees(expense.gstIncluded ? expense.total : expense.amount),
        gstRate: String(expense.gstRate || 0),
        gstIncluded: !!expense.gstIncluded,
        interState: expense.interState,
        supplierGstin: expense.supplierGstin || '',
        mode: expense.mode,
        accountId: refId(expense.accountId),
        reference: expense.reference || '',
        paidById: refId(expense.paidById),
      })
      setFiles(expense.receipts || [])
    } else {
      setV({ ...blank, category: categories[0] || '', paidById: me })
      setFiles([])
    }
  }, [open, expense]) // eslint-disable-line react-hooks/exhaustive-deps
  // Opened before the categories arrived (e.g. from Create new): pick the first one when they do.
  const firstCategory = categories[0] || ''
  useEffect(() => {
    if (open && !expense && firstCategory) setV((x) => (x.category ? x : { ...x, category: firstCategory }))
  }, [open, expense, firstCategory])
  const entered = Math.round(Number(v.amount || 0) * 100)
  const rate = Number(v.gstRate || 0)
  const included = v.gstIncluded && rate > 0
  // the same split the API makes: GST-inclusive totals stay exact
  const amount = included ? Math.round((entered * 100) / (100 + rate)) : entered
  const tax = included ? entered - amount : Math.round((amount * rate) / 100)
  // a new category is added to the list first (expenses only accept listed categories)
  const addCategory = useMutation({
    mutationFn: (c: string) => put<string[]>('/billing/expense-categories', { categories: [...categories, c] }),
    onSuccess: (_r, c) => {
      qc.invalidateQueries({ queryKey: ['billing', 'expense-categories'] })
      setV((x) => ({ ...x, category: c }))
      setNewCat(null)
      toast.success(`Category “${c}” added`)
    },
    onError: errMsg,
  })
  const saveCat = () => {
    const c = (newCat || '').trim()
    if (!c) return
    const same = categories.find((x) => x.toLowerCase() === c.toLowerCase())
    if (same) {
      setV({ ...v, category: same })
      setNewCat(null)
    } else addCategory.mutate(c)
  }
  const m = useMutation({
    mutationFn: () => {
      const body = {
        date: isoOf(v.date),
        category: v.category,
        payee: v.payee || undefined,
        description: v.description || undefined,
        amount: Number(v.amount),
        gstRate: Number(v.gstRate),
        gstIncluded: included,
        interState: v.interState,
        supplierGstin: v.supplierGstin || undefined,
        mode: v.mode,
        accountId: v.accountId || undefined,
        reference: v.reference || undefined,
        paidById: v.paidById || null,
        receiptIds: files.map((f) => f.id),
      }
      return expense ? patch<Expense>(`/billing/expenses/${expense.id}`, body) : post<Expense>('/billing/expenses', body)
    },
    onSuccess: () => {
      toast.success('Expense saved')
      refreshBilling(qc)
      onOpenChange(false)
    },
    onError: (e) => {
      if (e instanceof ApiError) setErrors(e.fieldErrors())
      errMsg(e)
    },
  })
  const s = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value })
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={expense ? 'Edit expense' : 'New expense'}
      className="max-w-2xl"
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!v.category || !(amount > 0) || newCat !== null} loading={m.isPending} onClick={() => m.mutate()}>
            Save {amount > 0 ? money(amount + tax) : ''}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Date" error={errors.date}>
          <Input type="date" value={v.date} max={ymd()} onChange={s('date')} />
        </Field>
        {newCat === null ? (
          <Field label="Category" error={errors.category}>
            <div className="flex gap-2">
              <Select value={v.category} onChange={s('category')} aria-label="Category">
                {!categories.includes(v.category) && v.category && <option>{v.category}</option>}
                {categories.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </Select>
              {can('expenses.edit') && (
                <Button variant="secondary" size="icon" aria-label="Add a category" title="Add a category" onClick={() => setNewCat('')}>
                  <Plus className="h-4 w-4" />
                </Button>
              )}
            </div>
          </Field>
        ) : (
          <Field label="New category" hint="Added to your expense categories">
            <div className="flex gap-2">
              <Input
                autoFocus
                value={newCat}
                maxLength={60}
                placeholder="Courier"
                onChange={(e) => setNewCat(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') saveCat()
                  if (e.key === 'Escape') {
                    e.stopPropagation()
                    setNewCat(null)
                  }
                }}
              />
              <Button variant="secondary" loading={addCategory.isPending} disabled={!newCat.trim()} onClick={saveCat}>
                Add
              </Button>
              <Button variant="ghost" size="icon" aria-label="Cancel new category" onClick={() => setNewCat(null)}>
                <X className="h-4 w-4" />
              </Button>
            </div>
          </Field>
        )}
        <Field label="Paid to" error={errors.payee}>
          <Input value={v.payee} onChange={s('payee')} maxLength={140} placeholder="Shop, landlord, courier…" />
        </Field>
        <Field label="Paid by" error={errors.paidById} hint="The staff member who paid">
          <Select value={v.paidById} onChange={s('paidById')}>
            <option value="">—</option>
            {v.paidById && !people.data?.some((p) => p.id === v.paidById) && <option value={v.paidById}>{refName(expense?.paidById) || 'Former staff member'}</option>}
            {people.data?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.id === me ? ' (me)' : ''}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={included ? 'Amount paid, GST included (₹)' : 'Amount before GST (₹)'} error={errors.amount}>
          <Input inputMode="decimal" value={v.amount} onChange={(e) => setV({ ...v, amount: rupeeInput(e.target.value) })} />
        </Field>
        <Field label="GST on this bill" hint={rate ? `${included ? `Before GST ${money(amount)} · ` : ''}input GST ${money(tax)} · total ${money(amount + tax)}` : 'Choose a rate if the bill shows GST you can claim'}>
          <Select value={v.gstRate} onChange={s('gstRate')}>
            {GST_RATES.map((g) => (
              <option key={g} value={g}>
                {g ? `${g}%` : 'No GST'}
              </option>
            ))}
          </Select>
        </Field>
        {rate > 0 && (
          <>
            <div className="sm:col-span-2">
              <Checkbox checked={v.gstIncluded} onChange={(x) => setV({ ...v, gstIncluded: x })} label="The amount includes GST (enter the bill's total)" />
            </div>
            <Field label="Supplier GSTIN" error={errors.supplierGstin}>
              <Input value={v.supplierGstin} onChange={(e) => setV({ ...v, supplierGstin: e.target.value.toUpperCase() })} maxLength={15} />
            </Field>
            <Field>
              <Checkbox className="mt-7" checked={v.interState} onChange={(x) => setV({ ...v, interState: x })} label="Supplier in another state (IGST)" />
            </Field>
          </>
        )}
        <Field label="Mode" error={errors.mode}>
          <Select value={v.mode} onChange={s('mode')}>
            {MODES.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </Select>
        </Field>
        <AccountSelect value={v.accountId} onChange={(accountId) => setV({ ...v, accountId })} mode={v.mode} label="Paid from" />
        <Field label="Note" error={errors.description}>
          <Input value={v.description} onChange={s('description')} maxLength={500} placeholder="What it was for" />
        </Field>
        <Field label="Reference" error={errors.reference} hint="Bill or UTR number">
          <Input value={v.reference} onChange={s('reference')} maxLength={120} />
        </Field>
        <div className="sm:col-span-2">
          <FileList files={files} onRemove={(f) => setFiles(files.filter((x) => x.id !== f.id))} className="mb-2" />
          {files.length < 5 && <AttachButton purpose="expense.receipt" label="Attach receipt" accept="image/*,application/pdf" onUploaded={(f) => setFiles([...files, f])} />}
        </div>
      </div>
    </Dialog>
  )
}

function CategoriesDialog({ open, onOpenChange, categories }: { open: boolean; onOpenChange: (o: boolean) => void; categories: string[] }) {
  const qc = useQueryClient()
  const [list, setList] = useState<string[]>([])
  const [add, setAdd] = useState('')
  useEffect(() => {
    if (open) {
      setList(categories)
      setAdd('')
    }
  }, [open, categories])
  const m = useMutation({
    mutationFn: () => put<string[]>('/billing/expense-categories', { categories: list }),
    onSuccess: () => {
      toast.success('Categories saved')
      refreshBilling(qc)
      onOpenChange(false)
    },
    onError: errMsg,
  })
  const addOne = () => {
    const c = add.trim()
    if (c && !list.some((x) => x.toLowerCase() === c.toLowerCase())) setList([...list, c])
    setAdd('')
  }
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Expense categories"
      description="Existing expenses keep their category if you remove it from this list."
      footer={
        <>
          <Button variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!list.length} loading={m.isPending} onClick={() => m.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-wrap gap-2">
        {list.map((c) => (
          <span key={c} className="inline-flex items-center gap-1 rounded-xl border border-line bg-s2 py-1 pl-3 pr-1 text-[13px] font-semibold">
            {c}
            <button type="button" className="rounded-lg p-1 text-faint hover:bg-hover hover:text-bad" aria-label={`Remove ${c}`} onClick={() => setList(list.filter((x) => x !== c))}>
              <X className="h-3.5 w-3.5" />
            </button>
          </span>
        ))}
      </div>
      <div className="mt-4 flex items-end gap-2">
        <Field label="Add a category" className="flex-1">
          <Input value={add} maxLength={60} onChange={(e) => setAdd(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addOne()} />
        </Field>
        <Button variant="secondary" onClick={addOne} disabled={!add.trim()}>
          Add
        </Button>
      </div>
    </Dialog>
  )
}
