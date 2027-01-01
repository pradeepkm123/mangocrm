import { useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '@/store/auth'
import { useUi } from '@/store/ui'
import { staffWho } from './who'
import { HelperPage } from './HelperPage'

/** /helper: the Helper page of a staff login, opened by the Helper button in the menu. */
export default function StaffHelperPage() {
  const profile = useAuth((s) => s.profile)
  const navigate = useNavigate()
  const { key } = useLocation()
  if (!profile) return null
  // Back to the page the person came from; opened straight from the address bar, to their home page.
  const exit = () => (key !== 'default' ? navigate(-1) : navigate('/', { replace: true }))
  // Mango lives in the app's own shell: go back there, and it opens.
  const who = { ...staffWho(profile), askMango: () => { useUi.getState().setHelp(true); exit() } }
  return <HelperPage who={who} name={profile.user.name.split(' ')[0] || 'there'} exit={exit} />
}
