import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import { SharedBrowser } from './browser.mjs';
import { Processes } from './processes.mjs';
import { Project, grant } from './project.mjs';

export class Device {
  constructor({ url, token, roots, folder, notify, approve, changed, browserOptions, ca }) {
    const gateway = new URL(url);
    if (gateway.protocol !== 'https:' || gateway.username || gateway.password) throw Error('Требуется HTTPS.');
    gateway.protocol = 'wss:';
    this.url = new URL('/ws/node', gateway);
    Object.assign(this, { token, folder, notify, approve, changed, browserOptions, ca });
    this.roots = new Map();
    this.scopes = new Map();
    this.active = new Map();
    this.results = new Map();
    this.attempts = 0;
    this.journalFile = path.join(folder, 'operations.json');
    if (fs.existsSync(this.journalFile)) this.results = new Map(JSON.parse(fs.readFileSync(this.journalFile, 'utf8')));
    for (const root of roots) this.add(root);
  }

  add(item) {
    const project = new Project(item);
    const processes = new Processes(project, this.approve, this.folder);
    const browser = new SharedBrowser(path.join(this.folder, 'browser', item.id), this.browserOptions);
    this.roots.set(item.id, { project, processes, browser });
    this.hello();
  }

  pauseBrowsers() {
    for (const entry of [...this.roots.values(), ...this.scopes.values()]) entry.browser.take('private');
  }

  async remove(id) {
    const item = this.roots.get(id);
    if (!item) return;
    this.roots.delete(id);
    for (const task of this.active.values()) if (task.root === id) task.controller.abort();
    this.hello();
    for (const [key, scoped] of this.scopes) {
      if (scoped.parent !== id) continue;
      this.scopes.delete(key);
      scoped.processes.dispose();
      scoped.browser.closed = true;
      await scoped.browser.close();
    }
    item.browser.closed = true;
    item.processes.dispose();
    await item.browser.close();
  }

  send(message) {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    if (this.socket.bufferedAmount > 12000000) { this.socket.terminate(); return; }
    this.socket.send(JSON.stringify(message));
  }

  hello() {
    if (this.closed) return;
    this.send({ type: 'hello', version: 1, roots: Array.from(this.roots.values(), ({ project }) => {
      const { id, name, mode } = project.grant;
      return { id, name, mode };
    }) });
  }

