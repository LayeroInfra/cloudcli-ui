import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';

import { WebSocketServer, type WebSocket } from 'ws';

import { providerRpc } from '@/modules/workspace-devices/provider-rpc.js';
import { deviceTools, callDeviceTool } from '@/modules/workspace-devices/device-tools.js';
import type { DeviceRun } from '@/shared/types.js';

/** The device provider runner uses the stock app-server. Relay one authenticated local connection to the Mac stdio transport. */
export async function runCodexDevice(run: DeviceRun, cwd: string, env: NodeJS.ProcessEnv, prompt: string) {
  const credential = randomBytes(32).toString('hex');
  let session: WebSocket | undefined;
  let disconnected = false;
  const wire = run.relay(data => {
    if (!data || !session || session.bufferedAmount > 12000000) {
      disconnected = true;
      session?.terminate();
    } else session.send(data);
  });
  const listener = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: 7000000,
    verifyClient: ({ req }: { req: { headers: { authorization?: string; origin?: string } } }) =>
      !session && !req.headers.origin && req.headers.authorization === 'Bearer ' + credential });
  listener.on('connection', socket => {
    session = socket;
    socket.on('error', () => socket.terminate());
    socket.on('close', () => { disconnected = true; });
    socket.on('message', data => wire(data.toString()));
  });
  let completed = false;
  let answer = '';
  let failure = '';
  const codex = createRequire(import.meta.url).resolve('@openai/codex/bin/codex.js');
  const rpc = providerRpc({
    cwd, signal: run.signal, command: process.execPath, args: [codex, 'app-server'],
    env: { ...env, CODEX_HOME: path.join(os.homedir(), '.local/state/workspace-devices/codex') },
    async event(method, p) {
      if (method === 'item/tool/call') {
        try {
          const result = await callDeviceTool(run, String(p.tool), p.arguments as Record<string, unknown>);
          return { success: true, contentItems: [{ type: 'inputText', text: result.text },
            ...(result.image ? [{ type: 'inputImage', imageUrl: 'data:image/jpeg;base64,' + result.image }] : [])] };
        } catch (error) {
          return { success: false, contentItems: [{ type: 'inputText', text: String(error) }] };
        }
      }
      if (method === 'item/completed') {
        const item = p.item as { type: string; text?: string; status?: string };
        if (item.type === 'agentMessage' && item.text) answer = item.text;
        if (item.type === 'commandExecution') run.progress('Терминал · ' + item.status);
        if (item.type === 'fileChange') run.progress('Файлы · ' + item.status);
      }
      if (method === 'turn/completed') {
        const turn = p.turn as { status: string; error?: { message?: string } };
        if (turn.status !== 'completed') failure = turn.error?.message || 'Codex прервал задачу.';
        completed = true;
      }
    },
  });
  try {
    await once(listener, 'listening');
    const { port } = listener.address() as AddressInfo;
    await rpc.call('initialize', { clientInfo: { name: 'layero_workspace', version: '1' }, capabilities: { experimentalApi: true } });
    rpc.send({ method: 'initialized' });
    const account = await rpc.call('account/read', { refreshToken: false });
    if (!account.account) throw new Error('Войдите в профиль Codex для устройств на VM.');
    run.progress('Подключение Codex к Mac');
    const target = await run.invoke({ op: 'codex', args: {} }) as { cwd: string; mode: string };
    await rpc.call('environment/add', { environmentId: 'mac', execServerUrl: 'ws://127.0.0.1:' + port,
      authBearerToken: credential, connectTimeoutMs: 30000 });
    const result = await rpc.call(run.resume ? 'thread/resume' : 'thread/start', {
      cwd, environments: [{ environmentId: 'mac', cwd: target.cwd }], approvalPolicy: 'never', sandbox: 'workspace-write',
       ... (run.resume ? { threadId: run.resume } : { ephemeral: !run.turn.session, dynamicTools: deviceTools.filter(t => ['mac_browser','mac_start','mac_services','mac_logs','mac_stop','mac_restart'].includes(t.name))
        .map(t => ({ ...t, type: 'function' })) }),
    });
    const threadId = (result.thread as { id: string }).id;
    run.remember?.(threadId);
    await rpc.call('turn/start', {
      threadId, input: [{ type: 'text', text: prompt }],
      ...(target.mode === 'docker' && { sandboxPolicy: { type: 'externalSandbox', networkAccess: 'enabled' } }),
    });
    while (!completed) {
      run.signal.throwIfAborted();
      if (rpc.error) throw rpc.error;
      if (disconnected) throw new Error('Codex потерял связь с исполнителем. Проверьте результат на Mac.');
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    if (failure) throw new Error(failure);
    return answer;
  } finally {
    rpc.close();
    session?.terminate();
    listener.close();
  }
}
