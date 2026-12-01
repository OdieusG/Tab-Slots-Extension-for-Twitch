// ---- Daily summary + auto-backup ---------------------------------------------

// Daily counters: storage.local daily = { 'YYYY-MM-DD': { saved, live, bonuses } }, last 30 days.
const dayKey = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
async function recordDaily(kind) {
  const daily = await lget('daily', {});
  const k = dayKey();
  daily[k] ||= { saved: 0, live: 0, bonuses: 0 };
  daily[k][kind] = (daily[k][kind] || 0) + 1;
  for (const key of Object.keys(daily).sort().slice(0, -30)) delete daily[key];
  await lset('daily', daily);
}

// Same contents as the popup's "Back up" button (no Twitch sign-in token).
async function buildBackup() {
  const slots = await getSlots();
  const { catchUp = false } = await chrome.storage.sync.get('catchUp');
  const { streakCfg = {}, nfLog = {} } = await chrome.storage.local.get(['streakCfg', 'nfLog']);
  return { app: 'tab-slots', version: chrome.runtime.getManifest().version, exported: new Date().toISOString(), slots, catchUp, streakCfg, nfLog };
}

// Auto-backup = private snapshots kept in the extension's own storage (no downloads).
// Last 7, at most one per hour. "⬇ Back up" in the popup still saves a file on request.
async function autoBackup(reason = 'daily') {
  const { autoBackup: on = true } = await chrome.storage.local.get('autoBackup');
  if (!on) return;
  try {
    const data = await buildBackup();
    let snaps = await lget('snapshots', []);
    const last = snaps[snaps.length - 1];
    if (last && JSON.stringify(last.data.slots) === JSON.stringify(data.slots) && JSON.stringify(last.data.streakCfg) === JSON.stringify(data.streakCfg)) {
      last.at = Date.now();                       // nothing changed: just refresh the time
    } else {
      if (last && Date.now() - last.at < 3600e3 && reason !== 'manual') snaps.pop();   // keep at most one per hour
      snaps.push({ at: Date.now(), reason, data });
    }
    snaps = snaps.slice(-7);
    await lset('snapshots', snaps);
    await lset('lastBackup', { at: Date.now(), reason, ok: true });
  } catch (e) {
    await lset('lastBackup', { at: Date.now(), reason, ok: false, error: String(e.message || e) });
  }
}

// what: 'all' | 'slots' | 'lists'
async function restoreSnapshot(at, what = 'all') {
  const snap = (await lget('snapshots', [])).find(s => s.at === at);
  if (!snap) return false;
  const d = snap.data;
  if (what === 'all' || what === 'slots') {
    await chrome.storage.local.set({ slots: d.slots || [] });
    await chrome.storage.sync.set({ catchUp: !!d.catchUp });
  }
  const { streakCfg: cur = {} } = await chrome.storage.local.get('streakCfg');
  const src = d.streakCfg || {};
  if (what === 'all') await chrome.storage.local.set({ streakCfg: { ...cur, ...src } });
  if (what === 'lists') {
    const lists = {}; for (const k of ['starred', 'lurk', 'ignored', 'extraChannels']) if (Array.isArray(src[k])) lists[k] = src[k];
    await chrome.storage.local.set({ streakCfg: { ...cur, ...lists } });
  }
  if (d.nfLog) { const now = await lget('nfLog', {}); await lset('nfLog', { ...d.nfLog, ...now }); }   // never drop log entries
  return true;
}