  start() {
    if (this.closed || this.socket) return;
    this.notify({ state: 'connecting' });
    const socket = this.socket = new WebSocket(this.url, {
      headers: { Authorization: 'Bearer ' + this.token }, maxPayload: 8 * 1024 * 1024,
      perMessageDeflate: false, handshakeTimeout: 12000, ca: this.ca, followRedirects: false,
    });
    let watchdog;
    const alive = () => {
      clearTimeout(watchdog);
      watchdog = setTimeout(() => socket.terminate(), 75000);
    };
    socket.on('open', () => { alive(); this.hello(); });
    socket.on('ping', alive);
    socket.on('message', raw => {
      if (this.closed || this.socket !== socket) return;
      alive();
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'accepted') { this.attempts = 0; this.notify({ state: 'online' }); }
        else if (msg.type === 'request') void this.handle(msg, socket).catch(() => socket.terminate());
        else if (msg.type === 'cancel') this.active.get(msg.id)?.controller.abort();
        else if (msg.type === 'end') {
          for (const entry of [...this.roots.values(), ...this.scopes.values()]) { entry.processes.end(msg.id); entry.browser.end(msg.id); }
        } else if (msg.type === 'relay') {
          for (const { processes } of [...this.roots.values(), ...this.scopes.values()]) if (processes.streams.has(msg.id)) processes.relay(msg.id, msg.data);
        }
      } catch { socket.close(4002, 'invalid message'); }
    });
    socket.on('unexpected-response', (_req, response) => {
      if (response.statusCode === 401 || response.statusCode === 403) this.revoked = true;
      response.resume();
      socket.terminate();
    });
    socket.on('error', () => { /* on close handles backoff without printing credentials */ });
    socket.on('close', (code) => {
      clearTimeout(watchdog);
      this.socket = null;
      if (this.closed) return;
      for (const task of this.active.values()) task.controller.abort();
      for (const entry of [...this.roots.values(), ...this.scopes.values()]) {
        for (const id of entry.processes.streams.keys()) entry.processes.end(id);
        if (entry.browser.owner) entry.browser.end(entry.browser.owner);
      }
      if (code === 4003 || code === 4001 || this.revoked) {
        this.notify({ state: 'revoked' });
        void this.close();
        return;
      }
      this.notify({ state: 'offline' });
      this.retry = setTimeout(() => this.start(), Math.min(30000, 700 * 2 ** Math.min(6, this.attempts++)) + Math.random() * 500);
    });
  }

  journal(id, root, op, status) {
    this.results.set(id, { root, op, status, time: Date.now() });
    if (this.results.size > 200) this.results.delete(this.results.keys().next().value);
    fs.writeFileSync(this.journalFile + '.new', JSON.stringify([...this.results]), { mode: 0o600 });
    fs.renameSync(this.journalFile + '.new', this.journalFile);
  }

  async handle(msg, socket) {
    const { id, root, op, args, turn } = msg;
    if (!/^[a-f0-9-]{36}$/.test(id) || !args || typeof args !== 'object') throw Error('Неверная команда.');
    const reply = (data) => { if (this.socket === socket) this.send({ type: 'result', id, ...data }); };
    const entry = this.roots.get(root);
    if (this.active.size >= 24) return reply({ error: 'Дождитесь завершения активных операций.' });
    if (!entry || this.closed) return reply({ error: 'Доступ к папке закрыт.' });
    if (this.results.has(id) || this.active.has(id)) return reply({ error: 'Повтор отклонён. Проверьте журнал операций.' });
    const controller = new AbortController();
    this.active.set(id, { root, controller });
    const record = ['write', 'edit', 'run', 'start', 'stop', 'restart', 'worktree', 'codex'].includes(op)
      || (op === 'browser' && !['inspect', 'status', 'screenshot'].includes(args.action));
    try {
      if (record) this.journal(id, root, op, 'unknown');
      const value = await this.execute(entry, msg, controller.signal);
      if (record) this.journal(id, root, op, 'finished');
      if (!controller.signal.aborted) reply({ value });
    } catch (err) {
      if (record) this.journal(id, root, op, 'check');
      reply({ error: String(err.message).replaceAll(entry.project.root, '.').slice(0, 2048) });
    } finally { this.active.delete(id); }
  }

  async execute({ project, processes, browser }, { root, op, args, turn }, signal) {
    project.resolve();
    if (op === 'scope') {
      const directory = project.resolve(args.directory);
      const child = grant(directory, project.grant.mode);
      if (directory === project.root || !/^[a-f0-9-]{36}$/.test(args.key)) throw Error('Некорректная подпапка.');
      if (args.check) return { inode: child.inode };
      if (child.inode !== args.inode || args.op === 'scope') throw Error('Папка изменилась. Выберите её заново.');
      let scoped = this.scopes.get(args.key);
      if (!scoped) {
        const sub = new Project({ ...child, id: args.key });
        scoped = { parent: root, project: sub, processes: new Processes(sub, this.approve, this.folder),
          browser: new SharedBrowser(path.join(this.folder, 'browser', args.key), this.browserOptions) };
        this.scopes.set(args.key, scoped);
      }
      if (scoped.parent !== root || scoped.project.root !== directory) throw Error('Доступ закрыт.');
      return this.execute(scoped, { root: args.key, op: args.op, args: args.args, turn }, signal);
    }
    switch (op) {
      case 'list': return project.list(args.path);
      case 'read': return project.read(args.path);
      case 'write': return project.write(args);
      case 'edit': return project.edit(args);
      case 'search': return project.search(args.path, args.query, signal);
      case 'git': return project.git(args, signal);
      case 'worktree': {
        if (turn || this.roots.size >= 32) throw Error('Создать worktree может только владелец.');
        if (!await this.approve(project.grant, 'Создать отдельный worktree ' + args.name, signal)) throw Error('Создание отменено.');
        const added = await project.git(args, signal, true);
        this.changed(added);
        this.add(added);
        return { id: added.id, name: added.name };
      }
      case 'terminal': if (!turn) return processes.terminal(args, signal); break;
      case 'browser': return browser.act(args, turn, signal);
      case 'services': case 'logs': case 'start': case 'stop': case 'restart': case 'run':
        return processes.service(op, args, signal);
      case 'codex': if (turn) return processes.openRelay(turn, packet => this.send(packet), signal); break;
      case 'status': return { browser: browser.status(), journal: [...this.results].filter(([,item]) => item.root === root).slice(-20).reverse() };
    }
    throw Error('Неподдерживаемая операция.');
  }

  async close() {
    this.closed = true;
    clearTimeout(this.retry);
    if (this.socket?.readyState !== WebSocket.CLOSING) this.socket?.terminate();
    for (const task of this.active.values()) task.controller.abort();
    await Promise.all([...this.roots.keys()].map(id => this.remove(id)));
  }
}
