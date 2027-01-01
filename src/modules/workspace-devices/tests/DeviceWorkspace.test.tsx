import assert from 'node:assert/strict';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, test, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import type { MacRequest } from '@/shared/types';

const devices = vi.hoisted(() => ({ list: vi.fn(), turns: vi.fn(), bind: vi.fn(), submit: vi.fn(), cancel: vi.fn() }));
vi.mock('@/shared/api', () => ({ api: { devices } }));
vi.mock('@/modules/workspace-devices/DeviceTerminal', () => ({ DeviceTerminal: () => null }));
const { DeviceWorkspace, DeviceSession } = await import('@/modules/workspace-devices');
const { DeviceBrowser } = await import('@/modules/workspace-devices/DeviceBrowser');

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.clearAllMocks();
});

test('offline tasks keep their owner and folder, provider switch and stop target the selected Mac', async () => {
  devices.list.mockResolvedValue([{ id: 'dev', name: 'Test Mac', online: false, roots: [{ id: 'project', name: 'ui-demo', mode: 'docker' }] }]);
  devices.turns.mockResolvedValue([]);
  devices.list.mockResolvedValue([{ id: 'dev', name: 'Test Mac', online: false, roots: [{ id: 'grant', name: 'ui-demo', mode: 'docker' }],
    tree: [{ id: 'project', root: 'grant', name: 'ui-demo', kind: 'project' }, { id: 'child', root: 'project', kind: 'session' }] }]);
  devices.submit.mockResolvedValue({ id: 'j' });
  devices.cancel.mockResolvedValue(undefined);
  render(<DeviceWorkspace />);
  fireEvent.click(await screen.findByText('ui-demo'));
  await screen.findByText('Архив задач устройства');
  assert.equal(screen.queryByLabelText('Задача'), null);
  cleanup();
  render(<MemoryRouter><DeviceSession id="child" /></MemoryRouter>);
  await screen.findByLabelText('Агент');
  fireEvent.change(screen.getByLabelText('Агент'), { target: { value: 'antigravity' } });
  fireEvent.change(screen.getByLabelText('Задача'), { target: { value: 'test local' } });
  devices.turns.mockResolvedValue([{ id: 'j', prompt: 'test local', provider: 'antigravity', state: 'waiting', steps: [], created: 0 }]);
  fireEvent.click(screen.getByLabelText('В очередь'));
  await screen.findByText('Ожидает устройство');
  assert.deepEqual(devices.submit.mock.calls[0], ['dev', 'project', 'antigravity', 'test local', 'child']);
  fireEvent.click(screen.getByText('Отменить'));
  await waitFor(() => assert.deepEqual(devices.cancel.mock.calls[0], ['dev', 'j']));
});

test('a late screenshot cannot overwrite a privacy switch', async () => {
  let reply: (value: unknown) => void = () => {};
  const request = vi.fn(async (_op: string, args: Record<string, unknown>) => {
    if (args.action === 'screenshot') return new Promise(resolve => { reply = resolve; });
    return { open: true, tabs: [], control: args.action === 'pause' ? 'private' : 'available' };
  });
  render(<DeviceBrowser request={request as MacRequest} report={vi.fn()} site="" consume={vi.fn()} />);
  fireEvent.click(await screen.findByText('Снимок'));
  fireEvent.click(screen.getByText('Скрыть'));
  reply({ image: 'late', tabs: [], open: true, control: 'available' });
  await screen.findByText('Приватный режим');
  assert.equal(screen.queryByRole('img'), null);
});
