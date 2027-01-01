import { create } from 'zustand'
import { useAuth } from '@/store/auth'
import type { Answer } from './ask'
import type { Msg } from './Chat'
import type { JourneyKind } from './types'

/**
 * The chats of the Helper page, kept in memory only: they last while the app stays open, and are dropped
 * when the person signs out or someone else signs in (never stored on disk, like the Helper panel's thread).
 * A chat keeps the Answer (stage ids), not the text of the guide, so it always re-renders from the guide.
 */
export type Chat = { id: number; title: string; msgs: Msg[] }

const MAX_CHATS = 30
let seq = 1

type State = {
  /** Whose chats these are: a chat of one kind of login is never shown to another (a customer's page, a vendor's portal, the staff app). */
  kind: JourneyKind | null
  /** Newest first. */
  chats: Chat[]
  /** The chat on screen; null is the empty "new chat" start screen. */
  activeId: number | null
  /** Steps the person has ticked as done, by the id of the Helper's message. */
  ticks: Record<number, number[]>
  reset: () => void
  /** Called by the page on arrival: chats of another kind of login are dropped. */
  forKind: (kind: JourneyKind) => void
  newChat: () => void
  open: (id: number) => void
  remove: (id: number) => void
  /** Adds the question and its answer to the chat on screen, or starts a chat titled by the question. */
  add: (question: string, answer: Answer) => void
  tick: (msgId: number, step: number) => void
}

export const useHelperChats = create<State>((set) => ({
  kind: null,
  chats: [],
  activeId: null,
  ticks: {},
  reset: () => set({ kind: null, chats: [], activeId: null, ticks: {} }),
  forKind: (kind) => set((s) => (s.kind === kind ? s : { kind, chats: [], activeId: null, ticks: {} })),
  newChat: () => set({ activeId: null }),
  open: (activeId) => set({ activeId }),
  remove: (id) => set((s) => ({ chats: s.chats.filter((c) => c.id !== id), activeId: s.activeId === id ? null : s.activeId })),
  add: (question, answer) =>
    set((s) => {
      const me: Msg = { id: seq++, from: 'me', text: question }
      const helper: Msg = { id: seq++, from: 'helper', answer }
      const current = s.chats.find((c) => c.id === s.activeId)
      if (current) return { chats: s.chats.map((c) => (c.id === current.id ? { ...c, msgs: [...c.msgs, me, helper] } : c)) }
      const chat: Chat = { id: seq++, title: question.length > 60 ? `${question.slice(0, 57)}…` : question, msgs: [me, helper] }
      return { chats: [chat, ...s.chats].slice(0, MAX_CHATS), activeId: chat.id }
    }),
  tick: (msgId, step) =>
    set((s) => {
      const now = s.ticks[msgId] ?? []
      return { ticks: { ...s.ticks, [msgId]: now.includes(step) ? now.filter((i) => i !== step) : [...now, step] } }
    }),
}))

// Signing out, or another person signing in, leaves nothing behind.
useAuth.subscribe((s, prev) => {
  if (s.profile?.user.id !== prev.profile?.user.id) useHelperChats.getState().reset()
})
