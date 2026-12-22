/**
 * AI business assistant (Claude).
 *
 * Knows the whole company knowledge base (company profile, services, products, pricing,
 * FAQs, items catalogue, admin-written knowledge notes) and can look up / create clients,
 * quotations and invoices through tools that reuse the normal billing logic.
 */
const Anthropic = require('@anthropic-ai/sdk');
const { query, one } = require('../config/db');
const { getSettings, PRIVATE_KEYS } = require('../utils/settings');
const { toDateStr, formatMoney, round2 } = require('../utils/helpers');
const { HttpError } = require('../middleware/error');
const { loadInvoice, loadQuotation } = require('./documents');

const MODEL = 'claude-opus-5-5';
const MAX_TOOL_ROUNDS = 15;

// ------------------------------------------------------------------ client
let cachedClient = null;
let cachedKey = null;
async function getClient() {
  const s = await getSettings();
  const key = (s.anthropic_api_key || process.env.ANTHROPIC_API_KEY || '').trim();
  if (!key) throw new HttpError(400, 'AI assistant is not set up yet. An admin must add the Anthropic API key in Settings › Integrations › AI Assistant.');
  if (!cachedClient || cachedKey !== key) {
    cachedClient = new Anthropic({ apiKey: key });
    cachedKey = key;
  }
  return cachedClient;
}

// ------------------------------------------------------------------ knowledge base
const strip = (html = '') => String(html || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const clip = (s, n) => (s && s.length > n ? `${s.slice(0, n)}…` : s || '');
const lines = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean);

const SKIP_SETTING = /^(smtp_|sms_|twilio_|whatsapp_|fcm_|vapid_|msg_|map_embed|meta_|hero_|logo|favicon|primary_color|office_ip|notify_|campaign_|anthropic_|bank_|upi_)/;

