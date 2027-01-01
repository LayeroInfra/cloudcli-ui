import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';

import type { DevicePanelProps } from '@/shared/types';

type Frame = { id: string; output: string; offset: number; closed: boolean };

/** Interactive PTY for DeviceWorkspace. The Mac owns the shell until explicit close or grant removal. */
export function DeviceTerminal({ request, report, sessionId }: DevicePanelProps & { sessionId?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const close = useRef<() => void>(() => undefined);
  // A new connection starts only on user action. A lost input is never automatically replayed.
  const [session, setSession] = useState(0);
  // Distinguish the local permission prompt from a connected terminal.
  const [state, setState] = useState<'idle' | 'opening' | 'ready' | 'ended'>('idle');

  useEffect(() => {
    if (!host.current || !session) return;
    const terminal = new Terminal({ fontSize: 13, cursorBlink: true, fontFamily: 'Menlo, monospace', scrollback: 3000 });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host.current);
    const controller = new AbortController();
    const { signal } = controller;
    let id = '';
    let offset = 0;
    let input = '';
    let resize = false;
    let stopped = false;
    let pending = false;
    let timer: ReturnType<typeof setTimeout>;
    const pump = async () => {
      if (pending || signal.aborted) return;
      clearTimeout(timer);
      pending = true;
      const action = !id ? 'open' : stopped ? 'close' : input ? 'input' : resize ? 'resize' : 'poll';
      const data = input.slice(0, 32000);
      if (action === 'input') input = input.slice(data.length);
      if (action === 'resize') resize = false;
      try {
        const frame = await request<Frame>('terminal', { sessionId, action, input: data, id, offset, cols: terminal.cols, rows: terminal.rows }, signal);
        if (signal.aborted) return;
        id = frame.id;
        offset = frame.offset;
        if (frame.output) terminal.write(frame.output);
        if (frame.closed || action === 'close') {
          setState('ended');
          controller.abort();
          return;
        }
        if (action === 'open') { setState('ready'); terminal.focus(); }
        timer = setTimeout(() => void pump(), stopped || input || resize ? 0 : document.hidden ? 1600 : 260);
      } catch (error) {
        if (!signal.aborted) { report(error); setState('ended'); controller.abort(); }
      } finally { pending = false; }
    };
    close.current = () => { stopped = true; void pump(); };
    const observer = new ResizeObserver(() => {
      if (!host.current?.clientWidth || signal.aborted) return;
      fit.fit(); resize = true;
      void pump();
    });
    observer.observe(host.current);
    terminal.onData(chunk => { if (id && !signal.aborted) { input += chunk; void pump(); } });
    fit.fit();
    void pump();
    return () => { controller.abort(); clearTimeout(timer); observer.disconnect(); terminal.dispose(); };
  }, [session, request, report, sessionId]);

  return <div className="dn-fill">
    <div className="dn-row">
      {state === 'ready' ? <button onClick={() => close.current()}>Завершить оболочку</button> :
        <button className="dn-primary" disabled={state === 'opening'} onClick={() => { setState('opening'); setSession(n => n + 1); }}>
          {state === 'opening' ? 'Подключение…' : 'Открыть терминал'}
        </button>}
      <small>{state === 'ended' ? 'Сеанс завершён' : 'Общая оболочка папки'}</small>
    </div>
    <div className="dn-terminal" ref={host} hidden={!session} />
  </div>;
}
