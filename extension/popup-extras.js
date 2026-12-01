// HTML-escape anything inserted with innerHTML
const escHtml = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
(() => {
  const $ = (id) => document.getElementById(id);
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 60 ? `${m}m ago` : m < 2880 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`; };
  const line = (d) => `${d?.saved || 0} streak${d?.saved === 1 ? '' : 's'} saved · ${d?.live || 0} counted live · ${d?.bonuses || 0} bonus${d?.bonuses === 1 ? '' : 'es'} claimed`;
  let open = false;
  async function refresh() {
    const r = await chrome.runtime.sendMessage({ cmd: 'summary' });
    if (!r) return;
    const days = Object.keys(r.daily).sort().reverse().filter(k => k !== r.today).slice(0, 6);
    $('summary').innerHTML = `<b>Today${r.computers > 1 ? ` (${r.computers} computers)` : ''}:</b> ${line(r.daily[r.today])}` + (days.length
      ? `<details ${open ? 'open' : ''} id="sumHist" style="margin-top:2px"><summary>Last 7 days</summary>${days.map(k =>
          `<div style="color:#555">${new Date(k + 'T12:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}: ${line(r.daily[k])}</div>`).join('')}</details>` : '');
    $('sumHist')?.addEventListener('toggle', e => { open = e.target.open; });
    if (document.activeElement !== $('autoBackup')) $('autoBackup').checked = r.autoBackup;
    const b = r.lastBackup;
    $('backupInfo').innerHTML = b ? (b.ok ? `last: ${ago(b.at)}` : `<span class="err">failed: ${escHtml(b.error)}</span>`) : 'none yet';
  }
  async function loadSnaps() {
    const s = (await chrome.runtime.sendMessage({ cmd: 'snapshots' })) || [];
    const fmt = (t) => { const d = new Date(t), today = new Date().toDateString(), y = new Date(Date.now() - 864e5).toDateString();
      const day = d.toDateString() === today ? 'Today' : d.toDateString() === y ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
      return `${day} ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`; };
    const html = s.length ? s.slice().reverse().map(x => `<option value="${x.at}" title="Lurk: ${escHtml((x.lurkNames || []).join(', ') || 'none')}">${fmt(x.at)} · slots ${x.slots ?? '?'} · ★ ${x.starred ?? '?'} · 👁 ${x.lurk ?? '?'}</option>`).join('') : '<option value="">No snapshots yet</option>';
    if ($('snapPick').dataset.html !== html) { $('snapPick').dataset.html = html; $('snapPick').innerHTML = html; }
  }
  $('snapRestore').onclick = async () => {
    const at = Number($('snapPick').value); if (!at) return;
    const what = $('snapWhat').value;
    const label = { all: 'everything (slots, lists and settings)', slots: 'your slots only', lists: 'your ★ / 👁 / ignored / extra lists only' }[what];
    if (!confirm(`Restore ${label} from this snapshot? The rest stays as it is.`)) return;
    await chrome.runtime.sendMessage({ cmd: 'restoreSnapshot', at, what }); location.reload();
  };
  loadSnaps(); setInterval(loadSnaps, 10000);
  $('autoBackup').onchange = async (e) => {
    await chrome.storage.local.set({ autoBackup: e.target.checked });
    if (e.target.checked) await chrome.runtime.sendMessage({ cmd: 'backupNow' });
    refresh();
  };
  refresh();
  setInterval(refresh, 3000);
})();

// "Not followed on Twitch" list
(() => {
  const $ = (id) => document.getElementById(id);
  const agoS = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 60 ? `${m}m ago` : m < 2880 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`; };
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  async function load(force) {
    const r = await chrome.runtime.sendMessage({ cmd: 'notFollowed', force });
    if (!r) return;
    const html = r.error ? `<span class="err">${esc(r.error)}</span>`
      : !r.items.length ? 'None. Everyone in your lists is followed. ✔'
      : r.items.map(i => `<span class="tag">${esc(i.login)} <span style="color:#999">${i.lists.join(' ')}${i.visited ? ` visited ${agoS(i.visited)}` : ''}</span>
          <a href="https://www.twitch.tv/${encodeURIComponent(i.login)}" target="_blank" title="Open their channel to follow" style="margin-left:4px">open ↗</a>
          <span class="x" data-nfx="${esc(i.login)}" title="Dismiss">×</span></span>`).join('');
    if ($('nfList').dataset.html !== html) { $('nfList').dataset.html = html; $('nfList').innerHTML = html; $('nfList').style.cssText = 'display:flex;flex-wrap:wrap;margin-top:2px'; }
    $('nfList').querySelectorAll('[data-nfx]').forEach(b => b.onclick = async () => {
      const l = b.dataset.nfx;
      await chrome.runtime.sendMessage({ cmd: 'nfDismiss', login: l }); load(false);
      window.showUndoBar?.(`Dismissed ${l}`, async () => { await chrome.runtime.sendMessage({ cmd: 'nfDismiss', login: l, undo: true }); load(false); });
    });
    const n = r.items?.length || 0;
    $('nfSum').textContent = r.error ? '⚠ Not followed on Twitch (?)' : `⚠ Not followed on Twitch (${n})`;
  }
  $('nfRefresh').onclick = () => load(true);
  load(false);
  setInterval(() => load(false), 10000);
})();

