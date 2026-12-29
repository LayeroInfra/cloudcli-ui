import { chromium } from 'playwright-core';
import path from 'node:path';
import { text } from './project.mjs';

function address(value) {
  const url = new URL(text(value));
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('Нужен адрес http или https без пароля.');
  return url.href;
}

function safeUrl(value) {
  try {
    const url = new URL(address(value));
    return url.origin + url.pathname;
  } catch { return ''; }
}

// Page callbacks can relinquish control, never grant it. A physical click or
// keystroke takes priority over an outstanding locator wait or navigation.
function watchInput() {
  const take = (event) => {
    if (event.isTrusted) void window.workspaceTakeControl().catch(() => {});
  };
  for (const event of ['pointerdown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(event, take, true);
}

function describe(element) {
  const r = element.getBoundingClientRect();
  const s = getComputedStyle(element);
  return {
    tag: element.tagName.toLowerCase(), id: element.id, classes: String(element.className).slice(0, 200),
    text: element.innerText?.slice(0, 300), box: [r.x, r.y, r.width, r.height].map(Math.round),
    color: s.color, background: s.backgroundColor, font: s.font, margin: s.margin, padding: s.padding,
  };
}

export class SharedBrowser {
  constructor(folder, launchOptions = {}) {
    this.folder = folder;
    this.launchOptions = launchOptions;
    this.control = 'available';
    this.generation = 0;
    this.events = [];
    this.picked = null;
    this.busy = false;
  }

  status() {
    const visible = this.control !== 'private' && this.page && !this.page.isClosed();
    return { open: Boolean(this.context), control: this.control, busy: Boolean(this.owner),
      url: visible ? safeUrl(this.page.url()) : '', picked: visible ? this.picked : null,
      tabs: visible ? this.context.pages().map((p, index) => ({ index, active: p === this.page, url: safeUrl(p.url()) })) : [] };
  }

  take(mode) {
    this.generation++;
    this.owner = undefined;
    this.control = mode;
    this.events = [];
    if (mode !== 'available') this.picked = null;
  }

  async launch() {
    try {
      this.context = await chromium.launchPersistentContext(path.join(this.folder, 'profile'), {
        channel: 'chrome', headless: false, acceptDownloads: false, viewport: null, ...this.launchOptions,
      });
    } catch { throw Error('Не удалось открыть отдельное окно. Установите Google Chrome и проверьте, что профиль свободен.'); }
    const context = this.context;
    context.setDefaultTimeout(5000);
    context.on('close', () => {
      if (context === this.context) { this.context = this.page = undefined; this.take('available'); }
    });
    await context.exposeBinding('workspaceTakeControl', ({ page }) => {
      if (this.control !== 'private') { this.page = page; this.take('user'); }
    });
    await context.addInitScript(watchInput);
    await context.route('**/*', route => {
      const url = route.request().url();
      if (/^(https?|blob|data):/.test(url)) return route.continue();
      return route.abort();
    });
    const observe = page => {
      const log = line => {
        if (this.control !== 'private' && this.page === page) this.events = [...this.events.slice(-29), line.slice(0, 360)];
      };
      page.on('console', m => { if (['error', 'warning'].includes(m.type())) log(m.type() + ' ' + m.text()); });
      page.on('pageerror', e => log('error ' + e.message));
      page.on('response', r => { if (r.status() >= 400) log(r.status() + ' ' + safeUrl(r.url())); });
      page.on('requestfailed', r => log('Сбой ' + safeUrl(r.url())));
      page.on('websocket', ws => ws.on('framereceived', ({ payload }) => {
        if (typeof payload !== 'string' || payload.length > 20000) return;
        try {
          const event = JSON.parse(payload);
          if (event.type === 'update' && Array.isArray(event.updates)) log('HMR ' + event.updates.map(u => u.path).join(', '));
        } catch { /* Other application protocols are private. */ }
      }));
      page.on('framenavigated', frame => {
        if (page === this.page && page.mainFrame() === frame) { this.picked = null; log('Переход ' + safeUrl(frame.url())); }
      });
      page.on('close', () => {
        if (this.page === page) { this.page = context.pages()[0]; this.take(this.control === 'private' ? 'private' : 'user'); }
      });
    };
    context.pages().forEach(observe);
    context.on('page', observe);
    this.page = context.pages()[0] ?? await context.newPage();
  }

  async act(args, turn, signal) {
    const action = text(args.action, 32);
    if (!turn) {
      if (action === 'status') return this.status();
      if (action === 'pause' || action === 'take' || action === 'resume') {
        this.take(action === 'resume' ? 'available' : action === 'pause' || this.control === 'private' ? 'private' : 'user');
        return this.status();
      }
      if (action === 'close') { await this.close(); return this.status(); }
    }
    if (this.control === 'private') throw Error('Приватный режим. Доступ отключён пользователем.');
    if (turn && (this.control === 'user' || (this.owner && this.owner !== turn))) throw Error('Управление у пользователя. Дождитесь явного возврата доступа.');
    if (this.busy) throw Error('Вкладка занята. Повторите после завершения действия.');
    if (!turn && this.owner && !['inspect', 'screenshot'].includes(action)) this.take('user');
    if (turn) this.owner = turn;
    const generation = this.generation;
    const check = () => {
      signal.throwIfAborted();
      if (generation !== this.generation) throw Error('Управление изменилось. Запросите состояние вкладки заново.');
    };
    this.busy = true;
    try {
      if (!this.context) {
        if (action !== 'open') throw Error('Откройте сайт в общей вкладке.');
        await this.launch();
        if (this.closed) { await this.close(); throw Error('Папка отключена.'); }
      }
      check();
      if (action === 'tab') {
        if (turn || !Number.isInteger(args.index)) throw Error('Вкладку выбирает пользователь.');
        const tab = this.context.pages()[args.index];
        if (!tab) throw Error('Вкладка уже закрыта.');
        this.page = tab;
        this.picked = null;
        this.events = [];
      }
      const page = this.page;
      if (!page || page.isClosed()) throw Error('Вкладка закрыта.');
      if (action === 'open') {
        const url = address(args.url);
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
      } else if (['focus', 'tab'].includes(action)) {
        await page.bringToFront();
      } else if (action === 'viewport') {
        const { width, height } = args;
        if (![width, height].every(n => Number.isInteger(n) && n >= 250 && n <= 2560)) throw Error('Размер от 250 до 2560.');
        await page.setViewportSize({ width, height });
      }
      check();
      address(page.url());
      let element;
      if (['click', 'fill', 'element'].includes(action)) {
        const locator = page.locator(text(args.selector, 800));
        await locator.waitFor({ state: 'visible' });
        check();
        // Keep automation events distinguishable from trusted human input.
        if (action === 'click') {
          await locator.evaluate(el => {
            if (el.matches('input[type=file],input[type=password],:disabled')) throw Error('Ручное действие');
            el.scrollIntoView({ block: 'center' });
            el.click();
          }, undefined, { timeout: 500 });
        } else if (action === 'fill') {
          const sensitive = await locator.evaluate(el => el.matches('input[type=password],input[type=file],[autocomplete*="password"],[autocomplete^="cc-"]'));
          if (sensitive) throw Error('Чувствительные поля заполняет пользователь.');
          check();
          await locator.fill(text(args.value, 4000), { timeout: 500 });
        } else element = await locator.evaluate(describe);
      } else if (action === 'pick' && !turn) {
        await page.bringToFront();
        // The click also transfers control to the human. Never submit the element on selection.
        const selection = await page.evaluate(() => new Promise(resolve => {
          const controller = new AbortController();
          const timer = setTimeout(() => { controller.abort(); resolve(null); }, 20000);
          window.addEventListener('click', event => {
            event.stopImmediatePropagation();
            event.preventDefault();
            clearTimeout(timer);
            controller.abort();
            const e = event.target, s = getComputedStyle(e), r = e.getBoundingClientRect();
            resolve({ tag: e.tagName, id: e.id, classes: String(e.className).slice(0, 180), text: e.innerText?.slice(0, 120),
              padding: s.padding, margin: s.margin, color: s.color, width: r.width, height: r.height });
          }, { capture: true, signal: controller.signal });
        }));
        signal.throwIfAborted();
        if (this.control === 'user' && this.page === page) this.picked = selection;
        return this.status();
      }
      let image;
      if (action === 'screenshot') {
        const buffer = await page.screenshot({ type: 'jpeg', quality: 76, scale: 'css', mask: [page.locator('input[type=password],input[autocomplete^="cc-"]')] });
        if (buffer.length > 2600000) throw Error('Снимок слишком большой. Уменьшите окно.');
        image = buffer.toString('base64');
      }
      check();
      const content = await page.evaluate(() => {
        const body = document.body?.innerText ?? '';
        return { title: document.title.slice(0, 200), body: body.slice(0, 12000), width: innerWidth, height: innerHeight,
          controls: Array.from(document.querySelectorAll('button,a,input,select,textarea,[role=button]')).slice(0, 60).map(el =>
            [el.tagName, el.id, el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.innerText].join(' ').slice(0, 110)) };
      });
      check();
      return { ...this.status(), ...content, element, image, events: this.events };
    } finally { this.busy = false; }
  }

  end(id) {
    if (this.owner === id) { this.owner = undefined; this.generation++; }
  }

  async close() {
    const current = this.context;
    this.take('private');
    await current?.close().catch(() => undefined);
    this.context = this.page = undefined;
    this.take('available');
  }
}
