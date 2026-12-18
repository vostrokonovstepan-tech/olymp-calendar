import { readFileSync } from 'node:fs';
import { Script, createContext } from 'node:vm';
import { webcrypto } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';

function app() {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const source = html.match(/<script>\s*([\s\S]*?)<\/script>/)[1].replace(/\nload\(\);\s*$/, '');
  const node = { addEventListener() {} };
  const context = createContext({
    window: {}, document: { getElementById: () => node, querySelector: () => node },
    TextEncoder, TextDecoder, crypto: webcrypto,
  });
  new Script(source + '\nthis.api={isWaiting,isWaitingCutoff,mergeSeed,normalize,renderWaiting,renderCutoffs,SEED,setRecords:records=>{olys=records}};').runInContext(context);
  return context.api;
}

test('waiting list contains written stages with unknown results, including unknown dates', () => {
  const api = app();
  // Keep rendering fixtures independent of the participant's changing results.
  const record = (id, stage) => ({ id, name: id, subject: 'Физика', stages: [{ type: 'Отборочный этап', ...stage }] });
  api.setRecords([
    record('written_unknown_date', { done: true, date: '' }),
    record('written_known_date', { done: true, date: '2026-12-01' }),
    record('pending', { done: false }),
    record('received', { done: true, resultKnown: true }),
    record('score_known', { done: true, score: '85' }),
  ]);
  const html = api.renderWaiting();
  for (const id of ['written_unknown_date', 'written_known_date']) assert(html.includes(`data-open="${id}"`));
  for (const id of ['pending', 'received', 'score_known']) assert(!html.includes(`data-open="${id}"`));
  assert(api.isWaiting({ type: 'Отборочный этап', done: true, date: '' }));
  assert(!api.isWaiting({ type: 'Регистрация', done: true }));
  assert(!api.isWaiting({ type: 'Отборочный этап', done: false }));
  assert(!api.isWaiting({ type: 'Отборочный этап', done: true, resultKnown: true }));
});

test('received result survives an update and import; user credentials and stages stay intact', () => {
  const api = app();
  const seed = api.SEED.find(o => o.id === 'mosh_eco');
  const custom = { type: 'Другое', name: 'Личная заметка', u: true };
  const merged = api.mergeSeed({ ...seed, cred: { iv: 'saved', ct: 'encrypted' }, stages: [
    ...seed.stages.map(s => ({ ...s, done: true, resultKnown: true })), custom,
  ] }, seed);
  assert.equal(merged.cred.ct, 'encrypted');
  assert(merged.stages.some(s => s.u && s.name === custom.name));
  const stage = merged.stages.find(s => s.type === 'Отборочный этап');
  assert.equal(stage.date, '2026-12-08');
  assert.equal(stage.end, '2026-12-14');
  assert.equal(stage.done, true);
  assert.equal(stage.resultKnown, true);
  assert(api.normalize(merged).stages.find(s => s.type === 'Отборочный этап').resultKnown);
  api.setRecords([merged]);
  assert(api.renderWaiting().includes('Пока ничего не ждём'));
});

test('written mechanics selection waits for results and keeps its dates and registration', () => {
  const api = app();
  const mechanics = api.SEED.find(o => o.id === 'lomo_mechanics');
  assert(mechanics.stages.find(s => s.type === 'Регистрация').done);
  const stage = mechanics.stages.find(s => s.type === 'Отборочный этап');
  assert.equal(stage.date, '2026-11-20');
  assert.equal(stage.end, '2026-11-27');
  assert(api.isWaiting(stage));
});

