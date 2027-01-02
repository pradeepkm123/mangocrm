import { useState } from 'react'
import { get } from '@/lib/api'
import type { Tone } from '@/components/ui/misc'
import { errMsg } from '../../shared'
import { safeUrl } from '../util'
import type { FormCategory, OpenedFile, Concerns, Status, TicketPriority } from './types'

// ---------- Words and colours ----------

/** The colour of a status chip. The words come from the server (the employee's gentler labels, or HR's). */
export const STATUS_TONE: Record<Status, Tone> = {
  submitted: 'info',
  in_review: 'accent',
  waiting_employee: 'warn',
  resolved: 'ok',
  acknowledged: 'ok',
  closed: 'neutral',
  reopened: 'accent',
  reopen_requested: 'warn',
}

export const TICKET_PRIORITY: Record<TicketPriority, { label: string; tone: Tone }> = {
  low: { label: 'Low', tone: 'neutral' },
  medium: { label: 'Medium', tone: 'info' },
  high: { label: 'High', tone: 'warn' },
  urgent: { label: 'Urgent', tone: 'bad' },
}

/** What a complaint's attachment may be (the server accepts the same list): pictures, a PDF, a text file or a Word file. */
export const GRIEVANCE_FILES = {
  accept: /^(image\/(jpeg|png|webp|gif)|application\/pdf|text\/plain|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document)$/,
  attr: 'image/jpeg,image/png,image/webp,image/gif,application/pdf,text/plain,application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  kinds: 'a picture, a PDF, a text file or a Word file',
}
/** The purpose of a complaint's attachment: confidential, so it is opened only through the ticket (and each opening is recorded). */
export const GRIEVANCE_PURPOSE = 'hr.grievance'

/** The statuses at which an officer's reply may also ask the employee to answer (the server's transitions allow in review or waiting from these). */
export const MAY_WAIT: Status[] = ['submitted', 'in_review', 'reopened']

/** The words HR reads for each status (the same as the server's `label`; the employee's gentler words come from the server with the ticket). */
export const HR_STATUS: Record<Status, string> = {
  submitted: 'Submitted',
  in_review: 'In review',
  waiting_employee: 'Waiting for the employee',
  resolved: 'Resolved',
  acknowledged: 'Acknowledged',
  closed: 'Closed',
  reopened: 'Reopened',
  reopen_requested: 'Reopening asked for',
}
/** The seven steps of the tracking page, in order. */
export const OFFICER_STEPS = (['submitted', 'in_review', 'waiting_employee', 'resolved', 'acknowledged', 'closed', 'reopened'] as const).map((key) => ({ key, label: HR_STATUS[key] }))

/** Statuses at which the employee has something to do: answer HR, or check the answer. */
export const NEEDS_EMPLOYEE: Status[] = ['waiting_employee', 'resolved']

// ---------- Who reads a ticket ----------

/**
 * Who will read a ticket, in words, from what the sender chose. It follows the rule the server applies (docs/modules/hrms.md, "Who
 * sees which ticket"): an ordinary ticket is read by HR and the Super Admin; a confidential category by the Super Admin and the HR officer the
 * Super Admin gives it to; one about HR by the Super Admin (and the company's escalation contact); one about the Super Admin by HR
 * (and the escalation contact). Whether the company has named a contact is not for an employee to know, so the text says "if the company has named one".
 */
export function whoReads(category: FormCategory | undefined, concerns: Concerns) {
  const readers =
    concerns === 'hr'
      ? 'Only the Super Admin, and the person the company has named for complaints about HR (if it has named one). HR staff cannot see it.'
      : concerns === 'super_admin'
        ? 'HR, and the person the company has named for complaints about the Super Admin (if it has named one). The Super Admin cannot see it.'
        : category?.confidential
          ? 'The Super Admin, and the one HR officer the Super Admin chooses to give it to. Other HR staff cannot see it.'
          : 'HR and the Super Admin.'
  return {
    readers,
    // The same for every ticket: the facts the sender should know before they send.
    notes: [
      'Your name is shown to the people who read it: it is not anonymous.',
      'Your manager, your colleagues and other departments cannot see it.',
      'Files you attach can be opened only by those readers, and each opening is recorded.',
      'Nothing is emailed. You are told in the app when something happens, and by push alert if you turned that on.',
    ],
  }
}

// ---------- Opening an attachment ----------

/**
 * Opens an attachment of a ticket through its audited route (`path` gives the route for a file id). The server records the look,
 * then answers with a link that works for five minutes. The link goes straight to a new tab and is not kept anywhere: not in the
 * page, not in the state. A browser lets a click open a tab only while the click is fresh, so the empty tab is opened by the
 * click and sent to the file when the answer arrives; if the answer is a refusal the tab is closed again and the reason is shown.
 */
export function useOpenFile(path: (fileId: string) => string) {
  const [busy, setBusy] = useState<string | null>(null)
  const open = async (fileId: string) => {
    if (busy) return
    setBusy(fileId)
    const tab = window.open('', '_blank')
    if (tab) {
      tab.opener = null
      tab.document.title = 'Opening the file'
      tab.document.body.textContent = 'Opening the file…'
    }
    try {
      const file = await get<OpenedFile>(path(fileId))
      const url = safeUrl(file.url)
      if (!url) throw new Error('The server did not give a link for this file')
      const target = new URL(url, window.location.href).href
      if (tab) tab.location.replace(target)
      else window.open(target, '_blank', 'noopener')
    } catch (e) {
      tab?.close()
      errMsg(e)
    } finally {
      setBusy(null)
    }
  }
  return { open, busy }
}

// ---------- Small helpers ----------

/** The file name a download should have: from the server's Content-Disposition, else `fallback`. */
export function fileNameOf(res: Response, fallback: string) {
  const m = /filename="?([^";]+)"?/i.exec(res.headers.get('Content-Disposition') || '')
  return m ? decodeURIComponent(m[1]) : fallback
}
