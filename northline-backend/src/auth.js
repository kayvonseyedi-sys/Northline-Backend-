const express = require('express');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const {
  hashPassword, verifyPassword, signSession,
  setSessionCookie, clearSessionCookie
} = require('../auth');
const requireAuth = require('../middleware/requireAuth');
const { sendPasswordResetEmail, sendWelcomeEmail } = require('../email');

const router = express.Router();

// Slows down brute-force password guessing. Adjust for real traffic patterns.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 10,                // 10 attempts per IP per window
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please try again later.' }
});

// Separate, tighter limiter for password reset requests — this endpoint is a
// common target for email-enumeration abuse if left unprotected.
const resetLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many reset requests. Please try again later.' }
});

function publicAccount(row) {
  // Never send password_hash (or anything derived from it) to the client.
  const { password_hash, ...safe } = row;
  return safe;
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

router.post('/signup', async (req, res) => {
  const { fullName, businessName, email, phone, password, plan, price } = req.body || {};

  if (!fullName || !businessName || !email || !password) {
    return res.status(400).json({ error: 'Missing required fields.' });
  }
  if (!isValidEmail(email)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  }

  const existing = db.prepare('SELECT id FROM accounts WHERE email = ?').get(email.toLowerCase());
  if (existing) {
    return res.status(409).json({ error: 'An account with this email already exists.' });
  }

  const passwordHash = await hashPassword(password);
  const now = new Date();
  const renewsAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

  const result = db.prepare(`
    INSERT INTO accounts (full_name, business_name, email, phone, password_hash, role, plan, price, status, created_at, renews_at)
    VALUES (?, ?, ?, ?, ?, 'client', ?, ?, 'trialing', ?, ?)
  `).run(
    fullName, businessName, email.toLowerCase(), phone || null, passwordHash,
    plan || 'Free', (price === undefined || price === null || Number.isNaN(price)) ? 0 : price,
    now.toISOString(), renewsAt.toISOString()
  );

  const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(result.lastInsertRowid);
  const token = signSession({ id: account.id, role: account.role });
  setSessionCookie(res, token);

  // Don't let an email hiccup block or fail the signup itself.
  sendWelcomeEmail(account.email, account.full_name, account.business_name).catch(err =>
    console.error('Welcome email failed:', err)
  );

  res.status(201).json({ account: publicAccount(account) });
});

router.post('/login', loginLimiter, async (req, res) => {
  const { email, password } = req.body || {};
  const ip = req.ip;

  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required.' });
  }

  const account = db.prepare('SELECT * FROM accounts WHERE email = ?').get(email.toLowerCase());

  // Always run bcrypt.compare even if no account was found, using a dummy hash.
  // This keeps response timing consistent so an attacker can't tell whether
  // an email exists based on how fast the server responds.
  const dummyHash = '$2b$12$CwTycUXWue0Thq9StjUM0uJ8Y6ZlP1cKF9y1J9v2z8G0lXk0ZzL9K';
  const valid = await verifyPassword(password, account ? account.password_hash : dummyHash);

  db.prepare('INSERT INTO login_attempts (email, ip, success, created_at) VALUES (?, ?, ?, ?)')
    .run(email.toLowerCase(), ip, valid && account ? 1 : 0, new Date().toISOString());

  if (!account || !valid) {
    return res.status(401).json({ error: 'Incorrect email or password.' });
  }

  const token = signSession({ id: account.id, role: account.role });
  setSessionCookie(res, token);
  res.json({ account: publicAccount(account) });
});

router.post('/logout', (req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ account: publicAccount(req.account) });
});

router.post('/onboarding-complete', requireAuth, (req, res) => {
  db.prepare(`UPDATE accounts SET onboarded = 1 WHERE id = ?`).run(req.account.id);
  res.json({ ok: true });
});

// ---------- Password reset ----------
// NOTE: no email provider is wired up yet. In production this must send the
// reset link via a real email service (e.g. Postmark, SendGrid) — for now,
// outside production, the link is returned directly in the response so the
// flow can be tested end to end without email infrastructure.

router.post('/forgot-password', resetLimiter, async (req, res) => {
  const { email } = req.body || {};
  if (!email || !isValidEmail(email)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }

  const account = db.prepare('SELECT id FROM accounts WHERE email = ?').get(email.toLowerCase());

  // Always respond the same way whether or not the account exists, so this
  // endpoint can't be used to check which emails have accounts.
  const genericResponse = { ok: true, message: 'If an account exists for that email, a reset link has been sent.' };

  if (!account) return res.json(genericResponse);

  const rawToken = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString(); // 1 hour

  db.prepare(`INSERT INTO password_resets (account_id, token_hash, expires_at, used, created_at) VALUES (?, ?, ?, 0, ?)`)
    .run(account.id, hashToken(rawToken), expiresAt, new Date().toISOString());

  const resetLink = `${process.env.FRONTEND_ORIGIN || ''}/northline-reset-password.html?token=${rawToken}`;

  await sendPasswordResetEmail(account.email || email, resetLink);

  // Outside production, also return the link directly — handy for testing
  // before RESEND_API_KEY is configured, or to double-check delivery once it is.
  if (process.env.NODE_ENV !== 'production') {
    return res.json({ ...genericResponse, devResetLink: resetLink });
  }

  return res.json(genericResponse);
});

router.post('/reset-password', async (req, res) => {
  const { token, newPassword } = req.body || {};
  if (!token || !newPassword) {
    return res.status(400).json({ error: 'Token and new password are required.' });
  }
  if (newPassword.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  }

  const tokenHash = hashToken(token);
  const reset = db.prepare(`SELECT * FROM password_resets WHERE token_hash = ? AND used = 0`).get(tokenHash);

  if (!reset || new Date(reset.expires_at) < new Date()) {
    return res.status(400).json({ error: 'This reset link is invalid or has expired. Please request a new one.' });
  }

  const passwordHash = await hashPassword(newPassword);
  db.prepare(`UPDATE accounts SET password_hash = ? WHERE id = ?`).run(passwordHash, reset.account_id);
  db.prepare(`UPDATE password_resets SET used = 1 WHERE id = ?`).run(reset.id);

  res.json({ ok: true, message: 'Password updated. You can now log in with your new password.' });
});

module.exports = router;
