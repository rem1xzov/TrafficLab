import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { summarize } from '../src/series.js';

function cli(args, expected = 0) {
  const result = spawnSync(process.execPath, [
    fileURLToPath(new URL('../src/cli.js', import.meta.url)), ...args.split(' '),
  ], { encoding: 'utf8', timeout: 15000 });
  assert.equal(result.status, expected, result.error?.message ?? result.stderr);
  if (expected) {
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /^TrafficLab:/);
    return result.stderr;
  }
  return result.stdout;
}

test('legacy CLI keeps schema 1', () => {
  const report = JSON.parse(cli('--requests 4 --json'));
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.direct.jobs.length, 4);
});

test('paired series alternates conditions, with deterministic faults', () => {
  const s = JSON.parse(cli('--requests 4 --repeat 2 --baseline --delay-ms 5 --fail-every 2 --json'));
  assert.equal(s.schemaVersion, 2);
  assert.deepEqual(s.runs.map(r => r.condition), ['baseline', 'configured', 'configured', 'baseline']);
  assert.deepEqual(s.runs.map(r => r.report.options.delayMs), [0, 5, 5, 0]);
  assert.deepEqual(s.summary.map(row => row.failedPct), [0, 0, 50, 50]);
  for (const row of s.summary) {
    assert.equal(row.jobs, 8);
    assert.ok(row.minBps <= row.medianBps && row.medianBps <= row.maxBps);
  }
});

test('pool successful latencies and take median across run rates', () => {
  const sample = (rate, times) => ({
    usefulBytesPerSecond: rate, tallies: { error: 0, timeout: 1, invalid: 0 },
    jobs: [...times.map(elapsedMs => ({ elapsedMs, outcome: 'success' })), { outcome: 'timeout', elapsedMs: 900 }],
  });
  const result = summarize([sample(100, [1, 5]), sample(200, [9])]);
  assert.equal(result.p50Ms, 5);
  assert.equal(result.p95Ms, 8.6);
  assert.equal(result.medianBps, 150);
  assert.equal(result.failedPct, 40);
});

test('offline HTML handles zero successes', () => {
  const html = cli('--requests 4 --fail-every 1 --html');
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /<td>—<\/td>/);
  assert.doesNotMatch(html, /<script|https?:|NaN|Infinity|undefined/i);
});

test('CLI validates all flags and cumulative budgets before starting', () => {
  for (const args of ['--repeat 0', '--repeat 11', '--repeat 1.5', '--repeat 2 --repeat 1',
    '--html --json', '--baseline --host example.com', '--repeat 1 --proxy x']) cli(args, 1);
  assert.match(cli('--baseline --repeat 4', 1), /deadline/);
  assert.match(cli('--repeat 3 --request-bytes 262144 --response-bytes 262144', 1), /body budget/);
});

test('CLI replays a known plan across rounds and exports settings', () => {
  const flags = '--profile jitter --delay-ms 10 --seed 42 --requests 8';
  const series = JSON.parse(cli(flags + ' --repeat 2 --fail-every 4 --json'));
  for (const run of series.runs) {
    assert.deepEqual(run.report.plannedDelayMs, [2, 0, 6, 2, 4, 0, 4, 1]);
    assert.equal(run.report.direct.tallies.error, 2);
    assert.equal(run.report.staged.tallies.error, 2);
  }
  assert.equal(series.plan.p50Ms, 2);
  assert.equal(series.plan.p95Ms, 5.3);
  assert.match(cli(flags + ' --html'), /Planned delay.*jitter.*"seed":42/);
  for (const args of ['--profile bogus --delay-ms 1', '--seed 42', '--profile', flags + ' --seed 2']) cli(args, 1);
});
