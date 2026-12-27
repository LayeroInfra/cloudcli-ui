# Разработка в Layero Workspace

Как сейчас устроена работа над CloudUI (этот репозиторий) и над панелью Layero
(`/srv/Layero/frontend`) в рабочем пространстве: что где запущено, где видно
результат, как проверять и выкатывать. Установка VM и Mac описана в
[`infra/README.md`](../infra/README.md), приложение Companion — в
[`companion/README.md`](../companion/README.md), куда класть код и что в
репозитории не используется — в [`workspace-code-map.md`](workspace-code-map.md).

Актуально на 27.11.2026. Если что-то здесь разошлось с системой, поправь
документ в том же коммите, где меняешь поведение.

## Восстановление соединения в Companion 0.3.3

После входа приложение проверяет ответ шлюза каждые четыре секунды.
Если SSH завершился, туннель поднимается снова. Для живого процесса
нужны два подряд сбоя транспорта. Ответы HTTP 4xx/5xx сами по себе
не вызывают перезапуск. При недоступной сети интервал повторов растёт
до 30 секунд. Кнопка «Переподключить» в заголовке окна запускает
новую попытку без ожидания этого интервала. Страница остаётся открытой.
Закрытый терминал и незавершённую отправку команды это не восстанавливает.
События пишутся в `~/.local/state/cloudcli-companion/tunnel.log`.

Режим разрешений сохраняется на Mac раздельно для сервера и логина.
Приоритет у выбора для чата, затем у последнего выбора для провайдера.
Данные WebKit по-прежнему временные. Меню Claude получает список
от SDK для общей учётной записи, обновляет его по запросу раз в пять минут.
Пользовательские модели по-прежнему добавляются отдельно.

## Где что работает

| Что | Где | Адрес |
|---|---|---|
| Рабочая копия CloudUI | VM, `/srv/Layero/cloud-cli`, ветка `dev/cloudui-workspace` | — |
| Релиз CloudUI (то, что видят люди) | VM, `frontend-cloudcli.service`, снимок `~/.local/share/cloudcli-releases/workspace-ui` | `127.0.0.1:3002` |
| Стенд ветки | VM, `workspace-stage.service`, сборка в `~/.local/share/cloudcli-stage/release`, данные в `~/.local/state/workspace-stage/home` | `127.0.0.1:3102`, снаружи — `:9443` с cookie (см. «Стенд») |
| HTTPS-шлюз | VM, `workspace-gateway.service` (Caddy) → `:3002`, со стендовой cookie → `:3102` | `:9443` |
| Companion | Mac, приложение Layero Workspace | UI `https://127.0.0.1:19443`, статус `http://127.0.0.1:19100` |
| Тоннель UI и сборок | Mac → VM, `start-tunnel.sh` | `19443`→`9443`, `19000`→`9000` |
| Тоннель превью | Mac → VM, `start-preview-tunnel.sh`, отдельный SSH | `5174`, `8080`, `25174`, `15173` (см. ниже) |
| CI | VM, Forgejo + Woodpecker server; агенты сборок — на Mac владельца | Woodpecker `127.0.0.1:8000` на VM |
| Клоны для проверок и стенда | Mac, `~/.cache/layero-workspace/{checks,stage}/cloud-cli` (коммит берётся с VM) | — |
| Checkout разработчика | Mac, путь из `~/.config/layero-workspace/identity.json` (из него собирается выкатка) | — |

Модель доступа — общий рабочий стол, не изоляция: разные логины CloudUI, один
OS-пользователь `layerodev`, общие проекты, сессии, терминал, `~/.claude` и
лимиты подписки. Новых людей добавляет только оператор:
`workspace-add-user <name> <pass>` (имя = owner: `a-z0-9_-`, от 3 символов, без
`-` по краям); саморегистрации нет. В Builds каждый видит свои прогоны — это
фильтр API, а не граница безопасности Woodpecker.

## Ресурсы VM

