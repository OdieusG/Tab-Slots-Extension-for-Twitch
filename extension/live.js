// ---- Auto-watch starred streamers when they go live ------------------------
// Every 2 min (when enabled): which ★ starred / extra channels are live? New streams are queued.
// One designated window plays them one at a time until the watch-streak counter shows
// (content-twitch.js reports it) or liveMaxMinutes of real playback pass, then moves on.
// The window closes when the queue is empty. Needs the Twitch API sign-in for go-live checks.
//
// storage.local liveState { queue:[{streamId, login, name, title}], job, windowId, done:{streamId:{status,at,name}}, lastCheck, error }

async function lState() { return { queue: [], job: null, windowId: null, done: {}, ...(await lget('liveState', {})) }; }
const lSave = (s) => lset('liveState', s);
let llock = Promise.resolve();
function llocked(fn) { const p = llock.then(fn, fn); llock = p.catch(() => {}); return p; }

function liveDone(s, status) {
  if (!s.job) return;
  if (s.job.owned) { s.windowId = null; s.lastTab = null; }   // you're using that window: leave it, open the next stream elsewhere
  s.done[s.job.streamId] = { status, at: Date.now(), name: s.job.name, login: s.job.login };
  s.job = null;
}

async function liveTab(s) {
  if (s.job?.tabId == null) return null;
  try { return await chrome.tabs.get(s.job.tabId); } catch { return null; }
}

// Must be called inside llocked().
async function liveNext() {
  const s = await lState();
  const cfg = await sCfg();
  const item = s.queue.shift();
  let win = null;
  if (s.windowId != null) { try { win = await chrome.windows.get(s.windowId, { populate: true }); } catch {} }
  if (!item) {
    s.job = null;
    await lSave(s);
    await chrome.alarms.clear('live-cap');
    if (win) { try { await chrome.windows.remove(win.id); } catch {} }
    setTimeout(() => self.streakResume?.(), 500);   // VODs that were waiting for the live streaks
    return;
  }
  await self.streakYield?.();   // one player at a time: a playing VOD steps aside for the live streak
  const url = await self.withQuality(`https://www.twitch.tv/${item.login}`, item.login);
  let tab;
  const reuse = win && s.lastTab != null && win.tabs?.some(t => t.id === s.lastTab) ? s.lastTab : null;   // only ever our own tab
  if (reuse == null) {   // this needs a new window: respect the window limit
    const k = await lget('lurkState', {});
    const lurkOnly = k.tabs?.[item.login] && Object.keys(k.tabs).length === 1 ? 1 : 0;   // moving their tab out closes the lurk window
    if (!(await self.tsCanOpen?.(lurkOnly))) {
      s.queue.unshift(item); s.job = null; s.waitCap = true;
      await lSave(s);
      return;
    }
  }
  s.waitCap = false;
  // Already open in the lurk window: move that tab (still playing) into its own auto-watch window.
  const lurkTab = await self.lurkTake?.(item.login);
  if (lurkTab != null) {
    const old = win;
    win = await chrome.windows.create({ tabId: lurkTab, focused: cfg.focusMode !== 'off' && !(await sState()).job, width: 960, height: 600, type: 'normal' });
    await self.tsTrack(win.id);
    tab = await chrome.tabs.update(lurkTab, { active: true, muted: self.muteFor(cfg, 'player', item.login), autoDiscardable: false });
    if (old && reuse != null) { try { await chrome.windows.remove(old.id); } catch {} }   // our previous auto-watch window
    await self.lurkTidy?.();
  } else if (reuse != null) {
    tab = await chrome.tabs.update(reuse, { url, muted: self.muteFor(cfg, 'player', item.login) });
  } else {
    win = await chrome.windows.create({ url, focused: cfg.focusMode !== 'off' && !(await sState()).job, width: 960, height: 600, type: 'normal' });
    await self.tsTrack(win.id);
    tab = win.tabs[0];
    await chrome.tabs.update(tab.id, { muted: self.muteFor(cfg, 'player', item.login), autoDiscardable: false });
  }
  s.windowId = win.id;
  s.lastTab = tab.id;
  // bring to front unless a Streak Saver run currently owns the focus
  if (cfg.focusMode !== 'off' && !(await sState()).job) { try { await chrome.windows.update(win.id, { focused: true, state: 'normal' }); } catch {} }
  s.job = { ...item, tabId: tab.id, watched: 0, startedAt: Date.now() };
  await lSave(s);
  // safety: move on if playback never gets going
  chrome.alarms.create('live-cap', { delayInMinutes: Math.max(2, (cfg.liveMaxMinutes || 15) * 2) });
}

