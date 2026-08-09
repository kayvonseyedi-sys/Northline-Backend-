const express = require('express');
const db = require('../db');
const requireAuth = require('../middleware/requireAuth');
const requireOwner = require('../middleware/requireOwner');
const { sendContactNotification } = require('../email');

const router = express.Router();

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

router.post('/', (req, res) => {
  const { name, email, subject, message } = req.body || {};
  if (!name || !email || !message) {
    return res.status(400).json({ error: 'Name, email, and message are required.' });
  }
  if (!isValidEmail(email)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }

  db.prepare(`
    INSERT INTO contact_messages (name, email, subject, message, status, created_at)
    VALUES (?, ?, ?, ?, 'new', ?)
  `).run(name, email, subject || null, message, new Date().toISOString());

  // Notify the owner so a message doesn't just sit unseen in the admin dashboard.
  const owner = db.prepare(`SELECT email FROM accounts WHERE role = 'owner' LIMIT 1`).get();
  if (owner) {
    sendContactNotification(owner.email, name, email, subject, message).catch(err =>
      console.error('Contact notification email failed:', err)
    );
  }

  res.status(201).json({ ok: true });
});

router.get('/', requireAuth, requireOwner, (req, res) => {
  const messages = db.prepare(`SELECT * FROM contact_messages ORDER BY created_at DESC`).all();
  res.json({ messages });
});

router.post('/:id/status', requireAuth, requireOwner, (req, res) => {
  const { status } = req.body || {};
  if (!['new', 'read', 'replied'].includes(status)) {
    return res.status(400).json({ error: 'Invalid status.' });
  }
  db.prepare(`UPDATE contact_messages SET status = ? WHERE id = ?`).run(status, req.params.id);
  res.json({ ok: true });
});

module.exports = router;
