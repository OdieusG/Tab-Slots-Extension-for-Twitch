// ---- Watch & stay ("lurk") list -----------------------------------------------
// Every 2 min: which lurk-list streamers are live? Each live one gets its own muted tab in one
// Lurk window, kept open for the whole stream; the tab closes when they go offline, the window
// when nobody's left. Closing a lurk tab yourself dismisses that stream (it won't reopen).
// storage.local lurkState { windowId, tabs: { login: { tabId, streamId, name } }, dismissed: { streamId: at }, lastCheck, error }

async function kState() { return { windowId: null, tabs: {}, dismissed: {}, ...(await lget('lurkState', {})) }; }
const kSave = (s) => lset('lurkState', s);
let klock = Promise.resolve();
function klocked(fn) { const p = klock.then(fn, fn); klock = p.catch(() => {}); return p; }
const lurkLogins = (cfg) => [...new Set((cfg.lurk || []).map(x => x.toLowerCase().replace(/^@/, '')).filter(Boolean))];

async function lurkWindow(s) {
  if (s.windowId != null) { try { return await chrome.windows.get(s.windowId, { populate: true }); } catch {} }
  return null;
}

// Lurk is the lowest priority: a small window that never takes the front from a streak being saved.
const LURK_W = 640, LURK_H = 400;
async function streakWindowsToFront() {
  const cfg = await sCfg();
  if (cfg.focusMode === 'off') return;
  const ids = [(await sState()).job?.tabId, (await lget('liveState', {})).job?.tabId].filter(x => x != null);
  for (const id of ids) {
    try { const t = await chrome.tabs.get(id); await chrome.windows.update(t.windowId, { focused: true }); } catch {}
  }
}
// Auto-watch needs this channel's streak counted: hand it the lurk tab itself (it keeps playing, no reload).
self.lurkTake = (login) => klocked(async () => {
  const s = await kState();
  const t = s.tabs[(login || '').toLowerCase()];
  if (!t) return null;
  delete s.tabs[login.toLowerCase()];
  await kSave(s);
  try { await chrome.tabs.get(t.tabId); return t.tabId; } catch { return null; }
});
// Auto-watch is done with a lurk-list streamer: the tab stays open where it is and goes on lurking.
self.lurkAdopt = (login, tabId, name) => klocked(async () => {
  const s = await kState();
  login = (login || '').toLowerCase();
  if (s.tabs[login] && s.tabs[login].tabId !== tabId) { try { await chrome.tabs.remove(s.tabs[login].tabId); } catch {} }
  // into the lurk window (its old window closes by itself once empty), or a new lurk window
  let win = await lurkWindow(s);
  try {
    if (win) await chrome.tabs.move(tabId, { windowId: win.id, index: -1 });
    else { win = await chrome.windows.create({ tabId, focused: false, width: LURK_W, height: LURK_H, type: 'normal' }); await self.tsTrack?.(win.id); s.windowId = win.id; }
  } catch {}
  s.tabs[login] = { tabId, streamId: null, name: name || login };   // stream id filled in at the next check
  await kSave(s);
  await streakWindowsToFront();
  const cfg = await sCfg();
  try { await chrome.tabs.update(tabId, { muted: self.muteFor(cfg, 'lurk', login), autoDiscardable: false }); } catch {}
});
// Close the lurk window once none of the lurk tabs are in it any more.
self.lurkTidy = () => klocked(async () => {
  const s = await kState();
  const win = await lurkWindow(s);
  if (!win) return;
  const ids = new Set(Object.values(s.tabs).map(t => t.tabId));
  if (!win.tabs?.some(t => ids.has(t.id))) { try { await chrome.windows.remove(win.id); } catch {} s.windowId = null; await kSave(s); }
});
self.lurkCheck = lurkCheck;
// Close every lurk tab without dismissing the streams (they come back after you end your stream).
self.lurkCloseAll = () => klocked(async () => {
  const s = await kState();
  const tabs = Object.values(s.tabs); s.tabs = {};
  const win = await lurkWindow(s); s.windowId = null;
  await kSave(s);
  if (win) { try { await chrome.windows.remove(win.id); } catch {} }
  else for (const t of tabs) { try { await chrome.tabs.remove(t.tabId); } catch {} }
});

