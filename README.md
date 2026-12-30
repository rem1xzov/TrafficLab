# TrafficLab 0.2.0

Локальная лаборатория измерения сетевого трафика. Работает на одном компьютере, не требует VPS, API-ключей или сетевых аккаунтов. Здесь используются реальные HTTP/1.1 TCP-соединения, но **только через loopback (`127.0.0.1`)**, и заранее определённые тестовые данные.

## Быстрый старт

Требуется Node.js 22 или новее. Библиотек и установки npm-зависимостей нет.

```sh
npm test
node src/cli.js
node src/cli.js --requests 50 --concurrency 4 --request-bytes 1024 --response-bytes 65536 --json
node src/cli.js --requests 4 --concurrency 2 --fail-every 2 --json
node src/cli.js --requests 4 --concurrency 2 --timeout-ms 100 --delay-ms 500 --json
```

Сохранить отчёт: `node src/cli.js --json > results.json`. Для описания аргументов: `node src/cli.js --help`. Встроенные ошибки (HTTP 503, таймаут) являются результатом эксперимента, а не причиной ненулевого кода выхода; неверные аргументы и ошибки запуска возвращают код 1.

## Серии и контрольный опыт

```sh
npm start -- --repeat 3 --baseline --delay-ms 15 --fail-every 5
node src/cli.js --repeat 3 --baseline --delay-ms 15 --fail-every 5 --json > series.json
node src/cli.js --repeat 3 --baseline --delay-ms 15 --fail-every 5 --html > series.html
```

Каждая команда запускает новый опыт. Воспроизводятся настройки и номера заданий с HTTP 503. Время и скорость зависят от нагрузки компьютера. HTML открывается локально без скриптов и внешних ресурсов.

- `--repeat N` задаёт 1–10 раундов. В каждом выполняются direct и staged. Флаг `--baseline` добавляет контроль с нулевыми delayMs и failEvery при той же нагрузке. В нечётных раундах первым идёт контроль, в чётных — заданные условия (configured).
- Сравнивайте строки одной схемы. В примере для каждого варианта схемы ожидается 12 ошибок из 60 заданий в configured и 0 в baseline, если нет дополнительных сбоев. Доля failedPct включает ошибки, таймауты и некорректные ответы. p50Ms и p95Ms считаются по всем успешным заданиям группы с линейной интерполяцией. Без успехов значения равны null (прочерк в HTML).
- minBps, medianBps и maxBps — минимум, медиана и максимум полезных **байт в секунду** по раундам. При сбоях учитывайте разное число успешных заданий.
- Любой новый флаг включает режим серии (по умолчанию один раунд). JSON серии имеет schemaVersion 2, настройки options, сводку summary и подробные runs в порядке запуска с полями round, condition и report. Обычный `--json` сохраняет схему 1. Выберите один формат экспорта.
- Лимиты 64 МиБ тел и 120 секунд расчётных дедлайнов общие для всей серии. Контроль удваивает оба расхода. При превышении сократите число запросов или раундов.

## Что проверяет прототип

```text
Прямой опыт:  клиент ── HTTP ──> тестовый сервис
Двухэтапный: клиент ── HTTP ──> узел учёта ── HTTP ──> тестовый сервис
```

Во втором опыте узел учёта после проверки входного тестового сообщения самостоятельно создаёт следующее синтетическое сообщение с теми же заданными размерами. Внешние адреса, произвольные данные и команды не поддерживаются. Узлы слушают только `127.0.0.1`, порты выделяются ОС, после опыта все серверы закрываются. Каждый опыт использует случайный токен для защиты от случайных локальных подключений; токен не является шифрованием или заменой системной изоляции.

| Параметр | Допустимо | По умолчанию |
|---|---:|---:|
| `--requests` | 1–200 | 20 |
| `--concurrency` | 1–16 и не больше `requests` | 4 |
| `--request-bytes` | 1–262144 | 4096 |
| `--response-bytes` | 1–262144 | 16384 |
| `--timeout-ms` | 50–10000 | 2000 |
| `--delay-ms` | 0–10000 | 0 |
| `--fail-every` | 0–200 | 0 (без ошибок) |

