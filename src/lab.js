import { delayPlan } from './profile.js';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { validateConfig } from './config.js';
import { expectedSuccessBytes, percentile, round } from './stats.js';

const HOST = '127.0.0.1';
const PATH = '/sample';
const bodyFor = (size, job, response = false) => Buffer.alloc(size, (job * 17 + (response ? 97 : 11)) % 251);
const newHop = (name) => ({ name, requestOffered: 0, requestReceived: 0, responseOffered: 0, responseReceived: 0 });

function sendResponse(res, hop, status, body = Buffer.alloc(0)) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/octet-stream', 'Content-Length': body.length, Connection: 'close' });
  hop.responseOffered += body.length;
  res.end(body);
}

// Read exactly the configured number of bytes, not arbitrary streaming data.
async function readBody(message, limit, onChunk, expected) {
  let length = 0;
  for await (const chunk of message) {
    length += chunk.length;
    onChunk(chunk.length);
    if (length > limit) throw new Error('Body exceeds configured limit');
    if (expected && !chunk.equals(expected.subarray(length - chunk.length, length))) throw new Error('Synthetic body mismatch');
  }
  if (length !== limit) throw new Error('Incomplete body');
}

function createLocalServer(options, token, hop, serve) {
  const seen = new Set();
  const shutdown = new AbortController();
  const work = new Set();
  let port;
  const server = http.createServer({
    maxHeaderSize: 4096,
    headersTimeout: options.timeoutMs,
    requestTimeout: options.timeoutMs,
    keepAliveTimeout: 100,
    connectionsCheckingInterval: Math.max(50, Math.min(options.timeoutMs, 1000)),
  }, (req, res) => {
    const jobHeader = req.headers['x-lab-job'];
    const job = typeof jobHeader === 'string' && /^[1-9]\d{0,2}$/.test(jobHeader) ? Number(jobHeader) : 0;
    if (req.socket.remoteAddress !== HOST || req.method !== 'POST' || req.url !== PATH || req.headers.host !== `${HOST}:${port}` ||
      req.headers['x-lab-token'] !== token || job < 1 || job > options.requests || seen.has(job) || req.headers['content-length'] !== String(options.requestBytes) ||
      'transfer-encoding' in req.headers || shutdown.signal.aborted) {
      res.writeHead(400, { 'Content-Length': 0, Connection: 'close' });
      res.end();
      return;
    }
    seen.add(job);
    const abort = new AbortController();
    const signal = AbortSignal.any([shutdown.signal, abort.signal, AbortSignal.timeout(options.timeoutMs)]);
    const onClose = () => abort.abort();
    res.once('close', onClose);
    // Prevent unhandled socket errors (including cancellation during deadline).
    res.on('error', () => abort.abort());
    const task = (async () => {
      try {
        await readBody(req, options.requestBytes, (n) => { hop.requestReceived += n; }, bodyFor(options.requestBytes, job));
        if (!signal.aborted) await serve(job, res, signal);
      } catch {
        if (!signal.aborted) sendResponse(res, hop, 500);
      } finally {
        if (!res.writableEnded && !res.destroyed) res.destroy();
        res.off('close', onClose);
      }
    })();
    work.add(task);
    task.finally(() => work.delete(task)).catch(() => {});
  });
  server.maxConnections = options.concurrency * 2 + 2;
  server.on('clientError', (_err, socket) => socket.destroy());
  return {
    get port() { return port; },
    async start() {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, HOST, () => { server.off('error', reject); port = server.address().port; resolve(); });
      });
    },
    async close() {
      shutdown.abort();
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
      await Promise.allSettled([...work]);
    },
  };
}

// Only accepts an internally assigned loopback port and the fixed synthetic job.
function localExchange(port, token, hop, options, job, parentSignal) {
  const started = performance.now();
  const deadline = AbortSignal.timeout(options.timeoutMs);
  const signal = parentSignal ? AbortSignal.any([parentSignal, deadline]) : deadline;
  return new Promise((resolve) => {
    let status = null;
    let settled = false;
    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      resolve({ job, outcome, status, elapsedMs: performance.now() - started });
    };
    const req = http.request({
      host: HOST, port, path: PATH, method: 'POST', agent: false, signal,
      maxHeaderSize: 4096,
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': options.requestBytes, Connection: 'close', 'x-lab-job': job, 'x-lab-token': token },
    }, (res) => {
      status = res.statusCode;
      const limit = status === 200 ? options.responseBytes : 0;
      if (res.headers['content-length'] !== String(limit) || 'transfer-encoding' in res.headers) {
        res.destroy();
        finish('invalid');
        return;
      }
      readBody(res, limit, (n) => { hop.responseReceived += n; }, status === 200 ? bodyFor(limit, job, true) : null)
        .then(() => finish(status === 200 ? 'success' : 'error'))
        .catch(() => finish(signal.aborted ? 'timeout' : 'invalid'));
    });
    req.on('error', () => finish(signal.aborted ? 'timeout' : 'error'));
    hop.requestOffered += options.requestBytes;
    req.end(bodyFor(options.requestBytes, job));
  });
}

