import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { MapPin, Search, Save, Contact, Plus, Mail, MessageCircle, Pencil, Trash2, ExternalLink, Pause, Play, Ban, Send, AlertTriangle, Smartphone } from 'lucide-react';
import api, { API_BASE, errMsg } from '../../lib/api';
import useFetch from '../../lib/useFetch';
import { cn, num, titleCase, waLink } from '../../lib/utils';
import { PageHeader, Field, Spinner, Modal, StatusBadge, EmptyState, Pagination, SearchInput, Switch, Tabs, useConfirm } from '../../components/ui';
import DataTable from '../../components/ui/DataTable';
import { MediaPicker } from './Social';

/* ====================================================================== direct message */
const digitsOf = (x) => {
  const d = String(x || '').replace(/\D/g, '').replace(/^0+/, '');
  return d.length === 10 ? `91${d}` : d;
};
// Google writes Indian mobiles as "098765 43210" and landlines as "0731 234 5678"; the digits alone can look the same
const isLandline = (x) => /^0\d+[ -]/.test(String(x || '')) && !/^0\d{5} \d{5}$/.test(x);
/** Mobile number in international digits, or '' (landlines cannot get SMS or WhatsApp) */
const mobile = (...phones) => {
  const landlines = phones.filter(isLandline).map(digitsOf);
  return phones.map(digitsOf).find((d) => !landlines.includes(d) && (d.startsWith('91') ? /^91[6-9]\d{9}$/ : /^\d{11,15}$/).test(d)) || '';
};
const host = (url) => String(url || '').replace(/^https?:\/\/(www\.)?/i, '').split(/[/?#]/)[0];
const CHANNELS = { email: { label: 'Email', icon: Mail }, whatsapp: { label: 'WhatsApp', icon: MessageCircle }, sms: { label: 'SMS', icon: Smartphone } };

/** people: [{ id (saved prospect, if any), name, email, mobile }] */
function DirectMessage({ channel, people, onClose, onSent }) {
  const { data: ready } = useFetch('/prospects/channels');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const email = channel === 'email';
  const list = people.filter((p) => (email ? p.email : p.mobile));
  const ids = list.map((p) => p.id).filter(Boolean);
  const canSend = channel !== 'whatsapp' && ready?.[channel] && ids.length > 0;
  const byHand = canSend ? list.filter((p) => !p.id) : list;
  const textFor = (p) => message.replace(/\{\{\s*company\s*\}\}/g, p.name);
  const send = async () => {
    setBusy(true);
    try {
      const { data } = await api.post('/prospects/message', { channel, ids, subject, message });
      toast.success(data.message, { duration: 7000 });
      onSent();
    } catch (e) {
      toast.error(errMsg(e), { duration: 8000 });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={`${CHANNELS[channel].label} to ${list.length === 1 ? list[0].name : `${num(list.length)} businesses`}`} footer={<><button className="btn-outline" onClick={onClose}>Close</button>{canSend && <button className="btn-primary" onClick={send} disabled={busy || !message.trim() || (email && !subject.trim())}>{busy ? <Spinner className="h-4 w-4 text-white" /> : <Send className="h-4 w-4" />} Send to {num(ids.length)}</button>}</>}>
      <div className="space-y-4">
        {list.length < people.length && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">{people.length - list.length} selected without {email ? 'an email address' : 'a mobile number'} will be left out.</p>}
        {ready && !email && channel === 'sms' && !ready.sms && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">No SMS provider is set up, so messages open in your own phone’s SMS app. To send from here, add one in <Link className="underline" to="/admin/settings">Settings › Integrations</Link>.</p>}
        {ready && email && !ready.email && <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">Email (SMTP) is not set up in <Link className="underline" to="/admin/settings">Settings › Integrations</Link>.</p>}
        {email && <Field label="Subject" required><input className="input" value={subject} maxLength={200} onChange={(e) => setSubject(e.target.value)} /></Field>}
        <Field label="Message" required hint={`Type {{company}} to insert the business name.${email ? ' Your header and an unsubscribe link are added.' : ''}${channel === 'sms' ? ` ${message.length} characters. In India, marketing SMS must match a DLT-approved template.` : ''}`}>
          <textarea className="input min-h-[150px]" value={message} onChange={(e) => setMessage(e.target.value)} />
        </Field>
        {!email && byHand.length > 0 && (
          <div>
            <p className="mb-2 text-sm text-slate-500">{channel === 'whatsapp' ? 'Opens each chat with your message filled in; press send in WhatsApp.' : canSend ? 'These numbers are only on Google Maps, so open them on this device.' : 'Opens each message filled in on this device.'}</p>
            <ul className="max-h-60 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200">
              {byHand.map((p) => (
                <li key={p.mobile + p.name} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <span>{p.name} <span className="text-slate-500">+{p.mobile}</span></span>
                  <a className={cn('btn-outline btn-sm shrink-0', !message.trim() && 'pointer-events-none opacity-50')} aria-disabled={!message.trim()} href={channel === 'whatsapp' ? waLink(p.mobile, textFor(p)) : `sms:+${p.mobile}?body=${encodeURIComponent(textFor(p))}`} {...(channel === 'whatsapp' ? { target: '_blank', rel: 'noreferrer' } : {})}>Open</a>
                </li>
              ))}
            </ul>
            {channel === 'whatsapp' && ids.length > 0 && <p className="mt-2 text-xs text-slate-500">For businesses that agreed to WhatsApp marketing, you can <Link className="text-brand-700 underline" to="/admin/whatsapp-campaigns" state={{ ids }}>send a template campaign</Link> instead.</p>}
          </div>
        )}
      </div>
    </Modal>
  );
}

/* ====================================================================== find businesses */
export function FindBusinesses() {
  const [what, setWhat] = useState('');
  const [where, setWhere] = useState('');
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState([]);
  const [state, setState] = useState({});
  const [saving, setSaving] = useState(false);
  const [manual, setManual] = useState(null);
  const [contacts, setContacts] = useState({});
  const [msg, setMsg] = useState(null);
  const run = useRef(0);
  useEffect(() => () => { run.current += 1; }, []);

  /** Reads the email and phone from each website, a few at a time, until another search starts */
  const lookUp = async (list, id) => {
    const queue = list.filter((p) => p.website && !p.prospect);
    const put = (p, v) => run.current === id && setContacts((c) => ({ ...c, [p.place_id]: v }));
    queue.forEach((p) => put(p, { busy: true }));
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let p = queue.shift(); p && run.current === id; p = queue.shift()) {
        try {
          put(p, (await api.post('/prospects/website-contacts', { website: p.website })).data);
        } catch (e) {
          put(p, { error: errMsg(e) });
        }
      }
    }));
  };

  const search = async (more) => {
    setBusy(true);
    try {
      const q = more ? res.q : [what.trim(), where.trim()].filter(Boolean).join(' in ');
      const { data } = await api.post('/prospects/search', { q, page_token: more ? res.next : undefined });
      setRes({ q, next: data.next, places: more ? [...res.places, ...data.places] : data.places });
      if (!more) { run.current += 1; setSel([]); setState({}); setContacts({}); }
      lookUp(data.places, run.current);
    } catch (e) {
      toast.error(errMsg(e), { duration: 8000 });
    } finally {
      setBusy(false);
    }
  };
  const places = res?.places || [];
  const prospectOf = (p) => state[p.place_id]?.prospect || p.prospect;
  const isSaved = (p) => !!prospectOf(p) || state[p.place_id]?.saved;
  const person = (p, prospect = prospectOf(p)) => {
    const c = prospect || contacts[p.place_id] || {};
    return { id: prospect?.id, name: p.name, email: c.email, mobile: mobile(c.whatsapp, c.phone, p.phone) };
  };
  /** Returns the saved prospects by place id, including those saved earlier */
  const save = async (list) => {
    setSaving(true);
    const out = Object.fromEntries(list.filter(prospectOf).map((p) => [p.place_id, prospectOf(p)]));
    const queue = list.filter((p) => p.website && !isSaved(p));
    const worker = async () => {
      for (let p = queue.shift(); p; p = queue.shift()) {
        const id = p.place_id;
        setState((s) => ({ ...s, [id]: { busy: true } }));
        try {
          const { data } = await api.post('/prospects/from-website', { place_id: id, website: p.website, category: what.trim() });
          if (data.prospect) out[id] = data.prospect;
          setState((s) => ({ ...s, [id]: data }));
        } catch (e) {
          setState((s) => ({ ...s, [id]: { saved: false, message: errMsg(e) } }));
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    setSaving(false);
    return out;
  };
  const selected = places.filter((p) => sel.includes(p.place_id));
  const unsaved = selected.filter((p) => !isSaved(p));
  const saveSelected = async () => {
    // without a website there is nothing to copy, so those stay selected for adding by hand or messaging
    const noSite = unsaved.filter((p) => !p.website);
    const out = await save(unsaved);
    setState((s) => ({ ...s, ...Object.fromEntries(noSite.map((p) => [p.place_id, { saved: false, message: 'No website, add the details yourself' }])) }));
    setSel(noSite.map((p) => p.place_id));
    const count = Object.keys(out).length;
    if (count || !noSite.length) toast.success(`${count} prospect(s) saved`);
    if (noSite.length) toast(`${noSite.length} without a website not saved. Use “Add as prospect” on each row to enter their details.`, { duration: 8000 });
  };
  /** Saves the website's contact details, or opens the form when there are none to save */
  const addOne = async (p) => {
    const c = contacts[p.place_id];
    if (p.website && !c?.error && (!c || c.busy || c.email || c.phone || c.whatsapp)) {
      const out = await save([p]);
      if (out[p.place_id]) return toast.success(`${p.name} added to prospects`);
    }
    return setManual({ place: p, value: { ...BLANK, category: what.trim(), place_id: p.place_id } });
  };
  /** Email and SMS are sent by the server to saved prospects, so those are saved first */
  const message = async (channel, list) => {
    const out = channel === 'whatsapp' ? {} : await save(list);
    const people = list.map((p) => {
      const saved = out[p.place_id] || prospectOf(p);
      const who = person(p, saved);
      // the server only knows saved numbers, not the one shown by Google
      return channel === 'sms' && ![saved?.whatsapp, saved?.phone].some((x) => x && digitsOf(x) === who.mobile) ? { ...who, id: undefined } : who;
    });
    if (!people.some((p) => (channel === 'email' ? p.email : p.mobile))) return toast.error(channel === 'email' ? 'No email address found' : 'No mobile number found');
    return setMsg({ channel, people });
  };

  return (
    <div>
      <PageHeader title="Find Businesses" subtitle="Search Google Maps, then save the contact details from each business's own website" icon={MapPin} actions={<Link to="/admin/prospects" className="btn-outline"><Contact className="h-4 w-4" /> Saved prospects</Link>} />
      <form className="card mb-5 grid gap-3 p-5 sm:grid-cols-[1fr_1fr_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); search(); }}>
        <Field label="Business type"><input className="input" value={what} onChange={(e) => setWhat(e.target.value)} placeholder="Dentists" required /></Field>
        <Field label="City or area"><input className="input" value={where} onChange={(e) => setWhere(e.target.value)} placeholder="Indore" /></Field>
        <button className="btn-primary" disabled={busy}>{busy ? <Spinner className="h-4 w-4 text-white" /> : <Search className="h-4 w-4" />} Search</button>
      </form>
      {res && (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 text-sm"><input type="checkbox" className="accent-brand-600" disabled={!places.length || saving} checked={places.length > 0 && places.every((p) => sel.includes(p.place_id))} onChange={(e) => setSel(e.target.checked ? places.map((p) => p.place_id) : [])} /> Select all</label>
            <button className="btn-primary btn-sm" disabled={!unsaved.length || saving} onClick={saveSelected}>{saving ? <Spinner className="h-4 w-4 text-white" /> : <Save className="h-4 w-4" />} Save {unsaved.length || ''} as prospects</button>
            {Object.entries(CHANNELS).map(([k, { label, icon: Icon }]) => <button key={k} className="btn-outline btn-sm" disabled={!selected.length || saving} onClick={() => message(k, selected)}><Icon className="h-4 w-4" /> {label}</button>)}
            <span className="ml-auto text-xs text-slate-500">Results from Google Maps, emails from each business's own website. Only the website details are saved.</span>
          </div>
          <DataTable
            rows={places.map((p) => ({ ...p, id: p.place_id }))}
            empty={<EmptyState title="No businesses found" text="Try a different business type or a larger area." icon={MapPin} />}
            columns={[
              { key: 's', label: '', render: (p) => <input type="checkbox" aria-label={`Select ${p.name}`} className="accent-brand-600" disabled={saving} checked={sel.includes(p.id)} onChange={() => setSel((s) => (s.includes(p.id) ? s.filter((x) => x !== p.id) : [...s, p.id]))} /> },
              { key: 'name', label: 'Business', render: (p) => <div className="max-w-sm"><a href={p.maps_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium hover:text-brand-700">{p.name} <ExternalLink className="h-3 w-3" /></a><p className="text-xs text-slate-500">{p.address}</p></div> },
              { key: 'email', label: 'Email', render: (p) => {
                const c = prospectOf(p) || contacts[p.id];
                if (c?.busy) return <Spinner className="h-4 w-4" />;
                if (c?.email) return <a className="text-brand-700 hover:underline" href={`mailto:${c.email}`}>{c.email}</a>;
                return <span className="text-slate-400" title={c?.error}>{p.website ? 'Not found' : '—'}</span>;
              } },
              { key: 'phone', label: 'Phone', render: (p) => { const c = prospectOf(p) || contacts[p.id]; return <span className="whitespace-nowrap">{p.phone || c?.phone || c?.whatsapp || '—'}</span>; } },
              { key: 'website', label: 'Website', render: (p) => (p.website ? <a className="text-brand-700 hover:underline" href={p.website} target="_blank" rel="noreferrer">{host(p.website)}</a> : '—') },
              { key: 'rating', label: 'Rating', render: (p) => (p.rating ? `${p.rating} (${num(p.reviews)})` : '—') },
              { key: 'r', label: 'Prospect', render: (p) => {
                const st = state[p.id];
                if (st?.busy) return <Spinner className="h-4 w-4" />;
                if (isSaved(p)) return <span className="text-sm text-emerald-700">{st?.message || 'Saved'}</span>;
                return <div className="text-sm">{st && <p className="text-amber-700">{st.message}</p>}<button type="button" className="btn-outline btn-sm whitespace-nowrap" disabled={saving} aria-label={`Add ${p.name} as prospect`} onClick={() => addOne(p)}><Plus className="h-3.5 w-3.5" /> Add as prospect</button></div>;
              } },
              { key: 'send', label: 'Send', render: (p) => {
                const who = person(p);
                return (
                  <div className="flex gap-1">
                    {Object.entries(CHANNELS).map(([k, { label, icon: Icon }]) => {
                      const ok = k === 'email' ? who.email : who.mobile;
                      return <button key={k} type="button" className="rounded-lg p-2 text-brand-700 hover:bg-brand-50 disabled:text-slate-300 disabled:hover:bg-transparent" title={ok ? `Send ${label}` : `No ${k === 'email' ? 'email address' : 'mobile number'}`} aria-label={`${label} ${p.name}`} disabled={!ok || saving} onClick={() => message(k, [p])}><Icon className="h-4 w-4" /></button>;
                    })}
                  </div>
                );
              } },
            ]}
            footer={res.next && <div className="p-4 text-center"><button className="btn-outline" disabled={busy} onClick={() => search(true)}>{busy && <Spinner className="h-4 w-4" />} Load more</button></div>}
          />
        </>
      )}
      {msg && <DirectMessage {...msg} onClose={() => setMsg(null)} onSent={() => { setMsg(null); setSel([]); }} />}
      {manual && <ProspectEditor value={manual.value} place={manual.place} onClose={() => setManual(null)} onSaved={(prospect) => { setState((s) => ({ ...s, [manual.place.place_id]: { saved: true, message: 'Saved', prospect } })); setManual(null); }} />}
    </div>
  );
}

/* ====================================================================== prospects */
const BLANK = { name: '', category: '', website: '', email: '', phone: '', whatsapp: '', status: 'new', notes: '', whatsapp_opt_in: 0, opt_in_note: '' };

function ProspectEditor({ value, place, onClose, onSaved }) {
  const [p, setP] = useState(value);
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setP((x) => ({ ...x, [k]: v }));
  const text = (k, label, extra) => <Field label={label} {...extra}><input className="input" value={p[k] || ''} onChange={(e) => set(k, e.target.value)} /></Field>;
  const save = async () => {
    setBusy(true);
    try {
      const { data } = await api[p.id ? 'put' : 'post'](`/prospects${p.id ? `/${p.id}` : ''}`, p);
      toast.success(data.message);
      onSaved({ ...p, id: p.id || data.id });
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={p.id ? 'Edit prospect' : 'Add prospect'} footer={<><button className="btn-outline" onClick={onClose}>Cancel</button><button className="btn-primary" onClick={save} disabled={busy}><Save className="h-4 w-4" /> Save</button></>}>
      {place && <p className="mb-4 rounded-xl bg-brand-50 p-3 text-sm">There were no contact details to copy from a website of their own, so fill in what you know. Shown on Google Maps: <b>{place.name}</b>{place.phone && <>, {place.phone}</>}</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        {text('name', 'Business name', { required: true })}
        {text('category', 'Business type')}
        {text('email', 'Email')}
        {text('website', 'Website')}
        {text('phone', 'Phone')}
        {text('whatsapp', 'WhatsApp number', { hint: 'If different from the phone' })}
        <Field label="Status"><select className="input" value={p.status} onChange={(e) => set('status', e.target.value)}>{['new', 'contacted', 'interested', 'not_interested'].map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</select></Field>
        <Field label="Notes" className="sm:col-span-2"><textarea className="input" rows={2} value={p.notes || ''} onChange={(e) => set('notes', e.target.value)} /></Field>
        <div className="space-y-3 rounded-xl bg-slate-50 p-4 sm:col-span-2">
          <Switch checked={!!Number(p.whatsapp_opt_in)} onChange={(v) => set('whatsapp_opt_in', v ? 1 : 0)} label="Agreed to receive WhatsApp marketing" />
          {!!Number(p.whatsapp_opt_in) && text('opt_in_note', 'How and when they agreed', { required: true, hint: 'For example: asked for our offers by phone on 5 January' })}
        </div>
      </div>
    </Modal>
  );
}

export function Prospects() {
  const navigate = useNavigate();
  const confirm = useConfirm();
  const [filter, setFilter] = useState({ q: '', status: '', has: '', page: 1 });
  const { data, loading, reload } = useFetch('/prospects', filter);
  const [sel, setSel] = useState([]);
  const [edit, setEdit] = useState(null);
  const rows = data?.data || [];
  const setF = (o) => setFilter((f) => ({ ...f, page: 1, ...o }));
  const allOnPage = rows.length > 0 && rows.every((r) => sel.includes(r.id));

  const email = async () => {
    try {
      const { data: c } = await api.post('/marketing/campaigns', {
        name: 'Prospects campaign', subject: 'A quick hello from {{company_name}}', format: 'layout',
        body: '<p>Hello {{company}} team,</p><p></p><p>Regards,<br>Team {{company_name}}</p>', audience: { sources: ['prospects'], prospect_ids: sel },
      });
      navigate(`/admin/campaigns/${c.id}/edit`);
    } catch (e) {
      toast.error(errMsg(e));
    }
  };
  const del = async () => {
    if (!(await confirm({ text: `Delete ${sel.length} prospect(s)?` }))) return;
    try {
      await api.post('/prospects/delete', { ids: sel });
      setSel([]);
      reload();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };

  return (
    <div>
      <PageHeader title="Prospects" subtitle="Businesses you saved, ready for email and WhatsApp" icon={Contact} actions={<><Link to="/admin/find-businesses" className="btn-outline"><MapPin className="h-4 w-4" /> Find businesses</Link><button className="btn-primary" onClick={() => setEdit(BLANK)}><Plus className="h-4 w-4" /> Add prospect</button></>} />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Tabs className="w-fit" tabs={['', 'new', 'contacted', 'interested', 'not_interested'].map((s) => ({ value: s, label: s ? titleCase(s) : 'All' }))} value={filter.status} onChange={(status) => setF({ status })} />
        <select className="input w-auto" aria-label="Contact details" value={filter.has} onChange={(e) => setF({ has: e.target.value })}><option value="">Any contact details</option><option value="email">Has email</option><option value="whatsapp">WhatsApp opted in</option></select>
        <SearchInput value={filter.q} onChange={(q) => setF({ q })} className="sm:w-64" placeholder="Search prospects…" />
      </div>
      {sel.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl bg-brand-50 p-3 text-sm">
          <b>{sel.length} selected</b>
          <button className="btn-primary btn-sm" onClick={email}><Mail className="h-4 w-4" /> Email campaign</button>
          <button className="btn-outline btn-sm" onClick={() => navigate('/admin/whatsapp-campaigns', { state: { ids: sel } })}><MessageCircle className="h-4 w-4" /> WhatsApp campaign</button>
          <button className="btn-outline btn-sm text-red-600" onClick={del}><Trash2 className="h-4 w-4" /> Delete</button>
          <button className="ml-auto text-slate-500 hover:underline" onClick={() => setSel([])}>Clear</button>
        </div>
      )}
      <DataTable
        loading={loading && !data}
        rows={rows}
        empty={<EmptyState title="No prospects" text="Find businesses on Google Maps or add one by hand." icon={Contact} />}
        columns={[
          { key: 's', label: <input type="checkbox" aria-label="Select page" className="accent-brand-600" checked={allOnPage} onChange={() => setSel(allOnPage ? sel.filter((id) => !rows.some((r) => r.id === id)) : [...new Set([...sel, ...rows.map((r) => r.id)])])} />, render: (r) => <input type="checkbox" aria-label={`Select ${r.name}`} className="accent-brand-600" checked={sel.includes(r.id)} onChange={() => setSel((s) => (s.includes(r.id) ? s.filter((x) => x !== r.id) : [...s, r.id]))} /> },
          { key: 'name', label: 'Business', render: (r) => <div><p className="font-medium">{r.name}</p><p className="text-xs text-slate-500">{[r.category, r.website?.replace(/^https?:\/\//, '')].filter(Boolean).join(' · ')}</p></div> },
          { key: 'email', label: 'Email', render: (r) => r.email || '—' },
          { key: 'phone', label: 'Phone', render: (r) => <div className="whitespace-nowrap">{r.whatsapp || r.phone || '—'}{!!Number(r.whatsapp_opt_in) && <p className="text-xs text-emerald-700" title={r.opt_in_note}>WhatsApp opted in</p>}</div> },
          { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} /> },
          { key: 'a', label: '', render: (r) => (
            <div className="flex justify-end gap-1">
              {(r.whatsapp || r.phone) && <a className="rounded-lg p-2 text-emerald-600 hover:bg-emerald-50" title="Open a WhatsApp chat" href={waLink(r.whatsapp || r.phone)} target="_blank" rel="noreferrer"><MessageCircle className="h-4 w-4" /></a>}
              <button className="rounded-lg p-2 text-slate-500 hover:bg-slate-100" title="Edit" onClick={() => setEdit(r)}><Pencil className="h-4 w-4" /></button>
            </div>
          ) },
        ]}
        footer={<Pagination page={filter.page} total={data?.total} limit={data?.limit} onChange={(page) => setFilter((f) => ({ ...f, page }))} />}
      />
      {edit && <ProspectEditor value={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </div>
  );
}

/* ====================================================================== WhatsApp campaigns */
function WhatsAppForm({ start, onClose, onSent }) {
  const { data: templates, loading, error } = useFetch('/prospects/whatsapp/templates');
  const [name, setName] = useState(start.name || '');
  const [key, setKey] = useState('');
  const [params, setParams] = useState({});
  const [media, setMedia] = useState(start.media || []);
  const [audience, setAudience] = useState(null);
  const [busy, setBusy] = useState(false);
  const list = templates?.data || [];
  const t = list.find((x) => `${x.name}|${x.language}` === key);
  useEffect(() => { api.post('/prospects/whatsapp/audience', { ids: start.ids }).then((r) => setAudience(r.data)).catch(() => {}); }, [start.ids]);
  const wanted = t?.header_type === 'video' ? 'video' : 'image';
  const file = media.find((m) => m.type === wanted);
  const send = async () => {
    setBusy(true);
    try {
      const { data } = await api.post('/prospects/whatsapp/campaigns', { name, template_name: t.name, template_language: t.language, params, media_url: file?.url, ids: start.ids });
      toast.success(data.message);
      onSent();
    } catch (e) {
      toast.error(errMsg(e), { duration: 8000 });
    } finally {
      setBusy(false);
    }
  };
  const preview = t && t.body.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, v) => params[v] || m);
  return (
    <Modal open onClose={onClose} title="New WhatsApp campaign" footer={<><button className="btn-outline" onClick={onClose}>Cancel</button><button className="btn-primary" onClick={send} disabled={busy || !t || !name || !audience?.total}>{busy ? <Spinner className="h-4 w-4 text-white" /> : <Send className="h-4 w-4" />} Send to {num(audience?.total)}</button></>}>
      <div className="space-y-4">
        {audience && (
          <p className={cn('rounded-xl p-3 text-sm', audience.total ? 'bg-brand-50' : 'bg-amber-50 text-amber-800')}>
            <b>{num(audience.total)}</b> {audience.selected ? `of the ${num(audience.selected)} selected prospects` : 'prospects'} agreed to WhatsApp marketing.
            {!audience.total && ' WhatsApp bans numbers that send marketing without consent, so record an opt-in on the prospect first.'}
          </p>
        )}
        {error && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        <Field label="Campaign name" required><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Approved template" required hint="Create templates in WhatsApp Manager. Use one with an image or video header to send media.">
          <select className="input" value={key} disabled={loading} onChange={(e) => { setKey(e.target.value); setParams({}); }}>
            <option value="">{loading ? 'Loading…' : 'Choose a template…'}</option>
            {list.map((x) => <option key={`${x.name}|${x.language}`} value={`${x.name}|${x.language}`} disabled={!x.supported}>{x.name} ({x.language}){x.header_type !== 'none' ? ` · ${x.header_type}` : ''}{x.supported ? '' : ' · not supported here'}</option>)}
          </select>
        </Field>
        {t && t.header_type !== 'none' && (
          <Field label={t.header_type === 'video' ? 'Video (MP4, at most 16 MB)' : 'Photo'} required>
            <MediaPicker value={file ? [file] : []} onChange={setMedia} max={1} accept={t.header_type === 'video' ? 'video/mp4' : 'image/*'} />
          </Field>
        )}
        {t?.variables.map((v) => <Field key={v} label={`Value for {{${v}}}`} required hint="Type {{name}} to insert the business name"><input className="input" value={params[v] || ''} onChange={(e) => setParams({ ...params, [v]: e.target.value })} /></Field>)}
        {t && <div className="whitespace-pre-line rounded-xl bg-emerald-50 p-4 text-sm">{preview}</div>}
      </div>
    </Modal>
  );
}

export function WhatsAppCampaigns() {
  const location = useLocation();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { data, loading, reload } = useFetch('/prospects/whatsapp/campaigns');
  const [form, setForm] = useState(location.state?.ids || location.state?.media ? location.state : null);
  const rows = data?.data || [];
  const live = rows.some((r) => r.status === 'sending');
  useEffect(() => {
    if (!live) return undefined;
    const t = setInterval(reload, 10000);
    return () => clearInterval(t);
  }, [live, reload]);
  const close = () => { setForm(null); navigate('.', { replace: true, state: null }); };
  const act = async (r, action) => {
    if (action === 'cancel' && !(await confirm({ title: 'Cancel campaign?', text: 'Messages that have not gone out yet will not be sent.', confirmText: 'Cancel campaign' }))) return;
    try {
      await api.post(`/prospects/whatsapp/campaigns/${r.id}/${action}`);
      reload();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };
  return (
    <div>
      <PageHeader title="WhatsApp Campaigns" subtitle="Send an approved template with a photo or video to people who agreed to hear from you" icon={MessageCircle} actions={<button className="btn-primary" onClick={() => setForm({})}><Plus className="h-4 w-4" /> New campaign</button>} />
      <DataTable
        loading={loading && !data}
        rows={rows}
        empty={<EmptyState title="No WhatsApp campaigns" text="Connect WhatsApp in Settings › Integrations and get a template approved first." icon={MessageCircle} />}
        columns={[
          { key: 'name', label: 'Campaign', render: (r) => <div><p className="font-medium">{r.name}</p><p className="text-xs text-slate-500">{r.template_name}</p></div> },
          { key: 'status', label: 'Status', render: (r) => <div><StatusBadge status={r.status} />{(r.last_error || r.sample_error) && <p className="mt-1 flex max-w-xs gap-1 text-xs text-red-600"><AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {r.last_error || r.sample_error}</p>}</div> },
          { key: 'sent', label: 'Sent', render: (r) => `${num(r.sent)} / ${num(r.total)}` },
          { key: 'delivered', label: 'Delivered', render: (r) => num(r.delivered) },
          { key: 'read', label: 'Read', render: (r) => num(r.read) },
          { key: 'failed', label: 'Failed', render: (r) => num(r.failed) },
          { key: 'a', label: '', render: (r) => (
            <div className="flex justify-end gap-1">
              {r.status === 'sending' && <button className="btn-outline btn-sm" onClick={() => act(r, 'pause')}><Pause className="h-3.5 w-3.5" /> Pause</button>}
              {r.status === 'paused' && <button className="btn-outline btn-sm" onClick={() => act(r, 'resume')}><Play className="h-3.5 w-3.5" /> Resume</button>}
              {['sending', 'paused'].includes(r.status) && <button className="btn-outline btn-sm" onClick={() => act(r, 'cancel')}><Ban className="h-3.5 w-3.5" /> Cancel</button>}
            </div>
          ) },
        ]}
      />
      <p className="mt-4 text-xs text-slate-500">Webhook address for the Meta app (delivery reports and STOP replies; subscribe to “messages”): <code className="break-all">{`${API_BASE || window.location.origin}/api/public/whatsapp`}</code></p>
      {form && <WhatsAppForm start={form} onClose={close} onSent={() => { close(); reload(); }} />}
    </div>
  );
}
