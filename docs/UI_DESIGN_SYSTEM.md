# UI design system: MangoFlo Liquid Glass

- **Tokens and materials:** `frontend/src/index.css`, exposed to Tailwind 4 through `@theme inline`.
- **Motion presets:** `frontend/src/lib/motion.ts` (the `motion` library), with matching `--dur-*` / `--ease-*` CSS tokens.
- **Components:** `frontend/src/components/ui/`.

The page structure follows the reference app (see [REFERENCE_AUDIT.md](REFERENCE_AUDIT.md) §4). The visual language is an Apple-style "liquid glass" over soft ambient light (December 2026):
- light mode: a pearl canvas under lavender, pink and sky light;
- dark mode: a graphite canvas with smoky glass and purple reflections;
- floating glass navigation (sidebar, capsule top bar, phone tab bar);
- rounded glass cards with soft shadows and large radii;
- calm, physical motion.

Brand, illustrations and code are our own. Every figure on screen comes from the API; nothing is hardcoded.

## Brand

| | |
|---|---|
| Name | `VITE_APP_NAME`, default **MangoFlo** |
| Logo | The mango mark (`src/assets/brand/mango-mark.png`, `BrandMark` in `components/layout/Brand.tsx`) on a rounded tile, unchanged; app icons and `public/favicon.png` are made from it |
| Accent | `#5f5ce8` violet (white text on it is 5:1) |
| Ink | `#17173c` navy: headings and the dark button style |
| Brand gradient | `--brand-grad`: lilac `#a5a3ff` → violet `#5f5ce8` → pink `#ff6b8b`. Decoration only, never behind text |
| Font | Plus Jakarta Sans 400–800 (falls back to the system UI font) |

## Materials

Three materials, used by role. Blur is used only on floating layers, never on every card.

| Material | Class | Used for | Light | Dark |
|---|---|---|---|---|
| **Clear** | `.glass-clear` | Navigation and controls floating over content: sidebar, top-bar capsule, phone tab bar, the to-do date strip | `rgba(255,255,255,.48)`, blur 24px, saturate 180% | `rgba(42,42,60,.5)` |
| **Frosted** | `.glass-frosted` | Menus, dialogs, Spotlight search, the to-do date picker | `rgba(250,250,255,.78)`, blur 32px, saturate 170% | `rgba(28,28,40,.8)` |
| **Solid** | `.glass-solid` / `bg-surface` | Forms, tables, business information: every `Panel` and card, and the Help panel where Mango answers | `rgba(255,255,255,.64)`, no blur | `rgba(30,30,44,.62)` |

- Clear and frosted glass add a specular top edge (`--glass-hi`), a sheen gradient (`--glass-sheen`) and an edge line (`--glass-edge`).
- Sticky headers over scrolling rows (`.sticky` with `bg-surface` or `bg-bg`) blur what passes under them (16px).
- Tooltips are dark ink glass (`bg-ink/90` with a light blur), so they read on any material.
- Modals sit on a scrim: `--scrim` (light `rgba(23,23,60,.3)`, dark `rgba(5,5,15,.55)`) with a 2–3px backdrop blur.

## Canvas

- `.app-frame` paints `--ambient` (four soft radial lights) over `--bg` (light `#f3f3fa` pearl, dark `#0f0f15` graphite).
- `.aurora` adds three larger lights (`--aurora-1..3`) fixed behind everything. Each is a radial gradient that fades out, not a blurred element, so it costs no filter.
- The lights drift on a 40 / 46 / 52 s loop (`aurora-drift`). They are hidden with reduced transparency and stop with reduced motion.

## Tokens (CSS variables)

| Token | Light | Dark | Purpose |
|---|---|---|---|
| `--bg` | `#f3f3fa` | `#0f0f15` | The canvas |
| `--surface` / `--surface-opaque` | `rgba(255,255,255,.64)` / `#fff` | `rgba(30,30,44,.62)` / `#1c1c28` | Solid glass / where translucency must not show |
| `--s2`, `--hover` | | | Insets and table headers, hover fill |
| `--glass-clear`, `--glass-frosted` | see Materials | | Clear and frosted glass fills |
| `--blur-clear`, `--blur-frosted` | 24px, 32px | | Backdrop blur of the two floating materials |
| `--card-border`, `--glass-edge`, `--border` | | | Card edge, glass edge, hairlines |
| `--text`, `--dim`, `--faint` | `#17173c`, `#5d607e`, `#7f82a0` | `#f2f2fb`, `#b4b6d0`, `#8789aa` | Primary, secondary and tertiary text |
| `--accent`, `--accent-grad`, `--accent-fg` | `#5f5ce8`, `#6a67ee`→`#5552dd`, white | | Primary actions, active state |
| `--ink`, `--ink-fg` | navy, white | | Headings, dark buttons, tooltips |
| `--tint`, `--ring` | accent 10% / 30% | | Soft accent fill, focus ring |
| `--ok`, `--warn`, `--bad`, `--info` (+ `-d` tints) | | | **Status only.** Always paired with an icon or a text label |
| `--ramp-1..4`, `--ramp-wait` | violet ramp | | One-hue ordinal chart ramp plus a neutral |
| `--series-1..5`, `--series-other` | `#5f5ce8` first | `#8b89f7` first | Categorical chart colours in fixed order, never cycled. Validated with the dataviz validator: worst adjacent CVD ΔE 11.8 light / 11.1 dark |
| `--grid` | | | Recessive chart gridlines |
| `--shadow`, `--shadow-lg`, `--shadow-float` | | | Cards, overlays, floating navigation |
| `--radius`, `--radius-control`, `--radius-capsule` | 26px, 14px, 999px | | Cards, controls, capsules |

