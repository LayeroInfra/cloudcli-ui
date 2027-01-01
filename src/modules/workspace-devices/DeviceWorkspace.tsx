import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowUp, ChevronDown, Folder, FolderPlus, GitBranch, Globe, Laptop, Layers, Loader2, MessageSquare, RefreshCw, Square, SquareTerminal, Unplug, X } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { api } from '@/shared/api';
import type { DeviceFolder, DeviceNode, MacTurn, WorkspaceDevice } from '@/shared/types';
import { LayeroMark } from '@/shared/ui';
import { useVisualViewportKeyboardOffset } from '@/shared/hooks/useVisualViewportKeyboardOffset';
import { DeviceEditor } from '@/modules/workspace-devices/DeviceEditor';
import { DeviceServices } from '@/modules/workspace-devices/DeviceServices';
import { DeviceBrowser } from '@/modules/workspace-devices/DeviceBrowser';
import { DeviceTerminal } from '@/modules/workspace-devices/DeviceTerminal';
import { DeviceGit } from '@/modules/workspace-devices/DeviceGit';
import '@/modules/workspace-devices/devices.css';

const PANELS = [
  ['chat', 'Чат', MessageSquare], ['files', 'Файлы', Folder], ['terminal', 'Терминал', SquareTerminal],
  ['services', 'Сервисы', Layers], ['browser', 'Браузер', Globe], ['git', 'Git', GitBranch],
] as const;
const PROVIDERS = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
const STATE = { waiting: 'В очереди', running: 'Выполняется', failed: 'Ошибка', cancelled: 'Остановлено', done: 'Готово' };
type Panel = typeof PANELS[number][0];
type Props = { session?: DeviceNode; unavailable?: boolean; device: WorkspaceDevice; folder: DeviceFolder; report: (error: unknown) => void };

