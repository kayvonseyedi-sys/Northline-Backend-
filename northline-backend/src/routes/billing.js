const express = require('express');
const db = require('../db');
const requireAuth = require('../middleware/requireAuth');

const router = express.Router();

router.get('/me', requireAuth, (req, res) => {
  const { password_hash, ...safe } = req.account;
  res.json({ billing: safe });
});

router.post('/cancel', requireAuth, (req, res) => {
  db.prepare(`UPDATE accounts SET status = 'canceled' WHERE id = ?`).run(req.account.id);
  res.json({ ok: true, status: 'canceled' });
});

module.exports = router;