3.8 ГБ RAM, 2 vCPU, 2 ГБ zram (zstd, swappiness 150), earlyoom. Пики по
замерам: сборка клиента ~1.65 ГБ, `typecheck` ~0.95 ГБ, сборка сервера ~0.75 ГБ,
тесты клиента ~0.5 ГБ — рядом с сессиями Claude и dev-серверами это впритык.
Поэтому сборки и проверки CloudUI на VM не запускаются (см. «Проверки»).
`/tmp` — tmpfs в RAM: большие файлы туда не распаковывать.

## Цикл правки CloudUI

Правило одно: **`main` всегда зелёный и годен к выкатке**, а всё, что в него
попадает, проверено на своём коммите.

1. **Ветка на задачу.** `feat/…`, `fix/…` от `main`. Агент работает в своём
   worktree (`git worktree add ../cloud-cli-<задача> -b feat/<задача> origin/main`
   или кнопкой worktree в UI), а не в общей копии: чекаут
   `/srv/Layero/cloud-cli` общий, в нём бывают чужие правки. Коммить поимённо.
2. **Коммить и пушь по ходу работы.** Проверки и стенд берут коммит прямо с VM,
   push для них не нужен, но PR и статус на GitHub — только для запушенного.
3. **Проверки** — `workspace-trigger-build --title "…" [--ref <ветка>]`
   (подробно ниже). Полный набор на чистом коммите; результат — статус
   `workspace/checks` на коммите в GitHub.
4. **Стенд**, если правку нужно увидеть или в ней миграция —
   `workspace-trigger-stage [--ref <ветка>]`, затем `:9443/__stage/on`
   (подробно ниже). Прод и его сессии стенд не трогает.
5. **PR в `main`** (`LayeroInfra/cloudcli-ui`). Сливать — только с зелёным
   `workspace/checks` на последнем коммите ветки.
6. **Выкатка** — `workspace-trigger-deploy` (только по просьбе человека). Едет
   только коммит из `origin/main`, и только зелёный: если у коммита слияния
   нет своего статуса, Mac сначала прогоняет проверки на нём и при красных
   ничего не выкатывает (код `6`). Дальше как раньше: сборка в отдельном
   worktree, `workspace-promote-release` на VM. Коды: `0` выкачено, `3` отказ
   (не из main, старый коммит, другой lockfile, битый stage), `4` smoke не
   прошёл — вернули прошлый, `5` идёт другой деплой, `6` проверки красные,
   `7` агенты заняты.
   **Без обрыва ходов (A7, только по явной команде).** Перед перезапуском VM
   спрашивает живой сервер (`/internal/workspace/activity`, отвечает только
   прямым локальным запросам, не через шлюз) и ждёт, пока ни один агент не
   будет посреди хода: до `--quiet-wait` секунд (по умолчанию 900), иначе код
   `7` и ничего не меняется. Терминалы перезапуск закрывает — их число
   печатается, но не ждётся. Триггер сначала показывает, что идёт сейчас.
   Запущенный из сессии агента, он не ждёт ход самого агента
   (`WORKSPACE_SESSION_ID`) — этот ход закончится перезапуском, `--wait` не
   нужен. `--force-busy` — перезапуск без ожидания, решение человека. Релиз
   старше A7 активность не сообщает: первую выкатку A7 — с `--force-busy`,
   проверив список ходов в выводе триггера. Изменился `package-lock.json` —
   Mac перед выкаткой сам собирает `node_modules` для VM в Docker (см. «Стенд»).
   Обходы для оператора: `WORKSPACE_DEPLOY_ALLOW_BRANCH=1`,
   `WORKSPACE_DEPLOY_SKIP_CHECKS=1`.