async function backupSchedule() {
  if (!(await chrome.alarms.get('backup-daily'))) chrome.alarms.create('backup-daily', { delayInMinutes: 5, periodInMinutes: 24 * 60 });
}
chrome.alarms.onAlarm.addListener(a => {
  if (a.name === 'backup-daily') autoBackup('daily');
  if (a.name === 'backup-change') autoBackup('settings changed');
});
// Settings changed: back up an hour later (repeated changes just push it back).
chrome.storage.onChanged.addListener((c, area) => {
  if ((area === 'sync' && (c.slots || c.catchUp)) || (area === 'local' && c.streakCfg)) chrome.alarms.create('backup-change', { delayInMinutes: 60 });
});
chrome.runtime.onInstalled.addListener(backupSchedule);
chrome.runtime.onStartup.addListener(backupSchedule);

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.cmd === 'summary') {
    (async () => { const cs = await (self.combinedStats ? self.combinedStats() : null); reply({
      daily: cs ? cs.daily : await lget('daily', {}), computers: cs?.computers || 1, today: dayKey(),
      lastBackup: await lget('lastBackup', null), autoBackup: (await lget('autoBackup', true)) !== false,
    }); })();
    return true;
  }
  if (msg?.cmd === 'backupNow') { autoBackup('manual').then(() => reply(true)); return true; }
  if (msg?.cmd === 'snapshots') { lget('snapshots', []).then(s => reply(s.map(x => ({ at: x.at, reason: x.reason,
    slots: (x.data.slots || []).length, starred: (x.data.streakCfg?.starred || []).length, lurk: (x.data.streakCfg?.lurk || []).length,
    lurkNames: (x.data.streakCfg?.lurk || []).slice(0, 5) })))); return true; }
  if (msg?.cmd === 'restoreSnapshot') { restoreSnapshot(msg.at, msg.what).then(reply); return true; }
  return false;
});

// ---- Channel info for sorting the name lists: live now + when they last streamed ----
// storage.local channelInfo { login: { live, last (ms), at } }, refreshed at most every 10 minutes.
let infoRefreshing = false;
async function refreshChannelInfo(logins) {
  if (infoRefreshing) return;
  const auth = await lget('streakAuth', null);
  if (!auth?.token) return;
  infoRefreshing = true;
  try {
    const info = await lget('channelInfo', {});
    const stale = logins.filter(l => !info[l] || Date.now() - info[l].at > 10 * 60000);
    if (!stale.length) return;
    const users = [];
    for (const part of chunk(stale, 100)) users.push(...(await helix('users?' + part.map(l => 'login=' + encodeURIComponent(l)).join('&'))).data);
    const live = new Map();
    for (const part of chunk(users, 100)) (await helix('streams?first=100&' + part.map(u => 'user_id=' + u.id).join('&'))).data.forEach(s => live.set(s.user_id, s));
    await pool(users, 8, async (u) => {
      let last = null;
      const s = live.get(u.id);
      if (s) last = Date.now();
      else {
        const v = (await helix(`videos?user_id=${u.id}&type=archive&first=1`)).data[0];
        if (v) last = new Date(v.created_at).getTime() + parseDuration(v.duration) * 1000;
      }
      info[u.login.toLowerCase()] = { live: !!s, last, at: Date.now() };
    });
    for (const l of stale) if (!info[l]) info[l] = { live: false, last: null, at: Date.now() };   // unknown/renamed channel
    await lset('channelInfo', info);
  } catch {} finally { infoRefreshing = false; }
}
chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.cmd !== 'channelInfo') return false;
  (async () => {
    const logins = [...new Set((msg.logins || []).map(l => l.toLowerCase()))];
    refreshChannelInfo(logins);                       // in the background
    reply({ info: await lget('channelInfo', {}), signedIn: !!(await lget('streakAuth', null))?.token });
  })();
  return true;
});

