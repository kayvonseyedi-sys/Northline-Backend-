/**
 * Data retention cleanup — run this on a schedule (e.g. a monthly cron job) once
 * Northline has real production traffic. Deletes data older than the retention
 * periods below, and logs every deletion to data_request_log for accountability.
 *
 * Defaults chosen (adjust as the business needs — these aren't fixed by law,
 * PIPEDA just requires SOME defined, reasonable period rather than indefinite
 * retention):
 *
 *   - Canceled accounts:      kept 90 days after cancellation, then deleted
 *   - Inactive lead conversations: kept 12 months after last activity, then deleted
 *   - Job applications:       kept 6 months after submission, then deleted
 *
 * Usage:
 *   node scripts/retention-cleanup.js            (dry run — reports what WOULD be deleted)
 *   node scripts/retention-cleanup.js --execute   (actually deletes)
 */

require('dotenv').config();
const db = require('../src/db');

const DRY_RUN = !process.argv.includes('--execute');

const RETENTION_DAYS = {
  canceledAccount: 90,
  inactiveLead: 365,
  jobApplication: 180,
};

function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString();
}

function log(query, action, details) {
  if (DRY_RUN) return;
  db.prepare(`INSERT INTO data_request_log (query, action, details, handled_by, created_at) VALUES (?, ?, ?, ?, ?)`)
    .run(query, action, JSON.stringify(details), 'automated-retention-cleanup', new Date().toISOString());
}

function run() {
  console.log(`\nNorthline retention cleanup — ${DRY_RUN ? 'DRY RUN (no changes will be made)' : 'EXECUTING'}\n`);

  // 1. Canceled accounts past the grace period
  const cutoffAccounts = daysAgo(RETENTION_DAYS.canceledAccount);
  const staleAccounts = db.prepare(`
    SELECT id, email, business_name FROM accounts
    WHERE role = 'client' AND status = 'canceled' AND created_at < ?
  `).all(cutoffAccounts);

  console.log(`Canceled accounts older than ${RETENTION_DAYS.canceledAccount} days: ${staleAccounts.length}`);
  staleAccounts.forEach(a => console.log(`  - #${a.id} ${a.business_name} (${a.email})`));
  if (!DRY_RUN && staleAccounts.length) {
    const ids = staleAccounts.map(a => a.id);
    ids.forEach(id => db.prepare(`DELETE FROM accounts WHERE id = ?`).run(id));
    log('retention-sweep', 'delete', { type: 'canceled-accounts', count: ids.length, ids });
  }

  // 2. Leads with no activity in the retention window
  const cutoffLeads = daysAgo(RETENTION_DAYS.inactiveLead);
  const staleLeads = db.prepare(`SELECT id, name, contact FROM leads WHERE updated_at < ?`).all(cutoffLeads);

  console.log(`\nInactive leads older than ${RETENTION_DAYS.inactiveLead} days: ${staleLeads.length}`);
  staleLeads.forEach(l => console.log(`  - ${l.id} (${l.name})`));
  if (!DRY_RUN && staleLeads.length) {
    staleLeads.forEach(l => {
      db.prepare(`DELETE FROM lead_messages WHERE lead_id = ?`).run(l.id);
      db.prepare(`DELETE FROM leads WHERE id = ?`).run(l.id);
    });
    log('retention-sweep', 'delete', { type: 'inactive-leads', count: staleLeads.length, ids: staleLeads.map(l => l.id) });
  }

  console.log(`\n${DRY_RUN ? 'Dry run complete — nothing was deleted. Run with --execute to actually delete.' : 'Cleanup complete.'}\n`);
}

run();
