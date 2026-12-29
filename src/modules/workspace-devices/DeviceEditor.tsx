import { useCallback, useEffect, useRef, useState } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { javascript } from '@codemirror/lang-javascript';
import { ArrowUp, File, FilePlus, Folder, RefreshCw, Save, Search } from 'lucide-react';

import type { DevicePanelProps } from '@/shared/types';

type Source = { path: string; content: string; revision: string | null };
type Entry = { name: string; dir: boolean };
type Match = { file: string; text: string; line: number };

const JS = [javascript({ typescript: true, jsx: true })];

/** File browser and revision-aware editor rendered by the active device workspace. */
export function DeviceEditor({ request, report }: DevicePanelProps) {
  // Directory navigation stays relative to the selected grant.
  const [dir, setDir] = useState('');
  // A file can be edited before its first save.
  const [source, setSource] = useState<Source | null>(null);
  // Preserve unsaved text on a version conflict.
  const [draft, setDraft] = useState('');
  // Keep the last listing while refreshing.
  const [listing, setListing] = useState<{ entries: Entry[]; truncated: boolean } | null>(null);
  // Avoid overlapping edit and save requests.
  const [saving, setSaving] = useState(false);
  // Only an explicit submit searches the Mac, never individual keystrokes.
  const [query, setQuery] = useState('');
  // Null indicates directory mode rather than search.
  const [matches, setMatches] = useState<Match[] | null>(null);
  const seq = useRef(0);
  const dirty = source && source.content !== draft;
  const refresh = useCallback(async () => {
    const n = ++seq.current;
    const result = await request<{ entries: Entry[]; truncated: boolean }>('list', { path: dir });
    if (seq.current === n) { setListing(result); setMatches(null); }
  }, [dir, request]);
  useEffect(() => { void refresh().catch(report); }, [refresh, report]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const open = async (path: string) => {
    if (dirty && !confirm('Закрыть несохранённую версию?')) return;
    const file = await request<Source>('read', { path });
    setSource({ ...file, path });
    setDraft(file.content);
  };
  const save = async () => {
    if (!source || saving) return;
    setSaving(true);
    try {
      const result = await request<{ revision: string }>('write', { ...source, content: draft });
      setSource({ ...source, content: draft, revision: result.revision });
      await refresh();
    } finally { setSaving(false); }
  };
  if (source) return <div className="dn-fill" data-unsaved-device={dirty || undefined}>
    <div className="dn-row">
      <button disabled={saving} onClick={() => { if (!dirty || confirm('Закрыть без сохранения?')) setSource(null); }}>←</button>
      <span className="truncate" title={source.path}>{source.path}{dirty && ' •'}</span>
      <button aria-label="Перечитать" disabled={saving} className="ml-auto" onClick={() => void open(source.path).catch(report)}><RefreshCw /></button>
      <button className="dn-primary" disabled={saving || (!dirty && source.revision !== null)} onClick={() => void save().catch(report)}><Save />Сохранить</button>
    </div>
    <div className="dn-code">
      <CodeMirror value={draft} onChange={setDraft} height="100%" readOnly={saving}
        theme={document.documentElement.classList.contains('dark') ? 'dark' : 'light'}
        extensions={/\.[jt]sx?$/.test(source.path) ? JS : []} />
    </div>
  </div>;
  return <div className="dn-scroll">
    <div className="dn-row">
      <button aria-label="Вверх" disabled={!dir} onClick={() => setDir(dir.split('/').slice(0, -1).join('/'))}><ArrowUp /></button>
      <strong className="truncate">{dir || 'Корень проекта'}</strong>
      <button className="ml-auto" aria-label="Обновить файлы" onClick={() => void refresh().catch(report)}><RefreshCw /></button>
      <button title="Новый файл" onClick={() => {
        const name = prompt('Имя нового файла');
        if (name) { setSource({ path: dir ? dir + '/' + name : name, content: '', revision: null }); setDraft(''); }
      }}><FilePlus />Файл</button>
    </div>
    <form className="dn-row" onSubmit={e => {
      e.preventDefault();
      if (!query.trim()) { setMatches(null); return; }
      const n = ++seq.current;
      void request<{ matches: Match[] }>('search', { query, path: dir }).then(v => { if (n === seq.current) setMatches(v.matches); }).catch(report);
    }}>
      <input placeholder="Найти в папке" value={query} onChange={e => { setQuery(e.target.value); if (!e.target.value) setMatches(null); }} />
      <button aria-label="Найти"><Search /></button>
    </form>
    {matches && !matches.length && <p>Совпадений нет.</p>}
    {matches?.map(m => <button key={m.file + ':' + m.line} className="dn-folder" onClick={() => void open(m.file).catch(report)}>
      <span>{m.file}:{m.line} · {m.text}</span></button>)}
    {!matches && listing?.entries.map(item => {
      const full = dir ? dir + '/' + item.name : item.name;
      return <button key={item.name} title={item.name} className="dn-folder" onClick={() => {
        if (item.dir) setDir(full); else void open(full).catch(report);
      }}>{item.dir ? <Folder /> : <File />}<span>{item.name}</span></button>;
    })}
    {!matches && listing?.truncated && <p>Показаны первые 1000 файлов.</p>}
  </div>;
}
