# Northline Backend

Real authentication and account storage: bcrypt-hashed passwords, signed session
cookies, a SQLite database — plus a working AI lead-qualification engine that
replies to leads conversationally, extracts structured details, and hands off
to the business owner when it's time.

## The AI lead-qualification engine

This is the core of what makes the site "self-serve conversational AI":

- A client sets up their **AI Setup** (business type, what they offer, and what
  questions the AI should ask) from their dashboard.
- When someone messages the widget, `POST /api/ai/converse` sends the
  conversation to Claude with that client's setup as context, gets back a
  conversational reply, and asks it to extract structured details (need,
  budget, timeline, location, urgency) as it learns them.
- Once the AI decides it has enough information — or the customer asks for a
  human — it marks the lead **qualified**, and the business owner sees a
  clean summary card at the top of the conversation instead of having to
  re-read the whole thread on a phone call.

Requires an `ANTHROPIC_API_KEY` in `.env` (get one at console.anthropic.com).
This key stays server-side only — the browser never sees it, which is why the
AI call has to go through this backend rather than being called directly from
the widget.

## What's actually secure here, and why

- **Passwords are never stored in plain text.** `bcrypt` hashes every password
  with a per-password random salt before it touches the database (`src/auth.js`).
  Even if the database were ever exposed, raw passwords are not recoverable
  from the hashes.
- **Sessions use httpOnly cookies, not localStorage.** JavaScript in the browser
  can't read the session cookie, which blocks the most common way session
  tokens get stolen (XSS). `sameSite: 'lax'` and `secure` (in production) add
  further protection.
- **Login attempts are rate-limited** (10 per 15 minutes per IP) to slow down
  password-guessing attacks.
- **Timing-safe login response:** the login route always runs a bcrypt compare,
  even for emails that don't exist, so response time doesn't leak which emails
  are registered.
- **The owner role is a separate check** (`requireOwner` middleware) — a client
  account can never reach `/api/admin/*` routes, even if it somehow guessed a URL.

## Sending real email

Password resets, welcome emails, and contact-form notifications go through
`src/email.js`, using [Resend](https://resend.com). Setup:

1. Create a Resend account and verify your sending domain (e.g. northlineai.app) — takes a few minutes via DNS records they provide.
2. Set `RESEND_API_KEY` and `EMAIL_FROM` in `.env`.
3. That's it — `/auth/forgot-password`, signup, and the contact form all send for real from that point on.

**Without a key set**, every email is logged to the console instead of sent — nothing breaks, but nothing reaches a real inbox either. This is intentional so local development and testing don't require live email infrastructure. Check your terminal output to see what *would* have been sent.

## Privacy & compliance features

Beyond the core auth/billing/AI system, this backend includes real infrastructure
backing the Privacy Policy's promises — not just policy text:

- **Data subject requests** (`/api/admin/data-requests/*`) — search, export, or
  delete everything Northline holds on a person by email or phone, with every
  action automatically logged to `data_request_log` for PIPEDA accountability.
  Accessible from the Admin dashboard's "Data Requests" tab.
- **Consent tracking** — every lead conversation records `consent_given` and
  `consent_given_at`; the widget requires an explicit checkbox before a new
  conversation starts, and the backend refuses to create a lead without it.
- **Retention cleanup** (`scripts/retention-cleanup.js`) — deletes canceled
  accounts after 90 days, inactive lead conversations after 12 months, and job
  applications after 6 months. Run `npm run retention-check` for a dry run
  (reports what would be deleted, changes nothing) or `npm run retention-cleanup`
  to actually execute it. Intended to run on a monthly cron job once in production.
- **Breach response plan** — see `Northline-Breach-Response-Plan.docx` (kept
  outside this repo, internal document) for the actual incident-response process.

## Setup

```bash
npm install
cp .env.example .env
```

Edit `.env`:
- Generate `JWT_SECRET`: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`
- Set `FRONTEND_ORIGIN` to wherever your pages are actually hosted (e.g. `https://northlineai.app`)
- Set `OWNER_EMAIL` and a strong `OWNER_PASSWORD` (12+ characters)

Create your admin login (run once):
```bash
npm run create-admin
```
This hashes your password properly and creates your owner account. Delete
`OWNER_EMAIL`/`OWNER_PASSWORD` from `.env` afterward — they're only needed for
that one script.

Start the server:
```bash
npm run dev     # auto-restarts on file changes
# or
npm start
```

The database file is created automatically at `./data/northline.db` on first run.

## API routes

| Route | Method | Purpose |
|---|---|---|
| `/api/auth/signup` | POST | Create a client account (hashes password, starts trial) |
| `/api/auth/login` | POST | Log in, sets session cookie |
| `/api/auth/logout` | POST | Clears session cookie |
| `/api/auth/me` | GET | Returns the logged-in account |
| `/api/billing/me` | GET | Returns billing/trial status for the logged-in account |
| `/api/billing/cancel` | POST | Cancels auto-renewal for the logged-in account |
| `/api/admin/clients` | GET | **Owner only** — every client account + stats |
| `/api/admin/clients/:id/cancel` | POST | **Owner only** — cancel a specific client |
| `/api/ai/config` | GET/POST | Get or save the logged-in client's AI setup |
| `/api/ai/config/:businessId` | GET | Public — widget reads a business's AI setup |
| `/api/ai/converse` | POST | Public — the widget calls this on every lead message |
| `/api/ai/thread/:leadId` | GET | Public — widget polls for AI/manual replies |
| `/api/ai/leads/:businessId` | GET | **Auth required** — dashboard loads all leads |
| `/api/ai/leads/:leadId/reply` | POST | **Auth required** — manual reply from the dashboard |

## Testing it end to end

1. `npm install`, fill in `.env` (including `ANTHROPIC_API_KEY`), run `npm run create-admin` once for your owner login, then `npm run dev`.
2. Open `northline-inbox.html` locally with `API_BASE` pointed at `http://localhost:4000/api` (edit that one line near the top of the file).
3. Sign up a test client account through `northline-signup.html`, log into `northline-inbox.html`, and go to **AI Setup** — pick a business type and save.
4. Copy the widget URL with that account's ID: `northline-inbox.html?biz=<accountId>` — open it in a **second browser tab or incognito window** to simulate a real customer.
5. Send a message as the "customer" and watch the AI reply. Switch back to the business tab's Inbox — the lead should appear with a live-updating extracted summary as the conversation continues.
6. Watch your terminal running the server — every request and any errors print there, which is the fastest way to catch a broken call before it reaches the browser.

## Connecting the existing frontend pages

Right now, `northline-signup.html`, `northline-inbox.html`, and
`northline-admin.html` save data using the artifact's built-in `window.storage`
— that's demo-only storage, not this backend. To go live, each page's fetch
calls need to point here instead, for example:

```javascript
// Replace window.storage.set(...) in northline-signup.html with:
const res = await fetch('https://your-backend-url/api/auth/signup', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  credentials: 'include', // required so the session cookie gets set
  body: JSON.stringify({ fullName, businessName, email, phone, password, plan, price })
});
```

I haven't made this change yet — happy to do it next once this backend is
actually deployed somewhere with a real URL.

## Deploying

This is a plain Node/Express app — it runs on Render, Railway, Fly.io, or
similar. Set the same environment variables from `.env` in your hosting
provider's dashboard (never commit `.env` itself). SQLite works fine at small
scale; if you outgrow a single file database, migrating to Postgres later is
a moderate change, mostly confined to `src/db.js`.
