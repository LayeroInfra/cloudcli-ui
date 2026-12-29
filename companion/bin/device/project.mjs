import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const ignored = new Set(['node_modules', 'target', 'dist', '.cache', '.venv', '.next', '__pycache__']);
const excluded = /^(?:\.git|\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|\.env(?:\..*)?|.*\.(?:pem|p12|key))$/i;
const maxBytes = 480 * 1024;
const hash = (content) => createHash('sha256').update(content).digest('hex');

export function text(value, max = 4096) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) throw Error('Некорректное значение.');
  return value;
}

// Register only locally selected project directories. Bind to the actual inode so
// replacing a folder (including by a symlink during sleep) needs a fresh grant.
export function grant(directory, mode, name = path.basename(directory)) {
  const root = fs.realpathSync(directory);
  const info = fs.statSync(root);
  if (!name.trim()) throw Error('Укажите имя папки.');
  if (!info.isDirectory() || root === '/' || root === os.homedir() || os.homedir().startsWith(root + '/')
    || [path.join(os.homedir(), '.config'), path.join(os.homedir(), '.local'), path.join(os.homedir(), 'Library'),
      path.join(os.homedir(), '.codex'), path.join(os.homedir(), '.claude'), path.join(os.homedir(), '.gemini')]
      .some(secret => root === secret || root.startsWith(secret + '/'))
    || root.split('/').some(s => excluded.test(s)) || /[\r\n,]/.test(root)
    || !['native', 'docker'].includes(mode)) throw Error('Выберите отдельную папку проекта.');
  return { id: randomUUID(), root, inode: String(info.ino), name: text(name, 120), mode };
}

export class Project {
  constructor(granted) {
    this.grant = granted;
    this.root = granted.root;
    this.gitLock = Promise.resolve();
  }

