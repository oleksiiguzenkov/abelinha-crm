// Progressive enhancement only: every action also works as a plain form post.
(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  // ---------- what a refresh would lose (pull to refresh, at the end of this file, asks these before it reloads)
  const CONTROLS = 'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]), textarea, select';
  const lines = (s) => s.replace(/\r\n?/g, '\n');
  const stateOf = (el) => (el.type === 'checkbox' || el.type === 'radio' ? String(el.checked) : el.type === 'file' ? String(el.files.length) : el.value);
  /** the state the server rendered */
  const servedState = (el) => {
    if (el.type === 'checkbox' || el.type === 'radio') return String(el.defaultChecked);
    if (el.type === 'file') return '0';
    if (el.tagName !== 'SELECT') return lines(el.defaultValue);
    const o = [...el.options].find((x) => x.defaultSelected) || [...el.options].find((x) => !x.disabled);
    return o ? o.value : '';
  };
  // a difference already here comes from the owner (typed early, or put back by the browser), not from this script
  const atStart = new Map($$(CONTROLS).map((el) => [el, stateOf(el)]));
  let sending = 0; // requests on their way that a reload would cut off
  let leaving = false; // a form is taking the page elsewhere
  let pulling = false; // a pull to refresh is in progress: the chat's own reload waits
  const fetch = (url, o = {}) => {
    const p = window.fetch(url, o);
    if (o.method === 'POST' && !/\/client-log$|\/read$/.test(url)) { sending += 1; const done = () => { sending -= 1; }; p.then(done, done); }
    return p;
  };

  // ---------- the number of unread chats on the app's icon (installed app only: elsewhere the API is missing or does nothing).
  // Always asked from the server: a page kept for offline reading carries an old number. No answer leaves the icon as it is.
  const setBadge = (n) => {
    if (!('setAppBadge' in navigator)) return;
    try { Promise.resolve(n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {}); } catch { /* not allowed on this device */ }
  };
  let badgeAsk = 0;
  const syncBadge = async () => {
    if (!('setAppBadge' in navigator) || !navigator.onLine) return;
    const ask = ++badgeAsk;
    try {
      const r = await window.fetch('/chats/unread', { cache: 'no-store', credentials: 'same-origin', headers: { accept: 'application/json' } });
      const ended = r.redirected && new URL(r.url).pathname === '/login';
      const n = ended ? 0 : r.ok ? (await r.json()).n : null;
      if (ask !== badgeAsk || !Number.isInteger(n)) return;
      setBadge(n);
      if (ended) return;
      // «Чати» shows the same number as the icon
      $$('.tabbar a[href="/chats"] .ic, .rail a[href="/chats"] .ic').forEach((ic) => {
        let b = $('.badge', ic);
        if (!n) { if (b) b.remove(); return; }
        if (!b) { b = document.createElement('span'); b.className = 'badge'; ic.append(b); }
        b.textContent = String(n);
      });
    } catch { /* no connection: the next visit asks again */ }
  };
  const signedOut = !!$('main.login');
  if (signedOut) setBadge(0);
  else {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncBadge(); });
    addEventListener('pageshow', (e) => { if (e.persisted) syncBadge(); });
  }

  // Error summary gets focus so screen readers announce it.
  const sum = $('[data-autofocus]');
  if (sum) sum.focus();

  // Chats update by themselves (only pages with data-live-stamp: data-live is the recipe form's own status line): poll a small stamp and reload when messages or the outbox changed. Never while the owner
  // is typing, has a menu or panel open: then a «Нові повідомлення» link appears instead.
  const live = $('[data-live-stamp]');
  if (live) {
    let seen = live.getAttribute('data-live-stamp'); let note = null;
    const busy = () => {
      const a = document.activeElement;
      if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type !== 'radio') return true;
      if ($$('#composer textarea, #composer input[type=text]').some((t) => t.value.trim())) return true;
      return !!$('details[open], dialog[open], .menu[open]');
    };
    const check = async () => {
      if (document.visibilityState !== 'visible' || pulling) return;
      try {
        const r = await fetch('/chats/stamp', { cache: 'no-store', credentials: 'same-origin', headers: { accept: 'application/json' } });
        if (!r.ok) return;
        const { s } = await r.json();
        if (!s || s === seen) return;
        // never while a form is on its way (a reload would cancel «Згенерувати відповідь» mid-way)
        if (document.documentElement.dataset.navigating || pulling) return;
        if (!busy()) { location.reload(); return; }
        if (!note) {
          note = document.createElement('a'); note.href = location.pathname + location.search; note.className = 'btn sm primary livenote';
          note.textContent = 'Нові повідомлення — оновити'; note.setAttribute('role', 'status');
          document.body.append(note);
        }
      } catch { /* offline: try again later */ }
    };
    setInterval(check, 5000);
    document.addEventListener('visibilitychange', check);
  }

  // WhatsApp QR: refreshed in place; when there is no QR any more (scanned, connected or given up) the page reloads once.
  const qr = $('img[data-qr-live]');
  if (qr) {
    const base = qr.src.split('?')[0];
    qr.addEventListener('error', () => location.reload(), { once: true });
    setInterval(() => { if (document.visibilityState === 'visible') qr.src = base + '?t=' + Date.now(); }, 4000);
  }

  // A page waiting on the worker (Telegram login check) reloads itself once the worker had time to answer.
  const wait = $('[data-reload-in]');
  if (wait) setTimeout(() => location.reload(), Number(wait.getAttribute('data-reload-in')) || 3000);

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
    // loader: when no other handler took the submit over (fetch forms prevent it), the page is navigating — spin the pressed button
    setTimeout(() => {
      if (e.defaultPrevented) return;
      const b = e.submitter || f.querySelector('button[type=submit], button:not([type])');
      if (!b || b.classList.contains('is-busy')) return;
      b.classList.add('is-busy'); b.setAttribute('aria-busy', 'true');
      const t = b.getAttribute('data-busy');
      if (t) { b.dataset.idle = b.textContent; b.textContent = t; }
    }, 0);
  });
  // bulk delete on «Ціни продуктів»: «Вибрати всі» and a live count on the button (without JS the form still posts)
  $$('form[data-bulk]').forEach((f) => {
    const all = f.querySelector('[data-pick-all]'); const btn = f.querySelector('[data-bulk-btn]');
    const picks = () => [...f.querySelectorAll('input.pick')];
    const sync = () => {
      const n = picks().filter((x) => x.checked).length;
      if (btn) { btn.textContent = n ? `Видалити вибрані (${n})` : 'Видалити вибрані'; btn.disabled = n === 0; }
      if (all) { all.checked = n > 0 && n === picks().length; all.indeterminate = n > 0 && n < picks().length; }
    };
    if (all) all.addEventListener('change', () => { picks().forEach((x) => { x.checked = all.checked; }); sync(); });
    f.addEventListener('change', (e) => { if (e.target.classList && e.target.classList.contains('pick')) sync(); });
    sync();
  });
  // back/forward cache brings the page back as it was left: drop the loaders
  window.addEventListener('pageshow', (ev) => {
    if (!ev.persisted) return;
    document.querySelectorAll('.is-busy').forEach((b) => { b.classList.remove('is-busy'); b.removeAttribute('aria-busy'); if (b.dataset.idle) { b.textContent = b.dataset.idle; delete b.dataset.idle; } });
    document.querySelectorAll('form[data-sending]').forEach((f) => { delete f.dataset.sending; });
  });

  // ---------- date and time fields in Ukrainian on every device (owner 2026-12-16): the browser's own follow the browser's
  // language («mm/dd/yyyy», «12:00 PM», weeks from Sunday), never the page's. The served input stays, hidden, with the posted
  // value (2026-12-19, 15:00); the field over it shows 19.12.2026 and 15:00 and opens a calendar from Monday or hours and minutes.
  const two = (n) => String(n).padStart(2, '0');
  const MONTHS = ['Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень', 'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень'];
  const MONTHS_OF = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];
  const DAYS = ['понеділок', 'вівторок', 'середа', 'четвер', 'пʼятниця', 'субота', 'неділя']; const DAYS_SHORT = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'нд'];
  const isoOf = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  const dayOf = (iso) => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(iso || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
  const todayIso = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Lisbon' }).format(new Date());
  const showDate = (iso) => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(iso || ''); return m ? `${m[3]}.${m[2]}.${m[1]}` : ''; };
  /** typed text → 2026-12-19, '' when it is not a date; without a year the nearest such day ahead */
  const readDate = (s) => {
    const x = s.trim(); let m; let y; let mo; let d;
    if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(x))) [y, mo, d] = [+m[1], +m[2], +m[3]];
    else if ((m = /^(\d{1,2})[.,/\s-]+(\d{1,2})(?:[.,/\s-]+(\d{4}|\d{2}))?\.?$/.exec(x)) || (m = /^(\d\d)(\d\d)(\d{4}|\d{2})?$/.exec(x))) {
      [d, mo] = [+m[1], +m[2]]; y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : +todayIso().slice(0, 4);
      if (!m[3] && `${y}-${two(mo)}-${two(d)}` < todayIso()) y += 1;
    } else return '';
    const t = new Date(y, mo - 1, d);
    return y >= 2000 && y <= 2100 && t.getMonth() === mo - 1 && t.getDate() === d ? isoOf(t) : '';
  };
  const readTime = (s) => {
    const m = /^(\d{1,2})(?:[:.,\s-]+(\d{1,2}))?$/.exec(s.trim()) || /^(\d{1,2})(\d\d)$/.exec(s.trim());
    return m && +m[1] < 24 && +(m[2] || 0) < 60 ? `${two(+m[1])}:${two(+(m[2] || 0))}` : '';
  };
  let closePanel = null; // at most one is open
  $$('input[type=date], input[type=time]').forEach((src) => {
    const isDate = src.type === 'date'; const show = isDate ? showDate : (v) => v.slice(0, 5); const read = isDate ? readDate : readTime;
    const inp = document.createElement('input'); const bad = document.createElement('span');
    Object.assign(inp, { type: 'text', id: src.id, autocomplete: 'off', placeholder: isDate ? 'дд.мм.рррр' : 'гг:хх', disabled: src.disabled, value: show(src.value) });
    inp.defaultValue = show(src.value);
    inp.className = isDate ? 'dt date' : 'dt time';
    // a finger picks from the panel, the keyboard would cover it; with a mouse typing works too
    inp.setAttribute('inputmode', matchMedia('(pointer: coarse)').matches ? 'none' : 'numeric');
    inp.setAttribute('aria-haspopup', 'dialog'); inp.setAttribute('aria-expanded', 'false');
    for (const a of ['aria-invalid', 'aria-describedby']) if (src.hasAttribute(a)) inp.setAttribute(a, src.getAttribute(a));
    bad.className = 'err'; bad.hidden = true; bad.id = `${src.id || src.name}-fmt`;
    src.removeAttribute('id'); src.hidden = true; src.tabIndex = -1;
    src.after(inp); inp.after(bad);
    const set = (v) => { if (src.value === v) return; src.value = v; src.dispatchEvent(new Event('input', { bubbles: true })); src.dispatchEvent(new Event('change', { bubbles: true })); };
    const complain = (on) => {
      bad.hidden = !on; bad.textContent = on ? (isDate ? 'Напишіть дату так: 19.12.2026' : 'Напишіть час так: 15:30') : '';
      if (on) { inp.setAttribute('aria-invalid', 'true'); inp.setAttribute('aria-describedby', bad.id); } else if (inp.getAttribute('aria-describedby') === bad.id) { inp.removeAttribute('aria-invalid'); inp.removeAttribute('aria-describedby'); }
    };
    const settle = () => { const v = read(inp.value); set(v); if (v) inp.value = show(v); complain(!v && !!inp.value.trim()); };
    inp.addEventListener('input', (e) => { e.stopPropagation(); const v = read(inp.value); if (v || !inp.value.trim()) { set(v); complain(false); if (panel && v) draw(); } });
    inp.addEventListener('change', (e) => { e.stopPropagation(); settle(); });
    src.form?.addEventListener('submit', settle, true);

    let panel = null; let month = null; let focusDay = null;
    const place = () => {
      const r = inp.getBoundingClientRect(); const w = panel.offsetWidth; const h = panel.offsetHeight; const vw = document.documentElement.clientWidth;
      panel.style.left = `${Math.max(8, Math.min(r.left, vw - w - 8))}px`;
      const below = r.bottom + 6; const above = r.top - h - 6;
      panel.style.top = `${below + h <= innerHeight - 8 || above < 8 ? Math.max(8, Math.min(below, innerHeight - h - 8)) : above}px`;
    };
    const close = (toField) => {
      if (!panel) return;
      panel.remove(); panel = null; closePanel = null; inp.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', outside, true); removeEventListener('scroll', place, true); removeEventListener('resize', place);
      if (toField) inp.focus({ preventScroll: true });
    };
    const outside = (e) => { if (!panel.contains(e.target) && e.target !== inp) close(); };
    const btn = (text, cls, label) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.className = cls; if (label) b.setAttribute('aria-label', label); return b; };
    const pick = (v) => { set(v); inp.value = show(v); complain(false); };
    const drawDate = (grabFocus) => {
      const cur = src.value; const now = todayIso();
      if (!month) { const d = dayOf(cur) || dayOf(now); month = new Date(d.getFullYear(), d.getMonth(), 1); }
      const head = document.createElement('div'); head.className = 'dt-h';
      const prev = btn('‹', 'iconbtn ghost', 'Попередній місяць'); const next = btn('›', 'iconbtn ghost', 'Наступний місяць');
      const t = document.createElement('strong'); t.textContent = `${MONTHS[month.getMonth()]} ${month.getFullYear()}`; t.setAttribute('aria-live', 'polite');
      const go = (n) => { month = new Date(month.getFullYear(), month.getMonth() + n, 1); focusDay = null; drawDate(); $(n < 0 ? '.dt-h button' : '.dt-h button:last-child', panel).focus(); };
      prev.onclick = () => go(-1); next.onclick = () => go(1); head.append(prev, t, next);
      const grid = document.createElement('div'); grid.className = 'dt-g';
      DAYS_SHORT.forEach((n) => { const s = document.createElement('span'); s.textContent = n; s.setAttribute('aria-hidden', 'true'); grid.append(s); });
      const first = new Date(month); first.setDate(1 - ((month.getDay() + 6) % 7));
      const inMonth = (iso) => iso && iso.slice(0, 7) === isoOf(month).slice(0, 7);
      const tab = inMonth(focusDay) ? focusDay : inMonth(cur) ? cur : inMonth(now) ? now : isoOf(month);
      const last = new Date(month.getFullYear(), month.getMonth() + 1, 0);
      for (const d = new Date(first); d <= last || d.getDay() !== 1; d.setDate(d.getDate() + 1)) {
        const iso = isoOf(d); const b = btn(String(d.getDate()), 'dt-d', `${DAYS[(d.getDay() + 6) % 7]}, ${d.getDate()} ${MONTHS_OF[d.getMonth()]} ${d.getFullYear()}`);
        b.dataset.iso = iso; b.tabIndex = iso === tab ? 0 : -1;
        if (!inMonth(iso)) b.classList.add('out'); if (iso < now) b.classList.add('past');
        if (iso === now) b.setAttribute('aria-current', 'date'); if (iso === cur) b.setAttribute('aria-pressed', 'true');
        grid.append(b);
      }
      grid.onclick = (e) => { const b = e.target.closest('button'); if (b) { pick(b.dataset.iso); close(true); } };
      grid.onkeydown = (e) => {
        const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key]; const at = document.activeElement.dataset.iso;
        if (!at || (!step && e.key !== 'PageUp' && e.key !== 'PageDown')) return;
        e.preventDefault(); const d = dayOf(at);
        if (step) d.setDate(d.getDate() + step); else { const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + (e.key === 'PageUp' ? -1 : 1)); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); }
        focusDay = isoOf(d); month = new Date(d.getFullYear(), d.getMonth(), 1); drawDate(true);
      };
      panel.replaceChildren(head, grid);
      if (grabFocus) $('.dt-d[tabindex="0"]', panel).focus();
    };
    const drawTime = () => {
      const [h, m] = src.value ? src.value.split(':').map(Number) : [null, null];
      const col = (label, values, cur, choose) => {
        const c = document.createElement('div'); c.className = 'dt-c'; c.setAttribute('role', 'group'); c.setAttribute('aria-label', label);
        values.forEach((v) => { const b = btn(two(v), 'dt-o'); if (v === cur) b.setAttribute('aria-pressed', 'true'); b.onclick = () => choose(v); c.append(b); });
        const box = document.createElement('div'); const l = document.createElement('span'); l.className = 'dt-l'; l.textContent = label; l.setAttribute('aria-hidden', 'true'); box.append(l, c); return box;
      };
      const mins = Array.from({ length: 12 }, (_, i) => i * 5); if (m !== null && !mins.includes(m)) mins.push(m);
      const row = document.createElement('div'); row.className = 'dt-t';
      row.append(col('Години', Array.from({ length: 24 }, (_, i) => i), h, (v) => { pick(`${two(v)}:${two(m || 0)}`); drawTime(); $$('.dt-c', panel)[0].querySelector('[aria-pressed]').focus(); }),
        col('Хвилини', mins.sort((a, b) => a - b), m, (v) => { pick(`${two(h === null ? 12 : h)}:${two(v)}`); close(true); }));
      const tops = $$('.dt-c', panel).map((c) => c.scrollTop);
      panel.replaceChildren(row);
      $$('.dt-c', panel).forEach((c, i) => { const on = c.querySelector('[aria-pressed]') || c.children[i ? 0 : 9]; c.scrollTop = tops.length ? tops[i] : on.offsetTop - c.offsetTop - 60; });
    };
    const draw = () => { if (isDate) { const d = dayOf(src.value); if (d) month = new Date(d.getFullYear(), d.getMonth(), 1); drawDate(); } else drawTime(); };
    const open = () => {
      if (panel || inp.disabled) return;
      if (closePanel) closePanel();
      panel = document.createElement('div'); panel.className = 'dt-p'; panel.setAttribute('popover', 'manual'); panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', isDate ? 'Оберіть дату' : 'Оберіть час');
      month = null; focusDay = null; (inp.closest('dialog') || document.body).append(panel);
      if (panel.showPopover) panel.showPopover();
      draw(); place(); closePanel = close; inp.setAttribute('aria-expanded', 'true');
      panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); } });
      panel.addEventListener('focusout', (e) => { if (panel && e.relatedTarget && !panel.contains(e.relatedTarget) && e.relatedTarget !== inp) close(); });
      document.addEventListener('pointerdown', outside, true); addEventListener('scroll', place, true); addEventListener('resize', place);
    };
    inp.addEventListener('click', open);
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); open(); if (isDate) drawDate(true); else ($('[aria-pressed]', panel) || $('.dt-o', panel)).focus(); }
      else if (e.key === 'Escape' && panel) { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === 'Tab') close();
      else if (e.key === 'Enter') { settle(); close(); }
    });
  });

  // ---------- «Назад» leads to the screen the owner came from (owner 2026-12-16: a client opened from a chat returns to the chat),
  // not to a fixed list. The way through the app is kept per tab; opened from a push or a bookmark, the link the server wrote stays.
  const TRAIL = 'trail'; const POSTED = 'trail-posted';
  const ROOTS = ['/', '/chats', '/orders', '/shopping', '/more'];
  const pathIn = (u) => u.split(/[?#]/)[0];
  const readTrail = () => { try { const t = JSON.parse(sessionStorage.getItem(TRAIL) || '[]'); return Array.isArray(t) ? t.filter((u) => typeof u === 'string' && /^\/(?![/\\])/.test(u)) : []; } catch { return []; } };
  const keepTrail = (t) => { try { sessionStorage.setItem(TRAIL, JSON.stringify(t.slice(-30))); } catch { /* storage is off: the server's link stays */ } };
  /** this page's address without one-time notes (a toast is not shown again) */
  const hereUrl = () => { const u = new URL(location.href); ['t', 'w', 'u', 'kept', 'lidl'].forEach((k) => u.searchParams.delete(k)); return u.pathname + u.search; };
  const backLink = $('.topbar a.back'); const backServed = backLink && backLink.getAttribute('href');
  /** a form or a question on the way, never a place to come back to; a refused form answers at its list's address */
  const passing = () => /\/(edit|close|cancel|new|merge|import)$/.test(location.pathname) || location.pathname.startsWith('/proposals/') || backServed === location.pathname;
  let cameFrom = null;
  const visit = () => {
    if (!$('.app')) return;
    const here = location.pathname; let t = readTrail();
    let posted = null; try { posted = sessionStorage.getItem(POSTED); sessionStorage.removeItem(POSTED); } catch { /* off */ }
    // an action that led away from a thing (deleted, unmerged) may have removed it
    if (posted && posted !== here) t = t.filter((u) => pathIn(u) !== posted);
    if (ROOTS.includes(here) || /[?&]t=erased\b/.test(location.search)) t = []; // an erased client takes their chats along
    if (!passing()) {
      // been here already, or at something inside this list: the way continues from here
      const i = t.findIndex((u) => pathIn(u) === here || pathIn(u).startsWith(here + '/'));
      if (i >= 0) t = t.slice(0, i);
      // from chat to chat in the list beside it is one step, not many
      if (/^\/chats\/\d+$/.test(here) && t.length && /^\/chats\/\d+$/.test(pathIn(t[t.length - 1]))) t.pop();
      t.push(hereUrl());
    }
    keepTrail(t);
    cameFrom = (passing() ? t[t.length - 1] : t[t.length - 2]) || null;
    if (backLink) { backLink.href = cameFrom || backServed; if (cameFrom) backLink.setAttribute('aria-label', 'Назад'); }
    // a form that ends this screen's work returns to the same place
    $$('form').forEach((f) => {
      if (!/^\/(proposals\/\d+\/(snooze|reject)|(prices|orders)\/\d+\/delete|prices\/\d+)$/.test(f.getAttribute('action') || '')) return;
      const to = /^\/chats\/\d+$/.test(here) ? null : cameFrom;
      let i = f.querySelector('input[name=back]');
      if (!to) { if (i) i.remove(); return; }
      if (!i) { i = document.createElement('input'); i.type = 'hidden'; i.name = 'back'; f.append(i); }
      i.value = to;
    });
  };
  visit();
  window.addEventListener('pageshow', (e) => { if (e.persisted) visit(); });
  // filters change the address without a load: come back to them as they were left
  window.addEventListener('pagehide', () => { const t = readTrail(); if (!passing() && t.length && pathIn(t[t.length - 1]) === location.pathname) { t[t.length - 1] = hereUrl(); keepTrail(t); } });
  window.addEventListener('submit', (e) => {
    if (e.defaultPrevented || !/^\/(orders|bakes|prices|clients|recipes|receipts)\/\d+$/.test(location.pathname)) return;
    try { sessionStorage.setItem(POSTED, location.pathname); } catch { /* off */ }
  });

  // Form dialogs (close an order, weigh a merged cake): a link with data-dialog opens its native <dialog> as a modal
  // (the page behind is inert, Esc cancels); without JS the link goes to the same form as a page. A dialog rendered
  // open (the no-JS page, the push link, an error answer) becomes the modal on load.
  const openDlg = (d) => {
    if (typeof d.showModal !== 'function') return false;
    if (d.open) d.close();
    d.showModal();
    const first = $('.errsum', d) || $('input:not([type=hidden]):not([type=radio]), input[type=radio]:checked', d);
    if (first) first.focus();
    return true;
  };
  $$('dialog.dlg').forEach((d) => {
    d.addEventListener('close', () => {
      // a dialog opened from its own URL (/…/close) returns the address bar to the page behind it
      if (d.open || !d.dataset.back || location.pathname === d.dataset.back) return; // d.open: only re-opened as a modal (openDlg)
      // «Закрити» pressed on another screen («Сьогодні») and cancelled: back to that screen
      if (cameFrom && pathIn(cameFrom) !== d.dataset.back) { location.href = cameFrom; return; }
      history.replaceState(null, '', d.dataset.back); visit();
    });
    const cancel = $('[data-dialog-cancel]', d);
    if (cancel) cancel.addEventListener('click', (e) => { e.preventDefault(); d.close(); });
    if (d.hasAttribute('data-autoopen')) openDlg(d);
  });
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[data-dialog]');
    if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const d = document.getElementById(a.dataset.dialog);
    if (d && openDlg(d)) e.preventDefault();
  });

  // Toast fades out.
  const t = $('.toast');
  if (t) setTimeout(() => t.classList.add('gone'), 3500);

  // Opening a chat marks it read (a POST, never a GET side effect).
  const read = $('form[action$="/read"]');
  if (read && location.pathname.startsWith('/chats/')) fetch(read.action, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: '' }).catch(() => {}).then(syncBadge);
  else if (!signedOut) syncBadge();

  // Scroll a chat to the newest message.
  const msgs = $('.msgs');
  // with a draft: the client's latest message at the top, the draft right under it
  const lastIn = msgs && [...msgs.querySelectorAll('.msg.in')].pop();
  if (lastIn && $('#composer .draftuk')) lastIn.scrollIntoView({ block: 'start' });
  else if (msgs && msgs.lastElementChild) msgs.lastElementChild.scrollIntoView({ block: 'end' });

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
          mic.setAttribute('aria-pressed', 'false'); mic.setAttribute('aria-label', 'Надиктувати відповідь будь-якою мовою');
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

  // «Сфотографувати» (photoShot() in ui.ts): the shot is made smaller here, sent by itself and kept for «Спробувати ще раз».
  // new = a product form comes back filled; tag = a price tag fills this form's empty fields; own = the product's photo.
  const SHOT_SIDE = 2048; const SHOT_WAIT = 120_000;
  /** At most 2048 px, JPEG. A picture this browser cannot open goes as it is: the server opens it. */
  const shrink = async (f) => {
    const url = URL.createObjectURL(f);
    try {
      const img = new Image(); img.src = url;
      await Promise.race([img.decode(), new Promise((_ok, no) => { setTimeout(() => no(new Error('slow')), 10_000); })]);
      const k = Math.min(1, SHOT_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
      if (k === 1 && f.size < 1_500_000 && /^image\/(jpeg|png|webp)$/.test(f.type)) return f;
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
      return await new Promise((ok) => { c.toBlob((b) => ok(b || f), 'image/jpeg', .85); });
    } catch { return f; } finally { URL.revokeObjectURL(url); }
  };
  const FORM_FIELDS = ['name', 'unit', 'pack', 'price', 'store'];
  /** which values of the form came from a Lidl card (hidden field «net») */
  const netOf = (f) => { const el = f && f.elements.namedItem('net'); try { return (el && JSON.parse(el.value || '{}')) || {}; } catch { return {}; } };
  /** A field's value; the shop picker gets an option it does not have yet. */
  const setValue = (el, v) => {
    if (el.tagName === 'SELECT' && ![...el.options].some((o) => o.value === v)) el.add(new Option(v || 'Оберіть', v), 0);
    el.value = v;
  };

  // settlePrice: the same function as in src/domain/lidlCards.ts (what it does is said there); the test price_source_table compares the two
  const settlePrice = (v, net, gone, sources, typed = false) => {
    const shop = v.store.trim(); const at = shop.toLowerCase(); const size = ['unit', 'pack']; const amount = (s) => Number(s.replace(/\s/g, '').replace(',', '.'));
    const here = (s) => !s.shops || s.shops.includes(at); const same = (k, s) => (k === 'unit' ? v.unit === s.unit || (['g', 'ml'].includes(v.unit) && ['g', 'ml'].includes(s.unit)) : amount(v.pack) === amount(s.pack)); const fit = (s) => !s.pack || size.every((k) => same(k, s));
    const put = v.price.trim() ? sources.find((s) => s.kind === gone && s.price === v.price) : undefined;
    const now = net.price && v.price === net.price ? 'card' : put ? put.kind : gone.startsWith('1') && !v.price.trim() ? 'none' : 'hers';
    const head = shop ? `Обрано магазин ${shop}, ` : 'Магазин не обрано, ';
    if (now === 'hers') return { v, net, gone: '', from: 'hers', line: '' };
    const stands = now === 'card' ? at === 'lidl' : !!put && here(put); const cur = now === 'card' ? sources.find((s) => s.kind === 'card') : put;
    if (stands && (!cur || !v.pack.trim() || fit(cur))) return { v, net, gone: now === 'card' ? '' : gone, from: now, line: now === 'card' ? 'Ціна з Lidl.' : now === 'tag' ? 'Ціна з цінника.' : head + cur.say };
    // the same shop: only the pack or unit can have changed, and that was her; a price she has seen empty here stays so until she types a fitting pack
    const still = gone === `1:${at}` && now === 'none'; const hold = typed || still || stands;
    const can = [...sources.filter((s) => s.price && s.shops?.includes(at)), ...sources.filter((s) => s.price && !s.shops)];
    const to = (hold ? can.find(fit) ?? (stands ? cur : undefined) : undefined) ?? can[0] ?? sources.find((s) => s.kind === 'own' && here(s));
    const free = (k) => !hold && (v[k] === net[k] || sources.some((s) => s.kind !== 'card' && s[k] === v[k])); // it came from the card, or the product or the photo says it
    const fits = !!to && (fit(to) || size.every((k) => same(k, to) || free(k)));
    const next = { ...v }; const { price: _left, ...rest } = net; const kept = rest;
    if (to && fits && !fit(to)) for (const k of size) { next[k] = to[k]; if (to.kind === 'card') kept[k] = to[k]; else delete kept[k]; }
    next.price = to && fits && (typed || !still) ? to.price : ''; if (to?.kind === 'card' && next.price) kept.price = to.price;
    const from = next.price ? to.kind : 'none';
    const line = from === 'card' ? 'Ціна з Lidl.' : head + (from !== 'none' ? to.say : to?.price && !fits ? to.other : at === 'lidl' ? 'ціну ще не вписано.' : now === 'card' || now === 'none' ? 'тому ціну з Lidl прибрано.' : 'тому попередню ціну прибрано.');
    return { v: next, net: kept, gone: from === 'none' ? `1:${at}` : from === 'card' ? '' : from, from, line };
  };
  // settlePrice: end
  // «Схоже в Lidl» and «Знайти фото в інтернеті» (views/photoFind.ts): the same form posts, answered in place. The free Lidl cards come
  // by themselves; a picture search starts only from her tap. The server works out every value; here they are only put in place.
  const photoFind = (() => {
    const form = $('#pform'); const el = (n) => form.elements.namedItem(n); if (!form || !el('photo_pick')) return null;
    const box = $('[data-find]'); const lidl = $('[data-lidl-cards]');
    const pics = box && $('[data-find-pics]', box); const list = box && $('[data-find-body]', box); const say = box && $('[data-find-say]', box);
    const vals = () => Object.fromEntries(FORM_FIELDS.map((n) => [n, el(n).value]));
    const same = (a, b) => FORM_FIELDS.every((n) => a[n] === b[n]);
    const otherShop = () => (el('store_new') ? el('store_new').value : '');
    /** the form as it goes to the server: what differs from it when the answer comes is hers */
    const asked = () => ({ ...vals(), store_new: otherShop(), lidl: atOf() });
    /** until the page is in front and online again, or a moment later */
    const awake = () => new Promise((ok) => { const t = setTimeout(ok, 3000); ['online', 'pageshow'].forEach((n) => addEventListener(n, () => { clearTimeout(t); ok(); }, { once: true })); });
    const ask = async (url, extra = {}, limit = 45_000) => {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), limit);
      const b = new URLSearchParams(); for (const [k, v] of new FormData(form)) if (typeof v === 'string') b.append(k, v);
      for (const [k, v] of Object.entries(extra)) b.set(k, v);
      // not counted as «дані ще надсилаються»: a reload loses nothing here
      try { const res = await window.fetch(url, { method: 'POST', credentials: 'same-origin', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: b, signal: ctl.signal }); return { status: res.status, d: await res.json().catch(() => null) }; }
      catch { return { status: 0, d: null }; } finally { clearTimeout(t); }
    };
    /** What comes in above the place she looks at, or above the field she is in, does not push it away. */
    const keepPlace = (change) => {
      const a = document.activeElement; const inField = a && form.contains(a) && a.matches('input, textarea, select');
      const anchor = inField ? a : form.getBoundingClientRect().top < 0 ? [...form.children].find((x) => x.getBoundingClientRect().bottom > 0 && x !== lidl && x !== box) : null;
      const top = anchor && anchor.getBoundingClientRect().top; change();
      if (anchor) { const d = anchor.getBoundingClientRect().top - top; if (Math.abs(d) > 1) scrollBy({ top: d, behavior: 'instant' }); }
    };
    const tell = (h) => { say.innerHTML = h; };
    /** No answer: what to do, in words. */
    const lost = (status, d) => {
      if (status === 410 && d) return tell(d.say);
      if (status === 401) { const a = document.createElement('a'); a.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`; a.textContent = 'Увійти'; tell('Вхід закінчився. '); return say.append(a); }
      return tell((d && d.say) || (navigator.onLine ? 'Не вдалося надіслати. Спробуйте ще раз.' : 'Немає інтернету. Спробуйте, коли зʼявиться звʼязок.'));
    };
    const spin = (on) => { box.classList.toggle('busy', on); const b = $('[data-find-go]', box); if (b) { if (on) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled'); } };
    let searching = false; let taking = null; let submitting = false;
    const search = async (wait) => {
      if (searching) return; searching = true; spin(true); tell('Шукаю фото в інтернеті… Можна не чекати.');
      const q0 = el('photo_q'); const sent = q0 ? q0.value : null; let misses = 0;
      for (let again = wait; ; again = true) {
        const { status, d } = await ask('/prices/photo/search', again ? { wait: '1' } : {});
        if (leaving) break;
        if (status === 200 && d) {
          if (d.state === 'running') { misses = 0; continue; }
          keepPlace(() => {
            const had = list.contains(document.activeElement); const now = el('photo_q'); const typed = now && now.value !== sent ? now.value : null;
            list.innerHTML = d.html; if (typed !== null && el('photo_q')) el('photo_q').value = typed;
            tell(d.say); if (had) { const f = $('summary', list) || $('[data-find-go]', list); if (f) f.focus({ preventScroll: true }); }
          });
          break;
        }
        misses += 1;
        if ((status >= 400 && status < 500) || misses > 3) { lost(status, d); break; }
        await awake(); // a phone put away: the server goes on, the answer is asked for again
        if (status === 0 && !again && !navigator.onLine) { lost(0); break; }
      }
      searching = false; spin(false);
    };
    const mark = (on, at) => {
      if (list) $$('.pcard', list).forEach((c) => { const y = c.value === on; c.classList.toggle('on', y); c.setAttribute('aria-pressed', String(y)); });
      if (lidl) $$('.pcard', lidl).forEach((c) => { const y = c.value === `l${at}`; c.classList.toggle('on', y); c.setAttribute('aria-pressed', String(y)); });
    };
    const atOf = () => (el('lidl') ? el('lidl').value : '');
    /** Another shop: the price, pack and unit that belong to it, and one line why (settlePrice). */
    const shopPicked = (typed = false) => {
      const shop = el('store').value === '+' ? otherShop().trim() : el('store').value; const src = $('[data-card-src]'); const gone = el('lidl_gone'); if (!src || !gone || !shop) return;
      const r = settlePrice({ ...vals(), store: shop }, netOf(form), gone.value, JSON.parse(src.dataset.back || '[]'), typed);
      if (typed && r.from === 'hers') { if (src.textContent.includes('а в формі')) src.textContent = ''; return; } // the line named the pack typed before
      for (const n of ['unit', 'pack', 'price']) if (el(n).value !== r.v[n]) { setValue(el(n), r.v[n]); el(n).dispatchEvent(new Event('input', { bubbles: true })); }
      el('net').value = JSON.stringify(r.net); gone.value = r.gone; if (src.textContent !== r.line) keepPlace(() => { src.textContent = r.line; });
    };
    const putCard = (c, before) => {
      const hers = new Set(FORM_FIELDS.filter((n) => el(n).value !== before[n])); if (otherShop() !== before.store_new) hers.add('store');
      const amount = ['unit', 'pack', 'price']; const moved = amount.some((n) => hers.has(n));
      const was = netOf(form); const net = JSON.parse(c.net);
      for (const n of FORM_FIELDS) {
        const now = el(n).value; const v = c.v[n];
        // typed or emptied while the answer was on its way: it stays, and it is not the card's any more
        if (hers.has(n)) { delete net[n]; continue; }
        // a pack and a price belong together: once she changed one, the other may be emptied but not replaced
        if (moved && amount.includes(n) && now && v && now !== v) { if (was[n]) net[n] = was[n]; else delete net[n]; continue; }
        if (now === v || (n === 'store' && now === '+' && v === otherShop().trim())) continue;
        setValue(el(n), v); el(n).dispatchEvent(new Event('input', { bubbles: true }));
      }
      el('net').value = JSON.stringify(net); el('lidl').value = c.lidl;
      const src = $('[data-card-src]'); if (src) { src.textContent = moved ? '' : c.src; src.dataset.back = JSON.stringify(c.back); }
      if (el('lidl_gone')) el('lidl_gone').value = hers.has('price') ? '' : c.gone;
      if (el('lidl_off')) el('lidl_off').value = c.off;
      const top = $('[data-shot-say]'); if (top && c.say && !hers.size) top.innerHTML = c.say;
      if (hers.has('store')) shopPicked(); // she picked a shop while the answer was on its way
    };
    const showPics = (h, fold) => { pics.innerHTML = h; const d = $('details', list || box); if (d) d.open = !fold; };
    const take = async (b) => {
      if (b.getAttribute('aria-disabled') === 'true') return;
      const key = b.value; const fromLidl = key[0] === 'l'; b.classList.add('is-busy');
      let got; let before;
      for (let i = 0; i < 3; i++) { before = asked(); got = await ask('/prices/photo/take', { take: key }); if (!got.d || !got.d.card || same(before, vals())) break; }
      b.classList.remove('is-busy'); const { status, d } = got; if (leaving) return;
      if (status !== 200 || !d) { lost(status, d); return; }
      keepPlace(() => {
        el('photo_pick').value = d.pick; showPics(d.pics, d.state === 'ok' && !fromLidl); if (d.card) putCard(d.card, before); mark(d.on, atOf()); tell(d.say);
        if (d.state === 'bad') { b.classList.add('bad'); b.setAttribute('aria-disabled', 'true'); $('.pcard-m', b).textContent = 'Фото недоступне'; }
      });
      if (d.state === 'ok' && !fromLidl) { const f = $('[data-photo-back]', pics); if (f) f.focus({ preventScroll: true }); const y = box.getBoundingClientRect().top; if (y < 0 || y > innerHeight / 2) box.scrollIntoView({ block: 'start', behavior: 'instant' }); }
    };
    const back = () => {
      const on = list && $('.pcard.on', list); el('photo_pick').value = ''; showPics(''); mark('', atOf()); tell('');
      const f = on || $('[data-find-go]', box); if (f) f.focus({ preventScroll: true });
    };
    form.addEventListener('submit', (e) => {
      const b = e.submitter;
      if (b && (b.matches('[data-find-go], [data-photo-back]') || b.name === 'take')) {
        e.preventDefault(); e.stopPropagation(); // the page's own double-press guard must not see it
        if (b.matches('[data-find-go]')) search(false); else if (b.matches('[data-photo-back]')) back();
        else if (!taking) taking = take(b).finally(() => { taking = null; });
        return;
      }
      // «Зберегти» right after a tap on a card: the card goes along
      if (!taking) return;
      e.preventDefault(); e.stopPropagation(); if (submitting) return; submitting = true;
      taking.finally(() => { submitting = false; form.requestSubmit(b || undefined); });
    });
    if (box) box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.name === 'photo_q') { e.preventDefault(); search(false); } });
    // another price than the card's: the line about the card's price goes
    if (el('price')) form.addEventListener('input', (e) => { if (e.target.name === 'price' && e.isTrusted) { const src = $('[data-card-src]'); if (src && el('price').value !== netOf(form).price) src.textContent = ''; } });
    if (el('price')) form.addEventListener('input', (e) => { if (e.target.name === 'price' && e.isTrusted) { if (el('lidl_gone')) el('lidl_gone').value = ''; const net = netOf(form); if (net.price) { delete net.price; el('net').value = JSON.stringify(net); } } }); // typed: hers from now on
    if (el('store')) form.addEventListener('change', (e) => { if (['store', 'store_new'].includes(e.target.name)) shopPicked(); });
    // a new shop's name is looked at while she types it: when she leaves the field for «Зберегти», nothing on the page moves any more
    if (el('store')) form.addEventListener('input', (e) => { if (e.target.name === 'store_new') shopPicked(); else if (['unit', 'pack'].includes(e.target.name) && e.isTrusted) shopPicked(true); });
    if (lidl && lidl.hasAttribute('data-look')) (async () => {
      for (let i = 0; i < 3; i++) {
        const { status, d } = await ask('/prices/shot/lidl', {}, 20_000); if (leaving || (status >= 400 && status < 500)) return;
        if (status === 200 && d) { lidl.removeAttribute('data-look'); if (d.html) keepPlace(() => { lidl.innerHTML = d.html; }); return; }
        await awake();
      }
    })();
    if (box && box.dataset.state === 'running') search(true);
    return { asked, putCard: (c, before) => keepPlace(() => putCard(c, before)), settled: () => taking || Promise.resolve() };
  })();
  $$('[data-shot]').forEach((z) => {
    const kind = z.dataset.shot; const inp = $('input[type=file]', z); const img = $('[data-shot-img]', z);
    const status = $('[data-shot-status]', z); const err = $('[data-shot-err]', z); const retry = $('[data-shot-retry]', z);
    const pack = kind === 'own' ? null : $('main [name=pack]'); const form = pack && pack.form;
    const field = (n) => form.elements.namedItem(n);
    let busy = false; let shot = null; let shown = '';
    const price = kind === 'tag' && field('price');
    // the price tag is offered only while there is no new price, or one from a Lidl card: the tag is surer
    const offer = () => { if (price) z.classList.toggle('have', !!price.value.trim() && !(field('product') && price.value === servedState(price)) && price.value !== netOf(form).price); };
    if (price) { price.addEventListener('input', offer); offer(); }
    const fail = (text, again, login) => {
      err.setAttribute('role', 'alert'); err.textContent = text; status.textContent = ''; retry.hidden = !again; z.classList.toggle('unsent', again);
      if (login) { const a = document.createElement('a'); a.href = '/login'; a.textContent = 'Увійти'; err.append(' ', a); }
    };
    const hold = (on) => { busy = on; z.classList.toggle('busy', on); z.setAttribute('aria-busy', String(on)); if (kind === 'new' && form) form.inert = on; };
    const clear = () => { if (shown) URL.revokeObjectURL(shown); shown = ''; img.hidden = true; img.removeAttribute('src'); shot = null; z.classList.remove('on', 'unsent'); status.textContent = ''; };
    const go = (url) => {
      const u = new URL(url, location.href); leaving = true;
      const same = u.pathname + u.search === location.pathname + location.search;
      location.assign(u.href); if (same) location.reload();
    };
    const filled = (d, before) => {
      const moved = ['unit', 'pack', 'price'].some((n) => field(n).value !== before[n]);
      if (moved && d.priced) { status.textContent = 'Поки читався цінник, ви змінили форму, тому ціну не вписано. Сфотографуйте ще раз або впишіть її самі.'; return; }
      // another card tapped meanwhile stays; otherwise the card's answer already holds what the tag said
      const card = d.card && photoFind && field('lidl').value === before.lidl ? d.card : null; if (card && !card.same) photoFind.putCard(card, before); // unreadable: the form stays as it is
      for (const [n, v] of Object.entries(d.fill || {})) {
        const el = field(n); if (!el || (card && FORM_FIELDS.includes(n)) || (n in before && el.value !== before[n])) continue;
        setValue(el, v); el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      status.textContent = d.say;
    };
    const saved = (d) => {
      // unsaved changes in the form beside stay: the photo is put in place without a reload
      const other = $$(CONTROLS).some((el) => !z.contains(el) && el.form && el.form.method === 'post' && !el.closest('dialog') && stateOf(el) !== servedState(el));
      if (!other || !d.photo) { go(d.url); return; }
      const old = $('#photo .prodphoto .thumb'); const now = document.createElement('img');
      now.className = 'thumb prod lg'; now.alt = ''; now.width = 56; now.height = 56; now.dataset.zoom = valueOf('name'); now.src = d.photo;
      if (old) old.replaceWith(now);
      const st = $('[data-photo-state]'); if (st) st.textContent = 'Своє фото';
      clear(); status.textContent = 'Фото збережено. Зміни у формі ще не збережено.';
    };
    const valueOf = (n) => { const el = $(`main [name=${n}]`); return el ? el.value : ''; };
    const send = async () => {
      if (busy || !shot) return;
      // a card tapped just now is in the form first
      if (kind === 'tag' && photoFind) { busy = true; await Promise.race([photoFind.settled(), new Promise((ok) => { setTimeout(ok, 3000); })]); }
      hold(true); err.textContent = ''; retry.hidden = true; z.classList.add('on'); z.classList.remove('unsent'); status.textContent = z.dataset.busyText;
      const fd = new FormData(); const before = {};
      if (form) {
        // the whole form goes along: the server knows which values came from a photo and keeps the ones she typed
        for (const n of FORM_FIELDS) before[n] = field(n).value;
        if (photoFind) Object.assign(before, photoFind.asked());
        for (const n of [...FORM_FIELDS, 'store_new', 'product', 'web_pick', 'web_pt', 'net', 'lidl', 'lidl_gone', 'lidl_off', 'photo_pick']) { const el = field(n); if (el) fd.append(n, el.value); }
      }
      const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), SHOT_WAIT);
      let stay = true;
      try {
        shot.small = shot.small || await shrink(shot.file);
        fd.append(inp.name, shot.small, 'photo'); // last: the server reads the fields that come before the file
        const r = await fetch(z.dataset.url, { method: 'POST', credentials: 'same-origin', headers: { accept: 'application/json' }, body: fd, signal: ctl.signal });
        const d = await r.json().catch(() => null);
        if (r.ok && d) {
          if (kind === 'new') { stay = false; go(d.url); }
          else if (kind === 'tag') { filled(d, before); shot = null; offer(); }
          else saved(d);
        } else if (r.status === 401) fail('Вхід закінчився. Увійдіть і сфотографуйте ще раз.', false, true);
        else if (r.status >= 400 && r.status < 500 && r.status !== 429 && d) fail(d.error, false);
        else fail('Не вдалося надіслати. Знімок збережено тут — спробуйте ще раз.', true);
      } catch { fail(navigator.onLine ? 'Не вдалося надіслати. Знімок збережено тут — спробуйте ще раз.' : 'Немає інтернету. Знімок збережено тут — спробуйте, коли зʼявиться звʼязок.', true); }
      clearTimeout(timer);
      if (stay) hold(false);
    };
    const take = (f) => {
      if (busy || !f) return;
      clear(); shot = { file: f };
      shown = URL.createObjectURL(f); img.onload = () => { img.hidden = false; }; img.onerror = () => { img.hidden = true; }; img.src = shown;
      send();
    };
    inp.addEventListener('click', (e) => { if (busy) e.preventDefault(); });
    inp.addEventListener('change', (e) => { e.stopPropagation(); const f = inp.files && inp.files[0]; if (f) { inp.value = ''; take(f); } });
    retry.addEventListener('click', send);
    $$('label[data-capture]', z).forEach((l) => l.addEventListener('click', () => { const c = l.getAttribute('data-capture'); if (c) inp.setAttribute('capture', c); else inp.removeAttribute('capture'); }));
    ['dragenter', 'dragover'].forEach((t) => z.addEventListener(t, (e) => { e.preventDefault(); z.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((t) => z.addEventListener(t, () => z.classList.remove('over')));
    z.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer) take(e.dataTransfer.files[0]); });
    addEventListener('pageshow', (e) => { if (e.persisted) { hold(false); clear(); } });
  });

  // Order form: the price block recalculates live on the server (debounced POST, the older request aborted);
  // the weight / quantity field follows the chosen cake's unit. Without JS the server renders both on submit.
  const qf = $('form[data-quote-url]');
  const qout = $('[data-quote-out]');
  if (qf && qout) {
    let timer = 0; let ctl = null;
    const unitSync = () => {
      const c = qf.querySelector('input[name=cakeId]:checked'); if (!c) return;
      $$('[data-unit-field]', qf).forEach((el) => { el.hidden = el.getAttribute('data-unit-field') !== c.getAttribute('data-unit'); });
      // a price agreed in the chat belongs to its cake; the server ignores it for another one too
      $$('[data-price-for]', qf).forEach((el) => { el.hidden = el.getAttribute('data-price-for') !== c.value; });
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

  // Auto-growing names and notes (textarea.grow1): CSS field-sizing where supported, else grow to the content here.
  // A one-line field (data-oneline) never takes a line break: Enter is ignored (in the new-product panel it creates the product).
  const growFallback = !(window.CSS && CSS.supports && CSS.supports('field-sizing', 'content'));
  const grow = (el) => { if (!growFallback) return; el.style.minHeight = '0'; el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px`; };
  const initGrow = (root) => $$('textarea.grow1', root).forEach((el) => { grow(el); el.addEventListener('input', () => grow(el)); });
  initGrow(document);
  if (growFallback) addEventListener('resize', () => $$('textarea.grow1').forEach(grow));
  document.addEventListener('keydown', (e) => {
    const el = e.target;
    if (e.key !== 'Enter' || !el.matches || !el.matches('textarea[data-oneline], [data-newprod] input')) return;
    e.preventDefault();
    const np = el.closest('[data-newprod]'); if (np) { const b = np.querySelector('[data-new-product]'); if (b) b.click(); }
  });

  /** «250g» → g 250, «1kg» → g 1000, «4x200ml» → ml 800, «1.5l» → ml 1500, «10 un» → pcs 10. */
  const packOf = (s) => {
    const m = /^(?:(\d+)\s*x\s*)?(\d+(?:[.,]\d+)?)\s*(kg|g|gr|ml|cl|l|lt|un|und|uds|unid|stk|pcs|pc)\.?$/i.exec(String(s || '').trim());
    if (!m) return null;
    const n = Number(m[1] || 1) * Number(m[2].replace(',', '.'));
    const u = m[3].toLowerCase();
    if (u === 'kg') return { unit: 'g', qty: n * 1000 };
    if (u === 'g' || u === 'gr') return { unit: 'g', qty: n };
    if (u === 'l' || u === 'lt') return { unit: 'ml', qty: n * 1000 };
    if (u === 'cl') return { unit: 'ml', qty: n * 10 };
    if (u === 'ml') return { unit: 'ml', qty: n };
    return { unit: 'pcs', qty: n };
  };
  /** A few event kinds for the server log (no typed text): how a phone's keyboard drove the Lidl search. */
  let logged = 0;
  const clientLog = (f) => {
    if (logged++ > 15) return;
    try { fetch('/client-log', { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...Object.fromEntries(Object.entries(f).map(([k, v]) => [k, String(v)])), ua: /iPhone|iPad/.test(navigator.userAgent) ? 'ios' : /Android/.test(navigator.userAgent) ? 'android' : 'desktop' }) }).catch(() => {}); } catch { /* never in the way */ }
  };
  addEventListener('error', (e) => { if ($('[data-lidl-search]') || $('[data-ings]')) clientLog({ kind: 'js_error', code: String(e.message || '').replace(/[^\w .:-]/g, '').slice(0, 60) }); });
  /** The Lidl Plus catalog for a typed Ukrainian/Russian name: {pt, items} or {error}. */
  const lidlFetch = async (q, signal) => {
    clientLog({ kind: 'lidl_search', count: q.length });
    try {
      const r = await fetch('/prices/lidl-search?q=' + encodeURIComponent(q), { signal, credentials: 'same-origin', headers: { Accept: 'application/json' } });
      const d = await r.json();
      clientLog({ kind: 'lidl_result', status: d.error || 'ok', count: (d.items || []).length, code: String(r.status) });
      return d;
    } catch (e) { if (e.name === 'AbortError') throw e; clientLog({ kind: 'lidl_fail' }); return { error: 'failed', items: [] }; }
  };
  /** The tile grid of Lidl products (photo, name, pack · price); a tile calls onPick(item). */
  const lidlTiles = (box, data, onPick, headText) => {
    box.innerHTML = '';
    const head = document.createElement('p'); head.className = 'small muted lidl-st';
    head.textContent = data.items.length ? headText(data.pt) : `У Lidl за «${data.pt}» нічого не знайшлося — спробуйте інше слово`;
    box.append(head);
    if (!data.items.length) return;
    const ul = document.createElement('ul'); ul.className = 'lidl-list';
    for (const it of data.items) {
      const li = document.createElement('li');
      const b = document.createElement('button'); b.type = 'button'; b.className = 'lidl-it';
      b.innerHTML = '<span class="lidl-pic"><img alt=""></span><span class="nm" lang="pt"></span><span class="mt"></span>';
      const im = b.querySelector('img');
      im.addEventListener('load', () => im.classList.add('ok'));
      im.addEventListener('error', () => { const pic = im.parentElement; pic.classList.add('none'); pic.textContent = 'Lidl'; });
      im.src = it.img;
      b.querySelector('.nm').textContent = it.title;
      b.querySelector('.mt').textContent = [it.pack, it.priceCents != null ? eurOf(it.priceCents) : ''].filter(Boolean).join(' · ');
      b.addEventListener('click', () => onPick(it, b));
      li.append(b); ul.append(li);
    }
    box.append(ul);
  };
  const lidlStatus = (box, text, cls = '') => { box.innerHTML = ''; const p = document.createElement('p'); p.className = 'small muted lidl-st ' + cls; p.textContent = text; box.append(p); };
  const capFirst = (t) => t.charAt(0).toLocaleUpperCase('uk') + t.slice(1);
  /** Calls run(q) on a trailing space at once, else after a 1.2 s pause — from every keyboard path a phone can take. */
  const lidlTrigger = (el, tag, run, skip = () => false) => {
    let timer = 0; let seen = 0; let last = null;
    const go = (e) => {
      if (seen < 4) { seen += 1; clientLog({ kind: `${tag}_${e.type}`, code: e.inputType || '', status: e.isComposing ? 'composing' : '', count: el.value.length }); }
      if (e.type !== 'input' && el.value === last) return; // a key or a blur that changed nothing
      last = el.value;
      clearTimeout(timer);
      if (skip()) return;
      const q = () => el.value.replace(/\s+/g, ' ').trim();
      if (!e.isComposing && (/\s$/.test(el.value) || e.data === ' ')) run(q());
      else timer = setTimeout(() => run(q()), 1200);
    };
    ['input', 'compositionend', 'keyup'].forEach((t) => el.addEventListener(t, go));
  };
  const eurOf = (c) => (c / 100).toFixed(2).replace('.', ',') + ' €';

  // The Lidl shop (Підключення): a searchable list of names and addresses over the plain select, which stays the posted value.
  $$('select[data-store-picker]').forEach((sel) => {
    const plain = (s) => String(s || '').toLocaleLowerCase('pt').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const all = [...sel.options].filter((o) => o.value).map((o) => ({ value: o.value, name: o.dataset.name, where: o.dataset.where, key: plain(`${o.dataset.name} ${o.dataset.where}`) }));
    const town = (s) => plain(String(s.name).split(' - ')[0]);
    const whereOut = $('[data-store-where]');
    const wrap = document.createElement('div'); wrap.className = 'picker';
    const inp = document.createElement('input'); const list = document.createElement('ul');
    Object.assign(inp, { type: 'text', id: sel.id, autocomplete: 'off', placeholder: 'Місто або вулиця' });
    const lbId = `${sel.id}-lb`; sel.removeAttribute('id');
    for (const [k, v] of Object.entries({ role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': lbId, autocapitalize: 'off', spellcheck: 'false' })) inp.setAttribute(k, v);
    for (const a of ['aria-describedby', 'aria-invalid']) if (sel.hasAttribute(a)) inp.setAttribute(a, sel.getAttribute(a));
    Object.assign(list, { id: lbId, className: 'pk-list', hidden: true }); list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', 'Магазини Lidl');
    sel.hidden = true; sel.after(wrap); wrap.append(inp, list);
    let active = -1;
    const current = () => all.find((s) => s.value === sel.value);
    const show = () => { const c = current(); inp.value = c ? c.name : ''; if (whereOut) whereOut.textContent = c ? c.where : ''; };
    const close = () => { list.hidden = true; inp.setAttribute('aria-expanded', 'false'); inp.removeAttribute('aria-activedescendant'); active = -1; };
    const setActive = (k) => {
      const items = $$('[role=option]', list); if (!items.length) return;
      active = (k + items.length) % items.length;
      items.forEach((li, j) => li.setAttribute('aria-selected', j === active ? 'true' : 'false'));
      inp.setAttribute('aria-activedescendant', items[active].id); items[active].scrollIntoView({ block: 'nearest' });
    };
    const render = () => {
      const c = current(); const words = plain(inp.value).split(' ').filter(Boolean);
      // the shown name is not a search: opening offers every shop, the chosen one and its town first
      const untouched = !words.length || (c && inp.value === c.name);
      const rank = (s) => (c && s === c ? 0 : c && town(s) === town(c) ? 1 : 2);
      const shown = untouched ? [...all].sort((a, b) => rank(a) - rank(b)) : all.filter((s) => words.every((w) => s.key.includes(w)));
      list.textContent = ''; list.scrollTop = 0;
      shown.forEach((s, k) => {
        const li = document.createElement('li'); li.id = `${lbId}-o${k}`; li.dataset.value = s.value; li.setAttribute('role', 'option'); li.setAttribute('aria-selected', 'false');
        const n = document.createElement('span'); n.className = 'pk-n'; n.lang = 'pt';
        const b = document.createElement('strong'); b.textContent = s.name; const w = document.createElement('span'); w.textContent = s.where;
        n.append(b, w); li.append(n); list.append(li);
      });
      if (!shown.length) { const li = document.createElement('li'); li.className = 'pk-none'; li.setAttribute('role', 'presentation'); li.textContent = 'Нічого не знайдено. Спробуйте назву міста португальською, напр. Setúbal.'; list.append(li); }
      list.hidden = false; inp.setAttribute('aria-expanded', 'true'); inp.removeAttribute('aria-activedescendant'); active = -1;
    };
    const choose = (li) => { if (!li) return; sel.value = li.dataset.value; show(); close(); sel.dispatchEvent(new Event('change', { bubbles: true })); };
    inp.addEventListener('input', render);
    inp.addEventListener('click', () => { if (list.hidden) { inp.select(); render(); } });
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (list.hidden) render(); setActive(e.key === 'ArrowDown' ? active + 1 : active < 0 ? -1 : active - 1); }
      else if (e.key === 'Enter' && !list.hidden) { e.preventDefault(); choose($$('[role=option]', list)[Math.max(active, 0)]); }
      else if (e.key === 'Escape' && !list.hidden) { e.preventDefault(); show(); close(); }
    });
    list.addEventListener('pointerdown', (e) => e.preventDefault()); // keep focus in the input
    list.addEventListener('click', (e) => choose(e.target.closest('[role=option]')));
    inp.addEventListener('blur', () => { close(); show(); }); // unfinished typing never changes the shop
    show();
  });

  // Recipe ingredients: unlimited rows (add / remove without a reload) and a searchable product picker with photos.
  // Without JS the same buttons are form submits the server answers (rows kept, nothing saved), and each row is a plain select.
  const ings = $('[data-ings]');
  if (ings) {
    const form = ings.closest('form'); const tpl = $('#ing-tpl'); const live = $('[data-live]', form);
    // the order form's «Продукти не за рецептом» is the same list: it may be empty, and its buttons need this script
    const QTY = 'input[name=qty], input[data-qty]'; const emptyOk = ings.hasAttribute('data-empty-ok'); const max = Number(ings.getAttribute('data-max')) || Infinity;
    $$('[data-js-only]', form).forEach((el) => { el.hidden = false; });
    const roomSync = () => { const b = $('[data-add-row]', form); if (b) b.disabled = $$('[data-ing]', ings).length >= max; };
    const say = (t) => { if (live) { live.textContent = ''; setTimeout(() => { live.textContent = t; }, 50); } };
    let seq = $$('[data-ing]', ings).length + 1000;
    const norm = (s) => String(s || '').toLocaleLowerCase('uk').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
    const thumb = (photo, name) => {
      if (photo && photo.startsWith('/media/')) { const i = document.createElement('img'); i.className = 'thumb prod'; i.src = photo.startsWith('/media/products/') ? `${photo}?small` : photo; i.alt = ''; i.loading = 'lazy'; return i; }
      const s = document.createElement('span'); s.className = 'thumb ini'; s.setAttribute('aria-hidden', 'true'); s.textContent = String(name || '').slice(0, 2).toUpperCase(); return s;
    };
    const renumber = () => $$('[data-ing]', ings).forEach((row, k) => {
      const n = k + 1;
      $$('label[data-n]', row).forEach((l) => { l.textContent = `${l.getAttribute('data-n')} ${n}`; });
      const rm = $('[data-remove-row]', row); if (rm) { rm.setAttribute('aria-label', `Прибрати рядок ${n}`); rm.value = String(k); }
    });
    let pending = null; // the row whose picker asked for a new product
    const newPanel = $('#f-new');

    const enhance = (sel) => {
      if (sel.dataset.enhanced) return; sel.dataset.enhanced = '1';
      const row = sel.closest('[data-ing]');
      const id = sel.id; const lbId = `${id}-lb`;
      const wrap = document.createElement('div'); wrap.className = 'picker';
      const inp = document.createElement('input');
      Object.assign(inp, { type: 'text', id: `${id}-cb`, autocomplete: 'off', placeholder: 'Почніть вводити назву' });
      inp.setAttribute('role', 'combobox'); inp.setAttribute('aria-autocomplete', 'list'); inp.setAttribute('aria-expanded', 'false');
      inp.setAttribute('aria-controls', lbId); inp.setAttribute('autocapitalize', 'off'); inp.setAttribute('spellcheck', 'false');
      const lab = $(`label[for="${id}"]`, row); if (lab) lab.htmlFor = inp.id;
      const list = document.createElement('ul'); list.id = lbId; list.className = 'pk-list'; list.setAttribute('role', 'listbox'); list.setAttribute('aria-label', 'Продукти'); list.hidden = true;
      let face = thumb('', '');
      face.classList.add('pk-face');
      sel.hidden = true; sel.tabIndex = -1; sel.setAttribute('aria-hidden', 'true');
      sel.after(wrap); wrap.append(face, inp, list);
      const unitOut = $('[data-unit-out]', row); const qty = $(QTY, row);
      const opt = () => sel.options[sel.selectedIndex];
      const showChosen = () => {
        const o = opt(); const has = o && o.value;
        inp.value = has ? o.dataset.name : '';
        const f = thumb(has ? o.dataset.photo : '', has ? o.dataset.name : ''); f.classList.add('pk-face'); face.replaceWith(f); face = f;
        wrap.classList.toggle('chosen', !!has);
        if (unitOut) {
          // the unit is a select on the row: it follows the chosen product
          const u = has ? o.dataset.unitDefault || o.dataset.unit || 'g' : 'g';
          // only when the product itself changed: the picker re-shows its choice on blur and must not undo a unit picked here
          const pid = has ? o.value : '';
          if (unitOut.tagName === 'SELECT') { if (unitOut.dataset.for !== pid) { unitOut.dataset.for = pid; unitOut.value = u; const uo = row.querySelector('[data-unit-orig]'); if (uo) uo.value = has ? o.dataset.unit || '' : ''; unitOut.dispatchEvent(new Event('change', { bubbles: true })); } }
          else unitOut.textContent = has ? ({ g: 'г', ml: 'мл', pcs: 'шт' })[o.dataset.unit] || '' : ''; // text only: the unit the amount is stored in, never the offered one
        }
      };
      showChosen();
      let active = -1; let shown = [];
      // Lidl Plus catalog by the typed Ukrainian/Russian name (owner 2026-12-14: «какого хуя в рецепте нет такого?»):
      // a trailing space or a 1.2 s pause searches; picking one creates the product with its photo, pack and price
      let lidl = { q: '', state: '', items: [], pt: '' }; let lidlCtl = null;
      const lidlSearch = async (q) => {
        if (q.length < 2 || (lidl.q === q && lidl.state !== 'err')) return;
        if (lidlCtl) lidlCtl.abort(); lidlCtl = new AbortController();
        lidl = { q, state: 'busy', items: [], pt: '' }; if (!list.hidden) render();
        let d; try { d = await lidlFetch(q, lidlCtl.signal); } catch { return; }
        lidl = d.error ? { q, state: d.error === 'not_connected' ? 'off' : 'err', items: [], pt: '' } : { q, state: 'ok', items: d.items, pt: d.pt };
        if (document.activeElement === inp && inp.value.replace(/\s+/g, ' ').trim() === q) render();
      };
      const close = () => { list.hidden = true; inp.setAttribute('aria-expanded', 'false'); inp.removeAttribute('aria-activedescendant'); active = -1; };
      const setActive = (k) => {
        const items = $$('[role=option]', list); if (!items.length) return;
        active = (k + items.length) % items.length;
        items.forEach((li, j) => li.setAttribute('aria-selected', j === active ? 'true' : 'false'));
        inp.setAttribute('aria-activedescendant', items[active].id);
        items[active].scrollIntoView({ block: 'nearest' });
      };
      const render = () => {
        const q = norm(inp.value);
        const all = [...sel.options].filter((o) => o.value);
        shown = q ? all.filter((o) => norm(o.dataset.name).includes(q) || norm(o.dataset.pt).includes(q)) : all;
        shown = shown.slice(0, 60);
        list.textContent = '';
        shown.forEach((o, k) => {
          const li = document.createElement('li'); li.setAttribute('role', 'option'); li.id = `${lbId}-o${k}`; li.dataset.value = o.value; li.setAttribute('aria-selected', 'false');
          const n = document.createElement('span'); n.className = 'pk-n';
          const b = document.createElement('strong'); b.textContent = o.dataset.name; n.append(b);
          const sub = document.createElement('span'); sub.lang = 'pt'; sub.textContent = [o.dataset.pt, ({ g: 'г', ml: 'мл', pcs: 'шт' })[o.dataset.unit]].filter(Boolean).join(' · '); n.append(sub);
          li.append(thumb(o.dataset.photo, o.dataset.name), n); list.append(li);
        });
        const typed = inp.value.replace(/\s+/g, ' ').trim();
        if (!shown.length) { const none = document.createElement('li'); none.className = 'pk-none'; none.setAttribute('role', 'presentation'); none.textContent = 'Нічого не знайдено'; list.append(none); }
        if (typed && !all.some((o) => norm(o.dataset.name) === q)) {
          const li = document.createElement('li'); li.setAttribute('role', 'option'); li.id = `${lbId}-new`; li.dataset.new = typed; li.className = 'pk-new'; li.setAttribute('aria-selected', 'false');
          const ic = document.createElement('span'); ic.className = 'ico'; ic.setAttribute('aria-hidden', 'true'); ic.textContent = '+';
          const t = document.createElement('span'); t.textContent = `Новий продукт «${typed}»`;
          li.append(ic, t); list.append(li);
        }
        if (typed.length >= 2 && lidl.q === typed && lidl.state) {
          const h = document.createElement('li'); h.setAttribute('role', 'presentation'); h.className = 'pk-head';
          h.textContent = { busy: 'Шукаю в Lidl…', off: 'Lidl Plus не підключено', err: 'Пошук у Lidl не вдався', ok: lidl.items.length ? `У Lidl: «${lidl.pt}»` : `У Lidl за «${lidl.pt}» нічого` }[lidl.state];
          list.append(h);
          lidl.items.forEach((it, k) => {
            const li = document.createElement('li'); li.setAttribute('role', 'option'); li.id = `${lbId}-l${k}`; li.dataset.plus = String(k); li.className = 'pk-lidl'; li.setAttribute('aria-selected', 'false');
            const pic = document.createElement('span'); pic.className = 'thumb pk-pic';
            const im = document.createElement('img'); im.alt = '';
            im.addEventListener('load', () => im.classList.add('ok'));
            im.addEventListener('error', () => { pic.classList.add('none'); pic.textContent = 'Lidl'; });
            im.src = it.img; pic.append(im);
            const n = document.createElement('span'); n.className = 'pk-n';
            const b = document.createElement('strong'); b.lang = 'pt'; b.textContent = it.title; n.append(b);
            const sub = document.createElement('span'); sub.textContent = [it.pack, it.priceCents != null ? eurOf(it.priceCents) : ''].filter(Boolean).join(' · '); n.append(sub);
            li.append(pic, n); list.append(li);
          });
        }
        list.hidden = false; inp.setAttribute('aria-expanded', 'true'); active = -1; inp.removeAttribute('aria-activedescendant');
      };
      const choose = (li) => {
        if (!li) return;
        if (li.dataset.new !== undefined) { close(); plusFields = null; openNew(row, li.dataset.new); return; }
        if (li.dataset.plus !== undefined) { const it = lidl.items[Number(li.dataset.plus)]; const nm = inp.value.replace(/\s+/g, ' ').trim(); close(); if (it) fromLidl(row, capFirst(nm), it); return; }
        sel.value = li.dataset.value; showChosen(); close();
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        if (qty) qty.focus();
      };
      inp.addEventListener('input', render);
      lidlTrigger(inp, 'pick', (q) => {
        const o = opt();
        if (document.activeElement !== inp || (o && o.value && o.dataset.name === inp.value)) return; // a product was picked during the pause: the list must not open again over the row
        if (list.hidden) render(); lidlSearch(q);
      });
      inp.addEventListener('click', () => { if (list.hidden) render(); });
      inp.addEventListener('keydown', (e) => {
        const items = () => $$('[role=option]', list);
        if (e.key === 'ArrowDown') { e.preventDefault(); if (list.hidden) { render(); if (!e.altKey) setActive(0); } else setActive(active + 1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); if (list.hidden) render(); setActive(active < 0 ? -1 : active - 1); }
        else if (e.key === 'Enter') { if (!list.hidden) { e.preventDefault(); choose(items()[active >= 0 ? active : 0]); } else e.preventDefault(); }
        else if (e.key === 'Escape') { if (!list.hidden) { e.preventDefault(); close(); } }
        else if (e.key === 'Tab') close();
      });
      list.addEventListener('pointerdown', (e) => e.preventDefault()); // keep focus in the input
      list.addEventListener('click', (e) => { const li = e.target.closest('[role=option]'); if (li) choose(li); });
      inp.addEventListener('blur', () => {
        setTimeout(() => {
          if (document.activeElement === inp) return;
          close();
          if (!inp.value.trim()) { if (sel.value) { sel.value = ''; sel.dispatchEvent(new Event('change', { bubbles: true })); } }
          showChosen();
        }, 120);
      });
      sel._picker = { showChosen, focus: () => inp.focus() };
    };

    // a new product: open the panel prefilled; «Створити продукт» posts it (same validation as the product page) and the row picks it
    const openNew = (row, text) => {
      pending = row;
      if (!newPanel) return;
      newPanel.hidden = false; newPanel.open = true;
      const nm = $('#f-new_name'); if (nm) { nm.value = text; grow(nm); }
      const u = $('input[name=new_unit]:checked', newPanel) || $('input[name=new_unit]', newPanel); if (u) u.focus();
      newPanel.scrollIntoView({ block: 'nearest' });
    };
    let plusFields = null; // a Lidl product waiting in the new-product panel (its pack could not be read)
    if (newPanel) newPanel.addEventListener('toggle', () => { if (!newPanel.open) { plusFields = null; if (emptyOk) newPanel.hidden = true; } }); // review 094453 F1
    const plusBody = (it, q = '') => ({ plus_id: it.id, plus_title: it.title, plus_image: it.image, plus_pack: it.pack || '', plus_q: q }); // plus_q: review 101720 F2
    const fromLidl = async (row, name, it) => {
      const pk = packOf(it.pack);
      const price = it.priceCents != null ? (it.priceCents / 100).toFixed(2).replace('.', ',') : '';
      if (!pk || !name) {
        openNew(row, name || it.title); plusFields = plusBody(it, name);
        const pr = $('[name=new_price]', newPanel); if (pr && price) pr.value = price;
        return;
      }
      say(`Створюю «${name}»…`);
      try {
        const body = new URLSearchParams({ name, unit: pk.unit, pack: String(Math.round(pk.qty * 100) / 100).replace('.', ','), price, ...plusBody(it, name) });
        const r = await fetch('/products/quick', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) { openNew(row, name); plusFields = plusBody(it, name); if (errBox && j.errors && j.errors[0]) { errBox.textContent = j.errors[0].message; errBox.hidden = false; } return; }
        picked(row, j);
      } catch { say('Немає звʼязку — спробуйте ще раз'); }
    };
    const picked = (row0, j) => {
      addOption(j);
      const row = row0 && row0.isConnected ? row0 : $$('[data-ing]', ings).find((x) => !$('select', x).value) || addRow(false);
      const sel = $('select[data-picker]', row); sel.value = String(j.id); if (sel._picker) sel._picker.showChosen();
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      say(j.existed ? `Продукт «${j.name}» уже є — його обрано` : `Продукт «${j.name}» додано`);
      const q = $(QTY, row); if (q) q.focus();
    };
    const addOption = (p) => {
      const mk = () => { const o = document.createElement('option'); o.value = String(p.id); o.textContent = `${p.name} (${p.unitLabel})`; Object.assign(o.dataset, { name: p.name, unit: p.unit, pt: p.pt || '', photo: p.photo || '' }); return o; };
      $$('select[data-picker]', form).forEach((s) => { if (![...s.options].some((o) => o.value === String(p.id))) s.append(mk()); });
      if (tpl) { const s = tpl.content.querySelector('select'); if (s && ![...s.options].some((o) => o.value === String(p.id))) s.append(mk()); }
    };
    const errBox = newPanel && $('[data-newprod-err]', newPanel);
    const createBtn = $('[data-new-product]', form);
    if (createBtn) createBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      const f = (n) => { const el = $(`[name=${n}]${n === 'new_unit' ? ':checked' : ''}`, newPanel); return el ? el.value : ''; };
      const body = new URLSearchParams({ name: f('new_name'), unit: f('new_unit'), pack: f('new_pack'), price: f('new_price'), ...(plusFields || {}) });
      $$('[aria-invalid]', newPanel).forEach((x) => x.removeAttribute('aria-invalid'));
      if (errBox) errBox.hidden = true;
      createBtn.disabled = true;
      try {
        const r = await fetch('/products/quick', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) {
          const er = (j.errors && j.errors[0]) || { field: 'name', message: 'Не вдалося створити продукт — спробуйте ще раз' };
          if (errBox) { errBox.textContent = er.message; errBox.hidden = false; }
          const el = $(`[name=new_${er.field}]`, newPanel); if (el) { el.setAttribute('aria-invalid', 'true'); el.focus(); }
          return;
        }
        ['new_name', 'new_pack', 'new_price'].forEach((n) => { const el = $(`[name=${n}]`, newPanel); if (el) el.value = ''; });
        newPanel.open = false; plusFields = null;
        const row = pending; pending = null;
        picked(row, j);
      } catch { if (errBox) { errBox.textContent = 'Немає звʼязку — спробуйте ще раз'; errBox.hidden = false; } }
      finally { createBtn.disabled = false; }
    });

    const addRow = (focus = true) => {
      const html = tpl.innerHTML.split('__I__').join(String(seq++)).split('__N__').join('');
      const box = document.createElement('ol'); box.innerHTML = html;
      const row = box.firstElementChild; ings.append(row);
      const sel = $('select[data-picker]', row); enhance(sel); renumber(); roomSync(); initGrow(row);
      if (focus && sel._picker) sel._picker.focus();
      return row;
    };
    $$('select[data-picker]', ings).forEach(enhance); roomSync();
    const af = $('select[data-picker][autofocus]', ings); if (af && af._picker) af._picker.focus();
    form.addEventListener('click', (e) => {
      const add = e.target.closest('[data-add-row]');
      if (add) { e.preventDefault(); addRow(); say('Рядок додано'); return; }
      const rm = e.target.closest('[data-remove-row]');
      if (rm) {
        e.preventDefault();
        const row = rm.closest('[data-ing]'); const rows = $$('[data-ing]', ings); const k = rows.indexOf(row);
        if (rows.length > 1 || emptyOk) row.remove();
        else { const s = $('select', row); s.value = ''; if (s._picker) s._picker.showChosen(); $(QTY, row).value = ''; const r = $('input[name=raw]', row); if (r) r.value = ''; }
        renumber(); roomSync(); say('Рядок прибрано');
        if (emptyOk) ings.dispatchEvent(new Event('change', { bubbles: true })); // the live price follows
        const next = $$('[data-ing]', ings)[Math.min(k, $$('[data-ing]', ings).length - 1)];
        const s2 = next && $('select', next); if (s2 && s2._picker) s2._picker.focus(); else { const b = $('[data-add-row]', form); if (b) b.focus(); }
      }
    });
  }

  // Recipe videos in the form: add and remove link fields without a reload (without JS the same buttons are form submits).
  const vids = $('[data-videos]');
  if (vids) {
    const form = vids.closest('form'); const tpl = $('#video-tpl'); const status = $('[data-live]', form);
    const full = $('[data-videos-err]', form); const max = Number(vids.dataset.max);
    const say = (t) => { if (status) { status.textContent = ''; setTimeout(() => { status.textContent = t; }, 50); } };
    const all = () => $$('[data-vid]', vids);
    let seq = all().length + 1000;
    const renumber = () => all().forEach((row, k) => {
      $('label', row).textContent = `Посилання на відео ${k + 1}`;
      const rm = $('[data-remove-video]', row); rm.value = String(k); rm.setAttribute('aria-label', `Прибрати відео ${k + 1}`);
    });
    form.addEventListener('click', (e) => {
      if (e.target.closest('[data-add-video]')) {
        e.preventDefault();
        full.hidden = all().length < max;
        if (!full.hidden) return;
        const box = document.createElement('ol'); box.innerHTML = tpl.innerHTML.split('__I__').join(String(seq++));
        const row = box.firstElementChild; vids.append(row); renumber();
        $('input', row).focus(); say('Поле для відео додано');
        return;
      }
      const rm = e.target.closest('[data-remove-video]');
      if (!rm) return;
      e.preventDefault();
      const row = rm.closest('[data-vid]'); const k = all().indexOf(row);
      if (all().length > 1) row.remove();
      else {
        const f = $('input', row); f.value = ''; f.removeAttribute('aria-invalid'); f.removeAttribute('aria-describedby');
        const er = $('.err', row); if (er) er.remove();
      }
      full.hidden = true; renumber(); say('Відео прибрано');
      // the next «×», not the field: no keyboard jumps up on a phone
      $('[data-remove-video]', all()[Math.min(k, all().length - 1)]).focus();
    });
  }

  // «Згенерувати відповідь» / «Тепліше» / «Коротше» take a few seconds: say so under the buttons (owner 2026-12-14: «нет никакого лоадера»)
  const composer = $('#composer');
  if (composer) composer.addEventListener('submit', (e) => {
    const b = e.submitter;
    if (!b || !/\/draft$/.test(b.getAttribute('formaction') || '')) return;
    setTimeout(() => {
      if (e.defaultPrevented) return;
      document.documentElement.dataset.navigating = '1';
      // the form is already on its way: the other tone buttons are off for real, not only greyed (review F2)
      composer.querySelectorAll('.tones .btn').forEach((x) => { if (x !== b) { x.setAttribute('aria-disabled', 'true'); x.disabled = true; } });
      composer.classList.add('generating');
      if (!composer.querySelector('.genstatus')) {
        const st = document.createElement('p'); st.className = 'genstatus'; st.setAttribute('role', 'status');
        st.textContent = b.value === 'warmer' ? 'ШІ робить відповідь теплішою…' : b.value === 'shorter' ? 'ШІ скорочує відповідь…' : 'ШІ пише відповідь…';
        composer.querySelector('.tones').after(st);
      }
    }, 0);
  });
  // back from the browser cache (bfcache): the page is live again
  addEventListener('pageshow', (ev) => { if (!ev.persisted) return; delete document.documentElement.dataset.navigating; $$('.genstatus').forEach((x) => x.remove()); $$('#composer .tones .btn').forEach((x) => { x.removeAttribute('aria-disabled'); x.disabled = false; x.classList.remove('is-busy'); x.removeAttribute('aria-busy'); }); $('#composer')?.classList.remove('generating'); if ($('#composer')) delete $('#composer').dataset.sending; });

  // The draft's Ukrainian under the reply field: stale after an edit, «Оновити переклад» asks the server again.
  const uk = $('[data-uk-for]');
  const ukField = $('#f-text');
  if (uk && ukField) {
    let base = uk.dataset.ukFor || '';
    const note = uk.querySelector('.uk-stale');
    const sync = () => { const stale = ukField.value.trim() !== base.trim(); uk.classList.toggle('stale', stale); if (note) note.hidden = !stale; };
    ukField.addEventListener('input', sync);
    const go = uk.querySelector('[data-action="retranslate"]');
    if (go) go.addEventListener('click', async () => {
      go.disabled = true; const was = go.textContent; go.textContent = 'Перекладаю…';
      try {
        // the translation belongs to the text as sent: typing on meanwhile leaves it marked stale (review F1)
        const sent = ukField.value;
        const r = await fetch(uk.dataset.ukUrl, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ text: sent }) });
        const j = await r.json();
        if (r.ok && typeof j.uk === 'string') { uk.querySelector('[data-uk-text]').textContent = j.uk; base = sent; sync(); }
        else go.textContent = 'Не вдалося — ще раз';
      } catch { go.textContent = 'Не вдалося — ще раз'; }
      finally { go.disabled = false; if (go.textContent === 'Перекладаю…') go.textContent = was; }
    });
  }

  // A cake already chosen (an order from a chat, an edit) is scrolled into the middle of its row, not left off-screen
  // (owner 2026-12-14). Only the row scrolls, never the page.
  $$('.cakepick').forEach((row) => {
    const on = row.querySelector('input[type=radio]:checked');
    const card = on && on.closest('.cakeopt');
    if (!card) return;
    const r = row.getBoundingClientRect(); const c = card.getBoundingClientRect();
    row.scrollLeft += c.left - r.left - (r.width - c.width) / 2;
  });

  // Push notifications: explicit button only.
  const pb = $('[data-push-enable]');
  const ps = $('[data-push-state]');
  const b64 = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const r = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...r].map((c) => c.charCodeAt(0))); };
  if (pb) {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) { pb.disabled = true; const how = $('#install-iphone'); if (how) how.open = true; if (ps) ps.textContent = 'Цей браузер не підтримує сповіщення. На iPhone спершу встановіть CRM — кроки нижче.'; }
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
    ev.preventDefault(); leaving = true;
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
  // A recipe's videos need the internet: offline a line of text stands in place of a player that has not loaded (the browser
  // would show a broken frame). One already loaded is left alone, it may be playing from its buffer.
  const loaded = (f) => { try { return f.contentDocument === null; } catch { return true; } };
  const videosOff = (start) => {
    if (!navigator.onLine) {
      $$('.video iframe').forEach((f) => {
        if (!start && loaded(f)) return;
        const p = document.createElement('p'); p.className = 'video-off'; p.textContent = 'Відео можна дивитися лише з інтернетом.';
        p._frame = f; f.replaceWith(p);
      });
    } else $$('.video-off').forEach((p) => p.replaceWith(p._frame));
  };
  addEventListener('online', off); addEventListener('offline', off); off();
  addEventListener('online', () => videosOff()); addEventListener('offline', () => videosOff()); videosOff(true);

  // ---------- product photo zoom (owner 2026-12-13: «При наведении на картинку показывай ее крупно в лайтбоксике»)
  // A mouse: hovering a photo shows it big next to it. Any pointer: clicking or tapping a photo opens a lightbox
  // (<dialog closedby="any">: backdrop tap, Esc or «Закрити»; the click fallback below covers Safari without closedby).
  let zoomDlg = null;
  const zoomDialog = () => {
    if (zoomDlg) return zoomDlg;
    zoomDlg = document.createElement('dialog');
    zoomDlg.className = 'zoom'; zoomDlg.setAttribute('closedby', 'any');
    zoomDlg.innerHTML = '<figure><img alt=""><figcaption></figcaption></figure><button type="button" class="zoom-x" aria-label="Закрити">×</button>';
    zoomDlg.querySelector('.zoom-x').addEventListener('click', () => zoomDlg.close());
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      zoomDlg.addEventListener('click', (e) => {
        if (e.target !== zoomDlg) return;
        const r = zoomDlg.getBoundingClientRect();
        if (r.top <= e.clientY && e.clientY <= r.bottom && r.left <= e.clientX && e.clientX <= r.right) return;
        zoomDlg.close();
      });
    }
    zoomDlg.addEventListener('click', (e) => { if (e.target.closest('figure')) zoomDlg.close(); });
    document.body.append(zoomDlg);
    return zoomDlg;
  };
  /** A list shows a small copy (`?small`): it stands in at once, and the full picture takes its place when it is here. */
  const showFull = (big, img) => {
    const from = img.currentSrc || img.src; const full = from.replace(/\?small$/, ''); big.src = from; big.dataset.full = full; if (full === from) return;
    const i = new Image(); i.onload = () => { if (big.dataset.full === full) big.src = full; }; i.src = full;
  };
  document.addEventListener('click', (e) => {
    const img = e.target.closest && e.target.closest('img[data-zoom]');
    if (!img) return;
    e.preventDefault(); e.stopPropagation(); hidePeek();
    const d = zoomDialog();
    showFull(d.querySelector('img'), img);
    d.querySelector('figcaption').textContent = img.dataset.zoom || '';
    d.setAttribute('aria-label', img.dataset.zoom || 'Фото');
    d.showModal();
  }, true);
  let peek = null, peekTimer = 0;
  const hidePeek = () => { clearTimeout(peekTimer); if (peek) peek.hidden = true; };
  if (matchMedia('(hover: hover) and (pointer: fine)').matches) {
    document.addEventListener('pointerover', (e) => {
      const img = e.target.closest && e.target.closest('img[data-zoom]');
      if (!img || img.classList.contains('lg')) return;
      clearTimeout(peekTimer);
      peekTimer = setTimeout(() => {
        if (!peek) { peek = document.createElement('div'); peek.className = 'zoom-peek'; peek.setAttribute('aria-hidden', 'true'); peek.innerHTML = '<img alt="">'; document.body.append(peek); }
        showFull(peek.querySelector('img'), img);
        peek.hidden = false;
        const r = img.getBoundingClientRect(), W = 300, gap = 12;
        const left = r.right + gap + W <= innerWidth - 8 ? r.right + gap : Math.max(8, r.left - gap - W);
        const top = Math.min(Math.max(8, r.top + r.height / 2 - W / 2), innerHeight - W - 8);
        peek.style.left = left + 'px'; peek.style.top = top + 'px';
      }, 180);
    });
    document.addEventListener('pointerout', (e) => { if (e.target.closest && e.target.closest('img[data-zoom]')) hidePeek(); });
    addEventListener('scroll', hidePeek, { passive: true });
  }

  // ---------- «Новий продукт»: Lidl search by the typed name (owner 2026-12-13: «пишет название… ставит пробел… вываливается список»)
  // ---------- «Ціни продуктів»: the search field filters the list as you type; a space (or a pause) also searches Lidl,
  // and a picked Lidl product is created at once and opened (owner 2026-12-14 Desktop/3.png: «нигде блядь оно не работает!»)
  const listQ = $('[data-lidl-list]');
  const listBox = $('[data-lidl-list-find]');
  if (listQ && listBox) {
    const norm = (t) => String(t || '').toLocaleLowerCase('uk').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
    const rows = $$('.list > .pickrow');
    // nothing of yours matches: the empty list frame and the «Вибрати всі» bar go, one line says so (owner 2026-12-14: «что это за пустой блок?»)
    const listForm = rows[0] && rows[0].closest('form');
    const none = document.createElement('p'); none.className = 'small muted mine-none'; none.hidden = true;
    if (listForm) listForm.before(none);
    const filter = () => {
      const q = norm(listQ.value);
      let shown = 0;
      rows.forEach((r) => { r.hidden = !!q && !norm(r.textContent).includes(q); if (!r.hidden) shown++; });
      if (listForm) { listForm.hidden = shown === 0; none.hidden = shown > 0; none.textContent = `Серед ваших продуктів «${listQ.value.trim()}» немає`; }
    };
    listQ.addEventListener('input', filter);
    let ctl = null; let lastQ = '';
    const create = async (it, btn) => {
      const name = capFirst(lastQ);
      const pk = packOf(it.pack);
      if (!pk) { location.href = '/prices/new?name=' + encodeURIComponent(name); return; }
      btn.disabled = true; btn.classList.add('busy');
      try {
        const body = new URLSearchParams({ name, unit: pk.unit, pack: String(Math.round(pk.qty * 100) / 100).replace('.', ','), price: it.priceCents != null ? (it.priceCents / 100).toFixed(2).replace('.', ',') : '',
          plus_id: it.id, plus_title: it.title, plus_image: it.image, plus_pack: it.pack || '', plus_q: lastQ });
        const r = await fetch('/products/quick', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) { lidlStatus(listBox, (j.errors && j.errors[0] && j.errors[0].message) || 'Не вдалося створити продукт — спробуйте ще раз', 'err'); return; }
        location.href = `/prices/${j.id}?t=${j.existed ? 'saved' : 'added'}`;
      } catch { lidlStatus(listBox, 'Немає звʼязку — спробуйте ще раз', 'err'); }
      finally { btn.disabled = false; btn.classList.remove('busy'); }
    };
    const search = async (q) => {
      if (q.length < 2) { lastQ = ''; listBox.innerHTML = ''; return; }
      if (q === lastQ) return;
      lastQ = q;
      if (ctl) ctl.abort(); ctl = new AbortController();
      lidlStatus(listBox, 'Шукаю в Lidl…');
      let d; try { d = await lidlFetch(q, ctl.signal); } catch { return; }
      if (d.error === 'not_connected') return lidlStatus(listBox, 'Lidl Plus не підключено — пошук товарів недоступний.');
      if (d.error) { lastQ = ''; return lidlStatus(listBox, 'Пошук у Lidl не вдався — спробуйте ще раз.', 'err'); }
      lidlTiles(listBox, d, create, (pt) => `У Lidl: «${pt}» — натисніть товар, щоб додати його`);
    };
    lidlTrigger(listQ, 'list', search);
  }

  const lidlName = $('[data-lidl-search]');
  const lidlBox = $('[data-lidl-find]');
  if (lidlName && lidlBox) {
    const form = lidlName.form;
    const hid = (n) => form.querySelector(`input[type=hidden][name="${n}"]`);
    let ctl = null, lastQ = ''; let told = '';
    // the picked product's price and what stood there before it, for settlePrice; `it` = the picked product
    let picked = null; let stood = null;
    const listed = !!lidlBox.dataset.listed; // a listed product: recipes count in its unit, so a pick never changes it
    const eur = eurOf;
    const set = (id, v) => { const el = document.getElementById(id); if (el && v != null) { setValue(el, v); el.dispatchEvent(new Event('change', { bubbles: true })); } };
    const clearPick = () => { ['plus_id', 'plus_title', 'plus_image', 'plus_pack', 'plus_q'].forEach((n) => { hid(n).value = ''; }); };
    const clearWeb = () => { ['web_pick', 'web_pt'].forEach((n) => { if (hid(n)) hid(n).value = ''; }); const c = $('[data-web-card]'); if (c) c.innerHTML = ''; };
    const status = (text, cls = '') => lidlStatus(lidlBox, text, cls);
    const showChosen = (it) => {
      lidlBox.innerHTML = '';
      const card = document.createElement('div'); card.className = 'lidl-chosen';
      card.innerHTML = '<img alt=""><span class="grow"><strong lang="pt"></strong><span class="small muted"></span></span><button type="button" class="btn sm ghost">Інший</button>';
      card.querySelector('img').src = it.img; card.querySelector('img').dataset.zoom = it.title;
      card.querySelector('strong').textContent = it.title;
      card.querySelector('.muted').textContent = 'Lidl · ' + [it.pack, it.priceCents != null ? eur(it.priceCents) : ''].filter(Boolean).join(' · ') + ' — фото й португальська назва додадуться';
      card.querySelector('button').addEventListener('click', () => { clearPick(); search(true); });
      lidlBox.append(card);
    };
    const fillIds = (it) => { hid('plus_id').value = it.id; hid('plus_q').value = lastQ; hid('plus_title').value = it.title; hid('plus_image').value = it.image; hid('plus_pack').value = it.pack || ''; };
    const at = (n) => form.elements.namedItem(n); const AMOUNT = ['unit', 'pack', 'price'];
    const pick = (it) => {
      clearWeb(); fillIds(it); const shopNow = at('store').value === '+' ? at('store_new').value.trim() : at('store').value;
      const read = packOf(it.pack); const own = at('unit').value; const wet = listed && !!read && read.unit !== own && read.unit !== 'pcs' && own !== 'pcs'; // 1 ml = 1 g, as on the server (sameMeasure)
      const odd = listed && !wet && (!read || read.unit !== own); const pk = odd ? null : wet ? { unit: own, qty: read.qty } : read; const now = Object.fromEntries(AMOUNT.map((n) => [n, at(n).value])); const was = picked; picked = null; told = '';
      // what stood there before the first card: it comes back when Lidl's price goes. A second pick: the first one's price and pack go first
      const untouched = listed && was && shopNow === 'Lidl' && AMOUNT.every((n) => now[n] === was.left[n]); // a pick that gave no price
      if (!was || !(was.gone || untouched || (was.net.price && now.price === was.net.price))) stood = { ...now, store: shopNow };
      else { set('f-price', stood.price); ['unit', 'pack'].forEach((n) => { if (now[n] === was.net[n]) set(`f-${n}`, stood[n]); }); }
      const net = {}; const price = it.priceCents != null && !odd ? (it.priceCents / 100).toFixed(2).replace('.', ',') : '';
      // a listed product's price belongs to the shop it was saved with, not to the shop of an earlier pick
      if (listed && !price && stood.store.toLowerCase() !== 'lidl') set('f-price', '');
      // no price in Lidl and hers is there: it stays with the pack she typed it for
      if (pk && (price || !at('price').value.trim() || !at('pack').value.trim())) { net.unit = pk.unit; net.pack = String(Math.round(pk.qty * 100) / 100).replace('.', ','); set('f-unit', net.unit); set('f-pack', net.pack); }
      set('f-store', 'Lidl'); if (price) { net.price = price; set('f-price', price); }
      const b = stood; picked = { it, net, gone: '', sources: [
        ...(price ? [{ kind: 'card', shops: ['lidl'], unit: pk ? net.unit : '', pack: pk ? net.pack : '', price, say: '', other: `ціна там ${price} € лише за ${it.pack}, тому ціну не вписано.` }] : []),
        ...(b.price ? [{ kind: 'before', shops: listed && b.store ? [b.store.toLowerCase()] : null, unit: b.unit, pack: b.pack, price: b.price, say: `тому повернуто вашу ціну: ${b.price} €.`, other: `ваша ціна ${b.price} € була за іншу упаковку, тому її не вписано.` }] : []),
      ] };
      lidlName.value = lidlName.value.trim() || lastQ;
      showChosen(it); picked.left = Object.fromEntries(AMOUNT.map((n) => [n, at(n).value]));
      if (wet && net.pack) { const p = document.createElement('p'); p.className = 'small'; p.dataset.lidlNote = ''; p.textContent = 'Перераховано: 1 мл = 1 г.'; lidlBox.append(p); }
      if (odd) { const p = document.createElement('p'); p.className = 'small'; p.dataset.lidlNote = ''; p.textContent = read ? `У Lidl упаковка ${it.pack}, а в рецептах цей продукт рахується ${{ g: 'у грамах', ml: 'у мілілітрах', pcs: 'у штуках' }[own]}. Впишіть упаковку й ціну самі.` : 'Lidl не каже розмір упаковки. Впишіть упаковку й ціну самі.'; lidlBox.append(p); }
    };
    // the same for the Lidl search of a new product (settlePrice): the price stands only with its own shop and pack, unless she typed it
    form.addEventListener('input', (e) => { if (picked && e.target.name === 'price' && e.isTrusted) { picked.gone = ''; delete picked.net.price; } });
    const follow = (e) => {
      const n = e.target.name; const typed = e.type === 'input' && ['unit', 'pack'].includes(n) && e.isTrusted;
      if (!picked || !(typed || n === 'store_new' || (n === 'store' && e.type === 'change'))) return;
      const shop = (at('store').value === '+' ? at('store_new').value : at('store').value).trim(); if (!shop) return;
      const r = settlePrice({ unit: at('unit').value, pack: at('pack').value, price: at('price').value, store: shop }, picked.net, picked.gone, picked.sources, typed);
      if (r.from === 'hers') { if (told && lidlBox.textContent === told) lidlBox.innerHTML = ''; told = ''; return; } // the line named the shop picked before
      AMOUNT.forEach((x) => { if (at(x).value !== r.v[x]) set(`f-${x}`, r.v[x]); }); picked.net = r.net; picked.gone = r.gone;
      if (shop.toLowerCase() !== 'lidl') { clearPick(); lidlStatus(lidlBox, r.line); told = r.line; return; }
      // at Lidl the picked product stays, with the line below it while its price is for another pack
      if (!hid('plus_id').value && told) { fillIds(picked.it); showChosen(picked.it); } told = '';
      let p = $('[data-lidl-note]', lidlBox); if (r.from === 'card') { if (p) p.remove(); return; }
      if (!p) { p = document.createElement('p'); p.className = 'small'; p.dataset.lidlNote = ''; lidlBox.append(p); } p.textContent = r.line;
    };
    form.addEventListener('change', follow); form.addEventListener('input', follow);
    const render = (data) => lidlTiles(lidlBox, data, pick, (pt) => `Lidl: «${pt}» — оберіть товар`);
    const search = async (force) => {
      const q = lidlName.value.replace(/\s+/g, ' ').trim();
      if (q.length < 2 || hid('plus_id').value) return;
      if (!force && q === lastQ) return;
      lastQ = q;
      if (ctl) ctl.abort();
      ctl = new AbortController();
      status('Шукаю в Lidl…');
      let data; try { data = await lidlFetch(q, ctl.signal); } catch { return; }
      if (data.error === 'not_connected') return status('Lidl Plus не підключено — пошук товарів недоступний.');
      if (data.error) return status('Пошук у Lidl не вдався — спробуйте ще раз.', 'err');
      render(data);
    };
    lidlTrigger(lidlName, 'lidl', () => search(false), () => !!hid('plus_id').value);
    // opened from the «Ціни продуктів» search with ?name=: search at once
    if (lidlName.value.trim() && !hid('plus_id').value && (!listed || lidlName.dataset.lidlSearch === 'now')) search(true);
    if (hid('plus_id').value) showChosen({ id: hid('plus_id').value, title: hid('plus_title').value, image: hid('plus_image').value, img: '/prices/lidl-img?u=' + encodeURIComponent(hid('plus_image').value), pack: hid('plus_pack').value, priceCents: null });

    // «Знайти в інтернеті»: what is not in Lidl, by voice or by the typed name → a shop product fills the form (owner 2026-12-14)
    const web = $('[data-web-find]');
    if (web) {
      web.hidden = false;
      const wst = $('[data-web-status]', web); const wcard = $('[data-web-card]', web);
      const textBtn = $('[data-web-text]', web); const mic = $('[data-web-mic]', web);
      let busy = false;
      const say = (t, cls = '') => { wst.textContent = t; wst.className = 'small ' + cls; };
      const apply = (d) => {
        clearPick(); picked = null; lidlBox.innerHTML = '';
        lidlName.value = d.name; lastQ = d.name;
        if (d.unit) set('f-unit', d.unit);
        if (d.pack != null) set('f-pack', String(d.pack).replace('.', ','));
        set('f-price', d.priceCents != null ? (d.priceCents / 100).toFixed(2).replace('.', ',') : '');
        if (d.store) set('f-store', d.store);
        hid('web_pick').value = d.pick || ''; hid('web_pt').value = d.namePt || '';
        wcard.innerHTML = '';
        const card = document.createElement('div'); card.className = 'lidl-chosen web-chosen';
        card.innerHTML = '<span class="pic"></span><span class="grow"><strong lang="pt"></strong><span class="small muted meta"></span><span class="small note"></span><a class="small src" target="_blank" rel="noopener noreferrer">Сторінка магазину</a></span>';
        const pic = card.querySelector('.pic');
        if (d.pick) { const im = document.createElement('img'); im.alt = ''; im.src = '/prices/web-pick/' + d.pick; im.dataset.zoom = d.namePt || d.name; pic.append(im); }
        else { pic.textContent = 'без фото'; pic.classList.add('none'); }
        card.querySelector('strong').textContent = d.namePt || d.name;
        card.querySelector('.meta').textContent = [d.store, d.pack != null ? fmtPack(d.pack, d.unit) : '', d.priceCents != null ? eurOf(d.priceCents) : 'ціну не знайшов'].filter(Boolean).join(' · ');
        card.querySelector('.note').textContent = d.note || '';
        const a = card.querySelector('.src'); if (d.url) a.href = d.url; else a.remove();
        wcard.append(card);
        say((d.transcript ? `Ви сказали: «${d.transcript}». ` : '') + 'Перевірте форму й натисніть «Зберегти».', 'ok');
        lidlName.focus();
      };
      const fmtPack = (q, u) => u === 'g' && q >= 1000 ? `${String(q / 1000).replace('.', ',')} кг` : u === 'ml' && q >= 1000 ? `${String(q / 1000).replace('.', ',')} л` : `${String(q).replace('.', ',')} ${u === 'g' ? 'г' : u === 'ml' ? 'мл' : 'шт'}`;
      const find = async (bodyOf) => {
        if (busy) return; busy = true; textBtn.disabled = true; textBtn.classList.add('is-busy');
        say('Шукаю в португальських інтернет-магазинах… це може зайняти до хвилини.');
        try {
          const r = await fetch('/prices/web-find', { method: 'POST', credentials: 'same-origin', headers: bodyOf instanceof FormData ? { accept: 'application/json' } : { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: bodyOf });
          const d = await r.json().catch(() => ({}));
          if (!r.ok) return say((d.transcript ? `Ви сказали: «${d.transcript}». ` : '') + (d.error || 'Пошук не вдався — спробуйте ще раз'), 'err');
          if (!d.found) return say((d.transcript ? `Ви сказали: «${d.transcript}». ` : '') + (d.note || 'Не знайшов — уточніть марку чи вагу'), 'err');
          apply(d);
        } catch { say('Немає звʼязку — спробуйте ще раз', 'err'); }
        finally { busy = false; textBtn.disabled = false; textBtn.classList.remove('is-busy'); }
      };
      textBtn.addEventListener('click', () => {
        const q = lidlName.value.replace(/\s+/g, ' ').trim();
        if (q.length < 3) { say('Напишіть у полі «Назва», що шукати: марку, вид, вагу — або надиктуйте.', 'err'); lidlName.focus(); return; }
        find(new URLSearchParams({ q }));
      });
      if (window.MediaRecorder && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        mic.hidden = false;
        let rec = null; let chunks = []; let timer = 0; let t0 = 0;
        const lbl = mic.querySelector('.lbl');
        const tick = () => say(`Слухаю… 0:${String(Math.round((Date.now() - t0) / 1000)).padStart(2, '0')} — натисніть «Готово», коли закінчите`);
        mic.addEventListener('click', async () => {
          if (rec && rec.state === 'recording') { rec.stop(); return; }
          if (busy) return;
          try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            rec = new MediaRecorder(stream); chunks = [];
            rec.ondataavailable = (ev) => chunks.push(ev.data);
            rec.onstop = () => {
              stream.getTracks().forEach((x) => x.stop()); clearInterval(timer);
              mic.setAttribute('aria-pressed', 'false'); lbl.textContent = 'Надиктувати';
              const fd = new FormData();
              fd.append('audio', new Blob(chunks, { type: rec.mimeType || 'audio/webm' }), 'voice.' + ((rec.mimeType || '').includes('mp4') ? 'm4a' : 'webm'));
              find(fd);
            };
            rec.start(); t0 = Date.now(); tick(); timer = setInterval(tick, 1000);
            mic.setAttribute('aria-pressed', 'true'); lbl.textContent = 'Готово';
          } catch { mic.hidden = true; say('Мікрофон недоступний — напишіть у полі «Назва» й натисніть «Знайти в інтернеті».', 'err'); }
        });
      }
    }
  }
  // «Закупи» «Є вдома»: one panel open at a time; a click elsewhere or Esc closes it, so it never hides the rows below
  const homes = [...document.querySelectorAll('ul.shop details.home')];
  if (homes.length) {
    homes.forEach((d) => d.addEventListener('toggle', () => {
      if (!d.open) return;
      homes.forEach((o) => { if (o !== d) o.open = false; });
      d.querySelector('input[name=qty]')?.focus();
    }));
    document.addEventListener('click', (e) => { homes.forEach((d) => { if (d.open && !d.contains(e.target)) d.open = false; }); });
    document.addEventListener('keydown', (e) => { if (e.key !== 'Escape') return; homes.forEach((d) => { if (d.open) { d.open = false; d.querySelector('summary')?.focus(); } }); });
  }
  // «Закупи»: a tick saves in place (no reload, the page stays where it is; owner 2026-12-14: «страница прыгает вверх»);
  // other forms on the list («Є вдома») reload, and the page comes back to the same place
  const shopList = document.querySelector('ul.shop');
  if (shopList) {
    const KEY = 'shop-scroll:' + location.pathname + location.search.replace(/[?&](t|lidl)=[^&]*/g, '');
    const back = sessionStorage.getItem(KEY);
    if (back !== null) { sessionStorage.removeItem(KEY); scrollTo(0, Number(back) || 0); }
    document.addEventListener('submit', (e) => {
      const f = e.target;
      if (!(f instanceof HTMLFormElement) || !f.closest('ul.shop')) return;
      const tick = f.querySelector('button.check');
      if (!tick || !f.classList.contains('inline') || !window.fetch) { sessionStorage.setItem(KEY, String(scrollY)); return; }
      e.preventDefault();
      if (f.dataset.busy) return;
      const li = f.closest('li'); const val = f.querySelector('input[name=value]');
      const name = (tick.getAttribute('aria-label') || '').replace(/^[^:]*:\s*/, '');
      const set = (on) => {
        li.classList.toggle('done', on); tick.setAttribute('aria-pressed', String(on));
        tick.setAttribute('aria-label', (on ? 'Не куплено: ' : 'Куплено: ') + name); tick.textContent = on ? '✓' : '';
        val.value = on ? '0' : '1';
      };
      const on = val.value === '1';
      const body = new URLSearchParams(new FormData(f));
      set(on); f.dataset.busy = '1';
      fetch(f.action, { method: 'POST', body, credentials: 'same-origin', headers: { 'content-type': 'application/x-www-form-urlencoded' } })
        .then((r) => { if (!r.ok) throw new Error(String(r.status)); })
        .catch(() => { set(!on); sessionStorage.setItem(KEY, String(scrollY)); val.value = on ? '1' : '0'; f.submit(); })
        .finally(() => { delete f.dataset.busy; });
    });
  }

  // ---------- the app on the iPhone's Home Screen
  const installed = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

  // «Встановіть CRM на iPhone»: once, only in an iPhone browser. Logout clears localStorage (Clear-Site-Data), so a cookie
  // keeps the same flag; each visit renews both.
  const iphone = /iPhone|iPod/.test(navigator.userAgent);
  const HINT = 'install-hint';
  const hintClosed = () => { try { if (localStorage.getItem(HINT)) return true; } catch { /* storage refused */ } return new RegExp(`(^|; )${HINT}=1`).test(document.cookie); };
  const closeHint = () => {
    try { localStorage.setItem(HINT, '1'); } catch { /* storage refused: the cookie, or at least this page */ }
    document.cookie = `${HINT}=1; path=/; max-age=34560000; samesite=lax${location.protocol === 'https:' ? '; secure' : ''}`;
  };
  if (hintClosed()) closeHint();
  // A file opened as a page inside the installed app fills the screen with no way back (owner's screenshot, 2026-12-16):
  // there it goes to the phone's own share sheet (save to Files, open in Numbers, send), over the page.
  if (installed) $$('a[data-file]').forEach((a) => {
    let file = null;
    a.addEventListener('click', async (e) => {
      e.preventDefault();
      if (a.getAttribute('aria-busy')) return;
      const note = a.parentElement.querySelector('.file-note') || Object.assign(document.createElement('span'), { className: 'file-note small' });
      note.setAttribute('role', 'status'); note.textContent = ''; a.after(note); a.setAttribute('aria-busy', 'true');
      try {
        if (!file) {
          const r = await fetch(a.href, { credentials: 'same-origin' });
          if (!r.ok || r.redirected) throw new Error(String(r.status));
          const name = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') || ''); const b = await r.blob();
          file = new File([b], name ? name[1] : 'abelinha', { type: b.type.split(';')[0] });
        }
        if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); file = null; }
        else { const u = URL.createObjectURL(file); const l = Object.assign(document.createElement('a'), { href: u, download: file.name }); l.click(); setTimeout(() => URL.revokeObjectURL(u), 60000); file = null; }
      } catch (err) {
        if (err && err.name === 'AbortError') file = null; // closed by the owner
        // the phone wants a fresh tap when the file took long to come: it is ready now
        else note.textContent = err && err.name === 'NotAllowedError' ? 'Файл готовий — торкніться ще раз.' : 'Не вдалося отримати файл. Спробуйте ще раз.';
      }
      a.removeAttribute('aria-busy');
    });
  });

  if (installed && iphone) {
    const how = $('#install-iphone'); if (how) how.hidden = true; // already done here
    // Safari cannot see the app: the app tells the server, once per launch, and the card is gone in Safari too
    let told = false; try { told = !!sessionStorage.getItem('app-told'); } catch { /* storage refused */ }
    if (!told && !$('form[action="/login"]')) fetch('/installed', { method: 'POST', credentials: 'same-origin' }).then((r) => { if (r.ok && !r.redirected) sessionStorage.setItem('app-told', '1'); }).catch(() => {});
  }
  const hint = $('[data-install-hint]');
  if (hint && iphone && !installed && !hintClosed()) {
    hint.hidden = false;
    $('[data-action="install-close"]', hint).addEventListener('click', () => { closeHint(); hint.remove(); const m = $('#main'); if (m) m.focus({ preventScroll: true }); });
  }

  // Pull to refresh: Safari has its own, the installed iPhone app has none (Android's installed apps do). Tapping the
  // current tab does the same without a gesture.
  // the words of a picture search are nothing to save; a picture taken from it is (photo_pick)
  const mineOnly = (el) => !el.closest('[data-find-body]'); const photoPick = $('input[name=photo_pick]'); const photoAt = photoPick && photoPick.value;
  const served = new Map($$(CONTROLS).filter(mineOnly).map((el) => [el, atStart.has(el) && atStart.get(el) === stateOf(el) ? servedState(el) : stateOf(el)]));
  addEventListener('submit', (e) => { if (!e.defaultPrevented) leaving = true; });
  addEventListener('pageshow', (e) => { if (e.persisted) leaving = false; });
  const changed = () => {
    // a form in a closed window was cancelled: nothing there to lose
    const now = $$(CONTROLS).filter((el) => mineOnly(el) && !el.closest('dialog:not([open])'));
    if (photoPick && photoPick.value !== photoAt) return true;
    return now.some((el) => !served.has(el) || served.get(el) !== stateOf(el)) || [...served.keys()].some((el) => !el.isConnected);
  };
  const openLayer = () => {
    if ($('dialog[open], details.home[open], .pk-list:not([hidden])')) return true;
    try { return !!$('[popover]:popover-open'); } catch { return false; }
  };
  /** Why the page must not be reloaded now, in the owner's words; '' when it may. */
  const keepReason = () => {
    if ($('[data-action="record"][aria-pressed="true"], [data-web-mic][aria-pressed="true"]')) return 'триває запис голосу';
    if (leaving || sending) return 'дані ще надсилаються';
    if ($('[data-shot].unsent')) return 'знімок ще не надіслано';
    if (document.body.hasAttribute('data-posted')) return 'тут відповідь на надіслану форму, оновлення її зітре';
    if (changed()) return 'є незбережені зміни — спершу збережіть або надішліть їх';
    if (!navigator.onLine) return 'немає інтернету';
    return '';
  };
  if (installed && !/Android/.test(navigator.userAgent)) {
    const PULL = 120; // finger travel in px that arms the refresh; the indicator moves half as far
    const ptr = document.createElement('div'); ptr.className = 'ptr';
    ptr.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><circle class="arc" cx="12" cy="12" r="9" pathLength="1"></circle></svg><span role="status"></span>';
    document.body.append(ptr);
    const say = $('span', ptr);
    let from = null; let locked = false; let dy = 0; let busy = false; let hideTimer = 0;
    const text = (t) => { if (say.textContent !== t) say.textContent = t; };
    const show = (state, y) => { clearTimeout(hideTimer); ptr.dataset.state = state; ptr.style.setProperty('--y', `${Math.min(y, PULL * 1.4) / 2}px`); ptr.style.setProperty('--p', String(Math.min(1, y / PULL))); };
    const hide = () => { clearTimeout(hideTimer); delete ptr.dataset.state; ptr.style.setProperty('--y', '0px'); text(''); };
    const refuse = (why) => { show('note', PULL); text(`Не оновлено: ${why}.`); hideTimer = setTimeout(hide, 5000); };
    const stop = () => { from = null; locked = false; pulling = false; };
    // a scrollable box between the finger and the page keeps the gesture for itself
    const inScroller = (el) => {
      for (let x = el; x && x !== document.body && x !== document.documentElement; x = x.parentElement) {
        const cs = getComputedStyle(x);
        if (/auto|scroll/.test(cs.overflowY) && x.scrollHeight > x.clientHeight + 1) return true;
        if (/auto|scroll/.test(cs.overflowX) && x.scrollWidth > x.clientWidth + 1) return true;
      }
      return false;
    };
    const refresh = async () => {
      let why = keepReason();
      if (why) { refuse(why); return; }
      busy = true; pulling = true; show('busy', PULL); text('Оновлюю…');
      // ask the server first: a reload without an answer would swap this page for an error or an old copy
      const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 8000);
      try { const r = await window.fetch('/chats/unread', { cache: 'no-store', credentials: 'same-origin', signal: ctl.signal }); if (!r.ok) why = 'сервер не відповідає, спробуйте пізніше'; }
      catch { why = 'немає звʼязку з сервером'; }
      clearTimeout(timer); busy = false; pulling = false;
      // typed, opened or sent something meanwhile
      why = why || keepReason() || (openLayer() ? 'на сторінці відкрите вікно' : '');
      if (why) { refuse(why); return; }
      // the «Збережено» of the last action is not repeated
      const u = new URL(location.href);
      if (u.searchParams.has('t')) { u.searchParams.delete('t'); history.replaceState(history.state, '', u); }
      location.reload();
    };
    document.addEventListener('touchstart', (e) => {
      if (busy) return;
      if (from) { stop(); hide(); return; } // a second finger
      const t = e.target;
      if (e.touches.length !== 1 || scrollY > 0 || !t.closest || openLayer()) return;
      if (t.closest('input, textarea, select, button, label, summary, [contenteditable], [role=listbox], dialog, [popover]') || inScroller(t)) return;
      if (window.visualViewport && visualViewport.scale > 1.01) return;
      if (String(getSelection())) return; // moving the handles of a text selection
      from = { x: e.touches[0].clientX, y: e.touches[0].clientY }; locked = false; dy = 0;
    }, { passive: true });
    document.addEventListener('touchmove', (e) => {
      if (!from) return;
      const x = e.touches[0].clientX - from.x; dy = e.touches[0].clientY - from.y;
      if (!locked) {
        if (Math.max(Math.abs(x), Math.abs(dy)) < 10) return;
        if (dy <= 0 || Math.abs(x) > dy) { stop(); return; } // sideways or a normal scroll
        locked = true; pulling = true;
      }
      if (scrollY > 0) { stop(); hide(); return; }
      const ready = dy >= PULL;
      show(ready ? 'ready' : 'pull', Math.max(0, dy)); text(ready ? 'Відпустіть, щоб оновити' : 'Потягніть, щоб оновити');
    }, { passive: true });
    document.addEventListener('touchend', () => {
      if (!from) return;
      const go = locked && dy >= PULL; const was = locked; stop();
      if (go) refresh(); else if (was) hide();
    });
    document.addEventListener('touchcancel', () => { if (from) { stop(); hide(); } });
    addEventListener('pageshow', (e) => { if (e.persisted) { stop(); busy = false; hide(); } });
  }
})();

