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

  // Voice: the composer's reply language goes with the voice form; a chosen audio file is sent at once.
  const vf = $('form[data-voice]');
  const replyLang = () => ($('#composer [name=lang]:checked') || {}).value || (vf && vf.querySelector('[name=lang]') || {}).value || '';
  const vfile = $('#f-voice');
  // with JS the chosen file is sent at once, so the no-JS «Перекласти аудіо» button is not shown
  const vgo = $('.voice-go'); if (vf && vfile && vgo) vgo.hidden = true;
  if (vf && vfile) vfile.addEventListener('change', () => { if (vfile.files && vfile.files.length) { vf.querySelector('[name=lang]').value = replyLang(); vf.requestSubmit ? vf.requestSubmit() : vf.submit(); } });
  // Record with MediaRecorder when available (the mic button replaces the file chooser).
  const mic = $('[data-action="record"]');
  if (vf && mic && window.MediaRecorder && navigator.mediaDevices) {
    const fileLabel = $('[data-voice-file]'); const st = $('[data-rec-status]');
    // one mic (record), one attach (pick an audio file), one send; the file submits itself on change
    mic.hidden = false;
    let rec = null; let chunks = []; let timer = 0; let t0 = 0;
    const tick = () => { const s = Math.round((Date.now() - t0) / 1000); st.textContent = `Слухаю… 0:${String(s).padStart(2, '0')} · натисніть ще раз, щоб перекласти`; };
    mic.onclick = async () => {
      if (rec && rec.state === 'recording') { rec.stop(); return; }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        rec = new MediaRecorder(stream); chunks = [];
        rec.ondataavailable = (ev) => chunks.push(ev.data);
        rec.onstop = () => {
          stream.getTracks().forEach((x) => x.stop()); clearInterval(timer);
          mic.setAttribute('aria-pressed', 'false'); mic.setAttribute('aria-label', 'Записати голос українською');
          st.textContent = 'Перекладаю…';
          const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
          const fd = new FormData(); fd.append('lang', replyLang());
          fd.append('audio', blob, 'voice.' + ((rec.mimeType || '').includes('mp4') ? 'm4a' : 'webm'));
          fetch(vf.action, { method: 'POST', body: fd, credentials: 'same-origin' }).then((r) => r.text()).then((html) => { document.open(); document.write(html); document.close(); });
        };
        rec.start(); t0 = Date.now(); st.hidden = false; tick(); timer = setInterval(tick, 1000);
        mic.setAttribute('aria-pressed', 'true'); mic.setAttribute('aria-label', 'Зупинити й перекласти');
      } catch { st.hidden = false; st.textContent = 'Мікрофон недоступний — оберіть аудіофайл.'; mic.hidden = true; if (fileLabel) fileLabel.focus(); }
    };
  }

  // Menus: a confirm dialog opened from a menu closes the menu first.
  document.addEventListener('submit', (e) => { const m = e.target.closest && e.target.closest('[popover]'); if (m && m.hidePopover && m.matches(':popover-open')) try { m.hidePopover(); } catch {} }, true);

  // File drop zones: show the chosen file (name, and a preview for images), accept drag and drop, camera vs file choice.
  $$('[data-filedrop]').forEach((z) => {
    const inp = z.querySelector('input[type=file]'); const nameEl = z.querySelector('[data-file-name]'); const prev = z.querySelector('[data-file-preview]');
    if (!inp) return;
    const show = () => {
      const f = inp.files && inp.files[0];
      z.classList.toggle('has-file', !!f);
      if (nameEl) { nameEl.hidden = !f; nameEl.textContent = f ? `✓ ${f.name}` : ''; }
      if (prev) { if (prev.src) URL.revokeObjectURL(prev.src); if (f && /^image\//.test(f.type)) { prev.src = URL.createObjectURL(f); prev.hidden = false; } else { prev.removeAttribute('src'); prev.hidden = true; } }
    };
    inp.addEventListener('change', show);
    z.querySelectorAll('label[data-capture]').forEach((l) => l.addEventListener('click', () => { const c = l.getAttribute('data-capture'); if (c) inp.setAttribute('capture', c); else inp.removeAttribute('capture'); }));
    const drop = z.querySelector('.drop');
    if (drop) {
      ['dragenter', 'dragover'].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); z.classList.add('over'); }));
      ['dragleave', 'drop'].forEach((t) => drop.addEventListener(t, () => z.classList.remove('over')));
      drop.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer && e.dataTransfer.files.length) { inp.files = e.dataTransfer.files; show(); } });
    }
  });

  // Slice sale form: the price note follows the chosen cake and slice size (price is only by weight).
  const note = document.getElementById('slice-price-note');
  const noteForm = note && note.closest('form');
  if (noteForm) {
    const eur = (c) => (c / 100).toFixed(2).replace('.', ',') + '\u00a0€';
    const upd = () => {
      const o = noteForm.querySelector('select[name=cakeId] option:checked');
      const kg = o && Number(o.getAttribute('data-kg'));
      const g = Number((noteForm.querySelector('input[name=sliceG]:checked') || {}).value || 0);
      if (kg && g) note.textContent = `Ціна — лише за вагу: ${eur(kg)}/кг × ${g} г = ${eur(Math.round(kg * g / 1000))} за шматочок.`;
    };
    noteForm.addEventListener('change', upd);
  }

  // Order form: the price block recalculates live on the server (debounced POST, the older request aborted);
  // the weight / quantity field follows the chosen cake's unit. Without JS the server renders both on submit.
  const qf = $('form[data-quote-url]');
  const qout = $('[data-quote-out]');
  if (qf && qout) {
    let timer = 0; let ctl = null;
    const unitSync = () => {
      const c = qf.querySelector('input[name=cakeId]:checked'); if (!c) return;
      $$('[data-unit-field]', qf).forEach((el) => { el.hidden = el.getAttribute('data-unit-field') !== c.getAttribute('data-unit'); });
    };
    const run = () => {
      if (ctl) ctl.abort();
      const mine = ctl = new AbortController();
      fetch(qf.dataset.quoteUrl, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(new FormData(qf)), signal: mine.signal })
        .then((r) => (r.ok ? r.text() : null))
        .then((h) => { if (h !== null && ctl === mine) qout.innerHTML = h; })
        .catch(() => {});
    };
    const later = (e) => { if (e.target && e.target.name === 'cakeId') unitSync(); clearTimeout(timer); timer = setTimeout(run, 300); };
    qf.addEventListener('input', later);
    qf.addEventListener('change', later);
  }

  // A placeholder that would not fit its field gets the first shorter form that fits (data-ph-short="medium|short");
  // the long one comes back when the field is wide enough again.
  $$('textarea[data-ph-short], input[data-ph-short]').forEach((el) => {
    const long = el.getAttribute('placeholder') || ''; const forms = [long, ...(el.getAttribute('data-ph-short') || '').split('|').filter(Boolean)];
    const ctx2d = document.createElement('canvas').getContext('2d');
    const fit = () => {
      const cs = getComputedStyle(el); if (!ctx2d) return;
      ctx2d.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const room = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      el.setAttribute('placeholder', forms.find((t) => ctx2d.measureText(t).width <= room) || forms[forms.length - 1]);
    };
    fit(); addEventListener('resize', fit);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);
  });

  // Weight stepper: ± 0,5 kg on the text field (the field keeps accepting typed values).
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('[data-action="step"]');
    if (!b) return;
    const inp = document.getElementById(b.getAttribute('data-for')); if (!inp) return;
    const cur = parseFloat(String(inp.value || '0').replace(',', '.')) || 0;
    const next = Math.max(0.5, Math.round((cur + Number(b.getAttribute('data-step'))) * 10) / 10);
    inp.value = String(next).replace('.', ','); inp.dispatchEvent(new Event('input', { bubbles: true }));
  });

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
  // Logout: the worker drops the pages it kept for offline reading before the session ends
  // (the server also answers with Clear-Site-Data).
  document.addEventListener('submit', (ev) => {
    const f = ev.target;
    const sw = navigator.serviceWorker && navigator.serviceWorker.controller;
    if (!(f instanceof HTMLFormElement) || new URL(f.action, location.href).pathname !== '/logout' || !sw || f.dataset.wiped) return;
    ev.preventDefault();
    const done = () => { if (f.dataset.wiped) return; f.dataset.wiped = '1'; f.submit(); };
    const ch = new MessageChannel(); ch.port1.onmessage = done;
    sw.postMessage({ type: 'logout' }, [ch.port2]);
    setTimeout(done, 1000);
  });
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