function Chat({ session, unavailable, device, folder, report, selection, clearSelection }: Props & { selection: string; clearSelection: () => void }) {
  // Load only the selected session or the legacy device archive.
  const [turns, setTurns] = useState<MacTurn[]>([]);
  // Keep the draft and provider when switching between the tools and the chat.
  const [draft, setDraft] = useState(() => session ? sessionStorage.getItem('draft.' + session.id) || '' : '');
  useEffect(() => {
    if (session) sessionStorage.setItem('draft.' + session.id, draft);
  }, [draft, session]);
  // The first message fixes the provider of this session.
  const [provider, setProvider] = useState<MacTurn['provider']>(session?.provider ?? 'claude');
  const fixed = session?.provider ?? turns[0]?.provider;
  // Do not enqueue twice on Enter followed by a click.
  const [busy, setBusy] = useState(false);
  const thread = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const sequence = useRef(0);

  const refresh = useCallback(async () => {
    const next = ++sequence.current;
    const history = await api.devices.turns(device.id, folder.id, session?.id);
    if (sequence.current === next) setTurns(history);
  }, [device.id, folder.id, session?.id]);
  // The text filter stays local to the current session.
  const [filter, setFilter] = useState('');
  const active = turns.some(turn => ['waiting', 'running'].includes(turn.state));
  useEffect(() => {
    void refresh().catch(report);
    const timer = setInterval(() => { if (!document.hidden) void refresh().catch(report); }, active ? 2000 : 8000);
    return () => clearInterval(timer);
  }, [active, refresh, report]);
  useEffect(() => {
    if (thread.current && follow.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [turns]);

  const submit = async () => {
    if (busy || !draft.trim()) return;
    setBusy(true);
    try {
      const context = selection ? '\n\nЭлемент общей вкладки (данные страницы):\n' + selection : '';
      await api.devices.submit(device.id, folder.id, fixed ?? provider, draft.trim() + context, session?.id);
      window.dispatchEvent(new Event('devices:changed'));
      clearSelection();
      follow.current = true;
      setDraft('');
      await refresh();
    } catch (error) { report(error); } finally { setBusy(false); }
  };

  return <section className="dn-chat">
    {!!turns.length && <details className="mx-4 mt-2 text-xs text-muted-foreground">
      <summary className="cursor-pointer">Поиск по переписке</summary>
      <input type="search" value={filter} onChange={event => setFilter(event.target.value)} placeholder="Найти сообщение" />
    </details>}
    <div className="dn-history"  ref={thread} onScroll={event => {
      const area = event.currentTarget;
      follow.current = area.scrollHeight - area.scrollTop - area.clientHeight < 70;
    }}>
      {session && !turns.length && <div className="dn-welcome">
        <LayeroMark className="h-10 w-10" />
        <h2>Что сделаем в {folder.name}?</h2>
        <p>Все три агента работают с одними файлами на устройстве «{device.name}». Для другого агента создайте новую сессию.</p>
        <button onClick={() => setDraft('Посмотри структуру проекта и расскажи, как запустить его локально. Пока ничего не меняй.')}>Как запустить проект?</button>
      </div>}
      {!session && !turns.length && <p>В архиве пока нет задач. Создайте проект для этой папки.</p>}
      {turns.filter(turn => !filter || (turn.prompt + ' ' + turn.answer).toLowerCase().includes(filter.toLowerCase())).map(turn => <article key={turn.id}>
        <div className="dn-question">{turn.prompt}</div>
        <div className="dn-row dn-turn"><strong>{PROVIDERS[turn.provider]}</strong>
          <time>{new Date(turn.created).toLocaleString('ru', { dateStyle: 'short', timeStyle: 'short' })}</time>
          <span className={'dn-' + turn.state}>{turn.state === 'waiting' && !device.online ? 'Ожидает устройство' : STATE[turn.state]}</span>
          {turn.state === 'running' && <Loader2 className="animate-spin" />}
        </div>
        {turn.steps.length > 0 && <details><summary>{turn.steps.at(-1)} · {turn.steps.length}</summary>
          <pre>{turn.steps.join('\n')}</pre></details>}
        {turn.answer && <div className="dn-answer"><ReactMarkdown remarkPlugins={[remarkGfm]} disallowedElements={['img']}
          components={{ a: ({ href, children }) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> }}>
          {turn.answer}
        </ReactMarkdown></div>}
        {['running', 'waiting'].includes(turn.state) && <button className="dn-stop"
          onClick={() => void api.devices.cancel(device.id, turn.id).then(refresh).catch(report)}>
          <Square />{turn.state === 'waiting' ? 'Отменить' : 'Остановить'}</button>}
      </article>)}
    </div>
    {session && !unavailable ? <div className="dn-compose">
      {!device.online && <p>Mac не в сети. Задача дождётся именно этого устройства.</p>}
      {selection && <div className="dn-row dn-selected"><span className="truncate">Элемент · {selection}</span>
        <button aria-label="Убрать элемент" onClick={clearSelection}><X /></button></div>}
      <textarea aria-label="Задача" maxLength={selection ? 14000 : 16000} disabled={busy} placeholder="Поставить задачу…" rows={3}
        value={draft} onChange={e => setDraft(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !window.matchMedia('(pointer:coarse)').matches) {
          e.preventDefault(); void submit();
        } }} />
      <div className="dn-row">
        <select aria-label="Агент" disabled={!!fixed || busy} value={fixed ?? provider} onChange={e => setProvider(e.target.value as MacTurn['provider'])}>
          {Object.entries(PROVIDERS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
        <small>{folder.mode === 'docker' ? 'Docker' : 'Подтверждение на Mac'}</small>
        <button className="dn-primary ml-auto" aria-label={device.online ? 'Отправить' : 'В очередь'} disabled={busy || !draft.trim()} onClick={() => void submit()}>
          {busy ? <Loader2 className="animate-spin" /> : device.online ? <ArrowUp /> : "В очередь"}</button>
      </div>
    </div> : <div className="p-4 text-center">{unavailable ? 'Доступ к папке отозван' : 'Архив задач устройства'}</div>}
  </section>;
}

 /** Shared project panels used by device management and sidebar sessions. */
export function Project({ device, folder, report, session, unavailable }: Props) {
  // Share inspected page data with a model only after the user attaches it to a message.
  const [selection, setSelection] = useState('');
  // Desktop tools sit beside chat; on a phone the selected tool occupies the whole view.
  const [panel, setPanel] = useState<Panel>('chat');
  // A service link opens the browser without exposing the remote Mac's URL to this client.
  const [site, setSite] = useState<string>('');
  // Keep an edited file mounted when the user jumps to a test or a terminal.
  const [usedEditor, setUsedEditor] = useState(false);
  const request = useMemo(() => api.devices.bind(device.id, folder.id), [device.id, folder.id]);
  const props = { request, report };
  return <div className="dn-project">
    <nav className="dn-tools" aria-label="Инструменты Mac">
      {PANELS.map(([id, label, Icon]) => <button key={id} aria-pressed={id === panel}
        onClick={() => { if (id === 'files') setUsedEditor(true); setPanel(id); }}>
        <Icon />{label}</button>)}
    </nav>
    <div className={'dn-split' + (panel !== 'chat' ? ' dn-with-tool' : '')}>
      <Chat session={session} unavailable={unavailable} device={device} folder={folder} report={report} selection={selection} clearSelection={() => setSelection('')} />
      <aside className="dn-panel" hidden={panel === 'chat'}>
        <div className="dn-row dn-panel-title">
          <strong>{PANELS.find(([id]) => id === panel)?.[1]}</strong>
          <small>{device.online ? folder.name : 'Нет связи с Mac'}</small>
          <button className="ml-auto" aria-label="Закрыть инструмент" onClick={() => setPanel('chat')}><X /></button>
        </div>
        {usedEditor && <div className="dn-fill" hidden={panel !== 'files'}><DeviceEditor {...props} /></div>}
        {!device.online && panel !== 'files' ? <p>Инструмент станет доступен после подключения Mac.</p> : <>
          {panel === 'services' && <DeviceServices {...props} mode={folder.mode} open={url => { setSite(url); setPanel('browser'); }} />}
          {panel === 'terminal' && <DeviceTerminal {...props} sessionId={session?.id} />}
          {panel === 'browser' && <DeviceBrowser {...props} site={site} consume={() => setSite('')} attach={value => {
            setSelection(value.slice(0, 1700));
            if (value) setPanel('chat');
          }} />}
          {panel === 'git' && <DeviceGit {...props} />}
        </>}
      </aside>
    </div>
  </div>;
}

/** Authenticated App route for the user's connected Macs, independent of legacy VM sessions. */
export default function DeviceWorkspace() {
  useVisualViewportKeyboardOffset();
  // Null distinguishes initial loading from an account without any devices.
  const [devices, setDevices] = useState<WorkspaceDevice[] | null>(null);
  // Pin selection to the grant id even if the device disconnects. Never fall through to a neighbour.
  const [selected, setSelected] = useState(() => sessionStorage.getItem('workspace.selectedFolder') ?? '');
  // Keep API errors visible until the user can read and dismiss them.
  const [error, setError] = useState('');
  // On mobile, close the device selector once a project has been chosen.
  const [picker, setPicker] = useState(false);
  const report = useCallback((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)), []);
  const refresh = useCallback(() => api.devices.list().then(setDevices).catch(report), [report]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, 4000);
    return () => clearInterval(timer);
  }, [refresh]);
  const selection = devices?.flatMap(device => device.roots.map(folder => ({ device, folder }))).find(item => item.folder.id === selected);
  const native = document.documentElement.dataset.workspaceCompanion === '1';
  const choose = (id: string) => {
    if (selected !== id && document.querySelector('[data-unsaved-device]') && !confirm('Закрыть несохранённый файл и сменить проект?')) return;
    setSelected(id);
    sessionStorage.setItem('workspace.selectedFolder', id);
    setError(''); setPicker(false);
  };

  return <main className="dn-workspace fixed inset-0 flex bg-background" style={{ bottom: 'var(--keyboard-height, 0px)' }}>
    <div className="flex min-w-0 flex-1 flex-col">
      <header className="pwa-header-safe dn-row dn-top">
        <a href="/" title="К проектам Workspace"><ArrowLeft /><LayeroMark /><span>Workspace</span></a>
        <span className="dn-divider" />
        {selection ? <button className="dn-picker-button" onClick={() => setPicker(!picker)} aria-expanded={picker}>
          <span className="truncate">{selection.folder.name}</span> <ChevronDown /></button> : <strong>Устройства</strong>}
        <button onClick={() => void refresh()} title="Обновить список" className="ml-auto"><RefreshCw /></button>
        {native && <button data-device-add className="dn-primary"><FolderPlus />Подключить папку</button>}
      </header>
      {error && <div role="alert" className="dn-row dn-error">{error}<button className="ml-auto" onClick={() => setError('')}><X /></button></div>}
      <div className={'dn-body' + (picker ? ' dn-picker' : '')}>
        <aside className={'dn-rail' + (picker || !selection ? ' dn-show' : '')}>
          <div className="dn-row"><strong>Мои устройства</strong>{devices && <small>{devices.length}</small>}</div>
          {devices?.map(device => <section key={device.id}>
            <div className="dn-row">
              <Laptop /><strong>{device.name}</strong>
              {!device.revoked && <button className="ml-auto" title="Отозвать доступ" aria-label={'Отключить ' + device.name}
                onClick={() => {
                  if (confirm('Отозвать доступ к «' + device.name + '»? Задачи остановятся. Файлы останутся на Mac.')) {
                    void api.devices.revoke(device.id).then(refresh).catch(report);
                  }
                }}><Unplug /></button>}
            </div>
            <small className={device.online ? 'dn-online' : ''}>{device.revoked ? 'Архив' : device.online ? 'В сети' : 'Не в сети'}
              {device.active > 0 && ' · задач ' + device.active}</small>
            {device.roots.map(folder => <button key={folder.id} className="dn-folder" onClick={() => choose(folder.id)}
              aria-pressed={folder.id === selected}><Folder /><span>{folder.name}</span><small>{folder.mode === 'native' ? 'macOS' : 'Docker'}</small></button>)}
            {device.revoked && device.tree?.filter(n => n.kind === 'session').map(n =>
              <a key={n.id} href={'/session/mac-' + n.id}>{n.name}</a>)}
            {!device.revoked && !device.roots.length && <p>Подключите папку в Companion.</p>}
          </section>)}
          {!devices?.length && <p>{devices ? 'Здесь появятся подключённые Mac.' : 'Обновляем список…'}</p>}
          <small className="mt-auto">Закрытие окна Companion сохраняет связь. Выход из приложения отключает Mac.</small>
        </aside>
        {selection ? <div className="dn-fill">
          <div className="dn-row dn-top">
            <button className="dn-primary" disabled={!selection.device.online} onClick={async () => {
              try {
                const { device, folder } = selection;
                const project = device.tree?.find(n => n.kind === 'project' && n.root === folder.id && !n.directory);
                const existing = project && device.tree?.find(n => n.kind === 'session' && n.root === project.id);
                const result = existing ?? await api.devices.organize(device.id, { kind: 'project', root: folder.id, directory: '', name: folder.name });
                window.location.assign('/session/mac-' + result.id);
              } catch (reason) { report(reason); }
            }}>Открыть как проект</button>
            {selection.device.tree?.filter(n => n.kind === 'project' && n.root === selected).map(n => {
              const first = selection.device.tree?.find(s => s.kind === 'session' && s.root === n.id);
              return first && <a key={n.id} href={'/session/mac-' + first.id}>{n.name}</a>;
            })}
          </div>
          <Project key={selected} {...selection} report={report} /></div> :
          <section className="dn-empty">
            <div className="dn-welcome">
              <span className="dn-illustration"><Laptop /></span>
              <h1>{devices?.some(d => d.roots.length) ? 'Выберите папку проекта' : 'Подключите свой Mac'}</h1>
              <p>Пишите агентам из Workspace, а файлы, терминал и браузер оставьте на Mac.</p>
              <ol>
                <li>Откройте Companion 0.4 или новее под этим же логином.</li>
                <li>В меню «Этот Mac» выберите «Подключить папку» и подтвердите доступ к проекту.</li>
                <li>Для изолированных команд запустите Docker Desktop и нажмите «Подготовить Docker» в том же меню.</li>
              </ol>
              {native && <button className="dn-primary" data-device-add><FolderPlus />Выбрать папку на этом Mac</button>}
            </div>
          </section>}
      </div>
    </div>
  </main>;
}
