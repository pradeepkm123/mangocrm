# Projects

Work delivered for a customer, such as an installation won from a lead. A project brings its team, tasks, files, service tickets, bills, payments, history and team chat together in one place.

- Backend: `backend/src/modules/projects/` (models `Project` and `ProjectTask`)
- Frontend: `frontend/src/features/projects/`
- Menu: **Projects** (`/projects`, order 190). Pages: `/projects/:id` and the printable `/projects/:id/report`.

## What it does

- **Create** a project from scratch, or from a lead or a service ticket.
  - The lead page has "Create project"; it copies the customer, contact, site (location), value and interest, and links the lead.
  - The ticket page does the same from the ticket's customer, address and description, and links the ticket.
  - Each lead or ticket has one project. A second request opens the existing one, or answers 409 when it exists but the caller is not allowed to see it.
- **Details.**
  - Name, customer (picker), contact (name, phone, email, company), site address and Google Maps link (https only), scope of work.
  - Value, start and target end dates, and a project manager.
  - Call, WhatsApp and Map buttons use these details. Without a saved map link, the site address is searched on Google Maps.
- **Status.** Planning, In progress, On hold, Completed, Cancelled.
  - "Active" covers the first three statuses.
  - Completing a project records `completedAt` and notifies the team.
- **Team.**
  - The creator, the project manager and the people the editor adds are the team. Someone the system adds automatically, such as the lead's salesperson or the ticket's technician, joins only if their role can open projects.
  - Team members see the project even when their role scope is "own" or "team".
  - The manager cannot be removed until another manager is chosen.
  - Removing someone sends their open tasks back to "anyone".
  - Added people are notified and join the project's team chat.
- **Tasks.**
  - Each task has a title, notes, an assignee (must be on the team), a due date, and a status: To do, Doing or Done.
  - The Kanban board lets you drag cards between columns; the list view has a status picker. "Assigned to me" filters both.
  - Project editors manage every task. An assignee without edit rights may only move their own tasks.
- **Files.** Photos and documents, uploaded with purpose `project.file`.
  - Editors and team members can add files.
  - The uploader or an editor can remove a file.
- **Tickets.**
  - Link the customer's service tickets, or unlink them.
  - Tickets outside the viewer's scope are counted but not shown.
- **Money.** Computed live from billing documents and payments, never stored. It counts:
  - documents raised from the project's lead,
  - documents raised against its linked tickets,
  - and documents linked by hand (the customer's documents, from a picker).

  The summary shows:
  - *Quoted*: quotations, excluding rejected and cancelled ones.
  - *Invoiced*: invoices, excluding cancelled ones, minus credit notes.
  - *Received*: payments against those invoices or the linked tickets, each payment counted once.
  - *Outstanding*: unpaid invoice balances minus credit notes, plus dues on linked tickets that have no invoice.
- **History.** Every change is written to the audit log (create, edits with a field diff, status, team, tasks, files, links). The History tab shows these entries. Opening the report is audited but not shown in the History tab.
- **Team chat.** The project's record discussion (see `chat.md`). On wide screens it sits beside the tabs; on phones it has its own tab.
- **Report.** A printable page (Print / Save as PDF) with organization details, the project, team, tasks, tickets, money and history. It includes only what the viewer may see.

## Endpoints

| Method | Path | Permission | Purpose |
| --- | --- | --- | --- |
| GET | `/projects?tab=active\|closed\|all&status=&q=&customerId=&page=&limit=` | projects.view | Cards with task counts and team |
| GET | `/projects/stats` | projects.view | Counts by status, active, closed, total |
| POST | `/projects` | projects.create | Create (`value` in rupees) |
| GET | `/projects/for/:kind/:id` | projects.view | Project linked to a lead or ticket (`kind` = lead\|service) |
| POST | `/projects/for/:kind/:id` | projects.create | Create from a lead or ticket (201), or return the existing one (200) |
| GET / PATCH / DELETE | `/projects/:id` | view / edit / delete | Detail (with `can` flags) / update / soft delete (tasks too) |
| GET | `/projects/:id/candidates` | projects.edit | People who can join (roles with projects.view) |
| POST | `/projects/:id/members` | projects.edit | `{ add, remove }` |
| GET / POST | `/projects/:id/tasks` | view / edit | List / add a task |
| PATCH / DELETE | `/project-tasks/:id` | view (assignee: status only) or edit / edit | Update / delete a task |
| POST / DELETE | `/projects/:id/files[/:fileId]` | view, plus team or editor | Attach / remove files |
| GET / POST / DELETE | `/projects/:id/services[/:serviceId]` | view + services.view / edit + services.view / edit | Linked tickets |
| GET | `/projects/:id/finance` | view + (billing.view or payments.view) | Money summary, documents, payments |
| POST / DELETE | `/projects/:id/docs[/:docId]` | edit + billing.view / edit | Link or unlink a billing document by hand |
| GET | `/projects/:id/linkable` | projects.edit | The customer's tickets and documents not linked yet |
| GET | `/projects/:id/chat-files` | projects.view (+ chat.use, else empty) | Files shared in the project's team chat, newest first (the Files tab merges them with project files) |
| GET | `/projects/:id/history` | projects.view | Timeline (latest 200). The History tab shows the linked services and documents above it |
| GET | `/projects/:id/report` | projects.view | Data for the printable report (audited) |

Every route also needs the plan feature `leads` (402 otherwise). A project outside the caller's scope answers 404.

## Permissions

- `projects.view`, `projects.create`, `projects.edit` and `projects.delete` (existing keys; none added).
- Linked data follows its own permissions:
  - The lead link needs `leads.view` and the lead's scope.
  - Tickets need `services.view` and the ticket scope.
  - Documents and the quoted, invoiced and outstanding totals need `billing.view`.
  - Payments and "received" need `payments.view`.
  - Money fields the viewer may not see are returned as `null`.
- Role scope: `all` sees every project. `team` and `own` see projects where they are the manager, the creator or a team member.

## Settings

None. Project numbers come from the organization's `project` sequence.

## Limits

- Name 140 characters; scope of work 5000; site address 500; map link 500 (https only).
- Up to 100 people per team change, and 20 files per upload request.
- The money view reads up to 500 documents and 500 payments per project. The link pickers show the customer's latest 50 tickets and 50 documents.
- Tasks have no sub-tasks or dependencies.

## Demo data

- **KS Engineering – factory CCTV and door phones.**
  - Created from the Closed Won lead and linked to its customer and ticket.
  - In progress, with a six-person team, five tasks in mixed states, and a team chat with messages.
- **Green Leaf Hospital – CCTV upgrade.**
  - Planning, value ₹4,50,000, with a team, two tasks and the customer's ticket.
  - The customer's quotation, invoice and payment are linked, so the money view is not empty.