test('incorrect energy registrations reset once; later user registration survives updates', () => {
  const api = app();
  for (const [id, oldVersion] of [['hope_math', 1], ['hope_phys', 2]]) {
    const seed = api.SEED.find(o => o.id === id);
    const previous = { ...seed, cred: { iv: 'saved', ct: 'encrypted' }, stages: seed.stages.map(s => ({ ...s, done: true })) };
    const corrected = api.mergeSeed(previous, seed, oldVersion);
    const registration = corrected.stages.find(s => s.type === 'Регистрация');
    assert.equal(registration.done, false);
    assert.equal(registration.date, '');
    assert.equal(registration.end, '');
    assert.equal(corrected.cred.ct, 'encrypted');
    assert(corrected.stages.filter(s => s.type !== 'Регистрация').every(s => s.done));
    registration.done = true;
    const future = api.mergeSeed(corrected, { ...seed, v: seed.v + 1 }, seed.v);
    assert(future.stages.find(s => s.type === 'Регистрация').done);
    // A device that skipped this release also receives the correction later.
    const skipped = api.mergeSeed(previous, { ...seed, v: seed.v + 1 }, oldVersion);
    assert.equal(skipped.stages.find(s => s.type === 'Регистрация').done, false);
  }
});

test('known scores without cutoffs appear separately from unknown results', () => {
  const api = app();
  // Fixed records keep changes in the participant's calendar out of this UI test.
  const known = ['vp_math', 'internet_phys', 'zvezda_tech', 'zvezda_nat'];
  const pending = ['mosh_phys', 'nto', 'ranepa_eco'];
  api.setRecords([...known, ...pending].map((id, i) => ({
    id, name: id, subject: 'Физика',
    stages: [{ type: 'Отборочный этап', done: known.includes(id), score: i === 0 ? '92,86/100' : '85' }],
  })));
  const html = api.renderCutoffs();
  for (const id of ['vp_math', 'internet_phys', 'zvezda_tech', 'zvezda_nat']) {
    assert(html.includes(`data-open="${id}"`));
    assert(!api.renderWaiting().includes(`data-open="${id}"`));
  }
  assert.equal((html.match(/data-open=/g) || []).length, 4);
  assert(html.includes('92,86/100'));
  for (const id of ['mosh_phys', 'nto', 'ranepa_eco']) assert(!html.includes(`data-open="${id}"`));
});

test('zero is a known score; completed status and cutoff flag determine waiting', () => {
  const api = app();
  for (const score of [0, '0', '92,86/100']) {
    const stage = { type: 'Отборочный этап', done: true, score };
    assert(api.isWaitingCutoff(stage));
    assert(!api.isWaiting(stage));
    assert(!api.isWaitingCutoff({ ...stage, cutoffKnown: true }));
    assert(!api.isWaitingCutoff({ ...stage, done: false }));
  }
  assert(!api.isWaitingCutoff({ type: 'Регистрация', done: true, score: '100' }));
  assert(!api.isWaitingCutoff({ type: 'Отборочный этап', done: true, score: ' ' }));
  const olympiad = { id: 'example', name: 'Пример', subject: 'Физика', stages: [
    { type: 'Отборочный этап', done: true, score: '<img src=x onerror=alert(1)>' },
  ] };
  api.setRecords([olympiad]);
  assert(api.renderCutoffs().includes('&lt;img'));
  assert(!api.renderCutoffs().includes('<img'));
});

test('scores and received cutoffs survive imports and seed updates', () => {
  const api = app();
  const seed = api.SEED.find(o => o.id === 'vp_math');
  const previous = { ...seed, stages: seed.stages.map(s => ({ ...s, score: '90,5', cutoffKnown: true })) };
  const updated = api.mergeSeed(previous, { ...seed, v: seed.v + 1 });
  const imported = api.normalize(updated);
  assert.equal(imported.stages[0].score, '90,5');
  assert.equal(imported.stages[0].cutoffKnown, true);
  assert(!api.isWaitingCutoff(imported.stages[0]));
  const old = { ...seed, stages: seed.stages.map(({ score, ...stage }) => stage) };
  assert.equal(api.mergeSeed(old, seed).stages[0].score, '85');
});
