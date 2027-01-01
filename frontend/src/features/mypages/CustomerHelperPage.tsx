import { Navigate, useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { customerWho } from '@/features/helper/who'
import { useHelperExit } from '@/features/helper/exit'
import { HelperPage } from '@/features/helper/HelperPage'
import { my, tokenOf } from './api'

/** /my/<company>/helper: the Helper page of a company's customers, opened by the Helper button on their pages (signed in or not). */
export default function CustomerHelperPage() {
  const { slug = '' } = useParams()
  const base = `/my/${slug}`
  const exit = useHelperExit(base)
  // The same queries as the pages themselves, so coming from them costs nothing.
  const info = useQuery({ queryKey: ['my', slug, 'info'], queryFn: () => my<{ company: { name: string } }>(slug, ''), retry: false })
  const signedIn = Boolean(tokenOf(slug))
  const me = useQuery({ queryKey: ['my', slug, 'me'], queryFn: () => my<{ name: string }>(slug, '/me'), enabled: signedIn, retry: false })
  if (info.isLoading || (signedIn && me.isLoading)) return <div className="grid min-h-screen place-items-center text-faint"><Loader2 className="h-6 w-6 animate-spin" /></div>
  // Pages that are not open (or a wrong link) are explained by the customer pages themselves.
  if (!info.data) return <Navigate to={base} replace />
  return <HelperPage who={customerWho(info.data.company.name, base)} name={me.data?.name?.trim().split(/\s+/)[0] || 'there'} exit={exit} />
}
