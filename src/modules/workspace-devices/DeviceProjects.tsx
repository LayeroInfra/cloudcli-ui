import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Folder, FolderPlus, Laptop, Menu, MessageSquare, MoreHorizontal, Plus } from 'lucide-react';
import { useNavigate, useParams } from 'react-router-dom';

import { Project } from '@/modules/workspace-devices/DeviceWorkspace';
import { api } from '@/shared/api';
import { IS_PLATFORM } from '@/shared/utils';
import type { DeviceNode, WorkspaceDevice } from '@/shared/types';

const changed = () => window.dispatchEvent(new Event('devices:changed'));
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

function useDevices() {
  // Retain the last tree while the gateway reconnects.
  const [devices, setDevices] = useState<WorkspaceDevice[]>();
  // Errors are scoped to this surface.
  const [error, setError] = useState('');
  const report = useCallback((e: unknown) => setError(message(e)), []);
  useEffect(() => {
    if (IS_PLATFORM) return;
    let seq = 0;
    const refresh = () => {
      const current = ++seq;
      void api.devices.list().then(data => { if (seq === current) setDevices(data); }).catch(report);
    };
    refresh();
    const timer = setInterval(() => { if (!document.hidden) refresh(); }, 6000);
    window.addEventListener('devices:changed', refresh);
    return () => { seq++; window.removeEventListener('devices:changed', refresh); clearInterval(timer); };
  }, [report]);
  return { devices, error, report };
}

function useOpenSession() {
  const navigate = useNavigate();
  return (id: string) => {
    if (document.querySelector('[data-unsaved-device]') && !confirm('Закрыть несохранённый файл?')) return;
    changed();
    navigate('/session/mac-' + id);
  };
}

/** Device and folder selection inside the ordinary project creation dialog. */
export function DeviceProjectForm({ selected, select, close }: {
  selected: string; select: (id: string) => void; close: () => void;
}) {
  const { devices, error, report } = useDevices();
  const open = useOpenSession();
  const device = devices?.find(d => d.id === selected && !d.revoked);
  // Bind the selection to a grant, even when the visible name changes.
  const [root, setRoot] = useState('');
  // Relative path below the grant.
  const [directory, setDirectory] = useState('');
  // Editable default derived from the chosen folder.
  const [name, setName] = useState('');
  // Only directories returned by Companion may be selected.
  const [folders, setFolders] = useState<string[]>();
  // Prevent a duplicate submit while the Mac checks the folder.
  const [busy, setBusy] = useState(false);
  const grant = device?.roots.find(r => r.id === root);
  const existing = device?.tree?.find(n => n.kind === 'project' && n.root === root && n.directory === directory);
  const session = existing && device?.tree?.find(n => n.kind === 'session' && n.root === existing.id);
  useEffect(() => {
    if (!device?.online || !grant?.id) return;
    const controller = new AbortController();
    void api.devices.bind(selected, root)<{ entries: { name: string; dir: boolean }[] }>('list',
      { path: directory || '.' }, controller.signal).then(result => {
      if (!controller.signal.aborted) setFolders(result.entries.filter(e => e.dir).map(e => e.name));
    }).catch(e => { if (!controller.signal.aborted) report(e); });
    return () => controller.abort();
  }, [selected, root, directory, grant?.id, device?.online, report]);
  function choose(id: string, path: string) {
    setRoot(id); setDirectory(path); setFolders(undefined); report('');
    setName(path.split('/').pop() || device?.roots.find(r => r.id === id)?.name || '');
  }
  async function create() {
    setBusy(true);
    try {
      const result = await api.devices.organize(selected, { kind: 'project', root, directory, name, duplicate: !!existing });
      close(); open(result.id);
    } catch (e) { report(e); } finally { setBusy(false); }
  }
  if (IS_PLATFORM) return null;
  return <section className="dn-workspace space-y-3 px-6 py-4">
    <label className="flex items-center gap-3">Устройство
      <select aria-label="Устройство" className="flex-1" value={selected} disabled={busy} onChange={event => {
        select(event.target.value); localStorage.setItem('project.device', event.target.value); choose('', '');
      }}>
        <option value="">Сервер Workspace</option>
        {selected && !device && <option value={selected}>Устройство недоступно</option>}
        {devices?.filter(d => !d.revoked).map(d => <option key={d.id} value={d.id}>{d.name} · {d.online ? 'В сети' : 'Не в сети'}</option>)}
      </select>
    </label>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {selected && <fieldset disabled={busy} className="space-y-3">
      <div className="flex flex-wrap gap-1">
        {device?.roots.map(r => <button key={r.id} aria-pressed={root === r.id} onClick={() => choose(r.id, '')}>
          <Folder />{r.name} · {r.mode === 'docker' ? 'Docker' : 'macOS'}</button>)}
      </div>
      {grant && <>
        <div className="dn-row">
          <button onClick={() => choose(root, '')}>{grant.name}</button>
          <span className="truncate">/{directory}</span>
          {directory && <button className="ml-auto" onClick={() => choose(root, directory.split('/').slice(0, -1).join('/'))}>На уровень выше</button>}
        </div>
        <div className="grid max-h-48 overflow-auto rounded-lg border p-1">
          {folders?.map(dir => <button key={dir} style={{ justifyContent: 'start' }}
            onClick={() => choose(root, [directory, dir].filter(Boolean).join('/'))}><Folder />{dir}</button>)}
          {!folders?.length && <small className="p-2">{folders ? 'Нет подпапок' : 'Ожидаем устройство…'}</small>}
        </div>
        <label className="block">Название проекта<input value={name} maxLength={120} onChange={e => setName(e.target.value)} /></label>
        {grant.mode === 'native' && <p>Программы запускаются с правами пользователя Mac.</p>}
        <div className="flex flex-wrap justify-end gap-2">
          {session && <button onClick={() => { close(); open(session.id); }}>Открыть «{existing?.name}»</button>}
          <button className="dn-primary" disabled={!device?.online || !folders || !name.trim()} onClick={() => void create()}>
            {existing ? 'Создать отдельный проект' : 'Создать проект'}</button>
        </div>
      </>}
      {!device?.online && <p>Для создания проекта подключите Mac.</p>}
      <small>Нужна другая папка? Подключите её через меню «Этот Mac» в Companion.</small>
      {document.documentElement.dataset.workspaceCompanion === '1' && <button data-device-add><FolderPlus />Подключить папку</button>}
    </fieldset>}
  </section>;
}

