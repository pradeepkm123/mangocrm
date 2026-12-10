# UI design system

- **Tokens:** `frontend/src/index.css`, exposed to Tailwind 4 through `@theme inline`.
- **Components:** `frontend/src/components/ui/`.

The page structure follows the reference app (see [REFERENCE_AUDIT.md](REFERENCE_AUDIT.md) §4). The visual language follows the dashboard image the client chose (December 2026):
- a lavender backdrop holding one large rounded canvas;
- a violet icon rail;
- navy headings;
- airy white cards with very soft shadows and large radii;
- pastel chips;
- line-drawing illustrations.

Brand, illustrations and code are our own.

## Brand

| | |
|---|---|
| Name | `VITE_APP_NAME`, default **Mango CRM** |
| Logo | The mango mark (`src/assets/brand/mango-mark.png`, `BrandMark` in `components/layout/Brand.tsx`) on a rounded tile; app icons and `public/favicon.png` are made from it |
| Accent | `#5f5ce8` (white text on it is 5:1) |
| Ink | `#17173c` navy: headings and the dark "Create new" style buttons |
| Font | Plus Jakarta Sans 400–800 |

## Tokens (CSS variables)

| Token | Light | Purpose |
|---|---|---|
| `--frame` | `#e6e8f5` | Lavender backdrop around the canvas (desktop) |
| `--bg` | `#f8f8fd` | The canvas |
| `--surface` / `--s2` | white / `#f3f3fb` | Cards / insets, table headers |
| `--sb` | `#6261ec` | The violet icon rail |
| `--ink`, `--ink-fg` | navy / white | Headings, dark buttons, tooltips |
| `--art` | navy (dark: pale violet) | Lines of the illustrations (`LineArt`) |
| `--card-border` | transparent (dark: faint) | Cards rely on shadow in light mode |
| `--fg`, `--dim`, `--faint` | text inks | Primary / secondary / tertiary text |
| `--line`, `--hover`, `--tint` | | Borders, hover fill, accent tint |
| `--accent`, `--accent-fg` | | Primary actions, active state |
| `--ok`, `--warn`, `--bad`, `--info` (+ `-d` tints) | | **Status only.** Always paired with a text label |
| `--series-1` | `#5f5ce8` (dark `#8b89f7`) | Single-series charts. Both pass the palette validator on their surfaces |
| `--grid` | | Recessive chart gridlines |
| Radius | cards 26px (`rounded-panel`), canvas 36px, controls 12–16px | |

Dark mode (`.dark` on `<html>`) has its own selected values for every token rather than an automatic flip. The theme can be set to light, dark or system per user, and the preference is saved to the user's profile.

## Layout

- **Shell (desktop):** the lavender frame holds one rounded canvas. Inside it:
  - **Violet icon rail** with links in reference order. Icons show tooltips; the active item is a white tile. The rail can be widened to show labels. The canvas, not the window, scrolls.
  - **Top bar:**
    - up to three favourite tabs (Dashboard, To-do list, Chat), from 1280 px wide;
    - a "Search or type command" pill (Ctrl/⌘ K);
    - a Light/Dark switch, the bell and settings;
    - a navy **Create new** menu and the avatar menu.
- **Shell (phones):** a full-width page with a rounded bottom tab bar of four items plus More.
- **Page header:** `PageHeader`: a quiet kicker, a large navy title, a subtitle, and actions on the right.
- **StatTabs:** white tiles with a coloured dot; the selected tile is tinted with its colour. They act as filters (lead stages, ticket statuses, document types).
- **Panel:** white rounded card with an optional title and actions.
- **Dashboard:**
  - Top: a greeting hero, the dashed "+" card and three shortcut cards with line drawings.
  - Middle: notifications, assignments, and a week calendar with that day's timed items.
  - Bottom:
    - today's tasks;
    - a violet call-to-action (plan, install the app, or speak a reminder);
    - progress rings (win rate, jobs resolved);
    - the next meeting.
  - Below all that: the full business overview.
  - Every figure comes from the API.
- **Sign-in pages:** the same frame, with the violet brand panel beside the form.

## Components

| Component | Notes |
|---|---|
| `Button` | Variants: primary (violet), dark (navy), secondary (lavender), ghost, danger, soft. Sizes: sm, md, lg, icon. `loading` state. `buttonClass()` styles a link like a button, because an `<a>` must never wrap a `<button>` |
| `Field` + `Input` / `Select` / `Textarea` | `Field` names its controls via `aria-labelledby`, links hint and error via `aria-describedby`, and sets `aria-invalid`. Errors use `role="alert"` |
| `Segmented`, `Checkbox` | Radio group with ARIA roles; native checkbox |
| `Dialog`, `Sheet`, `useConfirm()` | Radix-based and focus-trapped. Confirm can require a reason (lost lead, cancelled ticket) |
| `DataTable` | Sticky header, sortable columns, row selection, column visibility saved per table, clickable rows |
| `Badge`, `Avatar`, `Empty`, `ErrorState`, `Skeleton(Rows)`, `Pagination`, `KV` | Every list has a loading, empty and error state |
| `Tip`, `LineArt` | Tooltip for icon-only controls (portal, so the rail never clips it); icon-built line illustration |
| `ColumnChart`, `HBarChart` | Recharts. Single series in `--series-1`, 4px rounded data ends, recessive grid, tooltips, direct value labels on horizontal bars, `aria-label` |

## Colour semantics

- **Lead stages:** New Enquiry blue → Contacted teal → Site Visit violet → Quotation amber → Negotiation orange → Closed Won green → Closed Lost red (`STAGE_COLOR`).
- **Ticket statuses:** `SERVICE_COLOR`. **Document statuses:** `statusTone()` maps to the Badge tones.
- **Status colours are reserved for states.** They are never used as chart series colours.

## Accessibility checklist

- Every form control has a label (an explicit `aria-label` where no visible label fits).
- Focus rings use `--ring`; dialogs trap focus and close with Esc.
- Hover-only controls (delete on a to-do) also appear on keyboard focus.
- Charts carry an `aria-label`, and their numbers are also available in tables.
