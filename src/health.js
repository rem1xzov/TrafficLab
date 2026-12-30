import { isDeepStrictEqual } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { runLab } from './lab.js';

const load = Object.freeze({ requests: 4, concurrency: 4, requestBytes: 257, responseBytes: 1021, timeoutMs: 2000 });
const cases = {
  success: {},
  http503: { failEvery: 2 },
  deadline: { delayMs: 3000, timeoutMs: 400 },
};

// Independent expectations for the fixed workload, including empty 503 bodies.
export function inspectScenario(sample, scenario, name) {
  const failures = [];
  const expect = (ok, label) => { if (!ok) failures.push(label); };
  const hops = scenario === 'direct' ? 1 : 2;
  const timeout = name === 'deadline';
  const errors = name === 'http503' ? 2 : 0;
  const success = timeout ? 0 : 4 - errors;
  const request = 4 * 257;
  const response = success * 1021;
  const total = hops * (request + response);
  expect(sample.scenario === scenario && sample.hops.length === hops, 'topology');
  expect(isDeepStrictEqual(sample.tallies, { success, error: errors, timeout: timeout ? 4 : 0, invalid: 0 }), 'tallies');
  const statuses = timeout ? {} : errors ? { 200: 2, 503: 2 } : { 200: 4 };
  expect(isDeepStrictEqual(sample.httpStatuses, statuses), 'statuses');
  expect(sample.jobs.length === 4 && sample.jobs.every((job, index) => {
    const failed = errors && index % 2 === 1;
    return job.job === index + 1 && job.status === (timeout ? null : failed ? 503 : 200)
      && job.outcome === (timeout ? 'timeout' : failed ? 'error' : 'success')
      && Number.isFinite(job.elapsedMs) && job.elapsedMs >= 0;
  }), 'jobs');
  expect(sample.hops.every(h => h.requestOffered === request && h.requestReceived === request
    && h.responseOffered === response && h.responseReceived === response), 'hopBytes');
  expect(sample.totalReceivedBodyBytes === total && sample.totalOfferedBodyBytes === total
    && sample.expectedAllSuccessBodyBytes === hops * 4 * 1278, 'totalBytes');
  expect(sample.usefulBodyBytes === success * 1278 && Number.isFinite(sample.usefulBytesPerSecond)
    && (success ? sample.usefulBytesPerSecond > 0 : sample.usefulBytesPerSecond === 0), 'usefulBytes');
  const { p50, p95, max } = sample.latencyMs;
  expect(success ? [p50,p95,max].every(Number.isFinite) && 0 <= p50 && p50 <= p95 && p95 <= max
    : p50 === null && p95 === null && max === null, 'latency');
  return { scenario, failures, tallies: sample.tallies, receivedBytes: sample.totalReceivedBodyBytes };
}

// The CLI runs this in an isolated process. Allow pending close callbacks to drain.
function activeResources() {
  return process.getActiveResourcesInfo().filter(type => /tcp/i.test(type) || type === 'Timeout');
}

export async function selfTest() {
  const checks = [];
  for (const [name, options] of Object.entries(cases)) {
    try {
      const result = await runLab({ ...load, ...options });
      for (const scenario of ['direct', 'staged']) {
        checks.push({ name, ...inspectScenario(result[scenario], scenario, name) });
      }
    } catch (error) {
      checks.push({ name, failures: ['runLab'], code: error.code ?? 'unexpected' });
    }
  }
  for (let i = 0; i < 50 && activeResources().length; i++) await sleep(10);
  const remaining = activeResources();
  return { diagnosticVersion: 1, ok: !remaining.length && checks.every(c => !c.failures.length),
    node: process.version, platform: process.platform, checks, remaining };
}