/** Nested project folders and child sessions share the main sidebar. */
export function DeviceTree({ filter }: { filter: string }) {
  const { devices, error, report } = useDevices();
  const { sessionId } = useParams();
  const open = useOpenSession();
  // Collapse state is independent of which session is open.
  const [fold, setFold] = useState<Record<string, boolean>>({});
  // Show one inline action menu at a time.
  const [menu, setMenu] = useState('');
  // Inline rename works in Companion without native prompt support.
  const [name, setName] = useState('');
  const search = filter.trim().toLowerCase();
  return <div className="dn-project-tree px-1 text-sm">
    {error && !error.includes("404") && <button className="text-destructive" onClick={() => report('')}>{error} ×</button>}
    {devices?.filter(d => !d.revoked).map(device => {
      const tree = device.tree ?? [];
      const children = (id: string) => tree.filter(n => n.parent === id);
      function matches(n: DeviceNode): boolean {
        return !search || n.name.toLowerCase().includes(search) || children(n.id).some(matches);
      }
      async function change(input: Record<string, unknown>, draft?: string) {
        try {
          const result = await api.devices.organize(device.id, input);
          if (input.parent) setFold(old => ({ ...old, [String(input.parent)]: false }));
          setMenu(''); report(''); changed();
          if (input.kind === 'session') {
            if (draft) sessionStorage.setItem('draft.' + result.id, draft);
            open(result.id);
          }
          if (input.kind === 'folder') { setName('Новая папка'); setMenu(result.id); }
        } catch (e) { report(e); }
      }
      function row(n: DeviceNode, depth: number): React.ReactNode {
        const session = n.kind === 'session';
        const project = n.kind === 'project';
        const nested = children(n.id);
        const closed = fold[n.id] && !search;
        const Arrow = closed ? ChevronRight : ChevronDown;
        const toggle = () => setFold(old => ({ ...old, [n.id]: !closed }));
        const active = sessionId === 'mac-' + n.id;
        const Icon = project ? Laptop : session ? MessageSquare : Folder;
        const inBranch = (target: DeviceNode): boolean => target.id === n.id || tree.some(p => p.id === target.parent && inBranch(p));
        return <div key={n.id} data-device-node={n.kind} style={{ paddingLeft: depth > 0 && depth < 7 ? 12 : 0 }}>
          <div className={'flex min-h-9 items-center rounded-md hover:bg-accent ' + (active ? 'bg-accent' : '')}>
            <button disabled={!nested.length} className="w-4 shrink-0" aria-label="Свернуть или раскрыть" aria-expanded={!closed} onClick={toggle}>
              {!!nested.length && <Arrow size={14} />}</button>
            <button className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left" aria-current={active ? 'page' : undefined}
              onClick={() => session ? open(n.id) : toggle()} title={n.name}>
              <Icon size={15} className="shrink-0" /><span className="truncate">{n.name}
                {project && <small className="block truncate text-muted-foreground">{device.name} · {device.online ? 'В сети' : 'Не в сети'}</small>}
                {session && n.provider && <small className="block text-muted-foreground">{n.provider}{n.state === 'running' ? ' · Работает' : n.state ? ' · В очереди' : ''}</small>}
              </span>
            </button>
            <button className="p-1" title={session ? 'Дочерняя сессия' : 'Новая сессия'}
              onClick={() => void change({ parent: n.id, kind: 'session', name: 'Новая сессия' })}><Plus size={16} /></button>
            <button className="p-1" title="Действия" onClick={() => { setName(n.name); setMenu(menu === n.id ? '' : n.id); }}><MoreHorizontal size={16} /></button>
          </div>
          {menu === n.id && <div className="grid gap-2 rounded-lg border p-2 text-xs">
            <form className="flex gap-1" onSubmit={e => { e.preventDefault(); void change({ action: 'rename', id: n.id, name }); }}>
              <input aria-label="Название" className="min-w-0 flex-1 rounded border bg-background p-1" value={name} maxLength={120} onChange={e => setName(e.target.value)} />
              <button disabled={!name.trim()}>Сохранить</button>
            </form>
            {session && <button onClick={async () => {
              try {
                const turns = await api.devices.turns(device.id, n.root, n.id);
                const last = turns.filter(t => t.state === 'done').at(-1);
                const draft = last ? ('Контекст из «' + n.name + '»\n' + last.prompt + '\n' + last.answer).slice(0, 12000) : '';
                await change({ parent: n.id, kind: 'session', name: 'Новая сессия' }, draft);
              } catch (e) { report(e); }
            }}>Продолжить с другим агентом</button>}
            {!session && <button onClick={() => void change({ parent: n.id, kind: 'folder', name: 'Новая папка' })}>Новая папка</button>}
            {!project && <select className="w-full bg-background" value="" aria-label="Переместить" onChange={e => void change({ action: 'move', id: n.id, parent: e.target.value })}>
              <option value="" disabled>Переместить в…</option>
              {tree.filter(t => (t.id === n.root || t.root === n.root) && (session || t.kind !== 'session') && t.id !== n.parent && !inBranch(t))
                .map(t => <option key={t.id} value={t.id}>{t.kind === 'session' ? '↳ ' : ''}{t.name}</option>)}
            </select>}
            {n.kind === 'folder' && !nested.length && <button onClick={() => void change({ action: 'remove', id: n.id })}>Удалить пустую папку</button>}
          </div>}
          {!closed && nested.map(child => row(child, depth + 1))}
        </div>;
      }
      return children('').filter(matches).map(n => row(n, 0));
    })}
  </div>;
}

