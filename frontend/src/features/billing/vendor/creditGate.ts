import { useState } from 'react'
import { ApiError } from '@/lib/api'
import { errMsg } from '../../shared'

/** What the server says when it refuses (`details.credit` of the CREDIT_LIMIT error), with its sentence. */
export type LimitRefusal = {
  message: string
  vendorId: string
  vendorName: string
  limit: number
  isDefault: boolean
  owed: number
  ordered: number
  used: number
  adding: number
  room: number
  short: number
  canAsk: boolean
  requestWaiting: { number: string; requestedLimit: number } | null
}

/** For the mutation that makes the order or bill: `onError` keeps a limit refusal for the card, and shows any other error as usual. */
export function useCreditGate() {
  const [refused, setRefused] = useState<LimitRefusal | null>(null)
  const onError = (e: unknown) => {
    const c = e instanceof ApiError && e.code === 'CREDIT_LIMIT' ? (e.details?.credit as Omit<LimitRefusal, 'message'> | undefined) : undefined
    if (c && e instanceof ApiError) return void setRefused({ ...c, message: e.message })
    setRefused(null)
    errMsg(e)
  }
  return { refused, onError, clear: () => setRefused(null) }
}