  resolve(relative = '.', create = false) {
    const { root, inode } = this.grant;
    if (fs.realpathSync(root) !== root || String(fs.statSync(root).ino) !== inode) throw Error('Папка изменилась. Выберите её в Companion заново.');
    const parts = text(relative).split('/');
    if (path.isAbsolute(relative) || parts.some(p => p === '..' || excluded.test(p))) throw Error('Путь за пределами проекта или закрытый файл.');
    let current = root;
    for (const [i, part] of parts.entries()) {
      if (!part || part === '.') continue;
      current = path.join(current, part);
      const stat = fs.lstatSync(current, { throwIfNoEntry: false });
      if (!stat && create && i === parts.length - 1) break;
      if (!stat || stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))) {
        throw Error('Недоступный путь. Ссылки и специальные файлы не поддерживаются.');
      }
    }
    return current;
  }

  read(relative) {
    const file = this.resolve(relative);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes) throw Error('Выберите текстовый файл до 480 КБ.');
      const buf = Buffer.alloc(maxBytes + 1);
      const size = fs.readSync(fd, buf, 0, buf.length, 0);
      if (size > maxBytes || buf.subarray(0, size).includes(0)) throw Error('Требуется небольшой текстовый файл.');
      const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf.subarray(0, size));
      return { content, revision: hash(content) };
    } finally { fs.closeSync(fd); }
  }

  write({ path: relative, content, revision }) {
    const file = this.resolve(text(relative), true);
    if (Buffer.byteLength(text(content, maxBytes)) > maxBytes) throw Error('Размер файла превышает 480 КБ.');
    const current = fs.lstatSync(file, { throwIfNoEntry: false });
    if (current ? this.read(relative).revision !== revision : revision !== null) {
      throw Error('Файл изменился. Откройте свежую версию и объедините изменения.');
    }
    const tmp = path.join(path.dirname(file), '.workspace-' + randomUUID());
    try {
      fs.writeFileSync(tmp, content, { flag: 'wx', mode: current ? current.mode & 0o777 : 0o644 });
      if (!current) fs.linkSync(tmp, file);
      else {
        if (this.read(relative).revision !== revision) throw Error('Конфликт версий файла.');
        fs.renameSync(tmp, file);
      }
    } finally { fs.rmSync(tmp, { force: true }); }
    return { revision: hash(content) };
  }

  edit({ path: file, old_string: old, new_string: next }) {
    const { content, revision } = this.read(file);
    text(old, maxBytes);
    text(next, maxBytes);
    if (!old || content.indexOf(old) < 0 || content.indexOf(old) !== content.lastIndexOf(old)) {
      throw Error('Фрагмент должен встречаться в файле ровно один раз. Перечитайте файл.');
    }
    return this.write({ path: file, content: content.replace(old, () => next), revision });
  }

  list(relative) {
    const entries = fs.readdirSync(this.resolve(relative), { withFileTypes: true })
      .filter(e => !excluded.test(e.name) && !ignored.has(e.name) && (e.isFile() || e.isDirectory()))
      .map(e => ({ name: e.name, dir: e.isDirectory() }))
      .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    return { entries: entries.slice(0, 1000), truncated: entries.length > 1000 };
  }

  async search(relative = '.', query, signal) {
    if (!text(query, 200)) throw Error('Укажите искомый текст.');
    const queue = [relative], matches = [];
    let scanned = 0;
    while (queue.length && scanned < 3000 && matches.length < 100) {
      signal.throwIfAborted();
      const folder = queue.shift();
      for (const entry of this.list(folder).entries) {
        const file = path.join(folder, entry.name);
        if (entry.dir) { if (queue.length < 1000) queue.push(file); continue; }
        if (++scanned > 3000 || matches.length >= 100) break;
        if (scanned % 20 === 0) { await new Promise(resolve => setImmediate(resolve)); signal.throwIfAborted(); }
        try {
          const content = this.read(file).content;
          if (!content.includes(query)) continue;
          let line = 0;
          for (const row of content.split('\n')) {
            line++;
            if (row.includes(query)) matches.push({ file, line, text: row.slice(0, 300) });
            if (matches.length >= 100) break;
          }
        } catch { /* Skip binary, oversized and protected files. */ }
      }
    }
    return { matches, truncated: scanned >= 3000 || matches.length >= 100 };
  }

  git(args, signal, worktree = false) {
    const perform = async () => {
      const cwd = this.resolve(args.path);
      const options = { cwd, timeout: 30000, maxBuffer: 1024 * 1024, signal,
        env: { PATH: '/usr/bin:/bin', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
          GIT_TERMINAL_PROMPT: '0', GIT_CEILING_DIRECTORIES: path.dirname(this.root) } };
      const git = async (...argv) => (await exec('/usr/bin/git',
        ['--no-pager', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.allow=never', ...argv], options)).stdout;
      const root = (await git('rev-parse', '--show-toplevel')).trim();
      if (root !== this.root && !root.startsWith(this.root + '/')) throw Error('Репозиторий вне выбранного проекта.');
      if (worktree) {
        const name = text(args.name, 64);
        if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]+$/.test(name)) throw Error('Укажите имя из латинских букв, цифр, дефиса и подчёркивания.');
        const directory = path.join(path.dirname(root), path.basename(root) + '-' + name);
        if (fs.existsSync(directory)) throw Error('Папка уже существует.');
        await git('worktree', 'add', '-b', 'workspace/' + name, directory, 'HEAD');
        return grant(directory, this.grant.mode);
      }
      const status = await git('status', '--short', '--branch', '--ignore-submodules=all');
      const diff = await git('diff', '--no-ext-diff', '--no-textconv', '--ignore-submodules=all', 'HEAD', '--', '.', ':(exclude)**/.env*', ':(exclude)**/*.pem', ':(exclude)**/*.key')
        .catch(() => 'Diff недоступен. Проверьте, есть ли первый коммит.');
      return { status: status.slice(0, 32000), diff: diff.slice(0, 100000) };
    };
    const pending = this.gitLock.then(perform);
    this.gitLock = pending.catch(() => undefined);
    return pending;
  }
}
