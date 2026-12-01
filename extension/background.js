// Slot config (storage.sync):
//   [{ id, name, url, pinned, schedule: [{ id, time: "HH:MM", url, days: [0-6] }] }]
//   url = default page; schedule entries switch the tab at clock times (days: 0=Sun … 6=Sat).
// Runtime state (storage.session): map = slotId -> tabId, applied = slotId -> last schedule key applied.

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

// Slots live in LOCAL storage (no size trouble); sync.js mirrors them to the account in small chunks.
async function getSlots() {
  const { slots } = await chrome.storage.local.get('slots');
  if (Array.isArray(slots)) return slots;
  const legacy = (await chrome.storage.sync.get('slots')).slots;   // older builds kept them in sync storage
  return Array.isArray(legacy) ? legacy : [];
}
async function getSession(key, def) {
  const r = await chrome.storage.session.get(key);
  return r[key] ?? def;
}
const setSession = (key, val) => chrome.storage.session.set({ [key]: val });

// ---- schedule logic -------------------------------------------------------

// The schedule entry that should be showing right now: the most recent
// (time, day) occurrence at or before `now`, looking back up to a week.
function currentEntry(slot, now = new Date()) {
  const sched = (slot.schedule || []).filter(e => e.url && /^\d\d:\d\d$/.test(e.time));
  if (!sched.length) return null;
  for (let back = 0; back <= 7; back++) {
    const day = new Date(now);
    day.setDate(now.getDate() - back);
    let best = null;
    for (const e of sched) {
      const days = e.days?.length ? e.days : ALL_DAYS;
      if (!days.includes(day.getDay())) continue;
      const [h, m] = e.time.split(':').map(Number);
      const t = new Date(day);
      t.setHours(h, m, 0, 0);
      if (t <= now && (!best || t > best.t)) best = { e, t };
    }
    if (best) return { url: best.e.url, key: `${best.e.id}@${best.t.getTime()}` };
  }
  return null;
}

const targetUrl = (slot) => currentEntry(slot)?.url || slot.url;

// ---- tab handling ---------------------------------------------------------

async function boundTab(slotId) {
  const map = await getSession('map', {});
  if (map[slotId] == null) return null;
  try { return await chrome.tabs.get(map[slotId]); } catch { return null; }
}

// After a browser restart tab IDs change; adopt an open tab already showing
// one of this slot's pages instead of opening a duplicate.
async function adoptTab(slot) {
  const urls = new Set([slot.url, ...(slot.schedule || []).map(e => e.url)].filter(Boolean));
  const map = await getSession('map', {});
  const taken = new Set(Object.values(map));
  const tabs = await chrome.tabs.query({});
  const tab = tabs.find(t => !taken.has(t.id) && (urls.has(t.url) || urls.has(t.pendingUrl)));
  if (tab) { map[slot.id] = tab.id; await setSession('map', map); }
  return tab || null;
}

async function loadSlot(slot, { focus = true, url } = {}) {
  if (!slot) return;
  url = url || targetUrl(slot);
  if (!url) return;
  let tab = (await boundTab(slot.id)) || (await adoptTab(slot));
  if (tab) {
    const same = tab.url === url;
    tab = await chrome.tabs.update(tab.id, { ...(same && !focus ? {} : { url }), active: focus || tab.active, pinned: !!slot.pinned });
    if (focus) await chrome.windows.update(tab.windowId, { focused: true });
  } else {
    tab = await chrome.tabs.create({ url, active: focus, pinned: !!slot.pinned });
    const map = await getSession('map', {});
    map[slot.id] = tab.id;
    await setSession('map', map);
  }
}

async function loadAll() {
  for (const s of await getSlots()) await loadSlot(s, { focus: false });
}

async function assignCurrent(slotId) {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab) return;
  const map = await getSession('map', {});
  for (const k of Object.keys(map)) if (map[k] === tab.id) delete map[k];
  map[slotId] = tab.id;
  await setSession('map', map);
  await loadSlot((await getSlots()).find(s => s.id === slotId));
}

// ---- scheduler ------------------------------------------------------------
// A slot switches only when one of its scheduled times actually passes while Chrome is running:
// every tick fires entries whose time falls in (lastTick, now]. Reloading the extension or editing
// a schedule never loads anything by itself. Optional: catch up on a switch missed while Chrome was closed.

