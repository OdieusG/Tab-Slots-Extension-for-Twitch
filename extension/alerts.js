// ---- Toolbar count, desktop notifications, quiet hours, sign-in expiry, diagnostics ----

// Quiet hours: nothing opens or notifies on its own between quietFrom and quietTo (may span midnight).
self.inQuiet = (cfg, now = new Date()) => {
  if (!cfg.quietOn) return false;
  const m = (t) => { const [h, mi] = String(t || '0:0').split(':').map(Number); return h * 60 + mi; };
  const cur = now.getHours() * 60 + now.getMinutes(), a = m(cfg.quietFrom || '23:00'), b = m(cfg.quietTo || '08:00');
  return a <= b ? cur >= a && cur < b : cur >= a || cur < b;
};

// What's waiting: at-risk VODs still in the list + live "Watch Streak" channels not yet counted today.
async function waiting() {
  const cfg = await sCfg();
  const st = await sState();
  const vods = st.queue.filter(v => v.atRisk || v.restored || (cfg.playStarred && v.starred));
  if (st.job) vods.unshift(st.job);
  const lsr = await lget('liveStreaks', null);
  const ls = await lget('liveState', {});
  const today = new Date().toDateString();
  const counted = new Set(Object.values(ls.done || {}).filter(d => /streak counted/.test(d.status) && new Date(d.at).toDateString() === today).map(d => (d.login || '').toLowerCase()));
  const live = lsr && Date.now() - lsr.at < 20 * 60000 ? lsr.items.filter(x => !counted.has(x.login)) : [];
  return { vods, live };
}

// Toolbar icon: number of streaks waiting (the NEW-after-update badge wins until the popup is opened).
async function updateBadge() {
  const ju = await lget('justUpdated', null);
  const seen = await lget('updateBadgeSeen', 0);
  if (ju && ju.at > seen) return;               // NEW badge still showing
  const { vods, live } = await waiting();
  const n = vods.length + live.length;
  try {
    await chrome.action.setBadgeBackgroundColor({ color: '#e8590c' });
    await chrome.action.setBadgeText({ text: n ? String(n) : '' });
    await chrome.action.setTitle({ title: n ? `Tab Slots: ${n} streak${n > 1 ? 's' : ''} waiting` : `Tab Slots ${chrome.runtime.getManifest().version}` });
  } catch {}
}
let badgeTimer = null;
const badgeSoon = () => { clearTimeout(badgeTimer); badgeTimer = setTimeout(updateBadge, 800); };
chrome.storage.onChanged.addListener((c, area) => {
  if (area === 'local' && (c.streakState || c.liveStreaks || c.liveState || c.updateBadgeSeen)) { badgeSoon(); notifySoon(); }
});

// Desktop notifications for new streaks (main computer only when one is set; respects quiet hours).
let notifyTimer = null;
const notifySoon = () => { clearTimeout(notifyTimer); notifyTimer = setTimeout(notifyNew, 1500); };
async function notifyNew() {
  const cfg = await sCfg();
  if (cfg.notify === false || self.inQuiet(cfg) || (await self.amMain?.()) === false || await self.pausedForStream()) return;
  const { vods, live } = await waiting();
  const sent = await lget('notified', {});
  const fresh = [
    ...vods.filter(v => v.atRisk && !sent['v' + v.vodId]).map(v => ({ key: 'v' + v.vodId, title: `🔥 Streak at risk: ${v.channel}`, msg: `Streak of ${v.streak ?? '?'} · watch the missed stream to save it`, act: { type: 'vod', id: v.vodId } })),
    ...live.filter(x => !sent['l' + x.login + new Date().toDateString()]).map(x => ({ key: 'l' + x.login + new Date().toDateString(), title: `🔴 ${x.name} is live`, msg: `Watch Streak ${x.streak ?? ''} not counted yet`, act: { type: 'live', login: x.login, name: x.name } })),
  ];
  for (const f of fresh.slice(0, 4)) {
    sent[f.key] = Date.now();
    const id = 'ts-' + f.key;
    await lset('notifAct_' + id, f.act);
    try { chrome.notifications.create(id, { type: 'basic', iconUrl: 'icons/icon128.png', title: f.title, message: f.msg + ' (click to watch)', priority: 1 }); } catch {}
  }
  for (const [k, t] of Object.entries(sent)) if (Date.now() - t > 3 * DAY_MS) delete sent[k];
  await lset('notified', sent);
}
chrome.notifications?.onClicked.addListener(async (id) => {
  const act = await lget('notifAct_' + id, null);
  chrome.notifications.clear(id);
  if (act?.type === 'vod') await streakPlayNow(act.id);
  if (act?.type === 'live' && self.liveWatchLogin) await self.liveWatchLogin(act.login, act.name);
});

