// ---- Twitch Watch Streak saver --------------------------------------------
// Scan (automatic): followed channels + extra channels -> archive VODs whose broadcast ended < 24h ago,
//   is >= 10 min long, isn't live, and that you did NOT watch live in this browser (>= liveMinutes).
//   Results fill the queue shown in the popup. Nothing plays until you press Go.
// Go: plays each queued VOD in its own small muted window until it has really played `watchMinutes`
//   (or a "saved" phrase appears), then the next one; window closes when the queue is empty.
//
// storage.local
//   streakCfg   { clientId, extraChannels:[], ignored:[], watchMinutes, liveMinutes, scanEvery, phrases:[] }
//   streakAuth  { token, userId, login, exp }
//   streakState { queue:[vod], job, running, done:{vodId:{status,at,channel,title}}, lastScan, lastError, scanning }
//   liveWatch   { login: [{start, end, secs}] }

// Built-in Twitch app (OdieChrome, Public). Client IDs aren't secret; each person still signs in with their own account.
const BUILTIN_CLIENT_ID = 'y030edwskbxscix6exqoczgzswrejc';
// Which Tab Slots tabs start muted (Settings → Mute tabs): 'all' (default), 'lurk' only, or 'none'.
self.muteFor = (cfg, kind, login) => {
  const own = cfg.perStreamer?.[(login || '').toLowerCase()]?.sound;   // per-streamer override wins
  if (own === 'mute') return true;
  if (own === 'sound') return false;
  const m = cfg.muteTabs || 'all'; return m === 'all' || (m === 'lurk' && kind === 'lurk');
};
// Per-streamer "Never auto-watch": nothing opens them on its own (clicking to watch still works).
self.noAuto = (cfg, login) => cfg.perStreamer?.[(login || '').toLowerCase()]?.auto === 'never';
const STREAK_DEFAULTS = {
  clientId: '', redirectUri: 'https://localhost:3000', extraChannels: [], ignored: [], starred: [], playStarred: false, autoLive: false, liveMaxMinutes: 15, lurk: [], lurkOn: true, focusMode: 'start', muteTabs: 'all', expiryWarn: 2, pauseLive: true, notify: true, quietOn: false, quietFrom: '23:00', quietTo: '08:00', quality: 'auto',
  watchMinutes: 10, liveMinutes: 5, scanEvery: 30,
  phrases: ['streak saved', 'saved your streak', 'streak recovered', 'streak restored'],
};
const DAY_MS = 24 * 3600 * 1000;

const lget = async (k, d) => (await chrome.storage.local.get(k))[k] ?? d;
const lset = (k, v) => chrome.storage.local.set({ [k]: v });
async function sCfg() {
  const c = { ...STREAK_DEFAULTS, ...(await lget('streakCfg', {})) };
  if (!String(c.clientId || '').trim()) c.clientId = BUILTIN_CLIENT_ID;   // blank field = built-in app
  return c;
}
async function sState() { return { queue: [], job: null, running: false, done: {}, ...(await lget('streakState', {})) }; }
const sSave = (st) => lset('streakState', st);

// Serialize state mutations so overlapping messages/alarms don't clobber each other.
let lock = Promise.resolve();
function locked(fn) { const p = lock.then(fn, fn); lock = p.catch(() => {}); return p; }

// ---- Twitch auth (user token via implicit flow) ---------------------------

const DEFAULT_REDIRECT = 'https://localhost:3000';
const stripSlash = (u) => u.trim().replace(/\/+$/, '');

