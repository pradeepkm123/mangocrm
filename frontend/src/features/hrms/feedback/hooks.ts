import { useCallback } from 'react'
import { useQuery } from '@tanstack/react-query'
import { get } from '@/lib/api'
import { useConfirm } from '@/components/ui/dialog'
import type { GrievanceSettings } from './types'

/** The company's complaint settings (HR and the Super Admin read them; the page's banner and the settings panel share this one request). */
export const useGrievanceSettings = () =>
  useQuery({ queryKey: ['hrms', 'grievances', 'settings'], queryFn: () => get<GrievanceSettings>('/hrms/grievances/settings') })

/**
 * `confirm()` that gives focus back. The question is opened from state, not from a button that Radix knows, so when it closes
 * (Escape, Cancel) there is nowhere to send focus and a keyboard user lands at the top of the page. This puts it back on what had it,
 * when that is still on the page and nothing else has taken focus in the meantime.
 */
export function useConfirmBack() {
  const confirm = useConfirm()
  return useCallback(
    async (...args: Parameters<typeof confirm>) => {
      const from = document.activeElement
      const answer = await confirm(...args)
      // The question fades out with focus still inside it (on a slow screen that takes a good half second); only when it is gone does
      // focus fall to the page. So look every so often over that while, and give focus back the first time it is on nothing.
      const until = Date.now() + 3000
      const look = () => {
        const now = document.activeElement
        if (!(from instanceof HTMLElement) || from === document.body || !from.isConnected || from === now) return
        if (!now || now === document.body || now.contains(from)) from.focus()
        else if (Date.now() < until && now.closest('[role=dialog],[role=alertdialog]') !== from.closest('[role=dialog],[role=alertdialog]')) setTimeout(look, 40)
      }
      setTimeout(look, 0)
      return answer
    },
    [confirm],
  )
}