**Где видно правку.** В проде (Companion и `:9443` без стендовой cookie) — только
после выкатки: шлюз ведёт на релиз `:3002`. Выкаченный коммит —
`~/.local/share/cloudcli-releases/workspace-ui/SHIPPED_FROM`. До слияния правку
показывает стенд. `cloudui-live.service` (Vite HMR из рабочей копии на unix-сокете
`~/.local/state/cloudcli-live/ui.sock`) запущен, но шлюзом не подключён.

### Проверки

На VM **не запускай** `npm run build`, `typecheck`, `test:client`, `vite`, `tsc`,
`vitest` для CloudUI — только Woodpecker на Mac.

- Запуск: `workspace-trigger-build --title "<что проверяешь>"` — текущая ветка
  и коммит `/srv/Layero/cloud-cli`; `--ref <ветка>` — другая ветка (worktree);
  `--steps lint,typecheck` — только часть шагов (статус в GitHub такой прогон
  не ставит). Кнопка **Run checks** в Builds проверяет текущий коммит копии на VM.
  Owner берётся только из `WORKSPACE_OWNER` сессии; `--owner` запрещён. Сервер
  кладёт в каждую сессию агента (Claude, Codex) и в терминал `WORKSPACE_OWNER`,
  `WORKSPACE_USER` и git-личность пользователя (`GIT_AUTHOR_*`,
  `GIT_COMMITTER_*` из профиля), так что агент запускает прогоны сам, а его
  коммиты подписаны инициатором. В сессиях OpenCode и в сессиях, начатых до
  выкатки этого (A1), их нет — тогда Run checks жмёт человек.
- **Быстрый прогон (A5):** `--quick` — `shell`, `lint`, `typecheck` целиком,
  серверные тесты только изменённых модулей (изменён `server/shared`, вход
  сервера или зависимости — все), клиентские тесты, зависящие от изменённых
  файлов (`vitest --changed`), `swift` и `fake-agent` — если менялись их файлы;
  без `build`. Изменения считаются от merge-base ветки с `origin/main`. Статус в
  GitHub не ставит: допуск в `main` — только полный прогон.
- **Проверить и показать (A10):** `--then-stage` — полный прогон, и если он
  зелёный, тот же коммит в той же задаче встаёт на стенд (сборка, e2e, снимки
  `--shots` из `WORKSPACE_STAGE_SHOTS`, по умолчанию `/`). Стенд один на всех,
  поэтому только по флагу.
- **Результат прогона:** триггер печатает номер (`run #N`); `--wait` у
  `workspace-trigger-build`, `-stage`, `-make` или `workspace-run-wait <N>`
  ждёт конца и печатает сводку шагов и строки падений каждого упавшего шага
  (ошибки oxlint и tsc, `not ok` и `FAIL` тестов). Код выхода: `0` успех, `1`
  упал, `3` таймаут, `4` Woodpecker недоступен. Агент запускает его фоном и
  получает результат по завершении, а не опрашивает.
- **Что проверяется — коммит, не файлы.** Mac забирает коммит с VM по ключу
  companion в свой клон `~/.cache/layero-workspace/checks/cloud-cli`, рабочую
  копию разработчика не трогает. Незакоммиченное не проверяется (триггер
  предупредит). В логе — `workspace-run-checks … ref=<ветка> commit=<sha>`.
- **Шаги** (`companion/bin/lib/workspace-checks-steps.sh`): `swift`
  (`swiftc -typecheck` Companion), `shell` (`bash -n` скриптов), `vm-scripts`
  (тесты Python-помощников VM, `infra/vm/tests`), `lint`,
  `typecheck`, `test-server` (все `server/**/*.test.*`), `test-client` (весь
  vitest), `fake-agent` (контракт подставного Claude), `build`. Все шаги идут
  до конца, в конце — сводка с временем каждого. Новые тесты подхватываются
  сами; новый вид проверки — функция `step_<имя>` в этом файле.
- **Карантин** — `ci/checks-quarantine.txt`: тест, который сломан не твоей
  правкой, — туда, с причиной, номером прогона и датой. Список только
  сокращается: починил — удали строку в том же коммите.
