import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { CalendarDays, Copy, Plus, Smartphone } from 'lucide-react'
import { get, post } from '@/lib/api'
import { APP_NAME } from '@/lib/utils'
import { useCan } from '@/store/auth'
import { Button } from '@/components/ui/button'
import { useConfirm } from '@/components/ui/dialog'
import { Input } from '@/components/ui/form'
import { ErrorState, Panel, SkeletonRows } from '@/components/ui/misc'
import { errMsg } from '../shared'

type Links = { calendarPath: string; remindPath: string; sayUrl: string; canRemind: boolean }

/** Same base the app already uses for links other systems call (calls app, WhatsApp webhook). */
const apiBase = () => (import.meta.env.VITE_API_URL || window.location.origin).replace(/\/+$/, '')

const copy = (text: string, what: string) =>
  navigator.clipboard ? navigator.clipboard.writeText(text).then(() => toast.success(`${what} copied`), () => toast.error('Could not copy — select the text and copy it')) : toast.error('Copying is not available here — select the text and copy it')

const kicker = 'mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.14em] text-faint'

/**
 * Profile → Google Calendar · Siri & Google Assistant. A secret feed of the person's to-dos,
 * reminders and lead follow-ups for Google Calendar, a Siri Shortcuts link that turns speech into a
 * reminder, the Android "Say a reminder" shortcut, and "Reset my links".
 */
export function CalendarLinks() {
  const can = useCan()
  const qc = useQueryClient()
  const confirm = useConfirm()
  const allowed = can('tasks.view')
  const q = useQuery({ queryKey: ['calendar-links'], queryFn: () => get<Links>('/calendar/links'), enabled: allowed, staleTime: Infinity })
  const reset = useMutation({
    mutationFn: () => post<Links>('/calendar/links/reset'),
    onSuccess: (l) => { qc.setQueryData(['calendar-links'], l); toast.success('New links made', { description: 'The old calendar subscription and Siri shortcut no longer work. Add the new ones.' }) },
    onError: errMsg,
  })
  if (!allowed) return null
  const l = q.data
  const feed = l ? apiBase() + l.calendarPath : ''
  const webcal = feed.replace(/^https?:\/\//, 'webcal://')
  const hook = l ? apiBase() + l.remindPath : ''
  const shortcut = `${APP_NAME} reminder`

  return (
    <Panel className="lg:col-span-2" title="Google Calendar · Siri & Google Assistant">
      {q.error ? <ErrorState error={q.error} onRetry={q.refetch} /> : !l ? <SkeletonRows rows={4} /> : (
        <div className="grid gap-5 text-[13.5px]">
          <section>
            <h4 className={kicker}><CalendarDays className="h-3.5 w-3.5" /> Google Calendar</h4>
            <p className="text-dim">Your to-dos, reminders and lead follow-ups appear in Google Calendar. Google refreshes calendars you subscribe to every few hours, so a reminder added now can take a while to show there.</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <a href={`https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}`} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-2 whitespace-nowrap rounded-[10px] bg-accent px-3 text-xs font-bold text-accent-fg shadow-[0_8px_18px_color-mix(in_srgb,var(--accent)_30%,transparent)] transition-colors hover:brightness-110">
                <Plus className="h-4 w-4" /> Add to Google Calendar
              </a>
              <Button size="sm" variant="secondary" onClick={() => copy(feed, 'Calendar link')}><Copy className="h-4 w-4" /> Copy calendar link</Button>
            </div>
            <p className="mt-2 text-xs text-faint">On a computer: Google Calendar → Other calendars + → From URL → paste the link. Keep the link private: anyone who has it can see these items.</p>
          </section>

          {l.canRemind && (
            <section className="border-t border-line pt-4">
              <h4 className={kicker}><Smartphone className="h-3.5 w-3.5" /> Siri (iPhone)</h4>
              <ol className="list-decimal space-y-1 pl-5 text-dim">
                <li>Open the <b className="text-fg">Shortcuts</b> app and tap <b className="text-fg">+</b>.</li>
                <li>Add the action <b className="text-fg">Dictate Text</b>, then <b className="text-fg">URL Encode</b> (it encodes the dictated text).</li>
                <li>Add <b className="text-fg">Get Contents of URL</b>. Set the URL to the link below and put <b className="text-fg">URL Encoded Text</b> at its end.</li>
                <li>Add <b className="text-fg">Speak Text</b>, so Siri reads back what was saved.</li>
                <li>Name the shortcut <b className="text-fg">{shortcut}</b>.</li>
              </ol>
              <div className="mt-3 flex gap-2">
                <Input readOnly value={hook} onFocus={(e) => e.currentTarget.select()} aria-label="Siri reminder link" className="font-mono text-xs" />
                <Button variant="secondary" onClick={() => copy(hook, 'Siri link')}><Copy className="h-4 w-4" /> Copy</Button>
              </div>
              <p className="mt-2 text-dim">Then say: <b className="text-fg">“Hey Siri, {shortcut}”</b> → <b className="text-fg">“Tomorrow 10 am call Kumar”</b>.</p>
            </section>
          )}

          <section className="border-t border-line pt-4">
            <h4 className={kicker}><Smartphone className="h-3.5 w-3.5" /> Google Assistant (Android)</h4>
            <p className="text-dim">
              With {APP_NAME} installed on your phone, long-press its icon and pick <b className="text-fg">Say a reminder</b> (drag it to the home screen for one tap). Or open the To-do page and tap <b className="text-fg">Speak a reminder</b>.
              In a Google Assistant routine you can also open <b className="break-all text-fg">{l.sayUrl}</b> with a phrase of your choice, such as “Hey Google, {shortcut}”.
            </p>
          </section>

          <div className="border-t border-line pt-3">
            <button
              type="button"
              disabled={reset.isPending}
              className="text-xs font-bold text-bad hover:underline disabled:opacity-60"
              onClick={async () => (await confirm({ title: 'Reset your links?', body: 'Your calendar subscription and Siri shortcut stop working at once. You will need to add the new links again.', confirm: 'Reset links', danger: true })).ok && reset.mutate()}
            >
              Reset my links
            </button>
          </div>
        </div>
      )}
    </Panel>
  )
}
