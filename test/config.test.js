import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, validateConfig } from '../src/config.js';
import { expectedSuccessBytes, percentile } from '../src/stats.js';

test('default configuration is complete and immutable', () => {
  assert.deepEqual(validateConfig(), DEFAULTS);
  assert.equal(Object.isFrozen(validateConfig()), true);
});
test('reject external destinations and unknown options', () => {
  for (const options of [{ host: 'example.com' }, { url: 'http://example.com' }, { port: 80 }, { __proto__: null, proxy: true }]) {
    assert.throws(() => validateConfig(options), /Unknown option/);
  }
});
test('reject non-integer, invalid and excessive configuration', () => {
  for (const options of [{ requests: 0 }, { requests: 1.2 }, { requests: Infinity }, { requests: '20' }, { responseBytes: 262145 }, { timeoutMs: 49 }, { concurrency: 17 }, { concurrency: 5, requests: 4 }]) {
    assert.throws(() => validateConfig(options), RangeError);
  }
  assert.throws(() => validateConfig({ requests: 200, requestBytes: 262144, responseBytes: 262144 }), /body budget/);
  assert.throws(() => validateConfig({ requests: 200, concurrency: 1, timeoutMs: 10000 }), /deadline/);
});
test('independent all-success formula and latency percentiles', () => {
  assert.deepEqual(expectedSuccessBytes({ requests: 3, requestBytes: 17, responseBytes: 31 }, 2), { request: 51, response: 93, total: 288 });
  assert.equal(percentile([], 0.5), null);
  assert.equal(percentile([50, 0, 100], 0.5), 50);
  assert.equal(percentile([0, 100], 0.95), 95);
  assert.throws(() => percentile([1], -1), RangeError);
});
