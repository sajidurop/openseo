'use strict';
// OpenSEO — real server (Node.js, zero dependencies).
// Serves the UI and runs the real work server-side via /api/* endpoints.
//   npm start  ->  http://localhost:3000
const http = require('http');
const fs = require('fs');
const path = require('path');
const PORT = process.env.PORT || 3000;
const DATA = path.join(__dirname, 'data');
fs.mkdirSync(DATA, { recursive: true });

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.md': 'text/plain', '.txt': 'text/plain' };

function send(res, code, obj, type) {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': type || 'application/json', 'Cache-Control': 'no-store' });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let s = '';
    req.on('data', c => { s += c; if (s.length > 5 * 1024 * 1024) req.destroy(); });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { resolve({ _raw: s }); } });
    req.on('error', reject);
  });
}
async function fetchTimeout(url, opts, ms) {
  opts = opts || {}; ms = ms || 12000;
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: c.signal, redirect: 'follow', headers: { 'User-Agent': 'OpenSEO/1.0.0 (https://alltoolfree.site)', ...(opts.headers || {}) } });
  } finally { clearTimeout(t); }
}
function store(name, rec) {
  const f = path.join(DATA, name + '.json');
  let arr = [];
  try { arr = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) {}
  arr.push({ ...rec, at: new Date().toISOString() });
  if (arr.length > 500) arr = arr.slice(-500);
  fs.writeFileSync(f, JSON.stringify(arr, null, 2));
  return arr;
}
function loadAll(name) {
  try { return JSON.parse(fs.readFileSync(path.join(DATA, name + '.json'), 'utf8')); } catch (e) { return []; }
}
function saveAll(name, arr) {
  fs.writeFileSync(path.join(DATA, name + '.json'), JSON.stringify(arr, null, 2));
}


function tagVal(html, re) { const m = html.match(re); return m ? m[1].trim() : ''; }
async function handleCheck(body) {
  const url = String(body.url || '').trim();
  if (!/^https?:\/\//i.test(url)) return { error: 'Enter a full http(s) URL' };
  const r = await fetchTimeout(url, {}, 15000);
  const html = await r.text();
  const title = tagVal(html, /<title[^>]*>([^<]*)<\/title>/i);
  const description = tagVal(html, /<meta[^>]*name=["']description["'][^>]*content=["']([^"']*)["']/i);
  const h1 = tagVal(html, /<h1[^>]*>([\s\S]*?)<\/h1>/i).replace(/<[^>]+>/g, '');
  const canonical = tagVal(html, /<link[^>]*rel=["']canonical["'][^>]*href=["']([^"']*)["']/i);
  const ogTitle = tagVal(html, /<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']*)["']/i);
  const ogDesc = tagVal(html, /<meta[^>]*property=["']og:description["'][^>]*content=["']([^"']*)["']/i);
  const imgs = (html.match(/<img\b/gi) || []).length;
  const missingAlt = (html.match(/<img\b(?![^>]*\balt\s*=)[^>]*>/gi) || []).length;
  const issues = [];
  if (!title) issues.push({ sev: 'error', msg: 'Missing <title>' });
  else if (title.length > 60) issues.push({ sev: 'warn', msg: 'Title is ' + title.length + ' chars (keep under 60)' });
  else if (title.length < 20) issues.push({ sev: 'warn', msg: 'Title is only ' + title.length + ' chars (aim for 30-60)' });
  if (!description) issues.push({ sev: 'error', msg: 'Missing meta description' });
  else if (description.length > 160) issues.push({ sev: 'warn', msg: 'Description is ' + description.length + ' chars (keep under 160)' });
  if (!h1) issues.push({ sev: 'error', msg: 'Missing H1' });
  if (missingAlt) issues.push({ sev: 'warn', msg: missingAlt + ' image(s) missing alt text' });
  if (!canonical) issues.push({ sev: 'warn', msg: 'No canonical link tag' });
  if (!ogTitle) issues.push({ sev: 'warn', msg: 'No og:title (social previews will be weak)' });
  const score = Math.max(0, 100 - issues.filter(i => i.sev === 'error').length * 20 - issues.filter(i => i.sev === 'warn').length * 8);
  store('history', { url, score, issues: issues.length });
  return { ok: true, url, status: r.status, title, description, h1, canonical, ogTitle, ogDescription: ogDesc, images: imgs, missingAlt, issues, score };
}


const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && u.pathname === '/api/health') return send(res, 200, { ok: true, product: 'openseo', version: '1.0.0', time: new Date().toISOString() });
    if (req.method === 'GET' && u.pathname === '/api/history') return send(res, 200, loadAll('history'));
    if (req.method === 'POST' && u.pathname === '/api/check') {
      const body = await readBody(req);
      const out = await handleCheck(body);
      return send(res, 200, out);
    }
    if (req.method === 'GET') {
      const p = u.pathname === '/' ? '/index.html' : u.pathname;
      const fp = path.join(__dirname, p);
      if (!fp.startsWith(__dirname)) return send(res, 403, { error: 'forbidden' });
      if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
        res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
        return fs.createReadStream(fp).pipe(res);
      }
      return send(res, 404, { error: 'not found' });
    }
    return send(res, 404, { error: 'unknown route' });
  } catch (e) {
    return send(res, 500, { error: String((e && e.message) || e) });
  }
});
server.listen(PORT, () => console.log('OpenSEO listening on http://localhost:' + PORT));

