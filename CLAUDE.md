@AGENTS.md

# Layero Workspace

Этот репозиторий — CloudUI (обёртка над Claude Code) для Layero Workspace.
Полный флоу разработки — [`docs/workspace-development.md`](docs/workspace-development.md):
что где запущено, где видно правку, проверки, выкатка, превью, Companion.
Куда класть код и что не используется — [`docs/workspace-code-map.md`](docs/workspace-code-map.md)
(репозиторий — hard fork CloudCLI UI, upstream не подтягиваем). Порядок работ —
[`docs/workspace-roadmap.md`](docs/workspace-roadmap.md): сейчас фаза A, автономная
разработка; упёрся в человека — допиши это в её таблицу.
Если меняешь этот флоу, поправь документ в том же коммите.

Обязательное для агента:

- **Рабочая копия** — `/srv/Layero/cloud-cli` (общая). Задача — своя ветка
  `feat/…`/`fix/…` от `main`, лучше в своём worktree; в `main` — только через
  PR с зелёным `workspace/checks`. `/srv/Layero/frontend` — панель Layero,
  другой репозиторий.
- **Коммить и пушь по ходу работы**, файлы — поимённо: чекаут общий.
- **Не запускай на VM** `npm run build`, `typecheck`, `test:client`, `vite`,
  `tsc`, `vitest` — VM мала (3.8 ГБ + zram), проверки идут через Woodpecker.
- **Проверки:** `workspace-trigger-build --title "<2–6 слов о том, что
  проверяешь>" [--ref <ветка>] --wait`, один раз — полный набор на коммите;
  `--wait` ждёт конца и печатает сводку и строки падений (или позже
  `workspace-run-wait <номер>`). Пока работаешь — `--quick` (lint, typecheck и
  тесты изменённого, ~минута); перед PR — полный прогон, он и есть допуск; `--then-stage` — заодно поднять
  ветку на стенд и получить снимки (путь печатает `--wait`). Долгий прогон запускай фоном и жди его
  завершения, а не опрашивай. Owner — только из `WORKSPACE_OWNER`: сервер
  кладёт его в каждую сессию и терминал; `--owner` запрещён. Нет его в
  окружении (сессия старше выкатки A1) — попроси человека нажать Builds → Run
  checks. Долго `pending` — Mac, скорее всего, выключен: сообщи и остановись.
- **Проверяется коммит, а не файлы.** Mac берёт коммит с VM (push не нужен),
  незакоммиченное не проверяется: сверь `commit=` в логе. Новые тесты
  подхватываются сами; сломанный не твоей правкой — в
  `ci/checks-quarantine.txt` с причиной.
- **Стенд:** `workspace-trigger-stage [--ref <ветка>] [--reset] --wait` — ветка
  рядом с продом (свои данные, подставной Claude) и e2e против неё; открыть
  `:9443/__stage/on`, назад `/__stage/off`. Миграции — на стенде с
  `--data prod-copy`, не на проде.
- **Сам, без вопросов:** ветки и worktree, коммиты и push своих веток,
  проверки, стенд, `infra/vm/install.sh` без `--restart` (из worktree можно —
  сервисы остаются на общей копии; но правки выкатки прода —
  `workspace-promote-release`, `workspace-trigger-deploy` — ставь только из
  `main`: из ветки они меняют выкатку до слияния), PR. **С человеком:** слияние в `main`,
  выкатка, перезапуск сервисов, всё, что рвёт чужие сессии.
- **Swift (Companion)** компилируется только на Mac; на VM — пиши код,
  shell-скрипты проверяй `bash -n`.
- **Выкатка** (`workspace-trigger-deploy`, только зелёный коммит `main`) — только
  по явной команде человека. Она ждёт, пока агенты закончат ходы (кроме
  твоего — он оборвётся), и закрывает терминалы; перезапуск
  `frontend-cloudcli` руками рвёт всё. Правки клиента и сервера
  видны в Companion и на `:9443` лишь после выкатки.
- **Браузер и файлы — внутри Companion:** не предлагай Cursor и системный
  браузер. Путь `src/foo.ts:12` или `localhost:5174` в ответе кликабелен.
- **Доступ — общий рабочий стол:** не обещай, что чужие сессии или файлы
  недоступны. Пользователей добавляет оператор (`workspace-add-user`).

### GitHub из сессии Workspace

В репозитории `LayeroInfra/cloudcli-ui` используй `git push origin <ветка>` и
`workspace-github gh pr ...`. Последняя команда получает короткоживущий
токен установки GitHub App. Полный прогон сам публикует `workspace/checks`
с VM. Частичный прогон не выставляет статус допуска к слиянию.

## Go и Playwright на Mac через Woodpecker

В сессии Workspace используй её WORKSPACE_OWNER. Работай с коммитом своей ветки,
укажи её вместо BRANCH. Сборку и тесты Go, скачивание Chromium и проверки
Playwright выполняй на Mac. Не запускай их напрямую на VM.

- Тесты и vet S3-шлюза — `workspace-trigger-make core test-s3gw --ref BRANCH --wait`.
- Сборка S3-шлюза под Linux amd64 — `workspace-trigger-make core go-build --ref BRANCH --wait`.
- Проверка загрузки демопанели в Chromium — `workspace-trigger-make frontend playwright --ref BRANCH --wait`. Путь к снимку на VM напечатан в логе.
- Для интерфейса Workspace — `workspace-trigger-build --ref BRANCH --then-stage --wait` (WebKit).
- Если Mac выключен, сообщи об ожидании. Для новых сценариев добавляй проверки в репозиторий и запускай их через Woodpecker.
