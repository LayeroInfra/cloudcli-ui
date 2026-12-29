import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

import type { WebSocket } from 'ws';

import type { DeviceOperation, DeviceRun, DeviceTurn } from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

type Root = { id: string; name: string; mode: 'docker' | 'native' };
type Device = {
  id: string; name: string; digest: string; roots: Root[]; lastSeen: number; turns: DeviceTurn[];
};
type Store = { get(key: string): string | null; set(key: string, value: string): void };
type Peer = {
  socket: WebSocket;
  ready: boolean;
  pending: Map<string, { finish: (error?: Error, value?: unknown) => void }>;
  streams: Map<string, (data: string) => void>;
};
type Running = { device: string; turn: DeviceTurn; controller: AbortController };
const fault = (message: string, statusCode = 400) => new AppError(message, { statusCode, code: 'DEVICE_ERROR' });
const idPattern = /^[a-f0-9-]{36}$/;
const failedLink = () => fault('Связь с Mac прервана. Проверьте результат операции перед повтором.', 409);
const digest = (secret: string) => createHash('sha256').update(secret).digest();
const supported = new Set(['list', 'read', 'write', 'edit', 'search', 'git', 'worktree', 'run', 'start', 'stop', 'logs', 'services', 'restart', 'browser', 'terminal', 'status']);

/** Gateway used by the device API, WebSocket upgrade and release activity check. Persistence is injected for isolated tests. */
export class DeviceService {
  private accounts = new Map<number, Device[]>();
  private peers = new Map<string, Peer>();
  private running = new Map<string, Running>();

  constructor(
    private store: Store,
    private execute: (run: DeviceRun) => Promise<string>,
    private activeOwner: (id: number) => boolean,
  ) {}

  private devices(owner: number) {
    if (!Number.isSafeInteger(owner) || owner <= 0) throw fault('Требуется вход.', 401);
    let account = this.accounts.get(owner);
    if (!account) {
      account = JSON.parse(this.store.get('devices.v1.' + owner) ?? '[]') as Device[];
      this.accounts.set(owner, account);
      let changed = false;
      for (const device of account) {
        for (const turn of device.turns) {
          if (turn.state === 'running') {
            turn.state = 'failed';
            turn.answer = 'Сервер перезапущен. Перед повтором проверьте файлы и процессы на Mac.';
            changed = true;
          }
        }
      }
      if (changed) this.save(owner);
    }
    return account;
  }

  private save(owner: number) {
    this.store.set('devices.v1.' + owner, JSON.stringify(this.accounts.get(owner)));
  }

  private find(owner: number, id: string) {
    const device = this.devices(owner).find((d) => d.id === id);
    if (!device) throw fault('Устройство не найдено.', 404);
    return device;
  }

  list(owner: number) {
    return this.devices(owner).map(({ id, name, lastSeen, roots, turns }) => ({
      id, name, lastSeen, roots, online: !!this.peers.get(id)?.ready,
      active: turns.filter((t) => t.state === 'running' || t.state === 'waiting').length,
    }));
  }

  pair(owner: number, name: string) {
    const devices = this.devices(owner);
    if (devices.length >= 12) throw fault('Отключите неиспользуемое устройство.');
    const id = randomUUID();
    const secret = randomBytes(32).toString('base64url');
    devices.push({ id, name, digest: digest(secret).toString('hex'), lastSeen: 0, roots: [], turns: [] });
    try { this.save(owner); } catch (error) { devices.pop(); throw error; }
    return { id, token: ['wd1', owner, id, secret].join('.') };
  }

  revoke(owner: number, id: string) {
    const device = this.find(owner, id);
    const devices = this.devices(owner);
    const index = devices.indexOf(device);
    devices.splice(index, 1);
    try { this.save(owner); } catch (error) { devices.splice(index, 0, device); throw error; }
    const peer = this.peers.get(id);
    if (peer) this.disconnect(id, peer);
    for (const run of this.running.values()) if (run.device === id) run.controller.abort();
    peer?.socket.close(4003, 'revoked');
  }

  authenticate(header: string | undefined) {
    const match = /^Bearer wd1\.([1-9]\d{0,14})\.([a-f0-9-]{36})\.([\w-]{43})$/.exec(header ?? '');
    if (!match) return null;
    const owner = Number(match[1]);
    if (!this.activeOwner(owner)) return null;
    const device = this.devices(owner).find((d) => d.id === match[2]);
    if (!device || !timingSafeEqual(digest(match[3]), Buffer.from(device.digest, 'hex'))) return null;
    return { owner, id: device.id };
  }

