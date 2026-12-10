import { useQuery } from '@tanstack/react-query'
import { get } from '@/lib/api'

/**
 * Whether anyone may create an organization from the sign-in page: a platform owner's switch, off
 * unless they turn it on. Undefined while asking; a failed answer counts as closed.
 */
export function useSignupOpen() {
  const q = useQuery({ queryKey: ['auth-options'], queryFn: () => get<{ selfSignup: boolean }>('/auth/options'), staleTime: 5 * 60_000, retry: 1 })
  return q.data?.selfSignup ?? (q.isError ? false : undefined)
}
