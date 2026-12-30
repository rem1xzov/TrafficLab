import { validateConfig } from './config.js';
import { runLab } from './lab.js';
import { percentile, round } from './stats.js';

export function summarize(samples) {
  const jobs = samples.flatMap(s => s.jobs);
  const successful = jobs.filter(j => j.outcome === 'success').map(j => j.elapsedMs);
  const rates = samples.map(s => s.usefulBytesPerSecond);
  return {
    jobs: jobs.length,
    success: successful.length,
    errors: samples.reduce((n, s) => n + s.tallies.error, 0),
    timeouts: samples.reduce((n, s) => n + s.tallies.timeout, 0),
    invalid: samples.reduce((n, s) => n + s.tallies.invalid, 0),
    failedPct: round(100 * (jobs.length - successful.length) / jobs.length),
    p50Ms: percentile(successful, 0.5),
    p95Ms: percentile(successful, 0.95),
    p99Ms: percentile(successful, 0.99),
    iqrMs: successful.length ? round(percentile(successful, 0.75) - percentile(successful, 0.25)) : null,
    minBps: Math.min(...rates),
    medianBps: percentile(rates, 0.5),
    maxBps: Math.max(...rates),
  };
}

export async function runSeries(input, repeat = 1, baseline = false) {
  if (!Number.isSafeInteger(repeat) || repeat < 1 || repeat > 10) {
    throw new RangeError('--repeat must be an integer in [1, 10]');
  }
  const conditions = baseline ? ['baseline', 'configured'] : ['configured'];
  const options = validateConfig(input, repeat * conditions.length);
  const { profile, seed, ...fixed } = options;
  const runs = [];
  for (let i = 0; i < repeat; i++) {
    // Alternate condition order to distribute startup effects across pairs.
    for (const condition of i % 2 ? [...conditions].reverse() : conditions) {
      const config = condition === 'baseline' ? { ...fixed, delayMs: 0, failEvery: 0 } : options;
      runs.push({ round: i + 1, condition, report: await runLab(config) });
    }
  }
  const summary = conditions.flatMap(condition => {
    const group = runs.filter(r => r.condition === condition);
    return ['direct', 'staged'].map(scenario => ({
      condition, scenario, ...summarize(group.map(r => r.report[scenario])),
    }));
  });
  const delays = runs.find(r => r.condition === 'configured').report.plannedDelayMs;
  const plan = delays && {
    profile, seed, p50Ms: percentile(delays, 0.5), p95Ms: percentile(delays, 0.95),
    maxMs: Math.max(...delays), atOrAboveTimeout: delays.filter(d => d >= options.timeoutMs).length,
  };
  return { ...(plan && { plan }), schemaVersion: 2, repeat, baseline, options, measurement: runs[0].report.measurement, summary, runs };
}

export function renderHtml(series) {
  // All fields originate from fixed labels or validated numeric options.
  const columns = Object.keys(series.summary[0]);
  const rows = series.summary.map(row =>
    '<tr>' + columns.map(k => '<td>' + (row[k] ?? '—') + '</td>').join('') + '</tr>');
  return `<!doctype html>
<html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>TrafficLab | Loopback series</title>
<style>
body{font:16px/1.6 system-ui;margin:5%;color:#16334b}
div{overflow:auto}table{border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{padding:.6em;text-align:right}th{background:#16334b;color:white}
tr:nth-child(even){background:#e8f6f5}code{overflow-wrap:anywhere}
</style>
<h1>TrafficLab · 127.0.0.1</h1>
<p>Rounds: ${series.repeat}. Configured settings: <code>${JSON.stringify(series.options)}</code></p>
${series.baseline ? '<p>Baseline uses zero delay and no injected failures.</p>' : ''}
${series.plan ? '<p>Planned delay per configured round: <code>' + JSON.stringify(series.plan) + '</code></p>' : ''}
<div><table><thead><tr>${columns.map(k => '<th>' + k + '</th>').join('')}</tr></thead>
<tbody>${rows.join('')}</tbody></table></div>
<p>Latency (including interquartile range, iqrMs) in ms across successful jobs only (— if none). Bps = useful body bytes per second across runs.
Failed % includes errors, timeouts and invalid responses.</p>
<p>${series.measurement}</p></html>`;
}