// ---- Streamers in your lists (★ / 👁 / extra) that you don't follow on Twitch ----
async function followedLogins(force = false) {
  const cache = await lget('followedCache', null);
  if (!force && cache && Date.now() - cache.at < 30 * 60000) return cache.logins;
  const auth = await lget('streakAuth', null);
  if (!auth?.userId) return null;
  const logins = [], items = []; let cursor = '', total = null, pages = 0;
  do {
    const r = await helix(`channels/followed?user_id=${auth.userId}&first=100${cursor ? '&after=' + encodeURIComponent(cursor) : ''}`);
    if (total == null && typeof r.total === 'number') total = r.total;
    r.data.forEach(c => { const l = c.broadcaster_login.toLowerCase(); if (!logins.includes(l)) { logins.push(l); items.push({ login: l, name: c.broadcaster_name, since: c.followed_at }); } });
    cursor = r.pagination?.cursor || '';
    pages++;
  } while (cursor && pages < 100);
  await lset('followedCache', { at: Date.now(), logins, items, total, pages });
  return logins;
}
chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.cmd !== 'notFollowed') return false;
  (async () => {
    try {
      const followed = await followedLogins(!!msg.force);
      if (!followed) return reply({ error: 'Connect Twitch (Settings) to check who you follow' });
      const cfg = await sCfg();
      const lists = {};
      const add = (arr, tag) => (arr || []).forEach(l => { l = l.toLowerCase().replace(/^@/, ''); if (l) (lists[l] ||= new Set()).add(tag); });
      add(cfg.starred, '★'); add(cfg.lurk, '👁'); add(cfg.extraChannels, 'extra');
      const visits = self.allVisits ? await self.allVisits() : await lget('visits', {});
      for (const l of Object.keys(visits)) (lists[l] ||= new Set());
      const me = ((await lget('streakAuth', null))?.login || '').toLowerCase();
      const dismissed = new Set(await lget('nfDismissed', []));
      const f = new Set(followed);
      const nowNot = Object.keys(lists).filter(l => !f.has(l) && l !== me);
      await nfLogUpsert(nowNot.filter(l => visits[l]), f);
      reply({ items: Object.entries(lists).filter(([l]) => !f.has(l) && l !== me && !dismissed.has(l))
                .map(([l, t]) => ({ login: l, lists: [...t], visited: visits[l]?.last || null }))
                .sort((a, b) => (b.visited || 0) - (a.visited || 0) || a.login.localeCompare(b.login)),
              checked: (await lget('followedCache', {})).at });
    } catch (e) { reply({ error: String(e.message || e) }); }
  })();
  return true;
});

// Channel pages you've visited (30 days), for the not-followed list.
chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.cmd === 'visited') {
    (async () => {
      const v = await lget('visits', {});
      const l = String(msg.login || '').toLowerCase();
      if (l) { v[l] = { last: Date.now(), n: (v[l]?.n || 0) + 1 }; }
      for (const [k, x] of Object.entries(v)) if (Date.now() - x.last > 30 * DAY_MS) delete v[k];
      await lset('visits', v); reply(true);
    })();
    return true;
  }
  if (msg?.cmd === 'nfDismiss') {
    (async () => { const d = await lget('nfDismissed', []); const l = String(msg.login).toLowerCase();
      await lset('nfDismissed', msg.undo ? d.filter(x => x !== l) : [...new Set([...d, l])]); reply(true); })();
    return true;
  }
  return false;
});

// ---- Permanent log of streamers you visited without following (never pruned) ----
// storage.local nfLog { login: { first, last, n, followed: bool, followedAt } }
async function nfLogUpsert(logins, followedSet) {
  const log = await lget('nfLog', {});
  const visits = self.allVisits ? await self.allVisits() : await lget('visits', {});
  let changed = false;
  for (const l of logins) {
    const v = visits[l];
    const e = log[l] ||= { first: v?.last || Date.now(), last: v?.last || Date.now(), n: 0, followed: false };
    if (v && v.last > e.last) { e.last = v.last; changed = true; }
    if (v && v.last < e.first) { e.first = v.last; changed = true; }
    if (!e.n) { e.n = 1; changed = true; }
  }
  if (followedSet) for (const [l, e] of Object.entries(log)) {
    const f = followedSet.has(l);
    if (f && !e.followed) { e.followed = true; e.followedAt = Date.now(); changed = true; }
    if (!f && e.followed) { e.followed = false; delete e.followedAt; changed = true; }
  }
  if (changed || logins.length) await lset('nfLog', log);
}
chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.cmd === 'visited') {
    // count the visit in the permanent log if we already know they're not followed
    (async () => {
      const cache = await lget('followedCache', null);
      const l = String(msg.login || '').toLowerCase();
      const me = ((await lget('streakAuth', null))?.login || '').toLowerCase();
      if (l && l !== me && cache && !cache.logins.includes(l)) {
        const log = await lget('nfLog', {});
        const e = log[l] ||= { first: Date.now(), last: Date.now(), n: 0, followed: false };
        e.last = Date.now(); e.n = (e.n || 0) + 1;
        await lset('nfLog', log);
      }
    })();
    return false;   // the other 'visited' listener replies
  }
  if (msg?.cmd === 'nfLog') { lget('nfLog', {}).then(l => reply(l)); return true; }
  return false;
});

