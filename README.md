# MangoFlo

A multi-tenant CRM for Indian sales and service businesses:
- Leads and pipeline, customers (360° view), a service desk with technicians, and to-dos.
- GST quotations and invoices, payments, team roles and permissions.
- A real-time dashboard computed from live data.

The stack is MERN with TypeScript on the frontend. The brand name is configurable through `VITE_APP_NAME`.

- **Status and test results:** [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md)
- **Docs:** [reference audit](docs/REFERENCE_AUDIT.md), [feature parity](docs/FEATURE_PARITY.md), [roadmap](docs/DEVELOPMENT_ROADMAP.md), [design system](docs/UI_DESIGN_SYSTEM.md), [database schema](docs/DATABASE_SCHEMA.md), [API](docs/API_DOCUMENTATION.md) (live at `/api/docs`)

## Stack

| | |
|---|---|
| Frontend | React 19, TypeScript 7, Vite 8, Tailwind 4, Radix primitives, TanStack Query, Zustand, React Hook Form + Zod, Recharts, dnd-kit, Socket.IO client |
| Backend | Node 22, Express 5, MongoDB / Mongoose 9, Zod, JWT (access + rotating refresh), Socket.IO, pino, helmet, rate limiting, OpenAPI 3.1 |
| Tests | Vitest + Supertest (in-memory Mongo replica set), Playwright |

## Run locally

You need Node 20 or newer. MongoDB is optional: without `MONGO_URI`, development uses an in-memory replica set and seeds a demo organization.

```bash
# API → http://localhost:4000 (docs at /api/docs)
cd backend
cp .env.example .env        # set DEMO_PASSWORD (and optionally SUPERADMIN_EMAIL / SUPERADMIN_PASSWORD)
npm ci
npm run dev

# Web → http://localhost:5173 (proxies /api and /socket.io to :4000)
cd frontend
npm ci
npm run dev
```

**Live backend:** the API runs at **https://mangocrmbackend.onrender.com**. The address is set once, in `frontend/vite.config.ts`:
- `npm run build` makes a website that calls it. Set `VITE_API_URL` to use another address, or set it empty when the API serves the website itself, as the Docker image does.
- `npm run dev:live` runs the website on your computer against the live backend, with its data and users. Anything you change there changes the live data.

**Demo users:** all of them use your `DEMO_PASSWORD`.

| User | Role |
|---|---|
| `admin@demo.local` | Super Admin (sees Champions and switches branches) |
| `support@demo.local`, `admin.avadi@demo.local` | Admin staff (sees Champions; works in their branch) |
| `admin.bhubaneswar@demo.local`, `admin.kolkata@demo.local` | Admin staff of the Bhubaneswar (Odisha) and Kolkata (West Bengal) branches: the Super Admin's screens, for their branch only |
| `manager@demo.local` / `leader@demo.local`, `salesadmin.avadi@demo.local` | Sales admin |
| `sales@demo.local` / `sales2@demo.local` | Sales staff |
| `tech@demo.local` / `tech2@demo.local` | Technician staff |
| `staff@demo.local` | Support staff |

Each branch (Avadi, Guindy and Saidapet in Chennai; Bhubaneswar and Kolkata) also has its Sales admin (`salesadmin.<branch>@demo.local`), sales staff (`<branch>.sales1@demo.local` and on), technician (`tech.<branch>@demo.local`) and support staff (`support.<branch>@demo.local`). Bhubaneswar and Kolkata have their own attendance offices, and their customers are in Odisha and West Bengal (IGST on their bills). A demo company made before these two branches existed gets them, once, with `npm run demo:east` (in `backend`, against `MONGO_URI`). It adds the branches, their people with the other branch logins' password, their records and their offices, and changes or removes nothing else.

A branch's Admin staff sees the same screens as the Super Admin, held to their own branch. The pages that work company-wide stay with the Super Admin: Settings, Audit log, finalising payroll, Birthday Automation, changing the Price List, adding logins and roles, and the branch switcher.

The built-in roles are Admin staff, Sales admin, Sales staff, Technician staff and Support staff, plus the Super Admin. Any other role (a manager, say) is one the company adds in Team → Roles & features.

The platform super admin (Companies console) is created from `SUPERADMIN_EMAIL` and `SUPERADMIN_PASSWORD`. In the console, **Plan prices & invoices** sets the prices, trial length and the seller printed on subscription invoices. Online plan payments need `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` (and `RAZORPAY_WEBHOOK_SECRET` for the webhook at `/api/v1/subscription/webhook`). Without them, organizations send renewal requests, which the owner records once paid.

