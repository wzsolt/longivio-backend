import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyHttpError } from '../src/errors.ts';
import { costMicroUsd, nextWeekStart, validateSchema, weekKey } from '../src/util.ts';
import { decryptSecret, encryptSecret, pseudonym } from '../src/crypto.ts';
import { fingerprint, sanitizeParams } from '../src/recipes.ts';
import { callProvider } from '../src/providers/index.ts';
import { ProviderError } from '../src/types.ts';

test('hibaosztályozás', () => {
  assert.equal(classifyHttpError(404, '{"error":{"code":"model_not_found"}}'), 'model_gone');
  assert.equal(classifyHttpError(400, 'The model `x` has been deprecated'), 'model_gone');
  assert.equal(classifyHttpError(410, ''), 'model_gone');
  assert.equal(classifyHttpError(429, '{"error":{"code":"insufficient_quota"}}'), 'billing');
  assert.equal(classifyHttpError(400, 'Your credit balance is too low'), 'billing');
  assert.equal(classifyHttpError(402, ''), 'billing');
  assert.equal(classifyHttpError(401, 'Incorrect API key provided'), 'auth');
  assert.equal(classifyHttpError(429, 'rate limit'), 'transient');
  assert.equal(classifyHttpError(503, ''), 'transient');
  assert.equal(classifyHttpError(400, 'schema not supported'), 'rejected');
});

test('hét kulcsa és hétváltás (UTC, hétfő)', () => {
  assert.equal(weekKey(Date.UTC(2026, 11, 21, 12)), '2026-W52'); // hétfő
  assert.equal(weekKey(Date.UTC(2026, 11, 27, 23, 59)), '2026-W52'); // vasárnap
  assert.equal(weekKey(Date.UTC(2026, 11, 28, 0, 0)), '2026-W53'); // következő hétfő
  assert.equal(nextWeekStart(Date.UTC(2026, 11, 23, 8)), Date.UTC(2026, 11, 28));
  assert.equal(weekKey(Date.UTC(2027, 0, 4)), '2027-W01');
});

test('költség mikro-USD-ban', () => {
  // 1000 bemeneti token 0,15 USD/1M-en + 500 kimeneti 0,6 USD/1M-en = 0,00015 + 0,0003 USD = 450 mikro-USD
  assert.equal(costMicroUsd(1000, 500, 0.15, 0.6), 450);
});

test('séma-ellenőrzés', () => {
  const schema = { type: 'object', required: ['recipes'], properties: { recipes: { type: 'array', items: { type: 'object', required: ['title'], properties: { title: { type: 'string' } } } } } };
  assert.equal(validateSchema({ recipes: [{ title: 'Leves' }] }, schema), null);
  assert.match(validateSchema({ recipes: [{}] }, schema)!, /title/);
  assert.match(validateSchema({}, schema)!, /recipes/);
  assert.match(validateSchema({ recipes: [{ title: 3 }] }, schema)!, /szöveg/);
});

test('kulcs-titkosítás oda-vissza és álnév', async () => {
  const master = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
  const blob = await encryptSecret('sk-teszt-1234567890', master);
  assert.ok(!blob.includes('sk-teszt'));
  assert.equal(await decryptSecret(blob, master), 'sk-teszt-1234567890');
  const other = btoa(String.fromCharCode(...new Uint8Array(32).fill(9)));
  await assert.rejects(decryptSecret(blob, other));
  const a = await pseudonym('tx-1', master), b = await pseudonym('tx-1', master), c = await pseudonym('tx-2', master);
  assert.equal(a, b); assert.notEqual(a, c); assert.equal(a.length, 32);
});

test('receptparaméterek fehérlistázása: szabad szöveg és ismeretlen mezők kiesnek', () => {
  const p = sanitizeParams({
    meal_types: ['dinner', 'Lunch', 'x'.repeat(50), 'bogus'], avoid_groups: ['gluten', 'milk', 'kiwi'],
    tags: ['Gyors', 'x'.repeat(80)], note: 'Kovács Anna allergiás a diófélére', email: 'a@b.hu', servings: 4, max_minutes: 9999, cuisine: 'Magyar',
  });
  assert.deepEqual(p.meal_types, ['dinner', 'lunch']);
  assert.deepEqual(p.avoid_groups, ['gluten', 'milk']);
  assert.deepEqual(p.tags, ['gyors']);
  assert.equal(p.servings, 4);
  assert.equal(p.max_minutes, undefined);
  assert.equal(p.cuisine, 'magyar');
  assert.equal('note' in p, false); assert.equal('email' in p, false);
});

test('recept-ujjlenyomat: ékezet- és sorrendfüggetlen', async () => {
  const a = await fingerprint('Gulyásleves', ['Hagyma', 'Marhahús']);
  const b = await fingerprint('gulyasleves', ['marhahus', 'hagyma']);
  assert.equal(a, b);
});

const ok = (body: unknown) => async () => new Response(JSON.stringify(body), { status: 200 });

