const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { setupTestEnv, startServer, cleanupDb } = require('./helpers');

setupTestEnv('auth');

let server, baseUrl;

before(async () => {
  ({ server, baseUrl } = await startServer());
});

after(() => {
  server.close();
  cleanupDb();
});

test('signup creates an account and sets a session cookie', async () => {
  const res = await fetch(`${baseUrl}/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Jordan Lee',
      businessName: 'Maple Realty',
      email: 'jordan@example.com',
      phone: '6045550148',
      password: 'correcthorsebattery',
      plan: 'Free',
      price: 0,
    }),
  });
  const data = await res.json();

  assert.strictEqual(res.status, 201);
  assert.strictEqual(data.account.email, 'jordan@example.com');
  assert.strictEqual(data.account.password_hash, undefined, 'password_hash must never be sent to the client');
  assert.ok(res.headers.get('set-cookie'), 'expected a session cookie to be set');
});

test('signup rejects a duplicate email', async () => {
  const res = await fetch(`${baseUrl}/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Someone Else',
      businessName: 'Other Business',
      email: 'jordan@example.com', // same email as previous test
      password: 'anotherpassword',
    }),
  });
  assert.strictEqual(res.status, 409);
});

test('signup rejects a short password', async () => {
  const res = await fetch(`${baseUrl}/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Short Pass',
      businessName: 'Biz',
      email: 'shortpass@example.com',
      password: '123',
    }),
  });
  assert.strictEqual(res.status, 400);
});

test('login fails with the wrong password', async () => {
  const res = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'jordan@example.com', password: 'wrong-password' }),
  });
  assert.strictEqual(res.status, 401);
});

test('login succeeds with the correct password', async () => {
  const res = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'jordan@example.com', password: 'correcthorsebattery' }),
  });
  const data = await res.json();
  assert.strictEqual(res.status, 200);
  assert.strictEqual(data.account.email, 'jordan@example.com');
});

test('forgot-password gives the same response for unknown emails (no account enumeration)', async () => {
  const res = await fetch(`${baseUrl}/auth/forgot-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'nobody-has-this-email@example.com' }),
  });
  const data = await res.json();
  assert.strictEqual(res.status, 200);
  assert.ok(data.message.includes('If an account exists'));
});

test('reset-password rejects an invalid token', async () => {
  const res = await fetch(`${baseUrl}/auth/reset-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: 'not-a-real-token', newPassword: 'newpassword123' }),
  });
  assert.strictEqual(res.status, 400);
});
