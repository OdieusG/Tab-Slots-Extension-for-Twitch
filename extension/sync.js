// ---- Sync between computers (Chrome account sync, chrome.storage.sync) ----------
// Settings: scalars in "cfg", each name list in its own item (8 KB per-item limit).
// Progress: "doneSync" = { id: [type, at, name] }  type s = streak handled, l = live streak (id prefixed L), r = restored (tombstone)
// The Twitch sign-in token is never synced.

const SYNC_LISTS = ['starred', 'lurk', 'ignored', 'extraChannels'];
const SYNC_SCALARS = ['clientId', 'redirectUri', 'watchMinutes', 'liveMinutes', 'scanEvery', 'phrases', 'playStarred',
  'autoLive', 'liveMaxMinutes', 'lurkOn', 'focusMode', 'notify', 'quietOn', 'quietFrom', 'quietTo', 'quality', 'muteTabs', 'expiryWarn', 'perStreamer', 'pauseLive'];
const pick = (o, ks) => Object.fromEntries(ks.filter(k => k in o).map(k => [k, o[k]]));
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// Lists sync per list with the time you last CHANGED it ("l_<name>" = { v: [...], at }), so a computer
// that hasn't caught up can't overwrite a newer list. Scalar settings still sync as one "cfg" item.
let pulledLists = {};   // JSON of list values we just wrote from sync (so they don't count as local edits)
async function listAt() { return (await chrome.storage.local.get('listAt')).listAt || {}; }
const listVal = (x) => Array.isArray(x) ? { v: x, at: 0 } : (x && Array.isArray(x.v) ? x : null);

async function pushCfg() {
  const { streakCfg: c = {} } = await chrome.storage.local.get('streakCfg');
  const cur = await chrome.storage.sync.get(['cfg', ...SYNC_LISTS.map(k => 'l_' + k)]);
  const at = await listAt();
  const out = {};
  const sc = pick(c, SYNC_SCALARS);
  if (!same(cur.cfg, sc)) out.cfg = sc;
  for (const k of SYNC_LISTS) {
    const remote = listVal(cur['l_' + k]);
    const mine = c[k] || [];
    if (same(remote?.v, mine)) continue;
    // only publish a list this computer actually changed more recently than the account's copy
    if (!remote || (at[k] || 0) > (remote.at || 0)) out['l_' + k] = { v: mine, at: at[k] || Date.now() };
  }
  if (Object.keys(out).length) {
    out.cfgAt = Date.now();
    try { await chrome.storage.sync.set(out); await lset('syncInfo', { at: Date.now(), ok: true }); }
    catch (e) { await lset('syncInfo', { at: Date.now(), ok: false, error: String(e.message || e) }); }
  }
}

async function pullCfg() {
  const cur = await chrome.storage.sync.get(null);
  if (!cur.cfgAt) return false;
  const { streakCfg: c = {} } = await chrome.storage.local.get('streakCfg');
  const at = await listAt();
  const merged = { ...c, ...(cur.cfg || {}) };
  let atChanged = false;
  for (const k of SYNC_LISTS) {
    const remote = listVal(cur['l_' + k]);
    if (!remote) continue;
    const mine = c[k] || [];
    // Old-format entry from an earlier build (no change time): never let it empty a list we have.
    if (!remote.at) {
      if (mine.length) continue;
      merged[k] = remote.v; continue;
    }
    // An EMPTY list only wins if it was changed after our own last change to that list.
    if (!remote.v.length && mine.length && remote.at <= (at[k] || 0)) continue;
    // take the account's list unless this computer changed its own copy more recently
    if (remote.at >= (at[k] || 0) || !(k in c)) {
      merged[k] = remote.v;
      if ((at[k] || 0) !== (remote.at || 0)) { at[k] = remote.at || 0; atChanged = true; }
    }
  }
  if (atChanged) await chrome.storage.local.set({ listAt: at });
  if (!same(merged, c)) {
    for (const k of SYNC_LISTS) pulledLists[k] = JSON.stringify(merged[k] || []);
    await chrome.storage.local.set({ streakCfg: merged });
  }
  await lset('syncInfo', { at: Date.now(), ok: true });
  return true;
}

