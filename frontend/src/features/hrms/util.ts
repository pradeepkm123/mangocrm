import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api, qs } from '@/lib/api'
import type { FileRef } from '@/lib/types'
import { fmtDate } from '@/lib/utils'
import type { Tone } from '@/components/ui/misc'
import type { AudienceInput, AudienceView, EventState, EventTold, Listed, ManagePostList, PostState, Priority, Response } from './types'

// ---------- Words and colours of the states ----------

export const PRIORITY: Record<Priority, { label: string; tone: Tone }> = {
  normal: { label: 'Normal', tone: 'neutral' },
  important: { label: 'Important', tone: 'warn' },
  urgent: { label: 'Urgent', tone: 'bad' },
}

export const POST_STATE: Record<PostState, { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  scheduled: { label: 'Scheduled', tone: 'info' },
  published: { label: 'Live', tone: 'ok' },
  expired: { label: 'Expired', tone: 'neutral' },
  archived: { label: 'Archived', tone: 'neutral' },
}

export const EVENT_STATE: Record<EventState, { label: string; tone: Tone }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  scheduled: { label: 'Invitations scheduled', tone: 'info' },
  upcoming: { label: 'Upcoming', tone: 'ok' },
  past: { label: 'Over', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'bad' },
  archived: { label: 'Archived', tone: 'neutral' },
}

export const RESPONSE: Record<Response, { label: string; tone: Tone }> = {
  attending: { label: 'Attending', tone: 'ok' },
  not_attending: { label: 'Not attending', tone: 'bad' },
  pending: { label: 'Not answered', tone: 'warn' },
}

// ---------- Dates (India time, like the rest of HR) ----------

export const TZ = 'Asia/Kolkata'

/** "Fri, 8 Jan 2027, 1:00 pm". */
export const fmtWhen = (d?: string | Date | null) =>
  d ? new Date(d).toLocaleString('en-IN', { timeZone: TZ, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }) : '—'

const dayOf = (d: string | Date) => new Date(d).toLocaleDateString('en-CA', { timeZone: TZ })
const timeOf = (d: string | Date) => new Date(d).toLocaleTimeString('en-IN', { timeZone: TZ, hour: 'numeric', minute: '2-digit', hour12: true })

/** An event's time: "Fri, 8 Jan 2027, 1:00 pm – 3:00 pm", or both ends in full when it runs over days. */
export function eventTimes(startsAt: string, endsAt: string | null) {
  if (!endsAt) return fmtWhen(startsAt)
  return dayOf(startsAt) === dayOf(endsAt) ? `${fmtWhen(startsAt)} – ${timeOf(endsAt)}` : `${fmtWhen(startsAt)} – ${fmtWhen(endsAt)}`
}

/** An ISO moment as the text a `datetime-local` box holds, in India time ("2027-01-08T13:00"). */
export const toInput = (d?: string | null) => (d ? new Date(d).toLocaleString('sv-SE', { timeZone: TZ }).replace(' ', 'T').slice(0, 16) : '')

/** What a `datetime-local` box holds, as the moment it means in India time; an empty or unreadable box is null. */
export function fromInput(v: string): string | null {
  if (!v) return null
  const t = new Date(`${v.length === 16 ? `${v}:00` : v}+05:30`)
  return Number.isNaN(t.getTime()) ? null : t.toISOString()
}

/** The earliest time a box may hold: now, in India time, to the minute. */
export const nowInput = () => toInput(new Date().toISOString())

/** How long a post stays up, for a last day (`today` is the server's day). */
export const lastDayText = (day: string, today: string) => {
  const n = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 864e5)
  return n === 0 ? 'Last day today' : n === 1 ? 'Shown until tomorrow' : n > 1 && n <= 14 ? `Shown for ${n} more days` : `Shown until ${fmtDate(`${day}T12:00:00Z`)}`
}

