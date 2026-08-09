require('dotenv').config();
const db = require('../src/db');
const { hashPassword } = require('../src/auth');

async function run() {
  const email = process.env.OWNER_EMAIL;
  const password = process.env.OWNER_PASSWORD;

  if (!email || !password || password === 'change-me-before-running') {
    console.error('Set OWNER_EMAIL and a real OWNER_PASSWORD in .env before running this script.');
    process.exit(1);
  }
  if (password.length < 12) {
    console.error('Use a stronger owner password — at least 12 characters.');
    process.exit(1);
  }

  const existing = db.prepare('SELECT id FROM accounts WHERE email = ?').get(email.toLowerCase());
  const passwordHash = await hashPassword(password);

  if (existing) {
    db.prepare(`UPDATE accounts SET password_hash = ?, role = 'owner' WHERE id = ?`)
      .run(passwordHash, existing.id);
    console.log(`Updated existing account (${email}) to owner role with a new password.`);
  } else {
    db.prepare(`
      INSERT INTO accounts (full_name, business_name, email, phone, password_hash, role, plan, price, status, created_at, renews_at)
      VALUES (?, ?, ?, ?, ?, 'owner', NULL, NULL, 'active', ?, NULL)
    `).run('Owner', 'Northline', email.toLowerCase(), null, passwordHash, new Date().toISOString());
    console.log(`Created owner account for ${email}.`);
  }

  console.log('You can now delete OWNER_EMAIL and OWNER_PASSWORD from your .env file.');
  process.exit(0);
}

run();