// Every channel you follow (+ who's live right now: one request per 100 live channels), for the Streamers tab.
async function liveFollowed(force) {
  const c = await lget('liveFollowedCache', null);
  if (!force && c && Date.now() - c.at < 3 * 60000) return c.logins;
  const auth = await lget('streakAuth', null);
  const logins = []; let cursor = '';
  do {
    const r = await helix(`streams/followed?user_id=${auth.userId}&first=100${cursor ? '&after=' + cursor : ''}`);
    r.data.forEach(s => logins.push(s.user_login.toLowerCase()));
    cursor = r.pagination?.cursor || '';
  } while (cursor);
  await lset('liveFollowedCache', { at: Date.now(), logins });
  return logins;
}
chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.cmd !== 'followedList') return false;
  (async () => {
    try {
      const auth = await lget('streakAuth', null);
      if (!auth?.userId) return reply({ error: 'Connect Twitch (⚙ Settings) to list the channels you follow' });
      await followedLogins(!!msg.force);
      let cache = await lget('followedCache', {});
      if (!cache.items) { await followedLogins(true); cache = await lget('followedCache', {}); }   // older cache without names
      const live = new Set(await liveFollowed(!!msg.force));
      reply({ items: cache.items.map(i => ({ ...i, live: live.has(i.login) })), at: cache.at, total: cache.total ?? null, pages: cache.pages ?? null, user: auth.login || null });
    } catch (e) { reply({ error: String(e.message || e) }); }
  })();
  return true;
});

// ---- Lists safety net: automatic history of every list change + file save/load ----
const LIST_KEYS = ['starred', 'lurk', 'ignored', 'extraChannels'];
chrome.storage.onChanged.addListener(async (ch, area) => {
  if (area !== 'local' || !ch.streakCfg) return;
  const o = ch.streakCfg.oldValue || {}, n = ch.streakCfg.newValue || {};
  if (LIST_KEYS.every(k => JSON.stringify(o[k] || []) === JSON.stringify(n[k] || []))) return;
  const hist = await lget('listHistory', []);
  const prev = Object.fromEntries(LIST_KEYS.map(k => [k, o[k] || []]));
  const last = hist[hist.length - 1];
  // keep the version that was just replaced (skip empty and duplicate versions)
  if (LIST_KEYS.some(k => prev[k].length) && (!last || LIST_KEYS.some(k => JSON.stringify(last[k]) !== JSON.stringify(prev[k])))) {
    hist.push({ at: Date.now(), ...prev });
    await lset('listHistory', hist.slice(-30));
  }
});

async function currentLists() {
  const c = await sCfg();
  return Object.fromEntries(LIST_KEYS.map(k => [k, c[k] || []]));
}
// mode: 'replace' | 'merge' (merge = union, nothing removed)
async function applyLists(lists, mode) {
  const { streakCfg: cur = {} } = await chrome.storage.local.get('streakCfg');
  const next = { ...cur };
  for (const k of LIST_KEYS) {
    const incoming = Array.isArray(lists[k]) ? lists[k].map(x => String(x).toLowerCase()) : null;
    if (!incoming) continue;
    next[k] = mode === 'merge' ? [...new Set([...(cur[k] || []).map(x => x.toLowerCase()), ...incoming])] : incoming;
  }
  await chrome.storage.local.set({ streakCfg: next });
  return Object.fromEntries(LIST_KEYS.map(k => [k, (next[k] || []).length]));
}

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.cmd === 'listsExport') {
    (async () => {
      const fc = await lget('followedCache', null);
      reply({ app: 'tab-slots-lists', version: chrome.runtime.getManifest().version, exported: new Date().toISOString(),
              ...(await currentLists()), followed: (fc?.items || []).map(i => i.login) });
    })();
    return true;
  }
  if (msg?.cmd === 'listsImport') { applyLists(msg.lists || {}, msg.mode).then(reply); return true; }
  if (msg?.cmd === 'listHistory') {
    lget('listHistory', []).then(h => reply(h.slice().reverse().map(e => ({ at: e.at, starred: e.starred.length, lurk: e.lurk.length, ignored: e.ignored.length, extra: (e.extraChannels || []).length }))));
    return true;
  }
  if (msg?.cmd === 'listHistoryRestore') {
    (async () => { const e = (await lget('listHistory', [])).find(x => x.at === msg.at); reply(e ? await applyLists(e, msg.mode || 'replace') : null); })();
    return true;
  }
  return false;
});