// ---------- Words ----------

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** Who a post or an event is for, in words. */
export function audienceText(a: AudienceView) {
  if (a.mode === 'branches') return a.branches.length ? `${plural(a.branches.length, 'branch', 'branches')}: ${a.branches.map((b) => b.name).join(', ')}` : 'Chosen branches'
  if (a.mode === 'people') return a.people.length <= 3 ? a.people.map((p) => p.name).join(', ') || 'Chosen people' : `${plural(a.people.length, 'person', 'people')}: ${a.people.slice(0, 2).map((p) => p.name).join(', ')} and ${a.people.length - 2} more`
  return 'Every employee'
}

/**
 * What a publish or an invitation did, in words: how many people were told. In the app and as a push alert where a
 * device has it on; nothing is emailed, and the text says so rather than imply it.
 */
export function toldText(what: string, told?: { audience?: number; invited?: number; notified: number }) {
  if (!told) return what
  const everyone = told.audience ?? told.invited ?? 0
  if (told.notified > 0) return `${what}. ${plural(told.notified, 'person', 'people')} told in the app (and by push alert where it is on). Nothing is emailed.`
  return everyone > 1 ? `${what}, but no notification could be sent.` : `${what}. Nobody else is in the audience yet.`
}

/** What a save of an event told people, in words (see EventTold). Nothing is emailed, and it says so. */
export function eventToldText(what: string, told?: EventTold) {
  if (!told) return what
  if (typeof told.invited === 'number') return toldText(what, { invited: told.invited, notified: told.notified ?? 0 })
  const parts: string[] = []
  if (told.moved) parts.push(`${plural(told.moved, 'person', 'people')} told of the change`)
  if (told.invited && told.invited.notified) parts.push(`${plural(told.invited.notified, 'person', 'people')} newly invited and told`)
  if (!told.invited && !told.moved && told.notified) parts.push(`${plural(told.notified, 'person', 'people')} told`)
  return parts.length ? `${what}. ${parts.join('; ')}, in the app. Nothing is emailed.` : what
}

/** How long before the start a reminder may be set: the usual choices (the server allows 5 minutes to 14 days, up to three). */
export const REMINDER_CHOICES = [
  { minutes: 15, label: '15 minutes before' },
  { minutes: 60, label: '1 hour before' },
  { minutes: 180, label: '3 hours before' },
  { minutes: 1440, label: '1 day before' },
  { minutes: 2880, label: '2 days before' },
  { minutes: 10080, label: '1 week before' },
]
export const reminderLabel = (m: number) => REMINDER_CHOICES.find((r) => r.minutes === m)?.label || (m % 1440 === 0 ? `${m / 1440} days before` : m % 60 === 0 ? `${m / 60} hours before` : `${m} minutes before`)

/** "hrms.announcement.comment.delete" as "Announcement · comment · delete". */
export const actionLabel = (a: string) => a.replace(/^hrms\./, '').split('.').map((p) => p.replace(/_/g, ' ')).map((p, i) => (i === 0 ? p.charAt(0).toUpperCase() + p.slice(1) : p)).join(' · ')
/** The colour of an audited action: removals and cancellations red, archiving and opening a confidential file amber, publishing and creating green. */
export const actionTone = (a: string): Tone => (/\.(delete|cancel)$/.test(a) ? 'bad' : /\.(archive|unschedule)$|^hrms\.file\./.test(a) ? 'warn' : /\.(publish|create|restore)$/.test(a) ? 'ok' : 'neutral')

// ---------- Files and audiences ----------

export const isPicture = (f: FileRef) => /^image\//.test(f.mime)
export const isVideo = (f: FileRef) => /^video\//.test(f.mime)

/** An id taken from the address bar (a link in a notification): only a real record id goes into a request path, anything else is ignored. */
export const asId = (v: string | null) => (v && /^[a-f0-9]{24}$/i.test(v) ? v : null)

/**
 * The address of a file as a link target: only a web address or a path on this site. The server signs the links, but a link is
 * still followed by the person, so one that is anything else (`javascript:`, `data:`, a protocol-relative `//host`) is not opened.
 */
