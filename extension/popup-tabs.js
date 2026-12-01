// Arrange the popup into tabs: Streaks | Streamers | Slots | Settings (moves existing elements; IDs unchanged).
(() => {
  const $ = (id) => document.getElementById(id);
  const rowOf = (id) => $(id)?.closest('.row') || $(id);
  const body = document.body;
  const anchor = $('summary');
  const bar = document.createElement('div'); bar.className = 'tabs';
  const tabs = [['streaks', '🔥 Streaks'], ['streamers', '👥 Streamers'], ['slots', '🗂 Slots'], ['settings', '⚙ Settings']];
  const panels = {};
  for (const [k, label] of tabs) {
    const b = document.createElement('button'); b.dataset.tab = k; b.innerHTML = label + (k === 'streaks' ? '<span class="cnt" id="tabCnt" style="display:none"></span>' : '');
    bar.appendChild(b);
    const p = document.createElement('div'); p.className = 'panel'; p.id = 'panel-' + k; panels[k] = p;
  }
  anchor.after(bar);
  let last = bar;
  for (const [k] of tabs) { last.after(panels[k]); last = panels[k]; }
  const move = (k, el) => el && panels[k].appendChild(el);
  const unwrap = (details) => { if (!details) return null; details.open = true; details.querySelector(':scope > summary').style.display = 'none'; return details; };

  // Slots
  const lh = document.createElement('div'); lh.className = 'row';
  lh.innerHTML = '<span class="hint" style="margin:0;flex:1">Pages that load into their own tabs, on a schedule.</span>';
  lh.appendChild($('loadAll')); move('slots', lh);
  move('slots', $('list'));
  move('slots', $('add').closest('.foot'));
  move('slots', $('catchUp').closest('label'));
  move('slots', [...document.querySelectorAll('body > .hint')].find(d => d.textContent.includes('Default URL')));

  // Streaks: the Streak Saver box (minus what moves elsewhere)
  const streak = document.querySelector('.streak');
  move('streaks', streak);
  // Streamers
  move('streamers', unwrap($('streamersBox')));
  // Streamers tab order: Sort/Find -> All followed (pick here) -> your lists -> add by name -> reset & backup
  (() => {
    const box = $('streamersBox');
    const sortRow = $('listSort').closest('.row'), hint = $('listHint'), fol = $('folBox');
    const resetRow = $('sResetHidden').closest('.row');
    const addStar = $('sAddStar').closest('.row'), addLurk = $('kAdd').closest('.row');
    const starH = $('sStarred').closest('.hint'), lurkH = $('kList').closest('.hint'), ignH = $('sIgnored').closest('.hint');
    const extra = $('sExtra').closest('.row');
    const bkHead = [...box.querySelectorAll('.grp')].find(g => g.textContent.includes('Lists backup'));
    const bkRows = [$('lsSave').closest('.row'), $('lsHist').closest('.row'), $('lsHist').closest('.row').nextElementSibling];
    const g = (t) => { const d = document.createElement('div'); d.className = 'grp'; d.textContent = t; return d; };
    fol.open = (() => { try { return localStorage.getItem('tsFolOpen') !== '0'; } catch { return true; } })();
    fol.addEventListener('toggle', () => { try { localStorage.setItem('tsFolOpen', fol.open ? '1' : '0'); } catch {} });
    fol.style.marginTop = '2px';
    const order = [sortRow, hint, fol, g('Your lists'), starH, lurkH, ignH, g('Add by name (channels you don\'t follow)'), addStar, addLurk, extra,
                   g('Tidy up'), resetRow, bkHead, ...bkRows];
    for (const el of order) if (el) box.appendChild(el);
  })();
  move('streamers', $('nfBox'));
  // Settings: Twitch settings + housekeeping + the new options
  const sett = [...streak.querySelectorAll(':scope > details')].find(d => d.querySelector(':scope > summary')?.textContent.includes('Settings'));
  const g = (t) => { const d = document.createElement('div'); d.className = 'grp'; d.textContent = t; return d; };
  move('settings', g('Twitch & Streak Saver'));
  move('settings', unwrap(sett));
  move('settings', $('moreSettings'));
  move('settings', g('Backup, sync & updates'));
  const bk = document.createElement('div'); bk.className = 'row';
  bk.appendChild($('exportBtn')); bk.appendChild($('importBtn')); bk.appendChild($('importFile'));
  move('settings', bk);
  for (const id of ['autoBackup', 'snapPick', 'snapWhat', 'syncInfo', 'mainInfo', 'updInfo']) move('settings', rowOf(id));
  // the "Settings" summary + the Add/Backup buttons were pulled out of their places; nothing else changes

  // switching
  const show = (k) => {
    for (const [t] of tabs) { panels[t].classList.toggle('on', t === k); bar.querySelector(`[data-tab="${t}"]`).classList.toggle('on', t === k); }
    try { localStorage.setItem('tsTab', k); } catch {}
  };
  bar.onclick = (e) => { const b = e.target.closest('button[data-tab]'); if (b) show(b.dataset.tab); };
  let start = 'streaks'; try { start = localStorage.getItem('tsTab') || 'streaks'; } catch {}
  show(start);

  // ---- new settings ----
  async function cfgGet() { return (await chrome.storage.local.get('streakCfg')).streakCfg || {}; }
  async function cfgSet(p) { const c = await cfgGet(); await chrome.storage.local.set({ streakCfg: { ...c, ...p } }); }
  (async () => {
    const c = await cfgGet();
    $('nOn').checked = c.notify !== false; $('qOn').checked = !!c.quietOn;
    $('qFrom').value = c.quietFrom || '23:00'; $('qTo').value = c.quietTo || '08:00'; $('pQual').value = c.quality || 'auto';
  })();
  $('nOn').onchange = (e) => cfgSet({ notify: e.target.checked });
  $('qOn').onchange = (e) => cfgSet({ quietOn: e.target.checked });
  $('qFrom').onchange = (e) => cfgSet({ quietFrom: e.target.value });
  $('qTo').onchange = (e) => cfgSet({ quietTo: e.target.value });
  $('pQual').onchange = (e) => cfgSet({ quality: e.target.value });
  cfgGet().then(c => { $('pMute').value = ['all', 'lurk', 'none'].includes(c.muteTabs) ? c.muteTabs : 'all'; });
  $('pMute').onchange = (e) => cfgSet({ muteTabs: e.target.value });
  cfgGet().then(c => { $('nExp').value = String(c.expiryWarn ?? 2); });
  $('nExp').onchange = (e) => cfgSet({ expiryWarn: Number(e.target.value) });
  cfgGet().then(c => { $('pLive').checked = c.pauseLive !== false; });
  $('pLive').onchange = (e) => cfgSet({ pauseLive: e.target.checked });
  // Icon size (★ 👁 ▶ 🔥): kept per computer, not synced.
  const ICON_SIZES = { s: [16, 14, 12], m: [19, 16, 14], l: [22, 19, 16], xl: [26, 22, 18] };
  const applyIcons = (k) => { const [mk, ico, chip] = ICON_SIZES[k] || ICON_SIZES.s; const r = document.documentElement.style;
    r.setProperty('--mk', mk + 'px'); r.setProperty('--ico', ico + 'px'); r.setProperty('--chipico', chip + 'px'); };
  cfgGet().then(c => { $('iSize').value = ICON_SIZES[c.iconSize] ? c.iconSize : 's'; applyIcons($('iSize').value); });
  $('iSize').onchange = (e) => { applyIcons(e.target.value); cfgSet({ iconSize: e.target.value }); };
  $('diagBtn').onclick = async () => {
    const t = await chrome.runtime.sendMessage({ cmd: 'diagnostics' });
    $('diagText').value = t; $('diagText').style.display = '';
    try { await navigator.clipboard.writeText(t); $('diagMsg').textContent = ' Copied: paste it wherever you report the problem.'; }
    catch { $('diagText').select(); $('diagMsg').textContent = ' Select all and copy (Ctrl+C).'; }
  };

  // ---- sign-in expiry warning + count on the Streaks tab ----
  async function tick() {
    const { streakAuth: a } = await chrome.storage.local.get('streakAuth');
    let txt = '';
    if (a?.token && a.expired) txt = '⚠ Twitch sign-in has expired: streak checks that need it have stopped.';
    else if (a?.token && a.exp) { const d = (a.exp - Date.now()) / 864e5; if (d <= 7) txt = `⚠ Twitch sign-in expires in ${d < 1 ? 'less than a day' : Math.floor(d) + ' day' + (Math.floor(d) === 1 ? '' : 's')}.`; }
    $('expWarn').style.display = txt ? 'flex' : 'none'; $('expText').textContent = txt;
    const { meLive: ml } = await chrome.storage.local.get('meLive'); const c0 = await cfgGet();
    $('pauseNote').style.display = c0.pauseLive !== false && ml?.live && Date.now() - ml.at < 10 * 60000 ? '' : 'none';
    const st = await chrome.runtime.sendMessage({ cmd: 'streakStatus' });
    const n = st ? st.queue.filter(v => v.atRisk || v.restored).length + (st.job ? 1 : 0) + (st.pendingLive || []).length : 0;
    $('tabCnt').style.display = n ? '' : 'none'; $('tabCnt').textContent = n;
  }
  $('expBtn').onclick = async () => { const r = await chrome.runtime.sendMessage({ cmd: 'reconnect' }); if (r?.error) $('expText').textContent = r.error; };
  tick(); setInterval(tick, 4000);
})();