async function buildKnowledge() {
  const s = await getSettings();
  const company = Object.entries(s)
    .filter(([k, v]) => v && !PRIVATE_KEYS.includes(k) && !SKIP_SETTING.test(k) && String(v).length < 2000)
    .map(([k, v]) => `${k}: ${strip(v)}`)
    .join('\n');

  const [services, products, plans, faqs, items, notes, pages] = await Promise.all([
    query("SELECT title, short_description, features, starting_price FROM services WHERE status = 'active' ORDER BY sort_order, id"),
    query("SELECT name, tagline, stage, short_description, features, audience, website_url FROM products WHERE status = 'active' ORDER BY sort_order, id"),
    query("SELECT name, price, period, description, features FROM pricing_plans WHERE status = 'active' ORDER BY sort_order, id"),
    query("SELECT question, answer, category FROM faqs WHERE status = 'active' ORDER BY sort_order, id"),
    query("SELECT id, name, description, hsn_sac, unit, rate, tax_rate FROM billing_items WHERE status = 'active' ORDER BY name"),
    query("SELECT title, category, content FROM ai_knowledge WHERE status = 'active' ORDER BY sort_order, id"),
    query("SELECT title, slug FROM pages WHERE status = 'active' ORDER BY id"),
  ]);

  const sec = [];
  sec.push(`## Company profile & settings\n${company}`);
  if (notes.length) sec.push(`## Internal knowledge notes (written by the admin – follow these)\n${notes.map((n) => `### ${n.title}${n.category ? ` [${n.category}]` : ''}\n${n.content}`).join('\n\n')}`);
  if (items.length) {
    sec.push(
      `## Items catalogue (use these rates, HSN/SAC codes and GST % when billing)\n${items
        .map((i) => `- [item ${i.id}] ${i.name} | rate ₹${formatMoney(i.rate)} per ${i.unit || 'Nos'} | GST ${Number(i.tax_rate)}% | HSN/SAC ${i.hsn_sac || '-'}${i.description ? ` | ${clip(strip(i.description), 200)}` : ''}`)
        .join('\n')}`
    );
  }
  if (services.length) sec.push(`## Services offered\n${services.map((x) => `- ${x.title}${x.starting_price ? ` (starting ${x.starting_price})` : ''}: ${clip(strip(x.short_description), 300)}${x.features ? `\n  Features: ${lines(x.features).join('; ')}` : ''}`).join('\n')}`);
  if (products.length) sec.push(`## Own software products\n${products.map((x) => `- ${x.name} [${x.stage}]${x.tagline ? ` – ${x.tagline}` : ''}: ${clip(strip(x.short_description), 300)}${x.audience ? ` | For: ${x.audience}` : ''}${x.features ? `\n  Features: ${lines(x.features).join('; ')}` : ''}`).join('\n')}`);
  if (plans.length) sec.push(`## Website pricing plans\n${plans.map((x) => `- ${x.name}: ${x.price || ''} ${x.period || ''} – ${x.description || ''}${x.features ? ` | ${lines(x.features).join('; ')}` : ''}`).join('\n')}`);
  if (faqs.length) sec.push(`## FAQs\n${faqs.map((f) => `Q: ${f.question}\nA: ${strip(f.answer)}`).join('\n')}`);
  if (pages.length) sec.push(`## Website pages (full text via search_knowledge)\n${pages.map((p) => `- ${p.title} (/${p.slug})`).join('\n')}`);
  return sec.join('\n\n');
}

const INSTRUCTIONS = `You are the in-house AI assistant inside the admin panel of an Indian IT company (details below). You help staff with questions about the company, its services, products, pricing, clients and billing, and you create clients, quotations and invoices when asked.

How to work:
- Answer from the knowledge base below and from the tools. Look data up with tools instead of guessing; never invent clients, prices, numbers or document numbers.
- Amounts are in Indian Rupees (₹). Use Indian number formatting.
- When asked to create a quotation or invoice:
  1. Find the client with search_clients. If several match, ask which one. If none matches and the user gave enough details, create the client with create_client (name is required; ask for phone/email if missing only when the user seems to have them).
  2. Build line items. Prefer items from the catalogue (use its rate, unit, HSN/SAC and GST %) unless the user gives a different price. For services not in the catalogue use the price the user gives; if no price is given and none is in the knowledge base, ask rather than invent one. Default GST is 18% with SAC 998314 for IT/software services unless the catalogue or user says otherwise.
  3. Create the document straight away when the user has asked for it and the details are clear – do not ask for confirmation of obvious defaults (dates, terms, numbering are automatic).
  4. After creating, report the document number, client, line items and total, and mention it can be reviewed/edited from the link.
- Invoices you create are saved as "draft" unless the user says to issue/finalise them (status "unpaid").
- Quotations can be converted to invoices with convert_quotation_to_invoice when asked.
- Keep replies short and clear. Use markdown tables for line items or lists of records. Don't expose internal ids unless useful.
- You cannot delete or change payments; for those, direct the user to the relevant page.`;

// ------------------------------------------------------------------ tools
const ITEM_SCHEMA = {
  type: 'object',
  properties: {
    description: { type: 'string', description: 'Line item description' },
    quantity: { type: 'number' },
    rate: { type: 'number', description: 'Unit price in ₹, before GST' },
    tax_rate: { type: 'number', description: 'GST %, e.g. 18' },
    unit: { type: 'string' },
    hsn_sac: { type: 'string' },
  },
  required: ['description', 'quantity', 'rate', 'tax_rate'],
};
const DOC_PROPS = {
  client_id: { type: 'integer' },
  subject: { type: 'string', description: 'Short title, e.g. "Website development"' },
  items: { type: 'array', items: ITEM_SCHEMA, minItems: 1 },
  discount: { type: 'number', description: 'Flat discount in ₹ before tax (optional)' },
  notes: { type: 'string', description: 'Optional notes printed on the document' },
};

const TOOLS = [
  {
    name: 'search_clients',
    description: 'Search clients by name, contact person, phone, email or city. Returns up to 20 matches with billed and outstanding totals. Empty query lists recent clients.',
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
  {
    name: 'get_client',
    description: 'Full details of one client, with recent quotations, invoices and servers/domains.',
    input_schema: { type: 'object', properties: { client_id: { type: 'integer' } }, required: ['client_id'] },
  },
  {
    name: 'create_client',
    description: 'Create a new client. Only call after search_clients confirms the client does not already exist.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Business or person name' },
        contact_person: { type: 'string' }, email: { type: 'string' }, phone: { type: 'string' }, whatsapp: { type: 'string' },
        gstin: { type: 'string' }, address: { type: 'string' }, city: { type: 'string' }, state: { type: 'string' }, pincode: { type: 'string' },
        website: { type: 'string' }, notes: { type: 'string' },
      },
      required: ['name'],
    },
  },
  {
    name: 'search_catalogue',
    description: 'Search the saved items catalogue (products/services with rate, HSN/SAC, GST).',
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
  {
    name: 'search_knowledge',
    description: 'Full-text search of website content: services, products, portfolio projects, blog posts, pages, FAQs and internal knowledge notes. Use for detailed descriptions not in the summary.',
    input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
  {
    name: 'list_quotations',
    description: 'List quotations, newest first. Filters are optional.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Matches quote number, client name or subject' },
        status: { type: 'string', enum: ['draft', 'sent', 'accepted', 'rejected', 'converted'] },
        client_id: { type: 'integer' }, limit: { type: 'integer' },
      },
    },
  },
  {
    name: 'list_invoices',
    description: 'List invoices, newest first, with a summary of total, paid and due. Filters are optional; dates are YYYY-MM-DD.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Matches invoice number, client name or subject' },
        status: { type: 'string', enum: ['draft', 'unpaid', 'partial', 'paid', 'overdue', 'cancelled'] },
        client_id: { type: 'integer' }, from: { type: 'string' }, to: { type: 'string' }, limit: { type: 'integer' },
      },
    },
  },
  {
    name: 'get_document',
    description: 'Full details (line items, payments) of one quotation or invoice.',
    input_schema: { type: 'object', properties: { type: { type: 'string', enum: ['quotation', 'invoice'] }, id: { type: 'integer' } }, required: ['type', 'id'] },
  },
  {
    name: 'create_quotation',
    description: 'Create a quotation for a client. Number, terms and dates are filled automatically.',
    input_schema: {
      type: 'object',
      properties: { ...DOC_PROPS, quote_date: { type: 'string', description: 'YYYY-MM-DD, default today' }, valid_until: { type: 'string', description: 'YYYY-MM-DD, default today + 30 days' } },
      required: ['client_id', 'subject', 'items'],
    },
  },
  {
    name: 'create_invoice',
    description: 'Create a tax invoice for a client. Number, terms and dates are filled automatically.',
    input_schema: {
      type: 'object',
      properties: {
        ...DOC_PROPS,
        invoice_date: { type: 'string', description: 'YYYY-MM-DD, default today' },
        due_date: { type: 'string', description: 'YYYY-MM-DD, default from settings' },
        status: { type: 'string', enum: ['draft', 'unpaid'], description: 'draft (default) or unpaid to issue it' },
      },
      required: ['client_id', 'subject', 'items'],
    },
  },
  {
    name: 'convert_quotation_to_invoice',
    description: 'Convert an existing quotation into an unpaid invoice with the same items.',
    input_schema: { type: 'object', properties: { quotation_id: { type: 'integer' } }, required: ['quotation_id'] },
  },
  {
    name: 'business_summary',
    description: 'Billing overview: invoiced and received this month and financial year, total outstanding, top clients with dues, servers/domains expiring in the next 30 days, new enquiries.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'list_enquiries',
    description: 'Recent leads / enquiries from the website.',
    input_schema: { type: 'object', properties: { query: { type: 'string' }, status: { type: 'string', enum: ['new', 'contacted', 'qualified', 'converted', 'closed'] }, limit: { type: 'integer' } } },
  },
];

