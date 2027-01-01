import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import pty from 'node-pty';
import { text } from './project.mjs';

const exec = promisify(execFile);
const packageDir = path.dirname(fileURLToPath(import.meta.url));
const image = 'layero/workspace-node:0.166.0';
const pathEnv = [path.dirname(process.execPath), '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':');
const docker = fs.existsSync('/usr/local/bin/docker') ? '/usr/local/bin/docker' : 'docker';
const environment = { PATH: pathEnv, HOME: process.env.HOME, LANG: 'en_US.UTF-8', TERM: 'xterm-256color' };
let preparing;

async function ensureImage() {
  if (!preparing) {
    preparing = (async () => {
      await exec(docker, ['info', '--format', '{{.OSType}}'], { env: environment, timeout: 6000 })
        .catch(() => { throw Error('Запустите Docker Desktop на Mac. Команда не выполнялась.'); });
      try { await exec(docker, ['image', 'inspect', image], { env: environment }); }
      catch { throw Error('В меню Companion «Этот Mac» выберите «Подготовить Docker».'); }
    })();
  }
  try { await preparing; } finally { preparing = null; }
}

export function prepareImage() {
  return exec(docker, ['build', '--platform', 'linux/amd64', '-t', image, packageDir],
    { timeout: 900000, env: environment, maxBuffer: 8 * 1024 * 1024 });
}

function terminate(processGroup) {
  try { process.kill(-processGroup, 'SIGTERM'); } catch { return; }
  setTimeout(() => { try { process.kill(-processGroup, 'SIGKILL'); } catch { /* finished */ } }, 1800).unref();
}

function stopContainer(name) {
  if (name) void exec(docker, ['stop', '-t', '2', name], { env: environment, timeout: 8000 }).catch(() => undefined);
}

export class Processes {
  constructor(project, approve, dataDir) {
    this.project = project;
    this.approve = approve;
    this.dataDir = dataDir;
    this.items = new Map();
    this.streams = new Map();
    this.disposed = false;
  }

  async spec(kind, args, signal) {
    const { grant, root } = this.project;
    const cwd = this.project.resolve(args.path);
    if (!fs.statSync(cwd).isDirectory()) throw Error('Укажите рабочую папку.');
    const command = kind === 'codex' || kind === 'terminal' ? '' : text(args.command, 16000);
    if (kind === 'start' && (!Number.isInteger(args.port) || args.port < 1024 || args.port > 65535)) {
      throw Error('Нужен порт сервиса от 1024 до 65535.');
    }
    const shellArgs = kind === 'terminal' ? ['-i'] : ['-c', command];
    const codexArgs = ['exec-server', '--listen', 'stdio'];
    if (grant.mode === 'native') {
      const label = kind === 'codex' ? 'Codex · доступ к рабочей копии и выполнение команд на время задачи'
        : kind === 'terminal' ? 'Интерактивная оболочка с правами вашего пользователя' : command;
      if (!await this.approve(grant, label, signal)) throw Error('Запуск на Mac не подтверждён.');
      signal.throwIfAborted();
      const home = path.join(this.dataDir, 'runtime', grant.id);
      fs.mkdirSync(home, { recursive: true, mode: 0o700 });
      const env = { ...environment, HOME: home, CODEX_HOME: home, ZDOTDIR: home };
      return { cwd, env, file: kind === 'codex' ? path.join(packageDir, 'node_modules/.bin/codex') : '/bin/bash',
        argv: kind === 'codex' ? codexArgs : ['--noprofile', '--norc', ...shellArgs], working: cwd };
    }
    if (grant.mode !== 'docker') throw Error('Выберите режим исполнения.');
    await ensureImage();
    signal.throwIfAborted();
    const name = 'workspace-' + randomUUID();
    const working = path.posix.join('/workspace', path.relative(root, cwd));
    const argv = ['run', '--rm', '--init', '--name', name, '--platform', 'linux/amd64',
      '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=384', '--user=node',
      '--mount', 'type=bind,source=' + root + ',target=/workspace', '-w', working, '-e', 'HOME=/home/node',
      '-e', 'CODEX_HOME=/home/node/.codex', '-e', 'GIT_CONFIG_COUNT=1', '-e', 'GIT_CONFIG_KEY_0=safe.directory',
      '-e', 'GIT_CONFIG_VALUE_0=/workspace'];
    if (kind === 'start') argv.push('-p', '127.0.0.1:' + args.port + ':' + args.port, '-e', 'HOST=0.0.0.0');
    if (kind === 'terminal') argv.push('-it');
    if (kind === 'codex') argv.push('-i');
    argv.push(image, ...(kind === 'codex' ? ['/opt/workspace/node_modules/.bin/codex', ...codexArgs] : ['/bin/bash', ...shellArgs]));
    return { file: docker, name, cwd, working, env: environment, argv };
  }

  async launch(kind, args, signal) {
    if (!text(args.command, 16000).trim()) throw Error('Укажите команду.');
    if (this.items.size >= 24) {
      for (const [id, item] of this.items) if (item.exit !== null) { this.items.delete(id); break; }
      if (this.items.size >= 24) throw Error('Слишком много процессов. Остановите ненужные.');
    }
    const spec = await this.spec(kind, args, signal);
    this.project.resolve(args.path);
    signal.throwIfAborted();
    if (this.disposed) throw Error('Папка отключена.');
    const child = spawn(spec.file, spec.argv, { cwd: spec.cwd, env: spec.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const id = randomUUID();
    const item = { id, kind, args, started: Date.now(), output: '', exit: null, stop: () => {
      if (item.exit !== null) return;
      stopContainer(spec.name);
      if (child.pid) terminate(child.pid);
    } };
    this.items.set(id, item);
    const append = (data) => { item.output = (item.output + data).slice(-96000); };
    child.stdout.setEncoding('utf8').on('data', append);
    child.stderr.setEncoding('utf8').on('data', append);
    child.once('error', (err) => append(err.message));
    const timer = kind === 'run' ? setTimeout(() => { append('\nКоманда остановлена через 10 минут.'); item.stop(); }, 600000) : null;
    signal.addEventListener('abort', item.stop, { once: true });
    item.finished = new Promise((resolve) => child.once('close', (code) => {
      if (timer) clearTimeout(timer);
      signal.removeEventListener('abort', item.stop);
      item.exit = code ?? 130;
      resolve();
    }));
    if (kind === 'run') await item.finished;
    else {
      await Promise.race([item.finished, new Promise(resolve => setTimeout(resolve, 350))]);
      signal.removeEventListener('abort', item.stop);
    }
    return this.summary(item, true);
  }

  summary(item, logs = false) {
    return { id: item.id, kind: item.kind, command: item.args.command, port: item.args.port,
      started: item.started, exit: item.exit, ...(logs && { output: item.output }) };
  }

  async service(op, args, signal) {
    if (op === 'run' || op === 'start') return this.launch(op, args, signal);
    if (op === 'services') return [...this.items.values()].map(item => this.summary(item));
    const item = this.items.get(args.id);
    if (!item) throw Error('Процесс не найден.');
    if (op === 'logs') return this.summary(item, true);
    if (op !== 'stop' && op !== 'restart') throw Error('Неизвестная команда.');
    item.stop();
    await item.finished;
    if (op === 'restart') return this.launch(item.kind, item.args, signal);
    return this.summary(item);
  }

  async terminal(args, signal) {
    if (args.sessionId) {
      if (!/^[a-f0-9-]{36}$/.test(args.sessionId)) throw Error('Неверная сессия.');
      this.shells ??= new Map();
      for (const [key, child] of this.shells) if (child.term?.closed) this.shells.delete(key);
      if (!this.shells.has(args.sessionId)) {
        if (this.shells.size >= 12 || this.disposed || args.action !== 'open') throw Error('Закройте неиспользуемые терминалы.');
        this.shells.set(args.sessionId, new Processes(this.project, this.approve, this.dataDir));
      }
      const child = this.shells.get(args.sessionId);
      try { return await child.terminal({ ...args, sessionId: undefined }, signal); }
      finally { if (!child.term && !child.opening) this.shells.delete(args.sessionId); }
    }
    const size = (n, initial) => Number.isInteger(n) ? Math.min(300, Math.max(10, n)) : initial;
    const cols = size(args.cols, 90), rows = size(args.rows, 24);
    if (args.action === 'open' && (!this.term || this.term.closed)) {
      if (this.opening) throw Error('Терминал открывается.');
      this.opening = true;
      try {
        const spec = await this.spec('terminal', args, signal);
        signal.throwIfAborted();
        if (this.disposed) throw Error('Папка отключена.');
        this.project.resolve(args.path);
        const shell = pty.spawn(spec.file, spec.argv, { cwd: spec.cwd, env: spec.env, name: 'xterm-256color', cols, rows });
        const term = this.term = { shell, id: randomUUID(), total: 0, output: '', closed: false, name: spec.name };
        shell.onData(data => { term.output = (term.output + data).slice(-100000); term.total += data.length; });
        shell.onExit(() => { term.closed = true; });
      } finally { this.opening = false; }
    }
    const term = this.term;
    if (!term || (args.action !== 'open' && args.id !== term.id)) throw Error('Откройте терминал заново.');
    if (args.action === 'close') this.closeTerminal();
    if (!term.closed && args.action === 'input') term.shell.write(text(args.input, 64000));
    if (!term.closed && args.action === 'resize') term.shell.resize(cols, rows);
    const offset = Number.isSafeInteger(args.offset) ? args.offset : 0;
    return { id: term.id, closed: term.closed, offset: term.total, output: term.output.slice(Math.max(0, term.output.length - term.total + offset)) };
  }

  closeTerminal() {
    if (!this.term || this.term.closed) return;
    this.term.closed = true;
    stopContainer(this.term.name);
    this.term.shell.kill();
  }

  async openRelay(id, send, signal) {
    if (!id || this.streams.has(id)) throw Error('Повторный запуск Codex.');
    const spec = await this.spec('codex', {}, signal);
    signal.throwIfAborted();
    if (this.disposed) throw Error('Папка отключена.');
    this.project.resolve();
    const child = spawn(spec.file, spec.argv, { cwd: spec.cwd, env: spec.env, detached: true, stdio: 'pipe' });
    this.streams.set(id, { child, name: spec.name });
    child.stderr.resume();
    child.stdin.on('error', () => child.kill());
    child.once('error', () => this.streams.delete(id));
    child.once('close', () => {
      if (this.streams.delete(id)) send({ type: 'relay', id, data: '' });
    });
    createInterface({ input: child.stdout }).on('line', data => send({ type: 'relay', id, data }));
    return { cwd: spec.working, mode: this.project.grant.mode };
  }

  relay(id, data) {
    const stream = this.streams.get(id);
    if (!stream || !data || data.includes('\n') || data.length > 7000000 || stream.child.stdin.writableLength > 12000000) {
      this.end(id);
      return;
    }
    stream.child.stdin.write(data + '\n');
  }

  end(id) {
    const stream = this.streams.get(id);
    if (!stream) return;
    this.streams.delete(id);
    stream.child.stdin.end();
    if (stream.child.pid) terminate(stream.child.pid);
    stopContainer(stream.name);
  }

  dispose() {
    this.disposed = true;
    for (const child of this.shells?.values() ?? []) child.dispose();
    this.closeTerminal();
    for (const item of this.items.values()) item.stop();
    for (const id of this.streams.keys()) this.end(id);
  }
}
