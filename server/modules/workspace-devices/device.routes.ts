import express from 'express';

import type { DeviceService } from '@/modules/workspace-devices/device.service.js';
import { AppError } from '@/shared/utils.js';

function invalid(): never {
  throw new AppError('Некорректный запрос к устройству.', { statusCode: 400, code: 'INVALID_DEVICE_REQUEST' });
}

function owner(request: express.Request) {
  const id = (request as express.Request & { user?: { id?: number } }).user?.id;
  if (!id || !request.headers.authorization?.startsWith('Bearer ')) throw new AppError('Требуется вход.', { statusCode: 401 });
  return id;
}

function field(value: unknown, max = 120) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) invalid();
  return value.trim();
}

/** Mounted by the server behind account authentication. Device credentials never authorize interactive routes. */
export function createDeviceRouter(service: DeviceService) {
  const router = express.Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  router.get('/', (req, res) => { res.json(service.list(owner(req))); });
  router.post('/pair', (req, res) => {
    const user = (req as express.Request & { user?: { username?: string } }).user;
    if (user?.username !== req.body?.owner) throw new AppError('Войдите под тем же именем в Companion и Workspace.', { statusCode: 403 });
    res.status(201).json(service.pair(owner(req), field(req.body?.name, 80)));
  });
  router.delete('/:id', (req, res) => {
    service.revoke(owner(req), req.params.id);
    res.sendStatus(204);
  });
  router.post('/:id/tree', async (req, res, next) => {
    try { res.json(await service.organize(owner(req), req.params.id, req.body ?? {})); }
    catch (error) { next(error); }
  });
  router.get('/:id/turns', (req, res) => {
    res.json(service.turns(owner(req), req.params.id, field(req.query.root), req.query.session === undefined ? undefined : field(req.query.session)));
  });
  router.post('/:id/turns', (req, res) => {
    const { provider, root, prompt } = req.body ?? {};
    if (provider !== 'claude' && provider !== 'codex' && provider !== 'antigravity') invalid();
    res.status(202).json(service.submit(owner(req), req.params.id, field(root), provider, field(prompt, 16000), req.body.session === undefined ? undefined : field(req.body.session)));
  });
  router.delete('/:id/turns/:turn', (req, res) => {
    service.cancel(owner(req), req.params.id, req.params.turn);
    res.sendStatus(204);
  });
  router.post('/:id/request', async (req, res, next) => {
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    try {
      const { root, op, args = {} } = req.body ?? {};
      if (!args || typeof args !== 'object' || Array.isArray(args)) invalid();
      const value = await service.request(owner(req), req.params.id, field(root), { op: field(op), args }, controller.signal);
      res.json(value);
    } catch (error) { next(error); }
  });
  return router;
}
