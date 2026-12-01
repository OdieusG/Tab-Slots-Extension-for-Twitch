// ---- Updates between computers ------------------------------------------------
// Chrome won't let an extension rewrite its own files, so new files arrive by folder sync
// (Syncthing / OneDrive / Dropbox / a Pi share). This part notices them and reloads.
// It only ever moves UP: a copy on disk with the same or a lower version is ignored.

const cmpVer = (a, b) => {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d > 0 ? 1 : -1; }
  return 0;
};
const runningVersion = () => chrome.runtime.getManifest().version;

// Read manifest.json as it is on disk right now (unpacked extensions are served straight from the folder).
async function diskVersion() {
  try { const r = await fetch(chrome.runtime.getURL('manifest.json') + '?t=' + Date.now(), { cache: 'no-store' }); return (await r.json()).version; }
  catch { return null; }
}

async function checkForUpdate(reason = 'timer') {
  const pin = await self.pinStatus?.();
  if (pin?.pinned) {
    const status = { at: Date.now(), running: runningVersion(), reason, pinned: true,
      action: `📌 pinned to this version${pin.newest ? ` (newest: ${pin.newest})` : ''}` };
    await lset('updateStatus', status);
    return status;
  }
  const disk = await diskVersion();
  const run = runningVersion();
  const { updateNotice } = await chrome.storage.sync.get('updateNotice');
  const status = { at: Date.now(), running: run, disk, announced: updateNotice?.version || null, reason };
  if (disk && cmpVer(disk, run) > 0) {
    status.action = `reloading into ${disk}`;
    await lset('updateStatus', status);
    setTimeout(() => chrome.runtime.reload(), 500);
    return status;
  }
  status.action = updateNotice && cmpVer(updateNotice.version, run) > 0
    ? `update ${updateNotice.version} announced: waiting for the files to sync to this computer${updateNotice.notes?.length ? ' — ' + updateNotice.notes.join('; ') : ''}`
    : 'up to date';
  await lset('updateStatus', status);
  return status;
}

// "Push update": tell every computer the newest version available (only if it's higher than what's announced).
async function pushUpdate() {
  if ((await self.pinStatus?.())?.pinned) return { ok: false, msg: 'This computer is pinned to an older version; push from a computer on the current folder' };
  const disk = await diskVersion();
  const run = runningVersion();
  const v = disk && cmpVer(disk, run) > 0 ? disk : run;
  const { updateNotice } = await chrome.storage.sync.get('updateNotice');
  if (updateNotice && cmpVer(updateNotice.version, v) >= 0) return { ok: false, msg: `Version ${updateNotice.version} was already announced` };
  const notes = (await notesBetween(updateNotice?.version || run, v)).flatMap(e => e.notes).slice(0, 6);
  await chrome.storage.sync.set({ updateNotice: { version: v, at: Date.now(), from: await deviceName(), notes } });
  return { ok: true, msg: `Announced ${v} to your other computers` };
}

chrome.alarms.create('update-check', { periodInMinutes: 5 });
chrome.alarms.onAlarm.addListener(a => { if (a.name === 'update-check') checkForUpdate('timer'); });
chrome.storage.onChanged.addListener((c, area) => { if (area === 'sync' && c.updateNotice) checkForUpdate('announced'); });
chrome.runtime.onStartup.addListener(() => checkForUpdate('startup'));
chrome.runtime.onInstalled.addListener(() => checkForUpdate('installed'));

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.cmd === 'updateStatus') { (async () => reply({ ...(await lget('updateStatus', {})), running: runningVersion() }))(); return true; }
  if (msg?.cmd === 'checkUpdateNow') { checkForUpdate('manual').then(reply); return true; }
  if (msg?.cmd === 'pushUpdate') { pushUpdate().then(reply); return true; }
  return false;
});

// After an update: badge "NEW" on the toolbar icon + tooltip, and a banner in the popup until dismissed.
chrome.runtime.onInstalled.addListener(async (d) => {
  const now = runningVersion();
  if (d.reason === 'update' && d.previousVersion && d.previousVersion !== now) {
    await lset('justUpdated', { from: d.previousVersion, to: now, at: Date.now() });
    try {
      await chrome.action.setBadgeText({ text: 'NEW' });
      await chrome.action.setBadgeBackgroundColor({ color: '#1a9c4a' });
      await chrome.action.setTitle({ title: `Tab Slots updated ${d.previousVersion} → ${now}` });
    } catch {}
  }
});
chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.cmd === 'updateSeen') {
    (async () => {
      await lset('updateBadgeSeen', Date.now());   // the streak count takes over the badge (alerts.js)
      if (msg.dismiss) await chrome.storage.local.remove('justUpdated');
      reply(true);
    })();
    return true;
  }
  return false;
});

// Release notes for every version after `from` up to and including `to`.
async function notesBetween(from, to) {
  try {
    const log = await (await fetch(chrome.runtime.getURL('changelog.json') + '?t=' + Date.now(), { cache: 'no-store' })).json();
    return log.filter(e => cmpVer(e.version, from) > 0 && cmpVer(e.version, to) <= 0);
  } catch { return []; }
}
chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.cmd !== 'releaseNotes') return false;
  notesBetween(msg.from, msg.to).then(reply);
  return true;
});

// ---- Current vs pinned folders ----
// channel.json in the folder says "current" (the folder Push update fills) or "pinned" (an archived
// versions\tab-slots-X.Y.Z copy). Pinned computers never move; current ones publish the newest version.
async function channelInfo() {
  try { return await (await fetch(chrome.runtime.getURL('channel.json') + '?t=' + Date.now(), { cache: 'no-store' })).json(); }
  catch { return { channel: 'current' }; }
}
async function publishLatest() {
  const ch = await channelInfo();
  if (ch.channel === 'pinned') return;
  const { latestVersion } = await chrome.storage.sync.get('latestVersion');
  if (!latestVersion || cmpVer(runningVersion(), latestVersion) > 0) {
    try { await chrome.storage.sync.set({ latestVersion: runningVersion() }); } catch {}
  }
}
chrome.runtime.onInstalled.addListener(() => setTimeout(publishLatest, 3000));
chrome.runtime.onStartup.addListener(() => setTimeout(publishLatest, 3000));
self.pinStatus = async () => {
  const ch = await channelInfo();
  const { latestVersion, updateNotice } = await chrome.storage.sync.get(['latestVersion', 'updateNotice']);
  const newest = [latestVersion, updateNotice?.version].filter(Boolean).sort((a, b) => cmpVer(b, a))[0] || null;
  return { pinned: ch.channel === 'pinned', newest: newest && cmpVer(newest, runningVersion()) > 0 ? newest : null };
};

chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.cmd !== 'pinStatus') return false;
  self.pinStatus().then(reply);
  return true;
});
