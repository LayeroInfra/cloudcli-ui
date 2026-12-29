import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, ExternalLink, Hand, Lock, MousePointer2, Play, Smartphone, Monitor } from 'lucide-react';

import type { DevicePanelProps } from '@/shared/types';

type Snapshot = {
  control: 'available' | 'user' | 'private'; busy: boolean; open: boolean; url: string;
  tabs: { index: number; active: boolean; url: string }[];
  image?: string; events?: string[]; picked?: Record<string, unknown> | null; title?: string;
};
type Props = DevicePanelProps & { site: string; consume: () => void; attach?: (value: string) => void };

/** Control of one shared Chromium context. Screens are explicitly requested, never mirrored during a private interval. */
export function DeviceBrowser({ request, report, site, consume, attach }: Props) {
  // Draft URL is separate from the page as the user may be typing during a navigation.
  const [url, setUrl] = useState(site);
  // Only metadata is polled; screenshots stay in this component until the next takeover.
  const [snapshot, setSnapshot] = useState<Snapshot>();
  // A capture or navigation can be interrupted with the privacy controls.
  const [waiting, setWaiting] = useState('');
  const generation = useRef(0);
  const opened = useRef(false);

  const act = useCallback(async (action: string, args: Record<string, unknown> = {}) => {
    const next = ++generation.current;
    setWaiting(action);
    if (['pause', 'take', 'close'].includes(action)) setSnapshot(undefined);
    try {
      let result = await request<Snapshot>('browser', { action, ...args });
      if (generation.current !== next) return;
      setSnapshot(result);
      if (['open', 'tab', 'viewport', 'resume'].includes(action) && result.open) {
        result = await request<Snapshot>('browser', { action: 'screenshot' });
        if (generation.current === next) setSnapshot(result);
      }
    } catch (error) { if (next === generation.current) report(error); }
    finally { if (next === generation.current) setWaiting(''); }
  }, [request, report]);

  useEffect(() => {
    if (site && !opened.current) { opened.current = true; consume(); void act('open', { url: site }); }
  }, [act, site, consume]);
  useEffect(() => {
    let live = true;
    const refresh = async () => {
      if (document.hidden || waiting) return;
      const next = generation.current;
      try {
        const data = await request<Snapshot>('browser', { action: 'status' });
        if (live && next === generation.current) setSnapshot(prev => {
          if (!prev || !data.open || data.control === 'private' || prev.control !== data.control || prev.url !== data.url) return data;
          return { ...prev, ...data };
        });
      } catch (error) { if (live) report(error); }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 2500);
    return () => { live = false; clearInterval(timer); };
  }, [request, report, waiting]);

  const hidden = snapshot?.control === 'private' || waiting === 'pause';
  return <div className="dn-scroll">
    <div className="dn-row flex-wrap">
      <strong>{hidden ? 'Приватный режим' : snapshot?.control === 'user' ? 'Управляете вы' :
        snapshot?.busy ? 'Управляет агент' : 'Общая вкладка Chrome'}</strong>
      {!hidden && <button className="ml-auto" onClick={() => { attach?.(''); void act('pause'); }}><Lock />Скрыть</button>}
      {!hidden && snapshot?.control !== 'user' && <button onClick={() => void act('take')}><Hand />Перехватить</button>}
      {(hidden || snapshot?.control === 'user') && <button className="dn-primary" onClick={() => void act('resume')}><Play />Вернуть доступ</button>}
    </div>
    {hidden ? <p>Агент не получает новых снимков и данных вкладки. Для личных аккаунтов используйте свой браузер.</p> : <>
      <form className="dn-row" onSubmit={event => {
        event.preventDefault();
        const value = url.trim();
        const target = /^https?:\/\//i.test(value) ? value : (/^(localhost|127\.0\.0\.1)(:|\/|$)/.test(value) ? 'http://' : 'https://') + value;
        void act('open', { url: target });
      }}>
        <input aria-label="Адрес сайта" placeholder={snapshot?.url || 'localhost:5174 или адрес сайта'} value={url} onChange={event => setUrl(event.target.value)} />
        <button className="dn-primary" disabled={Boolean(waiting) || !url.trim()}>Открыть</button>
      </form>
      {snapshot?.open ? <>
        {snapshot.tabs.length > 1 && <select className="w-full" aria-label="Вкладка" value={snapshot.tabs.find(t => t.active)?.index}
          onChange={e => void act('tab', { index: Number(e.target.value) })}>
          {snapshot.tabs.map(t => <option key={t.index} value={t.index}>{t.url || 'Вкладка ' + (t.index + 1)}</option>)}
        </select>}
        <div className="dn-row flex-wrap">
          <button onClick={() => void act('screenshot')} disabled={Boolean(waiting)}><Camera />Снимок</button>
          <button title="На передний план" onClick={() => void act('focus')}><ExternalLink />На Mac</button>
          <button title="Выбрать элемент на Mac" onClick={() => void act('pick')}><MousePointer2 />Элемент</button>
          <button title="390 × 844" onClick={() => void act('viewport', { width: 390, height: 844 })}><Smartphone /></button>
          <button title="1280 × 800" onClick={() => void act('viewport', { width: 1280, height: 800 })}><Monitor /></button>
        </div>
        {snapshot.image && <img className="dn-shot" alt="Снимок общей вкладки" src={'data:image/jpeg;base64,' + snapshot.image} />}
        {snapshot.url && <small className="block break-all">{snapshot.url}</small>}
        {snapshot.picked && <><pre>{JSON.stringify(snapshot.picked, null, 2)}</pre>
          <button onClick={() => attach?.(JSON.stringify({ url: snapshot.url, ...snapshot.picked }))}>Прикрепить к задаче</button></>}
        {snapshot.events?.length ? <pre>{snapshot.events.join('\n')}</pre> : null}
        <button onClick={() => void act('close')}>Закрыть Chrome проекта</button>
      </> : <p>Окно откроется на выбранном Mac в отдельном профиле. Действия пользователя перехватывают управление у агента.</p>}
    </>}
    {waiting && <p role="status">{waiting === 'pick' ? 'Нажмите на элемент в Chrome на Mac.' : 'Ожидаем Mac…'}</p>}
  </div>;
}
