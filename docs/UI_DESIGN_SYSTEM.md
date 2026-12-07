# UI design system

- **Tokens:** `frontend/src/index.css`, exposed to Tailwind 4 through `@theme inline`.
- **Components:** `frontend/src/components/ui/`.

The structure follows the reference (see [REFERENCE_AUDIT.md](REFERENCE_AUDIT.md) §4). The brand values are our own.

## Brand

| | |
|---|---|
| Name | `VITE_APP_NAME`, default **Orbit CRM** |
| Logo | Own SVG mark (`public/favicon.svg`, `Logo` in `AppShell.tsx`) |
| Accent | `#6d4aff` light, a lighter step in dark |
| Font | Plus Jakarta Sans 400–800 |

## Tokens (CSS variables)

| Token | Light | Purpose |
|---|---|---|
| `--bg` | `#f5f4fa` | App background |
| `--surface` / `--s2` | white / soft grey | Panels / insets, table headers |
| `--sidebar` | near-black | Navigation rail |
| `--fg`, `--dim`, `--faint` | text inks | Primary / secondary / tertiary text |
| `--line`, `--hover`, `--tint` | | Borders, hover fill, accent tint |
| `--accent`, `--accent-fg` | | Primary actions, active state |
| `--ok`, `--warn`, `--bad`, `--info` (+ `-d` tints) | | **Status only.** Always paired with a text label |
| `--series-1` | `#257de0` (dark `#338ced`) | Single-series charts. Checked with the palette validator for light and dark surfaces |
| `--grid` | | Recessive chart gridlines |
| Radius | panels 22px (`rounded-panel`), controls 12px | |

Dark mode (`.dark` on `<html>`) has its own selected values for every token rather than an automatic flip. The theme can be set to light, dark or system per user, and the preference is saved to the user's profile.

## Layout

- **Shell:**
  - Sidebar with links in reference order; it collapses to an icon rail.
  - Top bar with Jump to… (Ctrl/⌘ K), the notifications bell, the **+** quick-create menu and the avatar menu.
  - Mobile bottom nav with four items.
- **Page header:** `PageHeader`:
  - Small uppercase **kicker** in the accent colour.
  - Large title; the last word is accent-coloured via `<em>`.
  - Subtitle, with actions on the right.
- **StatTabs:** count cards with a coloured top border. They act as filters (lead stages, ticket statuses, document types).
- **Panel:** white rounded section with an optional title and actions.

## Components

| Component | Notes |
|---|---|
| `Button` | Variants: primary, secondary, ghost, danger, soft. Sizes: sm, md, lg, icon. `loading` state. `buttonClass()` styles a link like a button, because an `<a>` must never wrap a `<button>` |
| `Field` + `Input` / `Select` / `Textarea` | `Field` names its controls via `aria-labelledby`, links hint and error via `aria-describedby`, and sets `aria-invalid`. Errors use `role="alert"` |
| `Segmented`, `Checkbox` | Radio group with ARIA roles; native checkbox |
| `Dialog`, `Sheet`, `useConfirm()` | Radix-based and focus-trapped. Confirm can require a reason (lost lead, cancelled ticket) |
| `DataTable` | Sticky header, sortable columns, row selection, column visibility saved per table, clickable rows |
| `Badge`, `Avatar`, `Empty`, `ErrorState`, `Skeleton(Rows)`, `Pagination`, `KV` | Every list has a loading, empty and error state |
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
