
// Twitch channel names: accept "mad_matty_", "@mad_matty_", "twitch.tv/mad_matty_", or a full link.
window.twitchName = (v) => (String(v || '').trim().toLowerCase()
  .replace(/^@/, '').replace(/^(https?:\/\/)?(www\.|m\.)?twitch\.tv\//, '').split(/[/?#\s]/)[0].match(/^[a-z0-9_]{1,25}$/) || [''])[0];   // Twitch names only: letters, digits, _
(() => {
  const $ = (id) => document.getElementById(id);
  const send = (m) => chrome.runtime.sendMessage(m);
  const DEF = { focusMode: 'start', clientId: '', redirectUri: 'https://localhost:3000', starred: [], playStarred: false, extraChannels: [], ignored: [], watchMinutes: 10, liveMinutes: 5, scanEvery: 30,
                phrases: ['streak saved', 'saved your streak', 'streak recovered', 'streak restored'] };
  let cfg = { ...DEF };
  let connSeen = false;
  let otherOpen = false;
  // Save only the fields this part of the popup edits; never write back stale copies of lists
  // that other parts manage (stars, ignored, Lurk list, auto-watch).
  const OWN = ['clientId', 'redirectUri', 'watchMinutes', 'liveMinutes', 'scanEvery', 'extraChannels', 'phrases', 'playStarred', 'focusMode'];
  const save = async () => {
    const { streakCfg: cur = {} } = await chrome.storage.local.get('streakCfg');
    const patch = {}; for (const k of OWN) if (k in cfg) patch[k] = cfg[k];
    await chrome.storage.local.set({ streakCfg: { ...cur, ...patch } });
  };
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`; };
  const left = (ended) => {
    const ms = ended + 864e5 - Date.now(), h = ms / 36e5;
    const txt = h >= 1 ? `${Math.floor(h)}h ${Math.floor((h % 1) * 60)}m left` : `${Math.max(0, Math.round(h * 60))}m left`;
    const warn = Number(cfg.expiryWarn ?? 2) || 3;
    return h < warn ? `<b style="color:#c0392b" title="Running out: watch it soon">⏰ ${txt}</b>` : txt;
  };

  const playableV = (v) => v.atRisk || (cfg.playStarred && v.starred);

  let undoTimer = null;
  // Shared undo bar (also used by the Lurk list in popup-live.js).
  window.showUndoBar = (text, onUndo) => {
    $('sUndoText').textContent = text;
    $('sUndo').style.display = 'flex';
    $('sUndoBtn').onclick = async () => { await onUndo(); hideUndo(); refresh(); };
    clearTimeout(undoTimer); undoTimer = setTimeout(hideUndo, 10000);
  };
  function showUndo(text, vodId) { window.showUndoBar(text, () => send({ cmd: 'streakRestore', vodId })); }
  function hideUndo() { $('sUndo').style.display = 'none'; }

  let lastSt = null, goClickedAt = 0;
  // Loose search: ignores case, spaces, _ and -; matches any part, or the letters in order ("shnt" -> ShroudedNate).
  const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  function fuzzy(q, ...fields) {
    q = squash(q);
    if (!q) return true;
    return fields.some(f => {
      f = squash(f);
      if (f.includes(q)) return true;
      let i = 0; for (const ch of f) if (ch === q[i]) i++;
      return i === q.length;
    });
  }
  window.tsFuzzy = fuzzy;
  function bindItems(root) {
    root.querySelectorAll('[data-wlive]').forEach(b => b.onclick = async () => { await send({ cmd: 'liveWatchLogin', login: b.dataset.wlive, name: b.dataset.wname }); refresh(); });
    root.querySelectorAll('[data-lurk]').forEach(b => b.onclick = async () => {
      const l = b.dataset.lurk.toLowerCase();
      const { streakCfg: c = {} } = await chrome.storage.local.get('streakCfg');
      const list = c.lurk || [];
      const on = list.map(x => x.toLowerCase()).includes(l);
      await chrome.storage.local.set({ streakCfg: { ...c, lurk: on ? list.filter(x => x.toLowerCase() !== l) : [...list, l] } });
      await loadCfg(); refresh();
      window.showUndoBar?.(on ? `Stopped lurking ${l}` : `Lurking ${l} when live`, async () => {
        const { streakCfg: c2 = {} } = await chrome.storage.local.get('streakCfg');
        const l2 = c2.lurk || [];
        await chrome.storage.local.set({ streakCfg: { ...c2, lurk: on ? [...l2, l] : l2.filter(x => x.toLowerCase() !== l) } });
        await loadCfg();
      });
    });
    root.querySelectorAll('[data-rm]').forEach(b => b.onclick = async () => {
      const v = (lastSt?.queue || []).find(x => x.vodId === b.dataset.rm);
      await send({ cmd: 'streakRemove', vodId: b.dataset.rm });
      showUndo(`Removed ${v?.channel || 'stream'}`, b.dataset.rm); refresh();
    });
    root.querySelectorAll('[data-play]').forEach(b => b.onclick = async () => { await send({ cmd: 'streakPlayNow', vodId: b.dataset.play }); refresh(); });
    root.querySelectorAll('[data-star]').forEach(b => b.onclick = async () => {
      await send({ cmd: 'streakStar', login: b.dataset.star }); await loadCfg(); refresh();
    });
    root.querySelectorAll('[data-ig]').forEach(b => b.onclick = async () => {
      await send({ cmd: 'streakIgnore', login: b.dataset.ig }); await loadCfg(); refresh();
    });

  }

  async function refresh() {
    const st = await send({ cmd: 'streakStatus' });
    if (!st || st.error) return;
    lastSt = st;
    $('sWho').textContent = st.login ? `· ${st.login}` : '· not connected';
    $('twConnState').innerHTML = st.login ? `· <span style="color:#1a9c4a">connected as ${esc(st.login)}</span>` : '· <span style="color:#c0392b">not connected</span>';
    if (!connSeen) { connSeen = true; if (!st.login) $('twConn').open = true; }   // only opens on its own when you need to connect

    let html = '';
    if (st.authMsg) html += `<div class="err">${esc(st.authMsg)}</div>`;
    if (st.lastError) html += `<div class="err">${esc(st.lastError)}</div>`;
    if (st.scanning) html += `<div>Checking Twitch…</div>`;
    else if (st.lastScan) html += `<div>${st.queue.filter(playableV).length + (st.job ? 1 : 0)} streak(s) at risk${st.pendingLive?.length ? ` · <b style="color:#c0392b">${st.pendingLive.length} live streak${st.pendingLive.length > 1 ? 's' : ''} not counted yet</b>` : ''}${st.riskAt ? ` · Twitch list read ${ago(st.riskAt)}` : ''}</div>${st.riskInfo ? `<div class="hint">Source: ${esc(st.riskInfo)}</div>` : ''}`;
    if (st.running && !st.job && st.waitLive && st.liveJob) html += `<div style="color:#6441a5">⏸ VODs wait while auto-watch saves ${esc(st.liveJob.name)}'s live streak: one player at a time, so the one on screen counts.</div>`;
    if (st.running && !st.job && st.waitCap) html += `<div style="color:#6441a5">⏸ Holding off: 2 Tab Slots windows are already open. It carries on as soon as one closes (checked every minute).</div>`;
    $('sStatus').innerHTML = html;
    const cur = st.job ? st.job.channel : st.liveJob ? st.liveJob.name : null;
    $('sSkip').textContent = cur ? `Skip ${cur.length > 14 ? cur.slice(0, 13) + '…' : cur}` : 'Skip current';
    $('sSkip').disabled = !cur;
    $('sStop').disabled = !(st.running || st.job || st.liveJob);
    const starting = Date.now() - goClickedAt < 4000 && !st.running && !st.job;
    $('sGo').textContent = starting ? 'Starting…' : st.running ? 'Running…' : '▶ Go';
    $('sGo').disabled = starting || st.running;

    const rows = [];
    if (st.job) rows.push(`<div class="q cur"><b class="play" data-play="${esc(st.job.vodId)}" title="Show the player window">▶ ${esc(st.job.channel)}</b><span class="t" title="${esc(st.job.title)}">${esc(st.job.title)}</span>
      <span>${st.job.paused ? '<span style="color:#c0392b" title="Twitch only counts the view while the player window is in front and focused">⏸ paused: window minimized or covered</span> ' : ''}${Math.floor((st.job.watched || 0) / 60)}/${cfg.watchMinutes}m</span></div>`);
    const lurkSet = new Set((cfg.lurk || []).map(x => x.toLowerCase()));
    const marks = (v) => {
      const l = (v.login || '').toLowerCase(), lurking = lurkSet.has(l);
      return `<span style="white-space:nowrap">`
        + `<button class="small mk${v.starred ? ' on' : ''}" data-star="${esc(v.login)}" title="${v.starred ? 'Favorite (click to unstar)' : 'Make favorite'}" style="${v.starred ? 'color:#e0a800' : 'color:#8a8a8a'}">${v.starred ? '★' : '☆'}</button>`
        + (v.starred && cfg.autoLive ? `<span class="ico auto" title="Auto-watched when they go live" style="margin:0 2px">▶</span>` : '')
        + `<button class="small mk${lurking ? ' on' : ' off'}" data-lurk="${esc(v.login)}" title="${lurking ? 'Lurking when live (click to stop)' : 'Lurk (watch &amp; stay) when live'}">👁</button>`
        + `</span>`;
    };
    const item = (v) => `<div class="q" style="${playableV(v) ? '' : 'opacity:.6'}">
      ${marks(v)}
      ${v.atRisk ? `<span class="ico risk" title="Twitch says this streak is at risk" style="white-space:nowrap">🔥${v.streak ?? ''}</span>` : ''}
      <b class="play" data-play="${esc(v.vodId)}" title="Play now">${esc(v.channel)}</b><span class="t" title="${esc(v.title)}">${esc(v.title || (v.atRisk ? 'Save your Streak' : ''))}</span>
      ${v.ended ? `<span style="color:#888;white-space:nowrap">${left(v.ended)}</span>` : (v.atRisk && !st.login ? '<span class="hint" title="Connect Twitch in Settings to see time left" style="margin:0">? left</span>' : '')}
      <button class="small" data-rm="${esc(v.vodId)}" title="Remove this one">✕</button>
      ${v.atRisk ? '' : `<button class="small" data-ig="${esc(v.login)}" title="Always ignore this channel">ignore</button>`}</div>`;
    const go = st.queue.filter(playableV), rest = st.queue.filter(v => !playableV(v));
    for (const x of (st.pendingLive || [])) {
      const watching = st.liveJob?.login === x.login;
      rows.push(`<div class="q"${watching ? ' style="background:#eefaf1"' : ''}>${marks({ login: x.login, starred: cfg.starred.map(s => s.toLowerCase()).includes(x.login) })}
        <span class="ico risk" style="white-space:nowrap" title="Watch streak not counted for today's stream yet">🔥${x.streak ?? ''}</span>
        <b class="play" data-wlive="${esc(x.login)}" data-wname="${esc(x.name)}" title="Watch now">${esc(x.name)}</b>
        <span class="t" style="color:#c0392b">🔴 live · ${watching ? 'watching now…' : 'streak not counted yet'}</span></div>`);
    }
    go.forEach(v => rows.push(item(v)));
    if (!go.length && !st.job && !(st.pendingLive || []).length && st.lastScan && !st.scanning)
      rows.push(`<div class="hint">No streaks at risk${st.riskAt ? ` (Twitch checked ${ago(st.riskAt)})` : ' found yet. Click ↻ Refresh list'}. 🎉</div>`);
    // "Other recent streams": static box (so the Find box keeps focus), sorted + filtered
    const f = $('otherFind').value;
    const sorters = {
      recent: (a, b) => (b.ended || 0) - (a.ended || 0),
      az: (a, b) => (a.channel || '').localeCompare(b.channel || ''),
      starred: (a, b) => (b.starred - a.starred) || ((b.ended || 0) - (a.ended || 0)),
      left: (a, b) => (a.ended || Infinity) - (b.ended || Infinity),
    };
    const shown = rest.filter(v => fuzzy(f, v.login, v.channel))
                      .sort(sorters[$('otherSort').value] || sorters.recent);
    $('sOtherBox').style.display = rest.length || Object.values(st.done).some(d => d.status === 'removed') || (cfg.ignored || []).length ? '' : 'none';
    $('sOtherSum').textContent = `Other recent streams from followed channels (${rest.length}): not played`;
    const otherHtml = shown.map(item).join('') || '<div class="hint">No matches.</div>';
    // Hidden: streams you removed with ✕ (still within 24h) + channels you ignored
    const hiddenStreams = Object.entries(st.done).filter(([, d]) => d.status === 'removed' && d.item && !d.item.atRisk && (!d.item.ended || Date.now() - d.item.ended < 864e5));
    const hiddenChans = cfg.ignored || [];
    const nHidden = hiddenStreams.length + hiddenChans.length;
    $('sHiddenBox').style.display = nHidden ? '' : 'none';
    $('sHiddenSum').textContent = `Hidden (${nHidden}) · show`;
    const hidHtml = hiddenStreams.map(([id, d]) => `<div class="q" style="opacity:.75"><b>${esc(d.channel)}</b><span class="t">${esc(d.title || '')}</span><span class="hint" style="margin:0">removed</span>
        <button class="small" data-unhide="${esc(id)}">↩ Show again</button></div>`).join('')
      + hiddenChans.map(l => `<div class="q" style="opacity:.75"><b>${esc(l)}</b><span class="t"></span><span class="hint" style="margin:0">ignored channel</span>
        <button class="small" data-unignore="${esc(l)}">↩ Show again</button></div>`).join('');
    if ($('sHiddenList').dataset.html !== hidHtml) {
      $('sHiddenList').dataset.html = hidHtml; $('sHiddenList').innerHTML = hidHtml;
      $('sHiddenList').querySelectorAll('[data-unhide]').forEach(b => b.onclick = async () => { await send({ cmd: 'streakRestore', vodId: b.dataset.unhide }); refresh(); });
      $('sHiddenList').querySelectorAll('[data-unignore]').forEach(b => b.onclick = async () => { await send({ cmd: 'streakUnignore', login: b.dataset.unignore }); await loadCfg(); send({ cmd: 'streakScan', force: true }); setTimeout(refresh, 800); });
    }
    if ($('sOtherList').dataset.html !== otherHtml) { $('sOtherList').dataset.html = otherHtml; $('sOtherList').innerHTML = otherHtml; bindItems($('sOtherList')); }
    const qHtml = rows.join('');
    const qChanged = $('sQueue').dataset.html !== qHtml;
    if (qChanged) { $('sQueue').dataset.html = qHtml; $('sQueue').innerHTML = qHtml; }
    if (qChanged) bindItems($('sQueue'));
    if (document.activeElement !== $('sClaim')) $('sClaim').checked = st.autoClaim;
    const c = st.claim;
    $('sClaimStats').textContent = c && c.total ? `${c.day === new Date().toDateString() ? c.today : 0} today · ${c.total} total${st.computers > 1 ? ` (${st.computers} computers)` : ''}${c.last ? ` · last: ${c.last.channel} ${ago(c.last.at)}` : ''}` : 'none claimed yet';
    const doneHtml = Object.entries(st.done).sort((a, b) => b[1].at - a[1].at).slice(0, 20)
      .map(([id, d]) => `<li><b>${esc(d.channel)}</b>: ${esc(d.status)} (${ago(d.at)}) <button class="small" data-restore="${esc(id)}" title="Put back in the list">↩</button></li>`).join('') || '<li>none yet</li>';
    if ($('sDone').dataset.html !== doneHtml) {   // redraw only on change, so buttons don't vanish mid-click
      $('sDone').dataset.html = doneHtml; $('sDone').innerHTML = doneHtml;
      $('sDone').querySelectorAll('[data-restore]').forEach(b => b.onclick = async () => { await send({ cmd: 'streakRestore', vodId: b.dataset.restore }); refresh(); });
    }
    return st;
  }

  function renderStarred() {
    const el = $('sStarred');
    el.innerHTML = cfg.starred.length ? cfg.starred.map(l => `<span class="tag">${esc(l)}<span class="x" data-unstar="${esc(l)}" title="Unstar">×</span></span>`).join('') : 'none';
    el.querySelectorAll('[data-unstar]').forEach(t => t.onclick = async () => {
      const l = t.dataset.unstar;
      await send({ cmd: 'streakStar', login: l }); await loadCfg();
      window.showUndoBar(`Unstarred ${l}`, async () => { await send({ cmd: 'streakStar', login: l }); await loadCfg(); });
    });
  }

  function renderIgnored() {
    const el = $('sIgnored');
    el.innerHTML = cfg.ignored.length ? cfg.ignored.map(l => `<span class="tag">${esc(l)}<span class="x" data-un="${esc(l)}" title="Un-ignore">×</span></span>`).join('') : 'none';
    el.querySelectorAll('[data-un]').forEach(t => t.onclick = async () => {
      const l = t.dataset.un;
      await send({ cmd: 'streakUnignore', login: l }); await loadCfg();
      window.showUndoBar(`Un-ignored ${l}`, async () => { await send({ cmd: 'streakIgnore', login: l }); await loadCfg(); });
    });
  }

  async function loadCfg() {
    const { streakCfg = {} } = await chrome.storage.local.get('streakCfg');
    cfg = { ...DEF, ...streakCfg };
    $('sClientId').value = cfg.clientId;
    $('sRedirect').value = cfg.redirectUri;
    $('sMinutes').value = cfg.watchMinutes;
    $('sStarOnly').checked = cfg.playStarred;
    $('sFocus').value = cfg.focusMode || 'start';
    $('sLive').value = cfg.liveMinutes;
    $('sEvery').value = String(cfg.scanEvery);
    $('sExtra').value = cfg.extraChannels.join(', ');
    $('sPhrases').value = cfg.phrases.join(', ');
    renderIgnored();
    renderStarred();
  }

  $('sRedirect').onchange = (e) => { cfg.redirectUri = e.target.value.trim() || 'https://localhost:3000'; e.target.value = cfg.redirectUri; save().then(updateLink); };
  $('sFocus').onchange = (e) => { cfg.focusMode = e.target.value; save(); };
  $('sStarOnly').onchange = (e) => { cfg.playStarred = e.target.checked; save().then(refresh); };
  $('sClientId').onchange = (e) => { cfg.clientId = e.target.value.trim(); save().then(updateLink); };
  $('sMinutes').onchange = (e) => { cfg.watchMinutes = Math.max(5, Number(e.target.value) || 10); e.target.value = cfg.watchMinutes; save(); };
  $('sLive').onchange = (e) => { cfg.liveMinutes = Math.max(1, Number(e.target.value) || 5); e.target.value = cfg.liveMinutes; save(); };
  $('sEvery').onchange = (e) => { cfg.scanEvery = Number(e.target.value); save(); };
  $('sExtra').onchange = (e) => { cfg.extraChannels = [...new Set(e.target.value.split(/[\s,]+/).map(window.twitchName).filter(Boolean))]; e.target.value = cfg.extraChannels.join(', '); save(); };
  $('sPhrases').onchange = (e) => { cfg.phrases = e.target.value.split(',').map(s => s.trim()).filter(Boolean); save(); };

  $('sConnect').onclick = async () => {
    await save();
    $('sStatus').textContent = 'Opening Twitch sign-in…';
    const r = await send({ cmd: 'streakConnect' });
    if (r?.error) $('sStatus').innerHTML = `<div class="err">${esc(r.error)}</div>`;
  };
  async function updateLink() { const r = await send({ cmd: 'streakAuthUrl' }); $('sLink').value = r?.url || ''; }
  $('sOpenLink').onclick = async () => { await save(); await updateLink(); if ($('sLink').value) chrome.tabs.create({ url: $('sLink').value }); };
  $('sPasteGo').onclick = async () => {
    const r = await send({ cmd: 'streakPaste', text: $('sPaste').value });
    $('sPaste').value = '';
    if (r?.error) $('sStatus').innerHTML = `<div class="err">${esc(r.error)}</div>`;
    else { $('sStatus').textContent = `Connected as ${r.login}.`; await loadCfg(); setTimeout(refresh, 500); }
  };
  $('sDisconnect').onclick = async () => { await send({ cmd: 'streakDisconnect' }); refresh(); };
  $('sAddStarBtn').onclick = async () => {
    const l = window.twitchName($('sAddStar').value);
    if (!l) return;
    if (!cfg.starred.map(x => x.toLowerCase()).includes(l)) await send({ cmd: 'streakStar', login: l });
    $('sAddStar').value = ''; await loadCfg(); refresh();
  };
  $('sClaim').onchange = (e) => chrome.storage.local.set({ autoClaim: e.target.checked });
  chrome.storage.local.get('otherSort').then(({ otherSort }) => { if (otherSort) $('otherSort').value = otherSort; });
  $('otherSort').onchange = (e) => { chrome.storage.local.set({ otherSort: e.target.value }); refresh(); };
  $('otherFind').oninput = () => refresh();
  $('sResetHidden').onclick = async () => {
    $('sResetMsg').textContent = ' Refreshing…';
    await send({ cmd: 'streakResetHidden' });
    await loadCfg(); await refresh();
    $('sResetMsg').textContent = ' Done: removed and ignored streamers are visible again.';
    setTimeout(() => { $('sResetMsg').textContent = ''; }, 6000);
  };
  $('sGo').onclick = async () => {
    goClickedAt = Date.now(); $('sGo').disabled = true; $('sGo').textContent = 'Starting…';
    send({ cmd: 'streakGo' }).then(refresh);
    setTimeout(refresh, 1500);
  };
  $('sSkip').onclick = async () => {
    const st = await send({ cmd: 'streakStatus' });
    if (st?.job) {                                   // a VOD is playing: skip it (with Undo)
      const job = st.job;
      await send({ cmd: 'streakSkip' });
      showUndo(`Skipped ${job.channel}`, job.vodId);
    } else if (st?.liveJob) {                        // only a live stream is playing: skip that
      await send({ cmd: 'liveSkip' });
      window.showUndoBar?.(`Skipped ${st.liveJob.name} (live)`, async () => send({ cmd: 'liveWatchLogin', login: st.liveJob.login, name: st.liveJob.name }));
    }
    refresh();
  };
  $('sStop').onclick = async () => { await send({ cmd: 'streakStop' }); await send({ cmd: 'liveStop' }); refresh(); };
  $('sScan').onclick = () => { send({ cmd: 'streakScan', window: true }); setTimeout(refresh, 300); };

  // Populate on open: re-scan if the list is more than 5 minutes old.
  document.addEventListener('ts-cfg-changed', async () => {
    const { streakCfg: c = {} } = await chrome.storage.local.get('streakCfg');
    cfg.starred = c.starred || []; cfg.ignored = c.ignored || []; cfg.lurk = c.lurk || [];
    renderStarred(); renderIgnored();
  });
  loadCfg().then(updateLink).then(refresh).then(st => {
    if (st && !st.scanning && (!st.lastScan || Date.now() - st.lastScan > 5 * 60000)) {
      send({ cmd: 'streakScan' }); setTimeout(refresh, 300);
    }
  });
  setInterval(refresh, 2000);
})();

// Clean a pasted link down to the channel name right away; Enter adds it.
for (const [inp, btn] of [['sAddStar', 'sAddStarBtn'], ['kAdd', 'kAddBtn']]) {
  const el = document.getElementById(inp);
  el.addEventListener('input', () => { if (/[/@]|twitch\.tv/i.test(el.value)) el.value = window.twitchName(el.value); });
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') document.getElementById(btn).click(); });
}

// Keep the ★ / ignored chips in step when lists change elsewhere (All followed list, another computer).
chrome.storage.onChanged.addListener((ch, area) => {
  if (area !== 'local' || !ch.streakCfg) return;
  document.dispatchEvent(new CustomEvent('ts-cfg-changed'));
});