function latestBetween(slot, from, to) {
  const sched = (slot.schedule || []).filter(e => e.url && /^\d\d:\d\d$/.test(e.time));
  let best = null;
  const day = new Date(to); day.setHours(0, 0, 0, 0);
  for (let i = 0; i <= 7; i++) {
    const d = new Date(day); d.setDate(day.getDate() - i);
    if (d.getTime() + 864e5 <= from) break;
    for (const e of sched) {
      const days = e.days?.length ? e.days : ALL_DAYS;
      if (!days.includes(d.getDay())) continue;
      const [h, m] = e.time.split(':').map(Number);
      const t = new Date(d); t.setHours(h, m, 0, 0);
      const ts = t.getTime();
      if (ts > from && ts <= to && (!best || ts > best.ts)) best = { e, ts };
    }
  }
  return best;
}

let ticking = false;
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const now = Date.now();
    const { lastTick } = await chrome.storage.local.get('lastTick');
    await chrome.storage.local.set({ lastTick: now });
    if (!lastTick) return;
    const from = Math.max(lastTick, now - 7 * 864e5);
    for (const s of await getSlots()) {
      const hit = latestBetween(s, from, now);
      if (hit) await loadSlot(s, { focus: false, url: hit.e.url });
    }
  } finally {
    ticking = false;
  }
}

async function ensureAlarm() {
  if (!(await chrome.alarms.get('tick'))) {
    const nextMinute = Math.ceil(Date.now() / 60000) * 60000;
    chrome.alarms.create('tick', { when: nextMinute + 1000, periodInMinutes: 1 });
  }
}

chrome.alarms.onAlarm.addListener(a => { if (a.name === 'tick') tick(); });
// Installed / updated / reloaded: start counting from now, so nothing loads.
chrome.runtime.onInstalled.addListener(async () => { await chrome.storage.local.set({ lastTick: Date.now() }); ensureAlarm(); });
// Chrome started: only catch up on missed switches if that option is on.
chrome.runtime.onStartup.addListener(async () => {
  const { catchUp } = await chrome.storage.sync.get('catchUp');
  if (!catchUp) await chrome.storage.local.set({ lastTick: Date.now() });
  ensureAlarm();
  setTimeout(tick, 3000); // let session restore finish first
});
ensureAlarm();

// ---- events ---------------------------------------------------------------

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const map = await getSession('map', {});
  let changed = false;
  for (const k of Object.keys(map)) if (map[k] === tabId) { delete map[k]; changed = true; }
  if (changed) await setSession('map', map);
});

chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd === 'load-all') return loadAll();
  const m = cmd.match(/^slot-(\d+)$/);
  if (m) await loadSlot((await getSlots())[Number(m[1]) - 1]);
});

importScripts('streak.js');
importScripts('live.js');
importScripts('extras.js');
importScripts('lurk.js');
importScripts('sync.js');
importScripts('updater.js');
importScripts('alerts.js');

const SLOT_CMDS = new Set(['load', 'loadAll', 'assign', 'status']);
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (!SLOT_CMDS.has(msg?.cmd)) return false;
  (async () => {
    const slots = await getSlots();
    if (msg.cmd === 'load') await loadSlot(slots.find(s => s.id === msg.id));
    else if (msg.cmd === 'loadAll') await loadAll();
    else if (msg.cmd === 'assign') await assignCurrent(msg.id);
    else if (msg.cmd === 'status') {
      const out = {};
      for (const s of slots) out[s.id] = { live: !!(await boundTab(s.id)), now: targetUrl(s) || '' };
      return reply(out);
    }
    reply(true);
  })();
  return true;
});

// After an install/update/reload, open Twitch tabs still run the old (now disconnected) script.
// Push the current one into them so features work without refreshing those tabs.
async function injectIntoOpenTwitchTabs() {
  const tabs = await chrome.tabs.query({ url: 'https://www.twitch.tv/*' });
  for (const t of tabs) {
    if (t.discarded) continue;
    try { await chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['content-twitch.js'] }); } catch {}
  }
}
chrome.runtime.onInstalled.addListener(injectIntoOpenTwitchTabs);