// Stamp the time whenever a list is changed on THIS computer (not when sync delivers it).
chrome.storage.onChanged.addListener(async (ch, area) => {
  if (area !== 'local' || !ch.streakCfg) return;
  const o = ch.streakCfg.oldValue || {}, n = ch.streakCfg.newValue || {};
  const at = await listAt(); let changed = false;
  for (const k of SYNC_LISTS) {
    if (same(o[k] || [], n[k] || [])) continue;
    if (pulledLists[k] === JSON.stringify(n[k] || [])) { delete pulledLists[k]; continue; }
    at[k] = Date.now(); changed = true;
  }
  if (changed) await chrome.storage.local.set({ listAt: at });
});

async function pushDone() {
  const st = await sState();
  const ls = await lget('liveState', {});
  const { doneSync = {} } = await chrome.storage.sync.get('doneSync');
  const m = { ...doneSync };
  const put = (id, type, at, name) => { if (!m[id] || m[id][1] < at) m[id] = [type, at, name || '']; };
  for (const [id, d] of Object.entries(st.done || {})) if (!/another computer/.test(d.status)) put(id, 's', d.at, d.channel);
  for (const [id, d] of Object.entries(ls.done || {})) if (!/another computer/.test(d.status)) put('L' + id, 'l', d.at, d.name);
  const keep = Object.entries(m).filter(([, v]) => Date.now() - v[1] < 3 * DAY_MS).sort((a, b) => b[1][1] - a[1][1]).slice(0, 200);
  const out = Object.fromEntries(keep);
  if (!same(out, doneSync)) { try { await chrome.storage.sync.set({ doneSync: out }); } catch {} }
}

// Restores on this computer -> tombstones so the others un-hide too.
self.syncTomb = async (ids) => {
  const { doneSync = {} } = await chrome.storage.sync.get('doneSync');
  for (const id of ids) doneSync[id] = ['r', Date.now(), ''];
  try { await chrome.storage.sync.set({ doneSync }); } catch {}
};

async function pullDone(doneSync) {
  await locked(async () => {
    const st = await sState();
    let ch = false;
    for (const [id, [t, at, name]] of Object.entries(doneSync)) {
      if (t === 's' && !st.done[id]) { st.done[id] = { status: 'handled on another computer', at, channel: name }; ch = true; }
      if (t === 'r' && st.done[id] && st.done[id].at < at) { delete st.done[id]; ch = true; }
    }
    const before = st.queue.length;
    st.queue = st.queue.filter(v => !st.done[v.vodId]);
    if (ch || st.queue.length !== before) await sSave(st);
  });
  await llocked(async () => {
    const s = await lState();
    let ch = false;
    for (const [id, [t, at, name]] of Object.entries(doneSync)) {
      if (t === 'l' && id.startsWith('L') && !s.done[id.slice(1)]) { s.done[id.slice(1)] = { status: 'counted on another computer', at, name }; ch = true; }
    }
    const before = s.queue.length;
    s.queue = s.queue.filter(q => !s.done[q.streamId]);
    if (ch || s.queue.length !== before) await lSave(s);
  });
}

let cfgTimer = null, doneTimer = null;
chrome.storage.onChanged.addListener((c, area) => {
  if (area === 'local' && c.streakCfg) { clearTimeout(cfgTimer); cfgTimer = setTimeout(pushCfg, 2000); }
  if (area === 'local' && (c.streakState || c.liveState)) {
    const changed = (k) => c[k] && !same(Object.keys(c[k].oldValue?.done || {}), Object.keys(c[k].newValue?.done || {}));
    if (changed('streakState') || changed('liveState')) { clearTimeout(doneTimer); doneTimer = setTimeout(pushDone, 3000); }
  }
  if (area === 'sync') {
    if (c.cfg || c.cfgAt || SYNC_LISTS.some(k => c['l_' + k])) pullCfg();
    if (c.doneSync?.newValue) pullDone(c.doneSync.newValue);
  }
});

