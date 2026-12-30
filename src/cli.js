import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runSeries, renderHtml } from './series.js';
import { runLab } from './lab.js';
import { DEFAULTS } from './config.js';

const flags = new Map([
  ['--seed', 'seed'],
  ['--requests', 'requests'], ['--concurrency', 'concurrency'], ['--request-bytes', 'requestBytes'],
  ['--response-bytes', 'responseBytes'], ['--timeout-ms', 'timeoutMs'], ['--delay-ms', 'delayMs'], ['--fail-every', 'failEvery'],
]);
const HELP = `TrafficLab 0.6.0 — loopback-only synthetic HTTP measurement
Usage: npm start -- [options]
  --requests N       requests per scenario (default ${DEFAULTS.requests})
  --concurrency N    concurrent jobs (default ${DEFAULTS.concurrency})
  --request-bytes N  synthetic request body (default ${DEFAULTS.requestBytes})
  --response-bytes N synthetic success response body (default ${DEFAULTS.responseBytes})
  --timeout-ms N     client deadline per job (default ${DEFAULTS.timeoutMs})
  --profile NAME     jitter or spikes (enables series, requires positive --delay-ms)
  --seed N           profile seed 0–4294967295 (default 1)
  --delay-ms N       fixed delay or profile maximum (default ${DEFAULTS.delayMs})
  --fail-every N     inject HTTP 503 each Nth job; 0 disables (default ${DEFAULTS.failEvery})
  --repeat N         rounds per condition (1–10, enables series)
  --baseline         also run with delay and failures disabled
  --html             offline series report on stdout
  --json             JSON report instead of table
  --self-test        fixed loopback diagnostics, compact JSON on stdout (use alone)
  cache [options]    measured client cache and simulated Wi-Fi experiment (cache --help)
  --help             show help
No host, URL, network proxy or real tariff settings are supported.`;

function parse(args) {
  const options = {};
  let json = false, html = false, baseline = false, repeat;
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (seen.has(flag)) throw new Error(`Duplicate flag: ${flag}`);
    seen.add(flag);
    if (flag === '--profile') { options.profile = args[++i]; continue; }
    if (flag === '--json') { json = true; continue; }
    if (flag === '--baseline') { baseline = true; continue; }
    if (flag === '--html') { html = true; continue; }
    if (flag !== '--repeat' && !flags.has(flag)) throw new Error(`Unknown flag: ${flag}`);
    const value = args[++i];
    if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new Error(`Expected a non-negative integer for ${flag}`);
    if (flag === '--repeat') repeat = Number(value);
    else options[flags.get(flag)] = Number(value);
  }
  if (json && html) throw new Error('Choose either --json or --html');
  return { options, json, html, baseline, repeat };
}

try {
  const args = process.argv.slice(2);
  if (args[0] === 'cache') {
    const { cacheMain } = await import('./cache-cli.js');
    await cacheMain(args.slice(1));
  } else if (args.length === 1 && args[0] === '--help') {
    console.log(HELP);
  } else if (args.length === 1 && args[0] === '--self-test') {
    // A leaked handle must fail the diagnostic even if the worker emitted JSON.
    const worker = spawnSync(process.execPath, [fileURLToPath(new URL('./diagnostic.js', import.meta.url))],
      { encoding: 'utf8', timeout: 15000, killSignal: 'SIGKILL' });
    let report;
    try {
      report = JSON.parse(worker.stdout);
    } catch {
      report = { diagnosticVersion: 1, ok: false, workerError: 'invalid-output' };
    }
    if (worker.status !== 0 || worker.error) {
      report.ok = false;
      report.workerError = worker.error?.code ?? 'exit';
      report.status = worker.status;
    }
    console.log(JSON.stringify(report));
    if (!report.ok) process.exitCode = 1;
  } else {
    const { options, json, html, baseline, repeat } = parse(args);
    if (options.profile || html || baseline || repeat !== undefined) {
      const series = await runSeries(options, repeat, baseline);
      if (html) console.log(renderHtml(series));
      else if (json) console.log(JSON.stringify(series, null, 2));
      else {
        if (series.plan) console.log('Configured delay (ms):', series.plan);
        console.table(series.summary);
        console.log('Rounds per condition:', series.repeat, '| Bps = useful body bytes/s | latency: successes only');
        console.log(series.measurement);
      }
    } else {
      const report = await runLab(options);
      if (json) console.log(JSON.stringify(report, null, 2));
      else {
        console.log(HELP.split('\n')[0]);
        console.table([report.direct, report.staged].map((s) => ({
          scenario: s.scenario, completed: s.tallies.success, errors: s.tallies.error,
          timeouts: s.tallies.timeout, invalid: s.tallies.invalid,
          bodyBytesReceived: s.totalReceivedBodyBytes, p50Ms: s.latencyMs.p50, p95Ms: s.latencyMs.p95,
          usefulBytesPerSec: s.usefulBytesPerSecond,
        })));
        console.log('Staged/direct body ratio:', report.comparison.stagedToDirectReceivedBodyRatio ?? 'n/a');
        console.log(report.measurement);
        console.log('Use --json for per-hop counters and per-job results.');
      }
    }
  }
} catch (error) {
  console.error(`TrafficLab: ${error.message}`);
  process.exitCode = 1;
}
