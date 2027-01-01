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

test('nested device sessions resume their own provider after restart, never the folder transcript', async () => {
  const { service, calls, build, link } = setup();
  const { id, token } = service.pair(1, 'personal');
  const root = randomUUID();
  const socket = link(token, root);
  try {
    const creating = service.organize(1, id, { kind: 'project', name: 'UI', root, directory: '' });
    socket.reply(socket.sent.at(-1)?.id, 'ok');
    const session = (await creating).id;
    const project = service.list(1)[0].tree[0].id;
    const make = async (parent: string, kind = 'folder') => (await service.organize(1, id, { parent, kind, name: kind })).id;
    const top = await make(project);
    const inner = await make(top);
    await service.organize(1, id, { action: 'move', id: session, parent: inner });
    const child = await make(session, 'session');
    await assert.rejects(service.organize(1, id, { action: 'move', id: top, parent: inner }));
    await assert.rejects(service.organize(2, id, { action: 'rename', id: session, name: 'intruder' }));
    service.submit(1, id, project, 'codex', 'secret', session);
    await tick();
    calls[0].remember?.('thread-private');
    socket.reply(socket.sent.at(-1)?.id, 'answer');
    await tick();
    assert.throws(() => service.submit(1, id, project, 'claude', 'wrong', session));
    socket.close();
    service.submit(1, id, project, 'codex', 'continue', session);
    service.submit(1, id, project, 'antigravity', 'child', child);
    const next = build();
    const peer = link(token, root, next);
    try {
      await tick();
      assert.equal(calls[1].resume, 'thread-private');
      assert.equal(calls[1].history, '');
      assert.equal(next.list(1)[0].tree.find(n => n.id === child)?.parent, session);
      assert.ok(!JSON.stringify(next.list(1)).includes('thread-private'));
      peer.reply(peer.sent.at(-1)?.id, 'done');
      await tick();
      assert.equal(calls[2].resume, undefined);
      assert.equal(calls[2].history, '');
      assert.equal(next.turns(1, id, project, child).length, 1);
      assert.equal(next.turns(1, id, project).length, 0);
      peer.reply(peer.sent.at(-1)?.id, 'ok');
      await tick();
      await next.organize(1, id, { action: 'move', id: session, parent: project });
      next.revoke(1, id);
      const archived = build();
      assert.equal(archived.list(1)[0].revoked, true);
      assert.equal(archived.authenticate('Bearer ' + token), null);
      assert.equal(archived.turns(1, id, project, child).length, 1);
      assert.throws(() => archived.submit(1, id, project, 'codex', 'revoked', session));
    } finally { peer.close(); }
  } finally { socket.close(); }
});
