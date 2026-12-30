import { runLab } from './lab.js';
import { DEFAULTS } from './config.js';

const flags = new Map([
  ['--requests', 'requests'], ['--concurrency', 'concurrency'], ['--request-bytes', 'requestBytes'],
  ['--response-bytes', 'responseBytes'], ['--timeout-ms', 'timeoutMs'], ['--delay-ms', 'delayMs'], ['--fail-every', 'failEvery'],
]);
const HELP = `TrafficLab 0.1.0 — loopback-only synthetic HTTP measurement
Usage: npm start -- [options]
  --requests N       requests per scenario (default ${DEFAULTS.requests})
  --concurrency N    concurrent jobs (default ${DEFAULTS.concurrency})
  --request-bytes N  synthetic request body (default ${DEFAULTS.requestBytes})
  --response-bytes N synthetic success response body (default ${DEFAULTS.responseBytes})
  --timeout-ms N     client deadline per job (default ${DEFAULTS.timeoutMs})
  --delay-ms N       terminal delay (default ${DEFAULTS.delayMs})
  --fail-every N     inject HTTP 503 each Nth job; 0 disables (default ${DEFAULTS.failEvery})
  --json             JSON report instead of table
  --help             show help
No host, URL, network proxy or real tariff settings are supported.`;

function parse(args) {
  const options = {};
  let json = false;
  const seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (seen.has(flag)) throw new Error(`Duplicate flag: ${flag}`);
    seen.add(flag);
    if (flag === '--json') { json = true; continue; }
    if (!flags.has(flag)) throw new Error(`Unknown flag: ${flag}`);
    const value = args[++i];
    if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new Error(`Expected a non-negative integer for ${flag}`);
    options[flags.get(flag)] = Number(value);
  }
  return { options, json };
}

try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    console.log(HELP);
  } else {
    const { options, json } = parse(args);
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
} catch (error) {
  console.error(`TrafficLab: ${error.message}`);
  process.exitCode = 1;
}
