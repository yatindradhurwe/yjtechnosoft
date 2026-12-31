import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Share2, Plus, Send, CalendarClock, Save, Trash2, Pencil, RefreshCw, ImagePlus, X, Mail, MessageCircle, ExternalLink, Link2, Unplug, AlertTriangle } from 'lucide-react';
import api, { errMsg } from '../../lib/api';
import useFetch from '../../lib/useFetch';
import { asset, cn, titleCase } from '../../lib/utils';
import { uploadSocialMedia } from '../../lib/socialMedia';
import { useAuth } from '../../context/AuthContext';
import { PageHeader, Field, Spinner, PageLoader, Modal, StatusBadge, EmptyState, useConfirm } from '../../components/ui';

const fmtDT = (v) => (v ? new Date(String(v).replace(' ', 'T')).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const PLATFORM = { facebook: 'Facebook', instagram: 'Instagram' };

function MediaThumb({ m, className }) {
  return m.type === 'video'
    ? <video src={asset(m.url)} className={className} muted playsInline preload="metadata" />
    : <img src={asset(m.url)} alt="" className={className} />;
}

export function MediaPicker({ value, onChange, accept = 'image/*,video/mp4,video/quicktime', max = 10 }) {
  const [busy, setBusy] = useState(false);
  const input = useRef();
  const pick = async (files) => {
    setBusy(true);
    let list = [...value];
    try {
      for (const f of files) {
        const m = await uploadSocialMedia(f);
        // a post is either one video or a set of photos
        list = m.type === 'video' || max === 1 ? [m] : [...list.filter((x) => x.type !== 'video'), m].slice(0, max);
        onChange(list);
      }
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  return (
    <div className="flex flex-wrap gap-3">
      {value.map((m) => (
        <div key={m.url} className="relative h-24 w-24 overflow-hidden rounded-xl bg-slate-100">
          <MediaThumb m={m} className="h-full w-full object-cover" />
          <button type="button" aria-label="Remove" className="absolute right-1 top-1 rounded-full bg-black/60 p-1 text-white" onClick={() => onChange(value.filter((x) => x.url !== m.url))}><X className="h-3 w-3" /></button>
        </div>
      ))}
      <button type="button" disabled={busy} onClick={() => input.current?.click()} className="flex h-24 w-24 flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-slate-300 text-xs text-slate-500 hover:border-brand-500">
        {busy ? <Spinner /> : <><ImagePlus className="h-5 w-5" /> Add</>}
      </button>
      <input ref={input} type="file" hidden multiple={max > 1} accept={accept} onChange={(e) => pick([...e.target.files])} />
    </div>
  );
}

function PostEditor({ post, accounts, onClose, onSaved }) {
  const [p, setP] = useState(post);
  const [busy, setBusy] = useState('');
  const set = (k, v) => setP((x) => ({ ...x, [k]: v }));
  const toggle = (id) => set('account_ids', p.account_ids.includes(id) ? p.account_ids.filter((x) => x !== id) : [...p.account_ids, id]);
  const save = async (action) => {
    setBusy(action);
    try {
      const { data } = await api[p.id ? 'put' : 'post'](`/social/posts${p.id ? `/${p.id}` : ''}`, { ...p, action });
      toast.success(data.message);
      onSaved();
    } catch (e) {
      toast.error(errMsg(e), { duration: 7000 });
    } finally {
      setBusy('');
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={p.id ? 'Edit post' : 'New post'}
      footer={<>
        <button className="btn-outline" onClick={() => save('draft')} disabled={!!busy}><Save className="h-4 w-4" /> Save draft</button>
        {p.scheduled_at
          ? <button className="btn-primary" onClick={() => save('schedule')} disabled={!!busy}>{busy ? <Spinner className="h-4 w-4 text-white" /> : <CalendarClock className="h-4 w-4" />} Schedule</button>
          : <button className="btn-primary" onClick={() => save('publish')} disabled={!!busy}>{busy ? <Spinner className="h-4 w-4 text-white" /> : <Send className="h-4 w-4" />} Publish now</button>}
      </>}
    >
      <div className="space-y-5">
        <Field label="Post to">
          {accounts.length ? (
            <div className="flex flex-wrap gap-2">
              {accounts.map((a) => (
                <label key={a.id} className={cn('flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm', p.account_ids.includes(a.id) ? 'border-brand-500 bg-brand-50' : 'border-slate-200')}>
                  <input type="checkbox" className="accent-brand-600" checked={p.account_ids.includes(a.id)} onChange={() => toggle(a.id)} />
                  {a.name} <span className="text-xs text-slate-500">{PLATFORM[a.platform]}</span>
                </label>
              ))}
            </div>
          ) : <p className="text-sm text-slate-500">No account connected yet. You can save this as a draft.</p>}
        </Field>
        <Field label="Photos or video" hint="Up to 10 photos, or one MP4/MOV video (60 MB). On Instagram, videos are posted as reels.">
          <MediaPicker value={p.media} onChange={(m) => set('media', m)} />
        </Field>
        <Field label="Caption" hint={`${(p.caption || '').length} / 2,200 characters`}>
          <textarea className="input min-h-[150px]" value={p.caption || ''} onChange={(e) => set('caption', e.target.value)} placeholder="Write your caption and #hashtags" />
        </Field>
        <Field label="Link" hint="Optional. Added to the end of the caption. Links are not clickable in Instagram captions.">
          <input className="input" value={p.link || ''} onChange={(e) => set('link', e.target.value)} placeholder="https://" />
        </Field>
        <Field label="Schedule for" hint="Leave empty to publish now">
          <input type="datetime-local" className="input" value={p.scheduled_at || ''} onChange={(e) => set('scheduled_at', e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function Accounts({ info, reload }) {
  const { user } = useAuth();
  const confirm = useConfirm();
  const [token, setToken] = useState(null);
  const [busy, setBusy] = useState(false);
  const admin = user?.role === 'admin';
  const run = async (fn) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error(errMsg(e), { duration: 8000 });
    } finally {
      setBusy(false);
    }
  };
  const connect = () => run(async () => { window.location.href = (await api.post('/social/connect')).data.url; });
  const connectToken = () => run(async () => {
    const { data } = await api.post('/social/connect-token', { token });
    toast.success(data.message);
    setToken(null);
    reload();
  });
  const disconnect = async (a) => {
    if (!(await confirm({ title: 'Disconnect?', text: `Stop posting to ${a.name}? Scheduled posts to it will fail.`, confirmText: 'Disconnect' }))) return;
    run(async () => { await api.delete(`/social/accounts/${a.id}`); reload(); });
  };
  return (
    <section className="card mb-6 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-semibold">Connected accounts</h3>
        {admin && (
          <div className="flex flex-wrap gap-2">
            <button className="btn-outline btn-sm" onClick={() => setToken('')}>Use an access token</button>
            {info.app_ready && <button className="btn-primary btn-sm" onClick={connect} disabled={busy}><Link2 className="h-4 w-4" /> {info.data.length ? 'Reconnect' : 'Connect'} Facebook & Instagram</button>}
          </div>
        )}
      </div>
      {info.data.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-3">
          {info.data.map((a) => (
            <div key={a.id} className={cn('flex items-center gap-3 rounded-xl border p-3', a.status === 'error' ? 'border-red-200 bg-red-50' : 'border-slate-200')}>
              {a.picture && <img src={a.picture} alt="" className="h-9 w-9 rounded-full" />}
              <div className="text-sm">
                <p className="font-medium">{a.name}</p>
                <p className={cn('text-xs', a.status === 'error' ? 'text-red-600' : 'text-slate-500')} title={a.last_error || ''}>{PLATFORM[a.platform]}{a.status === 'error' ? ' · access expired, reconnect' : ''}</p>
              </div>
              {admin && <button className="rounded-lg p-2 text-slate-400 hover:text-red-600" title="Disconnect" onClick={() => disconnect(a)}><Unplug className="h-4 w-4" /></button>}
            </div>
          ))}
        </div>
      )}
      {!info.app_ready && (
        <div className="mt-4 text-sm text-slate-600">
          <p>To turn on the Connect button, {admin ? <Link className="font-medium text-brand-700 hover:underline" to="/admin/settings?tab=integrations">add your Meta app ID and secret in Settings</Link> : 'ask an admin to add the Meta app ID and secret in Settings'}.</p>
          <p className="mt-1">Redirect address for the Meta app: <code className="break-all rounded bg-slate-100 px-1.5 py-0.5 text-xs">{info.callback_url}</code></p>
        </div>
      )}
      {!info.data.length && <p className="mt-2 text-sm text-slate-500">Instagram must be a Business or Creator account linked to your Facebook Page.</p>}
      <Modal open={token !== null} onClose={() => setToken(null)} title="Connect with an access token" size="max-w-lg" footer={<button className="btn-primary" onClick={connectToken} disabled={busy || !token}>Connect</button>}>
        <Field label="User or system user access token" hint="Needs pages_show_list, pages_read_engagement, pages_manage_posts, instagram_basic and instagram_content_publish.">
          <textarea className="input min-h-[110px] font-mono text-xs" value={token || ''} onChange={(e) => setToken(e.target.value)} />
        </Field>
      </Modal>
    </section>
  );
}

export default function Social() {
  const navigate = useNavigate();
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const { data: info, reload: reloadAccounts } = useFetch('/social/accounts');
  const { data: posts, loading, reload } = useFetch('/social/posts');
  const [edit, setEdit] = useState(null);
  const rows = posts?.data || [];
  const live = rows.some((p) => ['publishing', 'scheduled'].includes(p.status));

  useEffect(() => {
    if (params.get('connected')) toast.success(`${params.get('connected')} account(s) connected`);
    else if (params.get('error')) toast.error(params.get('error'), { duration: 10000 });
    else return;
    setParams({}, { replace: true });
  }, [params, setParams]);
  useEffect(() => {
    if (!live) return undefined;
    const t = setInterval(reload, 10000);
    return () => clearInterval(t);
  }, [live, reload]);

  if (!info || (loading && !posts)) return <PageLoader />;
  const blank = { caption: '', link: '', media: [], account_ids: info.data.filter((a) => a.status === 'active').map((a) => a.id), scheduled_at: '' };
  const open = (p, copy) => setEdit({
    id: copy ? undefined : p.id, caption: p.caption, link: p.link, media: p.media, account_ids: p.targets.map((t) => t.account_id).filter(Boolean),
    scheduled_at: !copy && p.status === 'scheduled' ? String(p.scheduled_at || '').replace(' ', 'T').slice(0, 16) : '',
  });
  const act = async (fn) => {
    try {
      const { data } = await fn();
      if (data.message) toast.success(data.message);
      reload();
      return data;
    } catch (e) {
      toast.error(errMsg(e));
      return null;
    }
  };
  const del = async (p) => {
    const published = p.targets.some((t) => t.status === 'published');
    if (await confirm({ text: published ? 'Remove this post from the panel? It stays on Facebook and Instagram.' : 'Delete this post?' })) act(() => api.delete(`/social/posts/${p.id}`));
  };
  const email = async (p) => {
    const r = await act(() => api.post(`/social/posts/${p.id}/email`));
    if (r) navigate(`/admin/campaigns/${r.id}/edit`);
  };

  return (
    <div>
      <PageHeader title="Social Posts" subtitle="Post photos, videos and captions to your Facebook Page and Instagram" icon={Share2} actions={<button className="btn-primary" onClick={() => setEdit(blank)}><Plus className="h-4 w-4" /> New post</button>} />
      <Accounts info={info} reload={reloadAccounts} />
      {!rows.length ? <EmptyState title="No posts yet" text="Write your first post, then publish or schedule it." icon={Share2} /> : (
        <div className="grid gap-4 lg:grid-cols-2">
          {rows.map((p) => (
            <article key={p.id} className="card flex flex-col p-5">
              <div className="flex gap-4">
                {p.media[0] && <MediaThumb m={p.media[0]} className="h-24 w-24 shrink-0 rounded-xl bg-slate-100 object-cover" />}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <StatusBadge status={p.status} />
                    <span className="text-xs text-slate-500">{fmtDT(p.published_at || p.scheduled_at || p.created_at)}</span>
                  </div>
                  <p className="mt-2 line-clamp-3 whitespace-pre-line break-words text-sm">{p.caption || p.link}</p>
                </div>
              </div>
              <ul className="mt-3 space-y-1.5 text-sm">
                {p.targets.map((t) => (
                  <li key={t.id}>
                    <span className="font-medium">{PLATFORM[t.platform]}</span> · {t.account_name}: {t.permalink ? <a className="inline-flex items-center gap-1 text-brand-700 hover:underline" href={t.permalink} target="_blank" rel="noreferrer">View post <ExternalLink className="h-3 w-3" /></a> : titleCase(t.status)}
                    {t.error && <p className="mt-0.5 flex gap-1 text-xs text-red-600"><AlertTriangle className="h-3.5 w-3.5 shrink-0" /> {t.error}</p>}
                  </li>
                ))}
              </ul>
              <div className="mt-auto flex flex-wrap items-center gap-2 pt-4">
                {['draft', 'scheduled'].includes(p.status)
                  ? <button className="btn-outline btn-sm" onClick={() => open(p)}><Pencil className="h-3.5 w-3.5" /> Edit</button>
                  : <button className="btn-outline btn-sm" onClick={() => open(p, true)}><Plus className="h-3.5 w-3.5" /> Post again</button>}
                {['failed', 'partial'].includes(p.status) && <button className="btn-outline btn-sm" onClick={() => act(() => api.post(`/social/posts/${p.id}/retry`))}><RefreshCw className="h-3.5 w-3.5" /> Retry</button>}
                <button className="btn-outline btn-sm" onClick={() => email(p)}><Mail className="h-3.5 w-3.5" /> Email to prospects</button>
                <button className="btn-outline btn-sm" onClick={() => navigate('/admin/whatsapp-campaigns', { state: { media: p.media.slice(0, 1), name: (p.caption || '').split('\n')[0].slice(0, 80) } })}><MessageCircle className="h-3.5 w-3.5" /> WhatsApp</button>
                {p.status !== 'publishing' && <button className="ml-auto rounded-lg p-2 text-slate-400 hover:text-red-600" title="Delete" onClick={() => del(p)}><Trash2 className="h-4 w-4" /></button>}
              </div>
            </article>
          ))}
        </div>
      )}
      {edit && <PostEditor post={edit} accounts={info.data} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </div>
  );
}
