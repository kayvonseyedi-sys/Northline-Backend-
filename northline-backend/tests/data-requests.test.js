const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { setupTestEnv, startServer, extractCookie, cleanupDb } = require('./helpers');

setupTestEnv('data-requests');

let server, baseUrl, ownerCookie, businessId, leadId;
const realFetch = global.fetch;

before(async () => {
  ({ server, baseUrl } = await startServer());

  global.fetch = async (url, options) => {
    if (typeof url === 'string' && url.includes('api.anthropic.com')) {
      return {
        ok: true,
        json: async () => ({ content: [{ type: 'text', text: '{"reply":"Got it.","extracted":{},"readyForHandoff":false}' }] }),
      };
    }
    return realFetch(url, options);
  };

  const signupRes = await fetch(`${baseUrl}/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Biz Owner', businessName: 'Test Biz',
      email: 'bizowner@example.com', password: 'password12345', plan: 'Free', price: 0,
    }),
  });
  businessId = (await signupRes.json()).account.id;

  const converseRes = await fetch(`${baseUrl}/ai/converse`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      businessId, name: 'Findable Lead', contact: 'findable-lead@example.com',
      message: 'Hi there', consentGiven: true,
    }),
  });
  leadId = (await converseRes.json()).leadId;

  const ownerSignup = await fetch(`${baseUrl}/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Owner', businessName: 'Northline', email: 'owner@example.com',
      password: 'ownerpassword123', plan: 'Free', price: 0,
    }),
  });
  const ownerId = (await ownerSignup.json()).account.id;

  const db = require('../src/db');
  db.prepare(`UPDATE accounts SET role = 'owner' WHERE id = ?`).run(ownerId);

  const loginRes = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'owner@example.com', password: 'ownerpassword123' }),
  });
  ownerCookie = extractCookie(loginRes);
});

after(() => {
  global.fetch = realFetch;
  server.close();
  cleanupDb();
});

test('a non-owner cannot access data requests', async () => {
  const res = await fetch(`${baseUrl}/admin/data-requests/search?q=findable-lead@example.com`);
  assert.strictEqual(res.status, 401);
});

test('owner can search and find the lead by contact info', async () => {
  const res = await fetch(`${baseUrl}/admin/data-requests/search?q=findable-lead@example.com`, {
    headers: { Cookie: ownerCookie },
  });
  const data = await res.json();
  assert.strictEqual(res.status, 200);
  assert.strictEqual(data.leads.length, 1);
  assert.strictEqual(data.leads[0].id, leadId);
});

test('every search is written to the audit log', async () => {
  const res = await fetch(`${baseUrl}/admin/data-requests/log`, { headers: { Cookie: ownerCookie } });
  const data = await res.json();
  const searchEntries = data.log.filter(l => l.action === 'search');
  assert.ok(searchEntries.length >= 1, 'expected at least one search logged');
});

test('owner can delete the lead, and it is gone afterward', async () => {
  const delRes = await fetch(`${baseUrl}/admin/data-requests/delete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: ownerCookie },
    body: JSON.stringify({ leadIds: [leadId], query: 'findable-lead@example.com' }),
  });
  const delData = await delRes.json();
  assert.strictEqual(delRes.status, 200);
  assert.strictEqual(delData.deletedLeads, 1);

  const searchRes = await fetch(`${baseUrl}/admin/data-requests/search?q=findable-lead@example.com`, {
    headers: { Cookie: ownerCookie },
  });
  const searchData = await searchRes.json();
  assert.strictEqual(searchData.leads.length, 0, 'lead should no longer exist after deletion');
});