// Streak expiry: warn once per streak when an at-risk one is close to running out (Settings → Warn when a
// streak has less than…). Deadline = 24 h after the missed stream ended (needs the Twitch sign-in for that time).
async function expiryCheck() {
  const cfg = await sCfg();
  const hrs = Number(cfg.expiryWarn ?? 2);
  if (!hrs || cfg.notify === false || self.inQuiet(cfg) || (await self.amMain?.()) === false || await self.pausedForStream()) return;
  const st = await sState();
  const sent = await lget('expiryWarned', {});
  const now = Date.now();
  for (const v of st.queue) {
    if (!v.atRisk || v.ended == null || sent[v.vodId]) continue;
    const ms = v.ended + DAY_MS - now;
    if (ms <= 0 || ms > hrs * 36e5) continue;
    sent[v.vodId] = now;
    const h = Math.floor(ms / 36e5), m = Math.round((ms % 36e5) / 6e4);
    const id = 'ts-exp-' + v.vodId;
    await lset('notifAct_' + id, { type: 'vod', id: v.vodId });
    try { chrome.notifications.create(id, { type: 'basic', iconUrl: 'icons/icon128.png', priority: 2, requireInteraction: true,
      title: `⏰ ${v.channel}'s streak runs out soon`, message: `${h ? h + 'h ' : ''}${m}m left to save your streak of ${v.streak ?? '?'} (click to watch now)` }); } catch {}
  }
  for (const [k, t] of Object.entries(sent)) if (now - t > 3 * DAY_MS) delete sent[k];
  await lset('expiryWarned', sent);
}
self.expiryCheck = expiryCheck;
chrome.alarms.create('expiry-check', { periodInMinutes: 10 });
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'expiry-check') expiryCheck(); });

// Sign-in expiry: re-validate hourly (Twitch asks apps to), remember when it expires, warn ahead.
async function validateSignIn() {
  const auth = await lget('streakAuth', null);
  if (!auth?.token) return;
  try {
    const r = await fetch('https://id.twitch.tv/oauth2/validate', { headers: { Authorization: 'OAuth ' + auth.token } });
    if (r.status === 401) { await lset('streakAuth', { ...auth, expired: true }); return; }
    if (!r.ok) return;
    const j = await r.json();
    await lset('streakAuth', { ...auth, expired: false, exp: Date.now() + j.expires_in * 1000 });
    const cfg = await sCfg();
    const days = j.expires_in / 86400;
    const last = await lget('expiryNotified', 0);
    if (days <= 3 && cfg.notify !== false && Date.now() - last > DAY_MS) {
      await lset('expiryNotified', Date.now());
      try { chrome.notifications.create('ts-expiry', { type: 'basic', iconUrl: 'icons/icon128.png', title: 'Twitch sign-in expiring',
        message: `Tab Slots' Twitch sign-in expires in ${Math.max(0, Math.floor(days))} day(s). Open the popup and click Reconnect.` }); } catch {}
    }
  } catch {}
}
chrome.alarms.create('validate', { periodInMinutes: 60 });
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'validate') validateSignIn(); });
chrome.runtime.onStartup.addListener(() => setTimeout(() => { validateSignIn(); updateBadge(); }, 5000));
chrome.runtime.onInstalled.addListener(() => setTimeout(() => { validateSignIn(); updateBadge(); }, 5000));

// Player quality: our player/lurk tabs get ?tsq=<quality> on the URL; quality.js applies it.
self.withQuality = async (url, login) => {
  const cfg = await sCfg();
  const q = cfg.perStreamer?.[(login || '').toLowerCase()]?.quality || cfg.quality || 'auto';
  if (q === 'auto') return url;
  try { const u = new URL(url); u.searchParams.set('tsq', q); return u.toString(); } catch { return url; }
};