**Contrast (WCAG 2.1):**
- Body text on the light glass is 13:1 or better; `--dim` is 5.6:1.
- `--faint` is 3.6:1, so it is used only for secondary text.
- In dark mode, `--text` is 15:1, `--dim` 8:1 and `--faint` 4.1:1.

**Dark mode** (`.dark` on `<html>`) has its own selected value for every token, not an automatic flip.

**Theme preference:**
- People choose light, dark or system. The default is system, which follows `prefers-color-scheme`.
- The choice is saved in `localStorage` (`ui:theme`). The Profile page also saves it to the user's profile.
- Switching cross-fades through a view transition, or a 350 ms colour transition where view transitions are missing. Neither runs with reduced motion.

## Layout

- **Shell (desktop):**
  - **Floating glass sidebar** with links in reference order. Icons show tooltips. The active item is a violet pill that slides between items (`layoutId`, `springTab`). The rail can be widened to show labels.
  - **Capsule top bar** (clear glass, full width), holding:
    - favourite tabs with a sliding pill;
    - the **Search anything** capsule (Ctrl/⌘ K);
    - the branch switcher;
    - a light/dark capsule;
    - **Ask Mango**;
    - the bell and settings;
    - the gradient **Create new** button;
    - the account capsule (avatar, plus name and role from 1536 px).
  - The account menu holds the theme options and the **Display** switches: *Reduce motion* and *Reduce transparency*.
  - Content uses the full width of the screen, however wide: no page has a maximum width.
- **Shell (phones):** a floating glass tab bar of four items plus More, with a sliding pill.
- **Spotlight search** (`CommandPalette`, Ctrl/⌘ K):
  - **Commands**, filtered by permission: Capture a lead, Log a service job, Send a quotation, Add a customer, Add a to-do, Ask Mango, and the theme switches.
  - Pages.
  - Live results from the API: leads, customers, service jobs, quotations, invoices and other documents, products, and tasks.