  connect(socket: WebSocket, header: string | undefined) {
    const auth = this.authenticate(header);
    if (!auth) return socket.close(4003, 'unauthorized');
    const { owner, id } = auth;
    const device = this.find(owner, id);
    const previous = this.peers.get(id);
    const peer: Peer = { socket, ready: false, pending: new Map(), streams: new Map() };
    if (previous) {
      previous.socket.close(4001, 'replaced');
      this.disconnect(id, previous);
    }
    this.peers.set(id, peer);
    const deadline = setTimeout(() => { if (!peer.ready) socket.close(4002, 'hello required'); }, 10000);
    const check = setInterval(() => {
      if (!this.activeOwner(owner)) {
        this.disconnect(id, peer);
        socket.close(4003, 'disabled');
      }
    }, 60_000);
    socket.on('close', () => {
      clearTimeout(deadline);
      clearInterval(check);
      this.disconnect(id, peer);
    });
    socket.on('error', () => socket.terminate());
    socket.on('message', (raw) => {
      if (this.peers.get(id) !== peer) return;
      try {
        const data = raw.toString();
        if (Buffer.byteLength(data) > 8 * 1024 * 1024) throw Error();
        const msg = JSON.parse(data);
        if (msg.type === 'hello' && msg.version === 1) {
          if (!Array.isArray(msg.roots) || msg.roots.length > 32) throw Error();
          const seen = new Set<string>();
          const roots: Root[] = msg.roots.map((root: Root) => {
            if (typeof root.id !== 'string' || !idPattern.test(root.id) || seen.has(root.id)
              || typeof root.name !== 'string' || !root.name.trim() || root.name.length > 120
              || !['native', 'docker'].includes(root.mode)) throw Error();
            seen.add(root.id);
            return { id: root.id, name: root.name, mode: root.mode };
          });
          device.roots = roots;
          device.lastSeen = Date.now();
          for (const turn of device.turns) {
            if (seen.has(turn.root)) continue;
            if (turn.state === 'waiting') { turn.state = 'cancelled'; turn.answer = 'Доступ к папке закрыт.'; }
            this.running.get(turn.id)?.controller.abort();
          }
          this.save(owner);
          peer.ready = true;
          socket.send(JSON.stringify({ type: 'accepted', id }));
          this.drain(owner, device);
        } else if (peer.ready && msg.type === 'forget') {
          this.revoke(owner, id);
        } else if (peer.ready && msg.type === 'result' && typeof msg.id === 'string') {
          peer.pending.get(msg.id)?.finish(msg.error ? fault(String(msg.error).slice(0, 2048), 409) : undefined, msg.value);
        } else if (peer.ready && msg.type === 'relay' && typeof msg.data === 'string') {
          peer.streams.get(msg.id)?.(msg.data);
        } else throw Error();
      } catch {
        socket.close(4002, 'invalid device message');
      }
    });
  }

  private disconnect(id: string, peer: Peer) {
    if (this.peers.get(id) !== peer) return;
    this.peers.delete(id);
    for (const pending of peer.pending.values()) pending.finish(failedLink());
    for (const run of this.running.values()) {
      if (run.device === id) run.controller.abort(failedLink());
    }
  }

  request(owner: number, id: string, root: string, operation: DeviceOperation, signal?: AbortSignal) {
    if (!supported.has(operation.op)) throw fault('Операция недоступна.');
    const device = this.find(owner, id);
    return this.dispatch(device, root, operation, signal);
  }

  private async dispatch(device: Device, root: string, operation: DeviceOperation, signal?: AbortSignal, turn?: string) {
    if (!device.roots.some((item) => item.id === root)) throw fault('Папка не подключена.', 404);
    const peer = this.peers.get(device.id);
    if (!peer?.ready || peer.socket.readyState !== 1) throw failedLink();
    if (peer.pending.size >= 24 || peer.socket.bufferedAmount > 8_000_000) throw fault('Устройство занято.', 429);
    if (signal?.aborted) throw failedLink();
    const id = randomUUID();
    return new Promise<unknown>((resolve, reject) => {
      const finish = (error?: Error, value?: unknown) => {
        if (!peer.pending.delete(id)) return;
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        if (error) reject(error);
        else resolve(value);
      };
      const cancel = () => {
        if (peer.socket.readyState === 1) peer.socket.send(JSON.stringify({ type: 'cancel', id }));
        finish(fault('Операция прервана. Перед повтором проверьте результат на Mac.', 409));
      };
      const timer = setTimeout(cancel, operation.op === 'run' ? 660_000 : 125_000);
      peer.pending.set(id, { finish });
      signal?.addEventListener('abort', cancel, { once: true });
      peer.socket.send(JSON.stringify({ type: 'request', id, root, op: operation.op, args: operation.args, turn }), (error) => {
        if (error) finish(failedLink());
      });
    });
  }

