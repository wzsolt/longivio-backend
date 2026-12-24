'use strict';
// Longivio AI admin: egyetlen oldalas, függőségmentes felület. Minden szöveg esc()-en át kerül a DOM-ba.
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const view = $('#view');
let HUF = 360;


// Felhasználói azonosítók: az admin által adott név jelenik meg mindenhol az ID helyett; kattintásra modalban szerkeszthető.
let PN = {};
async function loadNames() { PN = await api('/principal-names').catch(() => ({})); }
const who = (id, n = 8) => id ? `<a href="#" class="pid" data-pid="${esc(id)}" title="${esc(id)}">${PN[id] ? esc(PN[id]) : `<code>${esc(id.slice(0, n))}</code>`}</a>` : '<span class="muted">–</span>';
function bindNames(root, refresh) {
  root.addEventListener('click', (e) => { const a = e.target.closest('a.pid'); if (!a) return; e.preventDefault(); const id = a.dataset.pid;
    openModal({ title: 'Felhasználó neve', html: `<p class="muted">Azonosító: <code>${esc(id)}</code>. A név csak az adminban látszik, az ID helyett jelenik meg mindenhol. Üresen hagyva a név törlődik.</p><label>Név <input class="pn" maxlength="60" value="${esc(PN[id] || '')}" style="width:100%"></label><div class="row modal-f"><button class="primary" data-a="save">Mentés</button><button data-close>Mégse</button></div>`,
      onMount: (mb, { close, clean }) => { const inp = $('.pn', mb); inp.focus(); const save = () => act(async () => { await api('/principal-names/' + encodeURIComponent(id), { method: 'PUT', body: { name: inp.value } }); clean(); close(); await loadNames(); refresh(); }); mb.addEventListener('click', (ev) => { if (ev.target.dataset?.a === 'save') save(); }); inp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') save(); }); } }); });
}

// Közös időszak-választó (flatpickr, magyar, hétfővel kezdődő hét): egy mező, naptárban két kattintással jelölhető az intervallum, gyors választásokkal és törléssel.
const isoD = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const RANGE_PRESETS = [['Ma', () => { const t = new Date(); return [t, t]; }], ['Tegnap', () => { const t = addDays(new Date(), -1); return [t, t]; }],
  ['Elmúlt 7 nap', () => [addDays(new Date(), -6), new Date()]], ['Elmúlt 30 nap', () => [addDays(new Date(), -29), new Date()]],
  ['Ez a hónap', () => { const t = new Date(); return [new Date(t.getFullYear(), t.getMonth(), 1), t]; }]];
function rangePicker(host, state, onChange) {
  host.innerHTML = '<input class="rp-input" readonly placeholder="Minden időszak">';
  const fp = flatpickr(host.firstChild, { mode: 'range', locale: 'hu', dateFormat: 'Y-m-d', altInput: true, altFormat: 'Y. m. d.', altInputClass: 'rp-input', static: true, disableMobile: true, allowInput: false,
    defaultDate: state.from ? [state.from, state.to || state.from] : [],
    onChange: (dates) => { if (dates.length === 2) { state.from = isoD(dates[0]); state.to = isoD(dates[1]); fp.close(); onChange(); } },
    onReady: (_d, _s, inst) => { const bar = document.createElement('div'); bar.className = 'rp-presets';
      bar.innerHTML = RANGE_PRESETS.map(([n], i) => `<button type="button" data-p="${i}">${n}</button>`).join('') + '<button type="button" data-p="clear" class="rp-clear">Törlés</button>';
      bar.addEventListener('click', (e) => { const p = e.target.dataset?.p; if (p == null) return; if (p === 'clear') { state.from = ''; state.to = ''; inst.clear(); inst.close(); onChange(); } else { const [a, z] = RANGE_PRESETS[Number(p)][1](); inst.setDate([a, z], false); state.from = isoD(a); state.to = isoD(z); inst.close(); onChange(); } });
      inst.calendarContainer.append(bar); } });
}

// Közös lapozó: csak ikonos első / előző / következő / utolsó gombok és kb. 10 oldalszám közvetlen linkként.
const PAGE_SIZE = 50;
function pager(total, offset, size = PAGE_SIZE) {
  const n = Math.max(1, Math.ceil(total / size)), p = Math.floor(offset / size);
  if (n <= 1) return '';
  const start = Math.min(Math.max(p - 4, 0), Math.max(n - 10, 0)), end = Math.min(start + 10, n);
  const btn = (i, kind, label, off) => `<button type="button" class="icon-btn" data-pg="${i}" title="${label}" aria-label="${label}" ${off ? 'disabled' : ''}>${ic(kind)}</button>`;
  let nums = ''; for (let i = start; i < end; i++) nums += `<button type="button" class="chip pg${i === p ? ' active' : ''}" data-pg="${i}" ${i === p ? 'aria-current="page"' : ''}>${i + 1}</button>`;
  return `<div class="pager" data-size="${size}">${btn(0, 'angles-left', 'Első oldal', p === 0)}${btn(p - 1, 'angle-left', 'Előző oldal', p === 0)}${nums}${btn(p + 1, 'angle-right', 'Következő oldal', p >= n - 1)}${btn(n - 1, 'angles-right', 'Utolsó oldal', p >= n - 1)}<span class="muted">${p + 1} / ${n} oldal</span></div>`;
}
function bindPager(root, go, size = PAGE_SIZE) { root.querySelectorAll('.pager [data-pg]').forEach((b) => (b.onclick = () => { if (!b.disabled) go(Number(b.dataset.pg) * size); })); }
let lastWrite = null;   // az utolsó író kérés: ebből adja az act() a műveletnek megfelelő visszajelzést
async function api(path, opts = {}) {
  if (opts.method && opts.method !== 'GET') lastWrite = { method: opts.method, path, body: opts.body || {} };
  const r = await fetch('/admin/api' + path, {
    method: opts.method || 'GET',
    headers: { 'content-type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.message || r.statusText);
  return j;
}
// Értesítés a jobb felső sarokban (egyetlen közös komponens az összes oldalnak): sikernél magától eltűnik, hibánál addig marad, amíg be nem zárják.
function toast(msg, kind) {
  msg = String(msg).slice(0, 220);
  const isErr = (kind || (/^Hiba/i.test(msg) ? 'error' : 'ok')) === 'error';
  let box = $('#toasts');
  if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.appendChild(box); }
  const el = document.createElement('div');
  el.className = 'toast ' + (isErr ? 'err' : 'ok'); el.setAttribute('role', isErr ? 'alert' : 'status');
  el.innerHTML = `<span class="tmsg"></span><button class="tclose" aria-label="Értesítés bezárása" title="Bezárás">${ic('xmark')}</button>`;
  $('.tmsg', el).textContent = msg;
  const close = () => { if (!el.isConnected) return; el.classList.add('out'); setTimeout(() => el.remove(), 350); };
  $('.tclose', el).addEventListener('click', close);
  box.appendChild(el);
  requestAnimationFrame(() => el.classList.add('in'));
  if (!isErr) setTimeout(close, 3500);
  while (box.children.length > 4) box.firstElementChild.remove();
}
// Ikonok (Font Awesome Free, CC BY 4.0; icons.js): ugyanaz a művelet mindenhol ugyanazt az ikont kapja a felirata alapján.

// Közös modál: minden szerkesztő és részletező ezt használja. Mentetlen módosításnál sem a háttérre kattintás, sem az Esc nem zár (megerősítést kér).
function openModal({ title, html, wide = false, onMount }) {
  const prev = document.activeElement;
  const ov = document.createElement('div'); ov.className = 'modal-ov';
  ov.innerHTML = `<div class="modal${wide ? ' wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="modal-h"><h2></h2><button class="icon-btn modal-x" aria-label="Bezárás" title="Bezárás">${ic('xmark')}</button></div><div class="modal-b">${html}</div></div>`;
  $('h2', ov).textContent = title;
  let dirty = false;
  const box = $('.modal', ov);
  const close = (force = false) => {
    if (!force && dirty && !confirm('Vannak el nem mentett módosítások. Biztosan bezárod?')) return false;
    document.removeEventListener('keydown', onKey, true); ov.classList.remove('in'); setTimeout(() => ov.remove(), 180);
    document.body.classList.toggle('modal-open', document.querySelectorAll('.modal-ov').length > 1);
    prev?.focus?.(); return true;
  };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', onKey, true);
  ov.addEventListener('mousedown', (e) => { if (e.target === ov) { if (dirty) { box.classList.remove('shake'); void box.offsetWidth; box.classList.add('shake'); toast('Nem mentett módosítások: a Mégse vagy a Bezárás gombbal zárhatod.', 'ok'); } else close(); } });
  $('.modal-x', ov).onclick = () => close();
  box.addEventListener('input', () => { dirty = true; }); box.addEventListener('change', () => { dirty = true; });
  box.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) close(); });
  document.body.appendChild(ov); document.body.classList.add('modal-open');
  requestAnimationFrame(() => ov.classList.add('in'));
  onMount?.(box, { close, clean: () => { dirty = false; } });
  (box.querySelector('input:not([type=checkbox]),textarea,select') || $('.modal-x', ov)).focus();
  return { box, close };
}

/** Közös ikongomb a táblázatok műveleteihez: tooltip + képernyőolvasó név; ugyanaz a művelet mindenhol ugyanazt az ikont kapja. */
const IB = { edit: ['pen-to-square', 'Szerkesztés'], test: ['plug', 'Kapcsolat és modell-lista teszt'], add: ['plus', 'Hozzáadás'], approve: ['check', 'Jóváhagyás'], hide: ['eye-slash', 'Elrejtés'], del: ['trash-can', 'Törlés', 'danger'], open: ['folder-open', 'Megnyitás'], go: ['play', 'Folytatás'], view: ['file-lines', 'Válasz megnyitása'], save: ['floppy-disk', 'Mentés'] };
const ib = (kind, attrs = '', label) => { const [i, l, c] = IB[kind]; const t = label || l; return `<button type="button" class="icon-btn ${c || ''}" ${attrs} title="${esc(t)}" aria-label="${esc(t)}">${ic(i)}</button>`; };
const ic = (n) => { const i = window.IC?.[n]; return i ? `<svg class="ic" viewBox="0 0 ${i[0]} 512" aria-hidden="true" focusable="false"><path fill="currentColor" d="${i[1]}"/></svg>` : ''; };
const BTN_ICONS = [[/Kulcs törlése|Töröl|Törlés/, 'trash-can'], [/Hiba törlése|Újra ?engedélyez|Újrafuttat/, 'rotate-left'], [/Kulcs mentése|Mentés/, 'floppy-disk'], [/Kulcs megadása/, 'key'],
  [/frissít|Frissít|Betölt/, 'arrows-rotate'], [/Hozzáadás|Felvesz|Új /, 'plus'], [/Teszt|Kapcsolat/, 'plug'], [/Bekapcsol|Kikapcsol/, 'power-off'], [/Jóváhagy/, 'check'],
  [/Elrejt/, 'eye-slash'], [/Folytatás|Indít|Futtat/, 'play'], [/Megnyitás/, 'folder-open'], [/Exportálás \(CSV/, 'file-csv'], [/Exportálás/, 'file-export'], [/Kijelentkezés/, 'right-from-bracket'],
  [/Szűrés|Keres/, 'magnifying-glass'], [/Újabbak/, 'arrow-left'], [/Régebbiek|Továbbiak/, 'arrow-right']];
const NAV_ICONS = { '#/': 'gauge-high', '#/providers': 'key', '#/models': 'microchip', '#/tasks': 'list-check', '#/compare': 'scale-balanced', '#/limits': 'sliders', '#/usage': 'list', '#/recipes': 'utensils', '#/images': 'image', '#/settings': 'gear', '#/audit': 'bell' };
function decorate() {
  document.querySelectorAll('button:not([data-ic]):not(.chip):not(.icon-btn), nav a:not([data-ic]), .menu a:not([data-ic])').forEach((el) => {
    el.dataset.ic = '1';
    if (el.matches('nav a')) { const n = NAV_ICONS[el.getAttribute('href')]; if (n) el.insertAdjacentHTML('afterbegin', ic(n)); return; }
    if (el.matches('.menu a')) { el.insertAdjacentHTML('afterbegin', ic('right-from-bracket')); return; }
    const t = el.textContent.trim(); const rule = BTN_ICONS.find(([re]) => re.test(t));
    if (rule && !el.querySelector('.ic')) el.insertAdjacentHTML('afterbegin', ic(rule[1]));
  });
}
new MutationObserver(() => decorate()).observe(document.body, { childList: true, subtree: true });
decorate();

async function refreshBadges() {
  try {
    const b = await api('/badges');
    document.querySelectorAll('[data-badge]').forEach((el) => { const n = b[el.dataset.badge] || 0; el.textContent = n > 99 ? '99+' : n; el.hidden = !n; });
  } catch { /* a jelvény nem létfontosságú */ }
}
function writeMessage(w) {
  if (!w) return 'Kész';
  const b = w.body || {};
  if (w.method === 'DELETE') return /\/key$/.test(w.path) ? 'Kulcs törölve' : 'Törölve';
  if (typeof b.enabled === 'boolean') return b.enabled ? 'Bekapcsolva' : 'Kikapcsolva';
  if (typeof b.ai_enabled === 'boolean') return b.ai_enabled ? 'Bekapcsolva' : 'Kikapcsolva';
  if (b.recipe_image_enabled != null) return b.recipe_image_enabled === '1' ? 'Mentve, a funkció be van kapcsolva' : 'Mentve, a funkció ki van kapcsolva';
  if (b.status === 'approved') return 'Jóváhagyva';
  if (b.status === 'hidden') return 'Elrejtve';
  if (/\/(reset|test|dismiss|seen)/.test(w.path)) return 'Kész';
  if (w.method === 'POST') return /^\/(models|providers|products)$/.test(w.path) ? 'Hozzáadva' : 'Kész';
  return 'Mentve';
}
async function act(fn, ok) { lastWrite = null; try { await fn(); toast(ok || writeMessage(lastWrite)); refreshBadges(); } catch (e) { toast('Hiba: ' + e.message); } }

const fmt = new Intl.NumberFormat('hu-HU');
const usd = (micro) => (micro || 0) / 1e6;
const money = (micro) => `${fmt.format(Math.round(usd(micro) * HUF))} Ft`;
const usdTxt = (micro) => `$${usd(micro).toFixed(usd(micro) < 1 ? 4 : 2)}`;
const when = (ms) => { const d = new Date(ms); return `<span class="nb">${d.toLocaleDateString('hu-HU')}</span> <span class="nb">${d.toLocaleTimeString('hu-HU')}</span>`; };   // csak a dátum és az idő között törhet
const badge = (s) => `<span class="badge ${s === 'ok' ? 'ok' : s === 'disabled' ? 'warn' : 'bad'}">${esc(s)}</span>`;
const STATUS_HU = { ok: 'rendben', gone: 'kivezetve', disabled: 'letiltva', auth_error: 'kulcshiba', billing: 'kredit elfogyott' };
const stBadge = (s) => `<span class="badge ${s === 'ok' ? 'ok' : s === 'disabled' ? 'warn' : 'bad'}">${esc(STATUS_HU[s] || s)}</span>`;

const dayDiff = (ms) => Math.ceil((ms - Date.now()) / 86400000);
const SRC_HU = { anthropic_api: 'Anthropic API', openrouter: 'OpenRouter API', litellm: 'LiteLLM közösségi katalógus', manual: 'kézi', catalog: 'katalógus' };
const retireTxt = (m) => m.retires_at ? `${new Date(m.retires_at).toISOString().slice(0, 10)} (${dayDiff(m.retires_at)} nap)<div class="muted">${esc(SRC_HU[m.retire_source] || m.retire_source || '')}</div>` : '<span class="muted">nincs ismert</span>';
async function syncNow(btn, reload) {
  btn.disabled = true; btn.textContent = 'Frissítés…';
  try { const r = await api('/catalog/sync', { method: 'POST' }); toast(`Kész: ${r.listed || 0} modell a szolgáltatók listáján, ${r.models} felvett modell ellenőrizve, ${r.updated.length} ár frissítve, ${r.warnings.length} figyelmeztetés` + (r.errors.length ? `, hiba: ${r.errors.join('; ')}` : '')); reload(); }
  catch (e) { toast('Hiba: ' + e.message); btn.disabled = false; btn.textContent = 'Lista frissítése'; }
}

// ---------- grafikonok (SVG) ----------
// A grafikon a doboz tényleges szélességéhez igazodik, így a feliratok olvasható méretűek maradnak (nincs kicsinyítés).
const chartW = () => { const avail = (window.innerWidth > 900 ? window.innerWidth - 240 : window.innerWidth) - 56; const cols = Math.max(1, Math.floor((avail + 14) / (354))); return Math.max(260, Math.floor((avail - 14 * (cols - 1)) / cols - 36)); };
function barChart(rows, series, { height = 170, fmtY = (v) => fmt.format(v), label = 'grafikon' } = {}) {
  if (!rows.length) return '<p class="muted">Még nincs adat.</p>';
  const W = chartW(), H = height, L = 48, B = 24, T = 10, R = 6;
  const totals = rows.map((r) => series.reduce((a, s) => a + (r[s.key] || 0), 0));
  const max = Math.max(1, ...totals);
  const bw = (W - L - R) / rows.length;
  const y = (v) => T + (H - T - B) * (1 - v / max);
  let svg = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}" width="100%">`;
  for (const f of [0, 0.5, 1]) {
    const v = max * f;
    svg += `<line class="ax" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 4}" y="${y(v) + 3}" text-anchor="end">${esc(fmtY(v))}</text>`;
  }
  rows.forEach((r, i) => {
    let acc = 0;
    const x = L + i * bw + bw * 0.15, w = bw * 0.7;
    series.forEach((s) => {
      const v = r[s.key] || 0; if (!v) return;
      svg += `<rect x="${x}" y="${y(acc + v)}" width="${w}" height="${y(acc) - y(acc + v)}" rx="2" fill="var(${s.color})"><title>${esc(r.day)}: ${esc(s.name)} ${esc(fmtY(v))}</title></rect>`;
      acc += v;
    });
    if (rows.length <= 8 || i % Math.ceil(rows.length / 7) === 0) svg += `<text x="${x + w / 2}" y="${H - 6}" text-anchor="middle">${esc(r.day.slice(5))}</text>`;
  });
  return svg + '</svg>' + `<div class="legend">${series.map((s) => `<span><i style="background:var(${s.color})"></i>${esc(s.name)}</span>`).join('')}</div>`;
}

function lineChart(rows, key, { height = 170, fmtY, label = 'grafikon' } = {}) {
  if (!rows.length) return '<p class="muted">Még nincs adat.</p>';
  const W = chartW(), H = height, L = 62, B = 24, T = 10, R = 8;
  const max = Math.max(1e-9, ...rows.map((r) => r[key] || 0));
  const x = (i) => L + (rows.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (rows.length - 1));
  const y = (v) => T + (H - T - B) * (1 - v / max);
  let svg = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}" width="100%">`;
  for (const f of [0, 0.5, 1]) svg += `<line class="ax" x1="${L}" x2="${W - R}" y1="${y(max * f)}" y2="${y(max * f)}"/><text x="${L - 4}" y="${y(max * f) + 3}" text-anchor="end">${esc(fmtY(max * f))}</text>`;
  svg += `<polyline fill="none" stroke="var(--c1)" stroke-width="2" points="${rows.map((r, i) => `${x(i)},${y(r[key] || 0)}`).join(' ')}"/>`;
  rows.forEach((r, i) => { svg += `<circle cx="${x(i)}" cy="${y(r[key] || 0)}" r="2.5" fill="var(--c1)"><title>${esc(r.day)}: ${esc(fmtY(r[key] || 0))}</title></circle>`; });
  rows.forEach((r, i) => { if (rows.length <= 8 || i % Math.ceil(rows.length / 7) === 0) svg += `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${esc(r.day.slice(5))}</text>`; });
  return svg + '</svg>';
}

function hBars(rows, { label = 'grafikon' } = {}) {
  if (!rows.length) return '<p class="muted">Még nincs adat.</p>';
  const max = Math.max(1e-9, ...rows.map((r) => r.v));
  const W = chartW(), rh = 28, L = Math.min(150, Math.round(W * 0.42)), H = rows.length * rh + 6;
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}" width="100%">` + rows.map((r, i) =>
    `<text x="${L - 6}" y="${i * rh + 18}" text-anchor="end">${esc(r.name.length > 22 ? r.name.slice(0, 21) + '…' : r.name)}</text>` +
    `<rect x="${L}" y="${i * rh + 5}" width="${Math.max(2, ((W - L - 56) * r.v) / max)}" height="16" rx="3" fill="var(--c2)"/>` +
    `<text x="${L + Math.max(2, ((W - L - 56) * r.v) / max) + 5}" y="${i * rh + 17}">${esc(r.text)}</text>`).join('') + '</svg>';
}

// ---------- oldalak ----------
async function pageOverview(days = 30) {
  const [o, provs0, models0, tasks0] = await Promise.all([api('/overview?days=' + days), api('/providers'), api('/models'), api('/tasks')]);
  const steps = [['API-kulcs megadása legalább egy szolgáltatóhoz', provs0.some((p) => p.has_key), '#/providers', 'Szolgáltatók'],
    ['Legalább két modell felvétele (az egyik lesz a tartalék)', models0.length >= 2, '#/models', 'Modellek'],
    ['Minden feladathoz elsődleges és tartalék modell kiválasztása', tasks0.every((t) => t.routes.length >= 2), '#/tasks', 'Feladatok']];
  const stepsHtml = steps.every((x) => x[1]) ? '' : `<div class="panel" style="margin-bottom:12px"><h3 style="margin-top:0">Első lépések</h3>${steps.map((x, i) => `<div class="row" style="margin:4px 0"><span class="badge ${x[1] ? 'ok' : 'warn'}">${x[1] ? '✓' : i + 1}</span><span>${esc(x[0])}</span>${x[1] ? '' : `<a href="${x[2]}"><button class="primary">${esc(x[3])} →</button></a>`}</div>`).join('')}<div class="muted">Utána az <a href="#/compare">Összehasonlítás</a> oldalon kipróbálhatod és összevetheted a modelleket.</div></div>`;
  HUF = o.usd_huf || 360;
  const t = o.totals || {};
  const okPct = t.requests ? Math.round((100 * (t.ok_requests || 0)) / t.requests) : 0;
  const daily = o.daily.map((d) => ({ ...d, fail: (d.requests || 0) - (d.ok_requests || 0), cost_huf: usd(d.cost_micro) * HUF }));
  view.innerHTML = `
    <h1>Áttekintés</h1>
    ${stepsHtml}
    ${o.risks.length ? `<div class="panel" style="border-color:var(--bad)"><strong>Figyelem: kiesés-kockázat</strong><ul>${o.risks.map((r) => `<li>${esc(r.message)}</li>`).join('')}</ul></div>` : ''}
    ${o.retiring.length ? `<div class="panel" style="border-color:var(--warn);margin-top:8px"><strong>Kivezetésre váró modellek</strong><ul>${o.retiring.map((m) => `<li>${esc(m.provider_id)} / ${esc(m.model)}: ${new Date(m.retires_at).toISOString().slice(0, 10)} (${dayDiff(m.retires_at)} nap múlva, forrás: ${esc(SRC_HU[m.retire_source] || m.retire_source || '?')})</li>`).join('')}</ul></div>` : ''}
    <div class="row"><span class="muted">A modell-lista és az árak utolsó frissítése: ${o.sync.at ? when(o.sync.at) : 'még nem futott'}</span><button id="sync">Lista frissítése</button></div>
    <div class="row"><label>Időszak: <select id="days">${[7, 30, 90].map((d) => `<option value="${d}" ${d === days ? 'selected' : ''}>${d} nap</option>`).join('')}</select></label></div>
    <div class="cards">
      <div class="card"><div class="l">Kérések</div><div class="v">${fmt.format(t.requests || 0)}</div><div class="s">${okPct}% sikeres</div></div>
      <div class="card"><div class="l">Felhasználók (álnév)</div><div class="v">${fmt.format(t.users || 0)}</div></div>
      <div class="card"><div class="l">Tokenek</div><div class="v">${fmt.format((t.in_tokens || 0) + (t.out_tokens || 0))}</div><div class="s">be ${fmt.format(t.in_tokens || 0)} · ki ${fmt.format(t.out_tokens || 0)}</div></div>
      <div class="card"><div class="l">Költség</div><div class="v">${money(t.cost_micro)}</div><div class="s">${usdTxt(t.cost_micro)}</div></div>
      <div class="card"><div class="l">Válaszidő</div><div class="v">${o.latency.p50 ?? '–'} ms</div><div class="s">p95: ${o.latency.p95 ?? '–'} ms</div></div>
    </div>
    <div class="grid2">
      <div class="panel"><h2 style="margin-top:0">Kérések naponta</h2>${barChart(daily, [{ key: 'ok_requests', name: 'sikeres', color: '--c1' }, { key: 'fail', name: 'sikertelen', color: '--c3' }], { label: 'Kérések naponta' })}</div>
      <div class="panel"><h2 style="margin-top:0">Költség naponta (Ft)</h2>${lineChart(daily, 'cost_huf', { fmtY: (v) => fmt.format(Math.round(v)) + ' Ft', label: 'Költség naponta' })}</div>
      <div class="panel"><h2 style="margin-top:0">Tokenek naponta</h2>${barChart(daily, [{ key: 'in_tokens', name: 'bemenet', color: '--c2' }, { key: 'out_tokens', name: 'kimenet', color: '--c1' }], { label: 'Tokenek naponta' })}</div>
      <div class="panel"><h2 style="margin-top:0">Költség modellenként</h2>${hBars(o.by_provider.map((r) => ({ name: `${r.provider_id}/${r.model}`, v: r.cost_micro || 0, text: money(r.cost_micro) })), { label: 'Költség modellenként' })}</div>
    </div>
    <h2>Modellek</h2><div class="panel scroll"><table><tr><th>Szolgáltató / modell</th><th class="n">Próbálkozás</th><th class="n">Sikeres</th><th class="n">Tokenek (be/ki)</th><th class="n">Átl. válaszidő</th><th class="n">Költség</th></tr>
      ${o.by_provider.map((r) => `<tr><td>${esc(r.provider_id)} / ${esc(r.model)}</td><td class="n">${r.attempts}</td><td class="n">${r.ok_n}</td><td class="n">${fmt.format(r.in_tokens)} / ${fmt.format(r.out_tokens)}</td><td class="n">${Math.round(r.avg_ms)} ms</td><td class="n">${money(r.cost_micro)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">Még nincs kérés.</td></tr>'}</table></div>
    <div class="grid2 wide">
      <div><h2>Csomagok szerint</h2><div class="panel scroll"><table><tr><th>Csomag</th><th class="n">Kérés</th><th class="n">Felhasználó</th><th class="n">Költség</th></tr>
        ${o.by_plan.map((r) => `<tr><td>${esc(r.plan_id)}</td><td class="n">${r.requests}</td><td class="n">${r.users}</td><td class="n">${money(r.cost_micro)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">–</td></tr>'}</table></div></div>
      <div><h2>Feladatok szerint</h2><div class="panel scroll"><table><tr><th>Feladat</th><th class="n">Kérés</th><th class="n">Költség</th></tr>
        ${o.by_task.map((r) => `<tr><td>${esc(r.task_id)}</td><td class="n">${r.requests}</td><td class="n">${money(r.cost_micro)}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">–</td></tr>'}</table></div></div>
      <div><h2>Legtöbbet használók (álnév)</h2><div class="panel scroll"><table><tr><th>Azonosító</th><th>Csomag</th><th class="n">Kérés</th><th class="n">Token</th><th class="n">Költség</th></tr>
        ${o.top_users.map((r) => `<tr><td>${who(r.principal_id, 10)}</td><td>${esc(r.plan_id)}</td><td class="n">${r.requests}</td><td class="n">${fmt.format(r.tokens)}</td><td class="n">${money(r.cost_micro)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">–</td></tr>'}</table></div></div>
      <div><h2>Hibák</h2><div class="panel scroll"><table><tr><th>Típus</th><th class="n">Db</th></tr>
        ${o.errors.map((r) => `<tr><td>${esc(r.error_class || 'ismeretlen')}</td><td class="n">${r.n}</td></tr>`).join('') || '<tr><td colspan="2" class="muted">Nincs hiba.</td></tr>'}</table></div></div>
    </div>
    <h2>Legutóbbi riasztások</h2><div class="panel scroll"><table>${o.alerts.map((a) => `<tr><td>${when(a.ts)}</td><td>${esc(a.kind)}</td><td>${esc(a.detail)}</td></tr>`).join('') || '<tr><td class="muted">Nincs riasztás.</td></tr>'}</table></div>`;
  $('#days').onchange = (e) => pageOverview(parseInt(e.target.value, 10));
  $('#sync').onclick = (e) => syncNow(e.target, () => pageOverview(days));
}

async function pageProviders() {
  const list = await api('/providers');
  const provBadge = (p) => (!p.has_key ? '<span class="badge bad">nincs kulcs</span>' : stBadge(p.status));
  view.innerHTML = `<h1>Szolgáltatók és API-kulcsok</h1>
    <p class="muted">A kulcsot csak beírni lehet, visszaolvasni nem: titkosítva tárolódik, itt az utolsó 4 karaktere látszik.</p>
    <div class="panel scroll"><table><tr><th>Szolgáltató</th><th>Állapot</th><th>API-kulcs</th><th>Alap-URL</th><th class="act">Műveletek</th></tr>
    ${list.map((p) => `<tr class="prov" data-id="${esc(p.id)}"><td><strong>${esc(p.name)}</strong>${['openai', 'anthropic', 'gemini', 'openrouter'].includes(p.id) ? '' : ` <span class="muted">(${esc(p.id)} · ${esc(p.kind)})</span>`}</td>
      <td>${provBadge(p)}${p.status_detail ? `<div class="muted">${esc(p.status_detail)}</div>` : ''}<div class="res muted"></div></td>
      <td>${p.has_key ? '•••• ' + esc(p.key_last4 || '') : '<span class="muted">nincs beállítva</span>'}</td><td class="muted" title="${esc(p.base_url)}">${esc(p.base_url.replace(/^https?:\/\//, ''))}</td>
      <td class="act"><label class="row" style="margin:0;display:inline-flex" title="Be/ki"><input type="checkbox" class="switch tg" ${p.enabled ? 'checked' : ''} aria-label="Bekapcsolva"></label> ${ib('test', 'data-a="test"')} ${ib('edit', 'data-a="edit"')}</td></tr>`).join('')}</table></div>
    <div class="row"><button id="np-open" class="primary">Új OpenAI-kompatibilis szolgáltató</button></div>`;
  view.querySelectorAll('.prov').forEach((el) => {
    const id = el.dataset.id; const res = $('.res', el);
    const p = list.find((x) => x.id === id);
    $('.tg', el).addEventListener('change', (e) => act(async () => { await api(`/providers/${id}`, { method: 'PUT', body: { enabled: e.target.checked } }); pageProviders(); }, e.target.checked ? 'Bekapcsolva' : 'Kikapcsolva'));
    el.addEventListener('click', (e) => {
      const a = e.target.dataset?.a; if (!a) return;
      if (a === 'edit') openModal({ title: `Szolgáltató szerkesztése: ${p.name}`, html: `<p class="muted">A kulcsot csak beírni lehet, visszaolvasni nem: titkosítva tárolódik. Üresen hagyva a kulcs nem változik.</p>
          <label>API-kulcs <input class="key" type="password" autocomplete="off" placeholder="${p.has_key ? '•••• ' + esc(p.key_last4 || '') : 'nincs beállítva'}" size="46"></label>
          <label>Alap-URL <input class="base" size="46" value="${esc(p.base_url)}"></label>
          <div class="row"><label class="row" style="margin:0"><input type="checkbox" class="switch en" ${p.enabled ? 'checked' : ''}> Bekapcsolva</label></div>
          <div class="row modal-f">${p.has_key ? '<button data-a="delkey" class="danger">Kulcs törlése</button>' : ''}${p.status !== 'ok' && p.has_key ? '<button data-a="reset">Hiba törlése</button>' : ''}<span style="flex:1"></span><button data-a="save" class="primary">Mentés</button><button data-close>Mégse</button></div>`,
        onMount: (box, { close, clean }) => box.addEventListener('click', (ev) => {
          const b = ev.target.dataset?.a; if (!b) return;
          if (b === 'save') act(async () => {
            const key = $('.key', box).value, url = $('.base', box).value.trim(), en = $('.en', box).checked;
            if (url !== p.base_url || en !== !!p.enabled) await api(`/providers/${id}`, { method: 'PUT', body: { base_url: url, enabled: en } });
            if (key) { await api(`/providers/${id}/key`, { method: 'PUT', body: { key } }); clean(); close(); toast('Kulcs elmentve, modell-lista betöltése…'); await api('/catalog/sync', { method: 'POST' }).catch(() => {}); } else { clean(); close(); }
            pageProviders();
          }, 'Elmentve');
          if (b === 'delkey' && confirm('Törlöd a kulcsot? A szolgáltató kikapcsol.')) act(async () => { await api(`/providers/${id}/key`, { method: 'DELETE' }); clean(); close(); pageProviders(); });
          if (b === 'reset') act(async () => { await api(`/providers/${id}/reset`, { method: 'POST' }); clean(); close(); pageProviders(); });
        }) });
      if (a === 'test') { res.textContent = 'Teszt…'; api(`/providers/${id}/test`, { method: 'POST' }).then((r) => {
        res.textContent = r.ok ? `Rendben (${r.latency_ms} ms), ${r.model_count} modell.` + (r.missing_models?.length ? ` Hiányzik a listából: ${r.missing_models.join(', ')}` : '') : `Hiba: ${r.error}`; }).catch((er) => { res.textContent = 'Hiba: ' + er.message; }); }
    });
  });
  $('#np-open').onclick = () => openModal({ title: 'Új OpenAI-kompatibilis szolgáltató', html: `<div class="row"><label>Azonosító <input id="np-id" placeholder="pl. mistral"></label><label>Név <input id="np-name"></label></div><label>Alap-URL <input id="np-url" size="46" placeholder="https://…/v1"></label><div class="row modal-f"><button id="np-add" class="primary">Hozzáadás</button><button data-close>Mégse</button></div>`,
    onMount: (box, { close, clean }) => $('#np-add', box).addEventListener('click', () => act(async () => { await api('/providers', { method: 'POST', body: { id: $('#np-id', box).value, name: $('#np-name', box).value, base_url: $('#np-url', box).value } }); clean(); close(); pageProviders(); })) });
}

const mdlState = { q: '', vendors: new Set(), count: 0 };
async function pageModels() {
  const [models, provs, stats, vendors] = await Promise.all([api('/models'), api('/providers'), api('/catalog/stats'), api('/catalog/vendors')]);
  const keyed = provs.filter((p) => p.has_key);
  const total = stats.reduce((n, x) => n + x.n, 0);
  view.innerHTML = `<h1>Modellek</h1>
    <p class="muted">Itt veszed fel azokat a modelleket, amelyeket az AI-feladatok használhatnak. Hogy melyik feladat melyiket használja, a <a href="#/tasks">Feladatok</a> oldalon állítod be.</p>
    ${keyed.length ? '' : '<div class="panel" style="border-color:var(--warn)"><strong>Előbb adj meg egy API-kulcsot.</strong> Kulcs nélkül nincs modell-lista. <a href="#/providers">Kulcs megadása →</a></div>'}
    <h2>Modell hozzáadása</h2>
    <div class="panel"><div class="row"><input id="ms-q" type="search" placeholder="Keress a modellek közt: pl. claude, gpt, gemini, haiku" style="flex:1;min-width:220px" autocomplete="off" ${keyed.length ? '' : 'disabled'}><button id="ms-refresh" ${keyed.length ? '' : 'disabled'}>Lista frissítése</button></div>
      ${vendors.length ? `<div class="row chips">${vendors.map((v) => `<button class="chip" data-vendor="${esc(v.vendor)}">${esc(v.vendor)} <span class="muted">${v.n}</span></button>`).join('')}</div>` : ''}
      <div id="ms-info" class="muted">${keyed.length ? (total ? stats.map((x) => `${esc(x.provider_name)}: ${x.n} modell elérhető`).join(' · ') + '. Válassz gyártót, vagy írj be egy nevet.' : 'A modell-lista még üres.') : ''}</div>
      <div id="ms-res"></div></div>
    <h2>Felvett modellek (${models.length})</h2>
    <div class="panel scroll"><table><tr><th>Modell</th><th>Szolgáltató</th><th>Állapot</th><th class="n">Ár (be / ki, USD/1M)</th><th>Kivezetés</th><th class="act">Műveletek</th></tr>
    ${models.map((m) => `<tr class="mrow" data-id="${m.id}"><td><strong>${esc(m.model)}</strong>${m.label ? `<div class="muted">${esc(m.label)}</div>` : ''}</td><td><span class="badge">${esc(m.provider_name)}</span></td>
      <td>${stBadge(m.status)}${m.lifecycle === 'deprecated' ? ' <span class="badge bad">kivezetés alatt</span>' : ''}${m.status_detail ? `<div class="muted">${esc(m.status_detail)}</div>` : ''}</td>
      <td class="n">$${+m.price_in.toFixed(4)} / $${+m.price_out.toFixed(4)}</td><td class="muted">${retireTxt(m)}</td><td class="act">${ib('edit', 'data-a="edit"')}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">Még nincs felvett modell. Keress fent, és nyomd meg a „Hozzáadás" gombot.</td></tr>'}</table></div>`;
  view.querySelectorAll('.mrow').forEach((el) => el.addEventListener('click', (e) => {
    const a = e.target.dataset?.a; const id = el.dataset.id; if (!a) return;
    if (a !== 'edit') return;
    const m = models.find((x) => String(x.id) === id);
    openModal({ title: `Modell szerkesztése: ${m.model}`, html: `<div class="row"><label>Címke <input class="lb" value="${esc(m.label || '')}" size="16"></label>
          <label>Ár megadása <select class="pm"><option value="auto" ${m.price_mode === 'auto' ? 'selected' : ''}>automatikus</option><option value="manual" ${m.price_mode !== 'auto' ? 'selected' : ''}>kézi</option></select></label>
          <label>Be (USD/1M) <input class="pi" type="number" step="any" value="${m.price_in}"></label><label>Ki (USD/1M) <input class="po" type="number" step="any" value="${m.price_out}"></label></div>
        <div class="muted">Ár forrása: ${esc(SRC_HU[m.price_source] || m.price_source || '–')}${m.price_updated_at ? ' · ' + new Date(m.price_updated_at).toISOString().slice(0, 10) : ''}</div>
        <div class="row modal-f"><button data-a="save" class="primary">Mentés</button>${m.status !== 'ok' ? '<button data-a="reset">Újra engedélyezés</button>' : ''}<button data-a="del" class="danger">Törlés</button><button data-close>Mégse</button></div>`,
      onMount: (box, { close, clean }) => box.addEventListener('click', (ev) => {
        const b = ev.target.dataset?.a; if (!b) return;
        if (b === 'save') act(() => api(`/models/${id}`, { method: 'PUT', body: { label: $('.lb', box).value, price_mode: $('.pm', box).value, ...($('.pm', box).value === 'manual' ? { price_in: parseFloat($('.pi', box).value) || 0, price_out: parseFloat($('.po', box).value) || 0 } : {}) } }).then(() => { clean(); close(); pageModels(); }));
        if (b === 'reset') act(async () => { await api(`/models/${id}/reset`, { method: 'POST' }); clean(); close(); pageModels(); });
        if (b === 'del' && confirm('Törlöd a modellt? A feladatok útvonalaiból is kikerül.')) act(async () => { await api(`/models/${id}`, { method: 'DELETE' }); clean(); close(); pageModels(); });
      }) });
  }));
  let t, off = 0;
  const S = mdlState;   // a keresés és a gyártó-szűrők állapota oldal-újratöltés (modell felvétele) után is megmarad
  const rowHtml = (c) => `<tr><td>${c.added ? '<span class="badge ok">felvéve</span>' : '<span class="badge">elérhető</span>'}</td><td><strong>${esc(c.model)}</strong>${c.display_name ? `<div class="muted">${esc(c.display_name)}</div>` : ''}</td><td><span class="badge">${esc(c.provider_name)}</span></td>
        <td class="n">${c.price_in != null ? '$' + (+c.price_in.toFixed(3)) + ' be / $' + (+c.price_out.toFixed(3)) + ' ki' : '<span class="muted">ár: később</span>'}</td>
        <td class="act">${c.added ? '' : ib('add', `data-add="${esc(c.provider_id)}|${esc(c.model)}" data-price="${c.price_in != null ? '$' + (+c.price_in.toFixed(3)) + ' be / $' + (+c.price_out.toFixed(3)) + ' ki' : ''}"`, 'Modell hozzáadása')}</td></tr>`;
  const search = async (more = false) => {
    const q = $('#ms-q').value.trim(); S.q = q;
    if (!more) { off = 0; if (q.length < 2 && !S.vendors.size) { $('#ms-res').innerHTML = ''; return; } }
    const l = await api('/catalog?q=' + encodeURIComponent(q) + '&vendors=' + encodeURIComponent([...S.vendors].join(',')) + '&offset=' + off);
    if (!more) $('#ms-res').innerHTML = l.length ? '<div class="panel scroll"><table><tr><th>Állapot</th><th>Modell</th><th>Szolgáltató</th><th class="n">Ár (USD/1M token)</th><th class="act">Műveletek</th></tr><tbody id="ms-tab"></tbody></table></div><div id="ms-more"></div>' : '<p class="muted">Nincs találat. Ha új modellt keresel, nyomd meg a „Lista frissítése" gombot.</p>';
    if (!l.length) return;
    $('#ms-tab').insertAdjacentHTML('beforeend', l.map(rowHtml).join(''));
    off += l.length; S.count = off;
    $('#ms-more').innerHTML = l.length >= 50 ? '<button id="ms-next">Továbbiak megjelenítése</button>' : '';
    const nx = $('#ms-next'); if (nx) nx.onclick = () => search(true).catch((er) => toast('Hiba: ' + er.message));
  };
  $('#ms-q').value = S.q || '';
  $('#ms-q').oninput = () => { clearTimeout(t); t = setTimeout(() => search().catch((er) => toast('Hiba: ' + er.message)), 250); };
  view.querySelectorAll('.chip').forEach((c) => {
    c.classList.toggle('active', S.vendors.has(c.dataset.vendor)); c.setAttribute('aria-pressed', S.vendors.has(c.dataset.vendor));
    c.addEventListener('click', () => { const v = c.dataset.vendor; if (S.vendors.has(v)) S.vendors.delete(v); else S.vendors.add(v); c.classList.toggle('active', S.vendors.has(v)); c.setAttribute('aria-pressed', S.vendors.has(v)); search().catch(() => {}); });
  });
  $('#ms-res').addEventListener('click', (e) => {
    const v = e.target.dataset?.add; if (!v) return; const [provider_id, model] = v.split('|'); const price = e.target.dataset.price;
    openModal({ title: 'Modell felvétele', html: `<p>Felveszed ezt a modellt?</p><p><strong>${esc(model)}</strong><br><span class="muted">${esc(provider_id)}${price ? ' · ' + esc(price) : ''}</span></p><p class="muted">A felvett modell kiválasztható a Feladatok oldalon; költség csak akkor keletkezik, ha egy feladat használja.</p><div class="row modal-f"><button class="primary" data-a="ok">Hozzáadás</button><button data-close>Mégse</button></div>`,
      onMount: (box, { close }) => box.addEventListener('click', (ev) => { if (ev.target.dataset?.a !== 'ok') return;
        act(async () => { await api('/models', { method: 'POST', body: { provider_id, model } }); close(); const y = window.scrollY; await pageModels(); window.scrollTo(0, y); }, 'Modell felvéve'); }) });
  });
  $('#ms-refresh').onclick = (e) => syncNow(e.target, () => { if (location.hash === '#/models') pageModels(); });
  if (mdlState.q.length >= 2 || mdlState.vendors.size) { const want = mdlState.count; await search().catch(() => {}); while (off < want) { const before = off; await search(true).catch(() => {}); if (off === before) break; } }
  if (keyed.length && !total) { $('#ms-info').textContent = 'A modell-lista még üres, betöltöm…'; syncNow($('#ms-refresh'), () => { if (location.hash === '#/models') pageModels(); }); }
}

async function pageTasks() {
  const [models, tasks] = await Promise.all([api('/models'), api('/tasks')]);
  const opt = (m, sel) => `<option value="${m.id}" ${m.id === sel ? 'selected' : ''}>${esc(m.provider_name)} / ${esc(m.model)}${m.status !== 'ok' ? ' (nem elérhető)' : ''}</option>`;
  view.innerHTML = `<h1>Feladatok</h1>
    <p class="muted">Minden AI-feladathoz válassz egy <strong>elsődleges</strong> modellt és legalább egy <strong>tartalékot</strong>, lehetőleg másik szolgáltatótól. Ha az elsődleges kiesik vagy kivezetik, a rendszer magától a tartalékra vált és riaszt. A változtatás azonnal mentődik.${models.length ? '' : ' <strong>Előbb vegyél fel modelleket a <a href="#/models">Modellek</a> oldalon.</strong>'}</p>
    ${tasks.map((t) => `<div class="panel prov" data-task="${esc(t.id)}"><h3>${esc(t.label)}</h3><div class="st"></div>
      <div class="row"><label>Elsődleges <select class="r0"><option value="">— nincs (a feladat nem fut) —</option>${models.map((m) => opt(m, t.routes[0])).join('')}</select></label></div>
      <div class="row"><label>1. tartalék <select class="r1"><option value="">— nincs —</option>${models.map((m) => opt(m, t.routes[1])).join('')}</select></label>
        <label>2. tartalék <select class="r2"><option value="">— nincs —</option>${models.map((m) => opt(m, t.routes[2])).join('')}</select></label></div></div>`).join('')}`;
  view.querySelectorAll('[data-task]').forEach((box) => {
    const ids = () => [...new Set([0, 1, 2].map((i) => parseInt($('.r' + i, box).value, 10)).filter(Number.isInteger))];
    const status = () => {
      const list = ids().map((id) => models.find((m) => m.id === id)), st = $('.st', box);
      const ok = list.filter((m) => m && m.status === 'ok');
      st.innerHTML = !list.length ? '<span class="badge bad">Nem fut: válassz modellt</span>'
        : !ok.length ? '<span class="badge bad">Nem fut: egyik kiválasztott modell sem elérhető</span>'
        : ok.length < 2 ? '<span class="badge bad">Fut, de nincs tartalék: kiesés esetén leáll</span>'
        : (new Set(ok.map((m) => m.provider_id)).size < 2 ? '<span class="badge bad">Fut, tartalékkal, de ugyanattól a szolgáltatótól</span>' : '<span class="badge ok">Fut, tartalékkal</span>');
    };
    status();
    box.addEventListener('change', () => { status(); act(() => api(`/tasks/${box.dataset.task}/routes`, { method: 'PUT', body: { model_ids: ids() } }), 'Elmentve'); });
  });
}

async function pageLimits() {
  const [pl, allTasks, products] = await Promise.all([api('/plans'), api('/tasks'), api('/products')]);
  const tasks = allTasks.filter((t) => t.id !== 'recipe_refine' && t.id !== 'image_describe');   // a finomítás a receptgenerálás keretéből fogy
  const lim = (p, t) => pl.limits.find((l) => l.plan_id === p && l.task_id === t)?.per_week ?? 0;
  view.innerHTML = `<h1>Limitek és csomagok</h1>
    <p class="muted">Heti keret csomagonként és feladatonként (naptári hét, hétfő 00:00 UTC-től). A bővítő kredit ezen felül fogy. A kezdőértékek csak helyfoglalók, a végleges számok tulajdonosi döntésre várnak.</p>
    <div class="panel scroll"><table><tr><th>Csomag</th><th>AI elérhető</th>${tasks.map((t) => `<th>${esc(t.label)}</th>`).join('')}<th class="act">Műveletek</th></tr>
    ${pl.plans.map((p) => `<tr data-plan="${esc(p.id)}"><td>${esc(p.label)} <span class="muted">(${esc(p.id)})</span></td><td><input type="checkbox" class="switch en" ${p.ai_enabled ? 'checked' : ''}></td>
      ${tasks.map((t) => `<td><input type="number" min="0" max="1000" data-t="${esc(t.id)}" value="${lim(p.id, t.id)}"></td>`).join('')}<td class="act">${ib('save', 'data-a="save"', 'Sor mentése')}</td></tr>`).join('')}</table></div>
    <h2>App Store termékek</h2>
    <div class="panel scroll"><table><tr><th>Termékazonosító</th><th>Típus</th><th>Csomag</th><th class="n">Kredit</th><th class="act">Műveletek</th></tr>
    ${products.map((p) => `<tr><td>${esc(p.product_id)}</td><td>${p.kind === 'subscription' ? 'előfizetés' : 'kredit-csomag'}</td><td>${esc(p.plan_id || '')}</td><td class="n">${p.credits || ''}</td><td class="act">${ib('del', `data-del="${esc(p.product_id)}"`, 'Termék törlése')}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">Még nincs termék.</td></tr>'}</table>
      <div class="row"><input id="pp-id" placeholder="product id (App Store Connect)" size="30"><select id="pp-k"><option value="subscription">előfizetés</option><option value="credit_pack">kredit-csomag</option></select>
      <select id="pp-p">${pl.plans.map((p) => `<option value="${esc(p.id)}">${esc(p.label)}</option>`).join('')}</select><input id="pp-c" type="number" placeholder="kredit" min="0"><button id="pp-add" class="primary">Mentés</button></div></div>`;
  view.querySelectorAll('tr[data-plan]').forEach((tr) => tr.addEventListener('click', (e) => {
    if (e.target.dataset?.a !== 'save') return;
    const plan = tr.dataset.plan;
    act(async () => {
      await api(`/plans/${plan}`, { method: 'PUT', body: { chat_messages_per_conversation: String(Math.min(30, Math.max(1, parseInt($('#s-chat').value, 10) || 8))), ai_enabled: $('.en', tr).checked } });
      for (const inp of tr.querySelectorAll('input[data-t]')) await api('/limits', { method: 'PUT', body: { plan_id: plan, task_id: inp.dataset.t, per_week: parseInt(inp.value, 10) || 0 } });
    });
  }));
  $('#pp-add').onclick = () => act(async () => { await api('/products', { method: 'PUT', body: { product_id: $('#pp-id').value, kind: $('#pp-k').value, plan_id: $('#pp-p').value, credits: parseInt($('#pp-c').value, 10) || 0 } }); pageLimits(); });
  view.querySelectorAll('[data-del]').forEach((b) => (b.onclick = () => act(async () => { await api('/products/' + encodeURIComponent(b.dataset.del), { method: 'DELETE' }); pageLimits(); })));
}

async function pageUsage(offset = 0, f = {}) {
  if (f.from === undefined) { const [a, z] = RANGE_PRESETS[2][1](); f = { ...f, from: isoD(a), to: isoD(z) }; }   // alapból az elmúlt 7 nap
  const qs = new URLSearchParams({ days: 3650, limit: 50, offset, ...(f.from ? { from_ms: new Date(f.from + 'T00:00:00').getTime() } : {}), ...(f.to ? { to_ms: new Date(f.to + 'T00:00:00').getTime() + 86400000 } : {}), ...(f.user ? { user: f.user } : {}), ...(f.task_id ? { task_id: f.task_id } : {}), ...(f.ok ? { ok: f.ok } : {}), ...(f.all ? { final: 0 } : {}) });
  const r = await api('/usage?' + qs);
  view.innerHTML = `<h1>Kérések naplója</h1>
    <div class="row"><div class="field"><span class="lbl">Időszak</span><div id="f-range" class="rp"></div></div>
      <label>Felhasználó (ID eleje vagy név) <input id="f-u" value="${esc(f.user || '')}" size="16"></label>
      <label>Feladat <select id="f-t"><option value="">mind</option><option>recipe_generate</option><option>menu_chat</option><option>import_cleanup</option></select></label>
      <label>Eredmény <select id="f-o"><option value="">mind</option><option value="1">sikeres</option><option value="0">sikertelen</option></select></label>
      <label><input type="checkbox" class="switch" id="f-a" ${f.all ? 'checked' : ''}> minden próbálkozás</label><button id="f-go">Szűrés</button></div>
    <p class="muted">${fmt.format(r.total)} sor. Tartalom (prompt, válasz) nincs naplózva; a felhasználó csak álnévvel szerepel. A költség (USD) az adott szolgáltatói hívásé; a forint érték és a token-szám a költségre víve tooltipben látszik. Összesen a mutatott 50 sorra: ${usdTxt(r.rows.reduce((a, x) => a + (x.cost_usd_micro || 0), 0))}.</p>
    <div class="panel scroll"><table><tr><th>Státusz</th><th>Idő</th><th>Felhasználó</th><th>Feladat</th><th>Szolgáltató / modell</th><th class="n">Költség</th><th class="n">Válaszidő</th></tr>
    ${r.rows.map((x, i) => `<tr><td>${x.ok ? '<span class="badge ok">ok</span>' : `<button class="badge bad" data-err="${i}" title="A hiba okának megnyitása">error</button>`}</td><td>${when(x.ts)}</td><td>${who(x.principal_id)}<div class="muted">${esc(x.plan_id || '')}</div></td><td>${esc(x.task_id)}</td><td>${esc(x.provider_id || '–')}${x.model ? ' / ' + esc(x.model) : ''}</td>
      <td class="n" style="white-space:nowrap" title="${money(x.cost_usd_micro)} · token be/ki: ${x.in_tokens} / ${x.out_tokens}"><strong>${x.cost_usd_micro ? usdTxt(x.cost_usd_micro) : '–'}</strong></td><td class="n" style="white-space:nowrap">${x.latency_ms} ms</td></tr>`).join('') || '<tr><td colspan="7" class="muted">Nincs találat.</td></tr>'}</table></div>
    ${pager(r.total, offset)}`;
  $('#f-t').value = f.task_id || ''; $('#f-o').value = f.ok || '';
  const rng = { from: f.from || '', to: f.to || '' }; rangePicker($('#f-range'), rng, () => pageUsage(0, { ...cur() }));
  const cur = () => ({ from: rng.from, to: rng.to, user: $('#f-u').value.trim(), task_id: $('#f-t').value, ok: $('#f-o').value, all: $('#f-a').checked });
  view.querySelectorAll('[data-err]').forEach((bt) => (bt.onclick = () => { const x = r.rows[bt.dataset.err];
    openModal({ title: 'A hiba oka', html: `<p class="muted">${when(x.ts)} · ${esc(x.task_id)} · ${esc(x.provider_id || '–')}${x.model ? ' / ' + esc(x.model) : ''} · HTTP ${x.http_status || '–'}</p><pre style="white-space:pre-wrap;word-break:break-word">${esc(x.error_class || 'ismeretlen hiba')}</pre><div class="row modal-f"><button data-close>Bezár</button></div>` }); }));
  $('#f-go').onclick = () => pageUsage(0, cur());
  bindPager(view, (o) => pageUsage(o, cur()));
}

// Egy recept teljes megjelenítése (a receptgyorsítótár és az összehasonlítás is ezt használja).
api('/taxonomy').then((t) => { TX = t; }).catch(() => {});
const recipeHtml = (r) => {
  const known = new Set(['title', 'servings', 'time_minutes', 'ingredients', 'steps', 'meal_types', 'tags', 'contains_allergen_groups']);
  const list = (a, g) => (Array.isArray(a) && a.length ? a.map((x) => `<span class="badge" title="${esc(x)}">${esc(g ? txl(g, x) : x)}</span>`).join(' ') : '<span class="muted">–</span>');
  const extra = Object.entries(r).filter(([k, v]) => !known.has(k) && v != null && v !== '' && !(Array.isArray(v) && !v.length));
  return `<div class="panel recipe"><h3 style="margin-top:0">${esc(r.title)}</h3>
    <div class="row"><span>Adag: <strong>${esc(r.servings ?? '?')}</strong></span><span>Idő: <strong>${r.time_minutes != null ? esc(r.time_minutes) + ' perc' : '?'}</strong></span></div>
    <div class="row"><span class="muted">Étkezés</span> ${list(r.meal_types, 'meal_types')}<span class="muted">Címkék</span> ${list(r.tags, 'tags')}</div>
    <div class="row"><span class="muted">Allergén-csoportok</span> ${list(r.contains_allergen_groups, 'allergens')}</div>
    <h4>Hozzávalók</h4><table><tr><th>Név</th><th class="n">Mennyiség</th><th>Egység</th></tr>${(r.ingredients || []).map((i) => `<tr><td>${esc(i.name)}</td><td class="n">${esc(i.amount)}</td><td>${esc(i.unit)}</td></tr>`).join('')}</table>
    <h4>Elkészítés</h4><ol>${(r.steps || []).map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
    ${extra.map(([k, v]) => `<div class="muted">${esc(k)}: ${esc(typeof v === 'object' ? JSON.stringify(v) : v)}</div>`).join('')}</div>`;
};
const recipesFromText = (t) => { try { const j = JSON.parse(t); return Array.isArray(j.recipes) ? j.recipes : []; } catch { return null; } };

const RC_FILTERS = { q: 'Szabad szöveg (cím, hozzávaló, lépés, címke)', status: '', language: '', meal: '', allergen: '', avoid: '', diet: '', tag: 'Címke', model: 'Modell', refined: '', servings: 'Adag', max_minutes: 'Max. perc' };
let rcF = {}, TX = null;
const txl = (g, k) => (TX?.[g]?.[k]?.hu) || k, txList = (g, s) => JSON.parse(s).map((k) => txl(g, k)).join(', ');
async function pageRecipes(offset = 0) {
  TX = TX || await api('/taxonomy').catch(() => null);
  const opt = (g) => Object.entries(TX?.[g] || {}).map(([k, v]) => [k, v.hu]);
  const qs = Object.entries(rcF).filter(([, v]) => v).map(([k, v]) => `&${k}=${encodeURIComponent(v)}`).join('');
  const r = await api(`/recipes?limit=50&offset=${offset}${qs}`);
  const sel = (k, opts) => `<select data-f="${k}"><option value="">${k === 'status' ? 'minden állapot' : k === 'language' ? 'minden nyelv' : k === 'meal' ? 'minden étkezés' : k === 'tag' ? 'minden címke' : k === 'allergen' ? 'tartalmaz allergént…' : k === 'avoid' ? 'nem tartalmaz…' : k === 'diet' ? 'minden étrend' : 'finomítva is'}</option>${opts.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select>`;
  view.innerHTML = `<h1>Receptgyorsítótár</h1>
    <p class="muted">Az AI által készített receptek, később másoknak is felkínálhatók. A készítési paraméterek csak felsorolásos (nem személyes) mezők; felhasználóhoz nem köthetők. Az allergén-csoportot a modell állítja, az appnak újra kell ellenőriznie. A finomított változatok a „refined_by” paraméterrel jelöltek (a szabad szöveges finomítás nem kerül ide).</p>
    <div class="panel"><div class="row"><input data-f="q" type="search" placeholder="${RC_FILTERS.q}" style="flex:1;min-width:240px"><button id="rf-go" class="primary">Szűrés</button><button id="rf-clear">Szűrők törlése</button></div>
    <div class="row">${sel('status', [['new', 'új'], ['approved', 'jóváhagyott'], ['hidden', 'elrejtett']])}${sel('language', [['hu', 'hu'], ['en', 'en'], ['de', 'de'], ['es', 'es'], ['fr', 'fr'], ['pt', 'pt']])}${sel('meal', opt('meal_types'))}${sel('tag', opt('tags'))}${sel('diet', [['vegetarian', 'vegetáriánus'], ['vegan', 'vegán'], ['pescatarian', 'pescetáriánus']])}${sel('allergen', opt('allergens'))}${sel('avoid', opt('allergens'))}${sel('refined', [['1', 'csak finomított'], ['0', 'csak eredeti']])}</div>
    <div class="row"><input data-f="model" placeholder="Modell (pontos név)" size="22"><input data-f="servings" type="number" placeholder="Adag" style="width:6em"><input data-f="max_minutes" type="number" placeholder="Max. perc" style="width:7em"><span class="muted">${fmt.format(r.total)} találat</span></div></div>
    <div class="panel scroll"><table><tr><th>Létrehozva</th><th>Cím</th><th>Étkezés</th><th class="n">Adag / perc</th><th>Címkék</th><th>Allergén-csoport</th><th>Paraméterek</th><th>Állapot</th><th class="act">Műveletek</th></tr>
    ${r.rows.map((x) => `<tr data-id="${x.id}"><td>${when(x.created_at)}</td><td><a href="#" data-open="${x.id}">${esc(x.title)}</a></td><td>${esc(txList('meal_types', x.meal_types))}</td><td class="n">${x.servings ?? '–'} / ${x.time_minutes ?? '–'}</td><td>${esc(txList('tags', x.tags))}</td><td>${esc(txList('allergens', x.allergen_groups))}</td>
      <td class="muted">${esc(Object.entries(JSON.parse(x.params_json)).filter(([, v]) => (Array.isArray(v) ? v.length : v)).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join('/') : v}`).join('; '))}</td>
      <td>${esc(x.status)}</td><td class="act">${ib('approve', 'data-s="approved"', 'Jóváhagyás')} ${ib('hide', 'data-s="hidden"', 'Elrejtés')} ${ib('del', 'data-s="del"', 'Recept törlése')}</td></tr>`).join('') || '<tr><td colspan="9" class="muted">Nincs a szűrésnek megfelelő recept.</td></tr>'}</table></div>
    ${pager(r.total, offset)}`;
  view.querySelectorAll('[data-f]').forEach((el) => { el.value = rcF[el.dataset.f] || ''; if (el.tagName === 'SELECT') el.onchange = () => { rcF[el.dataset.f] = el.value; pageRecipes(0); }; else el.onkeydown = (ev) => { if (ev.key === 'Enter') $('#rf-go').click(); }; });
  $('#rf-go').onclick = () => { view.querySelectorAll('[data-f]').forEach((el) => { rcF[el.dataset.f] = el.value.trim(); }); pageRecipes(0); };
  $('#rf-clear').onclick = () => { rcF = {}; pageRecipes(0); };
  bindPager(view, (o) => pageRecipes(o));
  view.querySelectorAll('tr[data-id]').forEach((tr) => tr.addEventListener('click', async (e) => {
    if (e.target.dataset?.open) {
      e.preventDefault();
      const d = await api('/recipes/' + e.target.dataset.open).catch((er) => { toast('Hiba: ' + er.message); return null; });
      if (d) openModal({ title: d.recipe?.title || 'Recept', wide: true, html: `<p class="muted">Modell: ${esc(d.provider_id || '?')}/${esc(d.model || '?')} · nyelv: ${esc(d.language)} · állapot: ${esc(d.status)} · felhasználva: ${d.uses}x. A kérés szabad szövege és a felhasználó azonosítója nincs eltárolva.</p>` + recipeHtml(d.recipe) + '<div class="row modal-f"><button data-close>Bezárás</button></div>' });
      return;
    }
    const s = e.target.dataset?.s; if (!s) return;
    if (s === 'del') { if (confirm('Törlöd a receptet?')) act(async () => { await api('/recipes/' + tr.dataset.id, { method: 'DELETE' }); pageRecipes(offset); }); }
    else act(async () => { await api('/recipes/' + tr.dataset.id, { method: 'PUT', body: { status: s } }); pageRecipes(offset); });
  }));
}

async function pageSettings() {
  const [s, tasks] = await Promise.all([api('/settings'), api('/tasks')]);
  view.innerHTML = `<h1>Beállítások</h1>
    <div class="panel"><div class="row"><label><input type="checkbox" class="switch" id="s-en" ${s.ai_enabled === '1' ? 'checked' : ''}> AI bekapcsolva (globális kapcsoló)</label></div>
    <div class="row"><label><input type="checkbox" class="switch" id="s-open" ${s.open_pro_for_attested === '1' ? 'checked' : ''}> Tesztelő mód: a hitelesített eszköz vásárlás nélkül is „Tesztelő" csomagot kap (TestFlight idejére; élesítéskor kapcsold ki)</label></div>
    <div class="row"><label><input type="checkbox" class="switch" id="s-sbx" ${s.allow_sandbox_receipts === '1' ? 'checked' : ''}> Sandbox (TestFlight) tranzakciók elfogadása</label></div>
    <div class="row"><label><input type="checkbox" class="switch" id="s-dev" ${s.allow_dev_attest === '1' ? 'checked' : ''}> Fejlesztői App Attest környezet elfogadása (Xcode-ból telepített build)</label></div>
    <div class="row"><label>USD → Ft árfolyam <input id="s-fx" type="number" step="any" value="${esc(s.usd_huf)}"></label>
      <label>Kérés / perc / felhasználó <input id="s-rate" type="number" value="${esc(s.rate_per_min)}"></label>
      <label>Havi költségplafon (USD, 0 = nincs) <input id="s-bud" type="number" step="any" value="${esc(s.monthly_budget_usd)}"></label>
      <label>Menüchat: ingyenes üzenetek beszélgetésenként (az első üzenet fogyaszt 1 egységet a heti keretből, a többi nem; alap: 8) <input id="s-chat" type="number" min="1" max="30" value="${esc(s.chat_messages_per_conversation || '8')}" style="width:5em"></label>
      <label>Napló megőrzése (nap) <input id="s-ret" type="number" value="${esc(s.retention_days)}"></label>
      <label>Kivezetés-jelzés küszöbei (nap) <input id="s-warn" value="${esc(s.retire_warn_days)}" size="10"></label>
      <label>Modell-lista és árak frissítése (naponként; alap: 7) <input id="s-sync" type="number" min="1" max="30" value="${esc(s.sync_interval_days || '7')}" style="width:5em"></label></div>
    <button class="primary" id="s-save">Mentés</button></div>
    <h2>Feladatok: promptok és séma</h2>
    ${tasks.map((t) => `<div class="panel prov" data-task="${esc(t.id)}"><div class="row" style="margin:0"><strong>${esc(t.label)}</strong><span class="muted">(${esc(t.id)})</span><span class="muted">max ${t.max_output_tokens} kimeneti token</span><button data-a="edit" style="margin-left:auto">Szerkesztés</button></div></div>`).join('')}`;
  $('#s-save').onclick = () => act(async () => { await api('/settings', { method: 'PUT', body: { ai_enabled: $('#s-en').checked ? '1' : '0', open_pro_for_attested: $('#s-open').checked ? '1' : '0', allow_sandbox_receipts: $('#s-sbx').checked ? '1' : '0', allow_dev_attest: $('#s-dev').checked ? '1' : '0', usd_huf: $('#s-fx').value, rate_per_min: $('#s-rate').value, monthly_budget_usd: $('#s-bud').value, retention_days: $('#s-ret').value, retire_warn_days: $('#s-warn').value, sync_interval_days: $('#s-sync').value } }); });
  view.querySelectorAll('[data-task]').forEach((box) => box.addEventListener('click', (e) => {
    if (e.target.dataset?.a !== 'edit') return;
    const t = tasks.find((x) => x.id === box.dataset.task);
    openModal({ title: `Feladat: ${t.label}`, wide: true, html: `<label>Rendszer-prompt<textarea class="sp" rows="12">${esc(t.system_prompt)}</textarea></label>
      <label>Kimeneti JSON-séma<textarea class="sc" rows="8">${esc(t.schema_json || '')}</textarea></label>
      <div class="row"><label>Max kimeneti token <input class="mo" type="number" value="${t.max_output_tokens}"></label><label>Max bemenet (karakter) <input class="mi" type="number" value="${t.max_input_chars}"></label>
        <label><input type="checkbox" class="switch cr" ${t.cache_recipes ? 'checked' : ''}> receptek mentése a gyorsítótárba</label></div>
      <div class="row modal-f"><button class="primary" data-a="save">Mentés</button><button data-close>Mégse</button></div>`,
    onMount: (mb, { close, clean }) => mb.addEventListener('click', (ev) => { if (ev.target.dataset?.a !== 'save') return;
      act(async () => { await api('/tasks/' + t.id, { method: 'PUT', body: { system_prompt: $('.sp', mb).value, schema_json: $('.sc', mb).value || null, max_output_tokens: parseInt($('.mo', mb).value, 10), max_input_chars: parseInt($('.mi', mb).value, 10), cache_recipes: $('.cr', mb).checked } }); clean(); close(); pageSettings(); }); }) });
  }));
}

const imState = { q: '', vendors: new Set(), rec: true, sel: new Set(), sort: 'price', cap: 0.25, desc: true, model: '', fails: {} };
async function pageImages() {
  const d = await api('/images'); const c = d.settings;
  const kb = (b) => (b / 1024).toFixed(0) + ' KB';
  view.innerHTML = `<h1>Receptképek (AI)</h1>
    <p class="muted">AI-kép a mentett receptekhez, az app gombnyomásra kéri. A közös gyorsítótárbeli recept képe egyszer készül és közös; a felhasználó saját vagy importált receptjének képe nem marad a szerveren. Kikapcsolt állapotban az app el sem mutatja a gombot.</p>
    <div class="panel"><div class="row"><label><input type="checkbox" class="switch" id="im-en" ${c.enabled ? 'checked' : ''}> Receptkép funkció bekapcsolva</label>
      ${d.ai_binding ? '' : '<span class="badge bad">nincs Workers AI kötés</span>'}</div>
      <div class="row"><span>Használt képmodell: <strong id="im-cur"></strong> <span class="muted">(a lenti lista ✓ gombjával váltható)</span></span>
        <label class="imsz">Szélesség <input id="im-w" type="number" style="width:6em" value="${c.width}"></label><label class="imsz">Magasság <input id="im-h" type="number" style="width:6em" value="${c.height}"></label></div>
      <div class="row"><label>Napi képkorlát (db, egész szerver) <input id="im-max" type="number" style="width:7em" value="${c.dailyMax}"></label>
        <label>Napi költségkorlát (USD) <input id="im-usd" type="number" step="any" style="width:7em" value="${c.dailyUsd}"></label>
        <label>Közös képek tárolása (legfeljebb db) <input id="im-store" type="number" style="width:7em" value="${c.storeMax}"></label></div>
      <p class="muted" id="im-note"></p><p class="muted">Ma: az appból ${d.today.count} kép, ${d.today.cost_usd.toFixed(4)} USD (ez számít a napi korlátba); az adminból (próba, összehasonlítás) ${d.today_admin.count} kép, ${d.today_admin.cost_usd.toFixed(4)} USD (ez nem számít bele). A napi korlát UTC-éjfélkor nullázódik, mint a Cloudflare napi ingyenes kerete). Becsült ár / kép (a kiválasztott modellel): ${d.est_cost_usd == null ? 'ismeretlen' : d.est_cost_usd.toFixed(5) + ' USD'} (listaár). Tárolt képek: ${d.stored.count} db, ${kb(d.stored.bytes)}. A heti keretet a „Limitek és csomagok" oldalon a „Receptkép" feladatnál állítod; a képkészítő prompt a „Feladatok" oldalon szerkeszthető ({description}, {title}, {ingredients}).</p>
      <button class="primary" id="im-save">Mentés</button></div>
    <h2>Próbakép készítése</h2>
    <div class="panel"><div class="row"><label>Recept címe <input id="sm-t" size="30" placeholder="Csirkepaprikás nokedlivel"></label>
      <label>Hozzávalók (vesszővel) <input id="sm-i" size="46" placeholder="csirkecomb, hagyma, paprikapor, tejföl, liszt, tojás"></label>
      <button class="primary" id="sm-go">Kép készítése</button><button id="sm-3">3 magyar étel mintája</button></div><p class="muted">A próbakép a funkció-kapcsolótól függetlenül elkészül, a napi korlátba beleszámít. A szöveg nem kerül felhasználóhoz.</p></div>
    <h2>Képmodellek és összehasonlítás</h2>
    <div class="panel"><p class="muted">Jelölj ki modelleket, és ugyanaz a három magyar étel elkészül mindegyikkel, egymás mellett. Indítás előtt kiírjuk a becsült költséget; a futás megáll, ha a tényleges költség eléri a plafont. A fizetős modellek valódi pénzbe kerülnek (a Workers AI napi 10 000 ingyenes neuronját a drágábbak gyorsan elviszik).</p>
      <div id="im-selbox"></div>
      <div class="row"><input id="im-q" type="search" placeholder="Keresés modellnév vagy gyártó szerint" style="flex:1;min-width:240px"><label class="chk"><input type="checkbox" class="switch" id="im-rec" checked> csak az ajánlottak</label>
        <button id="im-or" type="button">OpenRouter modellek frissítése</button><button id="im-restore" type="button" ${d.hidden.length ? '' : 'hidden'}>Törölt modellek (${d.hidden.length})</button></div>
      <div class="row chips" id="im-vend"></div><div id="cm-prog" class="muted"></div>
      <div class="scroll"><table id="im-tbl"></table></div></div>
    <div class="row"><button id="cm-clear">Összehasonlító képek törlése</button></div>
    <div class="panel scroll" id="cm-res"></div>
    <h2>Képek</h2>
    <div class="gallery">${d.images.map((x) => `<figure data-fp="${esc(x.fingerprint)}"><img class="zoom" loading="lazy" src="/admin/api/images/${encodeURIComponent(x.fingerprint)}/data" alt="${esc(x.title)}"><figcaption><strong>${esc(x.title)}</strong><span class="muted">${x.kind === 'sample' ? 'próbakép' : 'közös'} · ${x.width}×${x.height} · ${kb(x.bytes)}</span>${ib('del', 'data-del="1"', 'Kép törlése')}</figcaption></figure>`).join('') || '<p class="muted">Még nincs kép.</p>'}</div>`;
  const DISHES = [['Csirkepaprikás nokedlivel', 'csirkecomb, hagyma, paprikapor, tejföl, liszt, tojás'], ['Húsleves cérnametélttel', 'marhahús, répa, petrezselyemgyökér, zeller, cérnametélt, fehérrépa'], ['Túrós csusza', 'szélesmetélt, túró, tejföl, szalonna, vaj']];
  const S = imState; S.model = c.model; $('#im-q').value = S.q; $('#im-rec').checked = S.rec;
  const lab = (id) => d.models.find((m) => m.id === id)?.label || id;
  const price = (m) => m.measured_usd ?? m.est_usd;
  const priceTxt = (m) => (m.measured_usd != null ? `<strong>${m.measured_usd.toFixed(4)} USD</strong> <span class="muted">(mért)</span>` : m.est_usd != null ? `~${m.est_usd.toFixed(4)} USD${m.token_based ? ' <span class="muted">(token alapú becslés)</span>' : ''}` : '<span class="muted">ismeretlen, a futás után látszik</span>');
  const visible = () => { const q = S.q.trim().toLowerCase(); let l = d.models.filter((m) => !q || (m.label + ' ' + m.id + ' ' + m.vendor).toLowerCase().includes(q));
    if (S.vendors.size) l = l.filter((m) => S.vendors.has(m.vendor));
    if (S.rec && !q && !S.vendors.size) l = l.filter((m) => m.rec || S.sel.has(m.id) || m.id === S.model);
    return l.sort((a, b) => S.sort === 'name' ? a.label.localeCompare(b.label) : (price(a) ?? 1e9) - (price(b) ?? 1e9)); };
  const total = () => { const cs = [...S.sel].map((id) => d.models.find((m) => m.id === id)).filter(Boolean); const known = cs.filter((m) => price(m) != null); return { cs, sum: known.reduce((a, m) => a + price(m), 0) * DISHES.length, unk: cs.length - known.length }; };
  const renderSel = () => { const { cs, sum, unk } = total();
    $('#im-selbox').innerHTML = cs.length ? `<div class="panel inner"><div class="row chips">${cs.map((m) => `<button class="chip active" data-unsel="${esc(m.id)}" title="Kijelölés törlése">${esc(m.label)} ✕</button>`).join('')}</div>
      <div class="row"><span>Becsült költség: <strong>~${sum.toFixed(4)} USD</strong> (${cs.length} modell × ${DISHES.length} étel${unk ? `; ${unk} modell ára ismeretlen, ezeknél a plafon véd` : ''})</span></div>
      <div class="row"><label>Költségplafon (USD) <input id="cm-cap" type="number" step="any" value="${S.cap}" style="width:7em"></label>
        <label class="chk"><input type="checkbox" id="cm-desc" ${S.desc ? 'checked' : ''}> angol vizuális leírás a képmodellnek (szövegmodell írja, ~0,0005 USD/étel)</label>
        <button class="primary" id="cm-go">Összehasonlítás indítása</button>${ib('del', 'id="im-delsel"', 'Kijelöltek törlése a listából')}</div></div>` : '';
    view.querySelectorAll('[data-unsel]').forEach((b) => (b.onclick = () => { S.sel.delete(b.dataset.unsel); renderList(); }));
    const go = $('#cm-go'); if (go) go.onclick = () => runCmp();
    const dl = $('#im-delsel'); if (dl) dl.onclick = () => { if (confirm(`Törlöd a kijelölt ${S.sel.size} modellt a listából?`)) act(async () => { await api('/images/hide', { method: 'POST', body: { ids: [...S.sel] } }); S.sel.clear(); await pageImages(); }); }; };
  const renderList = () => { const l = visible(); const vs = {}; d.models.forEach((m) => { vs[m.vendor] = (vs[m.vendor] || 0) + 1; });
    $('#im-vend').innerHTML = Object.entries(vs).sort().map(([v, n]) => `<button class="chip ${S.vendors.has(v) ? 'active' : ''}" data-v="${esc(v)}">${esc(v)} <span class="muted">${n}</span></button>`).join('');
    $('#im-tbl').innerHTML = `<tr><th></th><th>Modell</th><th>Gyártó</th><th class="n"><a href="#" data-sort="price">Ár / kép ${S.sort === 'price' ? '↑' : ''}</a></th><th>Típus</th><th class="act">Műveletek</th></tr>` + (l.map((m) => `<tr data-id="${esc(m.id)}"><td><input type="checkbox" data-cm="${esc(m.id)}" ${S.sel.has(m.id) ? 'checked' : ''}></td>
      <td><strong>${esc(m.label)}</strong>${m.rec ? ' <span class="badge ok">ajánlott</span>' : ''}${m.id === S.model ? ' <span class="badge ok">használt</span>' : ''}<div class="muted" ${m.raw_price ? `title="${esc(m.raw_price)}"` : ''}>${esc(m.note)}</div></td><td>${esc(m.vendor)}</td><td class="n">${priceTxt(m)}</td>
      <td>${m.paid ? '<span class="badge bad">fizetős</span>' : '<span class="badge ok">ingyenes keretből</span>'}</td>
      <td class="act">${m.id === S.model ? '' : ib('approve', 'data-use="1"', 'Ezt használja az app')} ${m.id === S.model ? '' : ib('del', 'data-rm="1"', 'Törlés a listából')}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">Nincs találat. Töröld a szűrőket, vagy kapcsold ki a „csak az ajánlottak” kapcsolót.</td></tr>');
    $('#im-cur').textContent = lab(S.model); const m0 = d.models.find((m) => m.id === S.model); view.querySelectorAll('.imsz input').forEach((i) => { i.disabled = m0 && !m0.sizable; }); $('#im-note').textContent = m0 ? m0.note + (m0.sizable ? '' : ' A méret mezők ennél a modellnél nem érvényesek.') : '';
    view.querySelectorAll('#im-vend .chip').forEach((b) => (b.onclick = () => { S.vendors.has(b.dataset.v) ? S.vendors.delete(b.dataset.v) : S.vendors.add(b.dataset.v); renderList(); }));
    view.querySelectorAll('[data-cm]').forEach((x) => x.addEventListener('change', () => { x.checked ? S.sel.add(x.dataset.cm) : S.sel.delete(x.dataset.cm); renderSel(); }));
    view.querySelectorAll('[data-sort]').forEach((a) => (a.onclick = (e) => { e.preventDefault(); S.sort = S.sort === 'price' ? 'name' : 'price'; renderList(); }));
    view.querySelectorAll('#im-tbl tr[data-id]').forEach((tr) => tr.addEventListener('click', (e) => { const id = tr.dataset.id;
      if (e.target.closest('[data-use]')) { S.model = id; act(async () => { await api('/settings', { method: 'PUT', body: { image_model: id } }); await pageImages(); }, 'Képmodell beállítva'); }
      if (e.target.closest('[data-rm]') && confirm('Törlöd a modellt a listából? A frissítés sem hozza vissza, de a „Törölt modellek" gombbal visszaállítható.')) act(async () => { await api('/images/hide', { method: 'POST', body: { ids: [id] } }); S.sel.delete(id); await pageImages(); }); }));
    renderSel(); };
  $('#im-q').oninput = (e) => { S.q = e.target.value; renderList(); $('#im-q').focus(); };
  $('#im-rec').onchange = (e) => { S.rec = e.target.checked; renderList(); };
  $('#im-restore').onclick = () => openModal({ title: 'Törölt modellek', html: `<table>${d.hidden.map((m) => `<tr><td>${esc(m.label)}</td><td class="act"><button data-r="${esc(m.id)}">Visszaállítás</button></td></tr>`).join('')}</table><div class="row modal-f"><button class="primary" data-r="*">Mind visszaállítása</button><button data-close>Bezár</button></div>`,
    onMount: (mb, { close }) => mb.addEventListener('click', (e) => { const r = e.target.dataset?.r; if (!r) return; act(async () => { await api('/images/restore', { method: 'POST', body: r === '*' ? { all: true } : { ids: [r] } }); close(); await pageImages(); }, 'Visszaállítva'); }) });
  $('#im-or').onclick = async () => { const b = $('#im-or'); b.disabled = true; try {
    $('#cm-prog').textContent = 'OpenRouter modell-lista lekérése…'; const r = await api('/images/or-refresh', { method: 'POST' });
    let off = 0, priced = 0, sample = ''; for (let i = 0; i < 20; i++) { $('#cm-prog').textContent = `Árak lekérése (${off}/${r.count})…`; const x = await api('/images/or-prices', { method: 'POST', body: { offset: off } }); priced += x.priced; sample = sample || x.sample; off = x.next; if (x.done) break; }
    toast(`OpenRouter: ${r.count} képmodell, ${priced} ára ismert`); if (!priced) console.log('ár-minta:', sample); await pageImages();
  } catch (e) { toast('Hiba: ' + e.message); } finally { b.disabled = false; } };
  const renderCmp = (rows) => { const by = {}; rows.forEach((r) => { (by[r.model] = by[r.model] || []).push(r); }); Object.keys(S.fails).forEach((m) => { by[m] = by[m] || []; });
    const cell = (m, rs, x) => { const r = rs.find((y) => y.title === x[0]); if (r) return `<td><img class="zoom cmp-img" src="/admin/api/images/${encodeURIComponent(r.fingerprint)}/data" alt="${esc(lab(m) + ' – ' + r.title)}"><div class="muted">${(r.cost_usd_micro / 1e6).toFixed(4)} USD · ${(r.latency_ms / 1000).toFixed(1)} s · ${r.width}×${r.height}</div>${r.description ? `<details><summary class="muted">leírás</summary><div class="muted" style="max-width:220px">${esc(r.description)}</div></details>` : ''}</td>`;
      const f = S.fails[m]?.[x[0]]; return `<td class="${f ? 'bad-txt' : 'muted'}" style="max-width:220px">${f ? esc(f) : 'nem készült el'}</td>`; };
    $('#cm-res').innerHTML = Object.keys(by).length ? `<table><tr><th>Modell</th>${DISHES.map((x) => `<th>${esc(x[0])}</th>`).join('')}<th class="n">Összesen</th><th class="act">Művelet</th></tr>${Object.entries(by).map(([m, rs]) => `<tr><td><strong>${esc(lab(m))}</strong></td>${DISHES.map((x) => cell(m, rs, x)).join('')}<td class="n">${(rs.reduce((a, r) => a + r.cost_usd_micro, 0) / 1e6).toFixed(4)} USD${rs.length ? `<br><span class="muted">átl. ${(rs.reduce((a, r) => a + r.latency_ms, 0) / rs.length / 1000).toFixed(1)} s</span>` : ''}</td><td class="act">${rs.length < DISHES.length ? ib('go', `data-retry="${esc(m)}"`, 'A hiányzó képek újrakészítése') : ''}</td></tr>`).join('')}</table>` : '<p class="muted">Még nincs összehasonlítás.</p>';
    view.querySelectorAll('[data-retry]').forEach((bt) => (bt.onclick = () => runCmp([bt.dataset.retry])));
    view.querySelectorAll('#cm-res img.zoom').forEach((im) => im.addEventListener('click', () => openModal({ title: im.alt, wide: true, html: `<img src="${im.src}" alt="${esc(im.alt)}" style="width:100%;height:auto;border-radius:10px;display:block">` }))); };
  let cmpRows = d.compare;
  renderCmp(cmpRows);
  $('#cm-clear').onclick = () => { if (confirm('Törlöd az összehasonlító képeket?')) act(async () => { await api('/images/compare', { method: 'DELETE' }); S.fails = {}; pageImages(); }); };
  async function runCmp(only) {
    const cs = only || [...S.sel]; if (!cs.length) return; const capEl = $('#cm-cap'); if (capEl) S.cap = parseFloat(capEl.value) || 0.25; const dEl = $('#cm-desc'); if (dEl) S.desc = dEl.checked;
    let spent = 0; const descs = {}; const go = $('#cm-go'); if (go) go.disabled = true; let stop = '';
    try {
      for (const id of cs) {
        S.fails[id] = S.fails[id] || {};
        for (const [t, ing] of DISHES) {
          if (cmpRows.some((r) => r.model === id && r.title === t)) continue;   // már van ilyen kép (újraindításnál csak a hiányzók készülnek)
          if (stop) { S.fails[id][t] = stop; continue; }
          if (spent >= S.cap) { stop = `kihagyva: a költségplafon (${S.cap} USD) elfogyott`; S.fails[id][t] = stop; continue; }
          $('#cm-prog').textContent = `Készül: ${lab(id)} – ${t} (eddig ${spent.toFixed(4)} USD)`;
          try {
            if (S.desc && !descs[t]) { const dr = await api('/images/describe', { method: 'POST', body: { title: t, ingredients: ing } }); descs[t] = dr.description; spent += dr.cost_usd; }
            const r = await api('/images/compare', { method: 'POST', body: { model: id, title: t, ingredients: ing, description: S.desc ? descs[t] : '' } }); spent += r.cost_usd;
            delete S.fails[id][t];
            cmpRows = [{ fingerprint: r.fingerprint, model: id, title: t, description: r.description, width: r.width, height: r.height, cost_usd_micro: Math.round(r.cost_usd * 1e6), latency_ms: r.latency_ms }, ...cmpRows];
          } catch (e) { S.fails[id][t] = 'hiba: ' + e.message; }
          renderCmp(cmpRows);
        }
        if (!Object.keys(S.fails[id]).length) delete S.fails[id];
      }
    } finally { renderCmp(cmpRows); $('#cm-prog').textContent = `Kész, tényleges költség: ${spent.toFixed(4)} USD.${stop ? ' ' + stop + '.' : ''} A mért árak a listában a következő betöltéstől látszanak.`; const g2 = $('#cm-go'); if (g2) g2.disabled = false; }
  }
  renderList();
  $('#im-save').onclick = () => act(async () => { await api('/settings', { method: 'PUT', body: { recipe_image_enabled: $('#im-en').checked ? '1' : '0', image_width: $('#im-w').value, image_height: $('#im-h').value, image_daily_max: $('#im-max').value, image_daily_usd: $('#im-usd').value, image_store_max: $('#im-store').value } }); pageImages(); });
  $('#sm-go').onclick = () => { const b = $('#sm-go'); b.disabled = true; b.textContent = 'Készül…'; act(async () => { try { await api('/images', { method: 'POST', body: { title: $('#sm-t').value, ingredients: $('#sm-i').value } }); } finally { pageImages(); } }, 'Kész'); };
  $('#sm-3').onclick = () => { const b = $('#sm-3'); b.disabled = true; b.textContent = 'Készül (kb. fél perc)…'; act(async () => { try {
    for (const [title, ingredients] of [['Csirkepaprikás nokedlivel', 'csirkecomb, hagyma, paprikapor, tejföl, liszt, tojás'], ['Húsleves cérnametélttel', 'marhahús, répa, petrezselyemgyökér, zeller, cérnametélt, fehérrépa'], ['Túrós csusza', 'szélesmetélt, túró, tejföl, szalonna, vaj']]) await api('/images', { method: 'POST', body: { title, ingredients } });
  } finally { pageImages(); } }, 'Kész: 3 próbakép'); };
  view.querySelectorAll('img.zoom').forEach((im) => im.addEventListener('click', () => openModal({ title: im.alt, wide: true, html: `<img src="${im.src}" alt="${esc(im.alt)}" style="width:100%;height:auto;border-radius:10px;display:block">` })));
  view.querySelectorAll('figure').forEach((f) => f.addEventListener('click', (e) => { if (!e.target.closest('[data-del]')) return; if (confirm('Törlöd a képet?')) act(async () => { await api('/images/' + encodeURIComponent(f.dataset.fp), { method: 'DELETE' }); pageImages(); }); }));
}

async function pageAudit() {
  const [al, au] = await Promise.all([api('/alerts'), api('/audit')]);
  setTimeout(() => view.querySelectorAll('[data-del-alert]').forEach((b) => b.addEventListener('click', () => act(async () => { await api('/alerts/' + b.dataset.delAlert, { method: 'DELETE' }); pageAudit(); }, 'Eltüntetve'))), 0);
  view.innerHTML = `<h1>Riasztások és napló</h1><h2>Riasztások</h2><div class="panel scroll"><table><tr><th>Idő</th><th>Típus</th><th>Részlet</th><th>Értesítve</th><th class="act">Műveletek</th></tr>
    ${al.map((a) => `<tr><td>${when(a.ts)}</td><td>${esc(a.kind)}</td><td>${esc(a.detail)}</td><td>${a.notified ? 'igen' : 'nem'}</td><td class="act"><button class="icon-btn danger" data-del-alert="${a.id}" title="Riasztás eltüntetése" aria-label="Riasztás eltüntetése">${ic('trash-can')}</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">Nincs riasztás.</td></tr>'}</table></div>
    <h2>Admin-műveletek</h2><div class="panel scroll"><table><tr><th>Idő</th><th>Ki</th><th>Mit</th><th>Részlet</th></tr>
    ${au.map((a) => `<tr><td>${when(a.ts)}</td><td>${esc(a.actor)}</td><td>${esc(a.action)}</td><td class="muted">${esc(a.detail || '')}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Még nincs művelet.</td></tr>'}</table></div>`;
}


async function pageCompare() {
  const [models, cases, runs] = await Promise.all([api('/models'), api('/compare/cases'), api('/compare/runs')]);
  const usable = models.filter((m) => m.status === 'ok');
  view.innerHTML = `<h1>Modell-összehasonlítás</h1>
    <p class="muted">Valódi magyar receptkérésekkel futtatja a kiválasztott modelleket (a Receptgenerálás prompt és séma szerint). Az eredmények mentődnek: elhagyhatod az oldalt, később visszatérhetsz, és a megszakadt futás folytatható. Minden hívás valódi költséget jelent, a plafon elérésekor a futás leáll.</p>
    <div class="row"><button id="cp-open" class="primary">Új összehasonlítás indítása</button></div>
    <h2>Futások</h2><div id="cp-runs"></div><div id="cp-view"></div>`;
  let active = null;               // a most éppen ezen az oldalon futó futás
  let lastRows = [], lastRun = '';
  const download = (name, type, text) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
  const alive = () => document.body.contains($('#cp-runs'));
  const renderRuns = (list) => {
    $('#cp-runs').innerHTML = list.length ? `<div class="panel scroll"><table><tr><th>Mikor</th><th>Modell</th><th>Kész / összes</th><th>Költség</th><th class="act">Műveletek</th></tr>${list.map((r) => `<tr><td>${when(r.ts)}</td><td>${r.models}</td>
      <td>${r.done + r.errors} / ${r.rows}${r.pending ? ` <span class="badge bad">${r.pending} hátra</span>` : ''}${r.errors ? ` <span class="badge bad">${r.errors} hiba</span>` : ''}</td><td>${usdTxt(r.cost_micro)}</td>
      <td class="act">${ib('open', `data-open="${esc(r.run_id)}"`, 'Futás megnyitása')}${r.pending && active !== r.run_id ? ` ${ib('go', `data-go="${esc(r.run_id)}"`, 'Futás folytatása')}` : ''} ${ib('del', `data-delrun="${esc(r.run_id)}"`, 'Futás törlése (az összes eredmény végleg törlődik)')}</td></tr>`).join('')}</table></div>` : '<p class="muted">Még nem volt futás.</p>';
  };
  const refreshRuns = async () => renderRuns(await api('/compare/runs'));
  const detail = (r) => {
    const checks = r.checks_json ? JSON.parse(r.checks_json) : [];
    return `<tr><td>${esc(r.provider)}/${esc(r.model)}</td><td>${esc(r.case_id)}</td><td>${r.status === 'pending' ? '<span class="badge bad">vár</span>' : r.status === 'error' ? badge('hiba') + ' ' + esc(r.error || '') : (r.ok ? badge('ok') : badge('figyelem')) + ` ${r.recipes} recept`}</td>
      <td>${r.latency_ms != null ? (r.latency_ms / 1000).toFixed(1) + ' mp' : ''}</td><td>${r.in_tokens != null ? r.in_tokens + ' / ' + r.out_tokens : ''}</td><td>${r.status === 'pending' ? '' : usdTxt(r.cost_micro)}</td>
      <td>${checks.map((c) => `<div>${c.ok ? '✓' : '✗'} ${esc(c.name)}${c.detail ? ' <span class="muted">(' + esc(c.detail) + ')</span>' : ''}</div>`).join('')}${r.text ? `${ib('view', `data-ans="${r.id}"`, 'Válasz megnyitása')}` : ''}</td><td class=\"act\"><button class=\"icon-btn danger\" data-delrow=\"${r.id}\" title=\"Eredmény törlése\" aria-label=\"Eredmény törlése\">${ic('trash-can')}</button></td></tr>`;
  };
  const showRun = async (run_id) => {
    const rows = await api('/compare/runs/' + encodeURIComponent(run_id));
    const by = {};
    rows.filter((r) => r.status !== 'pending').forEach((r) => { const k = `${r.provider}/${r.model}`; const b = by[k] || (by[k] = { n: 0, ok: 0, ms: 0, cost: 0, err: 0 }); b.n++; b.ms += r.latency_ms || 0; b.cost += r.cost_micro; if (r.ok) b.ok++; if (r.status === 'error') b.err++; });
    $('#cp-view').innerHTML = `<h2>Eredmény</h2><div class="panel scroll"><table><tr><th>Modell</th><th>Hibátlan / futott</th><th>Átlagos idő</th><th>Költség / kérés</th></tr>${Object.entries(by).map(([k, b]) => `<tr><td>${esc(k)}</td><td>${b.ok} / ${b.n}${b.err ? ` <span class="badge bad">${b.err} hiba</span>` : ''}</td><td>${(b.ms / b.n / 1000).toFixed(1)} mp</td><td>${usdTxt(b.cost / b.n)} (${money(b.cost / b.n)})</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Még nincs kész kérés.</td></tr>'}</table></div>
      <h2>Részletek</h2><div class="panel scroll"><table><tr><th>Modell</th><th>Kérés</th><th>Eredmény</th><th>Idő</th><th>Token be/ki</th><th>Költség</th><th>Ellenőrzések</th><th class="act">Műveletek</th></tr>${rows.map(detail).join('')}</table></div>`;
    lastRows = rows; lastRun = run_id;
    $('#cp-view').insertAdjacentHTML('afterbegin', '<div class="row"><button id="cp-exp-json">Exportálás (JSON, teljes válaszokkal)</button><button id="cp-exp-csv">Exportálás (CSV, összegzés)</button></div>');
    return rows;
  };
  const drive = async (run_id) => {
    if (active) return toast('Már fut egy összehasonlítás');
    active = run_id; await refreshRuns();
    try {
      for (;;) {
        const rows = await showRun(run_id);
        const next = rows.find((r) => r.status === 'pending');
        if (!next) break;
        if (!alive()) return;       // elhagyta az oldalt: a futás megáll, később folytatható
        $('#cp-run-st')?.remove();
        $('#cp-view').insertAdjacentHTML('afterbegin', `<p id="cp-run-st" class="muted">Fut: ${esc(next.provider)}/${esc(next.model)}, ${esc(next.case_id)}… (${rows.filter((r) => r.status !== 'pending').length + 1} / ${rows.length})</p>`);
        await api('/compare/run', { method: 'POST', body: { row_id: next.id } });
      }
      toast('Az összehasonlítás kész');
    } catch (e) { toast('Hiba: ' + e.message); }
    active = null; if (alive()) await refreshRuns();
  };
  const afterDelete = async (msg) => { toast(msg); await refreshRuns(); };
  $('#cp-runs').addEventListener('click', async (e) => {
    const dr = e.target.dataset?.delrun;
    if (dr) {
      if (active === dr) return toast('Fut: előbb várd meg, hogy befejeződjön');
      if (!confirm('Végleg törlöd ezt a futást és minden eredményét? Ez nem vonható vissza.')) return;
      try { await api('/compare/runs/' + encodeURIComponent(dr), { method: 'DELETE' }); if (lastRun === dr) { lastRows = []; lastRun = ''; $('#cp-view').innerHTML = ''; } await afterDelete('Futás törölve'); } catch (er) { toast('Hiba: ' + er.message); }
      return;
    }
    const o = e.target.dataset?.open, g = e.target.dataset?.go;
    if (o) showRun(o).catch((er) => toast('Hiba: ' + er.message));
    if (g) drive(g);
  });
  const newForm = () => `      <h3>Modellek</h3>${usable.map((m) => `<label class="opt"><input type="checkbox" class="cm" value="${m.id}"> ${esc(m.provider_name)} / ${esc(m.model)} <span class="muted">· $${m.price_in}/${m.price_out} (be/ki, 1M token)</span></label>`).join('') || '<p class="muted">Nincs felvett modell. Vegyél fel egyet a <a href="#/models">Modellek</a> oldalon.</p>'}
      <h3>Kérések</h3>${cases.map((c) => `<label class="opt"><input type="checkbox" class="cc" value="${esc(c.id)}" checked> ${esc(c.label)}</label>`).join('')}
      <div class="row"><label>Költségplafon (USD) <input id="cp-cap" type="number" step="0.1" min="0.01" max="20" value="0.5" style="width:6em"></label></div>
      <div class="row modal-f"><button class="primary" id="cp-new">Indítás</button><button data-close>Mégse</button></div>`;
  $('#cp-open').onclick = () => openModal({ title: 'Új összehasonlítás', wide: true, html: newForm(), onMount: (box, { close, clean }) => {
    $('#cp-new', box).onclick = async () => {
      const model_ids = [...box.querySelectorAll('.cm:checked')].map((x) => +x.value), case_ids = [...box.querySelectorAll('.cc:checked')].map((x) => x.value);
      if (!model_ids.length || !case_ids.length) return toast('Válassz modellt és kérést');
      try { const r = await api('/compare/plan', { method: 'POST', body: { model_ids, case_ids, cap_usd: parseFloat($('#cp-cap', box).value) || 0.5 } }); clean(); close(); drive(r.run_id); } catch (e) { toast('Hiba: ' + e.message); }
    };
  } });
  renderRuns(runs);
  const pend = runs.find((r) => r.pending);
  if (runs.length) await showRun((pend || runs[0]).run_id);
  if (pend) $('#cp-view').insertAdjacentHTML('afterbegin', `<div class="panel" style="border-color:var(--warn)"><strong>Megszakadt futás.</strong> ${pend.pending} kérés még hátra van. <button class="primary" data-go="${esc(pend.run_id)}" id="cp-resume">Folytatás</button></div>`);
  $('#cp-view').addEventListener('click', (e) => {
    if (e.target.id === 'cp-resume') drive(e.target.dataset.go);
    const ans = e.target.dataset?.ans;
    if (ans) { const r = lastRows.find((x) => String(x.id) === ans); if (r) { const rs = recipesFromText(r.text);
      openModal({ title: `Válasz: ${r.provider}/${r.model} · ${r.case_id}`, wide: true, html: ((rs ?? []).map(recipeHtml).join('') || `<pre style="white-space:pre-wrap">${esc(r.text)}</pre>${rs === null ? '<div class="muted">A válasz csonka vagy nem érvényes JSON, nyers szöveg fent.</div>' : ''}`) + '<div class="row modal-f"><button data-close>Bezárás</button></div>' }); } }
    const dr = e.target.dataset?.delrow;
    if (dr) {
      if (!confirm('Végleg törlöd ezt az eredményt? Ez nem vonható vissza.')) return;
      api('/compare/rows/' + dr, { method: 'DELETE' }).then(async () => { await showRun(lastRun); await afterDelete('Eredmény törölve'); }).catch((er) => toast('Hiba: ' + er.message));
      return;
    }
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
    if (e.target.id === 'cp-exp-json') download(`osszehasonlitas-${stamp}.json`, 'application/json', JSON.stringify(lastRows.map((r) => ({ ...r, checks: r.checks_json ? JSON.parse(r.checks_json) : [], checks_json: undefined })), null, 2));
    if (e.target.id === 'cp-exp-csv') {
      const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const head = ['modell', 'kérés', 'állapot', 'hibátlan', 'idő_ms', 'token_be', 'token_ki', 'költség_usd', 'receptek', 'sikertelen_ellenőrzések', 'hiba'];
      const lines = lastRows.map((r) => [`${r.provider}/${r.model}`, r.case_id, r.status, r.ok ? 'igen' : 'nem', r.latency_ms, r.in_tokens, r.out_tokens, (r.cost_micro / 1e6).toFixed(6), r.recipes, (r.checks_json ? JSON.parse(r.checks_json) : []).filter((c) => !c.ok).map((c) => c.name + (c.detail ? ` (${c.detail})` : '')).join('; '), r.error].map(q).join(','));
      download(`osszehasonlitas-${stamp}.csv`, 'text/csv;charset=utf-8', '\ufeff' + [head.map(q).join(','), ...lines].join('\n'));
    }
  });
}

bindNames(view, () => route());
const routes = { compare: pageCompare, models: pageModels, tasks: pageTasks, '': pageOverview, providers: pageProviders, routes: pageTasks, limits: pageLimits, usage: () => pageUsage(), recipes: () => pageRecipes(), images: () => pageImages(), settings: pageSettings, audit: pageAudit };
async function route() {
  const key = location.hash.replace(/^#\//, '');
  await loadNames();
  document.querySelectorAll('nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === '#/' + key));
  $('#nav').classList.remove('open');
  if (key === 'audit') await api('/alerts/seen', { method: 'POST' }).catch(() => {});
  try { await (routes[key] || routes[''])(); } catch (e) { view.innerHTML = `<p class="badge bad">Hiba: ${esc(e.message)}</p>`; }
  refreshBadges();
}
$('#menu').onclick = () => $('#nav').classList.toggle('open');
window.addEventListener('hashchange', route);
api('/me').then((m) => { $('#who').textContent = m.email; $('#avatar').textContent = (m.email || '?')[0].toUpperCase(); }).catch(() => {});
document.addEventListener('click', (e) => { const d = $('#profile'); if (d.open && !d.contains(e.target)) d.open = false; });
window.addEventListener('hashchange', () => { $('#profile').open = false; });
route();
