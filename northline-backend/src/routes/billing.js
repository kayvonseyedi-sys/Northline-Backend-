const express = require('express');
const db = require('../db');
const requireAuth = require('../middleware/requireAuth');

const router = express.Router();

// Stripe is only initialized if a key is actually configured — this lets the
// rest of the app run fine in dev/testing before Stripe is set up, rather
// than crashing the whole server over a missing payment key.
function getStripe() {
  if (!process.env.STRIPE_SECRET_KEY) return null;
  // Explicitly pinned rather than relying on the installed SDK's default —
  // newer Stripe accounts use "Managed Payments," which requires at least
  // this API version. Without pinning it, checkout session creation fails
  // with a confusing "Managed Payments is not supported" error.
  return require('stripe')(process.env.STRIPE_SECRET_KEY, { apiVersion: '2025-03-31.basil' });
}

router.get('/me', requireAuth, (req, res) => {
  const { password_hash, ...safe } = req.account;
  res.json({ billing: safe });
});

// Starts a real Stripe Checkout session — Stripe's own hosted, secure card
// form. Card numbers are typed directly into Stripe's page, never touching
// this server, which keeps Northline out of PCI-compliance scope entirely.
router.post('/create-checkout-session', requireAuth, async (req, res) => {
  const stripe = getStripe();
  if (!stripe) return res.status(503).json({ error: 'Payments are not yet configured.' });
  if (!process.env.STRIPE_PRICE_TEAM) return res.status(503).json({ error: 'Team plan price is not yet configured.' });

  try {
    let customerId = req.account.stripe_customer_id;
    if (!customerId) {
      const customer = await stripe.customers.create({
        email: req.account.email,
        name: req.account.full_name,
        metadata: { northline_account_id: String(req.account.id) }
      });
      customerId = customer.id;
      db.prepare(`UPDATE accounts SET stripe_customer_id = ? WHERE id = ?`).run(customerId, req.account.id);
    }

    const origin = process.env.FRONTEND_ORIGIN || '';
    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: customerId,
      line_items: [{ price: process.env.STRIPE_PRICE_TEAM, quantity: 1 }],
      success_url: `${origin}/northline-inbox.html?upgraded=1`,
      cancel_url: `${origin}/northline-inbox.html`,
      metadata: { northline_account_id: String(req.account.id) }
    });

    res.json({ url: session.url });
  } catch (err) {
    console.error('Stripe checkout session failed:', err);
    res.status(500).json({ error: 'Could not start checkout. Please try again.' });
  }
});

// Sends an already-paying customer to Stripe's own hosted portal to update
// their card or cancel — reusing Stripe's polished, secure UI instead of
// rebuilding card management ourselves.
router.post('/create-portal-session', requireAuth, async (req, res) => {
  const stripe = getStripe();
  if (!stripe) return res.status(503).json({ error: 'Payments are not yet configured.' });
  if (!req.account.stripe_customer_id) return res.status(400).json({ error: 'No billing account on file yet.' });

  try {
    const origin = process.env.FRONTEND_ORIGIN || '';
    const session = await stripe.billingPortal.sessions.create({
      customer: req.account.stripe_customer_id,
      return_url: `${origin}/northline-inbox.html`
    });
    res.json({ url: session.url });
  } catch (err) {
    console.error('Stripe portal session failed:', err);
    res.status(500).json({ error: 'Could not open billing portal. Please try again.' });
  }
});

// Cancels the real Stripe subscription (at period end, so they keep access
// through what they already paid for) — not just a local status flag.
router.post('/cancel', requireAuth, async (req, res) => {
  const stripe = getStripe();

  if (stripe && req.account.stripe_subscription_id) {
    try {
      await stripe.subscriptions.update(req.account.stripe_subscription_id, { cancel_at_period_end: true });
    } catch (err) {
      console.error('Stripe cancellation failed:', err);
      return res.status(500).json({ error: 'Could not cancel with our payment processor. Please try again.' });
    }
  }

  db.prepare(`UPDATE accounts SET status = 'canceled' WHERE id = ?`).run(req.account.id);
  res.json({ ok: true, status: 'canceled' });
});

// ---------- Stripe webhook ----------
// This is the source of truth for payment events. Mounted with a raw body
// parser in server.js (BEFORE the global express.json() middleware) because
// Stripe's signature verification needs the exact raw request bytes.
function handleWebhook(req, res) {
  const stripe = getStripe();
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) {
    return res.status(503).send('Webhook not configured.');
  }

  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Webhook signature verification failed:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  switch (event.type) {
    case 'checkout.session.completed': {
      const session = event.data.object;
      const accountId = session.metadata && session.metadata.northline_account_id;
      if (accountId) {
        db.prepare(`
          UPDATE accounts
          SET plan = 'Team', price = 199, status = 'active',
              stripe_customer_id = ?, stripe_subscription_id = ?
          WHERE id = ?
        `).run(session.customer, session.subscription, accountId);
        console.log(`Account ${accountId} upgraded to Team via Stripe checkout.`);
      }
      break;
    }
    case 'invoice.payment_failed': {
      const invoice = event.data.object;
      db.prepare(`UPDATE accounts SET status = 'past_due' WHERE stripe_customer_id = ?`).run(invoice.customer);
      break;
    }
    case 'customer.subscription.deleted': {
      const subscription = event.data.object;
      db.prepare(`UPDATE accounts SET status = 'canceled' WHERE stripe_subscription_id = ?`).run(subscription.id);
      break;
    }
    case 'customer.subscription.updated': {
      const subscription = event.data.object;
      // Reflects reactivation (someone un-cancels before period end) as active again.
      if (subscription.status === 'active' && !subscription.cancel_at_period_end) {
        db.prepare(`UPDATE accounts SET status = 'active' WHERE stripe_subscription_id = ?`).run(subscription.id);
      }
      break;
    }
    default:
      // Other event types are fine to ignore.
      break;
  }

  res.json({ received: true });
}

module.exports = { router, handleWebhook };
