import { once } from 'node:events';
import { createServer, type Socket } from 'node:net';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { callDeviceTool, deviceTools } from '@/modules/workspace-devices/device-tools.js';
import type { DeviceRun } from '@/shared/types.js';

async function answer(run: DeviceRun, line: string) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const envelope = { id, jsonrpc: '2.0' };
  switch (method) {
    case 'initialize':
      return { ...envelope, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} },
        serverInfo: { name: 'workspace', version: '1' } } };
    case 'tools/list':
      return { ...envelope, result: { tools: deviceTools } };
    case 'tools/call': {
      try {
        const { text, image } = await callDeviceTool(run, params.name, params.arguments ?? {});
        return { ...envelope, result: { content: [{ type: 'text', text },
          ...(image ? [{ type: 'image', data: image, mimeType: 'image/jpeg' }] : [])] } };
      } catch (error) {
        return { ...envelope, result: { isError: true, content: [{ type: 'text', text: String(error) }] } };
      }
    }
    case 'ping': return { ...envelope, result: {} };
    default: return { ...envelope, error: { code: -32601, message: 'Method not supported' } };
  }
}

/** Connects the Claude and Antigravity adapters to the active turn without opening another network listener. */
export async function openMcpBridge(run: DeviceRun, cwd: string) {
  const socketPath = path.join(cwd, 'tools.sock');
  const clients = new Set<Socket>();
  const server = createServer((client) => {
    clients.add(client);
    client.on('close', () => clients.delete(client));
    client.on('error', () => client.destroy());
    createInterface({ input: client }).on('line', (line) => {
      if (line.length > 1000000) { client.destroy(); return; }
      void answer(run, line).then(result => {
        if (result && !client.destroyed) client.write(JSON.stringify(result) + '\n');
      }).catch(() => client.destroy());
    });
  });
  server.listen(socketPath);
  await once(server, 'listening');
  const source = import.meta.url.endsWith('.ts');
  const entry = fileURLToPath(new URL(source ? './device-mcp.ts' : './device-mcp.js', import.meta.url));
  return {
    config: { command: process.execPath, args: [...(source ? ['--import', import.meta.resolve('tsx')] : []), entry, socketPath] },
    close: () => { for (const client of clients) client.destroy(); server.close(); },
  };
}