// On install/start: take the account's settings if there are any, otherwise publish ours.
async function syncStart() {
  if (!(await pullCfg())) await pushCfg();
  const { doneSync } = await chrome.storage.sync.get('doneSync');
  if (doneSync) await pullDone(doneSync);
}
chrome.runtime.onInstalled.addListener(() => setTimeout(syncStart, 1500));
chrome.runtime.onStartup.addListener(() => setTimeout(syncStart, 4000));

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.cmd !== 'syncStatus') return false;
  (async () => reply({ info: await lget('syncInfo', null), bytes: await chrome.storage.sync.getBytesInUse(null), runAuto: (await lget('runAuto', true)) !== false }))();
  return true;
});

// ---- Counts across computers: each computer publishes its own tallies; the popup shows the sum ----
async function deviceId() {
  let id = await lget('deviceId', null);
  if (!id) { id = Math.random().toString(36).slice(2, 10); await lset('deviceId', id); }
  return id;
}
async function deviceName() {
  const n = await lget('deviceName', '');
  if (n) return n;
  const id = await deviceId();
  const plat = (self.navigator?.userAgentData?.platform || (/Win/.test(navigator.userAgent) ? 'Windows' : /Mac/.test(navigator.userAgent) ? 'Mac' : /Linux/.test(navigator.userAgent) ? 'Linux' : 'Computer'));
  return `${plat} · ${id.slice(0, 4)}`;
}
async function pushStats() {
  const id = await deviceId();
  const claim = await lget('claimStats', null);
  const daily = await lget('daily', {});
  const days = Object.keys(daily).sort().slice(-7);
  const log = (await lget('claimLog', [])).slice(-30);
  const item = { at: Date.now(), name: await deviceName(), claim, log, daily: Object.fromEntries(days.map(k => [k, daily[k]])) };
  try { await chrome.storage.sync.set({ ['dev_' + id]: item }); } catch {}
}
let statsTimer = null;
chrome.storage.onChanged.addListener((c, area) => {
  if (area === 'local' && (c.claimStats || c.daily || c.deviceName)) { clearTimeout(statsTimer); statsTimer = setTimeout(pushStats, c.deviceName ? 1000 : 10000); }
});
chrome.runtime.onStartup.addListener(() => setTimeout(pushStats, 6000));
chrome.runtime.onInstalled.addListener(() => setTimeout(pushStats, 6000));

// Sum of all computers (this one read live from local storage, others from sync; ignore ones silent for 30 days).
self.combinedStats = async () => {
  const id = await deviceId();
  const all = await chrome.storage.sync.get(null);
  const devs = Object.entries(all).filter(([k, v]) => k.startsWith('dev_') && k !== 'dev_' + id && Date.now() - (v?.at || 0) < 30 * DAY_MS).map(([, v]) => v);
  devs.push({ claim: await lget('claimStats', null), daily: await lget('daily', {}), log: await lget('claimLog', []), name: await deviceName(), mine: true });
  const todayStr = new Date().toDateString();
  const claim = { total: 0, today: 0, day: todayStr, last: null };
  const daily = {};
  for (const d of devs) {
    const c = d.claim;
    if (c) {
      claim.total += c.total || 0;
      if (c.day === todayStr) claim.today += c.today || 0;
      if (c.last && (!claim.last || c.last.at > claim.last.at)) claim.last = c.last;
    }
    for (const [k, v] of Object.entries(d.daily || {})) {
      daily[k] ||= { saved: 0, live: 0, bonuses: 0 };
      for (const f of ['saved', 'live', 'bonuses']) daily[k][f] += v?.[f] || 0;
    }
  }
  // claim history across computers
  const log = devs.flatMap(d => (d.log || []).map(e => ({ ...e, dev: d.name || 'another computer', mine: !!d.mine })))
                  .sort((a, b) => b.at - a.at).slice(0, 60);
  const byCh = {};
  for (const e of log) { const c = byCh[e.ch] ||= { ch: e.ch, n: 0, last: 0, devs: new Set() }; c.n++; c.last = Math.max(c.last, e.at); c.devs.add(e.dev); }
  const byChannel = Object.values(byCh).map(c => ({ ...c, devs: [...c.devs] })).sort((a, b) => b.last - a.last);
  return { claim, daily, computers: devs.length, log, byChannel, thisName: await deviceName() };
};

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.cmd !== 'claimHistory') return false;
  (async () => { const cs = await self.combinedStats(); reply({ log: cs.log, byChannel: cs.byChannel, thisName: cs.thisName, computers: cs.computers }); })();
  return true;
});