const lim = (n, d = 20, max = 50) => Math.min(Math.max(Number(n) || d, 1), max);
const like = (q) => `%${String(q || '').trim()}%`;
const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return toDateStr(d); };
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

function docSummary(doc, type) {
  return {
    type,
    id: doc.id,
    number: type === 'invoice' ? doc.invoice_no : doc.quote_no,
    status: doc.status,
    client: doc.client && { id: doc.client.id, name: doc.client.name },
    subject: doc.subject,
    date: type === 'invoice' ? doc.invoice_date : doc.quote_date,
    due_or_valid: type === 'invoice' ? doc.due_date : doc.valid_until,
    items: doc.items.map((i) => ({ description: i.description, quantity: i.quantity, unit: i.unit, rate: i.rate, tax_rate: i.tax_rate, amount: i.amount })),
    subtotal: doc.subtotal, discount: doc.discount, tax_total: doc.tax_total, total: doc.total,
    ...(type === 'invoice' ? { amount_paid: doc.amount_paid, payments: (doc.payments || []).map((p) => ({ date: p.payment_date, amount: p.amount, mode: p.mode })) } : {}),
    link: `/admin/${type === 'invoice' ? 'invoices' : 'quotations'}/${doc.id}`,
  };
}

function cleanItems(items) {
  if (!Array.isArray(items) || !items.length) throw new HttpError(400, 'At least one line item is required');
  return items.map((i) => ({
    description: String(i.description || '').trim(),
    quantity: Number(i.quantity) || 1,
    rate: round2(i.rate),
    tax_rate: Number(i.tax_rate) || 0,
    unit: i.unit || null,
    hsn_sac: i.hsn_sac || null,
  }));
}