- **Статус в GitHub** `workspace/checks` (`pending` → `success`/`failure`,
  `error` при обрыве) ставится, если на Mac выполнен вход `gh` и коммит уже
  запушен. Защита `main` на GitHub требует этот статус.
- Статус прогона: панель **Builds** (молоток в шапке), API
  `GET /api/workspace/builds[/:number]`; запасные — `workspace-pipeline-ls`,
  экран статуса Companion `:19100`. Лог: `woodpecker-cli pipeline log show
  buildadmin/cloudcli-checks <N>` с `WOODPECKER_SERVER=http://127.0.0.1:8000`
  и токеном из `~/.local/state/woodpecker/user.token`. Цикл перезапусков не крути.
- **Mac выключен** — прогона нет: раннеры только на Mac. Триггер сначала
  спрашивает Woodpecker, был ли агент владельца на связи последние 2 минуты, и
  если нет — отказывает сразу (код `6`, «the Mac of <owner> is offline»);
  `--queue` ставит прогон в очередь до пробуждения Mac. Долго в `pending` —
  сообщи статус и остановись.
- Название прогона: 2–6 слов о том, что проверяешь (`session rename`,
  `builds panel smoke`), на языке задачи; один прогон — одна причина. Без дат,
  номеров, `misc`/`fix`/`wip`, без `test`/`check` в одиночку. «Manual checks»
  ставит кнопка в UI, агент так не называет.

`infra/vm/install.sh` можно запускать и из worktree: файлы берутся из него,
а сервисы (`cloudui-live`, история для `workspace-promote-release`) остаются на
общей копии `/srv/Layero/cloud-cli` (`WORKSPACE_WORKING_COPY`).

**Скрипты задач берутся из коммита задачи.** Установлен на Mac только
загрузчик `~/.local/bin/workspace-run-job`; он распаковывает `companion/bin`
нужного коммита в `~/.cache/layero-workspace/runner/<sha>` и запускает скрипт
оттуда: для checks и stage — проверяемый коммит, для deploy — `origin/main`,
для make — вершину ветки копии на VM. Правка `companion/bin` действует со
своим коммитом, `install.sh` на Mac для неё не нужен. В логе — строка
`workspace-run-job: scripts from commit <sha>`; если коммит не достался, идёт
установленная копия и лог пишет почему (`WORKSPACE_RUNNER=installed` —
принудительно). Сам загрузчик и Swift-приложение по-прежнему обновляет
`companion/bin/install.sh`.

### Стенд

Сборка ветки рядом с продом: свой сервер на VM (`workspace-stage.service`,
`127.0.0.1:3102`), свой `HOME` (а значит своя база `~/.cloudcli/auth.db`, свой
`~/.claude`, свои терминалы), подставной Claude вместо настоящего
(`ci/fake-claude`, ответ «Fake reply: <текст>»). Одновременно — один стенд.

- **Поднять:** `workspace-trigger-stage [--ref <ветка>]` — Mac собирает коммит,
  кладёт на VM, VM запускает (`workspace-stage up`), потом Mac прогоняет e2e-smoke
  (`ci/e2e`, Playwright WebKit) против стенда. Данные между запусками
  сохраняются; `--reset` — заново из фикстур.
- **Данные:** фикстуры — пользователи `stage-admin`, `stage-alice`, `stage-bob`
  (пароль — `workspace-stage status`), git-проекты `demo-app`, `demo-docs`.
  Для миграций — `--reset --data prod-copy`: копия прод-базы без секретов
  (ключи, токены, push, JWT-секрет удалены), у всех пароль стенда, пути
  транскриптов очищены, пути проектов перенесены под `/nonexistent` — стенд не
  может прочитать или удалить прод-файлы. Смоук и снимки стенда рассчитаны
  на фикстуры («Demo app»): на prod-copy прогон без `--reset` падает на смоуке
  и снимков не делает. Миграцию проверяйте API стенда (`127.0.0.1:3102`, вход
  пользователем прода с паролем стенда), снимки снимайте на фикстурах.
