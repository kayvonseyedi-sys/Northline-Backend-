const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');

const SALT_ROUNDS = 12; // cost factor — 12 is a solid, current default for bcrypt

async function hashPassword(plainPassword) {
  return bcrypt.hash(plainPassword, SALT_ROUNDS);
}

async function verifyPassword(plainPassword, passwordHash) {
  return bcrypt.compare(plainPassword, passwordHash);
}

function signSession(payload) {
  // payload should only ever contain non-sensitive identifiers (id, role) —
  // never the password or password_hash.
  return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '7d' });
}

function verifySession(token) {
  try {
    return jwt.verify(token, process.env.JWT_SECRET);
  } catch (err) {
    return null;
  }
}

const SESSION_COOKIE = 'northline_session';


  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,                 // not readable by JavaScript in the browser — blocks XSS token theft
    secure: process.env.NODE_ENV === 'production', // HTTPS only in production
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000 // 7 days, matches JWT expiry above
  });
}
function setSessionCookie(res, token) { const crossSite = process.env.NODE_ENV === 'production'; res.cookie(SESSION_COOKIE, token, { httpOnly: true, secure: crossSite, sameSite: crossSite ? 'none' : 'lax', maxAge: 7 * 24 * 60 * 60 * 1000 }); }
function clearSessionCookie(res) {
  res.clearCookie(SESSION_COOKIE);
}

module.exports = {
  hashPassword,
  verifyPassword,
  signSession,
  verifySession,
  setSessionCookie,
  clearSessionCookie,
  SESSION_COOKIE
};