async function requireClient(id) {
  const c = await one('SELECT id, name FROM clients WHERE id = ?', [id]);
  if (!c) throw new HttpError(404, `No client with id ${id}. Use search_clients first.`);
  return c;
}

/** Each handler returns { result, action? } – action is shown as a card in the chat */
const HANDLERS = {
  async search_clients({ query: q }) {
    const rows = await query(
      `SELECT c.id, c.name, c.contact_person, c.phone, c.email, c.city, c.gstin, c.status,
        (SELECT COALESCE(SUM(total),0) FROM invoices i WHERE i.client_id = c.id AND i.status <> 'cancelled') AS billed,
        (SELECT COALESCE(SUM(total - amount_paid),0) FROM invoices i WHERE i.client_id = c.id AND i.status IN ('unpaid','partial','overdue')) AS outstanding
       FROM clients c
       WHERE ? = '' OR c.name LIKE ? OR c.contact_person LIKE ? OR c.phone LIKE ? OR c.email LIKE ? OR c.city LIKE ?
       ORDER BY ${q ? 'c.name' : 'c.id DESC'} LIMIT 20`,
      [String(q || '').trim(), ...Array(5).fill(like(q))]
    );
    return { result: rows.length ? rows : 'No matching clients.' };
  },

  async get_client({ client_id }) {
    const c = await one('SELECT * FROM clients WHERE id = ?', [client_id]);
    if (!c) throw new HttpError(404, 'Client not found');
    const [quotations, invoices, servers] = await Promise.all([
      query('SELECT id, quote_no, quote_date, subject, total, status FROM quotations WHERE client_id = ? ORDER BY id DESC LIMIT 10', [client_id]),
      query('SELECT id, invoice_no, invoice_date, due_date, subject, total, amount_paid, status FROM invoices WHERE client_id = ? ORDER BY id DESC LIMIT 10', [client_id]),
      query('SELECT id, name, type, domain, plan, expiry_date, renewal_amount, billing_cycle, status FROM client_servers WHERE client_id = ? ORDER BY expiry_date', [client_id]),
    ]);
    return { result: { ...c, quotations, invoices, servers } };
  },

  async create_client(input, user) {
    const name = String(input.name || '').trim();
    if (!name) throw new HttpError(400, 'Client name is required');
    const dup = await one('SELECT id, name FROM clients WHERE name = ?', [name]);
    if (dup) return { result: { message: 'A client with this exact name already exists – use it instead of creating a new one.', client: dup } };
    const fields = ['contact_person', 'email', 'phone', 'whatsapp', 'gstin', 'address', 'city', 'state', 'pincode', 'website', 'notes'];
    const data = { name, status: 'active' };
    fields.forEach((f) => { if (input[f]) data[f] = String(input[f]).trim(); });
    const r = await query('INSERT INTO clients SET ?', [data]);
    const row = await one('SELECT * FROM clients WHERE id = ?', [r.insertId]);
    return {
      result: { message: 'Client created', client: row },
      action: { kind: 'client', id: row.id, title: row.name, subtitle: [row.phone, row.email, row.city].filter(Boolean).join(' · '), link: '/admin/clients' },
    };
  },

  async search_catalogue({ query: q }) {
    const rows = await query(
      "SELECT id, name, description, hsn_sac, unit, rate, tax_rate FROM billing_items WHERE status = 'active' AND (name LIKE ? OR description LIKE ? OR hsn_sac LIKE ?) ORDER BY name LIMIT 30",
      [like(q), like(q), like(q)]
    );
    return { result: rows.length ? rows : 'No matching catalogue items.' };
  },

  async search_knowledge({ query: q }) {
    const L = like(q);
    const [svc, prod, port, blog, pages, faqs, notes] = await Promise.all([
      query("SELECT title, starting_price, short_description, description, features FROM services WHERE status='active' AND (title LIKE ? OR short_description LIKE ? OR description LIKE ? OR features LIKE ?) LIMIT 5", [L, L, L, L]),
      query("SELECT name, tagline, description, features, website_url FROM products WHERE status='active' AND (name LIKE ? OR tagline LIKE ? OR description LIKE ? OR features LIKE ?) LIMIT 5", [L, L, L, L]),
      query("SELECT title, category, client_name, short_description, description, technologies, project_url, completed_on FROM portfolio WHERE status='active' AND (title LIKE ? OR client_name LIKE ? OR description LIKE ? OR technologies LIKE ? OR category LIKE ?) LIMIT 8", [L, L, L, L, L]),
      query("SELECT title, slug, excerpt, content, published_at FROM blog_posts WHERE status='published' AND (title LIKE ? OR content LIKE ? OR tags LIKE ?) LIMIT 4", [L, L, L]),
      query("SELECT title, slug, content FROM pages WHERE status='active' AND (title LIKE ? OR content LIKE ?) LIMIT 4", [L, L]),
      query("SELECT question, answer FROM faqs WHERE status='active' AND (question LIKE ? OR answer LIKE ?) LIMIT 8", [L, L]),
      query("SELECT title, category, content FROM ai_knowledge WHERE status='active' AND (title LIKE ? OR content LIKE ? OR category LIKE ?) LIMIT 8", [L, L, L]),
    ]);
    const t = (rows, keys) => rows.map((r) => { const o = { ...r }; keys.forEach((k) => (o[k] = clip(strip(o[k]), 3000))); return o; });
    const out = {
      services: t(svc, ['description']), products: t(prod, ['description']), portfolio: t(port, ['description']),
      blog_posts: t(blog, ['content']), pages: t(pages, ['content']), faqs: t(faqs, ['answer']), knowledge_notes: notes,
    };
    Object.keys(out).forEach((k) => !out[k].length && delete out[k]);
    return { result: Object.keys(out).length ? out : 'Nothing found. Try a shorter or different keyword.' };
  },

  async list_quotations({ query: q, status, client_id, limit }) {
    const where = []; const p = [];
    if (q) { where.push('(qt.quote_no LIKE ? OR c.name LIKE ? OR qt.subject LIKE ?)'); p.push(like(q), like(q), like(q)); }
    if (status) { where.push('qt.status = ?'); p.push(status); }
    if (client_id) { where.push('qt.client_id = ?'); p.push(client_id); }
    const rows = await query(
      `SELECT qt.id, qt.quote_no, qt.quote_date, qt.valid_until, qt.subject, qt.total, qt.status, c.name AS client_name
       FROM quotations qt JOIN clients c ON c.id = qt.client_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY qt.id DESC LIMIT ?`,
      [...p, lim(limit)]
    );
    return { result: rows.length ? rows : 'No quotations found.' };
  },

  async list_invoices({ query: q, status, client_id, from, to, limit }) {
    await query("UPDATE invoices SET status = 'overdue' WHERE status = 'unpaid' AND due_date < CURDATE()");
    const where = []; const p = [];
    if (q) { where.push('(i.invoice_no LIKE ? OR c.name LIKE ? OR i.subject LIKE ?)'); p.push(like(q), like(q), like(q)); }
    if (status) { where.push('i.status = ?'); p.push(status); }
    if (client_id) { where.push('i.client_id = ?'); p.push(client_id); }
    if (isDate(from)) { where.push('i.invoice_date >= ?'); p.push(from); }
    if (isDate(to)) { where.push('i.invoice_date <= ?'); p.push(to); }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [summary] = await query(`SELECT COUNT(*) count, COALESCE(SUM(i.total),0) total, COALESCE(SUM(i.amount_paid),0) paid FROM invoices i JOIN clients c ON c.id = i.client_id ${w}`, p);
    const rows = await query(
      `SELECT i.id, i.invoice_no, i.invoice_date, i.due_date, i.subject, i.total, i.amount_paid, i.status, c.name AS client_name
       FROM invoices i JOIN clients c ON c.id = i.client_id ${w} ORDER BY i.id DESC LIMIT ?`,
      [...p, lim(limit)]
    );
    return { result: { summary: { ...summary, due: round2(summary.total - summary.paid) }, invoices: rows } };
  },

  async get_document({ type, id }) {
    const doc = type === 'invoice' ? await loadInvoice(id) : await loadQuotation(id);
    return { result: docSummary(doc, type) };
  },

  async create_quotation(input, user) {
    const { saveQuotation } = require('../routes/billing');
    await requireClient(input.client_id);
    const body = {
      client_id: input.client_id,
      subject: input.subject,
      quote_date: isDate(input.quote_date) ? input.quote_date : toDateStr(),
      valid_until: isDate(input.valid_until) ? input.valid_until : addDays(30),
      items: cleanItems(input.items),
      discount: Number(input.discount) || 0,
      notes: input.notes || null,
      status: 'draft',
    };
    const id = await saveQuotation({ body, user });
    const doc = await loadQuotation(id);
    return {
      result: { message: 'Quotation created', ...docSummary(doc, 'quotation') },
      action: { kind: 'quotation', id, title: `Quotation ${doc.quote_no}`, subtitle: `${doc.client.name} · ₹${formatMoney(doc.total)}`, link: `/admin/quotations/${id}`, pdf: 'quotation' },
    };
  },

  async create_invoice(input, user) {
    const { saveInvoice } = require('../routes/billing');
    await requireClient(input.client_id);
    const s = await getSettings();
    const body = {
      client_id: input.client_id,
      subject: input.subject,
      invoice_date: isDate(input.invoice_date) ? input.invoice_date : toDateStr(),
      due_date: isDate(input.due_date) ? input.due_date : addDays(Number(s.invoice_due_days || 15)),
      items: cleanItems(input.items),
      discount: Number(input.discount) || 0,
      notes: input.notes || null,
      status: input.status === 'unpaid' ? 'unpaid' : 'draft',
    };
    const id = await saveInvoice({ body, user });
    const doc = await loadInvoice(id);
    return {
      result: { message: `Invoice created (${doc.status})`, ...docSummary(doc, 'invoice') },
      action: { kind: 'invoice', id, title: `Invoice ${doc.invoice_no}`, subtitle: `${doc.client.name} · ₹${formatMoney(doc.total)} · ${doc.status}`, link: `/admin/invoices/${id}`, pdf: 'invoice' },
    };
  },

  async convert_quotation_to_invoice({ quotation_id }, user) {
    const { convertQuotation } = require('../routes/billing');
    const id = await convertQuotation(quotation_id, user);
    const doc = await loadInvoice(id);
    return {
      result: { message: 'Quotation converted', ...docSummary(doc, 'invoice') },
      action: { kind: 'invoice', id, title: `Invoice ${doc.invoice_no}`, subtitle: `${doc.client.name} · ₹${formatMoney(doc.total)} · ${doc.status}`, link: `/admin/invoices/${id}`, pdf: 'invoice' },
    };
  },

  async business_summary() {
    const now = new Date();
    const monthStart = toDateStr(new Date(now.getFullYear(), now.getMonth(), 1));
    const fyStart = toDateStr(new Date(now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1, 3, 1));
    const [[month], [fy], [due], debtors, expiring, [enq], [quotes]] = await Promise.all([
      query("SELECT COALESCE(SUM(total),0) invoiced, COUNT(*) count FROM invoices WHERE invoice_date >= ? AND status NOT IN ('cancelled','draft')", [monthStart]),
      query("SELECT COALESCE(SUM(total),0) invoiced, (SELECT COALESCE(SUM(amount),0) FROM payments WHERE payment_date >= ?) received FROM invoices WHERE invoice_date >= ? AND status NOT IN ('cancelled','draft')", [fyStart, fyStart]),
      query("SELECT COALESCE(SUM(total - amount_paid),0) outstanding, SUM(status = 'overdue') overdue_count FROM invoices WHERE status IN ('unpaid','partial','overdue')"),
      query("SELECT c.id, c.name, SUM(i.total - i.amount_paid) due FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.status IN ('unpaid','partial','overdue') GROUP BY c.id ORDER BY due DESC LIMIT 10"),
      query("SELECT s.name, s.type, s.domain, s.expiry_date, s.renewal_amount, c.name client FROM client_servers s JOIN clients c ON c.id = s.client_id WHERE s.status = 'active' AND s.expiry_date <= DATE_ADD(CURDATE(), INTERVAL 30 DAY) ORDER BY s.expiry_date LIMIT 20"),
      query("SELECT COUNT(*) new_enquiries FROM enquiries WHERE status = 'new'"),
      query("SELECT COUNT(*) open_quotations, COALESCE(SUM(total),0) value FROM quotations WHERE status IN ('draft','sent')"),
    ]);
    const [{ received_month }] = await query('SELECT COALESCE(SUM(amount),0) received_month FROM payments WHERE payment_date >= ?', [monthStart]);
    return {
      result: {
        today: toDateStr(), this_month: { ...month, received: received_month }, financial_year: { from: fyStart, ...fy },
        outstanding: due, top_dues: debtors, expiring_in_30_days: expiring, ...enq, open_quotations: quotes,
      },
    };
  },

  async list_enquiries({ query: q, status, limit }) {
    const where = []; const p = [];
    if (q) { where.push('(name LIKE ? OR company LIKE ? OR service LIKE ? OR message LIKE ?)'); p.push(like(q), like(q), like(q), like(q)); }
    if (status) { where.push('status = ?'); p.push(status); }
    const rows = await query(
      `SELECT id, name, company, email, phone, service, budget, subject, LEFT(message, 500) message, status, created_at FROM enquiries ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`,
      [...p, lim(limit, 10)]
    );
    return { result: rows.length ? rows : 'No enquiries found.' };
  },
};

