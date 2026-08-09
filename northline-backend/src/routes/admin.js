const express = require('express');
const db = require('../db');
const requireAuth = require('../middleware/requireAuth');
const requireOwner = require('../middleware/requireOwner');

const router = express.Router();

// Every route below requires a logged-in session AND the owner role.
router.use(requireAuth, requireOwner);

router.get('/clients', (req, res) => {
  const rows = db.prepare(`
    SELECT id, full_name, business_name, email, phone, plan, price, status, created_at, renews_at
    FROM accounts
    WHERE role = 'client'
    ORDER BY created_at DESC
  `).all();

  const stats = {
    total: rows.length,
    trialing: rows.filter(r => r.status === 'trialing').length,
    active: rows.filter(r => r.status === 'active').length,
    canceled: rows.filter(r => r.status === 'canceled').length,
    projectedMrr: rows.filter(r => r.status === 'active').reduce((sum, r) => sum + (r.price || 0), 0)
  };

  res.json({ clients: rows, stats });
});

router.post('/clients/:id/cancel', (req, res) => {
  const result = db.prepare(`UPDATE accounts SET status = 'canceled' WHERE id = ? AND role = 'client'`)
    .run(req.params.id);
  if (result.changes === 0) return res.status(404).json({ error: 'Client not found.' });
  res.json({ ok: true });
});

// ---------- Data subject requests (PIPEDA Section 11: Individual Access) ----------
// Lets the owner look up everything Northline holds on a person by email or phone,
// export it, or delete it — with every action logged for accountability.

function logRequest(query, action, details, req) {
  db.prepare(`INSERT INTO data_request_log (query, action, details, handled_by, created_at) VALUES (?, ?, ?, ?, ?)`)
    .run(query, action, JSON.stringify(details), req.account.email, new Date().toISOString());
}

function findData(query) {
  const like = `%${query}%`;
  const accounts = db.prepare(`
    SELECT id, full_name, business_name, email, phone, role, plan, status, created_at
    FROM accounts WHERE email LIKE ? OR phone LIKE ?
  `).all(like, like);

  const leads = db.prepare(`
    SELECT id, business_id, name, contact, status, extracted, created_at, updated_at
    FROM leads WHERE contact LIKE ? OR name LIKE ?
  `).all(like, like);

  const leadsWithMessages = leads.map(l => ({
    ...l,
    extracted: l.extracted ? JSON.parse(l.extracted) : null,
    messages: db.prepare(`SELECT sender, text, created_at FROM lead_messages WHERE lead_id = ? ORDER BY id ASC`).all(l.id)
  }));

  return { accounts, leads: leadsWithMessages };
}

router.get('/data-requests/search', (req, res) => {
  const query = (req.query.q || '').trim();
  if (!query) return res.status(400).json({ error: 'Provide a search query (email or phone).' });

  const results = findData(query);
  logRequest(query, 'search', { accountsFound: results.accounts.length, leadsFound: results.leads.length }, req);
  res.json(results);
});

router.post('/data-requests/export', (req, res) => {
  const { query } = req.body || {};
  if (!query) return res.status(400).json({ error: 'Provide a query.' });

  const results = findData(query);
  logRequest(query, 'export', { accountsFound: results.accounts.length, leadsFound: results.leads.length }, req);
  res.json(results); // the frontend turns this into a downloadable file
});

router.post('/data-requests/delete', (req, res) => {
  const { accountIds = [], leadIds = [], query } = req.body || {};
  if (!query) return res.status(400).json({ error: 'Provide the original query for the audit log.' });

  let deletedAccounts = 0, deletedLeads = 0, deletedMessages = 0;

  for (const id of leadIds) {
    const msgResult = db.prepare(`DELETE FROM lead_messages WHERE lead_id = ?`).run(id);
    const leadResult = db.prepare(`DELETE FROM leads WHERE id = ?`).run(id);
    deletedMessages += msgResult.changes;
    deletedLeads += leadResult.changes;
  }

  for (const id of accountIds) {
    // Never allow deleting the owner account through this tool.
    const acct = db.prepare(`SELECT role FROM accounts WHERE id = ?`).get(id);
    if (acct && acct.role !== 'owner') {
      const result = db.prepare(`DELETE FROM accounts WHERE id = ?`).run(id);
      deletedAccounts += result.changes;
    }
  }

  logRequest(query, 'delete', { deletedAccounts, deletedLeads, deletedMessages }, req);
  res.json({ ok: true, deletedAccounts, deletedLeads, deletedMessages });
});

router.get('/data-requests/log', (req, res) => {
  const log = db.prepare(`SELECT * FROM data_request_log ORDER BY created_at DESC LIMIT 200`).all();
  res.json({ log: log.map(l => ({ ...l, details: JSON.parse(l.details || '{}') })) });
});

module.exports = router;
