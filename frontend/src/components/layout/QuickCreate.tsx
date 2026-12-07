import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { useUi } from '@/store/ui'
import { LeadForm } from '@/features/leads/LeadForm'
import { CustomerForm } from '@/features/customers/CustomerForm'
import { ServiceForm } from '@/features/services/ServiceForm'
import { TaskForm } from '@/features/tasks/TaskForm'

/** Global "+" create menu targets. */
export function QuickCreate() {
  const { quick, openQuick } = useUi()
  const navigate = useNavigate()
  const close = (o: boolean) => !o && openQuick(null)
  useEffect(() => {
    if (quick === 'quotation') {
      openQuick(null)
      navigate('/billing/new?type=quotation')
    }
  }, [quick, navigate, openQuick])
  return (
    <>
      <LeadForm open={quick === 'lead'} onOpenChange={close} />
      <CustomerForm open={quick === 'customer'} onOpenChange={close} />
      <ServiceForm open={quick === 'service'} onOpenChange={close} />
      <TaskForm open={quick === 'task'} onOpenChange={close} />
    </>
  )
}