// A lurk-list streamer auto-watch is done with: their tab stays open and keeps lurking; the next stream
// gets a new window. (Not when the stream ended, or while you're live.)
async function handToLurk(s, status) {
  if (!s.job || /stream ended/.test(status)) return;
  const cfg = await sCfg();
  const onLurk = (cfg.lurk || []).map(x => x.toLowerCase()).includes(s.job.login) && cfg.lurkOn !== false;
  if (!onLurk || await self.pausedForStream?.() || !(await liveTab(s))) return;
  await self.lurkAdopt?.(s.job.login, s.job.tabId, s.job.name);   // moves the tab into the lurk window
  s.windowId = null; s.lastTab = null;   // the next stream gets a fresh auto-watch window
}

const liveFinish = (status) => llocked(async () => {
  const s = await lState();
  if (!s.job) return;
  await handToLurk(s, status);
  liveDone(s, status);
  await lSave(s);
  await chrome.alarms.clear('live-cap');
  await liveNext();
  setTimeout(() => self.lurkCheck?.(), 3000);   // a lurk streamer whose streak just counted gets its lurk tab back
  setTimeout(() => self.tsSweep?.(), 4000);
});

// Clicked in the popup: show the one being watched, or jump a queued one to the front.
const livePlayNow = (streamId) => llocked(async () => {
  const s = await lState();
  if (s.job?.streamId !== streamId) {
    const i = s.queue.findIndex(q => q.streamId === streamId);
    if (i < 0) return false;
    const [q] = s.queue.splice(i, 1);
    if (s.job) { const { tabId, watched, startedAt, ...rest } = s.job; s.queue.unshift(rest); s.job = null; }
    s.queue.unshift(q);
    await lSave(s);
    await liveNext();
  }
  const x = await lState();
  const tab = await liveTab(x);
  if (tab) {
    if (x.job && !x.job.owned) { x.job.owned = true; await lSave(x); }   // you chose to watch it: never reuse this tab
    await self.tsOwn?.(tab.windowId);
    await chrome.tabs.update(tab.id, { active: true, muted: false });
    await chrome.windows.update(tab.windowId, { focused: true, state: 'normal' });
  }
  return true;
});

// Watch a specific live channel now (from a "Watch Streak" row), even without the Twitch sign-in.
const liveWatchLogin = self.liveWatchLogin = (login, name) => llocked(async () => {
  const s = await lState();
  login = login.toLowerCase();
  if (s.job?.login !== login) {
    s.queue = s.queue.filter(q => q.login !== login);
    if (s.job) { const { tabId, watched, startedAt, ...rest } = s.job; s.queue.unshift(rest); s.job = null; }
    s.queue.unshift({ streamId: `ws:${login}:${new Date().toDateString()}`, login, name: name || login, title: '' });
    await lSave(s);
    await liveNext();
  }
  const x = await lState();
  const tab = await liveTab(x);
  if (x.job && !x.job.owned) { x.job.owned = true; await lSave(x); }
  if (tab) { await self.tsOwn?.(tab.windowId); await chrome.tabs.update(tab.id, { active: true, muted: false }); await chrome.windows.update(tab.windowId, { focused: true, state: 'normal' }); }
  return true;
});

// Queue several live channels (from "Watch Streak" rows) without jumping ahead of what's playing.
self.liveQueueLogins = (items) => llocked(async () => {
  const s = await lState();
  const today = new Date().toDateString();
  const counted = new Set(Object.values(s.done).filter(d => /streak counted/.test(d.status) && new Date(d.at).toDateString() === today).map(d => (d.login || '').toLowerCase()));
  const cfg = await sCfg();
  for (const x of items) {
    const login = x.login.toLowerCase();
    if (self.noAuto(cfg, login)) continue;   // per-streamer: never auto-watch
    if (counted.has(login) || s.job?.login === login || s.queue.some(q => q.login === login)) continue;
    s.queue.push({ streamId: `ws:${login}:${today}`, login, name: x.name || login, title: '' });
  }
  await lSave(s);
  if (!s.job && s.queue.length) await liveNext();
});

