const { verifySession, SESSION_COOKIE } = require('../auth');
const db = require('../db');

function requireAuth(req, res, next) {
  const token = req.cookies[SESSION_COOKIE];
  if (!token) return res.status(401).json({ error: 'Not logged in.' });

  const payload = verifySession(token);
  if (!payload) return res.status(401).json({ error: 'Session expired or invalid.' });

  const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(payload.id);
  if (!account) return res.status(401).json({ error: 'Account no longer exists.' });

  req.account = account; // available to every route after this middleware
  next();
}

module.exports = requireAuth;