async function runTool(name, input, user) {
  const h = HANDLERS[name];
  if (!h) return { content: `Unknown tool ${name}`, isError: true };
  try {
    const { result, action } = await h(input || {}, user);
    return { content: typeof result === 'string' ? result : JSON.stringify(result), action };
  } catch (e) {
    return { content: `Error: ${e.message}`, isError: true };
  }
}

// ------------------------------------------------------------------ chat loop
/**
 * Runs one user turn. `messages` is the stored API history (mutated in place: the
 * new user message, assistant turns and tool results are appended unchanged, so
 * thinking blocks are replayed exactly as returned).
 * Returns { text, actions }.
 */
async function chatTurn(messages, userText, user) {
  const client = await getClient();
  const knowledge = await buildKnowledge();
  const system = [
    { type: 'text', text: INSTRUCTIONS },
    { type: 'text', text: `# Knowledge base\n\n${knowledge}`, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: `Today is ${toDateStr()} (Asia/Kolkata). You are talking to ${user.name} (role: ${user.role}).` },
  ];

  messages.push({ role: 'user', content: userText });
  const actions = [];
  const texts = [];

  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium' },
      system,
      tools: TOOLS,
      messages,
    });

    messages.push({ role: 'assistant', content: response.content });
    response.content.forEach((b) => b.type === 'text' && b.text.trim() && texts.push(b.text));

    if (response.stop_reason === 'refusal') {
      texts.push('_Sorry, I can’t help with that request._');
      break;
    }
    if (response.stop_reason === 'pause_turn') continue;
    if (response.stop_reason !== 'tool_use') {
      if (response.stop_reason === 'max_tokens') texts.push('_(Reply was cut short – ask me to continue.)_');
      break;
    }

    const toolUses = response.content.filter((b) => b.type === 'tool_use');
    const results = await Promise.all(toolUses.map((t) => runTool(t.name, t.input, user)));
    results.forEach((r) => r.action && actions.push(r.action));
    messages.push({
      role: 'user',
      content: toolUses.map((t, i) => ({ type: 'tool_result', tool_use_id: t.id, content: results[i].content, ...(results[i].isError ? { is_error: true } : {}) })),
    });
    if (round === MAX_TOOL_ROUNDS - 1) texts.push('_(Stopped after too many steps – please refine the request.)_');
  }

  return { text: texts.join('\n\n'), actions };
}

module.exports = { chatTurn, buildKnowledge, getClient, MODEL, TOOLS, HANDLERS };