  turns(owner: number, id: string, root: string) {
    return this.find(owner, id).turns.filter((turn) => turn.root === root);
  }

  submit(owner: number, id: string, root: string, provider: DeviceTurn['provider'], prompt: string) {
    const device = this.find(owner, id);
    if (!device.roots.some((item) => item.id === root)) throw fault('Папка не подключена.', 404);
    if (device.turns.filter((t) => t.state === 'waiting').length >= 16) throw fault('Очередь заполнена.', 429);
    const turn: DeviceTurn = { id: randomUUID(), root, provider, prompt, created: Date.now(), state: 'waiting', answer: '', steps: [] };
    const previous = device.turns;
    device.turns = [...previous, turn];
    while (device.turns.length > 100 || JSON.stringify(device.turns).length > 700000) {
      const first = device.turns.findIndex((t) => t.state !== 'waiting' && t.state !== 'running');
      if (first < 0) break;
      device.turns.splice(first, 1);
    }
    try { this.save(owner); } catch (error) { device.turns = previous; throw error; }
    this.drain(owner, device);
    return turn;
  }

  cancel(owner: number, id: string, job: string) {
    const turn = this.find(owner, id).turns.find((t) => t.id === job);
    if (!turn) throw fault('Задача не найдена.', 404);
    if (turn.state === 'waiting' || turn.state === 'running') {
      turn.state = 'cancelled';
      this.running.get(job)?.controller.abort();
      this.save(owner);
    }
  }

  activity() {
    return Array.from(this.running.values(), ({ turn }) => ({
      sessionId: turn.id, provider: turn.provider, startedAt: new Date(turn.created).toISOString(),
    }));
  }

  // Serialise provider processes on this small VM. Interactive UI calls (including Stop) remain independent.
  private drain(owner: number, device: Device) {
    const peer = this.peers.get(device.id);
    if (!peer?.ready || this.running.size || !this.devices(owner).includes(device)) return;
    const turn = device.turns.find((t) => t.state === 'waiting');
    if (!turn) return;
    const controller = new AbortController();
    const { signal } = controller;
    const history = device.turns.filter((t) => t.root === turn.root && t.state === 'done')
      .slice(-8).map((t) => 'User: ' + t.prompt + '\n' + t.provider + ': ' + t.answer).join('\n').slice(-18000);
    turn.state = 'running';
    try { this.save(owner); } catch (error) { turn.state = 'waiting'; throw error; }
    this.running.set(turn.id, { device: device.id, turn, controller });
    const timer = setTimeout(() => controller.abort(new Error('Время выполнения задачи истекло.')), 30 * 60_000);
    const run: DeviceRun = {
      signal, turn, history,
      invoke: (operation) => this.dispatch(device, turn.root, operation, signal, turn.id),
      progress: (text) => {
        if (!signal.aborted) turn.steps = [...turn.steps.slice(-39), text.slice(0, 180)];
      },
      relay: (receive) => {
        peer.streams.set(turn.id, receive);
        return (data) => {
          if (signal.aborted || peer.socket.readyState !== 1 || peer.socket.bufferedAmount > 12_000_000) {
            controller.abort(failedLink());
            return;
          }
          peer.socket.send(JSON.stringify({ type: 'relay', id: turn.id, data }));
        };
      },
    };
    void Promise.resolve().then(() => this.execute(run)).then((answer) => {
      signal.throwIfAborted();
      turn.state = 'done';
      turn.answer = answer.slice(0, 24000);
    }).catch((error: unknown) => {
      if (turn.state === 'cancelled') return;
      turn.state = 'failed';
      const reason = signal.reason ?? error;
      turn.answer = reason instanceof Error ? reason.message.slice(0, 1500) : 'Не удалось выполнить задачу.';
    }).finally(() => {
      clearTimeout(timer);
      peer.streams.delete(turn.id);
      if (peer.socket.readyState === 1) peer.socket.send(JSON.stringify({ type: 'end', id: turn.id }));
      this.running.delete(turn.id);
      try {
        this.save(owner);
        const next = [...this.accounts].flatMap(([user, items]) => items.map(item => ({
          user, item, since: item.turns.find(t => t.state === 'waiting')?.created,
        }))).filter(entry => entry.since && this.peers.get(entry.item.id)?.ready)
          .sort((a, b) => Number(a.since) - Number(b.since))[0];
        if (next) this.drain(next.user, next.item);
      } catch { console.error('Workspace device queue could not be saved'); }
    });
  }
}