// Opens Twitch's normal sign-in page in a tab. Twitch then redirects to https://localhost:3000/#access_token=…;
// we read the token from that URL and close the tab. (Avoids chrome.identity, whose generic
// "Authorization page could not be loaded" error hides Twitch's real message.)
async function streakConnect() {
  const cfg = await sCfg();
  if (!cfg.clientId) throw new Error('Enter your Client ID first');
  const redirect = (cfg.redirectUri || DEFAULT_REDIRECT).trim();
  if (!/^https?:\/\//.test(redirect)) throw new Error('Redirect URL must start with http:// or https://');
  const state = Math.random().toString(36).slice(2);
  const url = authUrl(cfg, state);
  // Register the pending sign-in BEFORE Twitch loads: on a bad request Twitch redirects back instantly.
  const tab = await chrome.tabs.create({ url: 'about:blank', active: true });
  await chrome.storage.session.set({ authPending: { tabId: tab.id, state, redirect: stripSlash(redirect), sent: url } });
  await lset('streakAuthMsg', 'Waiting for you to approve in the Twitch tab…');
  await chrome.tabs.update(tab.id, { url });
}

// Built by hand to match the link format Twitch accepted in testing: redirect_uri and scope are
// written plainly instead of percent-encoded.
function authUrl(cfg, state) {
  const id = encodeURIComponent(cfg.clientId.trim());
  const redirect = (cfg.redirectUri || DEFAULT_REDIRECT).trim();
  return `https://id.twitch.tv/oauth2/authorize?client_id=${id}&redirect_uri=${redirect}` +
         `&response_type=token&scope=user:read:follows` + (state ? `&state=${state}` : '');
}

// Validate a user token and store it. The token's own client_id is authoritative, so a mistyped
// Client ID in settings gets corrected automatically (Helix rejects a token used with another ID).
async function saveToken(token) {
  const v = await fetch('https://id.twitch.tv/oauth2/validate', { headers: { Authorization: 'OAuth ' + token } });
  if (!v.ok) throw new Error('Twitch says that token is invalid or expired — sign in again');
  const j = await v.json();
  const cfg = await sCfg();
  if (j.client_id && j.client_id !== cfg.clientId) { cfg.clientId = j.client_id === BUILTIN_CLIENT_ID ? '' : j.client_id; await lset('streakCfg', cfg); cfg.clientId = j.client_id; }
  await lset('streakAuth', { token, userId: j.user_id, login: j.login, exp: Date.now() + j.expires_in * 1000 });
  await lset('streakAuthMsg', '');
  streakScan();
  return j.login;
}

// Accepts the whole address-bar URL (…#access_token=…) or a bare token.
function tokenFromText(text) {
  text = (text || '').trim();
  const m = text.match(/access_token=([a-z0-9]+)/i);
  if (m) return m[1];
  if (/^[a-z0-9]{20,40}$/i.test(text)) return text;
  return null;
}

async function finishAuth(tabId, rawUrl) {
  const { authPending } = await chrome.storage.session.get('authPending');
  if (!authPending || authPending.tabId !== tabId || !stripSlash(rawUrl.split(/[?#]/)[0]).startsWith(authPending.redirect)) return;
  const u = new URL(rawUrl);
  const params = new URLSearchParams(u.hash.slice(1) || u.search.slice(1));
  if (!params.has('access_token') && !params.has('error')) return;
  await chrome.storage.session.remove('authPending');
  try { await chrome.tabs.remove(tabId); } catch {}
  if (params.get('error')) {
    const e = params.get('error');
    let msg = 'Twitch said: ' + (params.get('error_description') || e).replace(/\+/g, ' ');
    if (e === 'redirect_mismatch') msg += `. Link sent: ${authPending.sent}`;
    return lset('streakAuthMsg', msg);
  }
  if (params.get('state') !== authPending.state) return lset('streakAuthMsg', 'Sign-in response did not match — try Connect again');
  try { await saveToken(params.get('access_token')); }
  catch (e) { await lset('streakAuthMsg', String(e.message || e)); }
}

chrome.tabs.onUpdated.addListener((tabId, info) => { if (info.url) finishAuth(tabId, info.url); });
chrome.webNavigation?.onBeforeNavigate.addListener(d => { if (d.frameId === 0) finishAuth(d.tabId, d.url); });
chrome.webNavigation?.onErrorOccurred.addListener(d => { if (d.frameId === 0) finishAuth(d.tabId, d.url); });

// Twitch allows ~800 requests/minute per sign-in and reports what's left in Ratelimit-* headers.
// Slow down before running out; on 429 wait for the reset and retry once.
let rlRemaining = 800, rlReset = 0;
const nap = (ms) => new Promise(r => setTimeout(r, ms));
async function helix(path) {
  const cfg = await sCfg();
  const auth = await lget('streakAuth', null);
  if (!auth?.token) throw new Error('Connect your Twitch account (settings)');
  const go = () => fetch('https://api.twitch.tv/helix/' + path, {
    headers: { 'Client-Id': cfg.clientId, Authorization: 'Bearer ' + auth.token },
  });
  const now = () => Date.now() / 1000;
  if (rlRemaining < 30 && now() < rlReset) await nap(Math.min(65, rlReset - now()) * 1000 + 300);
  let r = await go();
  const note = (res) => {
    const rem = Number(res.headers?.get?.('Ratelimit-Remaining')), rs = Number(res.headers?.get?.('Ratelimit-Reset'));
    if (!Number.isNaN(rem) && res.headers?.get?.('Ratelimit-Remaining') != null) rlRemaining = rem;
    if (rs) rlReset = rs;
  };
  note(r);
  if (r.status === 429) {
    const wait = Math.max(1, Math.min(65, (rlReset || now() + 30) - now()));
    await nap(wait * 1000 + 300);
    r = await go(); note(r);
    if (r.status === 429) throw new Error('Twitch is rate-limiting requests right now; it will catch up on the next refresh');
  }
  if (r.status === 401) { await chrome.storage.local.remove('streakAuth'); throw new Error('Twitch sign-in expired — reconnect'); }
  if (!r.ok) throw new Error(`Twitch API ${path.split('?')[0]} failed (${r.status})`);
  return r.json();
}

const chunk = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));

async function pool(items, n, fn) {
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

function parseDuration(d) { // "3h2m1s"
  let s = 0;
  for (const [, n, u] of d.matchAll(/(\d+)([hms])/g)) s += Number(n) * { h: 3600, m: 60, s: 1 }[u];
  return s;
}

// ---- live-watch tracking ----------------------------------------------------

async function recordLive(login, secs) {
  login = login.toLowerCase();
  const lw = await lget('liveWatch', {});
  const list = lw[login] ||= [];
  const now = Date.now();
  const last = list[list.length - 1];
  if (last && now - last.end < 120000) { last.end = now; last.secs += secs; }
  else list.push({ start: now - secs * 1000, end: now, secs });
  for (const k of Object.keys(lw)) { lw[k] = lw[k].filter(x => now - x.end < 3 * DAY_MS); if (!lw[k].length) delete lw[k]; }
  await lset('liveWatch', lw);
}

function watchedLiveSecs(lw, login, start, end) {
  return (lw[login.toLowerCase()] || [])
    .filter(x => x.end >= start && x.start <= end)
    .reduce((s, x) => s + x.secs, 0);
}

// ---- scan -------------------------------------------------------------------

async function channelList(cfg) {
  const auth = await lget('streakAuth', null);
  if (!auth?.userId) throw new Error('Not connected to Twitch yet. Use Connect (or Finish sign-in) in Settings.');
  const chans = new Map(); // id -> {id, login, name}
  let cursor = '';
  do {
    const r = await helix(`channels/followed?user_id=${auth.userId}&first=100${cursor ? '&after=' + cursor : ''}`);
    for (const c of r.data) chans.set(c.broadcaster_id, { id: c.broadcaster_id, login: c.broadcaster_login, name: c.broadcaster_name });
    cursor = r.pagination?.cursor || '';
  } while (cursor);
  const extra = cfg.extraChannels.map(c => c.toLowerCase().replace(/^@/, '')).filter(Boolean);
  for (const part of chunk(extra, 100)) {
    const r = await helix('users?' + part.map(l => 'login=' + encodeURIComponent(l)).join('&'));
    for (const u of r.data) chans.set(u.id, { id: u.id, login: u.login, name: u.display_name });
  }
  const ignored = new Set(cfg.ignored.map(s => s.toLowerCase()));
  return [...chans.values()].filter(c => !ignored.has(c.login.toLowerCase()));
}

// Channels you keep streaks with: starred ones, plus any typed into "extra channels".
function isStarred(cfg, login) {
  login = login.toLowerCase();
  return cfg.starred.map(x => x.toLowerCase()).includes(login) ||
         cfg.extraChannels.map(x => x.toLowerCase().replace(/^@/, '')).includes(login);
}
// Go plays Twitch's own at-risk list; starred channels' recent streams only if enabled.
const playable = (cfg, v) => v.atRisk || v.restored || (cfg.playStarred && v.starred);

async function findMissed(cfg, st) {
  const chans = await channelList(cfg);
  const liveIds = new Set();
  for (const part of chunk(chans, 100)) {
    const r = await helix('streams?first=100&' + part.map(c => 'user_id=' + c.id).join('&'));
    r.data.forEach(s => liveIds.add(s.id));
  }
  const lw = await lget('liveWatch', {});
  const now = Date.now();
  const found = [];
  await pool(chans, 8, async (c) => {
    const r = await helix(`videos?user_id=${c.id}&type=archive&first=3`);
    for (const v of r.data) {
      if (liveIds.has(v.stream_id)) continue;                      // still broadcasting
      const dur = parseDuration(v.duration);
      const start = new Date(v.created_at).getTime();
      const ended = start + dur * 1000;
      if (dur < 600 || now - ended > DAY_MS) continue;             // too short / outside 24h window
      if (st.done[v.id]) continue;
      if (watchedLiveSecs(lw, c.login, start, ended) >= cfg.liveMinutes * 60) continue; // you caught it live
      found.push({ vodId: v.id, url: v.url, channel: c.name, login: c.login, title: v.title, ended, starred: isStarred(cfg, c.login) });
    }
  });
  return found;
}

// ---- Twitch's own "Watch Streaks at risk" list ------------------------------
// content-twitch.js reads the side-nav group on any twitch.tv page and reports it here.

async function storeRisk(items, info = '') {
  const prev = await lget('atRisk', null);
  const risk = { items, at: Date.now(), info };
  await lset('atRisk', risk);
  const key = (r) => (r?.items || []).map(i => i.vodId).sort().join(',');
  return key(prev) !== key(risk);
}

// Runs inside a Twitch tab (injected). Must be self-contained.
// expand: click "Show More" in Followed Channels until every channel is listed, read, then "Show Less".
async function readRiskInPage(expand) {
  const nap = (ms) => new Promise(r => setTimeout(r, ms));
  // Which side-menu section a button belongs to: the nearest heading above it.
  const sectionOf = (el) => {
    for (let a = el; a && a !== document.body; a = a.parentElement) {
      for (let p = a.previousElementSibling; p; p = p.previousElementSibling) {
        const t = (p.textContent || '').trim();
        const m = t.length < 80 && t.match(/^(Followed Channels|Recommended Channels|Live Channels|Viewers Also Watch|For You)/i);
        if (m) return m[1].toLowerCase();
      }
    }
    return '';
  };
  const inFollowed = (el) => sectionOf(el) === 'followed channels';
  let expanded = 0;
  if (expand) {
    for (let i = 0; i < 40; i++) {
      const b = [...document.querySelectorAll('[data-a-target="side-nav-show-more-button"], button')]
        .find(x => x.offsetParent && /^\s*show more\s*$/i.test(x.textContent || '') && inFollowed(x));
      if (!b) break;
      b.click(); expanded++;
      await nap(450);
    }
  }
  const g = document.querySelector('[role="group"][aria-label="Watch Streaks at risk"]');
  const more = g && g.querySelector('[data-a-target="side-nav-show-more-button"]');
  if (more) more.click();
  const items = g ? [...g.querySelectorAll('a[href*="/videos/"]')].map(a => {
    const m = (a.getAttribute('aria-label') || '').match(/streak of (\d+) streams? on (.+)$/i);
    return { vodId: (a.getAttribute('href').match(/\/videos\/(\d+)/) || [])[1], channel: m ? m[2].trim() : '', streak: m ? Number(m[1]) : null };
  }).filter(i => i.vodId) : null;
  const nav = [...document.querySelectorAll('[data-a-target="side-nav-bar"], .side-nav, #side-nav, [aria-label="For You"]')]
    .some(el => el.getBoundingClientRect().width > 150);
  const logged = document.querySelector('[data-a-target="user-menu-toggle"]') ? true
               : document.querySelector('[data-a-target="login-button"]') ? false : null;
  // Fallback: any streak-saving VOD link anywhere (channel pages build the side menu differently).
  const loose = [...new Set([...document.querySelectorAll(
      'a[href*="/videos/"][aria-label*="Streak" i], a[href*="/videos/"][class*="saveYourStreak"], [class*="saveYourStreak"] a[href*="/videos/"], a[href*="/videos/"][title*="Streak" i]')]
    .concat([...document.querySelectorAll('a[href*="/videos/"]')].filter(a => /save your streak/i.test(a.textContent || ''))))].map(a => {
    const m = (a.getAttribute('aria-label') || '').match(/streak of (\d+) streams? on (.+)$/i);
    return { vodId: (a.getAttribute('href').match(/\/videos\/(\d+)/) || [])[1], channel: m ? m[2].trim() : (a.querySelector('img')?.alt || (a.getAttribute('title') || '').replace(/save your streak/i, '').trim()), streak: m ? Number(m[1]) : null };
  }).filter(i => i.vodId);
  // Live channels in the side menu showing "Watch Streak N": streak not counted for today's stream yet.
  const liveStreaks = [];
  const xp = document.evaluate("//text()[contains(., 'Watch Streak')]", document.body, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
  for (let i = 0; i < xp.snapshotLength; i++) {
    const a = xp.snapshotItem(i).parentElement?.closest('a[href]');
    const m = a && (a.getAttribute('href') || '').match(/^\/([a-z0-9_]{3,25})\/?$/i);
    if (!m) continue;
    const k = (a.textContent || '').match(/Watch Streak\s*(\d+)/i);
    const name = (a.querySelector('[data-a-target="side-nav-title"], [title]')?.getAttribute('title') || a.querySelector('p')?.textContent || m[1]).trim();
    if (!liveStreaks.some(x => x.login === m[1].toLowerCase())) liveStreaks.push({ login: m[1].toLowerCase(), name, streak: k ? Number(k[1]) : null });
  }
  if (expanded) {   // put the side menu back the way it was
    const less = [...document.querySelectorAll('[data-a-target="side-nav-show-less-button"], button')]
      .find(x => x.offsetParent && /^\s*show less\s*$/i.test(x.textContent || '') && inFollowed(x));
    if (less) less.click();
  }
  return { items: items ?? (loose.length ? loose : null), nav, logged, url: location.pathname, more: !!more, liveStreaks, expanded };
}

// Read the list from Twitch tabs you already have open.
async function readOpenTabs(expand = true) {
  const st = await sState();
  const tabs = await chrome.tabs.query({ url: 'https://www.twitch.tv/*' });
  const out = [];
  for (const t of tabs) {
    if (t.id === st.job?.tabId || t.discarded) continue;
    try {
      let [r] = await chrome.scripting.executeScript({ target: { tabId: t.id }, func: readRiskInPage, args: [expand] });
      if (r?.result?.more) { await new Promise(x => setTimeout(x, 800)); [r] = await chrome.scripting.executeScript({ target: { tabId: t.id }, func: readRiskInPage, args: [false] }); }
      if (r?.result) { out.push(r.result); break; }   // one fully-read tab is enough
    } catch {}
  }
  return out;
}

// Open twitch.tv in a small background window just long enough to read the list.
async function checkAtRisk() {
  if (!(await self.tsCanOpen())) throw new Error('Two Tab Slots windows are already open, so the Twitch list check waits (open a Twitch tab to check now)');
  const win = await chrome.windows.create({ url: 'https://www.twitch.tv/', focused: false, width: 1280, height: 800, type: 'normal' });
  await self.tsTrack(win.id);
  const tabId = win.tabs[0].id;
  await chrome.storage.session.set({ riskCheckTab: tabId });
  try {
    const msg = await new Promise((resolve, reject) => {
      const t = setTimeout(() => { done(); reject(new Error('Could not read Twitch’s “Save your Streak” list (page did not load in time)')); }, 35000);
      const fn = (m, sender) => { if (m?.cmd === 'atRiskReport' && sender.tab?.id === tabId) { done(); resolve(m); } };
      function done() { clearTimeout(t); chrome.runtime.onMessage.removeListener(fn); }
      chrome.runtime.onMessage.addListener(fn);
    });
    if (msg.loggedIn === false) throw new Error('You are not logged in to twitch.tv in this browser');
    await storeRisk(msg.items, `background check of twitch.tv: side menu ${msg.nav ? 'found' : 'NOT found'}, at-risk section ${msg.found ? 'found' : 'not found'}`);
    return lget('atRisk', null);
  } finally {
    await chrome.storage.session.remove('riskCheckTab');
    try { await chrome.windows.remove(win.id); } catch {}
  }
}

// opts.window: allowed to open the background check window if the list is stale.
// Refresh the list. Slow work (reading Twitch tabs, Twitch API) happens OUTSIDE the lock, so Go,
// Skip, ✕ etc. never wait behind a refresh; the lock is only held for the quick merge at the end.
let scanInFlight = null;
function streakScan(opts = {}) {
  if (scanInFlight && !opts.window && !opts.force) return scanInFlight;
  const run = (async () => {
    await lset('scanningFlag', true);
    try { await doScan(opts); } finally { await lset('scanningFlag', false); }
  })();
  scanInFlight = run.finally(() => { if (scanInFlight === p) scanInFlight = null; });
  const p = scanInFlight;
  return p;
}

async function doScan(opts) {
  let risk = await lget('atRisk', null);
  const errors = [];
  if (opts.window) {
    const reads = await readOpenTabs();
    if (reads.some(r => r.nav)) {
      const ls = new Map(); reads.forEach(r => (r.liveStreaks || []).forEach(x => ls.set(x.login, x)));
      await lset('liveStreaks', { items: [...ls.values()], at: Date.now(), deepAt: Date.now() });
    }
    const seen = reads.filter(r => r.items);
    if (seen.length) {
      const map = new Map(); seen.forEach(r => r.items.forEach(i => map.set(i.vodId, i)));
      await storeRisk([...map.values()], `read from your open Twitch tab (${seen[0].url})`);
      risk = await lget('atRisk', null);
    } else if (reads.some(r => r.nav && r.logged === true)) {
      await storeRisk([], `read from your open Twitch tab (${reads[0].url}): side menu found, no “Save your Streak” entries`);
      risk = await lget('atRisk', null);
    } else {
      try { risk = await checkAtRisk(); } catch (e) { errors.push(String(e.message || e)); }
    }
  }
  if (!(await chrome.storage.session.get('authPending')).authPending) await lset('streakAuthMsg', '');

  // --- Twitch API work, unlocked ---
  const cfg0 = await sCfg();
  const auth = await lget('streakAuth', null);
  let found = [];
  const lastOther = await lget('otherScanAt', 0);
  if (auth?.userId && (opts.window || opts.force || Date.now() - lastOther > 10 * 60000)) {
    try { found = await findMissed(cfg0, await sState()); await lset('otherScanAt', Date.now()); } catch (e) { errors.push(String(e.message || e)); }
  }
  const riskItems = risk?.items || [];
  if (auth?.token) {
    const ends = await lget('vodEnds', {});
    const snap = await sState();
    const ids = new Set([...snap.queue.map(v => v.vodId), ...found.map(v => v.vodId), ...riskItems.map(r => r.vodId)]);
    const known = new Map([...snap.queue, ...found].map(v => [v.vodId, v.ended]));
    const need = [...ids].filter(id => known.get(id) == null && ends[id] == null);
    try {
      for (const part of chunk(need, 100)) {
        const r = await helix('videos?' + part.map(i => 'id=' + i).join('&'));
        for (const v of r.data) ends[v.id] = new Date(v.created_at).getTime() + parseDuration(v.duration) * 1000;
      }
    } catch (e) { errors.push(String(e.message || e)); }
    for (const [k, t] of Object.entries(ends)) if (Date.now() - t > 3 * DAY_MS) delete ends[k];
    await lset('vodEnds', ends);
  }
  const ends = await lget('vodEnds', {});

  // --- quick merge, locked ---
  return locked(async () => {
    const cfg = await sCfg();
    const st = await sState();
    const now = Date.now();
    const riskIds = new Set(riskItems.map(i => i.vodId));
    const byId = new Map();
    for (const v of st.queue) byId.set(v.vodId, v);
    for (const v of found) byId.set(v.vodId, { ...(byId.get(v.vodId) || {}), ...v });
    for (const r of riskItems) {
      const ex = byId.get(r.vodId) || { vodId: r.vodId, url: `https://www.twitch.tv/videos/${r.vodId}`,
        channel: r.channel, login: r.channel.toLowerCase(), title: '', ended: null };
      byId.set(r.vodId, { ...ex, streak: r.streak, channel: ex.channel || r.channel, fromRisk: true });
    }
    for (const v of byId.values()) if (v.ended == null && ends[v.vodId]) v.ended = ends[v.vodId];
    const ignored = new Set(cfg.ignored.map(x => x.toLowerCase()));
    st.queue = [...byId.values()]
      .map(v => ({ ...v, atRisk: riskIds.has(v.vodId), starred: isStarred(cfg, v.login) }))
      .filter(v => v.vodId !== st.job?.vodId && !st.done[v.vodId] && !ignored.has(v.login))
      // Came from Twitch's at-risk list and Twitch dropped it (streak saved) -> gone, unless you restored it.
      .filter(v => v.atRisk || v.restored || (!v.fromRisk && v.ended != null && now - v.ended < DAY_MS))
      .sort((a, b) => (b.atRisk - a.atRisk) || ((a.ended ?? Infinity) - (b.ended ?? Infinity)));   // most urgent first
    st.lastError = errors.join(' · ');
    st.riskAt = risk?.at || null;
    st.riskInfo = risk?.info || '';
    st.scanning = false;
    st.lastScan = now;
    for (const [id, d] of Object.entries(st.done)) if (now - d.at > 3 * DAY_MS) delete st.done[id];
    // The VOD playing came from Twitch's at-risk list, and a fresh read no longer lists it: already saved.
    const freshRisk = risk && now - risk.at < 2 * 60000;
    const stale = st.job && st.job.fromRisk && !st.job.restored && freshRisk && !riskIds.has(st.job.vodId);
    await sSave(st);
    if (stale) return 'stale';
    if (st.running && !st.job) await streakNext();
  }).then(async (r) => { if (r === 'stale') await streakFinish('skipped: Twitch shows this streak already saved'); });
}

// ---- runner -------------------------------------------------------------------

async function streakTab(st) {
  for (const id of [st.job?.tabId, (await chrome.storage.session.get('streakTabId')).streakTabId]) {
    if (id == null) continue;
    try { return await chrome.tabs.get(id); } catch {}
  }
  return null;
}

async function closeRunner(st) {
  const tab = await streakTab(st);
  await chrome.alarms.clear('streak-cap');
  await chrome.storage.session.remove('streakTabId');
  if (tab) { try { await chrome.windows.remove(tab.windowId); } catch {} }
}

// One player at a time: Twitch only counts a window you can see, so two players on screen at once means
// one of them is covered and neither may count. Live streaks go first (the stream can end; a missed
// stream can be saved for 24 h), so VODs wait while auto-watch is watching one.
async function liveBusy() {
  const ls = await lget('liveState', {});
  if (!ls.job && ls.waitCap && ls.queue?.length) return true;   // a live streak is waiting for a window: it goes first
  if (!ls.job || ls.job.owned) return false;
  try { await chrome.tabs.get(ls.job.tabId); return true; } catch { return false; }
}
// Auto-watch is starting a live streak: put the VOD that's playing back at the front and close its window.
self.streakYield = () => locked(async () => {
  const st = await sState();
  if (!st.job || st.job.owned) return;
  const { tabId, watched, startedAt, paused, ...item } = st.job;
  st.queue.unshift(item);
  st.job = null; st.waitLive = true;
  await sSave(st);
  await closeRunner(st);
});
// Auto-watch has nothing left: carry on with the VODs.
self.streakResume = () => locked(async () => {
  const st = await sState();
  if (st.running && !st.job) await streakNext();
});

async function streakNext() {
  const st = await sState();
  const cfg = await sCfg();
  if (await liveBusy()) { st.job = null; st.waitLive = true; await sSave(st); await closeRunner(st); return; }   // live streak first
  st.waitLive = false;
  // drop anything that expired while waiting
  st.queue = st.queue.filter(v => v.atRisk || v.ended == null || Date.now() - v.ended < DAY_MS);
  const idx = st.queue.findIndex(v => playable(cfg, v));
  const vod = idx >= 0 ? st.queue.splice(idx, 1)[0] : null;
  if (!vod) {
    st.job = null; st.running = false;
    await sSave(st);
    await closeRunner(st);
    return;
  }
  let tab = await streakTab(st);
  if (tab) {
    await chrome.tabs.update(tab.id, { url: await self.withQuality(vod.url, vod.login), muted: self.muteFor(cfg, 'player', vod.login) });
  } else {
    if (!(await self.tsCanOpen())) {   // window limit reached: wait (the sweep tries again every minute)
      st.queue.unshift(vod); st.job = null; st.waitCap = true;
      await sSave(st);
      return;
    }
    const win = await chrome.windows.create({ url: await self.withQuality(vod.url, vod.login), focused: cfg.focusMode !== 'off', width: 720, height: 460, type: 'normal' });
    await self.tsTrack(win.id);
    tab = win.tabs[0];
    await chrome.tabs.update(tab.id, { muted: self.muteFor(cfg, 'player', vod.login) });
  }
  await chrome.storage.session.set({ streakTabId: tab.id });
  if (cfg.focusMode !== 'off') { try { await chrome.windows.update(tab.windowId, { focused: true, state: 'normal' }); } catch {} }
  st.job = { ...vod, tabId: tab.id, watched: 0, startedAt: Date.now() }; st.waitCap = false;
  await sSave(st);
  chrome.alarms.create('streak-cap', { delayInMinutes: Math.max(1, cfg.watchMinutes * 3) });
}

const streakFinish = (status) => locked(async () => {
  const st = await sState();
  if (!st.job) return;
  const { tabId, watched, startedAt, owned, ...item } = st.job;
  st.done[st.job.vodId] = { status, at: Date.now(), channel: st.job.channel, title: st.job.title, item };
  if (!/skipped|removed|gave up/.test(status)) recordDaily('saved');
  st.job = null;
  await sSave(st);
  await chrome.alarms.clear('streak-cap');
  if (owned) await chrome.storage.session.remove('streakTabId');   // you're using that tab: leave it, next one gets its own window
  if (st.running) await streakNext(); else await closeRunner(st);
});

async function streakGo() {
  // Start right away with what's already listed; refresh in the background and pick up anything new.
  let started = false;
  await locked(async () => {
    const st = await sState(); const cfg = await sCfg();
    st.running = true;
    // add at-risk entries we've already read from Twitch, without waiting for a full refresh
    const risk = await lget('atRisk', null);
    // An old list may hold streaks you've saved since (phone, other computer): read Twitch again first.
    if (!risk || Date.now() - risk.at > 10 * 60000) { await sSave(st); return; }
    for (const r of risk?.items || []) {
      if (st.done[r.vodId] || st.job?.vodId === r.vodId || st.queue.some(v => v.vodId === r.vodId)) continue;
      st.queue.push({ vodId: r.vodId, url: `https://www.twitch.tv/videos/${r.vodId}`, channel: r.channel, login: (r.channel || '').toLowerCase(),
                      title: '', ended: null, streak: r.streak, fromRisk: true, atRisk: true, starred: isStarred(cfg, r.channel || '') });
    }
    await sSave(st);
    if (!st.job && st.queue.some(v => playable(cfg, v) && (v.atRisk || v.restored || v.ended == null || Date.now() - v.ended < DAY_MS))) { await streakNext(); started = true; }
  });
  // live "Watch Streak" channels go to the live window
  const lsr = await lget('liveStreaks', null);
  if (lsr && Date.now() - lsr.at < 20 * 60000 && self.liveQueueLogins) await self.liveQueueLogins(lsr.items);
  const scan = streakScan({ window: true }).then(async () => {   // plays at the end if nothing was playing yet
    // the refresh reads your whole Followed Channels list; queue any live streaks it found
    const fresh = await lget('liveStreaks', null);
    if (fresh && Date.now() - fresh.at < 20 * 60000 && self.liveQueueLogins) await self.liveQueueLogins(fresh.items);   // you pressed Go
  });
  if (!started) await scan;
}

const streakStop = () => locked(async () => {
  const st = await sState();
  const owned = st.job?.owned;
  if (st.job) st.queue.unshift({ ...st.job, tabId: undefined, watched: undefined, owned: undefined }); // keep it in the list
  st.job = null; st.running = false;
  await sSave(st);
  if (owned) { await chrome.storage.session.remove('streakTabId'); await chrome.alarms.clear('streak-cap'); }   // leave your tab alone
  await closeRunner(st);
});

const streakRemove = (vodId) => locked(async () => {
  const st = await sState();
  const v = st.queue.find(x => x.vodId === vodId);
  st.queue = st.queue.filter(x => x.vodId !== vodId);
  if (v) st.done[vodId] = { status: 'removed', at: Date.now(), channel: v.channel, title: v.title, item: v };
  await sSave(st);
});

const streakStar = (login) => locked(async () => {
  const cfg = await sCfg();
  const l = login.toLowerCase();
  cfg.starred = cfg.starred.some(x => x.toLowerCase() === l) ? cfg.starred.filter(x => x.toLowerCase() !== l) : [...cfg.starred, l];
  await lset('streakCfg', cfg);
  const st = await sState();
  st.queue = st.queue.map(v => ({ ...v, starred: isStarred(cfg, v.login) }));
  await sSave(st);
});

// Clicked in the popup: play this one now, in front, with sound.
const streakPlayNow = (vodId) => locked(async () => {
  const st = await sState();
  if (st.job?.vodId !== vodId) {
    const i = st.queue.findIndex(v => v.vodId === vodId);
    if (i < 0) return false;
    const [v] = st.queue.splice(i, 1);
    if (st.job) { const { tabId, watched, startedAt, ...rest } = st.job; st.queue.unshift(rest); st.job = null; }
    st.queue.unshift({ ...v, restored: true });   // restored = playable even if it came from the "other" list
    st.running = true;
    await sSave(st);
    await streakNext();
  }
  const tab = await streakTab(await sState());
  if (tab) {
    await locked(async () => { const x = await sState(); if (x.job) { x.job.owned = true; await sSave(x); } });   // you chose to watch it: never reuse this tab
    await self.tsOwn(tab.windowId);
    await chrome.tabs.update(tab.id, { active: true, muted: false });
    await chrome.windows.update(tab.windowId, { focused: true, state: 'normal' });
  }
  return true;
});

// Reset hidden: bring back everything removed with ✕ and un-ignore all channels.
const streakResetHidden = () => locked(async () => {
  const st = await sState();
  const gone = [];
  for (const [id, d] of Object.entries(st.done)) if (d.status === 'removed') { delete st.done[id]; gone.push(id); }
  if (gone.length) self.syncTomb?.(gone);
  await sSave(st);
  const cfg = await sCfg();
  const n = cfg.ignored.length; cfg.ignored = [];
  await lset('streakCfg', cfg);
  return n;
});

// Undo a skip/remove/finish: put the stream back in the list.
const streakRestore = (vodId) => locked(async () => {
  const st = await sState();
  const d = st.done[vodId];
  if (!d) return false;
  delete st.done[vodId];
  self.syncTomb?.([vodId]);
  const item = d.item || { vodId, url: `https://www.twitch.tv/videos/${vodId}`, channel: d.channel, login: (d.channel || '').toLowerCase(), title: d.title || '' };
  // At-risk / played ones come back as "play this"; plain "other" streams just become visible again.
  const wasOther = !item.atRisk && !item.fromRisk && item.ended != null && d.status === 'removed';
  if (!st.queue.some(v => v.vodId === vodId) && st.job?.vodId !== vodId) st.queue.unshift(wasOther ? { ...item } : { ...item, restored: true });
  await sSave(st);
  return true;
});

const streakIgnore = (login) => locked(async () => {
  const cfg = await sCfg();
  if (!cfg.ignored.includes(login)) cfg.ignored.push(login);
  await lset('streakCfg', cfg);
  const st = await sState();
  st.queue = st.queue.filter(v => v.login !== login);
  await sSave(st);
});

async function streakSchedule() {
  const cfg = await sCfg();
  await chrome.alarms.clear('streak-scan');
  if (cfg.scanEvery > 0) chrome.alarms.create('streak-scan', { delayInMinutes: 1, periodInMinutes: cfg.scanEvery });
}

chrome.alarms.onAlarm.addListener(a => {
  if (a.name === 'streak-scan') self.amMain?.().then(m => { if (m !== false) streakScan(); });  // scheduled check: main computer only
  if (a.name === 'streak-cap') streakFinish('gave up (never played)');
});

chrome.storage.onChanged.addListener((c, area) => {
  if (area === 'local' && c.streakCfg && c.streakCfg.oldValue?.scanEvery !== c.streakCfg.newValue?.scanEvery) streakSchedule();
});
chrome.runtime.onInstalled.addListener(streakSchedule);
chrome.runtime.onStartup.addListener(async () => {
  await streakSchedule();
  const st = await sState();
  if (st.job) { st.queue.unshift({ ...st.job, tabId: undefined }); st.job = null; await sSave(st); }
  if (st.running) setTimeout(() => locked(streakNext), 5000); // resume an interrupted run
  setTimeout(streakScan, 8000);
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const st = await sState();
  if (st.job?.tabId === tabId) await streakStop(); // closing the runner window = stop
});

// A player tab that isn't in front asks to be brought forward ("Keep in front" mode).
// Only one window can be focused: the Streak Saver run wins, then auto-watch. Throttled.
let lastFocusAt = 0;
async function focusOwnerTab() {
  const st = await sState();
  if (st.job?.tabId != null) return st.job.tabId;
  const ls = await lget('liveState', {});
  return ls.job?.tabId ?? null;
}
// Is the sender's window really the focused one (and its tab the active one)? Chrome's window state is
// the reliable source; the page's own document.hasFocus() can be wrong.
// ---- Window bookkeeping ----
// Every window Tab Slots opens is remembered. A player tab becomes "yours" only when you pick it in the popup
// (Watch now / ▶) or unmute the tab yourself; then Tab Slots leaves it alone. Clicking or scrolling in it doesn't.
// Anything else it opened that is no longer in use gets closed (sweep), so windows never pile up.
self.tsTrack = async (winId) => {
  const { tsWins = [] } = await chrome.storage.session.get('tsWins');
  if (!tsWins.includes(winId)) await chrome.storage.session.set({ tsWins: [...tsWins, winId] });
};
self.tsUntrack = async (winId) => {
  const { tsWins = [] } = await chrome.storage.session.get('tsWins');
  await chrome.storage.session.set({ tsWins: tsWins.filter(w => w !== winId) });
};
// A window you took over: never closed by the sweep, but it still counts toward the window limit.
self.tsOwn = async (winId) => {
  await self.tsUntrack(winId);
  const { tsOwned = [] } = await chrome.storage.session.get('tsOwned');
  if (!tsOwned.includes(winId)) await chrome.storage.session.set({ tsOwned: [...tsOwned, winId] });
};
// ---- Window limit ----
// At most MAX_WINDOWS Tab Slots windows at once (players, the lurk window, ones you took over).
// When that many are open, nothing new opens: it waits and tries again every minute. Live streaks go
// first, then VODs, then lurking. Catching up later is fine; windows covering each other count for nothing.
const MAX_WINDOWS = 2;
self.tsWindowCount = async () => {
  const { tsWins = [], tsOwned = [] } = await chrome.storage.session.get(['tsWins', 'tsOwned']);
  let n = 0; const ownedLeft = [];
  for (const w of tsWins) { try { await chrome.windows.get(w); n++; } catch {} }
  for (const w of tsOwned) { try { await chrome.windows.get(w); n++; ownedLeft.push(w); } catch {} }
  if (ownedLeft.length !== tsOwned.length) await chrome.storage.session.set({ tsOwned: ownedLeft });
  return n;
};
// free: windows that will close as part of this step (e.g. moving the only lurk tab out of the lurk window)
self.tsCanOpen = async (free = 0) => { await self.tsSweep(); return (await self.tsWindowCount()) - free < MAX_WINDOWS; };
async function markOwned(tabId) {
  let hit = false;
  await locked(async () => { const st = await sState(); if (st.job?.tabId === tabId && !st.job.owned) { st.job.owned = true; hit = true; await sSave(st); } });
  if (await self.liveTookOver?.(tabId)) hit = true;
  if (hit) { try { const t = await chrome.tabs.get(tabId); await self.tsOwn(t.windowId); } catch {} }
}
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.mutedInfo && !info.mutedInfo.muted && info.mutedInfo.reason === 'user') markOwned(tabId);   // you unmuted it
});
// Close Tab Slots windows that nothing is using any more.
self.tsSweep = async () => {
  const { tsWins = [] } = await chrome.storage.session.get('tsWins');
  if (!tsWins.length) return;
  const keepTabs = new Set();
  const st = await sState(), ls = await lget('liveState', {}), k = await lget('lurkState', {});
  if (st.job?.tabId != null) keepTabs.add(st.job.tabId);
  const { streakTabId, riskCheckTab } = await chrome.storage.session.get(['streakTabId', 'riskCheckTab']);
  if (streakTabId != null) keepTabs.add(streakTabId);
  if (riskCheckTab != null) keepTabs.add(riskCheckTab);
  if (ls.job?.tabId != null) keepTabs.add(ls.job.tabId);
  for (const t of Object.values(k.tabs || {})) keepTabs.add(t.tabId);
  const still = [];
  for (const w of tsWins) {
    let win; try { win = await chrome.windows.get(w, { populate: true }); } catch { continue; }   // already gone
    if (win.tabs?.some(t => keepTabs.has(t.id))) { still.push(w); continue; }
    try { await chrome.windows.remove(w); } catch {}
  }
  await chrome.storage.session.set({ tsWins: still });
};
chrome.alarms.create('ts-sweep', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== 'ts-sweep') return;
  await self.tsSweep();
  // retry what was held back by the window limit: live streaks first, then VODs
  await self.liveRetry?.();
  const st = await sState();
  if (st.running && !st.job && st.waitCap) await self.streakResume();
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.cmd !== 'amIInFront') return false;
  (async () => {
    try {
      const w = await chrome.windows.get(sender.tab.windowId);
      reply(!!(w.focused && w.state !== 'minimized' && sender.tab.active));
    } catch { reply(false); }
  })();
  return true;
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.cmd !== 'wantFocus') return false;
  (async () => {
    const cfg = await sCfg();
    if (cfg.focusMode !== 'keep' || Date.now() - lastFocusAt < 15000) return reply(false);
    if (sender.tab?.id == null || sender.tab.id !== await focusOwnerTab()) return reply(false);
    lastFocusAt = Date.now();
    try {
      await chrome.tabs.update(sender.tab.id, { active: true });
      await chrome.windows.update(sender.tab.windowId, { focused: true, state: 'normal' });
    } catch {}
    reply(true);
  })();
  return true;
});

