import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from './app.mjs';
import {STARTER_COURSES} from '../shared/starter-courses.js';

const course = () => ({
  id: 'london', title: 'London starter', level: 'beginner', colour: 'w', stage: 'opening', source: {kind: 'own', author: 'AskTheMove', licence: 'CC0'},
  chapters: [{id: 'c1', title: 'Setup', explain: ['d4, Bf4, e3.'],
    lines: [{id: 'l1', title: 'Main', side: 'w', moves: ['d2d4', 'd7d5', 'c1f4'], notes: {3: 'The London bishop.'}}, {id: 'l2', title: 'vs Nf6', side: 'w', moves: ['d2d4', 'g8f6', 'c1f4']}],
    quizzes: [{id: 'q1', question: 'Where does the bishop go?', choices: ['f4', 'g5'], answer: 0, why: 'Outside the pawn chain.'}]}],
});

test('the server answers the Courses tab per account, with the browser app\'s rules, and keeps it across restarts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'courses-test-'));
  const options = {databasePath: join(dir, 'test.sqlite'), nowMs: () => Date.UTC(2026, 11, 21, 9)};
  let state = createApp(options), server = state.app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  let base = 'http://127.0.0.1:' + server.address().port, cookie;
  const request = async (path, body, status = 200, as = cookie) => {
    const res = await fetch(base + path, {method: body === undefined ? 'GET' : 'POST', headers: {'content-type': 'application/json', ...(as ? {cookie: as} : {})}, body: body === undefined ? undefined : JSON.stringify(body)});
    assert.equal(res.status, status, path + ' ' + (res.status === status ? '' : await res.clone().text()));
    return res.json();
  };
  try {
    await request('/api/courses', undefined, 401, null);
    const register = async name => {
      const res = await fetch(base + '/api/register', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({username: name, password: 'synthetic-password'})});
      assert.equal(res.status, 201); return res.headers.get('set-cookie').split(';')[0];
    };
    cookie = await register('course-owner');
    const other = await register('course-other');

    let result = await request('/api/courses', {course: course()}, 201);
    assert.equal(result.cards.length, 2); assert.equal(result.schedule.due, 2);
    assert.equal(result.course.chapters[0].quizzes[0].answer, undefined, 'answers stay hidden');
    await request('/api/courses', {course: course()}, 409);
    await request('/api/courses', {course: STARTER_COURSES[0]}, 201);
    assert.deepEqual((await request('/api/courses')).courses.map(c => c.id), ['london', STARTER_COURSES[0].id], 'first-saved order');
    assert.equal((await request('/api/courses', undefined, 200, other)).courses.length, 0, 'another account sees none');
    await request('/api/courses/london', undefined, 404, other);

    let drill = (await request('/api/courses/london/drills/start', {lineId: 'l1'}, 201)).drill;
    assert.equal((await request('/api/courses/london/drills/start', {lineId: 'l1'}, 201)).drill.id, drill.id, 'a second start resumes the open drill');
    result = await request(`/api/courses/london/drills/${drill.id}/move`, {move: 'd2d4', revision: drill.revision}); drill = result.drill;
    await request(`/api/courses/london/drills/${drill.id}/move`, {move: 'c1f4', revision: 0}, 409);
    result = await request(`/api/courses/london/drills/${drill.id}/move`, {move: 'c1f4', revision: drill.revision});
    assert.equal(result.done, true); assert.equal(result.card.lapses, 0); assert.equal(result.note, 'The London bishop.');

    assert.equal((await request('/api/courses/london/quizzes/q1/answer', {choice: 1})).correct, false);
    assert.deepEqual((await request('/api/courses/london/quizzes/q1/answer', {choice: 0})).quizzes, ['q1']);
    assert.equal((await request('/api/courses/london/mode', {mode: 'adaptive'})).mode, 'adaptive');
    assert.equal((await request('/api/courses/london/shuffle', {})).items.length, 3);
    assert.match((await request('/api/courses/london/pgn')).pgn, /London starter/);

    const pgn = '[Event "Scandi"]\n[Orientation "black"]\n\n1. e4 d5 2. exd5 Qxd5 *\n';
    const imported = await request('/api/courses/import', {pgn, title: 'Scandi', side: 'b'}, 201);
    assert.equal(imported.course.title, 'Scandi');
    await request('/api/courses/import', {pgn: 'x'.repeat(2.5 * 1024 * 1024)}, 400);

    // Restart: courses, cards and course progress come back from the account database.
    await new Promise(r => server.close(r)); state.close();
    state = createApp(options); server = state.app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
    base = 'http://127.0.0.1:' + server.address().port;
    const again = await request('/api/courses/london');
    assert.equal(again.course.mode, 'adaptive');
    assert.equal((await request('/api/courses')).courses.find(c => c.id === 'london').mode, 'adaptive');
    assert.deepEqual(again.quizzes, ['q1']);
    assert.equal(again.cards.find(c => c.lineId === 'l1').reps, 1);

    assert.deepEqual(await request('/api/courses/london/delete', {}), {deleted: 'london'});
    await request('/api/courses/london', undefined, 404);
    assert.equal(state.db.prepare("SELECT COUNT(*) AS n FROM progress WHERE item_id LIKE 'london:%'").get().n, 0, 'its progress goes with it');
    assert.equal(state.db.prepare("SELECT COUNT(*) AS n FROM course_store WHERE data LIKE '%\"courseId\":\"london\"%'").get().n, 0, 'its cards and drills go with it');
  } finally {
    await new Promise(r => server.close(r)); state.close(); rmSync(dir, {recursive: true, force: true});
  }
});

