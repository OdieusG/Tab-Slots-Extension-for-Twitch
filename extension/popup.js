const list = document.getElementById('list');
const DAY_LABELS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
let slots = [];

const uid = () => Math.random().toString(36).slice(2, 10);
// Saved locally (no size limit worth worrying about); the background mirrors it to sync in chunks.
const save = () => chrome.storage.local.set({ slots }).catch(err => alert('Could not save slots: ' + err.message));
const send = (msg) => chrome.runtime.sendMessage(msg);

function normalizeUrl(u) {
  u = (u || '').trim();
  if (/^@?[a-z0-9_]{3,25}$/i.test(u)) return 'https://www.twitch.tv/' + u.replace(/^@/, '').toLowerCase();   // just a channel name
  if (/^(www\.|m\.)?twitch\.tv\//i.test(u)) return 'https://www.' + u.replace(/^(www\.|m\.)/i, '');
  if (u && !/^[a-z][a-z0-9+.-]*:/i.test(u)) u = 'https://' + u;
  return u;
}

function scheduleRow(slot, entry, idx) {
  const row = document.createElement('div');
  row.className = 'row';
  row.innerHTML = `
    <input class="t" type="time">
    <input class="u" type="text" placeholder="channel or URL at this time">
    <span class="days"></span>
    <button class="small x" title="Remove">✕</button>`;
  const t = row.querySelector('.t'), u = row.querySelector('.u');
  t.value = entry.time || '';
  u.value = entry.url || '';
  t.onchange = () => { entry.time = t.value; save(); };
  u.onchange = () => { entry.url = normalizeUrl(u.value); u.value = entry.url; save(); };
  const days = row.querySelector('.days');
  entry.days ||= [];
  DAY_LABELS.forEach((lbl, d) => {
    const b = document.createElement('button');
    b.textContent = lbl;
    b.title = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d];
    b.className = entry.days.includes(d) ? 'on' : '';
    b.onclick = () => {
      entry.days = entry.days.includes(d) ? entry.days.filter(x => x !== d) : [...entry.days, d].sort();
      b.className = entry.days.includes(d) ? 'on' : '';
      save();
    };
    days.appendChild(b);
  });
  row.querySelector('.x').onclick = () => { slot.schedule.splice(idx, 1); save(); render(); };
  return row;
}

async function render() {
  const status = (await send({ cmd: 'status' })) || {};
  list.innerHTML = '';
  slots.forEach((s, i) => {
    s.schedule ||= [];
    const st = status[s.id] || {};
    const el = document.createElement('div');
    el.className = 'slot';
    el.innerHTML = `
      <div class="row">
        <span class="num">${i + 1}</span>
        <span class="dot ${st.live ? 'on' : ''}"></span>
        <input class="name" type="text" placeholder="Name">
        <input class="url" type="text" placeholder="Twitch channel or full URL">
      </div>
      <div class="row">
        <label><input class="pin" type="checkbox"> pinned</label>
        <span class="now" style="flex:1"></span>
        <button class="load">Load</button>
        <button class="assign">Use this tab</button>
        <button class="up" title="Move up">↑</button>
        <button class="del" title="Remove slot">✕</button>
      </div>
      <div class="sched">
        <div class="entries"></div>
        <div class="row"><button class="small addTime">+ Add time</button></div>
      </div>`;
    const $ = (c) => el.querySelector(c);
    $('.name').value = s.name || '';
    $('.url').value = s.url || '';
    $('.pin').checked = !!s.pinned;
    if (st.now) { $('.now').textContent = 'Now: ' + st.now; $('.now').title = st.now; }

    $('.name').onchange = (e) => { s.name = e.target.value; save(); };
    $('.url').onchange = (e) => { s.url = normalizeUrl(e.target.value); e.target.value = s.url; save(); };
    $('.pin').onchange = (e) => { s.pinned = e.target.checked; save(); };
    $('.load').onclick = async () => { await save(); await send({ cmd: 'load', id: s.id }); render(); };
    $('.assign').onclick = async () => { await save(); await send({ cmd: 'assign', id: s.id }); render(); };
    $('.up').onclick = () => { if (i > 0) { [slots[i - 1], slots[i]] = [slots[i], slots[i - 1]]; save(); render(); } };
    $('.del').onclick = () => { slots.splice(i, 1); save(); render(); };

    s.schedule
      .map((e, idx) => ({ e, idx }))
      .sort((a, b) => (a.e.time || '').localeCompare(b.e.time || ''))
      .forEach(({ e, idx }) => $('.entries').appendChild(scheduleRow(s, e, idx)));
    $('.addTime').onclick = () => {
      s.schedule.push({ id: uid(), time: '', url: '', days: [] });
      save(); render();
    };
    list.appendChild(el);
  });
}

document.getElementById('add').onclick = () => {
  slots.push({ id: uid(), name: '', url: '', pinned: false, schedule: [] });
  save(); render();
};
document.getElementById('loadAll').onclick = async () => { await save(); await send({ cmd: 'loadAll' }); render(); };

(async () => {
  const { slots: s } = await chrome.storage.local.get('slots');
  slots = Array.isArray(s) ? s : ((await chrome.storage.sync.get('slots')).slots || []);
  render();
})();

// ---- Back up / restore -----------------------------------------------------
// Saves slots + schedules and Streak Saver settings (channels, ignored list, Client ID, redirect, timings).
// The Twitch sign-in token is NOT included; reconnect after restoring.
document.getElementById('exportBtn').onclick = async () => {
  const { slots: ls } = await chrome.storage.local.get('slots');
  const slots = Array.isArray(ls) ? ls : ((await chrome.storage.sync.get('slots')).slots || []);
  const { catchUp = false } = await chrome.storage.sync.get('catchUp');
  const { streakCfg = {}, nfLog = {} } = await chrome.storage.local.get(['streakCfg', 'nfLog']);
  const data = { app: 'tab-slots', version: chrome.runtime.getManifest().version, exported: new Date().toISOString(), slots, catchUp, streakCfg, nfLog };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url; a.download = `tab-slots-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
};
document.getElementById('importBtn').onclick = () => document.getElementById('importFile').click();
document.getElementById('importFile').onchange = async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'tab-slots' || !Array.isArray(data.slots)) throw new Error('Not a Tab Slots backup file');
    await chrome.storage.local.set({ slots: data.slots });
    await chrome.storage.sync.set({ catchUp: !!data.catchUp });
    if (data.nfLog && typeof data.nfLog === 'object') {     // merge, never drop entries
      const { nfLog: cur = {} } = await chrome.storage.local.get('nfLog');
      const m = { ...data.nfLog };
      for (const [l, e] of Object.entries(cur)) m[l] = m[l] ? { ...m[l], first: Math.min(m[l].first, e.first), last: Math.max(m[l].last, e.last), n: Math.max(m[l].n || 0, e.n || 0) } : e;
      await chrome.storage.local.set({ nfLog: m });
    }
    if (data.streakCfg && typeof data.streakCfg === 'object') {
      const { streakCfg: cur = {} } = await chrome.storage.local.get('streakCfg');
      await chrome.storage.local.set({ streakCfg: { ...cur, ...data.streakCfg } });
    }
    location.reload();
  } catch (err) {
    alert('Restore failed: ' + (err.message || err));
  }
};

// Catch-up option for scheduled switches missed while Chrome was closed (off by default).
chrome.storage.sync.get('catchUp').then(({ catchUp }) => { document.getElementById('catchUp').checked = !!catchUp; });
document.getElementById('catchUp').onchange = (e) => chrome.storage.sync.set({ catchUp: e.target.checked });