- **MangoFlo Intelligence orb** (bottom right, above the phone tab bar): opens Help, where Mango answers. The dashboard banner and Ask Mango open the same panel.
- **Dashboard (bento):**
  - Top: the welcome banner (greeting, today's summary from the guide, Start my day, Ask Mango, the orb) and **Quick actions**: Capture a lead, Log a service job, Send a quotation, and a "More" create menu. The tiles are filtered by permission.
  - Middle: today's plan and the Next Best Action.
  - Then: attendance, approvals, notifications, assignments, the week calendar, progress rings and the next meeting.
  - Every figure comes from the API.
- **To-do page:**
  - a greeting and a glass date strip whose selected day slides;
  - Record voice, Add task and New note;
  - counts of voice reminders, tasks, leads and overdue items;
  - grouped glass sections: Overdue, Voice reminders, Tasks (Pending / Completed), Notes and Lead follow-ups;
  - a sticky right column with daily progress, a month calendar (the selected week banded, days with open items dotted) and the next step from the guide.
  - Ticking a task saves it, plays the check, moves the row and refreshes the next recommendation.
  - **Notes** are a board of paper cards: as many columns as the width holds, cards of a row of equal height, and an "Add a note" tile last.
    - Each note is tinted with one of five paper colours (`--note-mango`, `-sky`, `-mint`, `-pink`, `-lilac`), picked from its id so it never changes; the tint mixes into the opaque surface, so it reads the same in light, dark and Reduce transparency.
    - A pinned note has a strip of tape. A checklist shows "n of m done" with a bar. The footer shows who it is from, the reminder time and when it was edited.
    - All notes uses the same cards.
- **Page header:** `PageHeader`: a quiet kicker, a large title, a subtitle, and actions on the right.
- **Sign-in pages:** the same canvas, with the brand panel beside the form.

## Components

| Component | Notes |
|---|---|
| `Button` | Variants: primary (violet gradient), dark (navy), secondary (tinted glass), ghost, danger, soft, light (white on dark art). Sizes sm, md, lg, icon; all capsules. `loading` state. Presses compress (`.press`). `buttonClass()` styles a link like a button, because an `<a>` must never wrap a `<button>` |
| `Field` + `Input` / `Select` / `Textarea` | `Field` names its controls via `aria-labelledby`, links hint and error via `aria-describedby`, and sets `aria-invalid`. Errors use `role="alert"` |
| `Segmented`, `Checkbox` | Radio group with ARIA roles; native checkbox |
| `Dialog`, `Sheet`, `useConfirm()` | Radix-based and focus-trapped. Frosted glass on a scrim; dialogs rise (`.dlg`), sheets slide in (`.sheet`), both leave faster than they arrive. Confirm can require a reason |
| Menus, popovers, tooltips | Menus are frosted glass, tooltips dark ink glass. Everything Radix positions opens with a short scale and fade from its anchor (`pop-in`) and closes faster (`pop-out`) |
| `DataTable` | Sticky blurred header, sortable columns, row selection, column visibility saved per table, clickable rows |
| `Badge`, `Avatar`, `Empty`, `ErrorState`, `Skeleton(Rows)`, `Pagination`, `KV` | Every list has a loading, empty and error state |
| `Tip`, `LineArt` | Tooltip for icon-only controls; icon-built line illustration |
| `ColumnChart`, `HBarChart` | Recharts. Single series in `--series-1`, 4px rounded data ends, recessive grid, tooltips, direct value labels on horizontal bars, `aria-label` |
| `TodoCheck`, `ProgressCard`, `MonthCalendar`, `NextUp` | To-do parts in `features/tasks/todo-glass.tsx`: native checkbox with a drawn tick, an animated ring, the month view, the guide's next step |

## Motion

Durations follow the design spec. CSS uses the `--dur-*` and `--ease-*` tokens; React uses `DUR` and the springs in `lib/motion.ts`.

| Interaction | Duration | Token / preset | Easing |
|---|---|---|---|
| Press | 120 ms | `--dur-press`, `.press`, `springPress` (700/30) | ease-out, released with a slight spring |
| Hover | 180 ms | `--dur-hover`, `.lift` (−2px and a deeper shadow), `.sheen` | ease-out |
| Tabs and sliding pills | 230 ms | `--dur-tab`, `springTab` (520/40, mass 0.9) | spring, no wobble |
| Dropdowns, popovers, tooltips | 240 ms in, 150 ms out | `--dur-menu`, `pop-in` / `pop-out` | ease-out / ease-in-out |
| Pages, dialogs, sheets | 320 ms in, 180–200 ms out | `--dur-page`, `page-in`, `dlg-in`, `sheet-in` | ease-out (dialogs: spring) |
| Task complete | 350 ms | `--dur-check`, `check-draw`, `check-pop` | ease-out / spring |
| Progress bars and rings | 550 ms | `--dur-progress`, `progressIn` | ease-out |
| Orb idle loop | 15 s | `--dur-orb`, `orb-breathe`, `orb-turn` (2.4 s while Mango is busy) | ease-in-out / linear |
| Aurora drift | 40 / 46 / 52 s | `aurora-drift` | ease-in-out, alternate |

Rules:
- Animate `transform` and `opacity`. Animate layout only through `motion`'s `layout` / `layoutId`.
- Exits are shorter than entrances.
- Nothing loops except the orb and the aurora. Both pause while a modal is open (Radix marks `body[data-scroll-locked]`), because they would otherwise sit under the blurred scrim and force a full-screen re-blur on every frame.
- No blur filter on large elements. Soft light is a radial gradient.

## Reduced motion and transparency

| Setting | Source | Effect |
|---|---|---|
| Reduce motion | `prefers-reduced-motion`, or the account menu (`html.rm`, saved as `ui:reduce-motion`) | Every CSS animation and transition becomes instant, and `motion` runs with `MotionConfig reducedMotion`. The theme switch does not cross-fade. The sign-in story shows its finished picture, still |
| Reduce transparency | `prefers-reduced-transparency`, or the account menu (`html.rt`, saved as `ui:reduce-transparency`) | Every material becomes opaque (light `#fff` / `#fbfbff`, dark `#1c1c28` / `#191924`), backdrop blur is removed and the aurora is hidden |

## Colour semantics

- **Lead stages:** New Enquiry blue → Contacted teal → Site Visit violet → Quotation amber → Negotiation orange → Closed Won green → Closed Lost red (`STAGE_COLOR`).
- **Ticket statuses:** `SERVICE_COLOR`. **Document statuses:** `statusTone()` maps to the Badge tones.
- **Status colours are reserved for states.** They are never used as chart series colours.

## Accessibility checklist

- Every form control has a label (an explicit `aria-label` where no visible label fits).
- Focus rings use `--ring` and stay visible on glass. Dialogs trap focus and close with Esc.
- Icon-only controls have an `aria-label` and a tooltip.
- Sliding pills are decoration: the selected state is also in `aria-current`, `aria-selected` or `aria-checked`.
- Hover-only controls (delete on a to-do) also appear on keyboard focus.
- Charts carry an `aria-label`, and their numbers are also available in tables.
- Text never sits on the brand gradient or on the aurora without a solid or glass surface behind it.