- **Открыть:** в Companion (или браузере) `https://…:9443/__stage/on` — cookie
  `workspace_stage=1` переключает этот браузер на стенд, внизу полоса «Stage:
  <ветка> @ <sha>». Вернуться — `/__stage/off` (ссылка в полосе). Вход на
  стенде хранится под своим ключом и прод-вход не трогает. Стенд остановлен —
  шлюз показывает страницу «Стенд не запущен» со ссылкой назад.
- **Снимки для агента:** `--shots "/,/session/<id>"` (по умолчанию `/`) — после
  e2e Mac снимает эти страницы под `stage-admin` в двух размерах (1440×900 и
  390×844) и кладёт на VM в `~/.local/state/workspace-stage/shots/<sha>/shots/`;
  там же `playwright/` — скриншоты и трассы упавших тестов. Агент открывает PNG
  сам (Read), без пересказа человека.
- **На VM:** `workspace-stage status | down | reset | password`.
- **Зависимости по lockfile (A7):** стенд и релиз ссылаются на `node_modules`,
  собранные под их собственный `package-lock.json`. Если на VM такого набора нет
  (ветка поменяла зависимости), Mac сам собирает его в Docker под
  `linux/amd64` (`ci/deps/Dockerfile`: Debian bookworm и та же версия Node, что
  на VM, по SHA-256 из `infra/versions.env`; `npm ci --omit=dev` по
  копии `package.json` без скриптов корневого пакета — им нужны файлы репозитория
  и dev-инструменты; скрипты установки зависимостей, то есть нативные сборки,
  работают), проверяет загрузку нативных модулей
  в контейнере, отправляет на VM, и `workspace-deps install` проверяет их ещё
  раз уже на Node и glibc VM. Наборы — `~/.local/share/cloudcli-deps/<хэш>/`;
  набор из хранилища главнее ручного `~/src/cloudcli-ui/node_modules`. Набор
  весит ~1,4 ГиБ (из них ~700 МБ — бинарники Codex и Claude CLI), поэтому:
  VM распаковывает архив по одному файлу и всё, что совпадает побайтно с
  предыдущим набором или ручным деревом, делает жёсткой ссылкой — новый набор
  стоит только изменившихся пакетов; перед отправкой Mac спрашивает, хватит ли
  места на архив и 1 ГиБ запаса (`workspace-deps space`), а распаковка сама
  останавливается, если свободного станет меньше 512 МиБ; хранятся только
  наборы релиза, его прошлой копии, стенда и самый новый. Архиву не доверяем:
  распаковка пишет только через дескрипторы каталогов нового набора с
  `O_NOFOLLOW` (симлинки не проходятся), отклоняет абсолютные пути, `..`,
  повторы, симлинки наружу, жёсткие ссылки и устройства, снимает setuid/setgid;
  ссылка на файл базы — только если он, с разрешёнными симлинками, внутри базы
  (`infra/vm/tests`). Замена хранимого набора (`--replace`) — один атомарный
  обмен каталогов (`mv --exchange`): читающий видит старый или новый набор,
  при сбое остаётся старый. На Mac нужен Docker
  (Docker Desktop, OrbStack или colima). `--rebuild-deps` у
  `workspace-trigger-stage` (или `WORKSPACE_DEPS_REBUILD=1` с `--then-stage`)
  собирает набор и при неизменном lockfile — стенд тогда работает на нём.

### Тесты для фаз

- **Подставной агент** — `ci/fake-claude/claude.mjs`: настоящий Agent SDK гоняет
  на нём ходы, возобновляет сессии, транскрипт пишется туда же, где у Claude.
  Метки в тексте: `[fake:error]` — ход с ошибкой, `[fake:ask]` — ответ-вопрос;
  `FAKE_CLAUDE_DELAY_MS` — задержка ответа. Контракт проверяет шаг `fake-agent`.
