const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const dbPath = process.env.DB_PATH || './data/northline.db';
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');

// Passwords are NEVER stored here — only password_hash, produced by bcrypt.
db.exec(`
  CREATE TABLE IF NOT EXISTS accounts (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    full_name      TEXT NOT NULL,
    business_name  TEXT NOT NULL,
    email          TEXT NOT NULL UNIQUE,
    phone          TEXT,
    password_hash  TEXT NOT NULL,
    role           TEXT NOT NULL DEFAULT 'client',   -- 'client' or 'owner'
    plan           TEXT,
    price          REAL,
    status         TEXT NOT NULL DEFAULT 'trialing', -- 'trialing' | 'active' | 'canceled'
    created_at     TEXT NOT NULL,
    renews_at      TEXT,
    ai_config      TEXT  -- JSON: { businessType, offerings, questions[] } — set up by the client
  );
`);

// Migration-safe: adds ai_config to accounts created before this column existed.
try {
  db.exec(`ALTER TABLE accounts ADD COLUMN ai_config TEXT`);
} catch (err) {
  // column already exists — fine, ignore
}
// Migration-safe: tracks whether a new client has completed the onboarding wizard.
try {
  db.exec(`ALTER TABLE accounts ADD COLUMN onboarded INTEGER DEFAULT 0`);
} catch (err) {}

// Migration-safe: links an account to its real Stripe customer/subscription,
// once they actually upgrade to a paid plan.
try {
  db.exec(`ALTER TABLE accounts ADD COLUMN stripe_customer_id TEXT`);
} catch (err) {}
try {
  db.exec(`ALTER TABLE accounts ADD COLUMN stripe_subscription_id TEXT`);
} catch (err) {}

db.exec(`
  CREATE TABLE IF NOT EXISTS password_resets (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id  INTEGER NOT NULL,
    token_hash  TEXT NOT NULL,
    expires_at  TEXT NOT NULL,
    used        INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS contact_messages (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    email       TEXT NOT NULL,
    subject     TEXT,
    message     TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'new', -- 'new' | 'read' | 'replied'
    created_at  TEXT NOT NULL
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS login_attempts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    email      TEXT NOT NULL,
    ip         TEXT,
    success    INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
`);

// Lead conversations now live in the real database, not demo storage —
// this is what the AI reads and writes to as it qualifies each lead.
db.exec(`
  CREATE TABLE IF NOT EXISTS leads (
    id              TEXT PRIMARY KEY,   -- e.g. "<businessId>:<random>"
    business_id     INTEGER NOT NULL,
    name            TEXT,
    contact         TEXT,
    status          TEXT NOT NULL DEFAULT 'new', -- 'new' | 'qualifying' | 'qualified'
    extracted       TEXT,               -- JSON: {need, budget, timeline, location, urgency, notes}
    unread_for_business INTEGER NOT NULL DEFAULT 1,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
  );
`);

// Migration-safe: adds consent tracking to leads created before this existed.
try {
  db.exec(`ALTER TABLE leads ADD COLUMN consent_given INTEGER DEFAULT 0`);
} catch (err) {}
try {
  db.exec(`ALTER TABLE leads ADD COLUMN consent_given_at TEXT`);
} catch (err) {}

db.exec(`
  CREATE TABLE IF NOT EXISTS lead_messages (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    lead_id     TEXT NOT NULL,
    sender      TEXT NOT NULL, -- 'lead' | 'ai' | 'business'
    text        TEXT NOT NULL,
    created_at  TEXT NOT NULL
  );
`);

// Records every access/deletion request handled, so there's a real audit trail
// demonstrating PIPEDA Section 11 (Individual Access) compliance — not just a policy promise.
db.exec(`
  CREATE TABLE IF NOT EXISTS data_request_log (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    query        TEXT NOT NULL,       -- the email/phone searched
    action       TEXT NOT NULL,       -- 'search' | 'export' | 'delete'
    details      TEXT,                -- JSON: what was found/deleted
    handled_by   TEXT,                -- email of the owner who handled it
    created_at   TEXT NOT NULL
  );
`);

module.exports = db;