const liveStop = () => llocked(async () => {
  const s = await lState();
  for (const q of s.queue) s.done[q.streamId] = { status: 'skipped (stopped)', at: Date.now(), name: q.name };
  await handToLurk(s, 'skipped (stopped)');
  liveDone(s, 'skipped (stopped)');
  s.queue = [];
  await lSave(s);
  await liveNext(); // empty queue -> closes the window
});

async function liveCheck() {
  const main = await self.amMain?.();
  if (main === false || (main == null && (await lget('runAuto', true)) === false)) return;   // not this computer's job
  const cfg = await sCfg();
  if (!cfg.autoLive) return;
  if (self.inQuiet?.(cfg)) return;   // quiet hours: nothing opens on its own
  if (await self.pausedForStream?.()) return;   // you're live: paused
  const lsr = await lget('liveStreaks', null);
  const pendingLogins = lsr && Date.now() - lsr.at < 20 * 60000 ? lsr.items.map(x => x.login) : [];
  const logins = [...new Set([...cfg.starred, ...cfg.extraChannels, ...pendingLogins].map(x => x.toLowerCase().replace(/^@/, '')).filter(Boolean))];
  const auth = await lget('streakAuth', null);
  let live = [], error = '';
  if (!logins.length) error = 'Star some channels first (👥 Streamers tab → Add ★ channel)';
  else if (!auth?.token) error = 'Auto-watch needs the Twitch sign-in (Settings → Connect) to see who is live';
  else {
    try {
      for (const part of chunk(logins, 100)) {
        const r = await helix('streams?first=100&' + part.map(l => 'user_login=' + encodeURIComponent(l)).join('&'));
        live.push(...r.data);
      }
    } catch (e) { error = String(e.message || e); }
  }
  await llocked(async () => {
    const s = await lState();
    s.error = error;
    s.lastCheck = Date.now();
    if (error) { await lSave(s); return; }
    // A fresh full read of your Followed Channels (every "Watch Streak" badge) tells us which followed
    // channels still need today's streak. A followed channel without the badge is already counted: skip it.
    const deepFresh = lsr?.deepAt && Date.now() - lsr.deepAt < 20 * 60000;
    const followed = new Set(((await lget('followedCache', null))?.logins || []).map(x => x.toLowerCase()));
    const alreadyCounted = (login) => deepFresh && followed.has(login) && !pendingLogins.includes(login);
    if (s.job && alreadyCounted(s.job.login)) { await handToLurk(s, 'counted'); liveDone(s, 'stopped: Twitch shows this streak already counted'); }
    s.queue = s.queue.filter(q => !alreadyCounted(q.login));
    const liveIds = new Set(live.map(x => x.id));
    const liveLogins = new Set(live.map(x => x.user_login.toLowerCase()));
    if (s.job && !liveIds.has(s.job.streamId) && !(String(s.job.streamId).startsWith('ws:') && liveLogins.has(s.job.login))) liveDone(s, 'stream ended');
    s.queue = s.queue.filter(q => liveIds.has(q.streamId) || (String(q.streamId).startsWith('ws:') && liveLogins.has(q.login)));
    // channels you're already watching in your own tabs don't need the auto-window
    const mine = await chrome.tabs.query({ url: 'https://www.twitch.tv/*' });
    const lurkWin = (await lget('lurkState', {})).windowId;
    const watching = new Set(mine.filter(t => t.windowId !== s.windowId && t.windowId !== lurkWin).map(t => {
      try { const p = new URL(t.url).pathname.split('/').filter(Boolean); return p.length === 1 ? p[0].toLowerCase() : null; } catch { return null; }
    }));
    for (const x of live) {
      const login = x.user_login.toLowerCase();
      // Lurk-list streamers are left to the lurk window, unless Twitch still shows "Watch Streak" for them:
      // then the streak gets watched first and the lurk tab opens once it counts.
      const lurking = (cfg.lurk || []).map(v => v.toLowerCase()).includes(login) && !pendingLogins.includes(login);
      if (alreadyCounted(login) || self.noAuto(cfg, login)) continue;
      if (lurking || s.done[x.id] || s.job?.streamId === x.id || s.queue.some(q => q.streamId === x.id) || watching.has(login)) continue;
      s.queue.push({ streamId: x.id, login, name: x.user_name, title: x.title });
    }
    for (const [id, d] of Object.entries(s.done)) if (Date.now() - d.at > 2 * DAY_MS) delete s.done[id];
    await lSave(s);
    if (!s.job) await liveNext();
  });
}

