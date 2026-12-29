import type { DeviceRun } from '@/shared/types.js';

function tool(op: string, description: string, required = '', optional = '') {
  const fields = (required + ' ' + optional).trim().split(/ +/).filter(Boolean);
  return {
    name: 'mac_' + op, description,
    inputSchema: {
      type: 'object',
      properties: Object.fromEntries(fields.map((key) => [key, {
        type: ['port', 'width', 'height'].includes(key) ? 'integer' : 'string',
      }])),
      required: required.split(' ').filter(Boolean),
      additionalProperties: false,
    },
  };
}

/** Shared by the provider bridge and Codex dynamic tools. No terminal control, local grants or privacy switches. */
export const deviceTools = [
  tool('list', 'List a project directory. Paths are relative to the selected Mac project.', '', 'path'),
  tool('read', 'Read a UTF-8 project file and get its revision.', 'path'),
  tool('edit', 'Replace one exact unique fragment in a project file.', 'path old_string new_string'),
  tool('write', 'Create a new file, or replace it with a revision from mac_read. Never overwrite concurrent edits.', 'path content', 'revision'),
  tool('search', 'Search project text files for literal text.', 'query', 'path'),
  tool('git', 'Read git status and HEAD diff in a project repository.', '', 'path'),
  tool('run', 'Run a finite command on the selected Mac. Use mac_start for long-lived processes.', 'command', 'path'),
  tool('start', 'Start a dev server on the Mac. Bind to 0.0.0.0 inside Docker and 127.0.0.1 in native mode. Use a free port, then inspect logs.', 'command port', 'path'),
  tool('services', 'List processes, exit codes and ports. Only processes started by this project are accessible.'),
  tool('logs', 'Get recent service output.', 'id'),
  tool('stop', 'Stop a service started in this project.', 'id'),
  tool('restart', 'Restart a service started in this project.', 'id'),
  tool('browser', 'Shared Chrome tab on Mac. action: open (url), inspect, screenshot, click (selector), fill (selector,value), element (selector) or viewport (width,height). CSS selectors. Respect takeover, stop on private or user control. Never enter credentials.', 'action', 'url selector value width height'),
];

/** Runs validated tools for the MCP socket and Codex app-server adapters. */
export async function callDeviceTool(run: DeviceRun, name: string, args: Record<string, unknown>) {
  const tool = deviceTools.find((t) => t.name === name);
  if (!tool || !args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Неизвестный инструмент.');
  const op = name.slice(4);
  const input = { ...args };
  if (op === 'write') input.revision ??= null;
  if (op === 'browser' && !['open', 'inspect', 'click', 'fill', 'element', 'screenshot', 'viewport'].includes(String(input.action))) {
    throw new Error('Доступ к вкладке меняет только пользователь.');
  }
  run.signal.throwIfAborted();
  run.progress(name + ' ' + String(input.path ?? input.action ?? ''));
  const result = await run.invoke({ op, args: input });
  const { image, ...rest } = result as Record<string, unknown>;
  return { text: JSON.stringify(rest).slice(0, 100000), image: typeof image === 'string' ? image : undefined };
}
