import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { runLab } from '../src/lab.js';
const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const common = { requests: 8, concurrency: 3, requestBytes: 37, responseBytes: 151 };
function assertCounts(report, successes, errors) {
  for (const [scenario, count] of [['direct', 1], ['staged', 2]]) {
    const s = report[scenario];
    assert.deepEqual(s.tallies, { success: successes, error: errors, timeout: 0, invalid: 0 });
    assert.equal(s.hops.length, count);
    for (const hop of s.hops) {
      assert.equal(hop.requestOffered, common.requests * common.requestBytes);
      assert.equal(hop.requestReceived, common.requests * common.requestBytes);
      assert.equal(hop.responseOffered, successes * common.responseBytes);
      assert.equal(hop.responseReceived, successes * common.responseBytes);
    }
    assert.equal(s.totalReceivedBodyBytes, count * (common.requests * common.requestBytes + successes * common.responseBytes));
    assert.equal(s.usefulBodyBytes, successes * (common.requestBytes + common.responseBytes));
    assert.ok(s.elapsedMs > 0);
    assert.ok(s.latencyMs.p95 >= s.latencyMs.p50);
    assert.equal(s.jobs.length, common.requests);
    assert.deepEqual(s.jobs.map((j) => j.job), Array.from({ length: common.requests }, (_, i) => i + 1));
  }
}

test('real loopback HTTP direct/staged counts on success', async () => {
  const report = await runLab(common);
  assertCounts(report, 8, 0);
  assert.equal(report.environment.bind, '127.0.0.1');
  assert.equal(report.comparison.comparableAllSuccess, true);
  assert.equal(report.comparison.stagedToDirectReceivedBodyRatio, 2);
});

test('real terminal 503 fault propagates and no success response body is counted', async () => {
  const report = await runLab({ ...common, failEvery: 2 });
  assertCounts(report, 4, 4);
  for (const scenario of ['direct', 'staged']) assert.deepEqual(report[scenario].httpStatuses, { 200: 4, 503: 4 });
  assert.equal(report.comparison.comparableAllSuccess, false);
});

test('real per-job deadline cancels delays and leaves no open server', { timeout: 5000 }, async () => {
  const report = await runLab({ requests: 3, concurrency: 2, requestBytes: 17, responseBytes: 31, timeoutMs: 80, delayMs: 1000 });
  for (const scenario of ['direct', 'staged']) {
    const s = report[scenario];
    assert.equal(s.tallies.timeout, 3);
    assert.equal(s.tallies.success, 0);
    assert.equal(s.usefulBodyBytes, 0);
    assert.equal(s.latencyMs.p95, null);
    assert.ok(s.elapsedMs < 2000);
    for (const hop of s.hops) {
      assert.equal(hop.responseOffered, 0);
      assert.equal(hop.responseReceived, 0);
      assert.ok(hop.requestReceived <= hop.requestOffered);
    }
  }
});

test('concurrent independent lab instances use distinct private ephemeral listeners', async () => {
  const reports = await Promise.all([runLab(common), runLab(common)]);
  for (const report of reports) assertCounts(report, 8, 0);
});

test('large body and bounded concurrent jobs complete with exact accounting', async () => {
  const report = await runLab({ requests: 16, concurrency: 8, requestBytes: 262144, responseBytes: 262144 });
  assert.equal(report.direct.tallies.success, 16);
  assert.equal(report.staged.tallies.success, 16);
  assert.equal(report.direct.totalReceivedBodyBytes, 16 * 524288);
  assert.equal(report.staged.totalReceivedBodyBytes, 32 * 524288);
});

test('CLI prints JSON and exits, rejects arbitrary host, path and malformed flags', async () => {
  const { stdout } = await exec(process.execPath, [cli, '--requests', '5', '--concurrency', '1', '--request-bytes', '7', '--response-bytes', '11', '--json'], { timeout: 5000 });
  const report = JSON.parse(stdout);
  assert.equal(report.direct.totalReceivedBodyBytes, 90);
  assert.equal(report.staged.totalReceivedBodyBytes, 180);
  for (const args of [['--host', '8.8.8.8'], ['--url', 'https://example.com'], ['--requests', '2.1'], ['--requests', '1', '--requests', '2'], ['--requests'], ['--json', '--json']]) {
    await assert.rejects(exec(process.execPath, [cli, ...args], { timeout: 5000 }), (err) => err.code === 1 && /TrafficLab:/.test(err.stderr));
  }
});

test('every observed HTTP client socket connects to IPv4 loopback', async () => {
  const { channel } = await import('node:diagnostics_channel');
  const sockets = channel('net.client.socket');
  const peers = [];
  const observe = ({ socket }) => socket.once('connect', () => peers.push(socket.remoteAddress));
  sockets.subscribe(observe);
  try {
    await runLab({ requests: 4, concurrency: 2, failEvery: 2 });
  } finally {
    sockets.unsubscribe(observe);
  }
  assert.deepEqual(peers, Array(12).fill('127.0.0.1'));
});
