import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { runLab } from '../src/lab.js';
import { runSeries } from '../src/series.js';

const html = readFileSync(new URL('../viewer.html', import.meta.url), 'utf8');
const script = html.split('<script>')[1].split('function setup()')[0];
const { decode, differences } = runInNewContext(script + '\n({ decode, differences })');

test('viewer reads single and repeated results and names mismatches', async () => {
  const single = decode(await runLab({ requests: 4, failEvery: 1 }));
  assert.equal(single.rows[0].p95, null);
  assert.equal(single.rows[1].failed, 100);
  const report = await runSeries({ requests: 4, profile: 'jitter', delayMs: 3 }, 2, true);
  const series = decode(report);
  assert.equal(series.rows.length, 4);
  assert.equal(series.rows[3].jobs, 8);
  assert.match(differences(single.settings,series.settings).join(), /schemaVersion/);
  assert.equal(differences(series.settings,decode(JSON.parse(JSON.stringify(report))).settings).length,0);
  assert.match(differences(series.settings,{...series.settings,seed:0}).join(), /seed/);
});

test('viewer rejects malformed metrics, options and ambiguous rows', async () => {
  const report = await runSeries({ requests: 4 });
  for (const change of [
    r => r.schemaVersion = 3,
    r => r.options.profile = '<img src=x>',
    r => r.options.host = 'external',
    r => r.summary[0].medianBps = Infinity,
    r => r.summary[0].p95Ms = -1,
    r => r.summary[0].success = 3,
    r => r.summary[1] = r.summary[0],
  ]) {
    const copy = structuredClone(report);
    change(copy);
    assert.throws(() => decode(copy));
  }
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /innerHTML|document.write|fetch\(|XMLHttpRequest|WebSocket/);
});

test('viewer rejects inconsistent series percentages and impossible aggregate budgets', async () => {
  const series = await runSeries({ requests: 20, failEvery: 3 }, 3, true);
  assert.equal(decode(series).rows.length, 4); // exactly 120 seconds of deadline budget
  for (const change of [
    r => r.summary[0].failedPct = 100,
    r => r.options.timeoutMs++,
    r => r.options.requestBytes = 262144,
    r => r.summary[0].minBps = r.summary[0].medianBps + 1,
  ]) {
    const copy = structuredClone(series);
    change(copy);
    assert.throws(() => decode(copy), /Некорректные/);
  }
});