// Sync status + per-computer auto switch
(() => {
  const $ = (id) => document.getElementById(id);
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`; };
  async function load() {
    const r = await chrome.runtime.sendMessage({ cmd: 'syncStatus' });
    if (!r) return;
    $('syncInfo').innerHTML = r.info?.ok === false
      ? `<span class="err">Sync problem: ${escHtml(r.info.error)}</span>`
      : `🔄 Synced with your Chrome account${r.info ? ` · ${ago(r.info.at)}` : ''} (${(r.bytes / 1024).toFixed(1)} KB of 100 KB). Other computers need this same build and Chrome sync on.`;
    if (document.activeElement !== $('runAuto')) $('runAuto').checked = r.runAuto;
  }
  $('runAuto').onchange = (e) => chrome.storage.local.set({ runAuto: e.target.checked });
  load(); setInterval(load, 5000);
})();

// Claim history (all computers)
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 60 ? `${m}m ago` : m < 2880 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`; };
  let view = 'recent';
  async function load() {
    const r = await chrome.runtime.sendMessage({ cmd: 'claimHistory' });
    if (!r) return;
    if (document.activeElement !== $('devName')) $('devName').value = r.thisName;
    $('claimSum').textContent = `Claim history (${r.log.length} recent${r.computers > 1 ? `, ${r.computers} computers` : ''})`;
    $('chRecent').style.fontWeight = view === 'recent' ? 'bold' : ''; $('chByCh').style.fontWeight = view === 'ch' ? 'bold' : '';
    const devTag = (d, mine) => `<span style="color:${mine ? '#6441a5' : '#1a7f9c'}" title="${mine ? 'this computer' : 'another computer'}">${esc(d)}</span>`;
    const html = !r.log.length ? '<div class="hint">No claims yet.</div>'
      : view === 'recent'
        ? r.log.map(e => `<div class="q"><b>${esc(e.ch)}</b><span class="t" style="color:#888">${ago(e.at)}</span>${devTag(e.dev, e.mine)}</div>`).join('')
        : r.byChannel.map(c => `<div class="q"><b>${esc(c.ch)}</b><span class="t">${c.n} claim${c.n > 1 ? 's' : ''} · last ${ago(c.last)}</span><span style="color:#888">${c.devs.map(esc).join(', ')}</span></div>`).join('');
    if ($('claimList').dataset.html !== html) { $('claimList').dataset.html = html; $('claimList').innerHTML = html; }
  }
  $('chRecent').onclick = () => { view = 'recent'; load(); };
  $('chByCh').onclick = () => { view = 'ch'; load(); };
  $('devName').onchange = (e) => chrome.storage.local.set({ deviceName: e.target.value.trim() });
  load(); setInterval(load, 4000);
})();

// Main computer
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  async function load() {
    const r = await chrome.runtime.sendMessage({ cmd: 'mainStatus' });
    if (!r) return;
    const isMe = r.main === r.me;
    $('mainInfo').innerHTML = !r.main ? '🏠 No main computer: every computer does its own background work.'
      : isMe ? '🏠 <b>This is the main computer</b>: it runs auto-watch, lurk and the scheduled checks.'
      : `🏠 Main computer: <b>${esc(r.mainName)}</b>. This one only reports visits, claims and progress.`;
    $('mainBtn').textContent = isMe ? 'Stop being main' : 'Make this the main computer';
    $('mainBtn').onclick = async () => { await chrome.runtime.sendMessage({ cmd: 'setMain', id: isMe ? null : r.me }); load(); };
    $('runAutoRow').style.display = r.main ? 'none' : '';
  }
  load(); setInterval(load, 5000);
})();