- **e2e** — `ci/e2e/*.spec.mjs` (свой `package.json`, в lockfile приложения
  Playwright не попадает). Готовность фазы — её тесты в проверках и её
  сценарий в e2e на стенде.

### `make` в core, cli, frontend и layero-docs — тоже только через Woodpecker

Гейты и корпуса Layero (`make check`, `make ship`, `make e2e-*`) на VM не
запускаются: она для них мала. Их выполняет Mac владельца:

```bash
WORKSPACE_OWNER=<owner> workspace-trigger-make core check
WORKSPACE_OWNER=<owner> workspace-trigger-make core ship DRY=1
WORKSPACE_OWNER=<owner> workspace-trigger-make core image C=builder TAG=v123
WORKSPACE_OWNER=<owner> workspace-trigger-make frontend check --ref feat/x
WORKSPACE_OWNER=<owner> workspace-trigger-make layero-docs check --ref docs/x
```

- Запуск берёт текущий коммит и ветку `/srv/Layero/<repo>` на VM (`--ref <ветка>` — другую ветку, например worktree);
  незакоммиченное не уезжает (скрипт предупредит). Пушить заранее не нужно:
  Mac забирает коммит с VM по ключу companion.
- На Mac (`companion/bin/workspace-run-make`) — свои клоны в
  `~/.cache/layero-workspace/make/{core,cli,frontend,layero-docs}`, рабочий чекаут
  разработчика не трогается. Соседи (`../cli`, `../frontend`) — на
  `origin/main`. Один прогон на репозиторий за раз.
- Разрешённые цели и переменные — списки в начале `workspace-run-make`
  (`check`, `typecheck`, `ship`, `doctor`, `e2e-builder`, `image`…; `DRY`, `FIX`, `FORCE`,
  `LOCAL_CORPUS`, `C`, `TAG`).
- **layero-docs:** `check` — tsc, сверка команд установки и сборка Docusaurus
  обеих локалей; `node_modules` ставится `npm ci` при смене `package-lock.json`.
  Зелёная сборка уезжает обратно на VM в
  `~/.cache/workspace-make/layero-docs/<коммит>` — её можно показать на
  `localhost:8080` (`python3 -m http.server 8080 -d <папка>`) до публикации.
  Push в `main` docs выкатывает сайт сразу.
- `make ship` пушит в GitHub доступом владельца Mac. После него rebase
  делается в клоне на Mac — чекаут на VM подтяни: `git pull --rebase`.
- В панели Builds такой прогон пока показан как «checks»: сервер знает только
  `checks|deploy`. Различай по названию «make <цель> (<repo>)».

### Companion (Swift и скрипты Mac)

Код — `companion/app/CompanionApp/*.swift`, скрипты — `companion/bin/`.
Компилируется и проверяется только на Mac: `swiftc -typecheck` в прогоне, руками —
после `companion/bin/install.sh` и перезапуска приложения. На VM можно только
писать код и проверять shell-скрипты `bash -n`.

## Браузер и файлы — всё внутри Companion

Решение: никаких передач в Cursor или системный браузер.

- **Панель Browser** показывает localhost-превью. В Companion это нативный
  WKWebView поверх iframe (`WorkspacePreview.swift`); в обычном браузере — iframe.
- **Внешние ссылки**, `target=_blank`, `window.open`, «Open in a new window» —
  окно-браузер Companion (`BrowserWindow.swift`). Превью в панели и окна
  делят одно постоянное хранилище: вход и флаги сохраняются между запусками.
  Сброс — меню приложения → «Сбросить данные localhost-превью».
- Скачивание — в `~/Downloads` на Mac; `<input type=file>`, `alert`/`confirm`
  работают; веб-инспектор включается в меню приложения.
- **Файлы** открываются только во встроенном редакторе по путям VM. Пути
  `src/foo.ts:12` и адреса `localhost:5174` в чате кликабельны (простым текстом
  и в `code`); клик по URL в терминале идёт туда же (`openWorkspaceUrl`).
