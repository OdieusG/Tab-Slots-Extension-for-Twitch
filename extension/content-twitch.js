
// Start a paused player. Chrome won't let a window nobody has clicked start a video with sound, so if it
// refuses, start just this player muted (unmuting it from a script makes Chrome pause it again), then put
// Twitch's saved mute/volume back so your own Twitch tabs never start muted.
// Silence for lurk tabs comes from Chrome's tab mute, never from the player.
self.__tsPlay = (v) => v.play().catch(() => {
  let saved = {};
  try { for (const k of ['video-muted', 'volume']) saved[k] = localStorage.getItem(k); } catch {}
  v.muted = true; v.play().catch(() => {});
  const restore = () => { try { for (const [k, x] of Object.entries(saved)) x == null ? localStorage.removeItem(k) : localStorage.setItem(k, x); } catch {} };
  setTimeout(restore, 500); setTimeout(restore, 3000);
});
// Guard: if a live copy of this script is already running in this tab, don't start a second one.
// (A copy left over from before an extension reload is dead: its chrome.runtime.id is gone.)
(() => {
if (typeof window.__tabSlotsAlive === 'function' && window.__tabSlotsAlive()) return;
window.__tabSlotsAlive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };

// Runs on twitch.tv.
//  1) Live pages: reports how long you actually watch each channel live (so those streams aren't "missed").
//  2) The Streak Saver's own VOD tab: keeps the VOD playing, counts real play time, watches for "saved" text.
(() => {
  // If the extension is reloaded, this old copy loses its connection; stop quietly instead of throwing.
  const send = (m) => { try { return chrome.runtime.sendMessage(m).catch(() => null); } catch { return Promise.resolve(null); } };
  const RESERVED = new Set(['directory', 'videos', 'settings', 'subscriptions', 'inventory', 'drops', 'wallet', 'friends',
    'search', 'downloads', 'jobs', 'p', 'turbo', 'prime', 'store', 'u', 'following', 'messages', 'payments', 'login', 'signup']);

  function mainVideo() {
    return [...document.querySelectorAll('video')].sort((a, b) => b.clientWidth - a.clientWidth)[0];
  }
  const playing = (v) => v && !v.paused && v.readyState >= 3;

  function liveLogin() {
    const p = location.pathname.split('/').filter(Boolean);
    if (p[0] === 'popout' || p[0] === 'moderator') return p[1] || null;
    if (p.length === 1 && /^[a-z0-9_]{3,25}$/i.test(p[0]) && !RESERVED.has(p[0].toLowerCase())) return p[0];
    return null;
  }

  // ---- 0) remember channel pages you visit (for "not followed on Twitch") ----
  let lastVisit = null;
  setInterval(() => {
    const login = liveLogin();
    if (login && login.toLowerCase() !== lastVisit) { lastVisit = login.toLowerCase(); send({ cmd: 'visited', login: lastVisit }); }
    if (!login) lastVisit = null;
  }, 2000);

  // ---- 1) live watch tracking ----
  let liveAcc = 0, liveLast = Date.now();
  setInterval(() => {
    const now = Date.now(), dt = (now - liveLast) / 1000; liveLast = now;
    const login = liveLogin();
    if (!login || !playing(mainVideo())) return;
    liveAcc += dt;
    if (liveAcc >= 30) { send({ cmd: 'liveWatch', login, secs: Math.round(liveAcc) }); liveAcc = 0; }
  }, 5000);

  // ---- 3) Twitch's "Watch Streaks at risk" side-nav list ----
  function readRisk() {
    const g = document.querySelector('[role="group"][aria-label="Watch Streaks at risk"]');
    if (!g) {
      // channel pages: no group, but the streak rows are still VOD links mentioning the streak
      const links = [...new Set([...document.querySelectorAll(
          'a[href*="/videos/"][aria-label*="Streak" i], a[href*="/videos/"][class*="saveYourStreak"], [class*="saveYourStreak"] a[href*="/videos/"], a[href*="/videos/"][title*="Streak" i]')]
        .concat([...document.querySelectorAll('a[href*="/videos/"]')].filter(a => /save your streak/i.test(a.textContent || ''))))];
      if (!links.length) return null;
      return links.map(a => {
        const m = (a.getAttribute('aria-label') || '').match(/streak of (\d+) streams? on (.+)$/i);
        return { vodId: (a.getAttribute('href').match(/\/videos\/(\d+)/) || [])[1], channel: m ? m[2].trim() : (a.querySelector('img')?.alt || ''), streak: m ? Number(m[1]) : null };
      }).filter(i => i.vodId);
    }
    const more = g.querySelector('[data-a-target="side-nav-show-more-button"]');
    if (more) more.click();                                   // expand so every entry is in the DOM
    return [...g.querySelectorAll('a[href*="/videos/"]')].map(a => {
      const label = a.getAttribute('aria-label') || '';
      const m = label.match(/streak of (\d+) streams? on (.+)$/i);
      return { vodId: (a.getAttribute('href').match(/\/videos\/(\d+)/) || [])[1], channel: m ? m[2].trim() : '', streak: m ? Number(m[1]) : null };
    }).filter(i => i.vodId);
  }
  function readLiveStreaks() {
    const out = [];
    const xp = document.evaluate("//text()[contains(., 'Watch Streak')]", document.body, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    for (let i = 0; i < xp.snapshotLength; i++) {
      const a = xp.snapshotItem(i).parentElement?.closest('a[href]');
      const m = a && (a.getAttribute('href') || '').match(/^\/([a-z0-9_]{3,25})\/?$/i);
      if (!m) continue;
      const k = (a.textContent || '').match(/Watch Streak\s*(\d+)/i);
      const name = (a.querySelector('[data-a-target="side-nav-title"], [title]')?.getAttribute('title') || a.querySelector('p')?.textContent || m[1]).trim();
      if (!out.some(x => x.login === m[1].toLowerCase())) out.push({ login: m[1].toLowerCase(), name, streak: k ? Number(k[1]) : null });
    }
    return out;
  }
  function loginState() {
    if (document.querySelector('[data-a-target="user-menu-toggle"]')) return true;
    if (document.querySelector('[data-a-target="login-button"]')) return false;
    return null;
  }
  // Only trust "no at-risk section" when the side menu is actually rendered and expanded.
  const sideNavLoaded = () => [...document.querySelectorAll('[data-a-target="side-nav-bar"], .side-nav, #side-nav, [aria-label="For You"]')]
    .some(el => el.getBoundingClientRect().width > 150);

  (async () => {
    const hello = await send({ cmd: 'riskHello' });
    const checker = !!hello?.checker;
    const started = Date.now();
    let lastKey = null, lastSent = 0, navSince = 0;
    const tick = async () => {
      let items = readRisk();
      if (items && items.length && document.querySelector('[role="group"][aria-label="Watch Streaks at risk"] [data-a-target="side-nav-show-more-button"]')) return; // wait for expand
      const logged = loginState();
      // "sure" = we actually saw the list, or the page is clearly loaded without one
      const sure = items !== null || (sideNavLoaded() && logged === true && Date.now() - started > 30000);
      if (checker) {
        const nav = sideNavLoaded();
        navSince ||= nav ? Date.now() : 0;
        // done when: list found, logged out, side menu has been up 30s with no list, or 55s total
        if (items !== null || logged === false || (navSince && Date.now() - navSince > 30000) || Date.now() - started > 55000) {
          send({ cmd: 'atRiskReport', items: items || [], loggedIn: logged, sure: true, nav, found: items !== null });
          return 'done';
        }
        return;
      }
      if (!sure) return;
      items ||= [];
      const key = items.map(i => i.vodId).sort().join(',') + '|' + readLiveStreaks().map(x => x.login).sort().join(',');
      if (key !== lastKey || Date.now() - lastSent > 60000) {
        lastKey = key; lastSent = Date.now();
        send({ cmd: 'atRiskReport', items, loggedIn: logged, sure: true, nav: sideNavLoaded(), liveStreaks: readLiveStreaks() });
      }
    };
    const iv = setInterval(async () => { if ((await tick()) === 'done') clearInterval(iv); }, checker ? 1000 : 5000);
  })();

  // ---- 2) streak runner ----
  let activeVod = null, watched = 0, lastTick = 0, observer = null, timer = null, phrases = [], focusMode = 'start';
  const vodFromUrl = () => location.pathname.match(/^\/videos\/(\d+)/)?.[1] || null;
  const isChat = (el) => !!el?.closest?.('[class*="chat" i], [data-a-target*="chat" i], [data-test-selector*="chat" i]');
  const matches = (t) => { t = (t || '').toLowerCase(); return phrases.some(p => p && t.includes(p.toLowerCase())); };
  function scan(root) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) if (matches(n.nodeValue) && !isChat(n.parentElement)) return true;
    return false;
  }
  function clickGates() {
    document.querySelectorAll('[data-a-target="content-classification-gate-overlay-start-watching-button"],' +
      '[data-a-target="player-overlay-mature-accept"]').forEach(b => b.click());
  }
  function stop() { activeVod = null; observer?.disconnect(); observer = null; clearInterval(timer); timer = null; }

  async function start(vodId) {
    const r = await send({ cmd: 'streakHello', vodId });
    if (!r?.active) return;
    activeVod = vodId; phrases = r.phrases || []; watched = r.watched || 0; lastTick = Date.now(); focusMode = r.focusMode || 'start';
    observer = new MutationObserver(muts => {
      for (const m of muts) for (const n of m.addedNodes) {
        const el = n.nodeType === 1 ? n : n.parentElement;
        if (!el || isChat(el)) continue;
        if ((n.nodeType === 3 && matches(n.nodeValue)) || (n.nodeType === 1 && scan(n))) {
          send({ cmd: 'streakSaved', vodId: activeVod }); return stop();
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    let sinceReport = 0, lastPausedReport = 0;
    timer = setInterval(async () => {
      const now = Date.now(), dt = (now - lastTick) / 1000; lastTick = now;
      clickGates();
      const chromeSaysFront = focusMode !== 'keep' ? true : !!(await send({ cmd: 'amIInFront' }));
      if (!activeVod) return;
      const v = mainVideo();
      if (v && v.paused) self.__tsPlay(v);
      // Twitch only counts the view while the window is in front and focused.
      const inFront = document.visibilityState === 'visible' && chromeSaysFront;
      const counts = focusMode === 'off' || (focusMode === 'keep' ? inFront : document.visibilityState === 'visible');
      if (!inFront && focusMode === 'keep') send({ cmd: 'wantFocus' });
      if (playing(v) && counts) { watched += dt; sinceReport += dt; }
      if (sinceReport >= 15 || (!counts && Date.now() - lastPausedReport > 10000)) {
        sinceReport = 0; lastPausedReport = Date.now();
        send({ cmd: 'streakProgress', vodId: activeVod, watched: Math.floor(watched), paused: !counts });
      }
    }, 2000);
  }

  // Twitch is a single-page app, and the runner may register the job a moment after the page loads,
  // so keep asking until this VOD tab is claimed (or the URL changes).
  let lastPath = null, starting = false, lastAsk = 0;
  setInterval(async () => {
    if (location.pathname !== lastPath) { lastPath = location.pathname; stop(); lastAsk = 0; }
    const vod = vodFromUrl();
    if (!vod || activeVod || starting || Date.now() - lastAsk < 3000) return;
    starting = true; lastAsk = Date.now();
    try { await start(vod); } finally { starting = false; }
  }, 1000);
})();

// ---- 4) Auto-claim the channel points bonus (the green "Claim Bonus" button) ----
(() => {
  let lastClick = 0;
  // Twitch marks the bonus with a "claimable-bonus__icon" element inside the button.
  const find = () =>
    document.querySelector('.claimable-bonus__icon, [class*="claimable-bonus"]')?.closest('button, [role="button"]') ||
    document.querySelector('button[aria-label="Claim Bonus"]');
  setInterval(async () => {
    if (Date.now() - lastClick < 5000) return;
    const btn = find();
    if (!btn) return;
    let enabled = true;
    try { enabled = (await chrome.storage.local.get('autoClaim')).autoClaim !== false; } catch { return; }
    if (!enabled) return;
    lastClick = Date.now();
    btn.click();
    const channel = location.pathname.split('/').filter(Boolean)[0] || '';
    try { chrome.runtime.sendMessage({ cmd: 'bonusClaimed', channel }).catch(() => {}); } catch {}
  }, 3000);
})();


// ---- 5) Auto-watch: detect the watch-streak counter on the designated live tab ----
(() => {
  const loginFromPath = () => { const p = location.pathname.split('/').filter(Boolean); return p.length === 1 ? p[0].toLowerCase() : null; };
  const send = (m) => { try { return chrome.runtime.sendMessage(m).catch(() => null); } catch { return Promise.resolve(null); } };
  const inChatMessage = (el) => !!el?.closest?.('[data-a-target="chat-line-message"], .chat-line__message, [class*="chat-line"], .chat-scrollable-area__message-container, [data-test-selector="chat-scrollable-area__message-container"], [role="log"]');
  const FLAME = 'M11 4.5L9 2';   // the flame icon Twitch uses for watch streaks

  // What streak indicator is on the page right now?
  function streakNow() {
    const xp = document.evaluate("//text()[contains(., 'Stream Streak')]", document.body, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    for (let i = 0; i < xp.snapshotLength; i++) {
      const n = xp.snapshotItem(i);
      const m = n.nodeValue.match(/(\d+)\s*-\s*Stream Streak/i);
      if (m && !inChatMessage(n.parentElement)) return { count: Number(m[1]), kind: 'text' };
    }
    for (const el of document.querySelectorAll('[data-test-selector="copo-balance-string"]')) {
      if (inChatMessage(el)) continue;
      let box = el;
      for (let k = 0; k < 5 && box; k++) { if (box.querySelector?.(`path[d^="${FLAME}"]`)) break; box = box.parentElement; }
      if (box && box.querySelector?.(`path[d^="${FLAME}"]`)) return { count: parseInt(el.textContent, 10) || null, kind: 'pill' };
    }
    return null;
  }

  // Every number that could be the streak counter: "N-Stream Streak" text, the flame pill,
  // and small plain-number counters (copo-balance-string). Channel points never move by exactly 1.
  function streakNumbers() {
    const out = new Set();
    const s = streakNow();
    if (s?.count) out.add(s.count);
    for (const el of document.querySelectorAll('[data-test-selector="copo-balance-string"]')) {
      if (inChatMessage(el)) continue;
      const t = (el.textContent || '').trim();
      if (/^\d{1,4}$/.test(t)) out.add(Number(t));
    }
    return out;
  }

  let active = null, timer = null;
  async function start(login) {
    const r = await send({ cmd: 'liveHello', login });
    if (!r?.active) return false;
    active = login;
    let watched = r.watched || 0, last = Date.now(), sinceReport = 0, lastPausedReport = 0;
    const focusMode = r.focusMode || 'start';
    const seen = new Set();
    const t0 = Date.now();
    timer = setInterval(async () => {
      const now = Date.now(), dt = (now - last) / 1000; last = now;
      const chromeSaysFront = focusMode !== 'keep' ? true : !!(await send({ cmd: 'amIInFront' }));
      if (!active) return;
      document.querySelectorAll('[data-a-target="content-classification-gate-overlay-start-watching-button"],[data-a-target="player-overlay-mature-accept"]').forEach(b => b.click());
      const v = [...document.querySelectorAll('video')].sort((a, b) => b.clientWidth - a.clientWidth)[0];
      if (v && v.paused) self.__tsPlay(v);
      const inFront = document.visibilityState === 'visible' && chromeSaysFront;
      const countsNow = focusMode === 'off' || (focusMode === 'keep' ? inFront : document.visibilityState === 'visible');
      if (!inFront && focusMode === 'keep') send({ cmd: 'wantFocus' });
      if (v && !v.paused && v.readyState >= 3 && countsNow) { watched += dt; sinceReport += dt; }
      if (!countsNow && Date.now() - lastPausedReport > 10000) { lastPausedReport = Date.now(); send({ cmd: 'liveProgress', login: active, watched: Math.floor(watched), paused: true }); }
      // Fires only when a number goes up by exactly one since we last looked (e.g. 24 -> 25).
      // A pill that shows up late with the old count doesn't fire.
      const nums = streakNumbers();
      let firedAt = null;
      for (const n of nums) if (seen.has(n - 1) && !seen.has(n)) firedAt = n;
      nums.forEach(n => seen.add(n));
      const fired = firedAt != null && now - t0 > 5000;
      if (fired) { send({ cmd: 'liveStreak', login: active, count: firedAt }); clearInterval(timer); timer = null; return; }
      if (sinceReport >= 15) { sinceReport = 0; send({ cmd: 'liveProgress', login: active, watched: Math.floor(watched), paused: false }); }
    }, 2000);
    return true;
  }
  let lastPath = null, lastAsk = 0, starting = false;
  setInterval(async () => {
    if (location.pathname !== lastPath) { lastPath = location.pathname; clearInterval(timer); timer = null; active = null; lastAsk = 0; }
    const login = loginFromPath();
    if (!login || active || starting || Date.now() - lastAsk < 3000) return;
    starting = true; lastAsk = Date.now();
    try { await start(login); } finally { starting = false; }
  }, 1000);
})();

// ---- 6) Lurk tabs: keep the live stream playing ----
(() => {
  const send = (m) => { try { return chrome.runtime.sendMessage(m).catch(() => null); } catch { return Promise.resolve(null); } };
  let isLurk = false, checked = 0;
  setInterval(async () => {
    if (Date.now() - checked > 30000) { checked = Date.now(); isLurk = !!(await send({ cmd: 'lurkHello' }))?.lurk; }
    if (!isLurk) return;
    document.querySelectorAll('[data-a-target="content-classification-gate-overlay-start-watching-button"],[data-a-target="player-overlay-mature-accept"]').forEach(b => b.click());
    const v = [...document.querySelectorAll('video')].sort((a, b) => b.clientWidth - a.clientWidth)[0];
    if (v && v.paused) self.__tsPlay(v);
  }, 5000);
})();
})();
