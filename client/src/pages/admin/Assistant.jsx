import { Fragment, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Sparkles, Send, Plus, Trash2, FileSpreadsheet, Receipt, Building2, FileDown, ExternalLink, MessageSquare, Settings, BookOpen } from 'lucide-react';
import api, { errMsg, openPdf } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { PageHeader, Spinner, useConfirm } from '../../components/ui';
import ResourcePage from '../../components/admin/ResourcePage';
import { cn } from '../../lib/utils';

/* ------------------------------------------------------------------ tiny, safe markdown renderer */
function inline(text) {
  const out = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*|_[^_\s][^_]*_|\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0;
  let m;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith('**')) out.push(<strong key={k++}>{t.slice(2, -2)}</strong>);
    else if (t.startsWith('`')) out.push(<code key={k++} className="rounded bg-slate-100 px-1 py-0.5 text-[0.85em]">{t.slice(1, -1)}</code>);
    else if (t.startsWith('[')) {
      const [, label, href] = t.match(/\[([^\]]+)\]\(([^)]+)\)/);
      out.push(href.startsWith('/') ? <Link key={k++} to={href} className="text-brand-600 underline">{label}</Link> : /^https?:/.test(href) ? <a key={k++} href={href} target="_blank" rel="noreferrer" className="text-brand-600 underline">{label}</a> : label);
    } else out.push(<em key={k++}>{t.slice(1, -1)}</em>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const cells = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

export function Markdown({ text = '' }) {
  const lines = text.split('\n');
  const blocks = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const buf = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i += 1;
      blocks.push(<pre key={i} className="overflow-x-auto rounded-xl bg-slate-900 p-3 text-xs text-slate-100">{buf.join('\n')}</pre>);
    } else if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(cells(lines[i++]));
      blocks.push(
        <div key={i} className="overflow-x-auto">
          <table className="my-1 w-full text-left text-xs">
            <thead><tr>{head.map((h, j) => <th key={j} className="border-b border-slate-200 px-2 py-1.5 font-semibold text-slate-600">{inline(h)}</th>)}</tr></thead>
            <tbody>{rows.map((r, ri) => <tr key={ri} className="border-b border-slate-100 last:border-0">{r.map((c, j) => <td key={j} className="px-2 py-1.5 align-top">{inline(c)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
    } else if (/^\s*([-*•]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items = [];
      while (i < lines.length && /^\s*([-*•]|\d+[.)])\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*•]|\d+[.)])\s+/, ''));
      const L = ordered ? 'ol' : 'ul';
      blocks.push(<L key={i} className={cn('space-y-0.5 pl-5', ordered ? 'list-decimal' : 'list-disc')}>{items.map((t, j) => <li key={j}>{inline(t)}</li>)}</L>);
    } else if (/^#{1,6}\s/.test(line)) {
      blocks.push(<p key={i} className="font-semibold text-navy-900">{inline(line.replace(/^#+\s/, ''))}</p>);
      i += 1;
    } else if (!line.trim()) {
      i += 1;
    } else {
      const buf = [];
      while (i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|\s*\||\s*([-*•]|\d+[.)])\s+)/.test(lines[i])) buf.push(lines[i++]);
      if (!buf.length) buf.push(lines[i++]);
      blocks.push(<p key={i}>{buf.map((b, j) => <Fragment key={j}>{j > 0 && <br />}{inline(b)}</Fragment>)}</p>);
    }
  }
  return <div className="space-y-2 text-sm leading-relaxed">{blocks}</div>;
}

/* ------------------------------------------------------------------ action cards */
const KIND = {
  quotation: { icon: FileSpreadsheet, tone: 'bg-amber-50 text-amber-700', label: 'Quotation created' },
  invoice: { icon: Receipt, tone: 'bg-emerald-50 text-emerald-700', label: 'Invoice created' },
  client: { icon: Building2, tone: 'bg-brand-50 text-brand-700', label: 'Client added' },
};

function ActionCard({ a }) {
  const k = KIND[a.kind] || KIND.client;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-3">
      <span className={cn('rounded-lg p-2', k.tone)}><k.icon className="h-5 w-5" /></span>
      <div className="min-w-0 flex-1">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{k.label}</p>
        <p className="truncate font-medium text-navy-900">{a.title}</p>
        {a.subtitle && <p className="truncate text-xs text-slate-500">{a.subtitle}</p>}
      </div>
      <div className="flex gap-1">
        {a.pdf && <button className="btn-ghost btn-sm" onClick={() => openPdf(a.pdf, a.id)}><FileDown className="h-4 w-4" /> PDF</button>}
        <Link to={a.link} className="btn-ghost btn-sm"><ExternalLink className="h-4 w-4" /> Open</Link>
      </div>
    </div>
  );
}

const SUGGESTIONS = [
  'Create a quotation for a 5-page business website with 1 year hosting and domain',
  'Show me unpaid and overdue invoices',
  'Give me this month’s billing summary',
  'What services and products do we offer?',
];

/* ------------------------------------------------------------------ chat page */
export function Assistant() {
  const { user } = useAuth();
  const [chats, setChats] = useState([]);
  const [chatId, setChatId] = useState(null);
  const [display, setDisplay] = useState([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [loadingChat, setLoadingChat] = useState(false);
  const [configured, setConfigured] = useState(true);
  const endRef = useRef(null);
  const inputRef = useRef(null);
  const confirm = useConfirm();

  const loadChats = () => api.get('/ai/chats').then(({ data }) => setChats(data)).catch(() => {});
  useEffect(() => {
    loadChats();
    api.get('/ai/status').then(({ data }) => setConfigured(data.configured)).catch(() => {});
  }, []);
  useEffect(() => endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }), [display, sending]);

  const openChat = async (id) => {
    setChatId(id);
    setLoadingChat(true);
    try {
      const { data } = await api.get(`/ai/chats/${id}`);
      setDisplay(data.display || []);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setLoadingChat(false);
    }
  };

  const newChat = () => { setChatId(null); setDisplay([]); setInput(''); inputRef.current?.focus(); };

  const removeChat = async (c) => {
    if (!(await confirm({ title: 'Delete chat?', text: `“${c.title}” will be removed. Documents it created are kept.` }))) return;
    await api.delete(`/ai/chats/${c.id}`).catch((e) => toast.error(errMsg(e)));
    if (c.id === chatId) newChat();
    loadChats();
  };

  const send = async (text = input) => {
    const msg = text.trim();
    if (!msg || sending) return;
    setInput('');
    setDisplay((d) => [...d, { role: 'user', text: msg }]);
    setSending(true);
    try {
      const { data } = await api.post('/ai/chat', { chat_id: chatId, message: msg }, { timeout: 10 * 60 * 1000 });
      setDisplay((d) => [...d, data.reply]);
      if (!chatId) setChatId(data.chat_id);
      loadChats();
      if (data.reply.actions?.length) data.reply.actions.forEach((a) => toast.success(`${KIND[a.kind]?.label || 'Done'}: ${a.title}`));
    } catch (e) {
      setDisplay((d) => d.slice(0, -1));
      setInput(msg);
      toast.error(errMsg(e));
    } finally {
      setSending(false);
      inputRef.current?.focus();
    }
  };

  return (
    <div>
      <PageHeader
        title="AI Assistant"
        subtitle="Ask anything about the company, clients and billing – or ask it to create clients, quotations and invoices"
        icon={Sparkles}
        actions={<Link to="/admin/ai-knowledge" className="btn-outline btn-sm"><BookOpen className="h-4 w-4" /> Knowledge base</Link>}
      />
      {!configured && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
          <Settings className="h-5 w-5" />
          <span className="flex-1">The AI assistant needs an Anthropic API key before it can answer.</span>
          {user.role === 'admin' ? <Link to="/admin/settings?tab=integrations" className="btn-primary btn-sm">Add API key</Link> : <span>Ask an admin to add it in Settings.</span>}
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
        <aside className="card hidden max-h-[calc(100vh-220px)] flex-col overflow-hidden lg:flex">
          <div className="border-b border-slate-100 p-3"><button className="btn-primary btn-sm w-full" onClick={newChat}><Plus className="h-4 w-4" /> New chat</button></div>
          <div className="flex-1 overflow-y-auto p-2">
            {!chats.length && <p className="p-3 text-xs text-slate-400">No chats yet.</p>}
            {chats.map((c) => (
              <div key={c.id} className={cn('group flex items-center gap-2 rounded-xl px-3 py-2 text-sm', c.id === chatId ? 'bg-brand-50 text-brand-700' : 'text-slate-600 hover:bg-slate-50')}>
                <MessageSquare className="h-4 w-4 shrink-0 opacity-60" />
                <button className="min-w-0 flex-1 truncate text-left" onClick={() => openChat(c.id)} title={c.title}>{c.title || 'Chat'}</button>
                <button className="hidden rounded p-1 text-slate-400 hover:text-red-600 group-hover:block" onClick={() => removeChat(c)} title="Delete"><Trash2 className="h-3.5 w-3.5" /></button>
              </div>
            ))}
          </div>
        </aside>

        <section className="card flex h-[calc(100vh-220px)] min-h-[480px] flex-col overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2 lg:hidden">
            <select className="input max-w-[70%] py-1.5" value={chatId || ''} onChange={(e) => (e.target.value ? openChat(Number(e.target.value)) : newChat())}>
              <option value="">New chat</option>
              {chats.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
            <button className="btn-ghost btn-sm" onClick={newChat}><Plus className="h-4 w-4" /> New</button>
          </div>
          <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-6">
            {loadingChat && <div className="flex justify-center py-10"><Spinner /></div>}
            {!loadingChat && !display.length && (
              <div className="mx-auto max-w-xl py-8 text-center">
                <span className="inline-flex rounded-2xl bg-brand-50 p-3 text-brand-600"><Sparkles className="h-7 w-7" /></span>
                <h3 className="mt-3 text-lg font-semibold text-navy-900">How can I help, {user.name?.split(' ')[0]}?</h3>
                <p className="mt-1 text-sm text-slate-500">I know your services, products, price list, clients, quotations and invoices.</p>
                <div className="mt-5 grid gap-2 sm:grid-cols-2">
                  {SUGGESTIONS.map((s) => <button key={s} className="rounded-xl border border-slate-200 p-3 text-left text-sm text-slate-600 transition hover:border-brand-300 hover:bg-brand-50/50" onClick={() => send(s)}>{s}</button>)}
                </div>
              </div>
            )}
            {display.map((m, i) => (
              <div key={i} className={cn('flex', m.role === 'user' ? 'justify-end' : 'justify-start')}>
                {m.role === 'user' ? (
                  <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-brand-600 px-4 py-2.5 text-sm text-white">{m.text}</div>
                ) : (
                  <div className="w-full max-w-[92%] space-y-2">
                    {m.text && <div className="rounded-2xl rounded-bl-md bg-slate-50 px-4 py-3 text-slate-700"><Markdown text={m.text} /></div>}
                    {m.actions?.map((a, j) => <ActionCard key={j} a={a} />)}
                  </div>
                )}
              </div>
            ))}
            {sending && (
              <div className="flex items-center gap-2 text-sm text-slate-500"><Spinner className="h-4 w-4" /> Thinking… (creating documents can take a little while)</div>
            )}
            <div ref={endRef} />
          </div>
          <form className="flex items-end gap-2 border-t border-slate-100 p-3" onSubmit={(e) => { e.preventDefault(); send(); }}>
            <textarea
              ref={inputRef}
              className="input max-h-40 min-h-[44px] flex-1 resize-none"
              rows={1}
              placeholder="e.g. Make an invoice for Asp Utility for 1 year hosting at ₹3,500"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
              disabled={sending}
            />
            <button className="btn-primary h-[44px]" disabled={sending || !input.trim()}><Send className="h-4 w-4" /></button>
          </form>
        </section>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ knowledge base */
function KnowledgeOverview() {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [showText, setShowText] = useState(false);
  const load = () => api.get('/ai/knowledge').then(({ data: d }) => setData(d)).catch((e) => toast.error(errMsg(e)));
  useEffect(() => { load(); }, []);

  return (
    <div className="mb-8">
      <PageHeader
        title="AI Knowledge Base"
        subtitle="Everything the AI assistant knows and uses when answering or creating documents"
        icon={BookOpen}
        actions={<Link to="/admin/ai" className="btn-primary"><Sparkles className="h-4 w-4" /> Open AI Chat</Link>}
      />
      {!data ? (
        <div className="flex justify-center py-10"><Spinner /></div>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {(data.sources || []).map((s) => {
              const canOpen = !s.admin || user.role === 'admin';
              const body = (
                <>
                  <p className="text-2xl font-bold text-navy-900">{s.count}</p>
                  <p className="text-sm text-slate-500">{s.label}</p>
                </>
              );
              const cls = 'card block p-4 transition';
              if (!canOpen) return <div key={s.key} className={cls}>{body}</div>;
              if (!s.link) return <div key={s.key} className={cls}>{body}</div>;
              return s.link.startsWith('#')
                ? <a key={s.key} href={s.link} className={cn(cls, 'hover:border-brand-300')}>{body}</a>
                : <Link key={s.key} to={s.link} className={cn(cls, 'hover:border-brand-300')}>{body}</Link>;
            })}
          </div>
          <p className="mt-3 text-xs text-slate-500">
            Company details come from Settings. To change what the AI knows, edit the source (services, catalogue, FAQs…) or add a custom note below – changes apply to the next message.
          </p>
          <div className="card mt-4">
            <button className="flex w-full items-center justify-between px-5 py-3 text-left text-sm font-medium text-navy-900" onClick={() => setShowText((v) => !v)}>
              <span>Preview the knowledge the AI reads ({Math.round((data.text || '').length / 1000)}k characters)</span>
              <span className="text-brand-600">{showText ? 'Hide' : 'Show'}</span>
            </button>
            {showText && <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap border-t border-slate-100 px-5 py-4 text-xs leading-relaxed text-slate-700">{data.text}</pre>}
          </div>
        </>
      )}
    </div>
  );
}

export function AiKnowledge() {
  return (
    <div>
      <KnowledgeOverview />
      <div id="notes" className="scroll-mt-20">
        <ResourcePage
          resource="ai_knowledge"
          title="Custom knowledge notes"
          subtitle="Pricing rules, packages, policies and anything else the AI should follow"
          columns={[
            { key: 'title', label: 'Title', render: (r) => <div><p className="font-medium text-navy-900">{r.title}</p><p className="max-w-xl truncate text-xs text-slate-500">{r.content}</p></div> },
            { key: 'category', label: 'Category' },
            { key: 'sort_order', label: 'Order' },
            { key: 'status', label: 'Status' },
          ]}
          fields={[
            { name: 'title', label: 'Title', required: true, placeholder: 'e.g. Website pricing rules' },
            { name: 'category', label: 'Category', placeholder: 'Pricing, Policy, Process…' },
            { name: 'content', label: 'Content', type: 'textarea', rows: 10, span: 2, required: true, placeholder: 'e.g. Static website: ₹8,000 for up to 5 pages, ₹1,000 per extra page. Always add 1 year hosting (₹3,000) and .com domain (₹999) unless the client has their own.' },
            { name: 'sort_order', label: 'Sort order', type: 'number' },
            { name: 'status', label: 'Status', type: 'select', options: ['active', 'inactive'], noEmpty: true },
          ]}
          defaults={{ status: 'active', sort_order: 0 }}
          createLabel="Add note"
        />
      </div>
    </div>
  );
}
