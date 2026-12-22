'use strict';
// Longivio AI admin: egyetlen oldalas, függőségmentes felület. Minden szöveg esc()-en át kerül a DOM-ba.
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const view = $('#view');
let HUF = 360;

async function api(path, opts = {}) {
  const r = await fetch('/admin/api' + path, {
    method: opts.method || 'GET',
    headers: { 'content-type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.message || r.statusText);
  return j;
}
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); setTimeout(() => t.classList.remove('show'), 2200); }
async function act(fn, ok = 'Mentve') { try { await fn(); toast(ok); } catch (e) { toast('Hiba: ' + e.message); } }

const fmt = new Intl.NumberFormat('hu-HU');
const usd = (micro) => (micro || 0) / 1e6;
const money = (micro) => `${fmt.format(Math.round(usd(micro) * HUF))} Ft`;
const usdTxt = (micro) => `$${usd(micro).toFixed(usd(micro) < 1 ? 4 : 2)}`;
const when = (ms) => new Date(ms).toLocaleString('hu-HU', { dateStyle: 'short', timeStyle: 'medium' });
const badge = (s) => `<span class="badge ${s === 'ok' ? 'ok' : s === 'disabled' ? 'warn' : 'bad'}">${esc(s)}</span>`;
const STATUS_HU = { ok: 'rendben', gone: 'kivezetve', disabled: 'letiltva', auth_error: 'kulcshiba', billing: 'kredit elfogyott' };
const stBadge = (s) => `<span class="badge ${s === 'ok' ? 'ok' : s === 'disabled' ? 'warn' : 'bad'}">${esc(STATUS_HU[s] || s)}</span>`;

const dayDiff = (ms) => Math.ceil((ms - Date.now()) / 86400000);
const SRC_HU = { anthropic_api: 'Anthropic API', openrouter: 'OpenRouter API', litellm: 'LiteLLM közösségi katalógus', manual: 'kézi', catalog: 'katalógus' };
const retireTxt = (m) => m.retires_at ? `${new Date(m.retires_at).toISOString().slice(0, 10)} (${dayDiff(m.retires_at)} nap)<div class="muted">${esc(SRC_HU[m.retire_source] || m.retire_source || '')}</div>` : '<span class="muted">nincs ismert</span>';
async function syncNow(btn, reload) {
  btn.disabled = true; btn.textContent = 'Szinkronizálás…';
  try { const r = await api('/catalog/sync', { method: 'POST' }); toast(`Kész: ${r.listed || 0} modell a szolgáltatók listáján, ${r.models} felvett modell ellenőrizve, ${r.updated.length} ár frissítve, ${r.warnings.length} figyelmeztetés` + (r.errors.length ? `, hiba: ${r.errors.join('; ')}` : '')); reload(); }
  catch (e) { toast('Hiba: ' + e.message); btn.disabled = false; btn.textContent = 'Szinkronizálás most'; }
}

// ---------- grafikonok (SVG) ----------
function barChart(rows, series, { height = 170, fmtY = (v) => fmt.format(v), label = 'grafikon' } = {}) {
  if (!rows.length) return '<p class="muted">Még nincs adat.</p>';
  const W = 380, H = height, L = 40, B = 22, T = 8, R = 6;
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
  const W = 380, H = height, L = 52, B = 22, T = 8, R = 8;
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
  const rh = 26, W = 380, L = 120, H = rows.length * rh + 6;
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}" width="100%">` + rows.map((r, i) =>
    `<text x="${L - 6}" y="${i * rh + 17}" text-anchor="end">${esc(r.name.length > 20 ? r.name.slice(0, 19) + '…' : r.name)}</text>` +
    `<rect x="${L}" y="${i * rh + 5}" width="${Math.max(2, ((W - L - 56) * r.v) / max)}" height="16" rx="3" fill="var(--c2)"/>` +
    `<text x="${L + Math.max(2, ((W - L - 56) * r.v) / max) + 5}" y="${i * rh + 17}">${esc(r.text)}</text>`).join('') + '</svg>';
}

