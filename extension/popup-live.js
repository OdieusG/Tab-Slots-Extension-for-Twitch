(() => {
  const $ = (id) => document.getElementById(id);
  const send = (m) => chrome.runtime.sendMessage(m);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`; };
  async function cfgGet() { return (await chrome.storage.local.get('streakCfg')).streakCfg || {}; }
  async function cfgSet(patch) { const c = await cfgGet(); await chrome.storage.local.set({ streakCfg: { ...c, ...patch } }); }

  async function refresh() {
    const c = await cfgGet();
    if (document.activeElement !== $('lAuto')) $('lAuto').checked = !!c.autoLive;
    if (document.activeElement !== $('lMax')) $('lMax').value = c.liveMaxMinutes || 15;
    const s = await send({ cmd: 'liveStatus' });
    if (!s) return;
    const parts = [];
    if (s.error) parts.push(`<span class="err">${esc(s.error)}</span>`);
    if (s.job) parts.push(`▶ Watching <b class="play" data-lplay="${esc(s.job.streamId)}" title="Show the window">${esc(s.job.name)}</b>: ${Math.floor((s.job.watched || 0) / 60)}/${c.liveMaxMinutes || 15} min, waiting for the streak counter${s.job.paused ? ' · <span style="color:#c0392b">⏸ paused: window minimized or covered</span>' : ''}`);
    if (s.queue?.length) parts.push(`Queued: ${s.queue.map(q => `<b class="play" data-lplay="${esc(q.streamId)}" title="Watch now">${esc(q.name)}</b>`).join(', ')}`);
    if (!s.job && !s.queue?.length && c.autoLive && !s.error) parts.push(`No starred streamers waiting${s.lastCheck ? ` · checked ${ago(s.lastCheck)}` : ''}`);
    const recent = Object.values(s.done || {}).sort((a, b) => b.at - a.at).slice(0, 3);
    if (recent.length) parts.push('Recent: ' + recent.map(d => `${esc(d.name)} – ${esc(d.status)} (${ago(d.at)})`).join(' · '));
    $('lStatus').innerHTML = parts.join('<br>');
    $('lStatus').querySelectorAll('[data-lplay]').forEach(b => b.onclick = async () => { await send({ cmd: 'livePlayNow', streamId: b.dataset.lplay }); refresh(); });
  }

  $('lAuto').onchange = async (e) => { await cfgSet({ autoLive: e.target.checked }); if (e.target.checked) send({ cmd: 'liveCheckNow' }); setTimeout(refresh, 800); };
  $('lMax').onchange = async (e) => { const v = Math.max(5, Number(e.target.value) || 15); e.target.value = v; await cfgSet({ liveMaxMinutes: v }); };
  $('lSkip').onclick = async () => { await send({ cmd: 'liveSkip' }); refresh(); };
  $('lStop').onclick = async () => { await send({ cmd: 'liveStop' }); refresh(); };
  // ---- Lurk list ----
  const norm = (v) => window.twitchName(v);
  async function lurkRefresh() {
    const c = await cfgGet();
    const list = c.lurk || [];
    const key = JSON.stringify(list);
    if ($('kList').dataset.key !== key) {          // only redraw when the list changed
      $('kList').dataset.key = key;
      $('kList').innerHTML = list.length ? list.map(l => `<span class="tag">${esc(l)}<span class="x" data-krm="${esc(l)}" title="Remove from Lurk list">×</span></span>`).join('') : 'none';
      $('kList').querySelectorAll('[data-krm]').forEach(t => t.onclick = async () => {
        const l = t.dataset.krm;
        const cur = (await cfgGet()).lurk || [];
        const i = cur.indexOf(l);
        await cfgSet({ lurk: cur.filter(x => x !== l) }); lurkRefresh();
        window.showUndoBar?.(`Removed ${l} from Lurk list`, async () => {
          const now = (await cfgGet()).lurk || [];
          if (!now.includes(l)) { now.splice(Math.min(i, now.length), 0, l); await cfgSet({ lurk: now }); }
          lurkRefresh();
        });
      });
    }
    if (document.activeElement !== $('kOn')) $('kOn').checked = c.lurkOn !== false;
    const s = await send({ cmd: 'lurkStatus' });
    const names = Object.entries(s?.tabs || {});
    $('kStatus').innerHTML = s?.error ? `<span class="err">${esc(s.error)}</span>`
      : !list.length ? 'Add streamers to the Lurk list in the 👥 Streamers tab.'
      : names.length ? 'Lurking: ' + names.map(([l, t]) => `<b class="play" data-kshow="${esc(l)}" title="Show">${esc(t.name)}</b>`).join(', ')
      : `Nobody on the Lurk list is live${s?.lastCheck ? ` · checked ${ago(s.lastCheck)}` : ''}`;
    $('kStatus').querySelectorAll('[data-kshow]').forEach(b => b.onclick = () => send({ cmd: 'lurkShow', login: b.dataset.kshow }));
  }
  $('kAddBtn').onclick = async () => {
    const l = norm($('kAdd').value); if (!l) return;
    const c = await cfgGet(); const list = c.lurk || [];
    if (!list.includes(l)) await cfgSet({ lurk: [...list, l] });
    $('kAdd').value = ''; lurkRefresh();
  };
  $('kOn').onchange = async (e) => { await cfgSet({ lurkOn: e.target.checked }); setTimeout(lurkRefresh, 800); };

  refresh(); lurkRefresh();
  setInterval(() => { refresh(); lurkRefresh(); }, 2000);
})();
