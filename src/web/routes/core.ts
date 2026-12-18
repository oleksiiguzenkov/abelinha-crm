// Login, health, webhooks, notifications, "Ще", settings, devices, connections, push, media, PWA files.
import { smallPhoto } from '../../lib/smallPhoto.ts';
import { newLoginAttempt } from '../../channels/live.ts';
import fs from 'node:fs';
import path from 'node:path';
import QRCode from 'qrcode';
import type { FastifyInstance } from 'fastify';
import { type Ctx, body, q, sendHtml, see, wantsJson, PUBLIC_DIR, type Req, type Rep } from '../app.ts';
import { html, raw, type Raw } from '../../lib/html.ts';
import { shell, fieldErrors, errorPage } from '../views/common.ts';
import { topbar, section, button, postButton, field, errorSummary, banner, chip, chipRadios, icon, channelTag, empty, installSteps, type FieldErr } from '../ui.ts';
import { pwaHead } from '../pwa.ts';
import { lidlConfig, saveLidlConfig, lidlListsCache, lidlStores, loadLidlStores, normalizeStoreId } from '../../domain/lidlSend.ts';
import { LidlShoppingError } from '../../integrations/lidlShopping.ts';
import { dropAccessToken } from '../../integrations/lidlPlus.ts';
import { passwordLogin, logout, listDevices, revokeDevice, changePassword, markInstalled, AuthError, hasAccount } from '../auth.ts';
import { safeNext } from '../security.ts';
import { getSettings, saveSettings, clearSetting, rateSource, DEFAULTS, type Settings } from '../../domain/settings.ts';
import { TTS_MODELS, paidVoiceSilent, historyDenied, type VoiceCandidate } from '../../voice/speech.ts';
import { channels, channelInfo } from '../../channels/registry.ts';
import { verifyInstagramSignature, parseInstagramWebhook } from '../../channels/adapters.ts';
import { ingest } from '../../domain/sync.ts';
import { secretSet, secretGet, kvGet, kvSet } from '../../domain/kv.ts';
import { SerpApiImages, ImageSearchError } from '../../integrations/imageSearch.ts';
import { searchState, noteSearchState } from '../../domain/photoSearch.ts';
import { encrypt, sha256 } from '../../lib/crypto.ts';
import { saveSubscription } from '../../jobs/push.ts';
import { budgetState } from '../../ai/budget.ts';
import { jevStatus, setJevStatus, jevPausedUntil, JevError } from '../../ai/jev.ts';
import { eur } from '../../lib/money.ts';
import { ukDayShort, localTime, localDate } from '../../lib/time.ts';
import { log } from '../../lib/log.ts';
import { asset, serviceWorkerSource } from '../assets.ts';

const COOKIE = { httpOnly: true, sameSite: 'lax' as const, path: '/' };

/** Why Telegram refused the login, in the owner's words. */
export function tgError(code: string): string {
  const m: Record<string, string> = {
    code_invalid: 'Код не підійшов. Введіть найсвіжіший код з Telegram.',
    code_expired: 'Код застарів — Telegram надіслав новий. Введіть номер ще раз.',
    password_invalid: 'Пароль двоетапної перевірки не підійшов. Спробуйте ще раз.',
    phone_invalid: 'Telegram не знає такого номера. Перевірте номер і код країни.',
    PasswordHashInvalidError: 'Пароль двоетапної перевірки не підійшов.',
    login_timeout: 'Минуло 10 хвилин без відповіді — почніть знову.',
    login_interrupted: 'Вхід перервано (сервер перезапустився) — почніть знову.',
    AUTH_USER_CANCEL: 'Вхід перервано — почніть знову.',
  };
  if (m[code]) return m[code];
  if (/^FLOOD_WAIT|FloodWait/i.test(code)) return 'Telegram просить зачекати перед новою спробою. Спробуйте пізніше.';
  return `Telegram не пустив (${code}). Спробуйте ще раз.`;
}
function loginPage(o: { title: string; body: Raw; error?: string; status?: number }): string {
  return '<!doctype html>' + html`<html lang="uk"><head><meta charset="utf-8">
<title>${o.error ? 'Помилка: ' : ''}${o.title} · Abelinha CRM</title>
${pwaHead()}
<link rel="stylesheet" href="${asset('app.css')}"><script src="${asset('app.js')}" defer></script></head>
<body><main id="main" class="login"><img class="login-logo" src="/static/logo-160.png" alt="Abelinha Feliz" width="140" height="105">
<div class="sheet">${o.error ? html`<div class="errsum" role="alert" tabindex="-1" data-autofocus><h2>Помилка</h2><p style="margin:4px 0 0">${o.error}</p></div>` : ''}${o.body}</div></main></body></html>`.s;
}

