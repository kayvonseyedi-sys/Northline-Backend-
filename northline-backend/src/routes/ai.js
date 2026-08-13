const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const requireAuth = require('../middleware/requireAuth');

const router = express.Router();

// Sensible default qualifying questions per business type — clients can edit these
// in their AI Setup tab, but this means a realtor or contractor gets a useful
// starting point instead of a blank form.
const DEFAULT_QUESTIONS = {
  'Realtor / Real Estate Agent': [
    'What property or listing are they interested in (address or area)?',
    'What is their budget range?',
    'Are they pre-approved for financing?',
    'What is their timeline to buy or move?',
    'Any must-have features or dealbreakers?'
  ],
  'Property Manager': [
    'Which unit or property are they asking about?',
    'What is their desired move-in date?',
    'What is their budget range for rent?',
    'How many occupants, and do they have pets?',
    'Do they have a viewing preference (day/time)?'
  ],
  'Contractor / Renovation': [
    'What type of job do they need done?',
    'What is the property address?',
    'What is their rough budget range?',
    'How urgent is the timeline?',
    'Do they have photos or a description of the work?'
  ],
  'Other small business': [
    'What product or service are they interested in?',
    'What is their budget or timeframe?',
    'What is the best way and time to reach them?'
  ]
};

// This is the only public route that costs real money per call (each request
// hits the Anthropic API). Unlike login, nothing was protecting it — a script
// hitting an exposed widget URL in a loop could run up a real bill with zero
// friction. 20 messages per 10 minutes per IP is generous for an actual human
// conversation, tight enough to blunt scripted abuse.
const converseLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "You're sending messages too quickly. Please wait a moment and try again." }
});

function defaultConfigFor(businessType) {
  return {
    businessType: businessType || 'Other small business',
    offerings: '',
    questions: DEFAULT_QUESTIONS[businessType] || DEFAULT_QUESTIONS['Other small business'],
    tone: 'professional' // 'professional' | 'casual'
  };
}

// ---------- AI config: what the client's AI should ask about ----------

router.get('/config', requireAuth, (req, res) => {
  const saved = req.account.ai_config ? JSON.parse(req.account.ai_config) : null;
  res.json({ config: saved || defaultConfigFor(null), defaults: DEFAULT_QUESTIONS });
});

router.post('/config', requireAuth, (req, res) => {
  const { businessType, offerings, questions, tone } = req.body || {};
  if (!businessType || !Array.isArray(questions)) {
    return res.status(400).json({ error: 'businessType and questions[] are required.' });
  }
  const safeTone = ['professional', 'casual'].includes(tone) ? tone : 'professional';
  const config = { businessType, offerings: offerings || '', questions, tone: safeTone };
  db.prepare(`UPDATE accounts SET ai_config = ? WHERE id = ?`).run(JSON.stringify(config), req.account.id);
  res.json({ config });
});

// Public: the customer-facing widget needs to know what a business's AI is
// configured to ask, without being logged in as that business.
router.get('/config/:businessId', (req, res) => {
  const account = db.prepare('SELECT business_name, ai_config FROM accounts WHERE id = ?').get(req.params.businessId);
  if (!account) return res.status(404).json({ error: 'Business not found.' });
  const config = account.ai_config ? JSON.parse(account.ai_config) : defaultConfigFor(null);
  res.json({ businessName: account.business_name, config });
});

// ---------- Lead conversation + AI reply ----------

router.get('/leads/:businessId', requireAuth, (req, res) => {
  if (String(req.account.id) !== req.params.businessId && req.account.role !== 'owner') {
    return res.status(403).json({ error: 'Not your leads.' });
  }
  const leads = db.prepare(`SELECT * FROM leads WHERE business_id = ? ORDER BY updated_at DESC`).all(req.params.businessId);
  const withMessages = leads.map(l => ({
    ...l,
    extracted: l.extracted ? JSON.parse(l.extracted) : null,
    messages: db.prepare(`SELECT sender, text, created_at FROM lead_messages WHERE lead_id = ? ORDER BY id ASC`).all(l.id)
  }));
  res.json({ leads: withMessages });
});