async function runScenario(options, staged, delays) {
  const token = randomBytes(16).toString('hex');
  const outerHop = newHop(staged ? 'client → accounting' : 'client → terminal');
  const innerHop = staged ? newHop('accounting → terminal') : null;
  const terminalHop = innerHop ?? outerHop;
  const terminal = createLocalServer(options, token, terminalHop, async (job, res, signal) => {
    if (delays[job - 1]) await sleep(delays[job - 1], undefined, { signal });
    if (signal.aborted) return;
    const failed = options.failEvery !== 0 && job % options.failEvery === 0;
    sendResponse(res, terminalHop, failed ? 503 : 200, failed ? Buffer.alloc(0) : bodyFor(options.responseBytes, job, true));
  });
  const accounting = staged ? createLocalServer(options, token, outerHop, async (job, res, signal) => {
    const result = await localExchange(terminal.port, token, innerHop, options, job, signal);
    if (signal.aborted) return;
    // Do not forward received bytes. Generate a second deterministic test response.
    if (result.outcome === 'success') sendResponse(res, outerHop, 200, bodyFor(options.responseBytes, job, true));
    else sendResponse(res, outerHop, result.status === 503 ? 503 : 502);
  }) : null;
  let index = 0;
  const results = new Array(options.requests);
  let elapsedMs;
  try {
    await terminal.start();
    if (accounting) await accounting.start();
    const peer = accounting ?? terminal;
    const started = performance.now();
    await Promise.all(Array.from({ length: options.concurrency }, async () => {
      while (index < options.requests) {
        const job = ++index;
        results[job - 1] = await localExchange(peer.port, token, outerHop, options, job);
      }
    }));
    elapsedMs = performance.now() - started;
  } finally {
    await accounting?.close();
    await terminal.close();
  }
  const hops = innerHop ? [outerHop, innerHop] : [outerHop];
  const tallies = { success: 0, error: 0, timeout: 0, invalid: 0 };
  const httpStatuses = {};
  for (const result of results) {
    tallies[result.outcome]++;
    if (result.status !== null) httpStatuses[result.status] = (httpStatuses[result.status] ?? 0) + 1;
  }
  const latency = results.filter((r) => r.outcome === 'success').map((r) => r.elapsedMs);
  const received = hops.reduce((sum, h) => sum + h.requestReceived + h.responseReceived, 0);
  const offered = hops.reduce((sum, h) => sum + h.requestOffered + h.responseOffered, 0);
  const usefulBytes = tallies.success * (options.requestBytes + options.responseBytes);
  return {
    scenario: staged ? 'staged' : 'direct',
    tallies, httpStatuses, hops,
    totalOfferedBodyBytes: offered,
    totalReceivedBodyBytes: received,
    expectedAllSuccessBodyBytes: expectedSuccessBytes(options, hops.length).total,
    usefulBodyBytes: usefulBytes,
    usefulBytesPerSecond: round(usefulBytes / Math.max(elapsedMs, 0.001) * 1000),
    elapsedMs: round(elapsedMs),
    latencyMs: { p50: percentile(latency, 0.5), p95: percentile(latency, 0.95), max: latency.length ? round(Math.max(...latency)) : null },
    jobs: results.map((r) => ({ ...r, elapsedMs: round(r.elapsedMs) })),
  };
}

export async function runLab(input = {}) {
  const options = validateConfig(input);
  const delays = delayPlan(options);
  const direct = await runScenario(options, false, delays);
  const staged = await runScenario(options, true, delays);
  return {
    schemaVersion: 1,
    ...(options.profile && { plannedDelayMs: delays }),
    environment: { bind: HOST, protocol: 'HTTP/1.1', simulated: true },
    options,
    measurement: 'Synthetic HTTP body bytes only; not headers, transport overhead, carrier billing, real-world routes or geographic traffic.',
    direct, staged,
    comparison: {
      stagedMinusDirectReceivedBodyBytes: staged.totalReceivedBodyBytes - direct.totalReceivedBodyBytes,
      stagedToDirectReceivedBodyRatio: direct.totalReceivedBodyBytes ? round(staged.totalReceivedBodyBytes / direct.totalReceivedBodyBytes) : null,
      comparableAllSuccess: direct.tallies.success === options.requests && staged.tallies.success === options.requests,
    },
  };
}