// (alerts.js owns the toolbar count)
const STREAK_CMDS = new Set(['streakHello', 'streakProgress', 'streakSaved', 'liveWatch', 'streakScan', 'streakGo',
  'streakSkip', 'streakStop', 'streakRemove', 'streakIgnore', 'streakUnignore', 'streakConnect', 'streakDisconnect', 'streakStatus', 'streakAuthUrl', 'streakPaste', 'streakStar', 'riskHello', 'atRiskReport', 'bonusClaimed', 'streakRestore', 'streakPlayNow', 'streakResetHidden']);

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!STREAK_CMDS.has(msg?.cmd)) return false;
  (async () => {
    try {
      const st = await sState();
      const cfg = await sCfg();
      const mine = st.job && sender.tab?.id === st.job.tabId && msg.vodId === st.job.vodId;
      switch (msg.cmd) {
        case 'streakHello':
          return reply(mine ? { active: true, phrases: cfg.phrases, watched: st.job.watched, focusMode: cfg.focusMode } : { active: false });
        case 'streakProgress':
          if (mine) {
            await locked(async () => { const s = await sState(); if (s.job) { s.job.watched = msg.watched; s.job.paused = !!msg.paused; await sSave(s); } });
            if (msg.watched >= cfg.watchMinutes * 60) await streakFinish(`watched ${cfg.watchMinutes} min`);
          }
          return reply(true);
        case 'streakSaved': if (mine) await streakFinish('saved (Twitch confirmed)'); return reply(true);
        case 'liveWatch':
          if (sender.tab?.id !== st.job?.tabId) await recordLive(msg.login, msg.secs);
          return reply(true);
        case 'streakScan': await streakScan({ window: !!msg.window, force: !!msg.force }); return reply(true);
        case 'streakGo': await streakGo(); return reply(true);
        case 'streakSkip': await streakFinish('skipped'); return reply(true);
        case 'streakStop': await streakStop(); return reply(true);
        case 'streakRemove': await streakRemove(msg.vodId); return reply(true);
        case 'streakRestore': return reply(await streakRestore(msg.vodId));
        case 'streakPlayNow': return reply(await streakPlayNow(msg.vodId));
        case 'streakResetHidden': { const n = await streakResetHidden(); await streakScan({ force: true }); return reply(n); }
        case 'bonusClaimed': {
          const c = await lget('claimStats', { total: 0, today: 0, day: '', last: null });
          const day = new Date().toDateString();
          if (c.day !== day) { c.day = day; c.today = 0; }
          c.total++; c.today++; c.last = { channel: msg.channel, at: Date.now() };
          recordDaily('bonuses');
          const log = await lget('claimLog', []);
          log.push({ ch: String(msg.channel || '').toLowerCase(), at: Date.now() });
          await lset('claimLog', log.slice(-60));
          await lset('claimStats', c);
          return reply(true);
        }
        case 'riskHello': {
          const { riskCheckTab } = await chrome.storage.session.get('riskCheckTab');
          return reply({ checker: sender.tab?.id === riskCheckTab });
        }
        case 'atRiskReport': {
          const { riskCheckTab } = await chrome.storage.session.get('riskCheckTab');
          const st2 = await sState();
          const { streakTabId } = await chrome.storage.session.get('streakTabId');
          const fromRunner = sender.tab?.id === st2.job?.tabId || sender.tab?.id === streakTabId;
          if (Array.isArray(msg.liveStreaks) && msg.nav && !fromRunner) {
            // merge: the visible list can't see channels below "Show More", so keep recent deep-read finds
            const prev = await lget('liveStreaks', null);
            const keep = prev && Date.now() - prev.at < 15 * 60000 ? prev.items : [];
            const m = new Map(keep.map(x => [x.login, x])); msg.liveStreaks.forEach(x => m.set(x.login, x));
            await lset('liveStreaks', { items: [...m.values()], at: prev && keep.length ? prev.at : Date.now(), deepAt: prev?.deepAt || null });
          }
          if (sender.tab?.id !== riskCheckTab && !fromRunner && msg.loggedIn !== false && msg.sure) {
            if (await storeRisk(msg.items, 'read from a Twitch page you had open')) streakScan();
          }
          return reply(true);
        }
        case 'streakStar': await streakStar(msg.login); return reply(true);
        case 'streakIgnore': await streakIgnore(msg.login); return reply(true);
        case 'streakUnignore':
          cfg.ignored = cfg.ignored.filter(l => l !== msg.login); await lset('streakCfg', cfg); return reply(true);
        case 'streakConnect': await streakConnect(); return reply({ ok: true });
        case 'streakAuthUrl': return reply({ url: cfg.clientId ? authUrl(cfg) : '' });
        case 'streakPaste': {
          const token = tokenFromText(msg.text);
          const fail = async (m) => { await lset('streakAuthMsg', m); reply({ error: m }); };
          if (!token) return fail('No access_token found — paste the whole address from the Twitch tab');
          // Learn the redirect URL (protocol, host, port, path) from the address Twitch sent back to.
          const m = String(msg.text).trim().match(/^(https?:\/\/[^?#\s]+?)\/?[?#]/i);
          if (m) { const c = await sCfg(); c.redirectUri = m[1]; await lset('streakCfg', c); }
          try { return reply({ ok: true, login: await saveToken(token) }); }
          catch (e) { return fail(String(e.message || e)); }
        }
        case 'streakDisconnect': await chrome.storage.local.remove('streakAuth'); return reply(true);
        case 'streakStatus': {
          const auth = await lget('streakAuth', null);
          const cs = self.combinedStats ? await self.combinedStats() : null;
          const lsr = await lget('liveStreaks', null);
          const lstate = await lget('liveState', {});
          const today = new Date().toDateString();
          const counted = new Set(Object.values(lstate.done || {}).filter(d => /streak counted/.test(d.status) && new Date(d.at).toDateString() === today).map(d => (d.login || d.name || '').toLowerCase()));
          const pendingLive = lsr && Date.now() - lsr.at < 20 * 60000 ? lsr.items.filter(x => !counted.has(x.login) && !counted.has((x.name || '').toLowerCase())) : [];
          return reply({ ...st, scanning: !!(await lget('scanningFlag', false)), pendingLive, liveJob: lstate.job || null, claim: cs ? cs.claim : await lget('claimStats', null), computers: cs?.computers || 1, autoClaim: (await lget('autoClaim', true)) !== false, login: auth?.login || null, redirect: cfg.redirectUri || DEFAULT_REDIRECT, authMsg: await lget('streakAuthMsg', '') });
        }
      }
    } catch (e) {
      reply({ error: String(e.message || e) });
    }
  })();
  return true;
});

// One-time switch: "keep in front" was too pushy as a default; start-on-top is the new default.
chrome.runtime.onInstalled.addListener(async () => {
  const { focusMigrated } = await chrome.storage.local.get('focusMigrated');
  if (focusMigrated) return;
  const { streakCfg: c = {} } = await chrome.storage.local.get('streakCfg');
  if (!c.focusMode || c.focusMode === 'keep') await chrome.storage.local.set({ streakCfg: { ...c, focusMode: 'start' } });
  await chrome.storage.local.set({ focusMigrated: true });
});

// Default redirect is now https://localhost:3000; move anyone still on the old default over once.
chrome.runtime.onInstalled.addListener(async () => {
  const { redirectMigrated } = await chrome.storage.local.get('redirectMigrated');
  if (redirectMigrated) return;
  const { streakCfg: c = {} } = await chrome.storage.local.get('streakCfg');
  if (!c.redirectUri || c.redirectUri === 'http://localhost') await chrome.storage.local.set({ streakCfg: { ...c, redirectUri: 'https://localhost:3000' } });
  await chrome.storage.local.set({ redirectMigrated: true });
});

// Every 10 minutes, if a Twitch tab is open: expand Followed Channels and read every "Watch Streak" badge.
chrome.alarms.create('deep-read', { periodInMinutes: 10 });
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name !== 'deep-read') return;
  if ((await self.amMain?.()) === false) return;   // main computer only
  const reads = await readOpenTabs(true);
  if (!reads.length) return;
  const ls = new Map(); reads.forEach(r => (r.liveStreaks || []).forEach(x => ls.set(x.login, x)));
  if (reads.some(r => r.nav)) await lset('liveStreaks', { items: [...ls.values()], at: Date.now(), deepAt: Date.now() });
});