При уменьшении `--requests` ниже 4 явно укажите соответствующий `--concurrency`, например `--requests 1 --concurrency 1`.
Общий планируемый объём тел за сравнение ограничен 64 МиБ, расчётный бюджет дедлайнов — 120 секунд (без учёта планирования ОС и служебной работы). Задержка добавляется только на терминальном узле. Каждый клиентский запрос имеет собственный дедлайн. Значение `--fail-every 3` возвращает HTTP 503 для заданий 3, 6, 9…; тела ошибочных ответов пусты.

### Как читать отчёт

- `hops`: каждый этап содержит `requestOffered`, `requestReceived`, `responseOffered`, `responseReceived` — размеры тел запроса и ответа, переданных HTTP-библиотеке или реально прочитанных получателем. Переданные библиотеке байты не гарантируют доставку.
- `totalReceivedBodyBytes` — сумма прочитанных тел по всем этапам. `totalOfferedBodyBytes` — сумма переданных библиотеке байтов. В случае ошибки или отмены они могут различаться.
- `expectedAllSuccessBodyBytes` — расчётное значение исключительно при полном успехе: число заданий × (байты запроса + байты ответа) × число этапов.
- `usefulBodyBytes` и `usefulBytesPerSecond` показывают объём полностью успешных заданий со стороны приложения и его отношение ко времени опыта. Это не скорость линии. `elapsedMs` измеряет от начала клиентских запросов до завершения последнего ответа/ошибки, не включает запуск/закрытие слушателей.
- `tallies`, `httpStatuses`, `jobs`, `latencyMs` — завершение, статус HTTP и измеренное время до завершения каждого задания. p50/p95/max учитывают только успешные задания; при их отсутствии значения `null`.
- `comparison.comparableAllSuccess` сообщает, удалось ли выполнить все задания в обоих опытах. При частичных сбоях отношение прочитанных байтов не является сравнением одинакового объёма выполненной работы.

Например, при 20 запросах по 4 КиБ и ответах по 16 КиБ все успешные тела дадут 409600 байт в прямом опыте и 819200 байт в двухэтапном. На обоих этапах учитывается одинаковый объём (по 409600 байт). Это **не экономия трафика**, а суммарный объём работы всех звеньев.

**Границы эксперимента:** не VPN, не прокси, не маршрутизатор; нет перехвата трафика, подключения к интернету, изменения сетевых правил или использования внешних серверов. Учитываются тела HTTP без заголовков, TCP/IP, повторных передач, шифрования и прочих накладных расходов; измерения не подтверждают фактическую тарификацию оператора, географию маршрута или свойства мобильной сети. Локальный порядок запуска прямого и двухэтапного опытов фиксирован, поэтому сравнение задержек не устраняет эффекты прогрева ОС и рантайма. Производительность реальной сети этим прототипом не измеряется.

## English

TrafficLab is a local-only network measurement lab. It runs controlled synthetic HTTP/1.1 exchanges over real loopback TCP connections, with a direct scenario and a staged scenario. The intermediate service independently generates a fixed synthetic job for the terminal, rather than forwarding arbitrary requests or traffic. It binds only to `127.0.0.1` using ephemeral ports and has no configurable remote destination.

Requires Node.js 22+, no dependencies, no servers or accounts. Run `npm test`, `node src/cli.js --help`, and `node src/cli.js --json`. Use `--delay-ms` for terminal latency and `--fail-every` for HTTP 503 faults. The JSON report includes sender-offered and receiver-read HTTP body counters per leg, end-to-end job latency, useful body bytes/sec, statuses, and theoretical full-success counts. CLI errors return status 1; injected failures are measured outcomes, not CLI failures. Validated options bound job count, concurrency, body volume and deadline budgets. Servers are closed at the end of each run.

The measurements exclude HTTP headers, TCP/IP details and other network overhead. They are **not** carrier-billing figures, real mobile-network performance or geographic routing claims. This is not a VPN, proxy, packet interception or external forwarding system.

MIT license.
