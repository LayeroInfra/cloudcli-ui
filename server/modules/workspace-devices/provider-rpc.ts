import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

type Params = Record<string, unknown>;
type Pending = { resolve: (value: Params) => void; reject: (error: Error) => void };

/** Minimal per-turn JSON-RPC driver shared by the device ACP and Codex adapters. */
export function providerRpc(options: {
  command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv; signal: AbortSignal;
  event: (name: string, params: Params) => Promise<unknown>;
}) {
  options.signal.throwIfAborted();
  const child = spawn(options.command, options.args, {
    cwd: options.cwd, env: options.env, stdio: 'pipe', detached: true,
  });
  const pending = new Map<number, Pending>();
  let seq = 0;
  let ended: Error | undefined;
  function fail(error: Error) {
    if (ended) return;
    ended = error;
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  }
  const close = () => {
    fail(new Error('Процесс агента остановлен.'));
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    try { process.kill(-child.pid, 'SIGTERM'); } catch { return; }
    setTimeout(() => {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already stopped */ }
      }
    }, 2500).unref();
  };
  options.signal.addEventListener('abort', close, { once: true });
  child.on('error', () => fail(new Error('Не найден CLI агента на VM. Проверьте установку.')));
  child.on('close', (code) => {
    options.signal.removeEventListener('abort', close);
    fail(new Error('Процесс агента завершился (' + code + '). Проверьте авторизацию на VM.'));
  });
  child.stderr.resume();
  child.stdin.on('error', () => fail(new Error('Соединение с агентом закрыто.')));
  function send(packet: Params) {
    if (!ended) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...packet }) + '\n');
  }
  createInterface({ input: child.stdout }).on('line', (line) => {
    try {
      const msg = JSON.parse(line);
      if (typeof msg.method === 'string') {
        void options.event(msg.method, msg.params ?? {}).then((result) => {
          if (msg.id !== undefined) send(result === undefined
            ? { id: msg.id, error: { code: -32601, message: 'Unavailable in device mode' } }
            : { id: msg.id, result });
        }).catch(() => {
          if (msg.id !== undefined) send({ id: msg.id, error: { code: -32603, message: 'Tool call failed' } });
        });
        return;
      }
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.error) entry.reject(new Error(String(msg.error.message).slice(0, 600)));
      else entry.resolve(msg.result ?? {});
    } catch { /* Ignore non-protocol banners. */ }
  });
  return {
    close,
    send,
    call(method: string, params: Params) {
      return new Promise<Params>((resolve, reject) => {
        if (ended) { reject(ended); return; }
        const id = ++seq;
        pending.set(id, { resolve, reject });
        send({ id, method, params });
      });
    },
    get error() { return ended; },
  };
}
