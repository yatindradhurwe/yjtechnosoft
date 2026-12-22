import { Component } from 'react';

const BUILD = (import.meta.url.match(/-([\w-]{6,})\.js/) || [])[1] || 'dev';
const CHUNK_ERROR = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i;
const RELOAD_KEY = 'yj-chunk-reload';

/** Sends a crash to the server log (pm2 logs: "[client-error]") so it can be fixed */
export function reportClientError(error, component = '') {
  try {
    const body = JSON.stringify({
      page: window.location.pathname + window.location.search,
      message: String(error?.message || error).slice(0, 500),
      stack: String(error?.stack || '').slice(0, 1500),
      component: String(component || '').slice(0, 800),
      build: BUILD,
    });
    if (navigator.sendBeacon) navigator.sendBeacon('/api/client-errors', new Blob([body], { type: 'application/json' }));
    else fetch('/api/client-errors', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true }).catch(() => {});
  } catch {
    /* never let reporting break the page */
  }
}

/**
 * After a deploy, a tab opened on the old version can ask for code files that no longer
 * exist. Reload once to pick up the new version instead of showing a broken page.
 */
export function reloadForNewVersion(error) {
  if (!CHUNK_ERROR.test(String(error?.message || error))) return false;
  const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
  if (Date.now() - last < 30000) return false; // already tried: show the error instead of looping
  sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  window.location.reload();
  return true;
}

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (e) => {
    if (reloadForNewVersion(e.payload || e)) e.preventDefault();
  });
}

/**
 * Catches an error while drawing a page so the rest of the app keeps working.
 * Give it resetKey={pathname} to clear the error when the user goes to another page.
 */
export default class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidUpdate(prev) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  componentDidCatch(error, info) {
    if (reloadForNewVersion(error)) return;
    console.error(error);
    reportClientError(error, info?.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback) return this.props.fallback(error, () => this.setState({ error: null }));
    return (
      <div className="mx-auto my-10 max-w-lg rounded-2xl border border-red-100 bg-white p-8 text-center shadow-sm">
        <p className="text-lg font-semibold text-slate-900">This page ran into a problem</p>
        <p className="mt-2 text-sm text-slate-500">The error has been reported. You can try again, or reload the page.</p>
        <p className="mt-4 break-words rounded-xl bg-slate-50 p-3 text-left font-mono text-xs text-slate-500">{String(error?.message || error).slice(0, 300)}</p>
        <div className="mt-6 flex justify-center gap-3">
          <button className="btn-outline" onClick={() => this.setState({ error: null })}>Try again</button>
          <button className="btn-primary" onClick={() => window.location.reload()}>Reload page</button>
        </div>
      </div>
    );
  }
}
