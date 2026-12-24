# MangoFlo Intelligence: audit and integration plan

Built: all nine phases are in the code as of 24 December 2026 (section 11 says what was built, where, and how it was tested). The document answers the "MangoFlo Intelligence" brief (a conversational assistant that plans, delegates, monitors and verifies work across the company) by first auditing what MangoFlo already has, then saying module by module what to add, in what order, and what not to add.

Audited on 24 December 2026, from the code (`backend/src`, `frontend/src`, `render.yaml`, `docs/`).

## 1. In short

- **Much of the brief already exists in a first form.** Mango, the assistant in the Help panel, has 17 skills in 9 department agents. It also has autonomy levels 0–5, "nothing changes until you say yes", a typed password again for money actions, voice in English, Tamil and Hindi, "Hey Mango", a voice lock, a personal daily plan, a morning briefing, and delegated to-dos that it follows up on its own.
- **What is missing is the layer that lets it act on its own safely:**
  - business events and background jobs that survive a restart and never run twice;
  - a stored approval queue;
  - a log of every AI action with its reason;
  - autonomy set per agent and per action;
  - an AI that can call Mango's skills itself;
  - task evidence and verification;
  - a few ERP documents: purchase requests and orders, goods receipt, reorder rules and objectives.
- **Do not rebuild, and do not add heavy infrastructure now.** Temporal, Neo4j, Qdrant, PostgreSQL, Python, React Native and OR-Tools would add cost and moving parts without covering anything the current stack cannot (section 8).
- **Nine phases, each released and usable on its own.** Phase 1 needs no new paid service. Phase 2 needs an AI provider key, unless a local Ollama model is used.
- **Five decisions were needed before Phase 1.** No answer came, so the recommended choice was taken for each (section 10). Each can still be changed.

## 2. What already exists, against the brief

| Brief | What exists | Where | Gap |
|---|---|---|---|
| Central AI orchestrator | Mango: the browser picks a skill from the sentence (regex, EN/TA/HI); the server re-checks permission and level on every run | `modules/assist/skills.js`, `frontend/src/features/help/skills.ts` | The AI model cannot call skills; no multi-step plans; no conversation history |
| Specialised agents | 9 agent files: `crm, sales, finance, hr, inventory, service, tasks, exec, memory` | `modules/assist/agents/` | No procurement, warehouse, logistics, audit or optimisation agent; agents have no policy of their own |
| Business control engine | Tenant isolation plugin, roles with scopes, about 40 permission modules, plan features, branch locking, audit log | `models/plugins.js`, `config/permissions.js`, `services/access.service.js`, `services/audit.service.js` | Each approval flow is coded on its own; there is no generic approval queue and no rule that the approver must differ from the requester |
| Autonomy levels 0–5 | 0 how-to · 1 reads · 2 opens pages · 3 creates after yes · 4 money after yes + password · 5 follows up on its own. One company-wide `maxLevel`, set by the Super Admin | `modules/assist/mango.js`, `features/settings/MangoPanels.tsx` | Not per agent, department or action; `/assist/summary`, `/assist/forms` and `/guide/*` ignore the level; no kill switch for background agents |
| Floating assistant | Help panel on every page, minimise in voice mode | `features/help/HelpButton.tsx`, `HelpPanel.tsx` | — |
| AI Command Centre | — | — | Missing (Phase 3) |
| Voice | Browser speech in and out, EN/TA/HI; voice mode | `features/guide/listen.ts`, `voice.ts` | The language is fixed per person, not detected per sentence; "Hey Mango" is English only |
| Wake word with visible microphone state | "Hey Mango", per person and device, allowed by the company, green dot on the orb | `features/help/HelpButton.tsx` | — |
| Voice lock | 40-number voice print, encrypted on the server, no recording kept | `features/help/voiceprint.ts`, `assist/models.js` (`MangoVoice`) | — |
| Employee daily planner | `GET /guide/today`: 12 permission-checked sources, fixed priority rules, done only when the record proves it, snooze, end-of-day summary | `modules/guide/service.js`, `sources.js`, `rules.js` | Not ordered by business value or deadline; no blocker reporting |
| Executive daily briefing | Morning notification to Super Admins, opens Mango with the business summary | `modules/assist/jobs.js` (`briefingJob`) | — |
| Delegation and follow-up | One to-do per person in a team; "all done / not done yet" follow-up and escalation at level 5 | `assist/agents/tasks.js`, `MangoDelegation` | Only for to-dos Mango created |
| Push notifications | In-app, web push, Android push (Firebase), mail, WhatsApp; each off until configured | `services/notification.service.js`, `modules/push`, `mail`, `whatsapp` | — |
| Enterprise memory | Keyword notes for a person or the company (300 per person) | `MangoMemory` | No SOP/policy documents, no sources in answers, no embeddings |
| AI model gateway | One provider per server: openai, anthropic, gemini or ollama, set by `AI_PROVIDER` / `AI_MODEL` / `AI_API_KEY`; per-person limits | `modules/guide/ai.js` | Not per company; no fallback; no tool use; no streaming; `AiLog` has no tokens or cost and no screen |
| 24/7 background monitoring | 15 scheduled jobs, run in the server process with `setInterval` | `jobs/scheduler.js` | No locks: several jobs could notify twice with two servers, and a slow run can overlap the next |
| Business events | In-process emitter: 7 event names, 1 listener (WhatsApp, new lead) | `jobs/events.js` | Lost on a restart; no retry; no outbox |
| Mobile app | Capacitor Android app that opens the live site | `frontend/android` | — (it updates with every website deploy) |

