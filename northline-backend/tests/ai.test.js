const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { setupTestEnv, startServer, cleanupDb } = require('./helpers');

setupTestEnv('ai');

let server, baseUrl, businessId;
const realFetch = global.fetch;

before(async () => {
  ({ server, baseUrl } = await startServer());

  // Create a business account to converse with.
  const signupRes = await fetch(`${baseUrl}/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Sam Realtor',
      businessName: 'Sam Realty',
      email: 'sam@example.com',
      password: 'password12345',
      plan: 'Free',
      price: 0,
    }),
  });
  const signupData = await signupRes.json();
  businessId = signupData.account.id;

  // Mock the Anthropic API so tests don't make real network calls or spend
  // real money — this is exactly why ai.js calls the global `fetch` at call
  // time rather than capturing a reference at import time.
  global.fetch = async (url, options) => {
    if (typeof url === 'string' && url.includes('api.anthropic.com')) {
      return {
        ok: true,
        json: async () => ({
          content: [{
            type: 'text',
            text: JSON.stringify({
              reply: "Thanks for reaching out — what's the address of the property?",
              extracted: { need: 'Property showing' },
              readyForHandoff: false,
            }),
          }],
        }),
      };
    }
    return realFetch(url, options);
  };
});

after(() => {
  global.fetch = realFetch;
  server.close();
  cleanupDb();
});

test('converse refuses to start a new conversation without consent (CASL requirement)', async () => {
  const res = await fetch(`${baseUrl}/ai/converse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      businessId,
      name: 'Test Lead',
      contact: 'lead@example.com',
      message: 'Is this still available?',
      // consentGiven intentionally omitted
    }),
  });
  assert.strictEqual(res.status, 400);
});

test('converse creates a lead and returns an AI reply when consent is given', async () => {
  const res = await fetch(`${baseUrl}/ai/converse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      businessId,
      name: 'Test Lead',
      contact: 'lead@example.com',
      message: 'Is this still available?',
      consentGiven: true,
    }),
  });
  const data = await res.json();

  assert.strictEqual(res.status, 200);
  assert.ok(data.leadId, 'expected a leadId to be returned');
  assert.ok(data.reply.length > 0, 'expected a non-empty AI reply');
  assert.strictEqual(data.status, 'qualifying');
});

test('converse fails cleanly for a business that does not exist', async () => {
  const res = await fetch(`${baseUrl}/ai/converse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      businessId: 999999,
      message: 'Hello?',
      consentGiven: true,
    }),
  });
  assert.strictEqual(res.status, 404);
});

test('converse is rate-limited', async () => {
  const res = await fetch(`${baseUrl}/ai/converse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ businessId, message: 'ping', consentGiven: true }),
  });
  // Confirms the limiter middleware is actually attached to this route,
  // without looping 20+ times to actually trigger a 429 (slow and flaky).
  assert.ok(res.headers.get('ratelimit-limit') !== null, 'expected rate-limit headers on the AI route');
});
