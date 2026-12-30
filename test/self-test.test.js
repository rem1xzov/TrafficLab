import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { runLab } from '../src/lab.js';
import { inspectScenario, selfTest } from '../src/health.js';

function cli(...args) {
  return spawnSync(process.execPath, ['src/cli.js', '--self-test', ...args],
    { cwd: new URL('../', import.meta.url), timeout: 20000, encoding: 'utf8' });
}

test('diagnostic CLI exits naturally and emits six checked samples', () => {
  const child = cli();
  assert.equal(child.status, 0, child.stdout + child.stderr);
  const result = JSON.parse(child.stdout);
  assert.equal(result.ok, true);
  assert.deepEqual(result.remaining, []);
  assert.deepEqual(result.checks.map(c => c.receivedBytes), [5112,10224,3070,6140,1028,2056]);
  assert.deepEqual(result.checks.map(c => c.tallies.error), [0,0,2,2,0,0]);
  assert.deepEqual(result.checks.map(c => c.tallies.timeout), [0,0,0,0,4,4]);
  assert.ok(result.checks.every(c => !c.failures.length));
  assert.ok(child.stdout.length < 4096);
});

test('self-test refuses custom workloads and destinations', () => {
  for (const flag of ['--requests','--host','--repeat']) {
    const result = cli(flag,'1');
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
  }
});

test('independent checks detect broken counters, outcomes and distributions', async () => {
  const { staged } = await runLab({ requests: 4, concurrency: 4, requestBytes: 257, responseBytes: 1021, failEvery: 2 });
  const inspect = sample => inspectScenario(sample,'staged','http503').failures;
  assert.deepEqual(inspect(staged), []);
  for (const [label, mutate] of Object.entries({
    hopBytes: s => s.hops[1].responseReceived++,
    totalBytes: s => s.totalOfferedBodyBytes--,
    usefulBytes: s => s.usefulBodyBytes++,
    statuses: s => s.httpStatuses[503]--,
    jobs: s => s.jobs[1].status = 200,
    tallies: s => s.tallies.error--,
    latency: s => s.latencyMs.p50 = NaN,
  })) {
    const sample = structuredClone(staged);
    mutate(sample);
    assert.deepEqual(inspect(sample), [label]);
  }
});

test('diagnostic detects an outstanding referenced timer', async () => {
  const timer = setInterval(() => {}, 30000);
  try {
    const result = await selfTest();
    assert.equal(result.ok, false);
    assert.ok(result.remaining.includes('Timeout'));
  } finally {
    clearInterval(timer);
  }
});
