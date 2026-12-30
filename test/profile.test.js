import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateConfig } from '../src/config.js';
import { delayPlan } from '../src/profile.js';
import { runSeries, summarize } from '../src/series.js';

test('independent integer reference for both profiles at maximum size', () => {
  const modulus = 2n ** 32n;
  for (const seed of [0, 1, 42, 4294967295]) {
    const input = { requests: 200, concurrency: 16, delayMs: 10000, seed };
    let state = BigInt(seed);
    const draws = Array.from({ length: 200 }, () => {
      state = (1664525n * state + 1013904223n) % modulus;
      return state;
    });
    assert.deepEqual(delayPlan(validateConfig({ ...input, profile: 'jitter' })),
      draws.map(x => Number(x * 10001n / modulus)));
    assert.deepEqual(delayPlan(validateConfig({ ...input, profile: 'spikes' })),
      draws.map(x => x * 5n < modulus ? 10000 : 0));
  }
  assert.deepEqual(delayPlan(validateConfig({ delayMs: 3, requests: 4 })), [3, 3, 3, 3]);
});

test('profile and global budgets validated before work', async () => {
  const input = { profile: 'jitter', delayMs: 10 };
  assert.equal(validateConfig(input).seed, 1);
  for (const seed of [-1, 0.5, 4294967296, '42', Infinity]) {
    assert.throws(() => validateConfig({ ...input, seed }), /seed/);
  }
  assert.throws(() => validateConfig({ seed: 0 }), /profile/);
  assert.throws(() => validateConfig({ profile: 'spikes' }), /delay-ms/);
  assert.throws(() => validateConfig({ ...input, delayMs: 10001 }), /delayMs/);
  await assert.rejects(runSeries(input, 4, true), /deadline/);
  await assert.rejects(runSeries({ ...input, requestBytes: 262144, responseBytes: 262144 }, 3), /body budget/);
});

test('spikes exceed deadline on jobs 2, 6, 8 in both scenarios', { timeout: 12000 }, async () => {
  const series = await runSeries({ profile: 'spikes', seed: 42, requests: 8,
    concurrency: 8, delayMs: 5000, timeoutMs: 800 }, 1, true);
  assert.equal(series.plan.atOrAboveTimeout, 3);
  const [control, experiment] = series.runs;
  assert.equal(control.report.options.delayMs, 0);
  assert.equal(control.report.options.profile, undefined);
  for (const scenario of ['direct', 'staged']) {
    assert.equal(control.report[scenario].tallies.success, 8);
    const jobs = experiment.report[scenario].jobs;
    assert.deepEqual(jobs.filter(j => j.outcome === 'timeout').map(j => j.job), [2, 6, 8]);
    assert.equal(experiment.report[scenario].tallies.success, 5);
  }
});

test('distribution excludes failures and handles empty samples', () => {
  const sample = { usefulBytesPerSecond: 0, tallies: { error: 1, timeout: 0, invalid: 0 },
    jobs: [{ outcome: 'error', elapsedMs: 1000 }] };
  assert.equal(summarize([sample]).iqrMs, null);
  assert.equal(summarize([sample]).p99Ms, null);
  for (const elapsedMs of [0, 10, 20, 30, 40]) sample.jobs.push({ outcome: 'success', elapsedMs });
  assert.equal(summarize([sample]).iqrMs, 20);
  assert.equal(summarize([sample]).p99Ms, 39.6);
});
