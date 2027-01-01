/**
 * Prospect finder: live business search through the official Google Places API, and reading
 * the contact details a business publishes on its own website.
 */
const axios = require('axios');
const dns = require('dns');
const net = require('net');
const http = require('http');
const https = require('https');
const { getSettings } = require('../utils/settings');
const { HttpError } = require('../middleware/error');

const FIELDS = ['id', 'displayName', 'formattedAddress', 'nationalPhoneNumber', 'websiteUri', 'googleMapsUri', 'rating', 'userRatingCount', 'primaryTypeDisplayName'];

/** One page (up to 20) of results. Shown on screen only, never written to the database. */
async function searchPlaces({ q, pageToken }) {
  const s = await getSettings(true);
  if (!s.google_places_api_key) throw new HttpError(400, 'Add a Google Places API key in Settings › Integrations › Google Maps first');
  try {
    const { data } = await axios.post(
      'https://places.googleapis.com/v1/places:searchText',
      { textQuery: q, pageSize: 20, regionCode: 'IN', languageCode: 'en', ...(pageToken ? { pageToken } : {}) },
      { timeout: 20000, headers: { 'X-Goog-Api-Key': s.google_places_api_key, 'X-Goog-FieldMask': [...FIELDS.map((f) => `places.${f}`), 'nextPageToken'].join(',') } }
    );
    return {
      next: data.nextPageToken || null,
      places: (data.places || []).map((p) => ({
        place_id: p.id, name: p.displayName?.text || '', address: p.formattedAddress || '', phone: p.nationalPhoneNumber || '', website: p.websiteUri || '',
        maps_url: p.googleMapsUri || '', rating: p.rating || null, reviews: p.userRatingCount || 0, type: p.primaryTypeDisplayName?.text || '',
      })),
    };
  } catch (e) {
    throw new HttpError(400, `Google Places: ${e.response?.data?.error?.message || e.message}`);
  }
}

// ---------------------------------------------------------------------------- reading a website
const blocked = new net.BlockList();
[['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]
  .forEach(([a, p]) => blocked.addSubnet(a, p, 'ipv4'));
// only global unicast IPv6, and not the ranges that embed an IPv4 address
const publicIp = (ip) => (net.isIPv4(ip) ? !blocked.check(ip, 'ipv4') : /^[23]/i.test(ip) && !/^(2002|2001:0?:|64:ff9b)/i.test(ip));

/** DNS lookup that refuses internal addresses, so a website link can never reach services on this server's network */
function safeLookup(host, opts, cb) {
  dns.lookup(host, { ...opts, all: true }, (err, list) => {
    if (err) return cb(err);
    if (!list.length || list.some((a) => !publicIp(a.address))) return cb(new Error('Address not allowed'));
    return opts.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
  });
}
const agents = { httpAgent: new http.Agent({ lookup: safeLookup }), httpsAgent: new https.Agent({ lookup: safeLookup }) };

function checkUrl(raw) {
  const u = new URL(raw);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!['http:', 'https:'].includes(u.protocol) || u.username || (u.port && !['80', '443'].includes(u.port))) throw new Error('Address not allowed');
  // lookup is not called for literal IPs
  if (net.isIP(host) && !publicIp(host)) throw new Error('Address not allowed');
  return u;
}

async function fetchPage(raw) {
  let url = checkUrl(raw);
  for (let hop = 0; hop < 5; hop += 1) {
    const r = await axios.get(url.href, {
      ...agents, proxy: false, timeout: 10000, signal: AbortSignal.timeout(15000), maxRedirects: 0, maxContentLength: 2 * 1024 * 1024, responseType: 'text',
      validateStatus: (c) => c < 400, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ContactFinder/1.0)', Accept: 'text/html' },
    });
    if (r.status >= 300 && r.headers.location) {
      url = checkUrl(new URL(r.headers.location, url).href);
      continue;
    }
    if (!/html/i.test(r.headers['content-type'] || '')) throw new Error('Not a web page');
    return { html: String(r.data), url };
  }
  throw new Error('Too many redirects');
}

const EMAIL = /[a-z0-9][a-z0-9._%+-]*@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,15}/gi;
const JUNK_EMAIL = /\.(png|jpe?g|gif|svg|webp|css|js)$|@(example|domain|yourdomain|email|sentry|.*\.sentry|wixpress|.*\.wixpress)\.|^(noreply|no-reply|user|name|your|youremail)@/i;
const decode = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&#64;/g, '@').replace(/&nbsp;/g, ' ').trim();
const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

