import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { createServer, type RoomView } from '../src/server.ts';

async function listen(t: { after: (fn: () => void) => void }, opts = {}) {
  const server = createServer(opts).listen(0);
  t.after(() => server.listening && server.close());
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: object, token = '') =>
    fetch(base + path, { method: 'POST', headers: { 'x-token': token }, body: JSON.stringify(body) })
      .then(async (r) => [r.status, await r.json()] as [number, any]);
  return { server, base, post };
}

test('create, browse, join, start and stream a game over HTTP', async (t) => {
  const { base, post } = await listen(t);
  const [, host] = await post('/api/rooms', { name: 'Ann', room: 'Test', max: 2 });
  const [, guest] = await post(`/api/rooms/${host.room}/join`, { name: 'Bob' });
  assert.equal((await post(`/api/rooms/${host.room}/join`, { name: 'Cy' }))[1].error, 'Room is full');
  const rooms = await fetch(`${base}/api/rooms`).then((r) => r.json());
  assert.deepEqual(rooms[0].players, ['Ann', 'Bob']);

  assert.equal((await post(`/api/rooms/${host.room}/start`, {}, guest.token))[0], 400, 'only host starts');
  const res = await fetch(`${base}/api/rooms/${host.room}/events?token=${guest.token}`);
  const reader = res.body!.getReader();
  await reader.read(); // initial lobby view
  assert.equal((await post(`/api/rooms/${host.room}/start`, {}, host.token))[0], 200);
  const { value } = await reader.read();
  const view: RoomView = JSON.parse(new TextDecoder().decode(value).replace(/^data: /, ''));
  assert.equal(view.game?.phase, 'setup');
  const me = view.game!.players.find((p) => p.id === view.you)!;
  assert.equal((me.hand as unknown[]).length, 7, 'own hand visible');
  assert.equal(view.game!.players.find((p) => p.id !== view.you)!.hand, 7, 'other hand hidden');

  const [status, err] = await post(`/api/rooms/${host.room}/action`, { action: { type: 'skip' } }, guest.token);
  assert.equal(status, 400);
  assert.match(err.error, /Lay out/);
  await reader.cancel();
});

test('rooms and games survive a server restart', async (t) => {
  const db = join(mkdtempSync(join(tmpdir(), 'lks-')), 'test.db');
  const first = await listen(t, { db });
  const [, host] = await first.post('/api/rooms', { name: 'Ann', room: 'Kept', max: 2 });
  await first.post(`/api/rooms/${host.room}/join`, { name: 'Bob' });
  await first.post(`/api/rooms/${host.room}/start`, {}, host.token);
  await new Promise((r) => first.server.close(r));

  const second = await listen(t, { db });
  const rooms = await fetch(`${second.base}/api/rooms`).then((r) => r.json());
  assert.deepEqual(rooms.map((r: { name: string; status: string }) => [r.name, r.status]), [['Kept', 'setup']]);
  const [status, err] = await second.post(`/api/rooms/${host.room}/action`, { action: { type: 'skip' } }, host.token);
  assert.equal(status, 400, 'the old token still works');
  assert.match(err.error, /Lay out/);
});

test('rooms saved in another shape are dropped on load', async (t) => {
  const db = join(mkdtempSync(join(tmpdir(), 'lks-')), 'old.db');
  const old = new DatabaseSync(db);
  old.exec('CREATE TABLE rooms (id TEXT PRIMARY KEY, data TEXT NOT NULL)');
  old.prepare('INSERT INTO rooms VALUES (?, ?)').run('r1', JSON.stringify({ id: 'r1', name: 'Old', max: 2, players: [], game: null, host: null, touched: Date.now() }));
  old.close();
  const { base } = await listen(t, { db });
  assert.deepEqual(await fetch(`${base}/api/rooms`).then((r) => r.json()), []);
});

test('the host leaving the lobby hands over the room', async (t) => {
  const { base, post } = await listen(t);
  const [, host] = await post('/api/rooms', { name: 'Ann', room: 'Hand', max: 3 });
  const [, guest] = await post(`/api/rooms/${host.room}/join`, { name: 'Bob' });
  await post(`/api/rooms/${host.room}/join`, { name: 'Cy' });
  assert.equal((await post(`/api/rooms/${host.room}/leave`, {}, host.token))[0], 200);
  assert.equal((await post(`/api/rooms/${host.room}/start`, {}, guest.token))[0], 200, 'the guest is host now');
  await post(`/api/rooms/${host.room}/leave`, {}, guest.token);
  const rooms = await fetch(`${base}/api/rooms`).then((r) => r.json());
  assert.deepEqual(rooms[0].players, ['Cy']);
});

