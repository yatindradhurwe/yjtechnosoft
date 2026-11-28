const express = require('express');
const { query, one } = require('../config/db');
const { authenticate, authorize } = require('../middleware/auth');
const { asyncHandler, HttpError } = require('../middleware/error');
const { getSettings } = require('../utils/settings');
const { chatTurn, buildKnowledge } = require('../services/ai');

const router = express.Router();
router.use(authenticate, authorize('accounts'));

const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

async function ownChat(id, user) {
  const chat = await one('SELECT * FROM ai_chats WHERE id = ? AND user_id = ?', [id, user.id]);
  if (!chat) throw new HttpError(404, 'Chat not found');
  return chat;
}

router.get('/status', asyncHandler(async (req, res) => {
  const s = await getSettings();
  res.json({ configured: Boolean((s.anthropic_api_key || process.env.ANTHROPIC_API_KEY || '').trim()) });
}));

// What the assistant knows: per-source counts + the exact knowledge text it reads
router.get('/knowledge', asyncHandler(async (req, res) => {
  const count = async (sql) => (await query(sql))[0].c;
  const sources = [
    { key: 'ai_knowledge', label: 'Custom knowledge notes', count: await count("SELECT COUNT(*) c FROM ai_knowledge WHERE status = 'active'"), link: '#notes' },
    { key: 'billing_items', label: 'Items catalogue (rates & GST)', count: await count("SELECT COUNT(*) c FROM billing_items WHERE status = 'active'"), link: '/admin/billing-items' },
    { key: 'services', label: 'Services', count: await count("SELECT COUNT(*) c FROM services WHERE status = 'active'"), link: '/admin/cms/services', admin: true },
    { key: 'products', label: 'Products', count: await count("SELECT COUNT(*) c FROM products WHERE status = 'active'"), link: '/admin/cms/products', admin: true },
    { key: 'pricing_plans', label: 'Pricing plans', count: await count("SELECT COUNT(*) c FROM pricing_plans WHERE status = 'active'"), link: '/admin/cms/pricing_plans', admin: true },
    { key: 'faqs', label: 'FAQs', count: await count("SELECT COUNT(*) c FROM faqs WHERE status = 'active'"), link: '/admin/cms/faqs', admin: true },
    { key: 'portfolio', label: 'Portfolio projects', count: await count("SELECT COUNT(*) c FROM portfolio WHERE status = 'active'"), link: '/admin/cms/portfolio', admin: true },
    { key: 'blog_posts', label: 'Blog posts', count: await count("SELECT COUNT(*) c FROM blog_posts WHERE status = 'published'"), link: '/admin/cms/blog_posts', admin: true },
    { key: 'pages', label: 'Website pages', count: await count("SELECT COUNT(*) c FROM pages WHERE status = 'active'"), link: '/admin/cms/pages', admin: true },
    { key: 'clients', label: 'Clients (live lookup)', count: await count('SELECT COUNT(*) c FROM clients'), link: '/admin/clients' },
    { key: 'quotations', label: 'Quotations (live lookup)', count: await count('SELECT COUNT(*) c FROM quotations'), link: '/admin/quotations' },
    { key: 'invoices', label: 'Invoices & payments (live lookup)', count: await count('SELECT COUNT(*) c FROM invoices'), link: '/admin/invoices' },
    { key: 'enquiries', label: 'Leads / enquiries (live lookup)', count: await count('SELECT COUNT(*) c FROM enquiries'), link: '/admin/enquiries' },
  ];
  res.json({ sources, text: await buildKnowledge() });
}));

router.get('/chats', asyncHandler(async (req, res) => {
  res.json(await query('SELECT id, title, updated_at FROM ai_chats WHERE user_id = ? ORDER BY updated_at DESC, id DESC LIMIT 100', [req.user.id]));
}));

router.get('/chats/:id', asyncHandler(async (req, res) => {
  const chat = await ownChat(req.params.id, req.user);
  res.json({ id: chat.id, title: chat.title, display: parse(chat.display, []) });
}));

router.delete('/chats/:id', asyncHandler(async (req, res) => {
  await ownChat(req.params.id, req.user);
  await query('DELETE FROM ai_chats WHERE id = ?', [req.params.id]);
  res.json({ message: 'Chat deleted' });
}));

// in-flight guard: one turn per chat at a time
const busy = new Set();

router.post('/chat', asyncHandler(async (req, res) => {
  const text = String(req.body.message || '').trim();
  if (!text) throw new HttpError(400, 'Type a message');
  if (text.length > 8000) throw new HttpError(400, 'Message is too long');

  let chat = req.body.chat_id ? await ownChat(req.body.chat_id, req.user) : null;
  const key = chat ? `c${chat.id}` : null;
  if (key && busy.has(key)) throw new HttpError(409, 'Still working on the previous message');
  if (key) busy.add(key);
  try {
    const messages = parse(chat?.messages, []);
    const display = parse(chat?.display, []);
    const { text: reply, actions } = await chatTurn(messages, text, req.user);
    const now = new Date().toISOString();
    display.push({ role: 'user', text, at: now }, { role: 'assistant', text: reply, actions, at: now });
    if (chat) {
      await query('UPDATE ai_chats SET messages = ?, display = ? WHERE id = ?', [JSON.stringify(messages), JSON.stringify(display), chat.id]);
    } else {
      const title = text.replace(/\s+/g, ' ').slice(0, 80);
      const r = await query('INSERT INTO ai_chats SET ?', [{ user_id: req.user.id, title, messages: JSON.stringify(messages), display: JSON.stringify(display) }]);
      chat = { id: r.insertId, title };
    }
    res.json({ chat_id: chat.id, title: chat.title, reply: display[display.length - 1] });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    const status = e && e.status;
    console.error('AI chat error:', status, e.message);
    if (status === 401) throw new HttpError(400, 'The Anthropic API key is invalid. Update it in Settings › Integrations › AI Assistant.');
    if (status === 429) throw new HttpError(429, 'AI is busy (rate limit). Please try again in a minute.');
    throw new HttpError(502, `AI request failed: ${e.message}`);
  } finally {
    if (key) busy.delete(key);
  }
}));

module.exports = router;
