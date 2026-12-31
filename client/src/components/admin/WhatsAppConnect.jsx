import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { ExternalLink, Link2, Unplug } from 'lucide-react';
import api, { errMsg } from '../../lib/api';
import useFetch from '../../lib/useFetch';
import { cn } from '../../lib/utils';
import { Field, Modal, Spinner, useConfirm } from '../ui';

const warn = (text) => toast(text, { icon: '⚠️', duration: 12000 });

/** Connect / disconnect the Meta WhatsApp Cloud API, with direct links to the Meta pages it needs */
export default function WhatsAppConnect({ onChange }) {
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const { data: info, error, reload } = useFetch('/whatsapp/status');
  const [token, setToken] = useState(null);
  const [numbers, setNumbers] = useState(null);
  const [pick, setPick] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);

  // back from Facebook
  useEffect(() => {
    if (params.get('wa') === 'connected') toast.success('WhatsApp connected');
    if (params.get('warning')) warn(params.get('warning'));
    if (params.get('error')) toast.error(params.get('error'), { duration: 12000 });
    if (['wa', 'warning', 'error'].some((k) => params.get(k))) setParams({ tab: 'integrations' }, { replace: true });
  }, [params, setParams]);
  useEffect(() => { if (info?.numbers) setNumbers(info.numbers); }, [info]);

  const run = async (fn) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast.error(errMsg(e), { duration: 10000 });
    } finally {
      setBusy(false);
    }
  };
  const refresh = () => Promise.all([reload(), onChange()]);
  const done = async (out) => {
    setToken(null);
    if (out.numbers) return setNumbers(out.numbers);
    setNumbers(null);
    setPick('');
    setPin('');
    toast.success(`WhatsApp connected: ${out.connected}`);
    if (out.warning) warn(out.warning);
    return refresh();
  };
  const connect = () => run(async () => { window.location.href = (await api.post('/whatsapp/connect')).data.url; });
  const connectToken = () => run(async () => done((await api.post('/whatsapp/connect-token', { token })).data));
  const choose = () => run(async () => done((await api.post('/whatsapp/choose', { phone_id: pick, pin })).data));
  const disconnect = async () => {
    if (!(await confirm({ title: 'Disconnect WhatsApp?', text: 'Messages will open as click-to-chat links and running campaigns will stop sending.', confirmText: 'Disconnect' }))) return;
    run(async () => { await api.post('/whatsapp/disconnect'); toast.success('WhatsApp disconnected'); await refresh(); });
  };

  if (error) return <p className="mb-5 text-sm text-red-600">{error}</p>;
  if (!info) return <div className="mb-5"><Spinner /></div>;
  const chosen = numbers?.find((n) => n.id === pick);
  const links = [
    ['WhatsApp Manager', 'https://business.facebook.com/latest/whatsapp_manager'],
    ['Message templates', 'https://business.facebook.com/latest/whatsapp_manager/message_templates'],
    ['Create a permanent token', 'https://business.facebook.com/latest/settings/system_users'],
    ['Meta app', `https://developers.facebook.com/apps/${info.app_id ? `${info.app_id}/` : ''}`],
  ];
  return (
    <div className={cn('mb-6 rounded-xl border p-4', info.error ? 'border-red-200 bg-red-50' : 'border-slate-200 bg-slate-50')}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm">
          <p className="font-medium">{info.connected ? `Connected${info.number ? `: ${info.number}` : ''}${info.name ? ` (${info.name})` : ''}` : 'WhatsApp Cloud API is not connected'}</p>
          {info.error && <p className="text-red-600">{info.error}. Connect again.</p>}
          {info.expires_at && <p className="text-amber-700">Access ends on {new Date(info.expires_at).toLocaleDateString('en-IN', { dateStyle: 'medium' })}. Reconnect before then, or use a permanent token.</p>}
          {!info.connected && <p className="text-slate-500">Log in with Facebook and choose your WhatsApp Business number.</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {info.connected && <button type="button" className="btn-outline btn-sm" onClick={disconnect} disabled={busy}><Unplug className="h-4 w-4" /> Disconnect</button>}
          <button type="button" className="btn-outline btn-sm" onClick={() => setToken('')} disabled={busy}>Use an access token</button>
          <button type="button" className="btn-primary btn-sm" onClick={connect} disabled={busy || !info.app_ready}>{busy ? <Spinner className="h-4 w-4 text-white" /> : <Link2 className="h-4 w-4" />} {info.connected ? 'Reconnect' : 'Connect'} WhatsApp</button>
        </div>
      </div>
      {!info.app_ready && <p className="mt-3 text-sm text-slate-600">To turn on the Connect button, save the Meta app ID and secret under Facebook & Instagram below.</p>}
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {links.map(([label, href]) => <a key={label} href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-brand-700 hover:underline">{label} <ExternalLink className="h-3.5 w-3.5" /></a>)}
      </div>
      <p className="mt-3 text-xs text-slate-500">Redirect address for the Meta app: <code className="break-all">{info.callback_url}</code></p>

      <Modal open={token !== null} onClose={() => setToken(null)} title="Connect with an access token" size="max-w-lg" footer={<button type="button" className="btn-primary" onClick={connectToken} disabled={busy || !token}>Connect</button>}>
        <Field label="System user access token" hint="Needs whatsapp_business_management, whatsapp_business_messaging and business_management. Choose “Never” as the expiry to keep it permanent.">
          <textarea className="input min-h-[110px] font-mono text-xs" value={token || ''} onChange={(e) => setToken(e.target.value)} />
        </Field>
      </Modal>
      <Modal open={!!numbers} onClose={() => setNumbers(null)} title="Choose a WhatsApp number" size="max-w-lg" footer={<button type="button" className="btn-primary" onClick={choose} disabled={busy || !chosen || (!chosen.ready && !/^\d{6}$/.test(pin))}>Connect</button>}>
        <div className="space-y-3">
          {numbers?.map((n) => (
            <label key={n.id} className={cn('flex cursor-pointer items-center gap-3 rounded-xl border p-3 text-sm', pick === n.id ? 'border-brand-500 bg-brand-50' : 'border-slate-200')}>
              <input type="radio" name="wa-number" className="accent-brand-600" checked={pick === n.id} onChange={() => setPick(n.id)} />
              <span><b className="font-medium">{n.number}</b> {n.name}{!n.ready && <span className="block text-xs text-amber-700">Not registered on the Cloud API yet</span>}</span>
            </label>
          ))}
          {chosen && !chosen.ready && (
            <Field label="6-digit PIN" hint="Registers the number on the Cloud API. Use its current two-step verification PIN, or choose a new one and keep it safe.">
              <input className="input" inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
            </Field>
          )}
        </div>
      </Modal>
    </div>
  );
}