router.post('/leads/:leadId/reply', requireAuth, (req, res) => {
  const { text } = req.body || {};
  if (!text) return res.status(400).json({ error: 'text is required.' });
  const lead = db.prepare('SELECT * FROM leads WHERE id = ?').get(req.params.leadId);
  if (!lead || lead.business_id !== req.account.id) return res.status(404).json({ error: 'Lead not found.' });

  db.prepare(`INSERT INTO lead_messages (lead_id, sender, text, created_at) VALUES (?, 'business', ?, ?)`)
    .run(lead.id, text, new Date().toISOString());
  db.prepare(`UPDATE leads SET updated_at = ?, unread_for_business = 0 WHERE id = ?`)
    .run(new Date().toISOString(), lead.id);
  res.json({ ok: true });
});

// Public: called by the customer-facing widget every time a lead sends a message.
// This is where the actual AI qualification happens.
router.post('/converse', converseLimiter, async (req, res) => {
  const { businessId, leadId, name, contact, message, consentGiven } = req.body || {};
  if (!businessId || !message) return res.status(400).json({ error: 'businessId and message are required.' });

  const account = db.prepare('SELECT * FROM accounts WHERE id = ?').get(businessId);
  if (!account) return res.status(404).json({ error: 'Business not found.' });
  const config = account.ai_config ? JSON.parse(account.ai_config) : defaultConfigFor(null);

  const now = new Date().toISOString();
  let lead = leadId ? db.prepare('SELECT * FROM leads WHERE id = ?').get(leadId) : null;

  if (!lead) {
    // CASL requires meaningful consent before a Lead's message is used to
    // trigger commercial electronic messaging — refuse to start a new
    // conversation without it, rather than silently proceeding.
    if (!consentGiven) {
      return res.status(400).json({ error: 'Consent is required before starting a new conversation.' });
    }
    const id = businessId + ':' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    db.prepare(`
      INSERT INTO leads (id, business_id, name, contact, status, unread_for_business, consent_given, consent_given_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'qualifying', 1, 1, ?, ?, ?)
    `).run(id, businessId, name || 'Unknown', contact || '', now, now, now);
    lead = db.prepare('SELECT * FROM leads WHERE id = ?').get(id);
  }

  db.prepare(`INSERT INTO lead_messages (lead_id, sender, text, created_at) VALUES (?, 'lead', ?, ?)`)
    .run(lead.id, message, now);

  const history = db.prepare(`SELECT sender, text FROM lead_messages WHERE lead_id = ? ORDER BY id ASC`).all(lead.id);

  let aiResult;
  try {
    aiResult = await getAiResponse(account, config, history);
  } catch (err) {
    console.error('AI reply failed:', err);
    return res.status(502).json({ error: 'AI is temporarily unavailable. Please try again shortly.' });
  }

  db.prepare(`INSERT INTO lead_messages (lead_id, sender, text, created_at) VALUES (?, 'ai', ?, ?)`)
    .run(lead.id, aiResult.reply, new Date().toISOString());

  const mergedExtracted = {
    ...(lead.extracted ? JSON.parse(lead.extracted) : {}),
    ...aiResult.extracted
  };
  const newStatus = aiResult.readyForHandoff ? 'qualified' : 'qualifying';

  db.prepare(`
    UPDATE leads SET extracted = ?, status = ?, unread_for_business = 1, updated_at = ? WHERE id = ?
  `).run(JSON.stringify(mergedExtracted), newStatus, new Date().toISOString(), lead.id);

  res.json({
    leadId: lead.id,
    reply: aiResult.reply,
    extracted: mergedExtracted,
    status: newStatus
  });
});

// ---------- The actual call to Claude ----------