// ---------- Абелінья (spec 2026-12-18): listen → the server understands → her card or question → she speaks (ElevenLabs, via the
// server) → the mic reopens after her question. Nothing changes without a tap on the card. The audio is never kept here.
(() => {
  'use strict';
  const bee = document.querySelector('[data-bee]');
  const panel = document.querySelector('[data-bee-panel]');
  if (!bee || !panel || !window.fetch || !window.FormData || !window.URLSearchParams) return;
  bee.hidden = false;
  const log = panel.querySelector('[data-bee-log]');
  const stateEl = panel.querySelector('[data-bee-state]');
  const talk = panel.querySelector('[data-bee-talk]');
  const typed = panel.querySelector('[data-bee-type]');
  const closeBtn = panel.querySelector('[data-bee-close]');
  /** no speech for 8 s → stop listening (spec); a pause of 1,2 s after speech ends the phrase */
  const SILENCE_MS = 8000; const END_MS = 1200; const MAX_MS = 30000; const LEVEL = 0.02;
  let dialog = ''; let stream = null; let actx = null; let player = null; let unlocked = false;
  let rec = null; let listening = false; let busy = false; let finish = null;

  const setState = (s, text) => { bee.dataset.state = s; panel.dataset.state = s; stateEl.textContent = text; };
  const form = (o) => { const f = new URLSearchParams(); for (const [k, v] of Object.entries(o)) f.append(k, v); return f; };
  async function post(url, body) {
    try {
      const r = await fetch(url, { method: 'POST', body, credentials: 'same-origin', headers: { accept: 'application/json' } });
      let j = {}; try { j = await r.json(); } catch { j = {}; }
      if (r.status === 401) { j.say = j.say || 'Сеанс завершився — увійдіть знову.'; j.link = { href: '/login', label: 'Увійти' }; }
      j.status = r.status; return j;
    } catch { return { say: 'Немає звʼязку — спробуйте ще раз.', listen: false, status: 0 }; }
  }
  function bubble(cls, text, link) {
    const p = document.createElement('p'); p.className = `bee-msg ${cls}`; p.textContent = text;
    if (link && /^\/(?!\/)/.test(link.href)) { const a = document.createElement('a'); a.href = link.href; a.textContent = link.label; p.append(' ', a); }
    log.append(p); log.scrollTop = log.scrollHeight; return p;
  }
  // a tiny silent WAV played inside the first tap: iOS then lets this element play her voice later without a tap
  function silentWav() {
    const n = 800; const b = new ArrayBuffer(44 + n * 2); const v = new DataView(b); const s = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
    s(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); s(8, 'WAVE'); s(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 8000, true); v.setUint32(28, 16000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); s(36, 'data'); v.setUint32(40, n * 2, true);
    return new Blob([b], { type: 'audio/wav' });
  }
  function unlock() {
    if (unlocked) return; unlocked = true;
    player = new Audio(); player.setAttribute('playsinline', '');
    const u = URL.createObjectURL(silentWav()); player.src = u; player.play().catch(() => {}).finally(() => URL.revokeObjectURL(u));
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) { try { actx = new AC(); actx.resume().catch(() => {}); } catch { actx = null; } }
  }
  async function speak(dlg, turn) {
    if (!player) return;
    try {
      const r = await fetch('/voice/say', { method: 'POST', body: form({ dialog: dlg, turn }), credentials: 'same-origin' });
      if (r.status !== 200) return;
      const url = URL.createObjectURL(await r.blob());
      setState('speaking', 'Говорю…');
      await new Promise((done) => { player.onended = done; player.onerror = done; player.src = url; player.play().catch(done); });
      URL.revokeObjectURL(url);
    } catch { /* silent: the text is on screen */ }
  }
  function fallback(text) {
    talk.hidden = false; talk.classList.add('pulse');
    setState('idle', text || 'Натисніть «Говорити»');
  }
  function stopListening(send) { if (finish) finish(send); }
  async function listen() {
    if (listening || busy || panel.hidden) return;
    try {
      if (!stream) stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (!window.MediaRecorder) throw new Error('no recorder');
    } catch { fallback(stream ? '' : 'Мікрофон не відкрився — натисніть «Говорити» або напишіть'); return; }
    if (actx && actx.state === 'suspended') actx.resume().catch(() => {});
    const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((t) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || '';
    try { rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined); } catch { fallback(); return; }
    const chunks = []; rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    let src = null; let an = null; const buf = new Float32Array(1024);
    if (actx) { try { src = actx.createMediaStreamSource(stream); an = actx.createAnalyser(); an.fftSize = 1024; src.connect(an); } catch { an = null; } }
    const t0 = performance.now(); let heard = !an; let last = t0; let timer = 0;
    listening = true; talk.hidden = true; talk.classList.remove('pulse'); setState('listening', 'Слухаю…');
    finish = (send) => {
      if (!listening) return; listening = false; finish = null; clearTimeout(timer);
      if (src) try { src.disconnect(); } catch { /* gone */ }
      const r = rec;
      r.onstop = () => {
        if (send && chunks.length) sendAudio(new Blob(chunks, { type: r.mimeType || type || 'audio/webm' }));
        else setState('idle', 'Не чую — натисніть на бджілку, щоб продовжити');
      };
      try { r.stop(); } catch { setState('idle', ''); }
    };
    try { rec.start(250); } catch { listening = false; finish = null; fallback(); return; }
    const tick = () => {
      if (!listening) return;
      const now = performance.now();
      if (an) {
        an.getFloatTimeDomainData(buf); let sum = 0; for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        if (Math.sqrt(sum / buf.length) > LEVEL) { heard = true; last = now; }
      }
      if (!heard && now - t0 > SILENCE_MS) return finish(false);
      if (an && heard && now - last > END_MS) return finish(true);
      if (now - t0 > MAX_MS) return finish(heard);
      timer = setTimeout(tick, 100);
    };
    tick();
  }
  async function sendAudio(blob) {
    busy = true; setState('thinking', 'Думаю…');
    const fd = new FormData(); fd.append('dialog', dialog); fd.append('audio', blob, /mp4/.test(blob.type) ? 'voice.m4a' : /ogg/.test(blob.type) ? 'voice.ogg' : 'voice.webm');
    const j = await post('/voice/turn', fd); busy = false; show(j);
  }
  async function sendText(text) {
    stopListening(false); busy = true; setState('thinking', 'Думаю…');
    const j = await post('/voice/turn', form({ text, dialog })); busy = false; show(j);
  }
  function cardOf(c) {
    const box = document.createElement('div'); box.className = `bee-card${c.danger ? ' danger' : ''}`; box.setAttribute('role', 'group'); box.setAttribute('aria-label', c.title);
    const h = document.createElement('h3'); h.textContent = c.title; const ul = document.createElement('ul');
    for (const l of c.lines) { const li = document.createElement('li'); li.textContent = l; ul.append(li); }
    const acts = document.createElement('div'); acts.className = 'acts';
    const ok = document.createElement('button'); ok.type = 'button'; ok.className = c.danger ? 'btn danger strong' : 'btn primary'; ok.textContent = c.confirm;
    const no = document.createElement('button'); no.type = 'button'; no.className = 'btn ghost'; no.textContent = 'Скасувати';
    const lock = () => { ok.disabled = true; no.disabled = true; };
    ok.addEventListener('click', async () => { lock(); stopListening(false); busy = true; setState('thinking', 'Виконую…'); const j = await post('/voice/confirm', form({ token: c.token })); busy = false; show(j); });
    no.addEventListener('click', async () => { lock(); stopListening(false); const j = await post('/voice/cancel', form({ dialog })); show(j); });
    acts.append(ok, no); box.append(h, ul, acts); return box;
  }
  /** her details: a read-only card (shown, not spoken), no buttons */
  function infoOf(c) {
    const box = document.createElement('div'); box.className = 'bee-card info'; box.setAttribute('role', 'group'); box.setAttribute('aria-label', c.title);
    const h = document.createElement('h3'); h.textContent = c.title; const ul = document.createElement('ul');
    for (const l of c.lines) { const li = document.createElement('li'); li.textContent = l; ul.append(li); }
    box.append(h, ul); return box;
  }
  function choicesOf(list) {
    const box = document.createElement('div'); box.className = 'bee-choices';
    for (const c of list) {
      const b = document.createElement('button'); b.type = 'button';
      const t = document.createElement('span'); t.textContent = c.label; const s = document.createElement('span'); s.className = 'sub'; s.textContent = c.sub;
      b.append(t, s);
      b.addEventListener('click', async () => { box.querySelectorAll('button').forEach((x) => { x.disabled = true; }); stopListening(false); busy = true; setState('thinking', 'Думаю…'); const j = await post('/voice/choose', form({ dialog, id: String(c.id) })); busy = false; show(j); });
      box.append(b);
    }
    return box;
  }
  function show(j) {
    if (j.heard) bubble('me', j.heard);
    if (j.say) bubble('her', j.say, j.link);
    if (j.info && j.info.lines && j.info.lines.length) log.append(infoOf(j.info));
    if (j.card) { log.append(cardOf(j.card)); }
    if (j.choices && j.choices.length) log.append(choicesOf(j.choices));
    log.scrollTop = log.scrollHeight;
    const spoke = j.dialog || dialog;
    dialog = j.closed ? '' : (j.dialog || dialog);
    const after = () => {
      if (panel.hidden) return;
      if (j.listen) listen();
      else setState('idle', j.card ? 'Перевірте картку й натисніть кнопку' : 'Натисніть на бджілку, щоб говорити');
    };
    if (j.speak && j.turn) speak(spoke, j.turn).then(after); else after();
  }
  function open() {
    panel.hidden = false; bee.setAttribute('aria-expanded', 'true');
    if (!log.children.length) bubble('her', 'Привіт! Я Абелінья. Скажіть, що зробити.');
    closeBtn.focus();
  }
  function close() {
    stopListening(false);
    if (player) { try { player.pause(); } catch { /* none */ } }
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
    if (dialog) post('/voice/cancel', form({ dialog }));
    dialog = ''; panel.hidden = true; bee.setAttribute('aria-expanded', 'false'); setState('idle', ''); talk.hidden = true;
    bee.focus();
  }
  bee.addEventListener('click', () => {
    unlock();
    if (panel.hidden) { open(); listen(); return; }
    if (listening) { stopListening(true); return; }
    listen();
  });
  talk.addEventListener('click', () => { unlock(); listen(); });
  closeBtn.addEventListener('click', close);
  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
  // not a <form>: the page's own forms stay the only ones (other scripts and tests look for «form button»)
  const typedInput = typed.querySelector('input');
  const sendTyped = () => { const t = typedInput.value.trim(); if (!t || busy) return; typedInput.value = ''; sendText(t); }; // the server echoes it back as «heard»
  typed.querySelector('button').addEventListener('click', sendTyped);
  typedInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); sendTyped(); } });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopListening(false); });
})();

// ---------- Налаштування → Голос Абеліньї: «Прослухати» plays the voice's preview through the server (never a third-party URL here)
(() => {
  let playing = null;
  document.addEventListener('click', async (e) => {
    const b = e.target instanceof Element ? e.target.closest('[data-voice-sample]') : null;
    if (!b) return;
    e.preventDefault();
    if (playing) { playing.pause(); playing = null; }
    const old = b.textContent; b.disabled = true; b.textContent = 'Завантажую…';
    try {
      const r = await fetch('/more/voice/sample', { method: 'POST', body: new URLSearchParams({ i: b.dataset.voiceSample }), credentials: 'same-origin' });
      if (r.status !== 200) { b.textContent = 'Немає зразка'; return; }
      const url = URL.createObjectURL(await r.blob());
      playing = new Audio(url); b.textContent = 'Грає…';
      playing.onended = () => { URL.revokeObjectURL(url); b.textContent = old; };
      await playing.play();
    } catch { b.textContent = old; } finally { b.disabled = false; }
  });
})();
