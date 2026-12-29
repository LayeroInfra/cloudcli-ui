import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import type { AddressInfo } from 'node:net';
import test from 'node:test';

import express from 'express';
import type { WebSocket } from 'ws';

import { createDeviceRouter } from '@/modules/workspace-devices/device.routes.js';
import { DeviceService } from '@/modules/workspace-devices/device.service.js';
import { callDeviceTool } from '@/modules/workspace-devices/device-tools.js';
import type { DeviceRun } from '@/shared/types.js';
import type { AppError } from '@/shared/utils.js';

class FakePeer extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  sent: Record<string, unknown>[] = [];
  send(line: string) { this.sent.push(JSON.parse(line)); }
  close() { this.readyState = 3; this.emit('close'); }
  hello(root: string) {
    this.emit('message', JSON.stringify({ type: 'hello', version: 1, roots: [{ id: root, name: 'project', mode: 'docker', path: '/private' }] }));
  }
  reply(id: unknown, value: string) {
    this.emit('message', JSON.stringify({ type: 'result', id, value }));
  }
}

function setup() {
  const values = new Map<string, string>();
  const calls: DeviceRun[] = [];
  const build = () => new DeviceService({
    get: key => values.get(key) ?? null, set: (key, value) => { values.set(key, value); },
  }, async run => {
    calls.push(run);
    return String(await run.invoke({ op: 'run', args: { command: 'test' } }));
  }, id => id === 1 || id === 2);
  const service = build();
  const link = (token: string, root: string, instance = service) => {
    const socket = new FakePeer();
    instance.connect(socket as unknown as WebSocket, 'Bearer ' + token);
    socket.hello(root);
    return socket;
  };
  return { service, values, calls, build, link };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('credentials are device-specific, only a digest persists and revocation survives restart', async () => {
  const { service, values, build, link } = setup();
  const a = service.pair(1, 'laptop');
  const b = service.pair(2, 'laptop');
  const root = randomUUID();
  const socket = link(a.token, root);
  try {
    assert.equal(service.list(1)[0].online, true);
    assert.deepEqual(service.list(2).map(d => d.id), [b.id]);
    assert.ok(!JSON.stringify([...values.values()]).includes(a.token.split('.').at(-1)!));
    assert.ok(!JSON.stringify(service.list(1)).includes('/private'));
    assert.equal(service.authenticate('Bearer ' + a.token.replace('wd1.1.', 'wd1.2.')), null);
    assert.throws(() => service.request(2, a.id, root, { op: 'read', args: {} }), /не найдено/);
    assert.throws(() => service.request(1, a.id, root, { op: 'codex', args: {} }), /недоступна/);
    await assert.rejects(service.request(1, a.id, randomUUID(), { op: 'list', args: {} }), /Папка/);
    assert.throws(() => service.revoke(2, a.id), /не найдено/);
    service.revoke(1, a.id);
    assert.equal(socket.readyState, 3);
    assert.equal(build().authenticate('Bearer ' + a.token), null);
  } finally { socket.close(); }
});

test('queue binds to the same folder and never starts on a second Mac; pending cancellation persists', async () => {
  const { service, link, calls, build } = setup();
  const a = service.pair(1, 'A'), b = service.pair(1, 'B');
  const root = randomUUID();
  link(a.token, root).close();
  const skip = service.submit(1, a.id, root, 'claude', 'cancel');
  service.cancel(1, a.id, skip.id);
  service.submit(1, a.id, root, 'codex', 'send');
  const restarted = build();
  const other = link(b.token, root, restarted);
  await tick();
  assert.equal(calls.length, 0);
  const socket = link(a.token, root, restarted);
  try {
    await tick();
    assert.equal(calls.length, 1);
    const id = socket.sent[1].id;
    other.reply(id, 'wrong');
    await tick();
    assert.equal(restarted.activity().length, 1);
    socket.reply(id, 'right');
    await tick();
    assert.equal(restarted.turns(1, a.id, root)[0].state, 'cancelled');
    assert.equal(restarted.turns(1, a.id, root)[1].answer, 'right');
    const interrupted = restarted.submit(1, a.id, root, 'antigravity', 'interrupt');
    await tick();
    assert.match(calls[1].history, /right/);
    assert.equal(build().turns(1, a.id, root).at(-1)?.state, 'failed');
    socket.close();
    await tick();
    assert.equal(interrupted.state, 'failed');
    link(a.token, root, restarted).close();
    await tick();
    assert.equal(calls.length, 2);
  } finally { socket.close(); other.close(); }
});

test('agent tools cannot resume a private browser or create grants and terminal sessions', async () => {
  const run = { invoke: () => { throw Error('operation reached device'); } } as unknown as DeviceRun;
  await assert.rejects(callDeviceTool(run, 'mac_browser', { action: 'resume' }), /пользователь/);
  await assert.rejects(callDeviceTool(run, 'mac_worktree', {}), /инструмент/);
  await assert.rejects(callDeviceTool(run, 'mac_terminal', {}), /инструмент/);
});

test('REST rejects a mismatched user, query-only tokens, malformed operations and unknown providers', async () => {
  const { service } = setup();
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    Object.assign(req, { user: { id: 1, username: 'owner' } });
    next();
  }, createDeviceRouter(service));
  app.use((err: AppError, _req: express.Request, res: express.Response, _next: express.NextFunction) => res.sendStatus(err.statusCode));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const post = (url: string, data: unknown) => fetch(base + url, {
      method: 'POST', headers: { authorization: 'Bearer test', 'content-type': 'application/json' }, body: JSON.stringify(data),
    });
    assert.equal((await fetch(base + '/?token=not-allowed')).status, 401);
    assert.equal((await post('/pair', { owner: 'other', name: 'Mac' })).status, 403);
    const response = await post('/pair', { owner: 'owner', name: 'Mac' });
    assert.equal(response.status, 201);
    const { id } = await response.json() as { id: string };
    assert.equal((await post('/' + id + '/turns', { provider: 'unknown', root: 'abc', prompt: 'x' })).status, 400);
    assert.equal((await post('/' + id + '/request', { op: 'list', root: 'abc', args: [] })).status, 400);
  } finally { server.close(); }
});