export const safeUrl = (u?: string | null) => (u && /^(https?:\/\/|\/(?!\/))/i.test(u.trim()) ? u.trim() : undefined)

/** What a post may carry (pictures, MP4 and WebM videos, PDFs). */
export const NEWS_FILES = { accept: /^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm)|application\/pdf)$/, attr: 'image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,application/pdf', kinds: 'a picture, a video or a PDF' }
/** What an event's invitation and photographs may be. */
export const PICTURE_FILES = { accept: /^image\/(jpeg|png|webp|gif)$/, attr: 'image/jpeg,image/png,image/webp,image/gif', kinds: 'a picture' }

export const EVERYONE: AudienceInput = { mode: 'all', branchIds: [], userIds: [] }

/** The audience a form starts from when it edits something that exists (HR's view carries names; the form sends ids). */
export const audienceInputOf = (a?: AudienceView | null): AudienceInput => (a ? { mode: a.mode, branchIds: a.branches.map((b) => b.id), userIds: a.people.map((p) => p.id) } : EVERYONE)

// ---------- Hooks ----------

/** A value that follows `value` after the person stops typing. */
export function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

/** The page of a list, which goes back to the first whenever the filters (`resetKey`) change. */
export function usePage(resetKey: string): [number, (p: number) => void] {
  const [s, setS] = useState({ key: resetKey, page: 1 })
  return [s.key === resetKey ? s.page : 1, (page) => setS({ key: resetKey, page })]
}

/**
 * Gives focus back to what had it when a panel opened. Radix does that only for a panel opened by its own trigger, and these
 * panels are opened from state, so without this a keyboard user is left at the top of the page when one closes. Use it in the
 * component that renders the panel while it is open (it runs again when that component is mounted a second time in development,
 * which is why the focus waits a moment and checks that the panel is really gone). A dialog opened from a side panel gives focus back to the
 * button it was opened from too, although the side panel under it is still open.
 */
export function useReturnFocus() {
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null))
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      // One attempt is not enough: a question that was answered a moment ago is still fading out, and its focus trap lets go of focus only when it is
      // gone (the page is then left on <body>). So the opener is tried again every few tens of milliseconds, until it has focus, until the person has
      // put focus somewhere else on the page, or for about a second and a half.
      let tries = 0
      const settle = () => {
        if (mounted.current || !opener?.isConnected || document.activeElement === opener) return
        const held = document.activeElement
        // A panel that holds the opener (a dialog opened from a side panel) is where focus goes back to, so it is not "another dialog"; any other open one is.
        const home = opener.closest(LAYERS)
        const another = [...document.querySelectorAll(OPEN_LAYERS)].some((d) => !d.contains(opener))
        // Lost: on the page body, on the frame of the panel the opener is in, or in a dialog that is closing (not the one the opener is in).
        const theirs = held?.closest(LAYERS) ?? null
        const lost = !held || held === document.body || held === home || (theirs !== null && theirs !== home)
        if (!another && lost) opener.focus()
        else if (!another) return
        if (document.activeElement !== opener && ++tries < RETURN_FOCUS_TRIES) setTimeout(settle, RETURN_FOCUS_EVERY)
      }
      setTimeout(settle, 0)
    }
  }, [opener])
}
const RETURN_FOCUS_TRIES = 30
const RETURN_FOCUS_EVERY = 50
const LAYERS = '[role="dialog"], [role="alertdialog"]'
const OPEN_LAYERS = '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'

/**
 * The counts of announcements by state and the categories to choose from: one small request the page and its forms share.
 * It is HR's (`/hrms/announcements` needs hrms.manage): an employee's page passes `false`, so it never asks for what the API refuses.
 */
export const usePostMeta = (enabled = true) =>
  useQuery({
    queryKey: ['hrms', 'posts', 'meta'],
    queryFn: () => api<Listed<ManagePostList>>(`/hrms/announcements${qs({ limit: 1 })}`),
    select: (r) => r.data,
    enabled,
  })
