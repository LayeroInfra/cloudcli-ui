import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Device } from './device.mjs';
import { grant } from './project.mjs';
import { prepareImage } from './processes.mjs';

// Private stdin/stdout pipes to the native host. Neither credentials nor folder
// grants are accepted through a loopback server or arbitrary website messages.
process.umask(0o077);
let folder, file, config, device, url, owner;
const approvals = new Map();
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const save = () => {
  fs.writeFileSync(file + '.new', JSON.stringify(config), { mode: 0o600 });
  fs.renameSync(file + '.new', file);
};
const list = () => send({ state: 'folders', name: config.name, roots: config.roots.map(({ id, name, mode }) => ({ id, name, mode })) });
const approve = (item, command, signal) => new Promise(resolve => {
  const id = randomUUID();
  const finish = allowed => {
    if (!approvals.delete(id)) return;
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    resolve(allowed);
  };
  const abort = () => finish(false);
  const timer = setTimeout(abort, 90000);
  approvals.set(id, finish);
  signal.addEventListener('abort', abort, { once: true });
  send({ state: 'approval', id, root: item.root, command });
});
function start() {
  if (!config.token) { send({ state: 'disabled' }); return; }
  device = new Device({ url, folder, ...config, approve, changed: item => { config.roots.push(item); save(); list(); },
    notify: event => {
      if (event.state === 'revoked') { config = { roots: [] }; save(); list(); device = undefined; }
      send(event);
    } });
  device.start();
}
async function control(message) {
  if (message.action === 'init' && !file) {
    const origin = new URL(message.url);
    if (origin.protocol !== 'https:' || origin.origin !== message.url) throw Error('Проверьте адрес Workspace.');
    url = origin.origin;
    owner = message.owner;
    const key = createHash('sha256').update(url + '/' + owner).digest('hex');
    folder = path.join(os.homedir(), '.config/layero-workspace/devices', key);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    file = path.join(folder, 'device.json');
    config = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { roots: [] };
    list();
    start();
  } else if (message.action === 'add' && file) {
    const item = grant(message.path, message.mode);
    if (config.roots.length >= 32) throw Error('Подключено 32 папки. Отключите ненужные.');
    if (config.roots.some(r => r.root === item.root)) throw Error('Эта папка уже подключена.');
    if (!config.token) {
      const response = await fetch(url + '/api/workspace/devices/pair', {
        method: 'POST', headers: { Authorization: 'Bearer ' + message.jwt, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: message.name, owner }), redirect: 'error', signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) throw Error('Не удалось подключить устройство. Проверьте вход в Workspace.');
      const { token } = await response.json();
      if (!/^wd1\./.test(token)) throw Error('Некорректный ответ Workspace.');
      config.token = token;
      config.name = message.name;
    }
    config.roots.push(item);
    save();
    if (device) device.add(item); else start();
    list();
  } else if (message.action === 'remove' && file) {
    config.roots = config.roots.filter(item => item.id !== message.id);
    save();
    await device?.remove(message.id);
    list();
  } else if (message.action === 'pause') {
    for (const entry of device?.roots.values() ?? []) entry.browser.take('private');
  } else if (message.action === 'disconnect') {
    device?.send({ type: 'forget' });
    // Queue the revocation before shutting down the local executor.
    device?.socket?.close(1000, 'disconnected');
    await device?.close();
    device = undefined;
    config = { roots: [] };
    save();
    list();
    send({ state: 'disabled' });
  } else if (message.action === 'prepare') {
    await prepareImage();
    send({ state: 'prepared' });
  }
}
let previous = Promise.resolve();
const lines = createInterface({ input: process.stdin });
lines.on('line', line => {
  const message = JSON.parse(line);
  if (message.action === 'answer') approvals.get(message.id)?.(message.allowed === true);
  else if (message.action === 'prepare') void control(message).catch(() => send({ state: 'error', message: 'Не удалось собрать образ. Проверьте Docker Desktop, интернет и место на диске.' }));
  else previous = previous.then(() => control(message)).catch(error => send({ state: 'error', message: error.message }));
});
async function stop() {
  for (const resolve of approvals.values()) resolve(false);
  const timeout = setTimeout(() => process.exit(0), 5000);
  await device?.close();
  clearTimeout(timeout);
  process.exit(0);
}
lines.on('close', stop);
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
