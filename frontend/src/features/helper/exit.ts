import { useLocation, useNavigate } from 'react-router-dom'

/**
 * Leaving the Helper page: back to the page the person came from; opened straight from the address bar
 * (or a shared link), to `home` instead, since there is nothing to go back to.
 */
export function useHelperExit(home: string) {
  const navigate = useNavigate()
  const { key } = useLocation()
  return () => (key !== 'default' ? navigate(-1) : navigate(home, { replace: true }))
}
