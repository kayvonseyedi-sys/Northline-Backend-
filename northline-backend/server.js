require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');

const authRoutes = require('./src/routes/auth');
const adminRoutes = require('./src/routes/admin');
const { router: billingRoutes, handleWebhook: billingWebhookHandler } = require('./src/routes/billing');
const aiRoutes = require('./src/routes/ai');
const contactRoutes = require('./src/routes/contact');

// ---------- Startup validation ----------
// Fail loudly and immediately if something critical is missing, rather than
// failing silently the first time a real request hits the broken route —
// that's a much worse debugging experience than a clear error at boot.
function checkEnv() {
  const missingCritical = [];
  if (!process.env.JWT_SECRET) missingCritical.push('JWT_SECRET');

  if (missingCritical.length) {
    console.error('\n❌ Cannot start — missing required environment variable(s):');
    missingCritical.forEach(v => console.error(`   - ${v}`));
    console.error('\nSee .env.example and copy it to .env with real values.\n');
    process.exit(1);
  }

  const missingOptional = [];
  if (!process.env.ANTHROPIC_API_KEY) missingOptional.push('ANTHROPIC_API_KEY — AI replies will fail until this is set');
  if (!process.env.RESEND_API_KEY) missingOptional.push('RESEND_API_KEY — emails will log to console instead of sending');
  if (!process.env.FRONTEND_ORIGIN) missingOptional.push('FRONTEND_ORIGIN — CORS will block all browser requests until this is set');
  if (!process.env.STRIPE_SECRET_KEY) missingOptional.push('STRIPE_SECRET_KEY — real card payments will not work until this is set');
  if (!process.env.STRIPE_WEBHOOK_SECRET) missingOptional.push('STRIPE_WEBHOOK_SECRET — payment confirmations will fail until this is set');
  if (!process.env.STRIPE_PRICE_TEAM) missingOptional.push('STRIPE_PRICE_TEAM — the Team plan checkout will fail until this is set');

  if (missingOptional.length) {
    console.warn('\n⚠️  Starting, but some features are not fully configured:');
    missingOptional.forEach(v => console.warn(`   - ${v}`));
    console.warn('');
  }
}

if (process.env.NODE_ENV !== 'test') checkEnv();

const app = express();

app.set('trust proxy', 1); // needed if deployed behind a proxy (Render, Railway, etc.) so req.ip is accurate

app.use(helmet());
app.use(cors({
  origin: (process.env.FRONTEND_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean),
  credentials: true // required so the browser will send/receive the session cookie
}));
app.use(cookieParser());

// Stripe webhook needs the raw, unparsed request body to verify its
// signature — it must be registered BEFORE express.json() below, or the
// body will already be parsed into an object by the time Stripe's SDK sees
// it, and signature verification will fail every time.
app.post('/api/billing/webhook', express.raw({ type: 'application/json' }), billingWebhookHandler);

app.use(express.json());

app.get('/api/health', (req, res) => res.json({ ok: true }));

app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/contact', contactRoutes);

// Fallback error handler — keeps stack traces out of responses.
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on our end.' });
});

// Only actually bind a port when run directly (`node server.js`) — when
// required by the test suite, the app is exported instead so tests can hit
// it in-process without a real network port.
if (require.main === module) {
  const PORT = process.env.PORT || 4000;
  app.listen(PORT, () => {
    console.log(`Northline backend running on http://localhost:${PORT}`);
  });
}

module.exports = app;
