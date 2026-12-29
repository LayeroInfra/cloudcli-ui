import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, Play, RotateCw, Square } from 'lucide-react';

import type { DevicePanelProps } from '@/shared/types';

type Service = { id: string; kind: string; command: string; port?: number; started: number; exit: number | null };
type Journal = { journal: [string, { time: number; status: string; op: string }][] };
type Props = DevicePanelProps & { open: (url: string) => void; mode: 'docker' | 'native' };

/** Service list and recent command output for a single folder on DeviceWorkspace. */
export function DeviceServices({ request, report, open, mode }: Props) {
  // A journal lookup is manual because it matters mainly after a lost connection.
  const [journal, setJournal] = useState<Journal>();
  // Keep the launch form intact while the user checks logs.
  const [command, setCommand] = useState('');
  // Select a free port inside this Mac's network namespace.
  const [port, setPort] = useState('5174');
  // Projects may contain several apps with separate working directories.
  const [path, setPath] = useState('');
  // Item ids distinguish successive launches on the same port.
  const [items, setItems] = useState<Service[]>([]);
  // Poll logs only for the expanded row.
  const [expanded, setExpanded] = useState('');
  // Bound log tail, supplied by Companion.
  const [logs, setLogs] = useState('');
  // A native command may wait for a local permission prompt.
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => {
    const services = await request<Service[]>('services');
    setItems(services.reverse());
    if (expanded && services.some(s => s.id === expanded)) {
      setLogs((await request<{ output: string }>('logs', { id: expanded })).output);
    }
  }, [expanded, request]);
  useEffect(() => {
    const first = setTimeout(() => void refresh().catch(report), 0);
    const timer = setInterval(() => { if (!document.hidden) void refresh().catch(report); }, 3000);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, [refresh, report]);
  const action = async (op: string, args: Record<string, unknown>) => {
    setBusy(true);
    try {
      const item = await request<Service>(op, args);
      setExpanded(item.id); setLogs('');
      await refresh();
    } catch (error) { report(error); } finally { setBusy(false); }
  };
  return <div className="dn-scroll">
    <form onSubmit={e => { e.preventDefault(); void action('start', { command, path, port: Number(port) }); }}>
      <input required aria-label="Команда запуска" value={command} onChange={e => setCommand(e.target.value)} placeholder="npm run dev -- --port 5174" />
      <div className="dn-row">
        <input aria-label="Рабочая папка" placeholder="Подпапка" value={path} onChange={e => setPath(e.target.value)} />
        <input required aria-label="Порт" className="max-w-24" type="number" min="1024" max="65535" value={port} onChange={e => setPort(e.target.value)} />
        <button className="dn-primary" disabled={busy || !command.trim()}><Play />Запустить</button>
      </div>
      <p>{mode === 'docker' ? 'В Docker слушайте 0.0.0.0. Порт публикуется только на localhost Mac.' : 'Укажите 127.0.0.1 и подтвердите запуск на Mac.'}</p>
    </form>
    <details onToggle={event => {
      if (event.currentTarget.open) void request<Journal>('status').then(setJournal).catch(report);
    }}>
      <summary>Последние операции на Mac</summary>
      {journal?.journal.map(([id, step]) => <div key={id} className="dn-row">
        <time>{new Date(step.time).toLocaleTimeString('ru')}</time>
        <code>{step.op}</code>
        <small>{step.status === 'finished' ? 'Ответ получен' : 'Проверьте результат'}</small>
      </div>)}
      {journal && !journal.journal.length && <small>Операций пока нет</small>}
    </details>
    {!items.length && <p>Здесь появятся запущенные сервисы и команды агента.</p>}
    {items.map(item => <section key={item.id} className="dn-service">
      <code>{item.command}</code>
      <div className="dn-row flex-wrap">
        {item.port && item.exit === null && <button onClick={() => open('http://127.0.0.1:' + item.port)}><ExternalLink />:{item.port}</button>}
        <small>{item.exit === null ? 'Работает' : 'Код ' + item.exit}</small>
        <button onClick={() => { setLogs(''); setExpanded(expanded === item.id ? '' : item.id); }} aria-pressed={expanded === item.id}>Лог</button>
        {item.exit === null && <button title="Остановить" disabled={busy} onClick={() => void action('stop', { id: item.id })}><Square /></button>}
        {item.kind === 'start' && <button title="Перезапустить" disabled={busy} onClick={() => void action('restart', { id: item.id })}><RotateCw /></button>}
      </div>
      {expanded === item.id && <pre>{logs || 'Пока нет вывода'}</pre>}
    </section>)}
  </div>;
}