async function lurkCheck() {
  const main = await self.amMain?.();
  if (main === false || (main == null && (await lget('runAuto', true)) === false)) return;   // not this computer's job
  const cfg = await sCfg();
  const logins = lurkLogins(cfg);
  const auth = await lget('streakAuth', null);
  let live = [], error = '';
  const paused = await self.pausedForStream?.();
  if (paused) { await self.lurkCloseAll(); return; }   // you're live: no lurking until you end
  if (logins.length && cfg.lurkOn !== false) {
    if (!auth?.token) error = 'Lurking needs the Twitch sign-in (Settings → Connect) to see who is live';
    else {
      try {
        for (const part of chunk(logins, 100)) {
          const r = await helix('streams?first=100&' + part.map(l => 'user_login=' + encodeURIComponent(l)).join('&'));
          live.push(...r.data);
        }
      } catch (e) { error = String(e.message || e); }
    }
  }
  await klocked(async () => {
    const s = await kState();
    s.error = error; s.lastCheck = Date.now();
    if (error) { await kSave(s); return; }
    const wanted = new Set(logins);
    const liveBy = new Map(live.filter(x => wanted.has(x.user_login.toLowerCase())).map(x => [x.user_login.toLowerCase(), x]));
    let win = await lurkWindow(s);
    // close tabs for streamers who went offline / were removed from the list
    for (const [login, t] of Object.entries(s.tabs)) {
      const x = liveBy.get(login);
      if (x && !t.streamId) t.streamId = x.id;   // handed over from auto-watch
      if (!x || x.id !== t.streamId) {
        delete s.tabs[login];
        try { await chrome.tabs.remove(t.tabId); } catch {}
      }
    }
    // streamers you're already watching in your own tabs
    const mine = await chrome.tabs.query({ url: 'https://www.twitch.tv/*' });
    const watching = new Set(mine.filter(t => t.windowId !== s.windowId).map(t => {
      try { const p = new URL(t.url).pathname.split('/').filter(Boolean); return p.length === 1 ? p[0].toLowerCase() : null; } catch { return null; }
    }));
    // streamers whose streak is being watched (or queued) by auto-watch come first
    const ls = await lget('liveState', {});
    const streakFirst = new Set([ls.job?.login, ...(ls.queue || []).map(q => q.login)].filter(Boolean).map(x => x.toLowerCase()));
    let opened = false;
    for (const [login, x] of liveBy) {
      if (s.tabs[login] || s.dismissed[x.id] || watching.has(login) || streakFirst.has(login)) continue;
      if (self.inQuiet?.(cfg)) continue;   // quiet hours: don't open new lurk tabs
      const url = await self.withQuality(`https://www.twitch.tv/${login}`, login);
      let tab;
      win = await lurkWindow(s);
      if (!win) {
        // lurking comes last: no new lurk window at the window limit, or while a streak waits for a window
        const st = await sState(), lsw = await lget('liveState', {});
        if (st.waitCap || lsw.waitCap || !(await self.tsCanOpen?.())) { s.held = true; break; }
        s.held = false;
        win = await chrome.windows.create({ url, focused: false, width: LURK_W, height: LURK_H, type: 'normal' });
        await self.tsTrack?.(win.id);
        tab = win.tabs[0];
        s.windowId = win.id;
      } else {
        tab = await chrome.tabs.create({ windowId: win.id, url, active: false });
      }
      await chrome.tabs.update(tab.id, { muted: self.muteFor(cfg, 'lurk', login), autoDiscardable: false });
      s.tabs[login] = { tabId: tab.id, streamId: x.id, name: x.user_name };
      opened = true;
    }
    if (opened) await streakWindowsToFront();
    for (const [id, at] of Object.entries(s.dismissed)) if (Date.now() - at > 2 * DAY_MS) delete s.dismissed[id];
    win = await lurkWindow(s);
    const mineIds = new Set(Object.values(s.tabs).map(t => t.tabId));
    if (!win) s.windowId = null;
    else if (!win.tabs?.some(t => mineIds.has(t.id))) { try { await chrome.windows.remove(win.id); } catch {} s.windowId = null; }
    await kSave(s);
  });
}