// ---- Visited channels from every computer (for "Not followed on Twitch") ----
async function pushVisits() {
  const id = await deviceId();
  const v = await lget('visits', {});
  const top = Object.entries(v).sort((a, b) => b[1].last - a[1].last).slice(0, 250);
  const item = Object.fromEntries(top.map(([l, x]) => [l, Math.round(x.last / 60000)]));   // minutes, to stay small
  try { await chrome.storage.sync.set({ ['vis_' + id]: item }); } catch {}
}
let visTimer = null;
chrome.storage.onChanged.addListener((c, area) => {
  if (area === 'local' && c.visits) { clearTimeout(visTimer); visTimer = setTimeout(pushVisits, 20000); }
});
self.allVisits = async () => {
  const id = await deviceId();
  const out = {};
  const all = await chrome.storage.sync.get(null);
  for (const [k, item] of Object.entries(all)) {
    if (!k.startsWith('vis_') || k === 'vis_' + id) continue;
    for (const [l, m] of Object.entries(item || {})) { const t = m * 60000; if (Date.now() - t < 30 * DAY_MS && (!out[l] || out[l].last < t)) out[l] = { last: t }; }
  }
  for (const [l, x] of Object.entries(await lget('visits', {}))) if (!out[l] || out[l].last < x.last) out[l] = x;
  return out;
};

// ---- Main computer: only it runs the background work (auto-watch, lurk, scheduled checks) ----
// Returns true (this is main), false (another computer is main), or null (no main chosen).
self.amMain = async () => {
  const { mainDevice } = await chrome.storage.sync.get('mainDevice');
  if (!mainDevice) return null;
  return mainDevice === await deviceId();
};
chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.cmd === 'mainStatus') {
    (async () => {
      const me = await deviceId();
      const all = await chrome.storage.sync.get(null);
      const comps = Object.entries(all).filter(([k, v]) => k.startsWith('dev_') && Date.now() - (v?.at || 0) < 30 * DAY_MS)
        .map(([k, v]) => ({ id: k.slice(4), name: v.name || k.slice(4) }));
      if (!comps.some(c => c.id === me)) comps.push({ id: me, name: await deviceName() });
      const main = all.mainDevice || null;
      reply({ me, main, mainName: comps.find(c => c.id === main)?.name || (main ? 'another computer' : null), computers: comps, runAuto: (await lget('runAuto', true)) !== false });
    })();
    return true;
  }
  if (msg?.cmd === 'setMain') {
    (async () => { if (msg.id) await chrome.storage.sync.set({ mainDevice: msg.id }); else await chrome.storage.sync.remove('mainDevice'); await pushStats(); reply(true); })();
    return true;
  }
  return false;
});

// ---- Permanent not-followed log across computers (chunks of 120 to stay under 8 KB per item) ----
async function pushNfLog() {
  const log = await lget('nfLog', {});
  const all = await chrome.storage.sync.get(null);
  const merged = mergeNf(collectNf(all), log);
  const entries = Object.entries(merged).sort((a, b) => a[0].localeCompare(b[0]));
  const out = {};
  for (let i = 0; i * 120 < entries.length; i++) out['nfl_' + i] = Object.fromEntries(entries.slice(i * 120, i * 120 + 120)
    .map(([l, e]) => [l, [Math.round(e.first / 60000), Math.round(e.last / 60000), e.n || 1, e.followed ? Math.round((e.followedAt || Date.now()) / 60000) : 0]]));
  const stale = Object.keys(all).filter(k => k.startsWith('nfl_') && !(k in out));
  const changed = Object.keys(out).some(k => JSON.stringify(all[k]) !== JSON.stringify(out[k]));
  try { if (changed) await chrome.storage.sync.set(out); if (stale.length) await chrome.storage.sync.remove(stale); } catch {}
  if (JSON.stringify(merged) !== JSON.stringify(log)) await lset('nfLog', merged);
}
function collectNf(all) {
  const m = {};
  for (const [k, item] of Object.entries(all)) if (k.startsWith('nfl_'))
    for (const [l, [f, la, n, fol]] of Object.entries(item || {})) m[l] = { first: f * 60000, last: la * 60000, n, followed: !!fol, ...(fol ? { followedAt: fol * 60000 } : {}) };
  return m;
}
function mergeNf(a, b) {
  const m = { ...a };
  for (const [l, e] of Object.entries(b)) {
    const o = m[l];
    m[l] = !o ? e : { first: Math.min(o.first, e.first), last: Math.max(o.last, e.last), n: Math.max(o.n || 0, e.n || 0),
                      followed: e.followed, ...(e.followed ? { followedAt: e.followedAt || o.followedAt } : {}) };
  }
  return m;
}
let nfTimer = null;
chrome.storage.onChanged.addListener((c, area) => {
  if (area === 'local' && c.nfLog) { clearTimeout(nfTimer); nfTimer = setTimeout(pushNfLog, 20000); }
  if (area === 'sync' && Object.keys(c).some(k => k.startsWith('nfl_'))) {
    (async () => { const all = await chrome.storage.sync.get(null); const local = await lget('nfLog', {});
      const merged = mergeNf(collectNf(all), local); if (JSON.stringify(merged) !== JSON.stringify(local)) await lset('nfLog', merged); })();
  }
});