function extractContacts(html, host) {
  const emails = [];
  const phones = [];
  const whatsapps = [];
  let name = '';
  const all = (re, fn) => { for (const m of html.matchAll(re)) fn(m); };
  all(/href=["']mailto:([^"'?]+)/gi, (m) => emails.push(safeDecode(decode(m[1]))));
  all(/href=["']tel:([^"']+)/gi, (m) => phones.push(safeDecode(m[1])));
  all(/(?:wa\.me\/|whatsapp\.com\/send\/?\?(?:[^"'<>\s]*?&(?:amp;)?)?phone=)(?:\+|%2B)?(\d{10,15})/gi, (m) => whatsapps.push(m[1]));
  all(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi, (m) => {
    try {
      const walk = (o) => {
        if (!o || typeof o !== 'object') return;
        if (typeof o.email === 'string') emails.push(o.email.replace(/^mailto:/i, ''));
        if (typeof o.telephone === 'string') phones.push(o.telephone);
        if (!name && typeof o.name === 'string' && /Organization|Business|Store|Restaurant|Clinic|Dentist|Hotel|School/i.test(String(o['@type']))) name = decode(o.name);
        Object.values(o).forEach(walk);
      };
      walk(JSON.parse(m[1]));
    } catch { /* invalid JSON-LD */ }
  });
  const text = decode(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' '));
  emails.push(...(text.match(EMAIL) || []));
  if (!name) name = decode(html.match(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)/i)?.[1]);
  if (!name) name = decode(html.match(/<title[^>]*>([^<]+)/i)?.[1]).split(/\s+[|–—-]\s+|\s*\|\s*/)[0];

  const domain = host.replace(/^www\./, '');
  const clean = [...new Set(emails.map((e) => (e.match(EMAIL) || [''])[0].toLowerCase()).filter((e) => e && !JUNK_EMAIL.test(e)))];
  // an address on the business's own domain beats a web designer's credit in the footer
  clean.sort((a, b) => b.endsWith(`@${domain}`) - a.endsWith(`@${domain}`));
  const digits = (p) => p.replace(/[^\d+]/g, '');
  return { name, emails: clean, phones: [...new Set(phones.map(digits).filter((p) => p.replace(/\D/g, '').length >= 8))], whatsapps: [...new Set(whatsapps)] };
}

/** Home page plus up to two contact/about pages on the same site */
async function readWebsite(raw) {
  const home = await fetchPage(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  const site = home.url.hostname.replace(/^www\./, '');
  if (/(^|\.)(facebook|instagram|linkedin|google|justdial|indiamart|youtube|linktr)\.(com|ee)$/i.test(site)) throw new Error('This is a social or directory page, not their own website');
  const out = extractContacts(home.html, site);
  const links = new Set();
  for (const m of home.html.matchAll(/href=["']([^"'#]+)["']/gi)) {
    if (!/contact|about|reach-us/i.test(m[1])) continue;
    try {
      const u = new URL(decode(m[1]), home.url);
      if (u.hostname.replace(/^www\./, '') === site && u.href !== home.url.href) links.add(u.href);
    } catch { /* bad link */ }
  }
  const sorted = [...links].sort((a, b) => /contact|reach/i.test(b) - /contact|reach/i.test(a)).slice(0, 2);
  for (const link of sorted) {
    if (out.emails.length && (out.phones.length || out.whatsapps.length)) break;
    try {
      const page = await fetchPage(link);
      const more = extractContacts(page.html, site);
      ['emails', 'phones', 'whatsapps'].forEach((k) => (out[k] = [...new Set([...out[k], ...more[k]])]));
    } catch { /* keep what the home page had */ }
  }
  return { name: out.name.slice(0, 190) || site, website: home.url.origin, email: out.emails[0]?.slice(0, 190) || null, phone: out.phones[0]?.slice(0, 30) || null, whatsapp: out.whatsapps[0] || null };
}

const CACHE_MS = 30 * 60 * 1000;
const cache = new Map();
/** readWebsite, remembered for a while: a search looks the details up and saving needs them again */
async function websiteContacts(url) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  const data = await readWebsite(url);
  if (cache.size >= 500) cache.delete(cache.keys().next().value);
  cache.set(url, { at: Date.now(), data });
  return data;
}

module.exports = { searchPlaces, readWebsite, websiteContacts, extractContacts, checkUrl, publicIp };
