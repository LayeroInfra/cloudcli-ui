import { useState } from 'react';
import { GitBranch, RefreshCw } from 'lucide-react';

import type { DevicePanelProps } from '@/shared/types';

/** Git inspection and explicit creation of an isolated working copy for DeviceWorkspace. */
export function DeviceGit({ request, report }: DevicePanelProps) {
  // Multi-repository grants may have no git root of their own.
  const [path, setPath] = useState('');
  // Keep inspection read-only until the user explicitly asks for a worktree.
  const [snapshot, setSnapshot] = useState<{ status: string; diff: string }>();
  // The granted worktree appears as a separate folder after local approval.
  const [notice, setNotice] = useState('');
  const refresh = () => request<{ status: string; diff: string }>('git', { path }).then(setSnapshot).catch(report);
  const create = async () => {
    const name = prompt('Имя рабочей копии, например billing-ui');
    if (!name) return;
    setNotice('Подтвердите создание рабочей копии на Mac.');
    try {
      const result = await request<{ name: string }>('worktree', { path, name });
      setNotice('Папка «' + result.name + '» появится в списке устройств.');
    } catch (error) { setNotice(''); report(error); }
  };
  return <div className="dn-scroll">
    <form className="dn-row" onSubmit={event => { event.preventDefault(); void refresh(); }}>
      <input aria-label="Репозиторий" placeholder="Корень или подпапка" value={path} onChange={e => { setPath(e.target.value); setSnapshot(undefined); }} />
      <button className="dn-primary"><RefreshCw />Статус</button>
    </form>
    {snapshot && <><pre>{snapshot.status}</pre><pre>{snapshot.diff || 'Нет отслеживаемых изменений'}</pre></>}
    <button onClick={() => void create()}><GitBranch />Создать worktree</button>
    <p>{notice || 'Создаст отдельную папку от HEAD. Текущие правки останутся в общей копии.'}</p>
  </div>;
}