// ---- Slots across computers: mirrored to sync in ≤7 KB chunks (sync's per-item limit is 8 KB) ----
async function pushSlots() {
  const { slots = [] } = await chrome.storage.local.get('slots');
  const json = JSON.stringify(slots);
  const all = await chrome.storage.sync.get(null);
  if (all.slots_meta && assembleSlots(all) === json) return;
  const parts = []; for (let i = 0; i < json.length; i += 7000) parts.push(json.slice(i, i + 7000));
  const out = { slots_meta: { n: parts.length, at: Date.now() } };
  parts.forEach((s, i) => { out['slots_' + i] = s; });
  const stale = Object.keys(all).filter(k => /^slots_\d+$/.test(k) && Number(k.slice(6)) >= parts.length);
  try {
    await chrome.storage.sync.set(out);
    if (stale.length) await chrome.storage.sync.remove(stale);
    if ('slots' in all) await chrome.storage.sync.remove('slots');      // retire the old single-item copy
    await lset('syncInfo', { at: Date.now(), ok: true });
  } catch (e) { await lset('syncInfo', { at: Date.now(), ok: false, error: 'slots: ' + String(e.message || e) }); }
}
function assembleSlots(all) {
  const n = all.slots_meta?.n; if (!n) return null;
  let s = ''; for (let i = 0; i < n; i++) { if (typeof all['slots_' + i] !== 'string') return null; s += all['slots_' + i]; }
  return s;
}
async function pullSlots() {
  const all = await chrome.storage.sync.get(null);
  const json = assembleSlots(all);
  if (json == null) return;
  const { slots: cur } = await chrome.storage.local.get('slots');
  if (JSON.stringify(cur ?? null) !== json) { try { await chrome.storage.local.set({ slots: JSON.parse(json) }); } catch {} }
}
let slotsTimer = null;
chrome.storage.onChanged.addListener((c, area) => {
  if (area === 'local' && c.slots) { clearTimeout(slotsTimer); slotsTimer = setTimeout(pushSlots, 1500); }
  if (area === 'sync' && (c.slots_meta || Object.keys(c).some(k => /^slots_\d+$/.test(k)))) setTimeout(pullSlots, 1000);
});
// First run on this build: rescue slots from the old sync-only storage, then mirror.
async function slotsStart() {
  const { slots: local } = await chrome.storage.local.get('slots');
  if (!Array.isArray(local)) {
    const all = await chrome.storage.sync.get(null);
    const fromChunks = assembleSlots(all);
    const rescued = fromChunks != null ? JSON.parse(fromChunks) : (Array.isArray(all.slots) ? all.slots : null);
    if (rescued) await chrome.storage.local.set({ slots: rescued });
  } else {
    await pullSlots();
  }
  await pushSlots();
}
chrome.runtime.onInstalled.addListener(() => setTimeout(slotsStart, 2000));
chrome.runtime.onStartup.addListener(() => setTimeout(slotsStart, 4000));