To run the plan e2e test, also export `E2E_OWNER_EMAIL` and `E2E_OWNER_PASSWORD` (the super admin login). Without them that test is skipped.

In-memory data resets on every restart. To keep data, set `MONGO_URI` to a **replica set**, because transactions require one. Then load the demo with `npm run seed`, or set `SEED_DEMO=true` together with `DEMO_PASSWORD`.

## Tests

```bash
cd backend
npm test                    # Vitest + Supertest
npm run lint

cd frontend
npx tsc -b
npm run build
E2E_PASSWORD=<DEMO_PASSWORD> npm run e2e   # starts the API and Vite if they are not running
```

## Deploy

**Docker (single origin):** the image builds the SPA and the API serves it (`STATIC_DIR`). Every unknown non-API path returns `index.html`, so nested routes survive a refresh.

```bash
cp .env.docker.example .env.docker   # fill in secrets
docker compose --env-file .env.docker up --build   # app on :8080, Mongo replica set, Redis
```

**Render:** `render.yaml` is a Blueprint for one Docker web service:
1. Create a MongoDB Atlas cluster.
2. Fill in `MONGO_URI`, `ENCRYPTION_KEY` (64 hex characters), `APP_URL` and `CORS_ORIGINS`, plus SMTP and the super admin if you want them, in the dashboard.
3. The JWT secrets are generated by Render.

The health check is `/api/v1/health`.

**Render, API only** (the website hosted somewhere else), as at https://mangocrmbackend.onrender.com:
- Every endpoint starts with `/api/v1`, for example `GET /api/v1/platform/tenants`, which only the Super Admin can call. `/api/tenants` does not exist.
- The bare address answers with JSON naming the API, the docs and the health check.
- Set the Health Check Path to `/api/v1/health`.
- Render's `PORT` is used if it is set.
- Set `CORS_ORIGINS` and `APP_URL` to the website's address, e.g. `https://mangoflo.onrender.com`. A trailing slash is ignored.
- If the website is a Render static site, add a Rewrite rule: source `/*`, destination `/index.html`. Render does not read `frontend/public/_redirects`, so without the rule every address except `/` (a link, or a reload) shows Not Found.
- The website's production build already calls https://mangocrmbackend.onrender.com. For another API address, build it with `VITE_API_URL`.
- Links to files (voice messages, photos, attachments) and webhook addresses (WhatsApp) start with the service's own Render address, so the website on another address can play and show them. Set `PUBLIC_API_URL` to use another address.
- To try the endpoints, import `docs/postman/MangoFlo.postman_collection.json` into Postman.
- AI calls is off unless the server has `AI_CALLS_ENABLED=true`. When on, it places real phone calls only through the company's own Bolna account and number, set up in the app (AI calls → Settings). See [docs/modules/ai-calls.md](docs/modules/ai-calls.md), including the Indian telecom (TRAI) steps to confirm with your provider.

**CI:** `.github/workflows/ci.yml` runs on every push and PR:
- Backend lint and tests.
- Frontend lint and build.
- Playwright e2e, using a throwaway generated password.
- Docker build.

## Android app

`frontend/android` is the MangoFlo Android app (Capacitor). It opens the website and adds:
- Call leads from the phone's calls.
- The field-day route with the screen off.
- Downloads to Download/MangoFlo, printing, and the Back button.
- Optionally, notifications through Firebase.

```bash
cd frontend && npx cap sync android
cd android && ./gradlew assembleDebug    # app/build/outputs/apk/debug/app-debug.apk
```

Release signing, Firebase, installing on staff phones and its limits: [docs/modules/android-app.md](docs/modules/android-app.md).

## Security notes

- **Tenancy:** the tenant always comes from the session. A Mongoose guard rejects unscoped or cross-tenant queries.
- **Permissions:** checked on every API route. The UI hides what you can't use, but the API is the authority.
- **Tokens:**
  - The access token is kept in memory only.
  - The refresh token is an HttpOnly, Secure cookie scoped to `/api/v1/auth`. It rotates on every use, and if a used token is presented again the whole session family is revoked.
  - Refresh and logout require the `X-Requested-With` header as a CSRF guard.
- **Hardening:**
  - Requests: rate limits, NoSQL operator stripping, Zod validation on every input.
  - Responses and data: strict CSP via helmet; CSV formula-injection neutralisation; audit log.
  - Accounts: bcrypt password hashes; lockout after 5 failed logins.
- **No secrets in the repository.** `.env*` files are gitignored, and production refuses to start without its secrets.
- **Email and messaging are never faked.** Without a configured provider, the API reports `delivered: false`.