- **`$BROWSER` и `xdg-open`** в терминале CloudUI и в сессиях Claude — шим из
  `~/.cloudcli/bin`, его пишет сервер. В терминале URL открывается сам
  (localhost — в панели, остальное — в окне Companion); из Bash-инструмента
  агента шим только печатает ссылку.

### Порты превью

| На Mac | Куда на VM | Что |
|---|---|---|
| `localhost:5174` | `25174`, иначе `5174` | Панель Browser сначала открывает последнюю успешную сборку `/srv/Layero/frontend` (`workspace-built-preview`, таймер собирает текущий коммит), если её нет — Vite dev |
| `localhost:15173` | `5174`, если есть сборка, иначе `5173` | Vite dev с hot reload |
| `localhost:8080` | `8080` | любой dev-сервер |

`8000` не пробрасывается: на VM это Woodpecker. Занятый на Mac порт
пропускается, это видно на `:19100`.

## Работа над панелью Layero (`/srv/Layero/frontend`)

Правила репозитория — его `CLAUDE.md`/`AGENTS.md` и `Makefile`. Здесь — то, что
относится к Workspace.

- **Стенд:** `make dev` — Vite строго на `5174` (другой порт ломает CORS и
  OAuth). Hot reload в Companion — `localhost:15173`; `localhost:5174` в панели
  показывает последнюю собранную версию, а не правки в рабочей копии.
- **API:** локального core на VM нет. Прод-API (`api.layero.ru`) пускает только
  `app.layero.ru`, а вход через Яндекс с localhost запрещён. Поэтому на стенде —
  **демо-режим**: `http://localhost:5174/?demo=1` (`?demo=0` — выключить,
  `?slow=800` — задержка для скелетонов). Флаг запоминается в хранилище превью.
- **Проверки:** `make check` (tsc, eslint, vitest и проверки лендинга) на VM не
  запускать — только на Mac: `WORKSPACE_OWNER=<owner> workspace-trigger-make
  frontend check --ref <ветка>` (или `typecheck`, `test`). Зависимости
  (`npm ci`) Mac ставит сам, когда меняется `package-lock.json`.
- **Выкатка:** push в `main` с изменениями в `control-plane/**` запускает
  деплой панели в GitHub Actions — пушь только по просьбе человека.

## Открытые вопросы

- `WORKSPACE_OWNER` в сессиях появится только после выкатки A1; OpenCode его
  пока не получает. План остальных упоров агента — [`workspace-roadmap.md`](workspace-roadmap.md).
- `cloudui-live` не подключён к шлюзу — правки клиента CloudUI видны на стенде,
  но не вживую (HMR).
- Панель Builds знает только `checks|deploy`: прогоны `make` и `stage` показаны
  как «checks», различай по названию.
- Агент не видит панель Browser (скриншот, консоль, сеть, выбор элемента).
- `$BROWSER` из сессии агента не открывает URL сам — только печатает.

### Открыть стенд текущей сессии в Companion

В заголовке окна нажмите **Стенд сессии**. Companion откроет стенд в отдельном окне с собственным сеансом входа. Рабочий чат остаётся открытым. Если общий стенд остановлен, собран из другого чата или старой версией скриптов, Companion сообщает, что стенд для этой сессии отсутствует.

Связь создаётся при запуске `workspace-trigger-stage` или полного `workspace-trigger-build --then-stage` из сессии. Для запуска из внешнего терминала передайте `WORKSPACE_SESSION_ID` из адреса чата (`/session/<id>`). Это ID Workspace, а не UUID транскрипта провайдера. В сборку передаётся только SHA-256 идентификатора; это метка выбора стенда, а доступ к стенду по-прежнему проверяет его собственная авторизация.

### Обновления оболочки на Mac

