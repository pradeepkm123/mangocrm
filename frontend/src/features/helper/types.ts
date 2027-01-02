/**
 * The Helper (bottom left): "how the whole process works for the account you are signed in with".
 *
 * Pure data with no imports from the app, so a node script can load it to check every link.
 * Each account kind has one journey (journeys/<kind>.ts): the stages of the process in order, from the
 * point of view of that account. A stage the signed-in login cannot open is still listed (muted, with who
 * does it), so the whole chain is clear; only the "Open" button is left out.
 *
 * Rules for the words (see docs/CHANNEL_NETWORK_PLAN.md for how the network really works):
 * - Only real screens, tabs, buttons and fields, spelled as they are on screen, in **bold**.
 * - Plain, short sentences for a shop owner reading on a phone. No jargon, no emoji.
 * - No figures the app works out (balances, counts, dates): this is a guide, not a dashboard.
 * - Say what depends on a setting (a connected WhatsApp number, a plan feature, a role).
 */

/** What opens a staff page: the same rule as the menu (allowed() in components/layout/nav.ts). */
export type StageAccess = {
  /** Any one of these permissions. */
  perm?: string | string[]
  /** The plan feature the company must have ('billing', 'leads', 'service', 'whatsapp', 'field' …). */
  feature?: string
  /** The platform owner's login only (the Companies page). */
  superadmin?: boolean
}

export type Stage = {
  /** kebab-case, unique inside the journey. */
  id: string
  /** The heading the stage sits under ("Set up", "Buy", "Sell", "Money" …). Headings keep the order they first appear in. */
  group: string
  /** What is done, as a short phrase: "Buy stock from a vendor". */
  title: string
  /**
   * The question this stage answers, in the asker's own words, when "How do I" + the title would not read right (a title that is a name,
   * not an action: "Credit: your limit and asking for more"). Start it with "How do I" and speak as the person asking ("my", not "your").
   */
  question?: string
  /** Who does it: "You", "Your distributor", "The company", "Your customer" … */
  who: string
  /** One or two plain sentences: what this stage is for. */
  summary: string
  /** 2 to 6 short steps, in order. Real screen, tab and button names in **bold**. */
  steps: string[]
  /** The page to open. Staff and portal: an app route ('/partners', '/portal/buying'). Customer: relative to /my/<company>/ ('requests', '' for the home page). */
  to?: string
  /** The name on the Open button: "Partners". */
  page?: string
  /** Staff journeys: who can open `to` (the same rule as the menu). Leave out when every login of this kind can. */
  access?: StageAccess
  /** Portal journeys: the partner-role permission `to` needs, the same as the portal menu's `perm` ('buying.view'). Leave out when every login can. */
  needs?: string
  /** One line to be careful about at this stage (optional). */
  note?: string
  /**
   * Staff journeys: ids of MangoFlo Guide walkthroughs (features/guide/tour/flows.ts) that do this stage on the
   * real screen, pointing at each button in turn. The Helper page offers "Show me on screen" for the ones this
   * login may run. An id that is not a walkthrough is ignored.
   */
  tours?: string[]
  /**
   * The words people type when they ask about this stage in the Helper's Ask box, as they would say it, one
   * phrase after another, separated by commas ("add employee, new staff member, invite a user"). Only words
   * for what the stage really does; words already in its title need not be repeated. Read by ask.ts only.
   */
  ask?: string
}

export type JourneyKind = 'staff' | 'vendor' | 'distributor' | 'dealer' | 'customer'

export type Journey = {
  kind: JourneyKind
  /** "Your process, from first enquiry to final payment". */
  title: string
  /** Two or three sentences: the whole process in one breath. */
  intro: string
  stages: Stage[]
  /** "Good to know": rules that hold at every stage. */
  rules: string[]
}