// Diagnostics: a short, shareable report (no tokens).
async function diagnostics() {
  const cfg = await sCfg(), st = await sState(), ls = await lget('liveState', {}), auth = await lget('streakAuth', null);
  const pin = await self.pinStatus?.(), upd = await lget('updateStatus', {}), sync = await lget('syncInfo', null);
  const risk = await lget('atRisk', null), lsr = await lget('liveStreaks', null), main = await self.amMain?.();
  const ago = (t) => t ? `${Math.round((Date.now() - t) / 60000)} min ago` : 'never';
  const mask = (s) => s ? s.slice(0, 4) + '…' + s.slice(-2) : '(none)';
  return [
    `Tab Slots ${chrome.runtime.getManifest().version}${pin?.pinned ? ' (pinned)' : ''} · ${navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0] || ''}`,
    `Computer: ${await deviceName()} · main: ${main === true ? 'this one' : main === false ? 'another' : 'none set'} · sync: ${sync?.ok === false ? 'ERROR ' + sync.error : ago(sync?.at)}`,
    `Update: ${upd.action || '-'}`,
    `Twitch: ${auth?.token ? `connected as ${auth.login || '?'}${auth.expired ? ' (EXPIRED)' : auth.exp ? `, expires in ${Math.floor((auth.exp - Date.now()) / 864e5)} d` : ''}` : 'not connected'} · client ${mask(cfg.clientId)} · redirect ${cfg.redirectUri}`,
    `At-risk list: ${(risk?.items || []).length} (read ${ago(risk?.at)}; ${risk?.info || '-'})`,
    `Live streaks: ${(lsr?.items || []).length} (read ${ago(lsr?.at)}) · queue ${st.queue.length} · running ${st.running ? 'yes' : 'no'} · playing ${st.job?.channel || '-'}${st.job?.paused ? ' (paused)' : ''}`,
    `Auto-watch: ${cfg.autoLive ? 'on' : 'off'} · watching ${ls.job?.name || '-'} · queued ${(ls.queue || []).length} · lurk list ${cfg.lurk?.length || 0}`,
    `Settings: watch ${cfg.watchMinutes}m · live max ${cfg.liveMaxMinutes}m · windows ${cfg.focusMode} · quality ${cfg.quality || 'auto'} · notify ${cfg.notify !== false ? 'on' : 'off'} · quiet ${cfg.quietOn ? cfg.quietFrom + '-' + cfg.quietTo : 'off'}`,
    `Lists: ★ ${cfg.starred.length} · 👁 ${(cfg.lurk || []).length} · ignored ${cfg.ignored.length} · extra ${cfg.extraChannels.length}`,
    `Last error: ${st.lastError || '-'}${(await lget('streakAuthMsg', '')) ? ' · sign-in: ' + (await lget('streakAuthMsg', '')) : ''}`,
  ].join('\n');
}
chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.cmd === 'diagnostics') { diagnostics().then(reply); return true; }
  if (msg?.cmd === 'reconnect') { streakConnect().then(() => reply(true)).catch(e => reply({ error: String(e.message || e) })); return true; }
  return false;
});

// ---- Pause while you're streaming ----
// Every 2 min (signed in, setting on): is your own Twitch channel live? While it is, auto-watch and lurk
// stop and nothing opens or notifies on its own; Go still works if you press it. Everything resumes when you end.
async function meLiveCheck() {
  const main = await self.amMain?.();
  if (main === false || (main == null && (await lget('runAuto', true)) === false)) return;   // this computer doesn't run auto-watch/lurk
  const cfg = await sCfg();
  const auth = await lget('streakAuth', null);
  const prev = await lget('meLive', { live: false });
  if (cfg.pauseLive === false || !auth?.userId) { if (prev.live) await lset('meLive', { live: false, at: Date.now() }); return; }
  let live = false;
  try {
    const me = (await helix(`streams?user_id=${auth.userId}`)).data || [];
    live = me.some(x => x.user_id === auth.userId || (auth.login && (x.user_login || '').toLowerCase() === auth.login.toLowerCase()));   // only your own stream
  } catch { return; }
  await lset('meLive', { live, at: Date.now(), since: live ? (prev.live ? prev.since : Date.now()) : null });
  if (live && !prev.live) {   // you just went live: put everything away
    await self.liveStopAuto?.();
    await self.lurkCloseAll?.();
    const st = await sState();
    if (st.running && !st.job?.owned) await streakStop();
  }
  if (!live && prev.live) { setTimeout(() => { liveCheck(); lurkCheck(); }, 2000); }   // you ended: carry on
}
self.meLiveCheck = meLiveCheck;
// true while you're live (and the setting is on); checks older than 10 min don't count
self.pausedForStream = async () => {
  const cfg = await sCfg();
  if (cfg.pauseLive === false) return false;
  const m = await lget('meLive', null);
  return !!(m?.live && Date.now() - m.at < 10 * 60000);
};
chrome.alarms.create('me-live', { periodInMinutes: 2 });
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'me-live') meLiveCheck(); });
chrome.runtime.onStartup.addListener(() => setTimeout(meLiveCheck, 4000));