// Updates
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let note = '';
  async function load() {
    const r = await chrome.runtime.sendMessage({ cmd: 'updateStatus' });
    if (!r) return;
    $('updInfo').innerHTML = `⬆ Version <b>${esc(r.running)}</b>${r.action ? ` · ${esc(r.action)}` : ''}${note ? ` · ${esc(note)}` : ''}`;
  }
  $('updCheck').onclick = async () => { note = ''; await chrome.runtime.sendMessage({ cmd: 'checkUpdateNow' }); load(); };
  $('updPush').onclick = async () => { const r = await chrome.runtime.sendMessage({ cmd: 'pushUpdate' }); note = r?.msg || ''; load(); };
  load(); setInterval(load, 5000);
})();

// Version in the header + "updated" banner
(async () => {
  const $ = (id) => document.getElementById(id);
  const v = chrome.runtime.getManifest().version;
  $('verTag').textContent = 'v' + v;
  $('verTag').title = `Version ${v}`;
  const ps = await chrome.runtime.sendMessage({ cmd: 'pinStatus' });
  if (ps?.pinned) {
    $('verTag').innerHTML = `v${v} <span style="color:#c0392b" title="Loaded from a versions folder; it won't auto-update">📌 pinned${ps.newest ? ` · ${ps.newest} available` : ''}</span>`;
  }
  const { justUpdated } = await chrome.storage.local.get('justUpdated');
  chrome.runtime.sendMessage({ cmd: 'updateSeen' });           // opening the popup clears the toolbar badge
  if (justUpdated && justUpdated.to === v) {
    const notes = (await chrome.runtime.sendMessage({ cmd: 'releaseNotes', from: justUpdated.from, to: justUpdated.to })) || [];
    const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    $('updBannerText').innerHTML = `✨ <b>Updated</b> from ${esc(justUpdated.from)} to <b>${esc(justUpdated.to)}</b>`
      + (notes.length ? `<ul style="margin:3px 0 0;padding-left:16px">${notes.map(e => e.notes.map(n => `<li>${notes.length > 1 ? `<b>${esc(e.version)}</b>: ` : ''}${esc(n)}</li>`).join('')).join('')}</ul>` : '');
    $('updBanner').style.display = 'flex';
  }
  $('updBannerX').onclick = () => { $('updBanner').style.display = 'none'; chrome.runtime.sendMessage({ cmd: 'updateSeen', dismiss: true }); };
})();

// Full (permanent) not-followed log
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const d = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: '2-digit' });
  let view = 'now';
  async function load() {
    const log = (await chrome.runtime.sendMessage({ cmd: 'nfLog' })) || {};
    const rows = Object.entries(log).sort((a, b) => b[1].last - a[1].last);
    $('nfLogBtn').textContent = `Full log (${rows.length})`;
    $('nfNow').style.fontWeight = view === 'now' ? 'bold' : ''; $('nfLogBtn').style.fontWeight = view === 'log' ? 'bold' : '';
    $('nfList').style.display = view === 'now' ? 'flex' : 'none';
    $('nfLogList').style.display = view === 'log' ? '' : 'none';
    const html = rows.length ? rows.map(([l, e]) => `<div class="q"><b>${esc(l)}</b>
        <span class="t" style="color:#888">first ${d(e.first)} · last ${d(e.last)} · ${e.n || 1}×</span>
        ${e.followed ? `<span style="color:#1a9c4a" title="Followed ${e.followedAt ? d(e.followedAt) : ''}">✔ followed</span>`
                     : `<a href="https://www.twitch.tv/${encodeURIComponent(l)}" target="_blank">open ↗</a>`}</div>`).join('')
      : '<div class="hint">Nothing logged yet.</div>';
    if ($('nfLogList').dataset.html !== html) { $('nfLogList').dataset.html = html; $('nfLogList').innerHTML = html; }
  }
  $('nfNow').onclick = () => { view = 'now'; load(); };
  $('nfLogBtn').onclick = () => { view = 'log'; load(); };
  $('nfCsv').onclick = async () => {
    const log = (await chrome.runtime.sendMessage({ cmd: 'nfLog' })) || {};
    const iso = (t) => t ? new Date(t).toISOString().slice(0, 16).replace('T', ' ') : '';
    const csv = 'channel,first_visit,last_visit,visits,followed,followed_on\n' + Object.entries(log).sort((a, b) => a[0].localeCompare(b[0]))
      .map(([l, e]) => [l, iso(e.first), iso(e.last), e.n || 1, e.followed ? 'yes' : 'no', iso(e.followedAt)].join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `tab-slots-not-followed-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
  };
  load(); setInterval(load, 8000);
})();