export function registerCore(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const setSession = (reply: Rep, tok: string) => reply.setCookie('abs', tok, { ...COOKIE, secure: ctx.https, maxAge: 180 * 86400 });

  // ---------- login (A72–A74)
  const passwordForm = (next: string) => html`<form method="post" action="/login" class="stack"><h1>Вхід</h1>
<input type="hidden" name="next" value="${next}">
<div class="field"><label for="f-password">Пароль</label><input id="f-password" name="password" type="password" autocomplete="current-password" required autofocus></div>
${button('Увійти', { kind: 'primary', block: true })}</form>`;
  app.get('/login', async (req, reply) => {
    if (req.session) return see(reply, '/');
    if (!hasAccount(db)) return sendHtml(reply, loginPage({ title: 'Налаштування', body: html`<h1>Обліковий запис ще не створено</h1><p class="muted">Запустіть <code>npm run setup-account</code> на сервері (див. OPERATOR.md).</p>` }), 503);
    return sendHtml(reply, loginPage({ title: 'Вхід', body: passwordForm(safeNext(q(req).next)) }));
  });
  app.post('/login', async (req, reply) => {
    const b = body(req);
    const next = safeNext(b.next);
    try {
      const r = await passwordLogin(db, { password: b.password ?? '', ip: req.realIp, deviceToken: req.cookies.abd, userAgent: String(req.headers['user-agent'] ?? ''), secret: ctx.cfg.sessionSecret, now: ctx.now() });
      reply.setCookie('abd', r.deviceToken, { ...COOKIE, secure: ctx.https, maxAge: 400 * 86400 });
      setSession(reply, r.sessionToken);
      return see(reply, next);
    } catch (e) {
      if (!(e instanceof AuthError)) throw e;
      return sendHtml(reply, loginPage({ title: 'Вхід', error: e.message, body: passwordForm(next) }), e.status);
    }
  });
  app.post('/logout', async (req, reply) => {
    logout(db, req.sessionToken, ctx.now());
    reply.clearCookie('abs', { path: '/' });
    // pages the service worker kept for offline reading hold client data: the browser drops them with the session
    reply.header('Clear-Site-Data', '"cache", "storage"');
    return see(reply, '/login');
  });

  // ---------- health (A100): no personal data
  app.get('/healthz', async (_req, reply) => {
    let dbOk = true;
    try { db.prepare('SELECT 1').get(); } catch { dbOk = false; }
    const hb = db.prepare("SELECT at FROM heartbeats WHERE name = 'worker'").get() as { at: number } | undefined;
    const age = hb ? Math.round((ctx.now() - hb.at) / 1000) : null;
    const chans = Object.fromEntries((db.prepare('SELECT id, status FROM channels').all() as { id: string; status: string }[]).map((c) => [c.id, c.status]));
    return reply.code(dbOk ? 200 : 503).send({ ok: dbOk, db: dbOk ? 'ok' : 'error', worker: age === null ? 'never' : age < 180 ? 'ok' : 'stale', workerAgeS: age, channels: chans });
  });

  // ---------- Instagram webhook (A81)
  app.get('/webhooks/instagram', async (req, reply) => {
    const p = q(req);
    if (p['hub.mode'] === 'subscribe' && ctx.cfg.instagramVerifyToken && p['hub.verify_token'] === ctx.cfg.instagramVerifyToken) return reply.type('text/plain').send(p['hub.challenge'] ?? '');
    return reply.code(403).send({ error: 'forbidden' });
  });
  app.post('/webhooks/instagram', async (req, reply) => {
    const secret = ctx.cfg.instagramAppSecret;
    if (!secret || !req.rawBody || !verifyInstagramSignature(req.rawBody, req.headers['x-hub-signature-256'] as string | undefined, secret)) {
      log('ig_webhook_bad_signature', {});
      return reply.code(401).send({ error: 'bad signature' });
    }
    const own = (db.prepare("SELECT self_id FROM channels WHERE id = 'instagram'").get() as { self_id: string | null } | undefined)?.self_id ?? null;
    let n = 0;
    for (const m of parseInstagramWebhook(req.body, own)) { ingest(db, 'instagram', m, { now: ctx.now(), mediaDir: ctx.paths.mediaDir }); n++; }
    log('ig_webhook', { count: n });
    return reply.send({ ok: true });
  });

  // ---------- notifications
  app.get('/notifications', async (req, reply) => {
    const rows = db.prepare('SELECT * FROM notifications ORDER BY id DESC LIMIT 100').all() as { id: number; title: string; body: string; link: string; channel: string | null; created_at: number; read_at: number | null }[];
    const body = html`${topbar('Сповіщення', { back: '/', right: rows.some((r) => !r.read_at) ? postButton('/notifications/read-all', 'Прочитати всі', { sm: true }) : undefined })}
${rows.length ? html`<div class="list">${rows.map((r) => html`<form method="post" action="/notifications/${r.id}/open" class="row" style="${r.read_at ? 'opacity:.7' : ''}">
<span class="ico ${r.read_at ? '' : 'warn'}">${icon('bell', 18)}</span><span class="grow"><strong>${r.title}</strong><span class="sub">${r.body}</span>
<span class="sub">${r.channel ? channelTag(r.channel) : ''} ${ukDayShort(localDate(r.created_at))}, ${localTime(r.created_at)}</span></span>
${button('Відкрити', { sm: true })}</form>`)}</div>` : empty('Сповіщень немає', 'Тут зʼявляться пропозиції ШІ, питання про вагу й нагадування.')}`;
    return sendHtml(reply, shell(db, { title: 'Сповіщення', active: 'today', body, toast: q(req).t }));
  });
  app.post('/notifications/read-all', async (_req, reply) => {
    db.prepare('UPDATE notifications SET read_at = ? WHERE read_at IS NULL').run(ctx.now());
    return see(reply, '/notifications?t=read');
  });
  app.post('/notifications/:id/open', async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    const n = db.prepare('SELECT link FROM notifications WHERE id = ?').get(id) as { link: string } | undefined;
    db.prepare('UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ?').run(ctx.now(), id);
    return see(reply, safeNext(n?.link ?? '/'));
  });

  // ---------- "Ще"
  app.get('/more', async (req, reply) => {
    const item = (href: string, ic: string, label: string, sub: string) => html`<a class="row" href="${href}"><span class="ico ok">${icon(ic, 18)}</span><span class="grow"><strong>${label}</strong><span class="sub">${sub}</span></span>${icon('chev', 18)}</a>`;
    const b = budgetState(db, ctx.now());
    const body = html`${topbar('Ще', { logo: true })}
${section('Робота', html`<div class="list">${item('/recipes', 'book', 'Рецепти й торти', 'Склад на 1 кг, ціни за кг, архів')}${item('/prices', 'receipt', 'Ціни продуктів', 'Lidl Plus, чеки, історія цін')}
${item('/receipts', 'receipt', 'Чеки', 'Завантажити чек, Lidl Plus')}${item('/clients', 'people', 'Клієнти', 'Нотатки, обʼєднання, експорт і стирання')}${item('/analytics', 'chart', 'Аналітика', 'Прибуток, торти, місяці')}</div>`)}
${section('Налаштування', html`<div class="list">${item('/more/settings', 'gear', 'Налаштування', 'Ціни, нагадування, ШІ-бюджет')}${item('/more/connections', 'link', 'Підключення', 'Telegram, WhatsApp, Instagram, Lidl Plus, lidl.pt')}
${item('/more/devices', 'people', 'Пристрої й пароль', 'Хто має доступ')}</div>`)}
<div class="card hstack between" id="ai"><span><span class="label">ШІ цього місяця</span><br><strong class="num">${eur(b.spentCents)}</strong> <span class="muted">з ${eur(b.budgetCents)}</span></span>
${b.level === 'over100' ? chip(`перевищено на ${eur(b.overCents)}`, 'alert') : b.level === 'warn80' ? chip('80% бюджету', 'warn') : chip('у межах', 'ok')}</div>
${postButton('/logout', 'Вийти', { block: true })}`;
    return sendHtml(reply, shell(db, { title: 'Ще', active: 'more', body, toast: q(req).t }));
  });

  // ---------- settings (A104)
  // USD→EUR: the daily ECB rate, or the owner's fixed one (spec 2026-12-18 decision 13)
  const rateBlock = (s: Settings, errors: FieldErr[]) => {
    const r = rateSource(db);
    const shown = String(s.usdToEur).replace('.', ',');
    const from = r.fixed ? 'фіксований курс' : r.date ? `ЄЦБ, ${r.date.split('-').reverse().join('.')}` : 'типовий, поки ЄЦБ не відповів';
    return html`<p style="margin:0" id="fx-now">Курс USD→EUR: <strong class="num">1 $ = ${shown} €</strong> <span class="muted small">(${from})</span></p>
${field({ name: 'usdToEur', label: 'Фіксований курс замість щоденного, €', value: r.fixed ? shown : '', errors, inputmode: 'decimal', optional: true, hint: 'Порожньо — щодня курс Європейського центрального банку. OpenAI рахує в доларах.' })}`;
  };
  // Абелінья's voice (ElevenLabs): the key lives only on the server; the voice is picked here
  const voiceSection = (s: Settings, errors: FieldErr[]) => {
    const cands = kvGet<VoiceCandidate[]>(db, 'voice_candidates', []);
    const key = !!ctx.cfg.elevenKey;
    return section('Абелінья — голос', html`<div class="card pad stack" id="voice"><input type="hidden" name="voiceForm" value="1">
${key ? '' : html`<p class="small muted" style="margin:0">Ключ ElevenLabs не задано — Абелінья відповідає лише текстом. Як додати ключ — в інструкції для адміністратора.</p>`}
<label class="check"><input type="checkbox" name="voiceOn" value="1" ${s.voiceOn ? raw('checked') : ''}> Абелінья говорить уголос</label>
<p style="margin:0">Голос: <strong>${s.voiceName || (s.voiceId ? 'обрано' : 'ще не обрано')}</strong></p>
${key && paidVoiceSilent(db, s.voiceId) ? html`<p class="small" style="margin:0" id="voice-silent" role="status">Абелінья мовчить: обраний голос потребує платного тарифу ElevenLabs — оберіть інший.</p>` : ''}
${key && historyDenied(db) ? html`<p class="small" style="margin:0" id="voice-history">Ключ ElevenLabs не має дозволу на історію: Абелінья говорить, але її фрази не видаляються з історії ElevenLabs. Дайте ключу дозвіл «History» (читання й запис).</p>` : ''}
${key ? html`<div class="hstack">${button('Підібрати голос', { formaction: '/more/voice/voices', sm: true })}</div>` : ''}
${cands.some((c) => c.kind !== 'premade') ? html`<p class="small muted" style="margin:0" id="voice-library-note">Голоси з бібліотеки ElevenLabs працюють лише на платному тарифі.</p>` : ''}
${cands.length ? html`<ul class="list voice-cands">${cands.map((c, i) => html`<li class="row"><span class="grow"><strong>${c.name}</strong>${c.description ? html`<span class="sub">${c.description}</span>` : ''}<span class="sub">${c.kind === 'premade' ? 'Стандартний голос' : 'Бібліотека · лише платний тариф'}</span></span>
<button class="btn sm ghost" type="button" data-action="voice-sample" data-voice-sample="${i}">Прослухати</button>${button(s.voiceId && s.voiceSource === c.voiceId ? 'Обрано' : 'Обрати', { formaction: '/more/voice/pick', name: 'pick', value: String(i), sm: true })}</li>`)}</ul>` : ''}
<div class="grid2"><div class="field"><label for="f-ttsModel">Модель голосу</label><select id="f-ttsModel" name="ttsModel">${(['eleven_multilingual_v2', 'eleven_flash_v2_5', 'eleven_v3'] as const).map((m) => html`<option value="${m}" ${s.ttsModel === m ? raw('selected') : ''}>${TTS_MODELS[m]}</option>`)}</select></div>
${field({ name: 'ttsEurPer1000', label: 'Ціна ElevenLabs за 1000 символів, €', value: String(s.ttsEurPer1000).replace('.', ','), errors, inputmode: 'decimal', hint: 'За вашим тарифом. Іде в той самий бюджет ШІ; на 100 % бюджету Абелінья замовкає.' })}</div>
<label class="check"><input type="checkbox" name="ttsZeroRetention" value="1" ${s.ttsZeroRetention ? raw('checked') : ''}> Нульове зберігання (лише якщо ваш тариф ElevenLabs це дозволяє)</label>
<details class="tech"><summary>Для налаштування</summary>${field({ name: 'voiceId', label: 'ID голосу ElevenLabs', value: s.voiceId, errors, optional: true, autocomplete: 'off' })}</details></div>`);
  };
  const settingsForm = (s: Settings, errors: FieldErr[] = []) => {
    const b = budgetState(db, ctx.now());
    const f = (name: keyof Settings, label: string, v: unknown, extra: Partial<Parameters<typeof field>[0]> = {}) => field({ name, label, value: String(v), errors, inputmode: 'decimal', ...extra });
    return html`${topbar('Налаштування', { back: '/more' })}${errorSummary(errors)}
<form method="post" action="/more/settings" class="stack">
${section('Ціни', html`<div class="card pad stack">
${s.packaging.map((p, i) => html`<div class="grid2">${field({ name: `pack_label_${i}`, label: `Упаковка ${i + 1}: назва`, value: p.label, errors })}${field({ name: `pack_price_${i}`, label: 'Ціна для клієнта, €', value: (p.priceCents / 100).toFixed(2).replace('.', ','), errors, inputmode: 'decimal' })}</div>`)}
<div class="grid2">${f('decorMinCents', 'Декор від, €', (s.decorMinCents / 100).toFixed(2).replace('.', ','))}${f('decorCostPct', 'Матеріали декору, % від ціни', s.decorCostPct)}</div>
${f('prepayPct', 'Передоплата, %', s.prepayPct)}</div>`)}
${section('Нагадування', html`<div class="card pad stack"><div class="grid2">${f('weightPushTime', 'Питати вагу о', s.weightPushTime, { type: 'time', inputmode: undefined })}${f('morningTime', 'Ранкові нагадування о', s.morningTime, { type: 'time', inputmode: undefined })}</div>
<label class="check"><input type="checkbox" name="remindToday" value="1" ${s.remindToday ? raw('checked') : ''}> «Сьогодні видача» зранку</label>
<label class="check"><input type="checkbox" name="remindPrepay" value="1" ${s.remindPrepay ? raw('checked') : ''}> «Передоплата не надійшла» через добу</label>
<label class="check"><input type="checkbox" name="remindAnniversary" value="1" ${s.remindAnniversary ? raw('checked') : ''}> «Рік тому замовляли» за 7 днів</label>
<button class="btn" type="button" data-push-enable data-key="${ctx.cfg.vapidPublic}">${icon('bell', 18)} Увімкнути сповіщення</button><span class="small muted" data-push-state></span>
<details id="install-iphone"><summary>Як встановити на iPhone</summary>${installSteps()}</details></div>`)}
${section('Навантаження й ціни', html`<div class="card pad stack"><div class="grid2">${f('weeklyNormKg', 'Норма на тиждень, кг', String(s.weeklyNormKg).replace('.', ','))}${f('staleDays', '«Давно не оновлювались», днів', s.staleDays)}</div>
${f('priceRiseThresholdPct', 'Підказка підняти ціну, коли зростання зʼїдає ≥ % маржі', String(s.priceRiseThresholdPct).replace('.', ','))}
${f('mergeHintBelowG', 'Підказка обʼєднати: замовлення менше ніж, кг', String(s.mergeHintBelowG / 1000).replace('.', ','), { hint: 'Маленьке замовлення на той самий торт і дату, що вже є, позначається «можна обʼєднати». 0 — вимкнено.' })}</div>`)}
${section('ШІ та канали', html`<div class="card pad stack" id="ai"><p style="margin:0">Цього місяця: <strong class="num">${eur(b.spentCents)}</strong> з ${eur(b.budgetCents)} · разові задачі ${eur(b.oneOffCents)}
${b.level === 'over100' ? html` · ${chip(`перевищено на ${eur(b.overCents)}`, 'alert')}` : ''}</p>
${f('aiBudgetEur', 'Бюджет ШІ на місяць, €', String(s.aiBudgetEur).replace('.', ','))}
<div class="grid2">${f('modelFast', 'Модель швидка (пошук домовленостей)', s.modelFast, { inputmode: undefined, autocomplete: 'off', hint: 'OpenAI, напр. gpt-6-luna' })}${f('modelSmart', 'Модель розумна (відповіді, чеки)', s.modelSmart, { inputmode: undefined, autocomplete: 'off', hint: 'OpenAI, напр. gpt-6.2-sol' })}</div>
<div class="grid2">${f('jevThreshold', 'Поріг Jev', String(s.jevThreshold).replace('.', ','), { hint: 'Від 0 до 1. OpenAI перевіряє переписку, коли Jev оцінює «домовились» або «зміна чи оплата» не нижче порогу. Низький поріг — менше пропущених замовлень.' })}${f('jevUsdPerMTok', 'Jev: $ за 1 млн токенів', String(s.jevUsdPerMTok).replace('.', ','), { hint: 'Ціна TypeSafe за вхідні токени; вихідні безкоштовні.' })}</div>
${rateBlock(s, errors)}
<div class="grid2">${f('igStandardHours', 'Instagram: звичайне вікно, год', s.igStandardHours)}${f('igHumanAgentDays', 'Instagram: HUMAN_AGENT, днів', s.igHumanAgentDays)}</div>
<div class="grid2">${f('waDelayMinMs', 'WhatsApp: пауза від, мс', s.waDelayMinMs)}${f('waDelayMaxMs', 'WhatsApp: пауза до, мс', s.waDelayMaxMs)}</div></div>`)}
${voiceSection(s, errors)}
${button('Зберегти налаштування', { kind: 'primary', block: true })}</form>`;
  };
  app.get('/more/settings', async (req, reply) => sendHtml(reply, shell(db, { title: 'Налаштування', active: 'more', body: settingsForm(getSettings(db)), toast: q(req).t })));
  app.post('/more/settings', async (req, reply) => {
    const b = body(req);
    const cur = getSettings(db);
    const num = (k: string) => (b[k] === undefined ? undefined : Number(String(b[k]).replace(',', '.').replace(/\s/g, '')));
    const cents = (k: string) => { const v = num(k); return v === undefined ? undefined : Math.round(v * 100); };
    const kgToG = (k: string) => { if (b[k] !== undefined && !String(b[k]).trim()) return NaN; const v = num(k); return v === undefined ? undefined : Number.isFinite(v) ? Math.round(v * 1000) : v; };
    const patch: Record<string, unknown> = {
      packaging: cur.packaging.map((p, i) => ({ label: (b[`pack_label_${i}`] ?? p.label).trim(), priceCents: cents(`pack_price_${i}`) ?? p.priceCents, costCents: p.costCents })),
      decorMinCents: cents('decorMinCents'), decorCostPct: num('decorCostPct'), prepayPct: num('prepayPct'),
      weightPushTime: b.weightPushTime, morningTime: b.morningTime, remindToday: b.remindToday === '1', remindPrepay: b.remindPrepay === '1', remindAnniversary: b.remindAnniversary === '1',
      weeklyNormKg: num('weeklyNormKg'), staleDays: num('staleDays'), mergeHintBelowG: kgToG('mergeHintBelowG'), priceRiseThresholdPct: num('priceRiseThresholdPct'), aiBudgetEur: num('aiBudgetEur'),
      modelFast: b.modelFast?.trim(), modelSmart: b.modelSmart?.trim(), usdToEur: num('usdToEur'), jevThreshold: num('jevThreshold'), jevUsdPerMTok: num('jevUsdPerMTok'),
      ...(b.voiceForm === '1' ? { voiceOn: b.voiceOn === '1', ttsZeroRetention: b.ttsZeroRetention === '1', ttsModel: b.ttsModel, ttsEurPer1000: num('ttsEurPer1000'),
        ...(b.voiceId !== undefined && b.voiceId.trim() !== cur.voiceId ? { voiceId: b.voiceId.trim(), voiceName: '', voiceSource: '' } : {}) } : {}),
      igStandardHours: num('igStandardHours'), igHumanAgentDays: num('igHumanAgentDays'), waDelayMinMs: num('waDelayMinMs'), waDelayMaxMs: num('waDelayMaxMs'),
    };
    for (const k of Object.keys(patch)) if (patch[k] === undefined) delete patch[k];
    // an empty «Фіксований курс» = back to the daily ECB rate
    const unfix = b.usdToEur !== undefined && !String(b.usdToEur).trim();
    if (unfix) delete patch.usdToEur;
    try {
      db.transaction(() => { saveSettings(db, patch as Partial<Settings>); if (unfix) clearSetting(db, 'usdToEur'); })();
      return see(reply, '/more/settings?t=saved');
    }
    catch (e) {
      const errors: FieldErr[] = e instanceof Error && 'issues' in e
        ? ((e as unknown as { issues: { path: (string | number)[]; message: string }[] }).issues).map((i) => ({ field: String(i.path[0] ?? 'form'), message: `Перевірте поле «${LABELS[String(i.path[0])] ?? i.path[0]}»` }))
        : fieldErrors(e).errors;
      return sendHtml(reply, shell(db, { title: 'Налаштування', active: 'more', error: true, body: settingsForm({ ...cur, ...(patch as Partial<Settings>) } as Settings, errors) }), 400);
    }
  });

  // ---------- devices & password (A73)
  const devicesPage = (req: Req, errors: FieldErr[] = []) => {
    const devs = listDevices(db);
    const mine = req.session?.deviceHash;
    return html`${topbar('Пристрої й пароль', { back: '/more' })}${errorSummary(errors)}
${section('Пристрої з доступом', html`<div class="list">${devs.map((d) => html`<div class="row"><span class="grow"><strong>${d.label}</strong>${d.id_hash === mine ? html` ${chip('цей пристрій', 'ok')}` : ''}
<span class="sub">Довірений з ${ukDayShort(localDate(d.trusted_at))}${d.last_seen ? html` · востаннє ${ukDayShort(localDate(d.last_seen))}` : ''}</span></span>
${postButton(`/more/devices/${d.id_hash.slice(0, 16)}/revoke`, 'Відʼєднати', { kind: 'danger', sm: true, confirm: 'Відʼєднати цей пристрій? Він вийде одразу.' })}</div>`)}</div>`)}
${section('Змінити пароль', html`<form method="post" action="/more/password" class="card pad stack">
${field({ name: 'current', label: 'Поточний пароль', type: 'password', errors, autocomplete: 'current-password' })}
${field({ name: 'next', label: 'Новий пароль (від 12 символів)', type: 'password', errors, autocomplete: 'new-password' })}
${button('Змінити пароль', { kind: 'primary' })}<span class="small muted">Усі інші пристрої вийдуть.</span></form>`)}`;
  };
  app.get('/more/devices', async (req, reply) => sendHtml(reply, shell(db, { title: 'Пристрої', active: 'more', body: devicesPage(req), toast: q(req).t })));
  app.post('/more/devices/:prefix/revoke', async (req, reply) => {
    const prefix = String((req.params as { prefix: string }).prefix);
    if (!/^[0-9a-f]{16}$/.test(prefix)) return see(reply, '/more/devices');
    const d = listDevices(db).find((x) => x.id_hash.startsWith(prefix));
    if (d) revokeDevice(db, d.id_hash, ctx.now());
    if (d && d.id_hash === req.session?.deviceHash) return see(reply, '/login');
    return see(reply, '/more/devices?t=revoked');
  });
  app.post('/more/password', async (req, reply) => {
    const b = body(req);
    try { await changePassword(db, b.current ?? '', b.next ?? '', req.session!.idHash, ctx.now()); return see(reply, '/more/devices?t=password'); }
    catch (e) {
      if (!(e instanceof AuthError)) throw e;
      return sendHtml(reply, shell(db, { title: 'Пристрої', active: 'more', error: true, body: devicesPage(req, [{ field: e.code === 'weak' ? 'next' : 'current', message: e.message }]) }), 400);
    }
  });

  // ---------- connections
  /** The Lidl shop by name and address (owner 2026-12-16: a code like PT0516 says nothing to a person). app.js makes the select searchable. */
  const lidlStoreField = (errors: FieldErr[], selected: string) => {
    const stores = lidlStores(db); const cur = stores.find((s) => s.key === selected);
    const err = errors.find((e) => e.field === 'storeId');
    const errLine = err ? html`<span class="err" id="e-storeId">${err.message}</span>` : '';
    if (!stores.length) {
      return html`<div class="field" id="f-storeId" tabindex="-1"><strong class="small">Магазин Lidl</strong><span class="small muted">${selected ? 'Магазин вибрано, але Lidl зараз не віддає його назву. Усе працює, назва зʼявиться пізніше.' : 'Не вдалося завантажити магазини Lidl. Натисніть «Оновити списки з Lidl Plus» трохи пізніше.'}</span>${errLine}</div>`;
    }
    const where = (s: { address: string; city: string }) => [s.address, s.city].filter(Boolean).join(', ');
    return html`<div class="field"><label for="f-storeId">Магазин Lidl</label>
<select id="f-storeId" name="storeId" data-store-picker aria-describedby="w-storeId h-storeId${err ? ' e-storeId' : ''}" ${err ? raw('aria-invalid="true"') : ''}><option value="">— оберіть магазин —</option>${stores.map((s) => html`<option value="${s.key}" data-name="${s.name}" data-where="${where(s)}" ${s === cur ? raw('selected') : ''}>${s.name} · ${where(s)}</option>`)}</select>
<span class="small" data-store-where id="w-storeId" lang="pt">${cur ? where(cur) : ''}</span><span class="small muted" id="h-storeId">У цьому магазині CRM шукає товари й ціни Lidl.</span>${errLine}</div>`;
  };
  /** Lidl Plus «Lista de compras»: which list and which store the «Відправити в Lidl Plus» button writes to (spec §3). */
  const lidlListCard = (errors: FieldErr[], input: { listId?: string; storeId?: string }) => {
    const cfg = lidlConfig(db); const cache = lidlListsCache(db);
    const hasToken = !!secretGet(db, ctx.secretKey, 'lidl_refresh_token');
    const listErr = errors.find((e) => e.field === 'listId'); const loadErr = errors.find((e) => e.field === 'lists');
    const selected = input.listId ?? cfg.listId ?? cache?.lists[0]?.id ?? '';
    return html`<div class="card pad stack" id="lidl-list">
<div class="between"><strong>Список покупок Lidl Plus</strong>${cfg.listId ? chip(cfg.listTitle ?? 'вибрано', 'ok') : chip('не вибрано')}</div>
<p class="small muted" style="margin:0">Кнопка «Відправити в Lidl Plus» на сторінці «Закупи» додає в цей список товари Lidl, які ще треба купити, і прибирає додані нею, коли вони вже не потрібні. Ваші власні товари й те, що ви відмітили в застосунку, CRM не чіпає.</p>
${hasToken ? html`<form method="post" action="/more/connections/lidl/lists" class="inline" id="f-lists">${button(cache ? 'Оновити списки з Lidl Plus' : 'Завантажити списки з Lidl Plus', { sm: true })}</form>${loadErr ? html`<span class="err" id="e-lists">${loadErr.message}</span>` : ''}`
      : html`<p class="small muted" style="margin:0">Спершу треба підключити Lidl Plus (вище).</p>`}
${cache ? html`<form method="post" action="/more/connections/lidl/shopping" class="stack">
${cache.lists.length ? chipRadios({ name: 'listId', legend: 'Список у Lidl Plus', options: cache.lists.map((l) => [l.id, l.title, `${l.itemsCount} поз.`] as [string, string, string]), selected, id: 'f-listId' })
        : html`<p class="small" style="margin:0">У Lidl Plus немає жодного списку — створіть його в застосунку й натисніть «Оновити списки».</p>`}
${listErr ? html`<span class="err" id="e-listId">${listErr.message}</span>` : ''}
${lidlStoreField(errors, input.storeId ?? cfg.storeId ?? cache.favoriteStore ?? '')}
${button('Зберегти список і магазин')}</form>` : ''}</div>`;
  };
  /** What only the person who sets the CRM up needs (tokens, ids, codes): folded, open only when a field in it has an error. */
  const techDetails = (open: boolean, inner: Raw) => html`<details class="tech" ${open ? raw('open') : ''}><summary>Для налаштування</summary><div class="stack">${inner}</div></details>`;
  /** Jev decision model (spec §8): not set / working / error, one status (the last outcome), and a live key check. */
  const jevCard = (errors: FieldErr[]) => {
    const st = jevStatus(db); const has = !!ctx.jev;
    const paused = jevPausedUntil(db) > ctx.now();
    const err = errors.find((e) => e.field === 'jev');
    const label = !has ? chip('не підключено') : st?.status === 'error' ? chip('помилка', 'alert') : st?.status === 'ok' ? chip('працює', 'ok') : chip('підключено');
    return html`<div class="card pad stack" id="jev"><div class="between"><strong>Jev — «договорились?»</strong>${label}</div>
<p class="small muted" style="margin:0">${has ? 'Jev спершу дивиться, чи в новій переписці домовились про торт, і лише тоді OpenAI складає замовлення. Так ШІ коштує дешевше. Наскільки він суворий — у Налаштуваннях → ШІ.' : 'Замовлення в чатах шукає OpenAI — усе працює. Jev лише робить це дешевшим.'}</p>
${has && st?.status === 'error' ? html`<p class="small" style="margin:0" data-jev-error>Jev не відповів ${ukDayShort(localDate(st.at))} о ${localTime(st.at)}. Поки він не працює, кожну переписку перевіряє OpenAI.</p>` : ''}
${has && paused ? html`<p class="small" style="margin:0">Jev просить почекати до ${localTime(jevPausedUntil(db))} — до того часу перевіряє OpenAI.</p>` : ''}
${has ? html`<form method="post" action="/more/connections/jev/check" class="inline">${button('Перевірити звʼязок', { sm: true })}</form>` : ''}
${err ? html`<span class="err" id="e-jev">${err.message}</span>` : ''}
${!has || st?.status === 'error' ? techDetails(false, html`<p class="small muted" style="margin:0">${has ? html`Код помилки: <code>${st?.err ?? ''}</code>. Ключ на сервері: <code>TYPESAFE_API_KEY</code>.` : html`Ключ TypeSafe AI задається на сервері: <code>TYPESAFE_API_KEY</code>.`}</p>`) : ''}</div>`;
  };
  /** «Пошук фото в інтернеті»: the key of the picture search service (SerpApi). It is stored encrypted and never shown again. */
  const photoSearchCard = (errors: FieldErr[]) => {
    const has = !!secretGet(db, ctx.secretKey, 'photo_search_key'); const st = has ? searchState(db)?.status ?? 'ok' : null;
    const form = html`<form method="post" action="/more/connections/photo-search" class="stack">${field({ name: 'photoKey', label: has ? 'Новий ключ' : 'Ключ', type: 'password', autocomplete: 'off', errors, hint: 'Після збереження ключ більше не показується.' })}${button('Зберегти', { kind: has ? '' : 'primary' })}</form>`;
    const steps = html`<ol class="isteps small"><li>Відкрийте <a href="https://serpapi.com/users/sign_up" target="_blank" rel="noopener noreferrer">сторінку реєстрації SerpApi</a> і створіть безкоштовний обліковий запис.</li><li>Підтвердьте пошту й телефон, якщо сайт попросить.</li><li>Відкрийте <a href="https://serpapi.com/manage-api-key" target="_blank" rel="noopener noreferrer">сторінку з ключем</a>, скопіюйте ключ і вставте його сюди.</li></ol>`;
    return html`<div class="card pad stack" id="photo-search">
<div class="between"><strong>Пошук фото в інтернеті</strong>${st === null ? chip('не підключено') : st === 'key' ? chip('ключ не підходить', 'alert') : st === 'quota' ? chip('пошуки закінчилися', 'alert') : chip('працює', 'ok')}</div>
<p class="small ${st === 'key' || st === 'quota' ? '' : 'muted'}" style="margin:0">${st === null ? 'Щоб замінити невдале фото товару гарним з інтернету. Безкоштовно 250 пошуків на місяць.'
      : st === 'key' ? 'Сервіс пошуку не прийняв ключ. Вставте новий ключ або приберіть старий.'
      : st === 'quota' ? 'Безкоштовні пошуки на цей місяць закінчилися. Коли почнеться новий місяць, пошук запрацює сам.'
      : 'Кнопка «Знайти фото в інтернеті» є на сторінці кожного товару. Назовні йде лише назва товару.'}</p>
${has && st !== 'key' ? html`<details ${errors.some((e) => e.field === 'photoKey') ? raw('open') : ''}><summary>Замінити ключ</summary>${steps}${form}</details>` : html`${steps}${form}`}
${has ? html`<div class="conn-off">${postButton('/more/connections/photo-search/off', 'Прибрати', { kind: 'danger', sm: true, confirm: 'Прибрати ключ? Кнопка пошуку фото зникне.' })}</div>` : ''}</div>`;
  };
  const connectionsPage = async (errors: FieldErr[] = [], input: { listId?: string; storeId?: string } = {}) => {
    if (lidlListsCache(db)) await loadLidlStores(db, ctx.lidlPlus(), ctx.now(), { onlyIfMissing: true });
    const rows = new Map((db.prepare('SELECT id, status, last_error, connected_at FROM channels').all() as { id: string; status: string; last_error: string | null; connected_at: number | null }[]).map((r) => [r.id, r]));
    const login = new Map((db.prepare('SELECT channel, step, qr, error, hint, updated_at FROM channel_login').all() as { channel: string; step: string; qr: string | null; error: string | null; hint: string | null; updated_at: number }[]).map((r) => [r.channel, r]));
    const st = (id: string) => rows.get(id)?.status ?? 'disconnected';
    const stChip = (id: string) => st(id) === 'connected' ? chip('підключено', 'ok') : st(id) === 'lost' ? chip('зʼєднання втрачено', 'alert') : chip('не підключено');
    const tg = login.get('telegram'); const wa = login.get('whatsapp');
    const qrSvg = !!wa?.qr && wa.step === 'qr';
    const lidl = kvGet<{ status?: string; lastSync?: number } | null>(db, 'lidl', null);
    const lidlState = !secretGet(db, ctx.secretKey, 'lidl_refresh_token') ? 'none' : lidl?.status === 'expired' ? 'expired' : lidl?.status === 'ok' ? 'ok' : 'saved';
    const bad = (f: string) => errors.some((e) => e.field === f);
    const card = (id: string, inner: Raw) => html`<div class="card pad stack" id="${id}"><div class="between">${channelTag(id)}${stChip(id)}</div>${inner}</div>`;
    const tgStep = tg?.step ?? '';
    // a connected channel's card says what is going on (owner 2026-12-14: «подключенные карточки выглядят пустыми»)
    const liveInfo = (id: string) => {
      const since = rows.get(id)?.connected_at;
      const c = db.prepare('SELECT COUNT(*) AS n, MAX(last_message_at) AS last FROM chats WHERE channel = ? AND erased = 0 AND hidden = 0').get(id) as { n: number; last: number | null };
      const when = (t: number) => (localDate(t) === localDate(ctx.now()) ? `сьогодні о ${localTime(t)}` : `${ukDayShort(localDate(t))}, ${localTime(t)}`);
      return html`<dl class="connfacts">
${since ? html`<div><dt>Підключено</dt><dd>${when(since)}</dd></div>` : ''}
<div><dt>Чатів</dt><dd class="num">${c.n}</dd></div>
<div><dt>Останнє повідомлення</dt><dd>${c.last ? when(c.last) : '—'}</dd></div></dl>
<p class="small muted" style="margin:0">Нові повідомлення зʼявляються в «Чати» одразу.</p>
<a class="btn sm" href="/chats?channel=${id}">Відкрити чати</a>`;
    };
    const disconnect = (id: string, label: string) => html`<div class="conn-off">${postButton(`/more/connections/${id}/disconnect`, 'Відключити', { kind: 'danger', sm: true, confirm: `Відключити ${label}?` })}</div>`;
    const tgAgain = postButton('/more/connections/telegram/start', 'Почати знову', { sm: true });
    const tgNote = tg?.error && (tgStep === 'error' || tgStep.startsWith('need_')) ? html`<p class="err" role="alert" style="margin:0">${tgError(tg.error)}</p>` : '';
    return html`${topbar('Підключення', { back: '/more' })}${errorSummary(errors)}
${section('Канали', html`<div class="grid-cards conn">
${card('telegram', html`${tgNote}${tgStep === 'need_phone' ? html`<form method="post" action="/more/connections/telegram/field" class="stack"><input type="hidden" name="field" value="phone">${field({ name: 'value', label: 'Номер телефону Telegram', type: 'tel', autocomplete: 'tel', hint: 'З кодом країни, напр. +351 912 345 678', errors })}${button('Далі', { kind: 'primary' })}</form>${tgAgain}`
      : tgStep === 'need_code' ? html`<form method="post" action="/more/connections/telegram/field" class="stack"><input type="hidden" name="field" value="code">${field({ name: 'value', label: 'Код з Telegram', inputmode: 'numeric', autocomplete: 'one-time-code', hint: 'Прийде в застосунок Telegram від «Telegram». Нікому його не пересилайте — Telegram тоді скасує код.', errors })}${button('Підтвердити', { kind: 'primary' })}</form><p class="small muted" style="margin:0">Код не прийшов або помилилися номером? Почніть знову: введете номер, і Telegram надішле новий код.</p>${tgAgain}`
      : tgStep === 'need_password' ? html`<form method="post" action="/more/connections/telegram/field" class="stack"><input type="hidden" name="field" value="password"><p class="small" style="margin:0">Код прийнято. У вашому Telegram увімкнено двоетапну перевірку — потрібен її хмарний пароль (не код з повідомлення і не пароль від CRM).</p>${field({ name: 'value', label: 'Пароль двоетапної перевірки', type: 'password', autocomplete: 'new-password', hint: tg?.hint ? `Підказка до пароля: ${tg.hint}` : 'Telegram → Налаштування → Конфіденційність → Двоетапна перевірка.', errors })}${button('Підтвердити', { kind: 'primary' })}</form>${tgAgain}`
      : tgStep.startsWith('check_') ? html`<p class="small muted" style="margin:0" role="status" data-reload-in="3000">Перевіряємо в Telegram… сторінка оновиться сама.</p><a class="btn sm" href="/more/connections#telegram">Оновити</a>${tgAgain}`
      : st('telegram') === 'connected' ? html`${liveInfo('telegram')}${disconnect('telegram', 'Telegram')}`
      : html`${tgStep === 'start' ? html`<p class="small muted" style="margin:0" role="status" data-reload-in="3000">Запускаємо… сторінка оновиться сама.</p>` : ''}${postButton('/more/connections/telegram/start', tgStep === 'error' ? 'Спробувати ще раз' : 'Підключити Telegram', { kind: 'primary' })}`}`)}
${card('whatsapp', html`${wa?.error && wa.step === 'error' && st('whatsapp') !== 'connected' ? html`<p class="err" role="alert" style="margin:0">${tgError(wa.error)}</p>` : ''}${qrSvg && st('whatsapp') !== 'connected' ? html`<p class="small" style="margin:0">WhatsApp → Повʼязані пристрої → Повʼязати пристрій, і відскануйте:</p><img class="qr" src="/more/connections/whatsapp/qr.svg?t=${wa?.updated_at ?? 0}" data-qr-live alt="QR-код для WhatsApp (оновлюється сам)" width="240" height="240"><p class="small muted" style="margin:0">Код оновлюється сам кожні кілька секунд.</p>`
      : st('whatsapp') === 'connected' ? html`${liveInfo('whatsapp')}<p class="small muted" style="margin:0">Надсилання — лише по одному повідомленню за натиском, з паузою «друкує…».</p>${disconnect('whatsapp', 'WhatsApp')}`
      : wa?.step === 'start' ? html`<p class="small muted" style="margin:0" role="status" data-reload-in="3000">Готуємо QR-код… зʼявиться тут сам за кілька секунд.</p>${ctx.now() - wa.updated_at > 30_000 ? postButton('/more/connections/whatsapp/start', 'Почати знову', { sm: true }) : ''}`
      : html`${postButton('/more/connections/whatsapp/start', wa?.step === 'error' ? 'Спробувати ще раз' : 'Підключити WhatsApp', { kind: 'primary' })}<p class="small muted" style="margin:0">Надсилання — лише по одному повідомленню за натиском, з паузою «друкує…».</p>`}`)}
${card('instagram', html`${st('instagram') === 'connected' ? html`${liveInfo('instagram')}${disconnect('instagram', 'Instagram')}`
      : html`<p class="small muted" style="margin:0">${st('instagram') === 'lost' ? 'Instagram просить увійти знову: нові повідомлення не надходять.' : 'Повідомлення з Instagram зараз не надходять у «Чати».'} Підключає той, хто налаштовував CRM.</p>`}
${techDetails(bad('token') || bad('selfId'), html`<form method="post" action="/more/connections/instagram" class="stack">
${field({ name: 'token', label: 'Токен Instagram API (Instagram Login)', type: 'password', errors, hint: 'Професійний акаунт. Токен зберігається зашифрованим і діє 60 днів.' })}
${field({ name: 'selfId', label: 'ID Instagram-акаунта', errors, optional: true })}${button('Зберегти')}</form>
<p class="small muted" style="margin:0">Webhook: <code>${ctx.cfg.publicOrigin}/webhooks/instagram</code></p>`)}`)}
</div>`)}
${section('ШІ', jevCard(errors))}
${section('Фото товарів', photoSearchCard(errors))}
${section('Lidl Plus', html`<div class="card pad stack" id="lidl">
<div class="between"><strong>Lidl Plus</strong>${lidlState === 'expired' ? chip('потрібно увійти знову', 'alert') : lidlState === 'ok' ? chip('працює', 'ok') : lidlState === 'saved' ? chip('підключено') : chip('не підключено')}</div>
<p class="small ${lidlState === 'expired' ? '' : 'muted'}" style="margin:0">${lidlState === 'expired' ? 'Lidl Plus більше не впускає CRM: чеки й ціни не оновлюються самі. Доступ поновлює той, хто налаштовував CRM. Ціни поки можна вводити вручну або з фото чека.'
    : lidlState === 'none' ? 'З Lidl Plus чеки й ціни приходять самі. Підключає той, хто налаштовував CRM. Ціни можна вводити й вручну або з фото чека.'
    : 'Чеки й ціни з Lidl Plus приходять самі.'}</p>
${techDetails(bad('refreshToken'), html`<form method="post" action="/more/connections/lidl" class="stack">
${field({ name: 'refreshToken', label: 'Refresh token Lidl Plus', type: 'password', errors, hint: 'Новий токен замінює збережений. Зберігається зашифрованим.' })}
${button('Зберегти')}</form>`)}</div>
${lidlListCard(errors, input)}`)}`;
  };
  // the WhatsApp QR changes every ~20 s: the page reloads this image in place (app.js), 404 once there is none any more
  app.get('/more/connections/whatsapp/qr.svg', async (_req, reply) => {
    const r = db.prepare("SELECT l.qr, c.status FROM channel_login l LEFT JOIN channels c ON c.id = l.channel WHERE l.channel = 'whatsapp' AND l.step = 'qr'").get() as { qr: string | null; status: string | null } | undefined;
    reply.header('cache-control', 'no-store');
    if (!r?.qr || r.status === 'connected') return reply.code(404).type('text/plain').send('no qr');
    return reply.type('image/svg+xml').send(await QRCode.toString(r.qr, { type: 'svg', margin: 1, width: 240 }));
  });
  app.get('/more/connections', async (req, reply) => sendHtml(reply, shell(db, { title: 'Підключення', active: 'more', body: await connectionsPage(), toast: q(req).t })));
  const CH = /^(telegram|whatsapp|instagram)$/;
  app.post('/more/connections/:ch/start', async (req, reply) => {
    const ch = String((req.params as { ch: string }).ch);
    if (!CH.test(ch) || ch === 'instagram') return see(reply, '/more/connections');
    // a second press (an old page) must not wipe a QR that is waiting to be scanned
    if (ch === 'whatsapp' && db.prepare("SELECT 1 FROM channel_login WHERE channel = 'whatsapp' AND step = 'qr' AND qr IS NOT NULL AND updated_at > ?").get(ctx.now() - 60_000)) return see(reply, '/more/connections#whatsapp');
    newLoginAttempt(db, ch, ctx.now()); // first: from here on the previous connection writes nothing
    db.prepare(`INSERT INTO channel_login(channel, step, updated_at) VALUES (?, 'start', ?) ON CONFLICT(channel) DO UPDATE SET step = 'start', qr = NULL, error = NULL, phone_enc = NULL, code_enc = NULL, password_enc = NULL, updated_at = excluded.updated_at`).run(ch, ctx.now());
    return see(reply, `/more/connections#${ch}`);
  });
  app.post('/more/connections/telegram/field', async (req, reply) => {
    const b = body(req);
    const f = b.field;
    // the 2FA password goes to Telegram exactly as typed; phone and code are trimmed
    const value = f === 'password' ? String(b.value ?? '') : String(b.value ?? '').trim();
    if (!['phone', 'code', 'password'].includes(f) || !value.trim() || value.length > 100) return sendHtml(reply, shell(db, { title: 'Підключення', active: 'more', error: true, body: await connectionsPage([{ field: 'value', message: 'Заповніть поле' }]) }), 400);
    // only the field the login is asking for right now: a double or stale submit stores nothing.
    // check_<field>: the form does not come back while the worker hands the answer to Telegram (it polls every second)
    db.prepare(`UPDATE channel_login SET ${f}_enc = ?, step = ?, error = NULL, updated_at = ? WHERE channel = 'telegram' AND step = ?`)
      .run(encrypt(value, ctx.secretKey), `check_${f}`, ctx.now(), `need_${f}`);
    return see(reply, '/more/connections#telegram');
  });
  app.post('/more/connections/:ch/disconnect', async (req, reply) => {
    const ch = String((req.params as { ch: string }).ch);
    if (!CH.test(ch)) return see(reply, '/more/connections');
    newLoginAttempt(db, ch, ctx.now());
    db.prepare("UPDATE channels SET status = 'disconnected', session_enc = NULL, lost_at = NULL WHERE id = ?").run(ch);
    db.prepare("INSERT INTO channel_login(channel, step, updated_at) VALUES (?, 'stop', ?) ON CONFLICT(channel) DO UPDATE SET step = 'stop', updated_at = excluded.updated_at").run(ch, ctx.now());
    if (ch === 'instagram') secretSet(db, ctx.secretKey, 'instagram_token', null, ctx.now());
    return see(reply, '/more/connections?t=saved');
  });
  app.post('/more/connections/instagram', async (req, reply) => {
    const b = body(req);
    if (!b.token || b.token.length < 20 || b.token.length > 2000 || /\s/.test(b.token)) return sendHtml(reply, shell(db, { title: 'Підключення', active: 'more', error: true, body: await connectionsPage([{ field: 'token', message: 'Вставте токен повністю' }]) }), 400);
    secretSet(db, ctx.secretKey, 'instagram_token', b.token, ctx.now());
    const selfId = /^\d{1,30}$/.test(b.selfId ?? '') ? b.selfId : null;
    db.prepare("UPDATE channels SET status = 'connected', connected_at = ?, self_id = COALESCE(?, self_id), lost_at = NULL WHERE id = 'instagram'").run(ctx.now(), selfId);
    return see(reply, '/more/connections?t=connected');
  });
  app.post('/more/connections/lidl', async (req, reply) => {
    const b = body(req);
    if (!b.refreshToken || b.refreshToken.length < 10 || b.refreshToken.length > 4000) return sendHtml(reply, shell(db, { title: 'Підключення', active: 'more', error: true, body: await connectionsPage([{ field: 'refreshToken', message: 'Вставте refresh token' }]) }), 400);
    secretSet(db, ctx.secretKey, 'lidl_refresh_token', b.refreshToken.trim(), ctx.now());
    dropAccessToken(db, ctx.secretKey); // the next request logs in with the new token (A21)
    kvSet(db, 'lidl', { ...kvGet<Record<string, unknown>>(db, 'lidl', {}), status: 'saved' }, ctx.now());
    return see(reply, '/more/connections?t=connected');
  });
  app.post('/more/connections/photo-search', async (req, reply) => {
    const key = String(body(req).photoKey ?? '').trim();
    const no = async (message: string, status: number) => sendHtml(reply, shell(db, { title: 'Підключення', active: 'more', error: true, body: await connectionsPage([{ field: 'photoKey', message }]) }), status);
    if (!/^[\w-]{16,200}$/.test(key)) return no('Вставте ключ повністю', 400);
    let left: number | null;
    try { left = (await new SerpApiImages(key, ctx.photoSearch?.fetchFn).check(AbortSignal.timeout(15_000))).left; }
    catch (e) {
      const why = e instanceof ImageSearchError ? e.why : 'failed'; log('photo_search_key_refused', { code: why });
      return why === 'key' ? no('Ключ не підійшов. Скопіюйте його ще раз.', 400) : no('Не вдалося перевірити ключ. Спробуйте трохи пізніше.', 502);
    }
    secretSet(db, ctx.secretKey, 'photo_search_key', key, ctx.now()); noteSearchState(db, left === 0 ? 'quota' : 'ok', ctx.now());
    return see(reply, '/more/connections?t=photo_search_on#photo-search');
  });
  app.post('/more/connections/photo-search/off', async (_req, reply) => {
    secretSet(db, ctx.secretKey, 'photo_search_key', null, ctx.now());
    return see(reply, '/more/connections?t=photo_search_off#photo-search');
  });
  const lidlPage = async (reply: Rep, errors: FieldErr[], status: number, input: { listId?: string; storeId?: string } = {}) =>
    sendHtml(reply, shell(db, { title: 'Підключення', active: 'more', error: true, body: await connectionsPage(errors, input) }), status);
  app.post('/more/connections/lidl/lists', async (_req, reply) => {
    if (!secretGet(db, ctx.secretKey, 'lidl_refresh_token')) return lidlPage(reply, [{ field: 'refreshToken', message: 'Спершу треба підключити Lidl Plus' }], 400);
    try {
      const api = ctx.lidlPlus();
      const lists = await api.lists();
      const favoriteStore = normalizeStoreId(await api.favoriteStore());
      kvSet(db, 'lidl_lists', { lists, favoriteStore, at: ctx.now() }, ctx.now());
      await loadLidlStores(db, api, ctx.now());
      return see(reply, '/more/connections?t=lidl_lists#lidl-list');
    } catch (e) {
      const auth = e instanceof LidlShoppingError && e.kind === 'auth';
      if (auth) kvSet(db, 'lidl', { ...kvGet<Record<string, unknown>>(db, 'lidl', {}), status: 'expired' }, ctx.now());
      log('lidl_lists_failed', { err: e instanceof Error ? e.message : 'unknown' });
      return lidlPage(reply, [{ field: 'lists', message: auth ? 'Lidl Plus просить увійти знову. Доступ поновлює той, хто налаштовував CRM.' : 'Lidl Plus не відповідає — спробуйте пізніше' }], 502);
    }
  });
  app.post('/more/connections/lidl/shopping', async (req, reply) => {
    const b = body(req);
    const listId = typeof b.listId === 'string' ? b.listId.slice(0, 200) : '';
    const storeRaw = typeof b.storeId === 'string' ? b.storeId.slice(0, 200) : '';
    const cache = lidlListsCache(db); const list = cache?.lists.find((l) => l.id === listId);
    // the shop comes from the directory; while Lidl does not give it, the shop already in use stays
    const stores = lidlStores(db);
    const storeId = stores.length ? stores.find((s) => s.key === storeRaw)?.key ?? null : lidlConfig(db).storeId ?? cache?.favoriteStore ?? null;
    const errors: FieldErr[] = [];
    if (!list) errors.push({ field: 'listId', message: 'Оберіть список із завантажених' });
    if (!storeId) errors.push({ field: 'storeId', message: 'Оберіть магазин Lidl зі списку' });
    if (errors.length || !list || !storeId) return lidlPage(reply, errors, 400, { listId, ...(stores.length ? { storeId: storeRaw } : {}) });
    saveLidlConfig(db, { listId: list.id, listTitle: list.title, storeId }, ctx.now());
    return see(reply, '/more/connections?t=saved#lidl-list');
  });

  app.post('/more/connections/jev/check', async (_req, reply) => {
    if (!ctx.jev) return sendHtml(reply, shell(db, { title: 'Підключення', active: 'more', error: true, body: await connectionsPage([{ field: 'jev', message: 'Jev не підключено' }]) }), 400);
    try {
      await ctx.jev.check();
      setJevStatus(db, { status: 'ok', at: ctx.now() });
      return see(reply, '/more/connections?t=jev_ok#jev');
    } catch (e) {
      const code = e instanceof JevError ? e.code : 'jev_unknown';
      setJevStatus(db, { status: 'error', at: ctx.now(), err: code });
      log('jev_check_failed', { err: code });
      return sendHtml(reply, shell(db, { title: 'Підключення', active: 'more', error: true, body: await connectionsPage([{ field: 'jev', message: code === 'jev_http_401' ? 'Jev не прийняв ключ доступу. Його змінює той, хто налаштовував CRM.' : 'Jev не відповідає — спробуйте пізніше' }]) }), 502);
    }
  });

  // ---------- push (A65): the subscription arrives only from the button tap in app.js
  app.post('/push/subscribe', async (req, reply) => {
    const b = (req.body ?? {}) as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
    try { saveSubscription(db, { endpoint: String(b.endpoint ?? ''), p256dh: String(b.keys?.p256dh ?? ''), auth: String(b.keys?.auth ?? '') }, ctx.now()); }
    catch { return reply.code(400).send({ error: 'bad subscription' }); }
    return reply.send({ ok: true });
  });

  // ---------- private media (A83): session only, never from /static. Chat files and receipts are no-store; a product photo gets a new
  // name with every change, so the device keeps it (logout clears it: Clear-Site-Data). `?small` = the copy for lists.
  app.get('/media/*', async (req, reply) => {
    const rel = String((req.params as { '*': string })['*'] ?? '');
    const full = path.resolve(ctx.paths.mediaDir, rel);
    if (!rel || rel.includes('\0') || !full.startsWith(path.resolve(ctx.paths.mediaDir) + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) {
      return reply.code(404).type('text/html; charset=utf-8').send(errorPage(404, 'Файл не знайдено', 'Можливо, його стерто.'));
    }
    const ext = path.extname(full).slice(1).toLowerCase();
    const type = ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', pdf: 'application/pdf', ogg: 'audio/ogg', oga: 'audio/ogg', webm: 'audio/webm', mp4: 'audio/mp4', m4a: 'audio/mp4', wav: 'audio/wav' } as Record<string, string>)[ext] ?? 'application/octet-stream';
    const product = path.dirname(full) === path.resolve(ctx.paths.mediaDir, 'products');
    reply.header('Content-Disposition', 'inline').header('Cache-Control', product ? 'private, max-age=31536000, immutable' : 'no-store, private');
    if (product && 'small' in (req.query as Record<string, unknown>)) {
      const small = await smallPhoto(ctx.paths.mediaDir, path.basename(full));
      if (small) return reply.type('image/webp').send(small);
      reply.header('Cache-Control', 'private, max-age=3600'); // the full picture stands in for a while only
    }
    return reply.type(type).send(fs.createReadStream(full));
  });

  // ---------- PWA
  app.post('/installed', async (req, reply) => { markInstalled(db, req.session!.deviceHash, ctx.now()); return reply.code(204).send(); });
  app.get('/manifest.webmanifest', async (_req, reply) => reply.type('application/manifest+json').send({
    name: 'Abelinha CRM', short_name: 'Abelinha', start_url: '/', scope: '/', display: 'standalone', background_color: '#FBF6EC', theme_color: '#FBF6EC', lang: 'uk',
    icons: [{ src: '/static/icons/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/static/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }],
  }));
  app.get('/sw.js', async (_req, reply) => reply.type('text/javascript; charset=utf-8').header('Service-Worker-Allowed', '/').header('Cache-Control', 'no-cache').send(serviceWorkerSource()));
  app.get('/favicon.ico', async (_req, reply) => reply.type('image/png').header('Cache-Control', 'public, max-age=604800').send(fs.readFileSync(path.join(PUBLIC_DIR, 'icons/icon-192.png'))));
  void sha256; void wantsJson; void channels; void channelInfo; void DEFAULTS;
}

const LABELS: Record<string, string> = {
  packaging: 'Упаковка', decorMinCents: 'Декор від', decorCostPct: 'Матеріали декору', prepayPct: 'Передоплата',
  weightPushTime: 'Питати вагу о', morningTime: 'Ранкові нагадування', weeklyNormKg: 'Норма на тиждень',
  staleDays: 'Давно не оновлювались', priceRiseThresholdPct: 'Підказка підняти ціну', mergeHintBelowG: 'Підказка обʼєднати', aiBudgetEur: 'Бюджет ШІ', igStandardHours: 'Instagram вікно', igHumanAgentDays: 'HUMAN_AGENT',
  waDelayMinMs: 'Пауза від', waDelayMaxMs: 'Пауза до', modelFast: 'Модель швидка', modelSmart: 'Модель розумна', usdToEur: 'Фіксований курс', ttsEurPer1000: 'Ціна ElevenLabs за 1000 символів', ttsModel: 'Модель голосу', voiceId: 'ID голосу ElevenLabs', jevThreshold: 'Поріг Jev', jevUsdPerMTok: 'Jev: $ за 1 млн токенів',
};