async function lurkSchedule() {
  await chrome.alarms.clear('lurk-check');
  const cfg = await sCfg();
  if (lurkLogins(cfg).length && cfg.lurkOn !== false) chrome.alarms.create('lurk-check', { delayInMinutes: 2, periodInMinutes: 2 });
}
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'lurk-check') lurkCheck(); });
chrome.storage.onChanged.addListener((c, area) => {
  if (area !== 'local' || !c.streakCfg) return;
  const o = c.streakCfg.oldValue || {}, n = c.streakCfg.newValue || {};
  if (JSON.stringify(o.lurk || []) !== JSON.stringify(n.lurk || []) || o.lurkOn !== n.lurkOn) { lurkSchedule(); lurkCheck(); }
});
// Mute tabs setting changed: apply it to the Tab Slots tabs that are open right now (not ones you picked to watch).
chrome.storage.onChanged.addListener(async (c, area) => {
  if (area !== 'local' || !c.streakCfg) return;
  const o = c.streakCfg.oldValue || {}, n = c.streakCfg.newValue || {};
  if ((o.muteTabs || 'all') === (n.muteTabs || 'all') && JSON.stringify(o.perStreamer || {}) === JSON.stringify(n.perStreamer || {})) return;
  const cfg = await sCfg();
  const k = await kState(), st = await sState(), ls = await lget('liveState', {});
  const set = async (id, kind, login) => { if (id != null) { try { await chrome.tabs.update(id, { muted: self.muteFor(cfg, kind, login) }); } catch {} } };
  for (const [login, t] of Object.entries(k.tabs || {})) await set(t.tabId, 'lurk', login);
  if (st.job && !st.job.owned) await set(st.job.tabId, 'player', st.job.login);
  if (ls.job && !ls.job.owned) await set(ls.job.tabId, 'player', ls.job.login);
});
chrome.runtime.onInstalled.addListener(lurkSchedule);
chrome.runtime.onStartup.addListener(async () => {
  await klocked(async () => { const s = await kState(); s.tabs = {}; s.windowId = null; await kSave(s); });
  lurkSchedule(); setTimeout(lurkCheck, 5000);
});
// You closed a lurk tab: don't reopen that stream.
chrome.tabs.onRemoved.addListener((tabId) => klocked(async () => {
  const s = await kState();
  for (const [login, t] of Object.entries(s.tabs)) if (t.tabId === tabId) { s.dismissed[t.streamId] = Date.now(); delete s.tabs[login]; }
  await kSave(s);
}));

const LURK_CMDS = new Set(['lurkHello', 'lurkStatus', 'lurkCheckNow', 'lurkShow']);
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!LURK_CMDS.has(msg?.cmd)) return false;
  (async () => {
    const s = await kState();
    switch (msg.cmd) {
      case 'lurkHello': return reply({ lurk: Object.values(s.tabs).some(t => t.tabId === sender.tab?.id) });
      case 'lurkStatus': return reply(s);
      case 'lurkCheckNow': await lurkCheck(); return reply(true);
      case 'lurkShow': {
        const t = s.tabs[msg.login];
        if (t) { try { const tab = await chrome.tabs.update(t.tabId, { active: true }); await chrome.windows.update(tab.windowId, { focused: true, state: 'normal' }); } catch {} }
        return reply(true);
      }
    }
  })();
  return true;
});