async function getAiResponse(account, config, history) {
  const systemPrompt = buildSystemPrompt(account.business_name, config);

  const conversationText = history.map(m => {
    const label = m.sender === 'lead' ? 'Customer' : m.sender === 'ai' ? 'Assistant' : 'Business owner';
    return `${label}: ${m.text}`;
  }).join('\n');

  const userPrompt = `Conversation so far:\n${conversationText}\n\nRespond with ONLY a JSON object, no other text, in this exact shape:\n{"reply": "your next conversational message to the customer", "extracted": {"need": "", "budget": "", "timeline": "", "location": "", "urgency": "", "notes": ""}, "readyForHandoff": true or false}\n\nOnly fill in "extracted" fields you actually learned from the conversation — leave others as empty strings. Set readyForHandoff to true once you have enough information for the business owner to follow up directly (usually after 3-5 exchanges, or sooner if the customer gives full details upfront or asks to speak to a person).`;

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: 'claude-sonnet-4-6',
      max_tokens: 500,
      system: systemPrompt,
      messages: [{ role: 'user', content: userPrompt }]
    })
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Anthropic API error ${response.status}: ${errText}`);
  }

  const data = await response.json();
  const textBlock = data.content.find(b => b.type === 'text');
  if (!textBlock) throw new Error('No text in AI response.');

  let parsed;
  try {
    const jsonMatch = textBlock.text.match(/\{[\s\S]*\}/);
    parsed = JSON.parse(jsonMatch ? jsonMatch[0] : textBlock.text);
  } catch (err) {
    // Fall back to a safe response rather than crashing the conversation.
    parsed = { reply: "Thanks for that — could you tell me a bit more about what you're looking for?", extracted: {}, readyForHandoff: false };
  }

  return {
    reply: parsed.reply || "Thanks — could you share a bit more detail?",
    extracted: parsed.extracted || {},
    readyForHandoff: !!parsed.readyForHandoff
  };
}

function buildSystemPrompt(businessName, config) {
  const questionList = config.questions.map(q => `- ${q}`).join('\n');
  const tone = config.tone === 'casual' ? 'casual' : 'professional';

  const toneInstruction = tone === 'casual'
    ? `Write casually and warmly, like a helpful person texting a friend — contractions are good (I'm, you'll, that's), keep it relaxed and approachable. A friendly emoji here and there is fine, but don't overdo it. Still respectful and clear — casual doesn't mean sloppy.`
    : `Write in a polished, professional style — clear, courteous, and businesslike. Use complete sentences, avoid slang and emojis, and keep a respectful, competent tone throughout, the way a well-trained receptionist would.`;

  return `You are an intake assistant for ${businessName}, a ${config.businessType}.
${config.offerings ? `What they offer: ${config.offerings}` : ''}

Your job: have a short, natural conversation with a potential customer to learn what they need BEFORE a human from ${businessName} calls or messages them. This saves ${businessName} time on the phone by arriving prepared.

Tone: ${toneInstruction}

Things to find out, one or two at a time, conversationally (never as a rigid checklist or numbered list):
${questionList}

Rules:
- Keep every reply short: 1-3 sentences, never robotic.
- Ask ONE clear question at a time. Don't interrogate.
- Never make promises about pricing, availability, or scheduling — that's the business owner's job.
- If the customer asks to speak to a real person, or gives you enough detail already, mark readyForHandoff true immediately.
- Always respond in the same language the customer is writing in (English or French).
- You must respond with ONLY the JSON object described in the user message — no preamble, no markdown formatting, no code fences.`;
}

// Public: lets the customer-facing widget poll for new messages (AI or manual business replies).
router.get('/thread/:leadId', (req, res) => {
  const lead = db.prepare('SELECT * FROM leads WHERE id = ?').get(req.params.leadId);
  if (!lead) return res.status(404).json({ error: 'Not found.' });
  const messages = db.prepare(`SELECT sender, text, created_at FROM lead_messages WHERE lead_id = ? ORDER BY id ASC`).all(lead.id);
  res.json({ status: lead.status, messages });
});

module.exports = router;