async function liveSchedule() {
  const cfg = await sCfg();
  await chrome.alarms.clear('live-check');
  if (cfg.autoLive) { chrome.alarms.create('live-check', { delayInMinutes: 2, periodInMinutes: 2 }); }
}

chrome.alarms.onAlarm.addListener(a => {
  if (a.name === 'live-check') liveCheck();
  if (a.name === 'live-cap') liveFinish('gave up (never played)');
});
chrome.storage.onChanged.addListener((c, area) => {
  if (area === 'local' && c.streakCfg && !!c.streakCfg.oldValue?.autoLive !== !!c.streakCfg.newValue?.autoLive) {
    liveSchedule();
    if (!c.streakCfg.newValue?.autoLive) liveStop();
  }
});
chrome.runtime.onInstalled.addListener(liveSchedule);
chrome.runtime.onStartup.addListener(async () => {
  await llocked(async () => { const s = await lState(); s.job = null; s.queue = []; s.windowId = null; await lSave(s); });
  liveSchedule();
});
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const s = await lState();
  if (s.job?.tabId !== tabId) return;
  if (s.job.owned) {   // you closed a stream you'd picked: the rest of the queue carries on
    await llocked(async () => { const x = await lState(); if (x.job?.tabId === tabId) { liveDone(x, 'closed by you'); await lSave(x); await liveNext(); } });
    return;
  }
  await liveStop(); // closing Tab Slots' own window = stop for now
});

self.liveTookOver = (tabId) => llocked(async () => { const s = await lState(); if (s.job?.tabId === tabId && !s.job.owned) { s.job.owned = true; await lSave(s); return true; } return false; });

// The window limit held a live streak back: try again (called every minute).
self.liveRetry = () => llocked(async () => {
  const s = await lState();
  if (!s.job && s.queue.length) await liveNext();
});

// You went live: stop auto-watch (a window you took over stays open).
// Nothing is marked done, so the same streams are picked up again when you end.
self.liveStopAuto = () => llocked(async () => {
  const s = await lState();
  const owned = s.job?.owned, w = s.windowId;
  s.job = null; s.queue = []; s.windowId = null; s.lastTab = null;
  await lSave(s);
  await chrome.alarms.clear('live-cap');
  if (w != null && !owned) { try { await chrome.windows.remove(w); } catch {} }
});

const LIVE_CMDS = new Set(['liveHello', 'liveProgress', 'liveStreak', 'liveSkip', 'liveStop', 'liveStatus', 'liveCheckNow', 'livePlayNow', 'liveWatchLogin']);
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!LIVE_CMDS.has(msg?.cmd)) return false;
  (async () => {
    const s = await lState();
    const cfg = await sCfg();
    const mine = s.job && sender.tab?.id === s.job.tabId && msg.login === s.job.login;
    switch (msg.cmd) {
      case 'liveHello': return reply(mine ? { active: true, watched: s.job.watched, focusMode: cfg.focusMode || 'start' } : { active: false });
      case 'liveProgress':
        if (mine) {
          await llocked(async () => { const x = await lState(); if (x.job) { x.job.watched = msg.watched; x.job.paused = !!msg.paused; await lSave(x); } });
          if (msg.watched >= (cfg.liveMaxMinutes || 15) * 60) await liveFinish(`watched ${cfg.liveMaxMinutes || 15} min (no streak counter seen)`);
        }
        return reply(true);
      case 'liveStreak': if (mine) { await liveFinish(`streak counted${msg.count ? ` (${msg.count})` : ''}`); recordDaily('live'); } return reply(true);
      case 'liveSkip': await liveFinish('skipped'); return reply(true);
      case 'liveStop': await liveStop(); return reply(true);
      case 'liveCheckNow': await liveCheck(); return reply(true);
      case 'livePlayNow': return reply(await livePlayNow(msg.streamId));
      case 'liveWatchLogin': return reply(await liveWatchLogin(msg.login, msg.name));
      case 'liveStatus': return reply(s);
    }
  })();
  return true;
});
