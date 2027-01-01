import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { grant, Project } from './project.mjs';
import { Processes } from './processes.mjs';
import { Device } from './device.mjs';
import { SharedBrowser } from './browser.mjs';

function fixture(t, mode = 'native') {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-project-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const root = fs.realpathSync(fs.mkdtempSync(path.join(folder, 'repo-')));
  const config = grant(root, mode);
  return { root, folder, config, project: new Project(config) };
}

test('project boundaries, conflicts, search, hidden files and stale grants', async t => {
  const { project, root, folder } = fixture(t);
  const external = path.join(folder, 'outside');
  fs.writeFileSync(external, 'private');
  fs.symlinkSync(external, root + '/linked');
  fs.linkSync(external, root + '/alias');
  for (const file of ['/etc/passwd', '../outside', 'linked', 'alias', '.git/config', '.env']) {
    assert.throws(() => project.read(file));
    assert.throws(() => project.write({ path: file, content: 'bad', revision: null }));
  }
  assert.equal(fs.readFileSync(external, 'utf8'), 'private');
  const { revision } = project.write({ path: 'a.ts', content: 'line 1\nhello', revision: null });
  assert.equal(project.read('a.ts').revision, revision);
  project.edit({ path: 'a.ts', old_string: 'hello', new_string: 'Hello $&' });
  assert.throws(() => project.write({ path: 'a.ts', content: 'x', revision }), /изменился/);
  const result = await project.search('.', 'Hello', new AbortController().signal);
  assert.deepEqual(result.matches, [{ file: 'a.ts', line: 2, text: 'Hello $&' }]);
  fs.renameSync(root, root + '-old');
  fs.mkdirSync(root);
  assert.throws(() => project.list('.'), /изменилась/);
});

test('native approval, command output, PTY, stopped process and cancellation', async t => {
  const { project, folder } = fixture(t);
  const processes = new Processes(project, async (_g, command) => command !== 'denied', folder);
  t.after(() => processes.dispose());
  const s = new AbortController();
  await assert.rejects(processes.launch('run', { command: 'denied' }, s.signal), /не подтверждён/);
  const ran = await processes.launch('run', { command: 'echo PASS' }, s.signal);
  assert.equal(ran.output.trim(), 'PASS');
  const item = await processes.launch('start', { port: 43555, command: 'sleep 100' }, s.signal);
  assert.equal(item.exit, null);
  const stopped = await processes.service('stop', item, s.signal);
  assert.notEqual(stopped.exit, null);
  const { id } = await processes.terminal({ action: 'open' }, s.signal);
  await processes.terminal({ action: 'input', id, input: 'echo test-$((7*9))\r' }, s.signal);
  for (let n = 0; n < 30; n++) {
    await new Promise(r => setTimeout(r, 100));
    const reply = await processes.terminal({ action: 'poll', id }, s.signal);
    if (reply.output.includes('test-63')) break;
  }
  assert.match(processes.term.output, /test-63/);
  await processes.terminal({ action: 'close', id }, s.signal);
  const pending = processes.launch('run', { command: 'sleep 120' }, s.signal);
  setTimeout(() => s.abort(), 150);
  assert.notEqual((await pending).exit, 0);
});

test('a repeated write is refused across Companion restarts and no results are journalled', async t => {
  const { config, folder, root } = fixture(t);
  const replies = [];
  const opts = { url: 'https://localhost', token: 'test', folder, roots: [config] };
  const msg = { id: randomUUID(), root: config.id, op: 'write', args: { path: 'new', content: 'sensitive body', revision: null } };
  for (let i = 0; i < 2; i++) {
    const d = new Device(opts);
    d.send = v => { if (v.type === 'result') replies.push(v); };
    await d.handle(msg, undefined);
    await d.close();
  }
  assert.ok(replies[0].value.revision);
  assert.match(replies[1].error, /Повтор/);
  assert.equal(fs.readFileSync(root + '/new', 'utf8'), msg.args.content);
  assert.ok(!fs.readFileSync(folder + '/operations.json', 'utf8').includes('sensitive'));
});

test('Docker runs as non-root with only the project mount and no device token', { skip: !process.env.DEVICE_E2E }, async t => {
  const { project, folder, root } = fixture(t, 'docker');
  const processes = new Processes(project, () => { throw Error('native fallback'); }, folder);
  t.after(() => processes.dispose());
  const ran = await processes.launch('run', { command: 'test "$(id -u)" != 0 && test ! -f /var/run/docker.sock && test ! -f ../device.json && echo ok > docker-result' }, new AbortController().signal);
  assert.equal(ran.exit, 0, ran.output);
  assert.equal(fs.readFileSync(root + '/docker-result', 'utf8').trim(), 'ok');
});

test('one visible tab, manual takeover during pending click, private mode, resume', { skip: !process.env.DEVICE_E2E }, async t => {
  const { folder } = fixture(t);
  const browser = new SharedBrowser(folder, { headless: true });
  const server = createServer((_q, res) => { res.setHeader('content-type', 'text/html'); res.end('<button onclick="this.textContent=42">One</button>'); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await browser.close(); server.close(); });
  const signal = new AbortController().signal;
  const act = (action, other = {}, turn = 'turn1') => browser.act({ action, ...other }, turn, signal);
  const page = await act('open', { url: 'http://127.0.0.1:' + server.address().port });
  assert.equal(page.body, 'One');
  assert.equal((await act('click', { selector: 'button' })).body, '42');
  assert.ok((await act('screenshot')).image);
  const pending = act('click', { selector: '#later' });
  await browser.page.click('button');
  await browser.page.evaluate(() => { document.querySelector('button').id = 'later'; });
  await assert.rejects(pending, /Управление/);
  assert.equal(browser.status().control, 'user');
  await assert.rejects(act('inspect'), /пользователя/);
  await act('pause', {}, null);
  await assert.rejects(act('screenshot'), /Приватный/);
  assert.equal(browser.status().url, '');
  await act('resume', {}, null);
  assert.equal((await act('inspect')).body, '42');
});

test('scoped folders pin the inode, narrow the Docker mount and respect global browser privacy', async t => {
  const { root, folder, config } = fixture(t, 'docker');
  const device = new Device({ url: 'https://localhost', folder, roots: [config], approve: async () => false });
  t.after(() => device.close());
  fs.mkdirSync(root + '/frontend');
  fs.mkdirSync(root + '/core');
  fs.symlinkSync(root + '/core', root + '/linked');
  const key = randomUUID();
  const scope = args => device.execute(device.roots.get(config.id),
    { root: config.id, op: 'scope', args: { key, directory: 'frontend', ...args } }, new AbortController().signal);
  const { inode } = await scope({ check: true });
  await assert.rejects(scope({ check: true, directory: 'linked' }));
  await assert.rejects(scope({ inode, op: 'list', args: { path: '../core' } }));
  assert.deepEqual((await scope({ inode, op: 'list', args: {} })).entries, []);
  const entry = device.scopes.get(key);
  assert.equal(entry.project.root, root + '/frontend');
  device.pauseBrowsers();
  assert.equal(entry.browser.control, 'private');
  assert.equal(device.roots.get(config.id).browser.control, 'private');
  fs.renameSync(root + '/frontend', root + '/old');
  fs.mkdirSync(root + '/frontend');
  await assert.rejects(scope({ inode, op: 'list', args: {} }), /изменилась/);
  await device.remove(config.id);
  assert.equal(device.scopes.size, 0);
});