test('server course limits: large bodies only after sign-in, a cap per account, and a bounded Lichess download', async () => {
  const {fetchStudy, MAX_COURSES} = await import('./course-routes.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'courses-limits-'));
  const state = createApp({databasePath: join(dir, 'test.sqlite')}), server = state.app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (path, body, cookie) => fetch(base + path, {method: 'POST', headers: {'content-type': 'application/json', ...(cookie ? {cookie} : {})}, body: typeof body === 'string' ? body : JSON.stringify(body)});
  try {
    const big = {pgn: 'x'.repeat(1024 * 1024)};
    assert.equal((await post('/api/courses/import', big)).status, 401, 'signed out: refused before the 3 MB parser reads it');
    assert.equal((await post('/api/games', {pad: 'x'.repeat(300 * 1024)})).status, 413, 'other routes keep the 256 KB limit');
    const cookie = (await post('/api/register', {username: 'limits', password: 'synthetic-password'})).headers.get('set-cookie').split(';')[0];
    assert.equal((await post('/api/courses/import', '[1]', cookie)).status, 400);
    const one = id => ({id, title: id, level: 'beginner', colour: 'w', stage: 'opening', source: {kind: 'own', author: 'A', licence: 'CC0'}, chapters: [{id: 'c', title: 'c', lines: [{id: 'l', title: 'l', side: 'w', moves: ['e2e4']}]}]});
    for (let i = 0; i < MAX_COURSES; i++) assert.equal((await post('/api/courses', {course: one(`c${i}`)}, cookie)).status, 201);
    const refused = await post('/api/courses', {course: one('over')}, cookie);
    assert.equal(refused.status, 409); assert.match((await refused.json()).error, /course limit/);
  } finally { await new Promise(r => server.close(r)); state.close(); rmSync(dir, {recursive: true, force: true}); }

  const stream = (parts) => new Response(new ReadableStream({start(c) { for (const p of parts) c.enqueue(new TextEncoder().encode(p)); c.close(); }}));
  assert.equal(await fetchStudy('u', {fetch: async () => stream(['1. e4 ', 'e5 *'])}), '1. e4 e5 *');
  await assert.rejects(fetchStudy('u', {fetch: async () => stream(Array(3).fill('x'.repeat(1024 * 1024)))}), {status: 400});
  await assert.rejects(fetchStudy('u', {fetch: async () => new Response('no', {status: 404})}), {status: 502});
  await assert.rejects(fetchStudy('u', {fetch: async () => { throw new TypeError('offline'); }}), {status: 502});
});