// ---------- oldalak ----------
async function pageOverview(days = 30) {
  const o = await api('/overview?days=' + days);
  HUF = o.usd_huf || 360;
  const t = o.totals || {};
  const okPct = t.requests ? Math.round((100 * (t.ok_requests || 0)) / t.requests) : 0;
  const daily = o.daily.map((d) => ({ ...d, fail: (d.requests || 0) - (d.ok_requests || 0), cost_huf: usd(d.cost_micro) * HUF }));
  view.innerHTML = `
    <h1>Áttekintés</h1>
    ${o.risks.length ? `<div class="panel" style="border-color:var(--bad)"><strong>Figyelem: kiesés-kockázat</strong><ul>${o.risks.map((r) => `<li>${esc(r.message)}</li>`).join('')}</ul></div>` : ''}
    ${o.retiring.length ? `<div class="panel" style="border-color:var(--warn);margin-top:8px"><strong>Kivezetésre váró modellek</strong><ul>${o.retiring.map((m) => `<li>${esc(m.provider_id)} / ${esc(m.model)}: ${new Date(m.retires_at).toISOString().slice(0, 10)} (${dayDiff(m.retires_at)} nap múlva, forrás: ${esc(SRC_HU[m.retire_source] || m.retire_source || '?')})</li>`).join('')}</ul></div>` : ''}
    <div class="row"><span class="muted">Utolsó katalógus-szinkron: ${o.sync.at ? when(o.sync.at) : 'még nem futott'}</span><button id="sync">Szinkronizálás most</button></div>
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
    <div class="grid2">
      <div><h2>Csomagok szerint</h2><div class="panel scroll"><table><tr><th>Csomag</th><th class="n">Kérés</th><th class="n">Felhasználó</th><th class="n">Költség</th></tr>
        ${o.by_plan.map((r) => `<tr><td>${esc(r.plan_id)}</td><td class="n">${r.requests}</td><td class="n">${r.users}</td><td class="n">${money(r.cost_micro)}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">–</td></tr>'}</table></div></div>
      <div><h2>Feladatok szerint</h2><div class="panel scroll"><table><tr><th>Feladat</th><th class="n">Kérés</th><th class="n">Költség</th></tr>
        ${o.by_task.map((r) => `<tr><td>${esc(r.task_id)}</td><td class="n">${r.requests}</td><td class="n">${money(r.cost_micro)}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">–</td></tr>'}</table></div></div>
      <div><h2>Legtöbbet használók (álnév)</h2><div class="panel scroll"><table><tr><th>Azonosító</th><th>Csomag</th><th class="n">Kérés</th><th class="n">Token</th><th class="n">Költség</th></tr>
        ${o.top_users.map((r) => `<tr><td><code>${esc((r.principal_id || '').slice(0, 10))}…</code></td><td>${esc(r.plan_id)}</td><td class="n">${r.requests}</td><td class="n">${fmt.format(r.tokens)}</td><td class="n">${money(r.cost_micro)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">–</td></tr>'}</table></div></div>
      <div><h2>Hibák</h2><div class="panel scroll"><table><tr><th>Típus</th><th class="n">Db</th></tr>
        ${o.errors.map((r) => `<tr><td>${esc(r.error_class || 'ismeretlen')}</td><td class="n">${r.n}</td></tr>`).join('') || '<tr><td colspan="2" class="muted">Nincs hiba.</td></tr>'}</table></div></div>
    </div>
    <h2>Legutóbbi riasztások</h2><div class="panel scroll"><table>${o.alerts.map((a) => `<tr><td>${when(a.ts)}</td><td>${esc(a.kind)}</td><td>${esc(a.detail)}</td></tr>`).join('') || '<tr><td class="muted">Nincs riasztás.</td></tr>'}</table></div>`;
  $('#days').onchange = (e) => pageOverview(parseInt(e.target.value, 10));
  $('#sync').onclick = (e) => syncNow(e.target, () => pageOverview(days));
}

async function pageProviders() {
  const list = await api('/providers');
  view.innerHTML = `<h1>Szolgáltatók és API-kulcsok</h1>
    <p class="muted">A kulcsot csak beírni lehet, visszaolvasni nem: titkosítva tárolódik, itt az utolsó 4 karaktere látszik.</p>
    ${list.map((p) => `<div class="panel prov" data-id="${esc(p.id)}">
      <h3>${esc(p.name)} <span class="muted">(${esc(p.id)} · ${esc(p.kind)})</span> ${stBadge(p.status)} ${p.enabled ? '<span class="badge ok">bekapcsolva</span>' : '<span class="badge warn">kikapcsolva</span>'}</h3>
      ${p.status_detail ? `<div class="muted">${esc(p.status_detail)}</div>` : ''}
      <div class="row"><label>Alap-URL <input class="base" size="40" value="${esc(p.base_url)}"></label><button data-a="saveurl">Mentés</button></div>
      <div class="row"><label>API-kulcs <input class="key" type="password" autocomplete="off" placeholder="${p.has_key ? '•••• ' + esc(p.key_last4 || '') : 'nincs beállítva'}" size="34"></label>
        <button data-a="setkey" class="primary">Kulcs mentése</button>${p.has_key ? '<button data-a="delkey" class="danger">Kulcs törlése</button>' : ''}</div>
      <div class="row"><button data-a="toggle">${p.enabled ? 'Kikapcsolás' : 'Bekapcsolás'}</button><button data-a="test">Kapcsolat és modell-lista teszt</button>${p.status !== 'ok' ? '<button data-a="reset">Hiba törlése</button>' : ''}<span class="res muted"></span></div></div>`).join('')}
    <h2>Új OpenAI-kompatibilis szolgáltató</h2><div class="panel"><div class="row">
      <input id="np-id" placeholder="azonosító (pl. mistral)"><input id="np-name" placeholder="név"><input id="np-url" size="34" placeholder="https://…/v1"><button id="np-add" class="primary">Hozzáadás</button></div></div>`;
  view.querySelectorAll('.prov').forEach((el) => {
    const id = el.dataset.id; const res = $('.res', el);
    el.addEventListener('click', (e) => {
      const a = e.target.dataset?.a; if (!a) return;
      const p = list.find((x) => x.id === id);
      if (a === 'saveurl') act(() => api(`/providers/${id}`, { method: 'PUT', body: { base_url: $('.base', el).value } }));
      if (a === 'setkey') { const k = $('.key', el).value; if (!k) return toast('Írd be a kulcsot'); act(async () => { await api(`/providers/${id}/key`, { method: 'PUT', body: { key: k } }); pageProviders(); }, 'Kulcs elmentve'); }
      if (a === 'delkey') { if (confirm('Törlöd a kulcsot? A szolgáltató kikapcsol.')) act(async () => { await api(`/providers/${id}/key`, { method: 'DELETE' }); pageProviders(); }); }
      if (a === 'toggle') act(async () => { await api(`/providers/${id}`, { method: 'PUT', body: { enabled: !p.enabled } }); pageProviders(); });
      if (a === 'reset') act(async () => { await api(`/providers/${id}/reset`, { method: 'POST' }); pageProviders(); });
      if (a === 'test') { res.textContent = 'Teszt…'; api(`/providers/${id}/test`, { method: 'POST' }).then((r) => {
        res.textContent = r.ok ? `Rendben (${r.latency_ms} ms), ${r.model_count} modell.` + (r.missing_models?.length ? ` Hiányzik a listából: ${r.missing_models.join(', ')}` : '') : `Hiba: ${r.error}`; }).catch((er) => { res.textContent = 'Hiba: ' + er.message; }); }
    });
  });
  $('#np-add').onclick = () => act(async () => { await api('/providers', { method: 'POST', body: { id: $('#np-id').value, name: $('#np-name').value, base_url: $('#np-url').value } }); pageProviders(); });
}

async function pageRoutes() {
  const [models, tasks, provs] = await Promise.all([api('/models'), api('/tasks'), api('/providers')]);
  const mName = (id) => { const m = models.find((x) => x.id === id); return m ? `${m.provider_name} / ${m.model}` : '#' + id; };
  view.innerHTML = `<h1>Modellek és útvonalak</h1>
    <p class="muted">Feladatonként az első egészséges modell dolgozik, a többi tartalék a megadott sorrendben. Kivezetett modellnél a proxy magától a következőre vált és riaszt. A nevek csak a szerveren vannak, az app nem látja őket.</p>
    <h2>Modellek</h2><div class="row"><button id="sync">Szinkronizálás most</button><span class="muted">A szolgáltatók modell-listáját, az árakat és a kivezetési dátumokat naponta automatikusan frissíti; az „automatikus" árú modellek ára vele együtt frissül.</span></div><div class="panel scroll"><table><tr><th>Szolgáltató</th><th>Modell-azonosító</th><th>Címke</th><th class="n">USD / 1M be</th><th class="n">USD / 1M ki</th><th>Ár módja</th><th>Kivezetés</th><th>Állapot</th><th></th></tr>
    ${models.map((m) => `<tr data-id="${m.id}"><td>${esc(m.provider_name)}</td><td>${esc(m.model)}</td><td><input class="lb" value="${esc(m.label || '')}" size="14"></td>
      <td class="n"><input class="pi" type="number" step="any" value="${m.price_in}"></td><td class="n"><input class="po" type="number" step="any" value="${m.price_out}"></td>
      <td><select class="pm"><option value="auto" ${m.price_mode === 'auto' ? 'selected' : ''}>automatikus</option><option value="manual" ${m.price_mode !== 'auto' ? 'selected' : ''}>kézi</option></select>
        <div class="muted">${esc(SRC_HU[m.price_source] || m.price_source || '')}${m.price_updated_at ? ' · ' + new Date(m.price_updated_at).toISOString().slice(0, 10) : ''}</div></td>
      <td>${retireTxt(m)}${m.lifecycle === 'deprecated' ? ' <span class="badge warn">kivezetés alatt</span>' : ''}</td>
      <td>${stBadge(m.status)}<div class="muted">${esc(m.status_detail || '')}</div></td>
      <td><button data-a="save">Mentés</button> ${m.status !== 'ok' ? '<button data-a="reset">Újra enged.</button>' : ''} <button data-a="del" class="danger">Törlés</button></td></tr>`).join('') || '<tr><td colspan="9" class="muted">Még nincs modell. Szinkronizáld a katalógust, majd válassz az alábbi űrlapon.</td></tr>'}</table></div>
    <h2>Új modell</h2><div class="panel"><div class="row"><select id="nm-p">${provs.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select>
      <input id="nm-m" placeholder="keress a modellek közt (pl. claude, gpt, gemini) vagy írd be az azonosítót" size="30" autocomplete="off"><span id="nm-cnt" class="muted"></span><select id="nm-list" size="8" style="width:100%;max-width:100%;margin:.4rem 0"></select><input id="nm-l" placeholder="címke" size="12">
      <input id="nm-i" type="number" step="any" placeholder="USD/1M be (üres = auto)"><input id="nm-o" type="number" step="any" placeholder="USD/1M ki"><button id="nm-add" class="primary">Hozzáadás</button></div>
      <p class="muted">Az árat üresen hagyva a rendszer automatikusan tölti ki és frissíti (OpenRouter: saját API; Anthropic: modell-API a kivezetéshez, az árhoz a LiteLLM közösségi katalógus; OpenAI és Gemini: LiteLLM katalógus). Ha beírsz egy árat, az kézi marad.</p></div>
    <h2>Feladatok útvonalai</h2>
    ${tasks.map((t) => `<div class="panel prov" data-task="${esc(t.id)}"><h3>${esc(t.label)} <span class="muted">(${esc(t.id)})</span></h3>
      <ol class="rt">${t.routes.map((mid, i) => `<li data-m="${mid}">${esc(mName(mid))} ${stBadge(models.find((x) => x.id === mid)?.status || 'gone')}
        <button data-a="up" ${i === 0 ? 'disabled' : ''}>↑</button><button data-a="down" ${i === t.routes.length - 1 ? 'disabled' : ''}>↓</button><button data-a="rm" class="danger">✕</button></li>`).join('') || '<li class="muted">Nincs modell: a feladat nem fut.</li>'}</ol>
      <div class="row"><select class="add">${models.map((m) => `<option value="${m.id}">${esc(m.provider_name)} / ${esc(m.model)}</option>`).join('')}</select><button data-a="add">Hozzáadás a sorhoz</button><button data-a="saveroutes" class="primary">Útvonal mentése</button></div></div>`).join('')}`;
  view.querySelectorAll('tr[data-id]').forEach((tr) => tr.addEventListener('click', (e) => {
    const a = e.target.dataset?.a; const id = tr.dataset.id; if (!a) return;
    if (a === 'save') act(() => api(`/models/${id}`, { method: 'PUT', body: { label: $('.lb', tr).value, price_mode: $('.pm', tr).value, ...($('.pm', tr).value === 'manual' ? { price_in: parseFloat($('.pi', tr).value) || 0, price_out: parseFloat($('.po', tr).value) || 0 } : {}) } }).then(() => pageRoutes()));
    if (a === 'reset') act(async () => { await api(`/models/${id}/reset`, { method: 'POST' }); pageRoutes(); });
    if (a === 'del' && confirm('Törlöd a modellt és az útvonalakból is?')) act(async () => { await api(`/models/${id}`, { method: 'DELETE' }); pageRoutes(); });
  }));
  $('#sync').onclick = (e) => syncNow(e.target, pageRoutes);
  let fillT; const fillList = async () => {
    const q = $('#nm-m').value.trim();
    const l = await api('/catalog?provider_id=' + encodeURIComponent($('#nm-p').value) + '&q=' + encodeURIComponent(q));
    $('#nm-cnt').textContent = l.length ? ` ${l.length}${l.length >= 100 ? '+' : ''} találat` : ' nincs találat: nyomd meg a „Katalógus frissítése" gombot';
    $('#nm-list').innerHTML = l.map((c) => `<option value="${esc(c.model)}">${esc(c.model)}${c.display_name ? ' (' + esc(c.display_name) + ')' : ''}${c.price_in != null ? ' · $' + (+c.price_in.toFixed(3)) + '/' + (+c.price_out.toFixed(3)) : ''}</option>`).join('');
  };
  $('#nm-list').onchange = () => { $('#nm-m').value = $('#nm-list').value; };
  $('#nm-m').oninput = () => { clearTimeout(fillT); fillT = setTimeout(() => fillList().catch(() => {}), 250); };
  $('#nm-p').onchange = fillList; fillList().catch(() => {});
  $('#nm-add').onclick = () => act(async () => { await api('/models', { method: 'POST', body: { provider_id: $('#nm-p').value, model: $('#nm-m').value, label: $('#nm-l').value, ...($('#nm-i').value ? { price_in: parseFloat($('#nm-i').value), price_out: parseFloat($('#nm-o').value) || 0 } : {}) } }); pageRoutes(); });
  view.querySelectorAll('[data-task]').forEach((box) => {
    const ol = $('.rt', box);
    box.addEventListener('click', (e) => {
      const a = e.target.dataset?.a; if (!a) return;
      const li = e.target.closest('li');
      if (a === 'up' && li.previousElementSibling) ol.insertBefore(li, li.previousElementSibling);
      if (a === 'down' && li.nextElementSibling) ol.insertBefore(li.nextElementSibling, li);
      if (a === 'rm') li.remove();
      if (a === 'add') { const id = $('.add', box).value; if (!id) return; const n = document.createElement('li'); n.dataset.m = id; n.innerHTML = esc(mName(parseInt(id, 10))) + ' <span class="muted">(mentés után mozgatható)</span> <button data-a="rm" class="danger">✕</button>'; ol.appendChild(n); }
      if (a === 'saveroutes') act(() => api(`/tasks/${box.dataset.task}/routes`, { method: 'PUT', body: { model_ids: [...ol.querySelectorAll('li[data-m]')].map((l) => parseInt(l.dataset.m, 10)) } }));
    });
  });
}

async function pageLimits() {
  const [pl, tasks, products] = await Promise.all([api('/plans'), api('/tasks'), api('/products')]);
  const lim = (p, t) => pl.limits.find((l) => l.plan_id === p && l.task_id === t)?.per_week ?? 0;
  view.innerHTML = `<h1>Limitek és csomagok</h1>
    <p class="muted">Heti keret csomagonként és feladatonként (naptári hét, hétfő 00:00 UTC-től). A bővítő kredit ezen felül fogy. A kezdőértékek csak helyfoglalók, a végleges számok tulajdonosi döntésre várnak.</p>
    <div class="panel scroll"><table><tr><th>Csomag</th><th>AI elérhető</th>${tasks.map((t) => `<th>${esc(t.label)}</th>`).join('')}<th></th></tr>
    ${pl.plans.map((p) => `<tr data-plan="${esc(p.id)}"><td>${esc(p.label)} <span class="muted">(${esc(p.id)})</span></td><td><input type="checkbox" class="en" ${p.ai_enabled ? 'checked' : ''}></td>
      ${tasks.map((t) => `<td><input type="number" min="0" max="1000" data-t="${esc(t.id)}" value="${lim(p.id, t.id)}"></td>`).join('')}<td><button class="primary" data-a="save">Mentés</button></td></tr>`).join('')}</table></div>
    <h2>App Store termékek</h2>
    <div class="panel scroll"><table><tr><th>Termékazonosító</th><th>Típus</th><th>Csomag</th><th class="n">Kredit</th><th></th></tr>
    ${products.map((p) => `<tr><td>${esc(p.product_id)}</td><td>${p.kind === 'subscription' ? 'előfizetés' : 'kredit-csomag'}</td><td>${esc(p.plan_id || '')}</td><td class="n">${p.credits || ''}</td><td><button data-del="${esc(p.product_id)}" class="danger">Törlés</button></td></tr>`).join('') || '<tr><td colspan="5" class="muted">Még nincs termék.</td></tr>'}</table>
      <div class="row"><input id="pp-id" placeholder="product id (App Store Connect)" size="30"><select id="pp-k"><option value="subscription">előfizetés</option><option value="credit_pack">kredit-csomag</option></select>
      <select id="pp-p">${pl.plans.map((p) => `<option value="${esc(p.id)}">${esc(p.label)}</option>`).join('')}</select><input id="pp-c" type="number" placeholder="kredit" min="0"><button id="pp-add" class="primary">Mentés</button></div></div>`;
  view.querySelectorAll('tr[data-plan]').forEach((tr) => tr.addEventListener('click', (e) => {
    if (e.target.dataset?.a !== 'save') return;
    const plan = tr.dataset.plan;
    act(async () => {
      await api(`/plans/${plan}`, { method: 'PUT', body: { ai_enabled: $('.en', tr).checked } });
      for (const inp of tr.querySelectorAll('input[data-t]')) await api('/limits', { method: 'PUT', body: { plan_id: plan, task_id: inp.dataset.t, per_week: parseInt(inp.value, 10) || 0 } });
    });
  }));
  $('#pp-add').onclick = () => act(async () => { await api('/products', { method: 'PUT', body: { product_id: $('#pp-id').value, kind: $('#pp-k').value, plan_id: $('#pp-p').value, credits: parseInt($('#pp-c').value, 10) || 0 } }); pageLimits(); });
  view.querySelectorAll('[data-del]').forEach((b) => (b.onclick = () => act(async () => { await api('/products/' + encodeURIComponent(b.dataset.del), { method: 'DELETE' }); pageLimits(); })));
}

async function pageUsage(offset = 0, f = {}) {
  const qs = new URLSearchParams({ days: f.days || 7, limit: 50, offset, ...(f.task_id ? { task_id: f.task_id } : {}), ...(f.ok ? { ok: f.ok } : {}), ...(f.all ? { final: 0 } : {}) });
  const r = await api('/usage?' + qs);
  view.innerHTML = `<h1>Kérések naplója</h1>
    <div class="row"><label>Napok <select id="f-d">${[1, 7, 30, 90].map((d) => `<option ${String(d) === String(f.days || 7) ? 'selected' : ''}>${d}</option>`).join('')}</select></label>
      <label>Feladat <select id="f-t"><option value="">mind</option><option>recipe_generate</option><option>menu_chat</option><option>import_cleanup</option></select></label>
      <label>Eredmény <select id="f-o"><option value="">mind</option><option value="1">sikeres</option><option value="0">sikertelen</option></select></label>
      <label><input type="checkbox" id="f-a" ${f.all ? 'checked' : ''}> minden próbálkozás</label><button id="f-go">Szűrés</button></div>
    <p class="muted">${fmt.format(r.total)} sor. Tartalom (prompt, válasz) nincs naplózva; a felhasználó csak álnévvel szerepel.</p>
    <div class="panel scroll"><table><tr><th>Idő</th><th>Felhasználó</th><th>Csomag</th><th>Feladat</th><th>Szolgáltató / modell</th><th>Eredmény</th><th class="n">Token be/ki</th><th class="n">Költség</th><th class="n">Válaszidő</th></tr>
    ${r.rows.map((x) => `<tr><td>${when(x.ts)}</td><td><code>${esc((x.principal_id || '').slice(0, 8))}</code></td><td>${esc(x.plan_id)}</td><td>${esc(x.task_id)}</td><td>${esc(x.provider_id)} / ${esc(x.model)}</td>
      <td>${x.ok ? '<span class="badge ok">ok</span>' : `<span class="badge bad">${esc(x.error_class || 'hiba')}</span>`}</td><td class="n">${x.in_tokens} / ${x.out_tokens}</td><td class="n">${money(x.cost_usd_micro)}</td><td class="n">${x.latency_ms} ms</td></tr>`).join('') || '<tr><td colspan="9" class="muted">Nincs találat.</td></tr>'}</table></div>
    <div class="row"><button id="pv" ${offset === 0 ? 'disabled' : ''}>← Újabbak</button><button id="nx" ${offset + 50 >= r.total ? 'disabled' : ''}>Régebbiek →</button></div>`;
  $('#f-t').value = f.task_id || ''; $('#f-o').value = f.ok || '';
  const cur = () => ({ days: $('#f-d').value, task_id: $('#f-t').value, ok: $('#f-o').value, all: $('#f-a').checked });
  $('#f-go').onclick = () => pageUsage(0, cur());
  $('#pv').onclick = () => pageUsage(Math.max(0, offset - 50), cur()); $('#nx').onclick = () => pageUsage(offset + 50, cur());
}

async function pageRecipes(offset = 0, status = '') {
  const r = await api(`/recipes?limit=50&offset=${offset}${status ? '&status=' + status : ''}`);
  view.innerHTML = `<h1>Receptgyorsítótár</h1>
    <p class="muted">Az AI által készített receptek, később másoknak is felkínálhatók. A készítési paraméterek csak felsorolásos (nem személyes) mezők; felhasználóhoz nem köthetők. Az allergén-csoportot a modell állítja, az appnak újra kell ellenőriznie.</p>
    <div class="row"><select id="rs"><option value="">minden állapot</option><option value="new">új</option><option value="approved">jóváhagyott</option><option value="hidden">elrejtett</option></select><span class="muted">${fmt.format(r.total)} recept</span></div>
    <div class="panel scroll"><table><tr><th>Létrehozva</th><th>Cím</th><th>Étkezés</th><th>Címkék</th><th>Allergén-csoport</th><th>Paraméterek</th><th>Állapot</th><th></th></tr>
    ${r.rows.map((x) => `<tr data-id="${x.id}"><td>${when(x.created_at)}</td><td>${esc(x.title)}</td><td>${esc(JSON.parse(x.meal_types).join(', '))}</td><td>${esc(JSON.parse(x.tags).join(', '))}</td><td>${esc(JSON.parse(x.allergen_groups).join(', '))}</td>
      <td class="muted">${esc(Object.entries(JSON.parse(x.params_json)).filter(([, v]) => (Array.isArray(v) ? v.length : v)).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join('/') : v}`).join('; '))}</td>
      <td>${esc(x.status)}</td><td><button data-s="approved">Jóváhagy</button> <button data-s="hidden">Elrejt</button> <button data-s="del" class="danger">Töröl</button></td></tr>`).join('') || '<tr><td colspan="8" class="muted">Még nincs mentett recept.</td></tr>'}</table></div>
    <div class="row"><button id="pv" ${offset === 0 ? 'disabled' : ''}>← Újabbak</button><button id="nx" ${offset + 50 >= r.total ? 'disabled' : ''}>Régebbiek →</button></div>`;
  $('#rs').value = status; $('#rs').onchange = (e) => pageRecipes(0, e.target.value);
  $('#pv').onclick = () => pageRecipes(Math.max(0, offset - 50), status); $('#nx').onclick = () => pageRecipes(offset + 50, status);
  view.querySelectorAll('tr[data-id]').forEach((tr) => tr.addEventListener('click', (e) => {
    const s = e.target.dataset?.s; if (!s) return;
    if (s === 'del') { if (confirm('Törlöd a receptet?')) act(async () => { await api('/recipes/' + tr.dataset.id, { method: 'DELETE' }); pageRecipes(offset, status); }); }
    else act(async () => { await api('/recipes/' + tr.dataset.id, { method: 'PUT', body: { status: s } }); pageRecipes(offset, status); });
  }));
}

async function pageSettings() {
  const [s, tasks] = await Promise.all([api('/settings'), api('/tasks')]);
  view.innerHTML = `<h1>Beállítások</h1>
    <div class="panel"><div class="row"><label><input type="checkbox" id="s-en" ${s.ai_enabled === '1' ? 'checked' : ''}> AI bekapcsolva (globális kapcsoló)</label></div>
    <div class="row"><label><input type="checkbox" id="s-open" ${s.open_pro_for_attested === '1' ? 'checked' : ''}> Tesztelő mód: a hitelesített eszköz vásárlás nélkül is „Tesztelő" csomagot kap (TestFlight idejére; élesítéskor kapcsold ki)</label></div>
    <div class="row"><label><input type="checkbox" id="s-sbx" ${s.allow_sandbox_receipts === '1' ? 'checked' : ''}> Sandbox (TestFlight) tranzakciók elfogadása</label></div>
    <div class="row"><label><input type="checkbox" id="s-dev" ${s.allow_dev_attest === '1' ? 'checked' : ''}> Fejlesztői App Attest környezet elfogadása (Xcode-ból telepített build)</label></div>
    <div class="row"><label>USD → Ft árfolyam <input id="s-fx" type="number" step="any" value="${esc(s.usd_huf)}"></label>
      <label>Kérés / perc / felhasználó <input id="s-rate" type="number" value="${esc(s.rate_per_min)}"></label>
      <label>Havi költségplafon (USD, 0 = nincs) <input id="s-bud" type="number" step="any" value="${esc(s.monthly_budget_usd)}"></label>
      <label>Napló megőrzése (nap) <input id="s-ret" type="number" value="${esc(s.retention_days)}"></label>
      <label>Kivezetés-jelzés küszöbei (nap) <input id="s-warn" value="${esc(s.retire_warn_days)}" size="10"></label>
      <label>Modell-lista és árak frissítése (naponként; alap: 7) <input id="s-sync" type="number" min="1" max="30" value="${esc(s.sync_interval_days || '7')}" style="width:5em"></label></div>
    <button class="primary" id="s-save">Mentés</button></div>
    <h2>Feladatok: promptok és séma</h2>
    ${tasks.map((t) => `<div class="panel prov" data-task="${esc(t.id)}"><h3>${esc(t.label)} <span class="muted">(${esc(t.id)})</span></h3>
      <label>Rendszer-prompt<textarea class="sp">${esc(t.system_prompt)}</textarea></label>
      <label>Kimeneti JSON-séma<textarea class="sc">${esc(t.schema_json || '')}</textarea></label>
      <div class="row"><label>Max kimeneti token <input class="mo" type="number" value="${t.max_output_tokens}"></label><label>Max bemenet (karakter) <input class="mi" type="number" value="${t.max_input_chars}"></label>
        <label><input type="checkbox" class="cr" ${t.cache_recipes ? 'checked' : ''}> receptek mentése a gyorsítótárba</label><button class="primary" data-a="save">Mentés</button></div></div>`).join('')}`;
  $('#s-save').onclick = () => act(async () => { await api('/settings', { method: 'PUT', body: { ai_enabled: $('#s-en').checked ? '1' : '0', open_pro_for_attested: $('#s-open').checked ? '1' : '0', allow_sandbox_receipts: $('#s-sbx').checked ? '1' : '0', allow_dev_attest: $('#s-dev').checked ? '1' : '0', usd_huf: $('#s-fx').value, rate_per_min: $('#s-rate').value, monthly_budget_usd: $('#s-bud').value, retention_days: $('#s-ret').value, retire_warn_days: $('#s-warn').value, sync_interval_days: $('#s-sync').value } }); });
  view.querySelectorAll('[data-task]').forEach((box) => box.addEventListener('click', (e) => {
    if (e.target.dataset?.a !== 'save') return;
    act(() => api('/tasks/' + box.dataset.task, { method: 'PUT', body: { system_prompt: $('.sp', box).value, schema_json: $('.sc', box).value || null, max_output_tokens: parseInt($('.mo', box).value, 10), max_input_chars: parseInt($('.mi', box).value, 10), cache_recipes: $('.cr', box).checked } }));
  }));
}

async function pageAudit() {
  const [al, au] = await Promise.all([api('/alerts'), api('/audit')]);
  view.innerHTML = `<h1>Riasztások és napló</h1><h2>Riasztások</h2><div class="panel scroll"><table><tr><th>Idő</th><th>Típus</th><th>Részlet</th><th>Értesítve</th></tr>
    ${al.map((a) => `<tr><td>${when(a.ts)}</td><td>${esc(a.kind)}</td><td>${esc(a.detail)}</td><td>${a.notified ? 'igen' : 'nem'}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Nincs riasztás.</td></tr>'}</table></div>
    <h2>Admin-műveletek</h2><div class="panel scroll"><table><tr><th>Idő</th><th>Ki</th><th>Mit</th><th>Részlet</th></tr>
    ${au.map((a) => `<tr><td>${when(a.ts)}</td><td>${esc(a.actor)}</td><td>${esc(a.action)}</td><td class="muted">${esc(a.detail || '')}</td></tr>`).join('') || '<tr><td colspan="4" class="muted">Még nincs művelet.</td></tr>'}</table></div>`;
}


async function pageCompare() {
  const [models, cases] = await Promise.all([api('/models'), api('/compare/cases')]);
  const usable = models.filter((m) => m.status === 'ok');
  view.innerHTML = `<h1>Modell-összehasonlítás</h1>
    <p class="muted">Valódi magyar receptkérésekkel futtatja a kiválasztott modelleket (a Receptgenerálás prompt és séma szerint). Minden hívás valódi költséget jelent: a plafon elérésekor a futás leáll.</p>
    <div class="panel"><h3>Modellek</h3>${usable.map((m) => `<label style="display:block"><input type="checkbox" class="cm" value="${m.id}"> ${esc(m.provider_name)} / ${esc(m.model)} <span class="muted">· $${m.price_in}/${m.price_out} (be/ki, 1M token)</span></label>`).join('') || '<p class="muted">Nincs felvett modell. Vegyél fel egyet az Útvonalak oldalon.</p>'}
      <h3>Kérések</h3>${cases.map((c) => `<label style="display:block"><input type="checkbox" class="cc" value="${esc(c.id)}" checked> ${esc(c.label)}</label>`).join('')}
      <div class="row"><label>Költségplafon (USD) <input id="cp-cap" type="number" step="0.1" min="0.01" max="20" value="0.5" style="width:6em"></label><button class="primary" id="cp-run">Futtatás</button><span id="cp-st" class="muted"></span></div></div>
    <div id="cp-sum"></div><div class="panel scroll"><table id="cp-tab"><tr><th>Modell</th><th>Kérés</th><th>Eredmény</th><th>Idő</th><th>Token be/ki</th><th>Költség</th><th>Ellenőrzések</th></tr></table></div>`;
  const rows = [];
  const summarize = () => {
    const by = {};
    rows.forEach((r) => { const k = `${r.provider}/${r.model}`; const b = by[k] || (by[k] = { n: 0, ok: 0, ms: 0, cost: 0 }); b.n++; b.ms += r.latency_ms; b.cost += r.cost_micro; if (r.ok) b.ok++; });
    $('#cp-sum').innerHTML = `<h2>Összegzés</h2><div class="panel scroll"><table><tr><th>Modell</th><th>Hibátlan / futott</th><th>Átlagos idő</th><th>Költség / kérés</th></tr>${Object.entries(by).map(([k, b]) => `<tr><td>${esc(k)}</td><td>${b.ok} / ${b.n}</td><td>${(b.ms / b.n / 1000).toFixed(1)} mp</td><td>${usdTxt(b.cost / b.n)} (${money(b.cost / b.n)})</td></tr>`).join('')}</table></div>`;
  };
  $('#cp-run').onclick = async (ev) => {
    const mids = [...view.querySelectorAll('.cm:checked')].map((x) => +x.value), cids = [...view.querySelectorAll('.cc:checked')].map((x) => x.value);
    if (!mids.length || !cids.length) return toast('Válassz modellt és kérést');
    const cap = parseFloat($('#cp-cap').value) || 0.5;
    ev.target.disabled = true; let first = true, n = 0; const total = mids.length * cids.length;
    for (const mid of mids) for (const cid of cids) {
      $('#cp-st').textContent = ` ${++n} / ${total} futtatás…`;
      try {
        const r = await api('/compare/run', { method: 'POST', body: { model_id: mid, case_id: cid, cap_usd: cap, reset: first } }); first = false; rows.push(r);
        const tr = document.createElement('tr');
        tr.innerHTML = `<td>${esc(r.provider)}/${esc(r.model)}</td><td>${esc(r.case_id)}</td><td>${r.error ? badge('hiba') + ' ' + esc(r.error) : (r.ok ? badge('ok') : badge('figyelem')) + ` ${r.recipes} recept`}</td><td>${(r.latency_ms / 1000).toFixed(1)} mp</td><td>${r.in_tokens} / ${r.out_tokens}</td><td>${usdTxt(r.cost_micro)}</td>
          <td>${(r.checks || []).map((c) => `<div>${c.ok ? '✓' : '✗'} ${esc(c.name)}${c.detail ? ' <span class="muted">(' + esc(c.detail) + ')</span>' : ''}</div>`).join('')}${r.text ? `<details><summary class="muted">válasz</summary><pre style="white-space:pre-wrap;max-width:60ch">${esc(r.text)}</pre></details>` : ''}</td>`;
        $('#cp-tab').appendChild(tr); summarize();
      } catch (e) { $('#cp-st').textContent = ' Leállt: ' + e.message; toast('Hiba: ' + e.message); ev.target.disabled = false; return; }
    }
    $('#cp-st').textContent = ' Kész.'; ev.target.disabled = false;
  };
}

const routes = { compare: pageCompare, '': pageOverview, providers: pageProviders, routes: pageRoutes, limits: pageLimits, usage: () => pageUsage(), recipes: () => pageRecipes(), settings: pageSettings, audit: pageAudit };
async function route() {
  const key = location.hash.replace(/^#\//, '');
  document.querySelectorAll('nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === '#/' + key));
  $('#nav').classList.remove('open');
  try { await (routes[key] || routes[''])(); } catch (e) { view.innerHTML = `<p class="badge bad">Hiba: ${esc(e.message)}</p>`; }
}
$('#menu').onclick = () => $('#nav').classList.toggle('open');
window.addEventListener('hashchange', route);
api('/me').then((m) => { $('#who').textContent = m.email; }).catch(() => {});
route();
