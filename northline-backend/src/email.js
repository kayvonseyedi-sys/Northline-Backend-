/**
 * Email sending via Resend (resend.com) — chosen for a simple REST API that
 * needs no extra dependency (uses the built-in fetch, same pattern as the
 * Anthropic integration in routes/ai.js).
 *
 * Setup: create a Resend account, verify your sending domain (e.g. northlineai.app),
 * and set RESEND_API_KEY + EMAIL_FROM in .env. Until RESEND_API_KEY is set,
 * every call here logs to the console instead of sending — nothing breaks in
 * development, but nothing reaches a real inbox either.
 */

const FROM = process.env.EMAIL_FROM || 'Northline <onboarding@northlineai.app>';

async function sendEmail({ to, subject, html }) {
  if (!process.env.RESEND_API_KEY) {
    console.log(`\n[email:DEV MODE — no RESEND_API_KEY set] Would send to ${to}`);
    console.log(`Subject: ${subject}`);
    console.log(`${html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()}\n`);
    return { ok: true, devMode: true };
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${process.env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from: FROM, to, subject, html }),
  });

  if (!res.ok) {
    const errText = await res.text();
    console.error(`Email send failed (${res.status}):`, errText);
    return { ok: false, error: errText };
  }

  return { ok: true };
}

function baseTemplate(bodyHtml) {
  return `
    <div style="font-family:Arial,sans-serif; max-width:480px; margin:0 auto; padding:32px 24px;">
      <div style="font-weight:700; font-size:18px; color:#0E1B22; margin-bottom:24px;">Northline</div>
      ${bodyHtml}
      <p style="font-size:12px; color:#8A9490; margin-top:32px; border-top:1px solid #eee; padding-top:16px;">
        Northline Technologies Inc. — Vancouver, BC, Canada
      </p>
    </div>
  `;
}

async function sendPasswordResetEmail(email, resetLink) {
  return sendEmail({
    to: email,
    subject: 'Reset your Northline password',
    html: baseTemplate(`
      <p style="font-size:14px; color:#222;">We received a request to reset your password.</p>
      <p style="margin:24px 0;">
        <a href="${resetLink}" style="background:#0E1B22; color:#fff; padding:12px 24px; border-radius:100px; text-decoration:none; font-weight:600; font-size:14px;">Reset your password</a>
      </p>
      <p style="font-size:13px; color:#5B6B66;">This link expires in 1 hour. If you didn't request this, you can safely ignore this email.</p>
    `),
  });
}

async function sendWelcomeEmail(email, fullName, businessName) {
  return sendEmail({
    to: email,
    subject: 'Welcome to Northline',
    html: baseTemplate(`
      <p style="font-size:14px; color:#222;">Hi ${fullName},</p>
      <p style="font-size:14px; color:#222;">Your Northline account for <strong>${businessName}</strong> is ready. Next step: log in and set up your AI so it knows what to ask your leads.</p>
      <p style="margin:24px 0;">
        <a href="${process.env.FRONTEND_ORIGIN || ''}/northline-inbox.html" style="background:#0E1B22; color:#fff; padding:12px 24px; border-radius:100px; text-decoration:none; font-weight:600; font-size:14px;">Go to your inbox</a>
      </p>
    `),
  });
}

async function sendContactNotification(ownerEmail, name, email, subject, message) {
  return sendEmail({
    to: ownerEmail,
    subject: `New contact message: ${subject || 'General question'}`,
    html: baseTemplate(`
      <p style="font-size:14px; color:#222;"><strong>From:</strong> ${name} (${email})</p>
      <p style="font-size:14px; color:#222;"><strong>Subject:</strong> ${subject || 'General question'}</p>
      <p style="font-size:14px; color:#222; white-space:pre-wrap; background:#F6F3EC; padding:14px; border-radius:8px; margin-top:12px;">${message}</p>
    `),
  });
}

module.exports = { sendEmail, sendPasswordResetEmail, sendWelcomeEmail, sendContactNotification };