Companion проверяет последние 100 релизов LayeroInfra/cloudcli-ui при запуске и каждые шесть часов. Если опубликована более новая стабильная версия для Apple Silicon, кнопка «Скачать версию …» открывает файл на GitHub. Проверку можно вызвать из меню приложения. Веб-релизы и prerelease пропускаются.

Для выпуска измените версию в Info.plist, закоммитьте изменения, из чистой копии этого коммита выполните `companion/bin/package-update.sh`. В GitHub Release с тегом `companion-vX.Y.Z` вложите полученный `Layero-Workspace-X.Y.Z-macos-arm64.zip`. Это обновление уже настроенного Mac: распакуйте архив и откройте приложение рядом с каталогом cloudcli-companion. Секреты и раннер берутся из существующей установки. Комплект первичной настройки с ключами, созданный package.sh, предназначен только для приватной передачи.

### Доступ VM к GitHub

Приватная GitHub App организации LayeroInfra устанавливается только на
`cloudcli-ui`. Ей нужны Contents, Pull requests, Commit statuses и Workflows
с записью. В каталоге VM `~/.config/layero-workspace/github-app` хранятся
`app-id` и `private.pem` (режим каталога 0700, файлов 0600). Приватный ключ
не входит в репозиторий, комплект Companion и переменные задач на Mac.

В рабочей копии Workspace на VM настрой Git один раз:

```bash
git config --local credential.https://github.com.useHttpPath true
git config --local --replace-all credential.https://github.com.helper ''
git config --local --add credential.https://github.com.helper '!~/.local/bin/workspace-github credential'
```

Worktree используют общую конфигурацию этой рабочей копии. Для PR и API
запускай `workspace-github gh ...` из каталога репозитория. Для полного
прогона Mac передаёт SHA и результат через SSH. VM выпускает токен установки
на один репозиторий и публикует статус. Ошибка публикации для коммита на
GitHub завершает прогон ошибкой. Приёмка — статусы pending и success одного
SHA от приложения в API GitHub и зелёный полный прогон этого SHA.

## Go и Playwright на Mac через Woodpecker

В сессии Workspace используй её WORKSPACE_OWNER. Работай с коммитом своей ветки,
укажи её вместо BRANCH. Сборку и тесты Go, скачивание Chromium и проверки
Playwright выполняй на Mac. Не запускай их напрямую на VM.

- Тесты и vet S3-шлюза — `workspace-trigger-make core test-s3gw --ref BRANCH --wait`.
- Сборка S3-шлюза под Linux amd64 — `workspace-trigger-make core go-build --ref BRANCH --wait`.
- Проверка загрузки демопанели в Chromium — `workspace-trigger-make frontend playwright --ref BRANCH --wait`. Путь к снимку на VM напечатан в логе.
- Для интерфейса Workspace — `workspace-trigger-build --ref BRANCH --then-stage --wait` (WebKit).
- Если Mac выключен, сообщи об ожидании. Для новых сценариев добавляй проверки в репозиторий и запускай их через Woodpecker.

Дополнительные браузерные сценарии панели подключаются через
`control-plane/playwright.workspace.config.ts` в проверяемой ветке. Если файл
есть, Mac запускает этот набор в один поток перед проверкой демопанели.
Бинарник Go сохраняется на Mac в `~/.cache/layero-workspace/make/go/<sha>/layero-s3gw`.

## Очистка VM

Таймер `workspace-clean.timer` срабатывает каждые четыре часа. При активном ходе
или открытом терминале Workspace проход откладывается. `workspace-clean` показывает
кандидатов, `workspace-clean --apply` удаляет их. Проверить результат можно через
`journalctl --user -u workspace-clean.service`.

Через 72 часа простоя допускаются слитые в origin/main рабочие копии стандартных
имён рядом с репозиторием. Проекты Workspace, занятые каталоги, незаконченные
операции Git, локальные изменения и файлы вне списка кэшей защищены.
В старых scratchpad Claude очистка касается бинарников ELF и кэшей Python и TypeScript.