## 3. The 15 engines

| Engine | Status | How it builds on what exists | Phase |
|---|---|---|---|
| Business understanding | Partial | Skills read the real records; add objectives and the company's own SOPs | 6 |
| Autonomous task | Partial | Delegation exists; add tasks generated from rules and objectives, with subtasks | 3, 6 |
| Employee intelligence | Partial | Availability (free/busy/away) exists for engineers; add departments and skills everyone can see and correct | 4 |
| Resource allocation | Partial | Round-robin lead assignment and "assign a technician" exist; add a ranked suggestion (skill, availability, workload, branch) | 4 |
| Priority | Partial | Fixed rules in `guide/rules.js`; add value and deadline | 4 |
| Monitoring | Partial | Jobs and the plan's sources; add durable events and rules | 1, 3 |
| Escalation | Partial | Delegation escalation; generalise to tasks, approvals and service SLAs | 3, 5 |
| Enterprise memory | Partial | `MangoMemory`; add a knowledge centre with sources | 6 |
| Decision | Missing | Compare options from real figures, with sources, through the AI | 2, 6 |
| Predictive | Missing | Stock run-out and payment risk from history | 8 |
| Workflow | Missing | Rules: when an event happens, check conditions, take actions | 3 |
| Communication | Exists | Real channels, never a fake "sent"; agents use them through the same services | 3 |
| Voice intelligence | Exists, partial | Add per-sentence language and Tamil/Hindi wake phrases | 7 |
| Optimisation | Missing | Delay and bottleneck reports, proposals measured before and after | 8 |
| Governance | Partial | Permissions and audit exist; add the approval queue, AI action log, per-agent autonomy and kill switch | 1 |

## 4. Module by module

