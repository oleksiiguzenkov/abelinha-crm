// Progressive enhancement only: every action also works as a plain form post.
(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  // Error summary gets focus so screen readers announce it.
  const sum = $('[data-autofocus]');
  if (sum) sum.focus();

  // Confirm before destructive posts (native dialog, keyboard friendly).
  document.addEventListener('submit', (e) => {
    const f = e.target;
    const msg = f.getAttribute && f.getAttribute('data-confirm');
    if (msg && !f.dataset.confirmed) {
      e.preventDefault();
      const d = document.createElement('dialog');
      d.className = 'card pad stack';
      d.setAttribute('aria-labelledby', 'cdlg-t');
      const p = document.createElement('p'); p.id = 'cdlg-t'; p.textContent = msg;
      const row = document.createElement('div'); row.className = 'hstack';
      const no = document.createElement('button'); no.type = 'button'; no.className = 'btn'; no.textContent = 'Скасувати';
      const yes = document.createElement('button'); yes.type = 'button'; yes.className = 'btn danger'; yes.textContent = 'Так';
      row.append(no, yes); d.append(p, row); document.body.append(d);
      no.onclick = () => { d.close(); d.remove(); };
      yes.onclick = () => { d.close(); d.remove(); f.dataset.confirmed = '1'; f.requestSubmit ? f.requestSubmit(e.submitter || undefined) : f.submit(); };
      d.addEventListener('cancel', () => d.remove());
      d.showModal(); yes.focus();
      return;
    }
    // prevent double submits of the same form
    if (f.dataset.sending) { e.preventDefault(); return; }
    f.dataset.sending = '1';
    setTimeout(() => { delete f.dataset.sending; }, 4000);
  });

  // Toast fades out.
  const t = $('.toast');
  if (t) setTimeout(() => t.classList.add('gone'), 3500);

  // Opening a chat marks it read (a POST, never a GET side effect).
  const read = $('form[action$="/read"]');
  if (read && location.pathname.startsWith('/chats/')) fetch(read.action, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: '' }).catch(() => {});

  // Scroll a chat to the newest message.
  const msgs = $('.msgs');
  if (msgs && msgs.lastElementChild) msgs.lastElementChild.scrollIntoView({ block: 'end' });

  // Voice: record with MediaRecorder when available, else the file input stays.
  const vf = $('form[data-voice]');
  if (vf && window.MediaRecorder && navigator.mediaDevices) {
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'btn sm'; btn.textContent = 'Записати голос';
    btn.setAttribute('aria-pressed', 'false');
    vf.prepend(btn);
    let rec = null; let chunks = [];
    btn.onclick = async () => {
      if (rec && rec.state === 'recording') { rec.stop(); return; }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        rec = new MediaRecorder(stream); chunks = [];
        rec.ondataavailable = (ev) => chunks.push(ev.data);
        rec.onstop = () => {
          stream.getTracks().forEach((x) => x.stop());
          btn.textContent = 'Записати голос'; btn.setAttribute('aria-pressed', 'false');
          const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
          const fd = new FormData(); fd.append('lang', (vf.querySelector('[name=lang]') || {}).value || '');
          fd.append('audio', blob, 'voice.' + ((rec.mimeType || '').includes('mp4') ? 'm4a' : 'webm'));
          fetch(vf.action, { method: 'POST', body: fd, credentials: 'same-origin' }).then((r) => r.text()).then((html) => { document.open(); document.write(html); document.close(); });
        };
        rec.start(); btn.textContent = 'Зупинити й перекласти'; btn.setAttribute('aria-pressed', 'true');
      } catch { btn.textContent = 'Мікрофон недоступний'; btn.disabled = true; }
    };
  }

  // Push notifications: explicit button only.
  const pb = $('[data-push-enable]');
  const ps = $('[data-push-state]');
  const b64 = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...r].map((c) => c.charCodeAt(0))); };
  if (pb) {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) { pb.disabled = true; if (ps) ps.textContent = 'Цей браузер не підтримує сповіщення. На iPhone додайте застосунок на головний екран.'; }
    pb.addEventListener('click', async () => {
      try {
        const perm = await Notification.requestPermission();
        if (perm !== 'granted') { if (ps) ps.textContent = 'Дозвіл не надано.'; return; }
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(pb.dataset.key) });
        const r = await fetch('/push/subscribe', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sub) });
        if (ps) ps.textContent = r.ok ? 'Сповіщення увімкнено на цьому пристрої.' : 'Не вдалося зберегти підписку.';
      } catch { if (ps) ps.textContent = 'Не вдалося увімкнути сповіщення.'; }
    });
  }

  // Service worker and offline banner.
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  const off = () => {
    let b = $('#offline');
    if (!navigator.onLine && !b) {
      b = document.createElement('div'); b.id = 'offline'; b.className = 'banner warn'; b.setAttribute('role', 'status');
      b.textContent = 'Немає інтернету — показано збережені дані, зміни недоступні.';
      ($('main') || document.body).prepend(b);
      $$('form[method=post] button, form[method=post] [type=submit]').forEach((x) => { x.disabled = true; x.dataset.offline = '1'; });
    } else if (navigator.onLine && b) {
      b.remove();
      $$('[data-offline]').forEach((x) => { x.disabled = false; delete x.dataset.offline; });
    }
  };
  addEventListener('online', off); addEventListener('offline', off); off();
})();
