import { useAuth } from '@/store/auth'
import { useUi } from '@/store/ui'
import { staffWho } from './who'
import { useHelperExit } from './exit'
import { HelperPage } from './HelperPage'

/** /helper: the Helper page of a staff login, opened by the Helper button in the menu. */
export default function StaffHelperPage() {
  const profile = useAuth((s) => s.profile)
  const exit = useHelperExit('/')
  if (!profile) return null
  // Mango lives in the app's own shell: go back there, and it opens.
  const who = { ...staffWho(profile), askMango: () => { useUi.getState().setHelp(true); exit() } }
  return <HelperPage who={who} name={profile.user.name.split(' ')[0] || 'there'} exit={exit} />
}