test('OpenAI-adapter: kérés alakja és válasz', async () => {
  let seen: any;
  const fetchFn = async (url: string, init?: RequestInit) => { seen = { url, init, body: JSON.parse(String(init!.body)) };
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"a":1}' } }], usage: { prompt_tokens: 11, completion_tokens: 7 } })); };
  const r = await callProvider({ kind: 'openai', baseUrl: 'https://x/v1/', apiKey: 'K' }, { model: 'm', system: 's', user: 'u', schema: { type: 'object' }, maxOutputTokens: 100 }, fetchFn);
  assert.equal(seen.url, 'https://x/v1/chat/completions');
  assert.equal((seen.init.headers as any).authorization, 'Bearer K');
  assert.equal(seen.body.response_format.type, 'json_schema');
  assert.equal(seen.body.max_completion_tokens, 100);
  assert.deepEqual([r.text, r.inputTokens, r.outputTokens], ['{"a":1}', 11, 7]);
});

test('Anthropic-adapter: kötelező eszközhívás, tool_use bemenet a válasz', async () => {
  let seen: any;
  const fetchFn = async (url: string, init?: RequestInit) => { seen = { url, headers: init!.headers, body: JSON.parse(String(init!.body)) };
    return new Response(JSON.stringify({ content: [{ type: 'tool_use', input: { b: 2 } }], usage: { input_tokens: 5, output_tokens: 3 } })); };
  const r = await callProvider({ kind: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: 'K' }, { model: 'm', system: 's', user: 'u', schema: { type: 'object' }, maxOutputTokens: 50 }, fetchFn);
  assert.equal(seen.url, 'https://api.anthropic.com/v1/messages');
  assert.equal((seen.headers as any)['x-api-key'], 'K');
  assert.deepEqual(seen.body.tool_choice, { type: 'tool', name: 'result' });
  assert.equal(r.text, '{"b":2}'); assert.equal(r.inputTokens, 5);
});

test('Gemini-adapter: kulcs fejlécben, JSON-séma, tokenek', async () => {
  let seen: any;
  const fetchFn = async (url: string, init?: RequestInit) => { seen = { url, headers: init!.headers, body: JSON.parse(String(init!.body)) };
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"c":3}' }] } }], usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 4, thoughtsTokenCount: 2 } })); };
  const r = await callProvider({ kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'K' }, { model: 'g-1', system: 's', user: 'u', schema: { type: 'object' }, maxOutputTokens: 50 }, fetchFn);
  assert.equal(seen.url, 'https://generativelanguage.googleapis.com/v1beta/models/g-1:generateContent');
  assert.equal((seen.headers as any)['x-goog-api-key'], 'K');
  assert.deepEqual(seen.body.generationConfig.responseJsonSchema, { type: 'object' });
  assert.deepEqual([r.text, r.inputTokens, r.outputTokens], ['{"c":3}', 9, 6]);
});

test('adapter: HTTP-hiba osztályozva dobódik', async () => {
  const fetchFn = async () => new Response('{"error":{"message":"The model `old` has been deprecated"}}', { status: 404 });
  await assert.rejects(callProvider({ kind: 'compat', baseUrl: 'https://x', apiKey: 'K' }, { model: 'old', system: '', user: '', maxOutputTokens: 1 }, fetchFn),
    (e: unknown) => e instanceof ProviderError && e.cls === 'model_gone');
  void ok;
});

import { extractLiteLLM, listRich, litellmKeys } from '../src/catalog.ts';

test('LiteLLM-bejegyzés kinyerése szövegből', () => {
  const txt = '{\n    "sample_spec": {"a": 1},\n    "gpt-x": {\n        "input_cost_per_token": 2.5e-06,\n        "note": "} in string",\n        "deprecation_date": "2027-01-14"\n    },\n    "gemini/g-1": {\n        "input_cost_per_token": 1e-07\n    }\n}';
  assert.equal(extractLiteLLM(txt, 'gpt-x')!.deprecation_date, '2027-01-14');
  assert.equal(extractLiteLLM(txt, 'gemini/g-1')!.input_cost_per_token, 1e-7);
  assert.equal(extractLiteLLM(txt, 'g-1'), null, 'részleges kulcs nem találat');
  assert.deepEqual(litellmKeys('gemini', 'gemini', 'g-1'), ['gemini/g-1', 'g-1']);
});

test('Anthropic-lista: lifecycle és retires_at', async () => {
  const fetchFn = async () => new Response(JSON.stringify({ data: [
    { id: 'a-1', display_name: 'A1', lifecycle: 'deprecated', retires_at: '2027-02-01T00:00:00Z' }, { id: 'a-2', display_name: 'A2', lifecycle: 'active', retires_at: null }], has_more: false }));
  const l = await listRich({ kind: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: 'K' }, 'anthropic', fetchFn);
  assert.equal(l[0]!.lifecycle, 'deprecated'); assert.equal(new Date(l[0]!.retires_at!).toISOString().slice(0, 10), '2027-02-01'); assert.equal(l[1]!.retires_at, undefined);
});

test('OpenRouter-lista: ár USD/token -> USD/1M, dinamikus (-1) ár kihagyva', async () => {
  const fetchFn = async () => new Response(JSON.stringify({ data: [
    { id: 'x/m', name: 'M', pricing: { prompt: '0.00000015', completion: '0.0000006' }, expiration_date: '2027-03-01' }, { id: 'router/auto', pricing: { prompt: '-1', completion: '-1' } }] }));
  const l = await listRich({ kind: 'compat', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'K' }, 'openrouter', fetchFn);
  assert.ok(Math.abs(l[0]!.price_in! - 0.15) < 1e-9 && Math.abs(l[0]!.price_out! - 0.6) < 1e-9);
  assert.equal(new Date(l[0]!.retires_at!).toISOString().slice(0, 10), '2027-03-01');
  assert.equal(l[1]!.price_in, undefined);
});
