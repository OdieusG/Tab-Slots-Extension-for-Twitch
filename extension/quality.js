// Runs at document_start on Twitch. Tab Slots' own player/lurk tabs carry ?tsq=<quality>:
// set Twitch's saved quality just for this page load, then put your normal choice back.
(() => {
  const q = new URLSearchParams(location.search).get('tsq');
  if (!q) return;
  try {
    const prev = localStorage.getItem('video-quality');
    localStorage.setItem('video-quality', JSON.stringify({ default: q }));
    setTimeout(() => { try { prev == null ? localStorage.removeItem('video-quality') : localStorage.setItem('video-quality', prev); } catch {} }, 15000);
  } catch {}
})();
