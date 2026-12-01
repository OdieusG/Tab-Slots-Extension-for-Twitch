// Sort + filter + live/last-stream status for the Starred, Lurk and Ignored name lists.
(() => {
  const $ = (id) => document.getElementById(id);
  const BOXES = ['sStarred', 'kList', 'sIgnored'];
  let info = {}, signedIn = true, sort = 'added', filter = '';
  let cfgNow = { starred: [], lurk: [], autoLive: false };
  const loginOf = (t) => { const x = t.querySelector('.x'); return (x && (x.dataset.unstar || x.dataset.krm || x.dataset.un) || '').toLowerCase(); };
  const short = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 60 ? `${m}m ago` : m < 2880 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`; };

  function cmp(a, b) {
    const la = loginOf(a), lb = loginOf(b), ia = info[la] || {}, ib = info[lb] || {};
    const order = (x) => Number(x.dataset.order);
    if (sort === 'az') return la.localeCompare(lb);
    if (sort === 'live') return (ib.live - ia.live) || ((ib.last || 0) - (ia.last || 0)) || la.localeCompare(lb);
    if (sort === 'last') return ((ib.live ? Infinity : ib.last || 0) - (ia.live ? Infinity : ia.last || 0)) || la.localeCompare(lb);
    return order(a) - order(b);
  }

  let busy = false;
  function apply() {
    if (busy) return;
    busy = true;
    try {
      for (const id of BOXES) {
        const box = $(id);
        if (!box) continue;
        const tags = [...box.querySelectorAll(':scope > .tag')];
        tags.forEach((t, i) => {
          if (t.dataset.order == null) t.dataset.order = i;
          const l = loginOf(t), inf = info[l];
          let m = t.querySelector('.meta');
          if (!m) { m = document.createElement('span'); m.className = 'meta'; t.insertBefore(m, t.querySelector('.x')); }
          const marks = (id !== 'sStarred' && cfgNow.starred.includes(l) ? '<span class="ico star" title="Favorite">★</span>' : '')
                      + (cfgNow.starred.includes(l) && cfgNow.autoLive ? '<span class="ico auto" title="Auto-watched when live">▶</span>' : '')
                      + (id !== 'kList' && cfgNow.lurk.includes(l) ? '<span class="ico" title="Lurking">👁</span>' : '');
          const st = inf ? (inf.live ? ' ● live' : inf.last ? ` · ${short(inf.last)}` : '') : '';
          const html = marks + (st ? `<span style="color:${inf?.live ? '#1a9c4a' : '#777'}">${st}</span>` : '');
          if (m.dataset.h !== html) { m.dataset.h = html; m.innerHTML = html; }
          const show = (window.tsFuzzy ? window.tsFuzzy(filter, l) : l.includes(filter)) ? '' : 'none';
          if (t.style.display !== show) t.style.display = show;
        });
        const want = [...tags].sort(cmp);
        if (want.some((t, i) => t !== tags[i])) want.forEach(t => box.appendChild(t));
      }
    } finally { busy = false; }
  }

  async function load() {
    const logins = [];
    for (const id of BOXES) $(id)?.querySelectorAll('.tag').forEach(t => logins.push(loginOf(t)));
    const { streakCfg: c = {} } = await chrome.storage.local.get('streakCfg');
    cfgNow = { starred: (c.starred || []).map(x => x.toLowerCase()), lurk: (c.lurk || []).map(x => x.toLowerCase()), autoLive: !!c.autoLive };
    const r = await chrome.runtime.sendMessage({ cmd: 'channelInfo', logins });
    if (r) { info = { ...info, ...(r.info || {}) }; signedIn = r.signedIn; }
    $('listHint').textContent = signedIn ? '' : 'Connect Twitch (in ⚙ Settings) to see who is live and when they last streamed.';
    const { streakCfg: sc = {} } = await chrome.storage.local.get('streakCfg');
    $('streamersSum').textContent = `👥 Streamers (★ ${(sc.starred || []).length} · 👁 ${(sc.lurk || []).length} · ignored ${(sc.ignored || []).length})`;
    apply();
  }

  const obs = new MutationObserver(() => apply());
  BOXES.forEach(id => $(id) && obs.observe($(id), { childList: true }));
  chrome.storage.local.get('listSort').then(({ listSort }) => { sort = listSort || 'added'; $('listSort').value = sort; apply(); });
  $('listSort').onchange = (e) => { sort = e.target.value; chrome.storage.local.set({ listSort: sort }); apply(); drawFollowed(); if (sort === 'last') loadInfoForFollowed(); };
  async function loadInfoForFollowed() {
    if (!fol) return;
    const r = await chrome.runtime.sendMessage({ cmd: 'channelInfo', logins: fol.map(i => i.login) });
    if (r?.info) { info = { ...info, ...r.info }; drawFollowed(); }
  }
  setInterval(() => { if (sort === 'last' && fol && $('folBox').open) loadInfoForFollowed(); }, 6000);
  $('listFind').oninput = (e) => { filter = e.target.value.trim().toLowerCase(); apply(); };
  setTimeout(load, 300);
  setInterval(load, 5000);

  // ---- All followed channels ----
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let fol = null, folOpen = false, folMeta = {}, optsOpen = null;   // optsOpen: login whose ⚙ options are showing
  async function loadFollowed(force) {
    const r = await chrome.runtime.sendMessage({ cmd: 'followedList', force });
    if (!r) return;
    if (r.error) { $('folHint').innerHTML = `<span class="err">${esc(r.error)}</span>`; $('folSum').textContent = '📋 All followed channels'; return; }
    fol = r.items; folMeta = { total: r.total, pages: r.pages, at: r.at, user: r.user }; drawFollowed(); if (sort === 'last') loadInfoForFollowed();
  }
  // Per-streamer options (stored in streakCfg.perStreamer[login]; blank = use the normal setting)
  const optSummary = (o) => [o.quality && `quality ${o.quality === '160p30' ? '160p' : o.quality}`, o.sound === 'mute' && 'always muted',
    o.sound === 'sound' && 'never muted', o.auto === 'never' && 'never auto-watched'].filter(Boolean).join(', ');
  const optsEditor = (l, o) => {
    const sel = (key, opts) => `<select data-popt="${key}" data-login="${esc(l)}">${opts.map(([v, t]) => `<option value="${v}"${(o[key] || '') === v ? ' selected' : ''}>${t}</option>`).join('')}</select>`;
    return `<div class="popts" style="margin:0 0 6px 30px;padding:6px 8px;background:#f7f4ff;border-radius:6px;font-size:12px">
      <div class="row" style="margin:2px 0"><label style="width:70px">Quality</label>${sel('quality', [['', 'Normal setting'], ['160p30', 'Lowest (160p)'], ['360p30', '360p'], ['480p30', '480p'], ['720p60', '720p'], ['auto', 'Auto (Twitch decides)']])}</div>
      <div class="row" style="margin:2px 0"><label style="width:70px">Tab sound</label>${sel('sound', [['', 'Normal setting'], ['mute', 'Always mute this tab'], ['sound', 'Never mute this tab']])}</div>
      <div class="row" style="margin:2px 0"><label style="width:70px">Auto-watch</label>${sel('auto', [['', 'Allowed'], ['never', 'Never auto-watch (you can still click to watch)']])}</div></div>`;
  };
  async function drawFollowed() {
    if (!fol) return;
    const { streakCfg: c = {} } = await chrome.storage.local.get('streakCfg');
    const st = new Set((c.starred || []).map(x => x.toLowerCase())), lk = new Set((c.lurk || []).map(x => x.toLowerCase()));
    const ps = c.perStreamer || {};
    const f = $('listFind').value;
    const lastOf = (i) => i.live ? Infinity : (info[i.login]?.last || 0);
    const sorters = {
      added: (a, b) => (Date.parse(b.since || 0) || 0) - (Date.parse(a.since || 0) || 0),       // newest follow first
      az: (a, b) => a.name.localeCompare(b.name),
      live: (a, b) => (b.live - a.live) || a.name.localeCompare(b.name),
      last: (a, b) => (lastOf(b) - lastOf(a)) || a.name.localeCompare(b.name),
    };
    const rows = fol.filter(i => (window.tsFuzzy ? window.tsFuzzy(f, i.login, i.name) : true))
      .sort(sorters[sort] || sorters.live);
    const tot = folMeta.total, live = fol.filter(i => i.live).length;
    $('folSum').textContent = `📋 All followed channels (${fol.length}${tot != null && tot !== fol.length ? ` of ${tot} per Twitch` : ''}${live ? ` · ${live} live` : ''})`;
    const ago = folMeta.at ? Math.round((Date.now() - folMeta.at) / 60000) : null;
    $('folHint').innerHTML = (f.trim() ? `<b style="color:#c0392b">Showing ${rows.length} of ${fol.length}: filtered by "${esc(f)}" in the Find box above.</b> `
        : `Showing all ${fol.length}. `)
      + `${tot != null ? `Twitch says you follow ${tot}` : ''}${folMeta.user ? ` (account: ${esc(folMeta.user)})` : ''} · fetched ${ago == null ? '?' : ago + ' min ago'}. ★ to star, 👁 to lurk, ⚙ for options just for that streamer.`;
    const html = rows.map(i => `<div class="q">
        <button class="small mk${st.has(i.login) ? ' on' : ''}" data-fstar="${esc(i.login)}" style="${st.has(i.login) ? 'color:#e0a800' : 'color:#8a8a8a'}" title="${st.has(i.login) ? 'Unstar' : 'Star'}">${st.has(i.login) ? '★' : '☆'}</button>
        <button class="small mk${lk.has(i.login) ? ' on' : ' off'}" data-flurk="${esc(i.login)}" title="${lk.has(i.login) ? 'Stop lurking' : 'Lurk when live'}">👁</button>
        <button class="small mk${ps[i.login] ? ' on' : ' off'}" data-fopts="${esc(i.login)}" title="${ps[i.login] ? 'Custom options: ' + esc(optSummary(ps[i.login])) : 'Options for this streamer'}">⚙</button>
        <b>${esc(i.name)}</b>${i.live ? '<span style="color:#1a9c4a;font-size:11px">● live</span>' : ''}
        <span class="t" style="color:#999;font-size:11px">${sort === 'last' && !i.live
          ? (info[i.login]?.last ? 'streamed ' + short(info[i.login].last) : info[i.login] ? 'no recent streams' : 'checking…')
          : (i.since ? 'followed ' + new Date(i.since).toLocaleDateString(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' }) : '')}</span></div>`
        + (optsOpen === i.login ? optsEditor(i.login, ps[i.login] || {}) : '')).join('')
      || '<div class="hint">No matches.</div>';
    if ($('folList').dataset.html !== html) {
      $('folList').dataset.html = html; $('folList').innerHTML = html;
      $('folList').querySelectorAll('[data-fopts]').forEach(b => b.onclick = () => { optsOpen = optsOpen === b.dataset.fopts ? null : b.dataset.fopts; drawFollowed(); });
      $('folList').querySelectorAll('[data-popt]').forEach(sel => sel.onchange = async () => {
        const l = sel.dataset.login; const { streakCfg: c2 = {} } = await chrome.storage.local.get('streakCfg');
        const all = { ...(c2.perStreamer || {}) }, o = { ...(all[l] || {}) };
        if (sel.value === '') delete o[sel.dataset.popt]; else o[sel.dataset.popt] = sel.value;
        if (Object.keys(o).length) all[l] = o; else delete all[l];
        await chrome.storage.local.set({ streakCfg: { ...c2, perStreamer: all } });
      });
      $('folList').querySelectorAll('[data-fstar]').forEach(b => b.onclick = async () => { await chrome.runtime.sendMessage({ cmd: 'streakStar', login: b.dataset.fstar }); drawFollowed(); });
      $('folList').querySelectorAll('[data-flurk]').forEach(b => b.onclick = async () => {
        const l = b.dataset.flurk; const { streakCfg: c2 = {} } = await chrome.storage.local.get('streakCfg'); const list = c2.lurk || [];
        await chrome.storage.local.set({ streakCfg: { ...c2, lurk: list.map(x => x.toLowerCase()).includes(l) ? list.filter(x => x.toLowerCase() !== l) : [...list, l] } });
        drawFollowed();
      });
    }
  }
  $('folBox').addEventListener('toggle', (e) => { folOpen = e.target.open; if (folOpen && !fol) loadFollowed(false); });
  $('folRefresh').onclick = () => loadFollowed(true);
  $('listFind').addEventListener('input', () => drawFollowed());
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.streakCfg && fol) drawFollowed(); });
  loadFollowed(false);

  // ---- Lists backup ----
  const fmt = (t) => { const d = new Date(t), today = new Date().toDateString(), y = new Date(Date.now() - 864e5).toDateString();
    return `${d.toDateString() === today ? 'Today' : d.toDateString() === y ? 'Yesterday' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`; };
  async function loadHist() {
    const h = (await chrome.runtime.sendMessage({ cmd: 'listHistory' })) || [];
    const html = h.length ? h.map(e => `<option value="${e.at}">${fmt(e.at)} · ★ ${e.starred} · 👁 ${e.lurk} · ignored ${e.ignored}${e.extra ? ` · extra ${e.extra}` : ''}</option>`).join('')
                          : '<option value="">No earlier versions yet</option>';
    if ($('lsHist').dataset.html !== html) { $('lsHist').dataset.html = html; $('lsHist').innerHTML = html; }
  }
  $('lsSave').onclick = async () => {
    const data = await chrome.runtime.sendMessage({ cmd: 'listsExport' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    a.download = `tab-slots-lists-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    $('lsMsg').textContent = ` Saved: ★ ${data.starred.length} · 👁 ${data.lurk.length} · ${data.followed.length} follows`;
  };
  $('lsLoad').onclick = () => $('lsFile').click();
  $('lsFile').onchange = async (e) => {
    const file = e.target.files[0]; e.target.value = ''; if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (!['tab-slots-lists', 'tab-slots'].includes(data.app)) throw new Error('not a Tab Slots lists file');
      const lists = data.app === 'tab-slots' ? (data.streakCfg || {}) : data;   // a full backup file works too
      const merge = confirm('Merge with your current lists?\n\nOK = merge (add, remove nothing)\nCancel = replace your current lists');
      const n = await chrome.runtime.sendMessage({ cmd: 'listsImport', lists, mode: merge ? 'merge' : 'replace' });
      $('lsMsg').textContent = ` Loaded (${merge ? 'merged' : 'replaced'}): ★ ${n.starred} · 👁 ${n.lurk} · ignored ${n.ignored}`;
    } catch (err) { $('lsMsg').innerHTML = `<span class="err"> ${esc(err.message)}</span>`; }
  };
  $('lsHistBtn').onclick = async () => {
    const at = Number($('lsHist').value); if (!at) return;
    if (!confirm('Replace your current ★ / 👁 / ignored / extra lists with this earlier version?')) return;
    const n = await chrome.runtime.sendMessage({ cmd: 'listHistoryRestore', at });
    if (n) $('lsMsg').textContent = ` Restored: ★ ${n.starred} · 👁 ${n.lurk} · ignored ${n.ignored}`;
  };
  loadHist(); setInterval(loadHist, 5000);
})();
