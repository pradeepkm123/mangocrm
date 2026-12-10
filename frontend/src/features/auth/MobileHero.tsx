import { FileText, MapPin, UserPlus } from 'lucide-react'
import { Logo } from '@/components/layout/AppShell'
import { BRAND_TAGLINE, Wordmark } from '@/components/layout/Brand'
import './workspace-story.css'

const MOMENTS = [
  { icon: UserPlus, label: 'New lead captured' },
  { icon: FileText, label: 'Invoice created' },
  { icon: MapPin, label: 'Team checked in' },
]

/**
 * The top of the sign-in pages on phones and tablets, where the brand panel has no room: the logo and
 * tagline on the rail's violet, the promise, and three moments from the workspace story. On phones the
 * form's sheet overlaps its foot. The moments rise in once; nothing keeps moving.
 */
export function MobileHero() {
  return (
    <section className="relative flex min-h-[38svh] flex-col [@media(max-height:700px)]:min-h-0 overflow-hidden bg-sb px-5 pb-14 pt-[calc(env(safe-area-inset-top)+1.75rem)] text-white md:m-4 md:min-h-0 md:rounded-[30px] md:px-8 md:pb-9 md:pt-8 lg:hidden">
      <div aria-hidden className="mf-dots pointer-events-none absolute inset-0" />
      <div aria-hidden className="pointer-events-none absolute -right-24 -top-28 h-80 w-80 rounded-full bg-[radial-gradient(closest-side,rgba(255,255,255,0.26),transparent)]" />
      <div className="relative flex items-center gap-3">
        <Logo light size={44} />
        <div>
          <Wordmark onDark className="block text-[21px] leading-none" />
          <small className="mt-1.5 block text-[11.5px] font-semibold leading-none text-white/75">{BRAND_TAGLINE}</small>
        </div>
      </div>
      {/* Tall phones: the brand stays at the top and the promise sits on the sheet. Short phones drop the moments. */}
      <div className="relative mt-auto pt-7">
        <p className="max-w-[19rem] text-[27px] font-extrabold leading-[1.12] tracking-tight md:max-w-md md:text-[32px]">Everything your team does, in one place.</p>
        <ul aria-hidden className="mt-5 flex flex-wrap gap-2 [@media(max-height:700px)]:hidden">
          {MOMENTS.map((m, i) => (
            <li
              key={m.label}
              className="mf-rise flex items-center gap-2 rounded-full bg-white py-1.5 pl-1.5 pr-3 text-[12px] font-bold text-[#17173c] shadow-[0_10px_24px_rgba(20,20,70,0.22)]"
              style={{ animationDelay: `${0.15 + i * 0.12}s` }}
            >
              <span className="grid h-6 w-6 place-items-center rounded-full bg-[#eeeefe] text-[#6261ec]">
                <m.icon className="h-3.5 w-3.5" />
              </span>
              {m.label}
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