/** Route content for a single device conversation. No VM project path is synthesized. */
export function DeviceSession({ id, menu }: { id: string; menu?: () => void }) {
  const { devices, error, report } = useDevices();
  const device = devices?.find(d => d.tree?.some(n => n.id === id && n.kind === 'session'));
  const session = device?.tree?.find(n => n.id === id);
  const project = device?.tree?.find(n => n.id === session?.root);
  const grant = device?.roots.find(r => r.id === project?.root);
  useEffect(() => {
    if (session && project) document.title = session.name + ' · ' + project.name;
  }, [session, project]);
  if (!device || !session || !project) return <div className="m-auto">{error || (devices ? 'Сессия недоступна' : 'Загружаем сессию…')} <a href="/">К проектам</a></div>;
  return <main className="dn-workspace flex min-h-0 flex-1 flex-col">
    <header className="dn-row dn-top pwa-header-safe">
      {menu && <button aria-label="Проекты" onClick={menu}><Menu /></button>}
      <strong className="truncate">{project.name} / {session.name}</strong>
      <a className="ml-auto min-w-0" href="/devices" title={[grant?.name, project.directory, grant?.mode].filter(Boolean).join(' / ')}>
        <Laptop /><span className="truncate">{device.name}</span> · {!grant ? 'Нет доступа' : device.online ? 'В сети' : 'Не в сети'}</a>
    </header>
    {error && <button role="alert" className="dn-error" onClick={() => report('')}>{error} ×</button>}
    <Project device={device} folder={{ id: project.id, name: project.name, mode: grant?.mode ?? 'docker' }}
      session={session} unavailable={!grant} report={report} />
  </main>;
}