Each agent works only through the module's existing services, with the asking person's (or the agent owner's) permissions, tenant and branch. "Level" is the autonomy level an action needs.

| Module | Today | Agent work to add | New pieces | Phase |
|---|---|---|---|---|
| **Leads & customers** (CRM) | Pipeline, round-robin assignment, follow-ups, lead score, conversion, call leads, WhatsApp auto-lead | Assign new enquiries by availability and workload (L3); find leads not contacted this week (L1); schedule follow-ups for silent customers (L3); share leads out among available staff (L3, proposal first) | Rules on `lead.created` / follow-up overdue events | 3, 4 |
| **Sales & billing** | Quotation → proforma/challan/invoice, quotation approval, payments, credit notes, PDF, email | Draft quotations for pending enquiries from the price list (L3, the draft stays a draft until a person sends it); chase approved but uninvoiced quotations (L1) | Optional **sales order** between quotation and invoice (decision 4) | 3, 5 |
| **Finance & credit** | Credit limits and days, over-limit approval, outstanding report, cash/bank accounts, P&L and GST reports | Collection workflow for overdue invoices: reminder to-do, then a message through a configured channel, then escalation (L3; messages only when the provider accepts); credit extensions always go to the approval queue (L4) | Approver must differ from requester for credit and payments | 1, 3 |
| **Purchasing & vendors** | Vendor, purchase (vendor bill, stock in), vendor payment | Purchase requests for items below their reorder level (L3 to draft; a person approves) | **Purchase request → purchase order → goods receipt → vendor bill** chain; debit note | 5 |
| **Inventory** | CRM product stock with a low-stock alert and stock moves; the company's own inventory software is read-only (Inventory Sales) | Which products run out next week, from sales speed (L1); replenishment proposals (L3) | Reorder level and quantity per product; one decided source of truth for stock (decision 3) | 5, 8 |
| **Service desk, service ops, warranty** | Tickets with GPS, photos, materials, discounts, signatures; engineer availability; warranty cases with partners | Assign tickets by skill and availability (exists, extend); escalate tickets close to their deadline; flag repeated failures of one product for a quality check (L1) | Service SLA per issue type and priority, with timers and escalation | 4, 5 |
| **Projects** | Projects, kanban tasks, files, history | Spot overdue project tasks and suggest who could take them (L1/L3) | Project tasks use the same evidence and dependency fields as to-dos | 4 |
| **HR** (attendance, leave, payroll, vacancies) | GPS/selfie attendance, leave and permission requests, payroll, holidays, job postings | Reassign a person's open, reassignable work when their leave is approved (proposal, L3); tell HR about attendance requests waiting too long (L1). Never decides leave, pay or anything about a person's job on its own | Departments; skills (set by managers, seen and correctable by the employee); leave balances | 4, 5 |
| **To-dos & delegation** | One assignee, due time, priority, recurrence, reminders, delegation follow-up | Break an objective into to-dos (proposal); check each finished to-do against its evidence; escalate blocked ones | Subtasks and "blocked by"; required evidence (invoice, payment, customer reply, approved document, dispatch, photo); verified by the linked record, or by a person when disputed; blocker reason | 4 |
| **Field visits & calls** | GPS day, visits with outcome, planned visits; call leads from the Android app | Plan the next visits for overdue leads (L3, proposal first) | — | 4 |
| **Communications** | WhatsApp Cloud API, per-person mail, push; templates; bulk with safety limits | Agents send only through these, only when configured, and only what the person could send | — | 3 |
| **Settings, roles, branches, audit** | Roles with scopes, plan features, branch switcher, audit log | Agent settings and autonomy per agent and action; AI provider settings; usage and cost; kill switch | Branch on payments, purchases, expenses, vendors and products | 1, 2, 5 |

**Example: a dealer asks for 500 cameras.** The enquiry arrives as a lead or a WhatsApp message (exists). Then:

1. The sales agent proposes the owner and a draft quotation from the price list.
2. The inventory agent shows stock from the source of truth.
3. The finance agent checks the dealer's credit limit and overdue invoices (exists).
4. If stock is short, the purchasing agent drafts a purchase request (Phase 5).
5. Each step a person must approve waits in the approval queue (Phase 1).

After approval, the existing flows take over:
- the quotation goes out by a configured channel;
- the invoice and dispatch follow;
- collection follows up on payment;
- the warranty starts from the sale (exists in the inventory software).

Every step is in the AI action log with its reason.

## 5. Architecture decisions

1. **The AI acts only through skills.** A skill calls the module's existing service with the caller's context, so tenant isolation, branch scope and permissions apply unchanged (as `docs/DEVELOPMENT_ROADMAP.md` already says). The model never writes to the database, never sees more than the asker may see, and never reaches a route the user could not.
2. **Business events in MongoDB (outbox).** A new `BusinessEvent` collection holds:
   - tenant, type, entity and id, and a small payload;
   - status, attempts, and an idempotency key with a unique index.

   Services record events where they already emit them, and in more places: invoice issued, payment recorded, stock low, leave approved, to-do overdue, quotation sent. A dispatcher job hands each event to the modules' listeners, with retries. Nothing is lost on a restart, and a retry never creates a second to-do or record.
3. **Background jobs with leases.** Each job run claims a lease per job and company (`JobLease`, set with an atomic `findOneAndUpdate` that expires). Then:
   - it never overlaps itself and is safe with two servers;
   - jobs that notify and then save (task and note reminders, briefing, delegations, warranty, plan expiry) become atomic.

   Redis and BullMQ come later, only when more than one server is needed (`REDIS_URL` is already in the env schema, and nothing uses it yet).
4. **A stored approval queue.** A new `ApprovalRequest` collection holds:
   - the skill, its exact arguments and their hash, and the reason;
   - the records concerned, who or which agent asked, and who may approve;
   - an expiry and a status.

   Approving runs exactly the stored arguments, once. For money and credit, the approver must be a different person from the requester, and must type their password. Today's in-chat "yes" stays for actions a person asks for themselves and is allowed to do.
5. **An AI action log.** A new `AiAction` collection records every read, proposal, approval, refusal and action by Mango or an agent:
   - tenant; the person, or the agent and who it acts for; agent and skill;
   - reason, records, status and approval;
   - model, tokens and cost.

   `AuditLog` keeps the business change, as today, and `AiLog` folds into `AiAction`.
6. **Autonomy policy.** The company ceiling stays (`maxLevel`). Under it come:
   - a level per agent, and an override per skill;
   - the role that may approve each kind of action.

   There is also a kill switch: everything back to level 0 at once, and background agents paused. Every route that reads data for Mango (`/assist/summary`, `/assist/forms`, `/guide/*`) follows the same level.
7. **The model gateway grows from `guide/ai.js`.** It gains:
   - the provider, model and key set per company, stored encrypted like the voice-call key, by the Super Admin only;
   - a fallback provider;
   - a purpose per call: chat, plan or extract;
   - tokens and cost in the action log, and a daily budget;
   - tool use where the provider supports it;
   - streamed answers (server-sent events).

   Ollama stays possible for private use; how well it chooses skills depends on the model. The regex skill picker stays as the fast path and the fallback when no AI is set up.
8. **Memory.**
   - `MangoMemory` stays.
   - A knowledge centre adds SOPs and policies, each answer naming its source document, limited by tenant and role, with a retention period.
   - Embeddings come later, through MongoDB Atlas Vector Search if the cluster's tier offers it; until then, keyword search.
9. **Real time.** socket.io exists; an `ai.activity` event feeds the Command Centre live.

## 6. The brief's proposed collections, against what exists

| Proposed | Decision |
|---|---|
| `audit_logs` | Exists: `AuditLog` |
| `ai_agent_memory` | Exists: `MangoMemory` |
| `ai_usage_logs` | Exists as `AiLog`; folds into `AiAction`, with tokens and cost |
| `ai_agent_actions`, `decision_history` | New: `AiAction` (Phase 1) |
| `approval_requests` | New: `ApprovalRequest` (Phase 1) |
| `business_events` | New: `BusinessEvent` (Phase 1) |
| `ai_agents`, `ai_agent_permissions` | Not a collection: agents are code (the skills registry); their policy lives in the `mango.settings` setting (Phase 1) |
| `ai_agent_sessions` | New: `AiConversation`, short history per person with a retention period (Phase 2) |
| `business_rules`, `workflow_definitions` | New: `WorkflowRule` (Phase 3); existing settings (credit rules, auto-assign) stay where they are |
| `workflow_executions` | New: `WorkflowRun` (Phase 3) |
| `employee_competencies` | Fields on `HrProfile`: department and skills (Phase 4) |
| `employee_availability` | Not stored: worked out from attendance, leave, shift and open work, as engineers' availability is today |
| `task_dependencies`, `task_verifications`, `task_escalations`, `task_execution_logs` | Fields on `Task` (parent, blocked by, evidence, verified by/at, blocker, history), not separate collections (Phase 4) |
| `task_assignments` | Exists: `Task.assignee`, with its history |
| `business_objectives` | New: `Objective`, including sales targets, which do not exist today (Phase 6) |
| `enterprise_knowledge` | New: `KnowledgeDoc` (Phase 6) |
| `process_feedback`, `optimisation_proposals` | New: `ImprovementProposal`, with measured results (Phase 8) |

Every new record carries the tenant, who or which agent made it, why, the related records, a status and history, like the rest of MangoFlo.

## 7. Phases

Each phase is released on its own. It is closed only when:
- its automated tests pass on the in-memory database;
- it has been checked in a real browser;
- tenant isolation has been tested;
- the failure and retry cases have been tested.

| # | Phase | Build | Done when | New paid service | Size |
|---|---|---|---|---|---|
| 1 | **Safe foundations** | `BusinessEvent` outbox and dispatcher; job leases and atomic jobs; `AiAction` log; `ApprovalRequest` and an **Approvals** page; autonomy per agent and skill; kill switch; the level applied to every Mango read route | A retried event never creates a second record; two servers never send a reminder twice; a money approval by the requester is refused; every Mango action is in the log with its reason | None | L |
| 2 | **AI gateway and an assistant that uses skills** | Per-company provider settings; fallback; skills offered to the model as tools (actions become proposals, never direct changes); conversation history; streamed answers; **AI usage & cost** page | The model answers "why are sales down?" from real figures with sources; it cannot reach data or actions the person cannot; spending stops at the daily budget | An AI provider key (or a local Ollama model) | L |
| 3 | **Monitoring and workflow rules** | Built-in rules for the brief's 10 events (new enquiry, silent customer, low stock, overdue payment, leave, delayed delivery, target at risk, repeated failure, delayed approval, blocked task); a rules screen for the Super Admin; the **AI Command Centre** page | Every number on the Command Centre comes from the database; each rule acts at its level or files a proposal | None | L |
| 4 | **Tasks and employee intelligence** | Subtasks and "blocked by"; required evidence and verification; blocker reports and escalation; departments and skills (employees see theirs and ask for corrections); ranked assignment suggestions; the daily plan ordered by value and deadline | A to-do marked done without its evidence stays "waiting for proof"; a suggestion never picks someone on leave | None | L |
| 5 | **ERP gaps the company needs** | Purchase request → order → goods receipt → vendor bill; reorder levels and replenishment proposals; branch on payments, purchases and expenses; service SLAs and escalation; leave balances; a sales order only if decision 4 says so | Each document links to the one before and after it; stock and payable figures match the documents | None | XL (in parts) |
| 6 | **Objectives and knowledge** | Objectives and sales targets with live progress; "plan this month's target" turned into proposed to-dos for approval; knowledge centre with sources | A plan's to-dos are created only after approval; every knowledge answer names its document | None (embeddings may need a higher Atlas tier) | L |
| 7 | **Voice and languages** | Language detected per sentence from the words heard; Tamil and Hindi wake phrases; server speech-to-text only if the browser's falls short (a cost and privacy decision) | A Tamil sentence after an English one is answered in Tamil | Only with server speech-to-text | M |
| 8 | **Prediction and optimisation** | Stock run-out forecast from sales speed (including the read-only inventory software); payment-risk list; delay and bottleneck reports; improvement proposals measured before and after | Each forecast shows the history it used; a proposal is switched on only after a person approves it | None | L |
| 9 | **Scale and hardening** | Redis and BullMQ, and the socket.io Redis adapter, when a second server is needed; a prompt-injection test set; load tests; a security review | Two servers run with no double work; the injection tests fail safe | Redis, only then | M |

The brief's own nine phases map onto these, with its "employee intelligence" and "dynamic allocation" joined in Phase 4. Its "enterprise data foundation" is mostly in place already; the remaining ERP gaps are Phase 5.

## 8. Not recommended now

| From the brief | Why not now | Instead |
|---|---|---|
| Temporal | A separate cluster to run and pay for | `BusinessEvent` outbox and job leases (Phase 1); BullMQ later |
| Neo4j | The records already link to each other in MongoDB | Mongo queries |
| Qdrant | Another database to secure and back up | Atlas Vector Search if available, else keyword search |
| PostgreSQL ledger | There is no general ledger yet, and where the company keeps its accounts must be decided first | Decision 4 |
| Python FastAPI | Node already calls every provider | Keep everything in the Node backend |
| React Native | The Capacitor Android app opens the live site and updates with every deploy | Keep it; add native features as Capacitor plugins |
| Google OR-Tools | Team sizes are small; clear scoring rules are easier to explain and check | Ranked suggestions (Phase 4) |
| LangGraph | The skills registry plus a short tool-use loop covers it | Revisit only if plans become long and branching |
| A model per department | Agreed with the brief | Agents share the gateway, with their own instructions, skills and policy |

## 9. Rules every phase keeps

- The AI acts only through skills and services, with the person's permissions, tenant and branch. It never writes to the database or calls another route itself.
- Nothing above the allowed level happens without a stored approval. Money and credit also need the password, from someone other than the requester.
- No dummy dashboards, placeholder buttons or hardcoded numbers. Every figure comes from the database.
- No message is reported as sent unless the provider accepted it. A channel that is not configured says so.
- No covert monitoring, personality scores or automatic decisions about a person's job, pay or leave. Employees see their own profile and can ask for corrections.
- The AI never changes source code, business policies or financial controls.
- Only the data the question needs, within the asker's permissions, goes to an AI provider. Record text is passed as data, never as instructions.
- Tests run only on the in-memory demo database. Use on the live company starts at levels 1–2 (read and recommend), and moves up per agent as the results prove themselves.
- API keys stay on the server, encrypted, and are never shown in the browser.

## 10. Decisions

No answer came to these, so the recommended choice was taken for each. The choice taken is in bold.

1. **Job queue for Phase 1:** MongoDB leases and outbox (no new cost, enough for one server), or Redis and BullMQ now (a paid Redis service on Render)? Recommended: MongoDB now, Redis in Phase 9. **Taken: MongoDB leases and the outbox. Redis is still not needed: one server runs everything, and three server processes on one database were tested with no double work. `docs/SCALING.md` says what must change before a second server goes live.**
2. **AI provider for Phase 2:** which provider and model, and who pays for the key? A local Ollama model is private and free to run, but chooses skills less reliably. **Taken: the gateway works with any of them, and stays off until a company saves a provider and key (Settings → Mango AI). Without one, Mango works as before, from the sentence.**
3. **Stock source of truth for purchasing:** MangoFlo's own product stock, or the company's inventory software (read-only today)? Purchase requests and reorder rules depend on it. **Taken: MangoFlo's own product stock. The inventory software stays read-only; it is used only for the stock run-out forecast.**
4. **Sales orders and accounts:** does the company need a sales order step, and are its books kept in MangoFlo or in another accounting package? This decides whether a ledger is ever built. **Taken: no sales order and no ledger.**
5. **Where to start:** Phase 1 is recommended. Every later phase relies on its approval queue, action log and safe background jobs. **Taken: Phase 1 first, then the others in order.**

## 11. What was built

Every phase below has automated tests on the in-memory database (`backend/tests`) and browser tests (`frontend/e2e`). Tests never touch the live database.

| # | Phase | What was built | Where | Tests |
|---|---|---|---|---|
| 1 | Safe foundations | Business event outbox with retries and a once-only key; job leases, so a job runs once at a time; once-only keys for reminders; the AI action log; stored approval requests and the **Approvals** tab; autonomy per agent; the pause switch | `jobs/lease.js`, `jobs/events.js`, `jobs/scheduler.js`, `models/automation.js`, `modules/assist/approvals.js` | `mango-governance`, `two-servers`; `mango-approvals.spec` |
| 2 | AI gateway | Provider per company (OpenAI, Anthropic, Gemini, Ollama) with a fallback and a daily budget; Mango's skills offered to the model as tools, with actions turned into proposals; conversation history; streamed answers; the **Usage & cost** tab | `modules/assist/gateway.js`, `chat.js`, `UsageTab.tsx` | `assist-chat`, `guide-ai`, `outbound`; `mango-chat.spec` |
| 3 | Monitoring and rules | 11 built-in rules (new enquiry, silent customer, low stock, overdue payment, leave cover, late delivery, repeated failure, slow approval, service SLA, blocked to-do, target at risk); the **Rules** tab and the **Command Centre**, counted from the records | `modules/rules/`, `RulesTab.tsx`, `CentreTab.tsx` | `workflow-rules`; `mango-rules.spec` |
| 4 | Tasks and people | Sub-to-dos and "blocked by"; the proof a to-do needs, checked by the person who gave it; departments and skills, which each person sees and can ask HR to correct; ranked suggestions of who should do a to-do | `modules/work/`, `services/task.service.js` | `work`; `work.spec`, `todo.spec` |
| 5 | ERP gaps | Purchase request → order → goods receipt → vendor bill; reorder level and vendor on products; branch on purchases, vendor payments and expenses; service SLAs; leave balances | `modules/procure/`, `BuyingTab.tsx`, `modules/hr/` | `procure`, `erp-gaps`; `buying.spec` |
| 6 | Objectives and knowledge | Targets for the company, a branch or a person, with progress counted live; "plan it" files to-dos for approval; the knowledge centre, whose answers name the document and version | `modules/objectives/`, `TargetsTab.tsx`, `KnowledgeTab.tsx` | `objectives`; `targets-knowledge.spec` |
| 7 | Voice and languages | The language worked out per sentence from the words heard; "Hey Mango" in Tamil and Hindi too. No server speech-to-text was added: the browser's own is used, so no recording leaves the device | `frontend/src/features/help/lang.ts`, `HelpPanel.tsx`, `HelpButton.tsx` | `language.spec` |
| 8 | Prediction and optimisation | When stock runs out (from MangoFlo's sales and job issues, and the inventory software's dispatches when it is connected, read-only); who may pay late, with the reasons; where work waits, with the slowest step marked; improvement proposals that switch a rule on only after a person approves, then are measured for 14 days | `modules/forecast/`, `ForecastsTab.tsx` | `forecast`; `forecasts.spec` |
| 9 | Scale and hardening | A prompt-injection test set; a test with three server processes on one database; a load test script (`npm run load`, this machine only unless allowed); a security review, with its findings fixed | `tests/prompt-injection.test.js`, `tests/two-servers.test.js`, `src/scripts/load-test.js`, `docs/SCALING.md` | `prompt-injection`, `two-servers`, `outbound` |

### The security review (Phase 9)

| Finding | What was done |
|---|---|
| A company's AI address could point inside the server's network, and a company's Anthropic setting without a key would have used the server's own key | Only public https addresses are saved or called, redirects are refused, and a company setting without a key is off (`utils/outbound.js`) |
| Mango's internal steps (plan a target, follow up, hand back, plan a purchase) could be run directly | They run only from an approved request or a rule |
| A to-do could be proved with another customer's record, or with one made before the to-do was given | The record must belong to the to-do's customer; an older record waits for the giver to check |
| Two clicks at the same moment could decide, order or bill a purchase twice | Each step claims the record first; the second click is refused |
| The same approval asked twice at the same moment filed two requests | One waiting request per person and action (a unique index) |
| A slow background run could release the next run's lease, or finish an event another server had taken over | Each run has its own mark; an event's lock is renewed for each listener and checked before the event is finished |
| Staff without the right to see bills could see the company's sales and collections targets | Those need billing or report rights; a person's own target always shows |
| A person may approve a to-do plan they asked for | Kept by design: only money and credit need a different person; a plan of to-dos is the person's own confirmation |