test('a seat that left can no longer stream the room', async (t) => {
  const { base, post } = await listen(t);
  const [, host] = await post('/api/rooms', { name: 'Ann', room: 'Gone', max: 3 });
  const [, guest] = await post(`/api/rooms/${host.room}/join`, { name: 'Bob' });
  await post(`/api/rooms/${host.room}/start`, {}, host.token);
  await post(`/api/rooms/${host.room}/leave`, {}, guest.token);
  assert.equal((await fetch(`${base}/api/rooms/${host.room}/events?token=${guest.token}`)).status, 403);
  assert.equal((await fetch(`${base}/api/rooms/nope/events?token=${guest.token}`)).status, 404);
});

test('card images and sounds are cacheable', async (t) => {
  const { base } = await listen(t);
  const png = await fetch(`${base}/cards/AS.png`);
  assert.equal(png.headers.get('cache-control'), 'public, max-age=86400');
  const mp3 = await fetch(`${base}/sfx/kill.mp3`);
  assert.equal(mp3.headers.get('content-type'), 'audio/mpeg');
  assert.equal(mp3.headers.get('cache-control'), 'public, max-age=86400');
  assert.equal((await fetch(`${base}/cards/nope.png`)).status, 404);
});

test('the host fills seats with AI players, who lay out and take their turns', async (t) => {
  const { base, post } = await listen(t, { botMs: 0 });
  const [, host] = await post('/api/rooms', { name: 'Ann', room: 'Bots', max: 4 });
  const [, guest] = await post(`/api/rooms/${host.room}/join`, { name: 'Bob' });
  assert.match((await post(`/api/rooms/${host.room}/bot`, { level: 'hard' }, guest.token))[1].error, /Only the host/);
  assert.match((await post(`/api/rooms/${host.room}/bot`, { level: 'silly' }, host.token))[1].error, /easy, medium or hard/);
  await post(`/api/rooms/${host.room}/leave`, {}, guest.token);
  for (const level of ['easy', 'hard', 'hard']) assert.equal((await post(`/api/rooms/${host.room}/bot`, { level }, host.token))[0], 200);
  assert.equal((await post(`/api/rooms/${host.room}/bot`, { level: 'easy' }, host.token))[1].error, 'Room is full');

  const res = await fetch(`${base}/api/rooms/${host.room}/events?token=${host.token}`);
  const reader = res.body!.getReader();
  const next = async (): Promise<RoomView> => {
    const { value } = await reader.read();
    const events = new TextDecoder().decode(value).trim().split('\n\n');
    return JSON.parse(events.at(-1)!.replace(/^data: /, ''));
  };
  let v = await next();
  assert.deepEqual(v.room.seats.map((s) => [s.name, s.bot]), [['Ann', null], ['Easy AI', 'easy'], ['Hard AI', 'hard'], ['Hard AI 2', 'hard']]);
  assert.match((await post(`/api/rooms/${host.room}/unbot`, { id: v.room.seats[0].id }, host.token))[1].error, /No such AI/, 'people are not AI seats');
  assert.equal((await post(`/api/rooms/${host.room}/unbot`, { id: v.room.seats[3].id }, host.token))[0], 200);
  v = await next();
  assert.equal(v.room.seats.length, 3);

  await post(`/api/rooms/${host.room}/start`, {}, host.token);
  while (v.game?.phase !== 'setup') v = await next();
  const me = v.game.players.find((p) => p.id === v.you)!;
  const hand = me.hand as { id: string }[];
  await post(`/api/rooms/${host.room}/action`, { action: { type: 'setup', discard: [hand[0].id, hand[1].id], layout: [me.king.id, ...hand.slice(2).map((c) => c.id)] } }, host.token);
  while (v.game?.phase === 'setup') v = await next();
  assert.ok(v.game!.players.every((p) => p.ready), 'the AI players laid out');
  // Ann skips her turn; both AI players then move until it is her turn again.
  await post(`/api/rooms/${host.room}/action`, { action: { type: 'skip' } }, host.token);
  await post(`/api/rooms/${host.room}/action`, { action: { type: 'skip' } }, host.token);
  while (v.game!.phase === 'play' && (v.game!.turnNo < 3 || v.game!.pending)) v = await next();
  assert.ok(v.game!.turnNo >= 3 || v.game!.phase === 'over', 'the AI players took their turns');
  await reader.cancel();

  await post(`/api/rooms/${host.room}/leave`, {}, host.token);
  assert.deepEqual(await fetch(`${base}/api/rooms`).then((r) => r.json()), [], 'a room with only AI players left closes');
});
