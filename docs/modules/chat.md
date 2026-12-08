# Chat

Team chat inside the organization: direct messages, groups and discussion threads attached to a lead, a service ticket or a project.

- Backend: `backend/src/modules/chat/` (models `Chat` and `ChatMessage`)
- Frontend: `frontend/src/features/chat/`
- Menu: **Chat** (`/chat`, order 150), with an unread badge on the rail and the phone menu (the generic `NavItem.badge` in `components/layout/nav.ts`, fed by `GET /chats/unread`)

## What it does

- **Direct messages.** One conversation per pair of people (`dmKey` is unique per organization). An empty DM shows only in the list of the person who opened it, until the first message.
- **Groups.**
  - The creator is the group admin.
  - Admins rename the group, add or remove people, and make others admin.
  - Anyone can leave. When the last admin leaves, the longest-standing member becomes admin.
  - Membership changes post a system line in the conversation.
- **Messages.**
  - Messages can carry text (up to 4000 characters), a reply to an earlier message, and up to 10 attachments (photos, documents, audio, video).
  - A voice note is a recorded audio clip sent on its own, with its length (`duration`, seconds). Previews read "🎤 Voice message (0:14)".
  - Typing `@` in the composer opens a member picker. Tagged members are stored with the message (`mentions`), highlighted in the bubble, and each gets a bell notification linking to the chat.
  - Each message carries the sender's role (`userRole`), shown next to their name. The thread header lists the members' first names.
  - Authors can edit and delete their own messages. Deleted messages stay as a "message deleted" placeholder.
  - People with `settings.manage` can also delete other people's messages. That deletion is written to the audit log.
- **Read state.**
  - Each member has a `lastReadAt` timestamp. The chat list shows unread counts per chat and a total; muted chats are not counted in the total.
  - Your own last message shows "Seen", or "Seen by N" in groups.
- **Mute.** Turns off notifications for that chat for you only.
- **Files tab.** Every file shared in a chat, with who shared it and when.
- **People search.** Only active users of the same organization appear.
- **Real time.** New, edited and deleted messages, reads and membership changes are sent to each member's own socket room as `changed { entity: 'chat' }`. The web app refetches its `['chat', …]` queries when this arrives.
- **Notifications.**
  - A new direct message notifies the recipient, unless they muted the chat or read it in the last 2 minutes.
  - After that, at most one notification per 10 minutes until they read the chat.
  - Group and record messages do not send notifications; they show as unread. The exception is an `@mention`: the tagged member is always notified (`chat.mention`).

### Record discussions

`POST /chats/record { kind, id }` opens, or creates, the thread for a lead, a service ticket or a project, and makes the caller a participant.

- **Who can see a thread.** Anyone who can see the record: the record's permission, plan feature and role scope are checked on every read and write.
  - Lead: `leads.view`, plan `leads`, scope assignee or owner.
  - Ticket: `services.view`, plan `service`, scope technician, helper or creator.
  - Project: `projects.view`, plan `leads`, scope manager, creator or team member.
- **Who is a participant.** The record's people: lead assignee and owner; ticket technician, helper and creator; project manager and team.
  - The thread is created as soon as two or more people work on the record. The lead, service and project services call `recordPeopleChanged()` from `modules/chat/service.js` when people are assigned.
  - People assigned later are added with a system line, "<X> added A, B". Nobody is removed automatically.
  - A project made from a lead or ticket starts its thread with "<X> made this project from lead #n" (or "service ticket #n").
- **In the chat list.** The record's people see the thread before anyone writes, with the preview "Say hi 👋". Others who opened it see it once it has a message. Either way it shows only while the user can still see the record; a user who loses access (for example, the lead is reassigned) loses the thread too.
- **Stop following.** "Stop following" removes the thread from your list. Opening the record again adds you back.
- **In the UI.** The reusable `RecordChat` component (`features/chat/RecordChat.tsx`) shows the thread on a detail page. Lead and ticket pages show it through `features/projects/RecordCollab.tsx`, and the project page uses it for the team chat.

## Endpoints

Every route needs `chat.use`. Record threads also need access to the record, as listed above.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/chats?q=` | Your conversations: `{ data, meta: { unread } }` |
| GET | `/chats/unread` | Total unread, for badges and tiles |
| GET | `/chats/people?q=` | Active colleagues to message |
| POST | `/chats` | Create a group `{ name, memberIds }` |
| POST | `/chats/dm` | Open a direct message `{ userId }` |
| POST | `/chats/record` | Open a record thread `{ kind: lead\|service\|project, id }` |
| GET / PATCH | `/chats/:id` | Details / rename a group (group admin) |
| POST | `/chats/:id/members` | Add people `{ userIds }` (group admin) |
| PATCH / DELETE | `/chats/:id/members/:userId` | Change role `{ role }` / remove (group admin) |
| POST | `/chats/:id/leave` | Leave a group or stop following a thread |
| POST | `/chats/:id/mute` | `{ muted }` |
| POST | `/chats/:id/read` | Mark read up to `{ messageId }` (or everything) |
| GET | `/chats/:id/messages?before=&limit=` | Newest first in pages of up to 100 (default 40), returned oldest first; `meta.hasMore` |
| POST | `/chats/:id/messages` | Send `{ text?, fileIds?, replyTo?, mentions?, duration? }` (mentions: member ids; duration: seconds, voice only) |
| GET | `/chats/:id/files` | Files shared in the chat |
| PATCH / DELETE | `/chat-messages/:id` | Edit own message `{ text }` / delete own (or any, with `settings.manage`) |

Attachments are uploaded first with `POST /files` and purpose `chat.media`. Only the uploader can attach a file, and only files uploaded for chat are accepted.

## Permissions

- `chat.use` is the only chat permission. It is part of every role's self-service defaults; the read-only role does not have it.
- No plan feature is required.
- No new permission keys were added.

## Settings

None. Mute is per person and per chat.

## Limits

- 4000 characters per message and 10 attachments per message. File size and type limits are those of the shared `/files` upload.
- 200 people per add request. The chat list returns your 300 most recent conversations.
- The files tab lists files from the latest 300 messages that have attachments.
- Real-time updates need the socket connection. Without it, lists refresh when the window regains focus or the page is reopened.

## Demo data

- A direct message between the admin and the sales manager.
- A **Sales team** group (the admin is group admin and has 2 unread).
- A **Service team** group run by the support executive (the admin has 1 unread).
- The team thread of the first demo project.
