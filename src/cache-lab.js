import http from 'node:http';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { MAX_BODY_BUDGET } from './config.js';
import { projectCost } from './cache-cost.js';

const LOCAL = '127.0.0.1';
const DEFAULTS = { opens: 10, fileBytes: 65536, changeAt: 0 };
const MAX_OPENS = 200, MAX_FILE_BYTES = 262144;
export function cacheConfig(input = {}) {
  for (const key of Object.keys(input)) if (!Object.hasOwn(DEFAULTS, key)) throw new Error('Unknown cache option: ' + key);
  const options = {...DEFAULTS, ...input};
  for (const [k,min,max] of [['opens',1,MAX_OPENS],['fileBytes',1,MAX_FILE_BYTES],['changeAt',0,options.opens]]) {
    if (!Number.isSafeInteger(options[k]) || options[k] < min || options[k] > max) throw new RangeError(k + ' out of bounds');
  }
  if (options.changeAt === 1) throw new RangeError('change-at must be 0 or an open from 2 through opens');
  // Total bodies received if every direct open loads and each cache loads each object version once.
  if ((options.opens + (options.changeAt ? 4 : 2)) * options.fileBytes > MAX_BODY_BUDGET) throw new RangeError('Body budget exceeds 64 MiB');
  return Object.freeze(options);
}
const etagFor = version => '"fixture-' + version + '"';
const byteFor = version => version === 1 ? 0x41 : 0x42;
function origin(options, token) {
  let version = 1, body = Buffer.alloc(options.fileBytes, byteFor(1));
  const served = {requests:0, bodyBytes:0, notModified:0};
  const server = http.createServer({requestTimeout:3000, headersTimeout:3000, maxHeaderSize:4096}, (req,res) => {
    if (req.method !== 'GET' || req.url !== '/fixture' || req.headers['x-lab-token'] !== token) {
      res.writeHead(404, {connection:'close'}); res.end(); return;
    }
    const tag = etagFor(version);
    served.requests++;
    if (req.headers['if-none-match'] === tag) {
      served.notModified++;
      res.writeHead(304, {etag: tag}); res.end(); return;
    }
    served.bodyBytes += body.length;
    res.writeHead(200, {etag:tag, 'content-type':'application/octet-stream', 'content-length':body.length}); res.end(body);
  });
  return {server, served, update() { version = 2; body = Buffer.alloc(options.fileBytes, byteFor(2)); }};
}
async function load(port, token, cache, maxBytes, signal) {
  const headers = {'x-lab-token':token};
  if (cache) headers['if-none-match'] = cache.tag;
  const req = http.get({hostname:LOCAL, port, path:'/fixture', agent:false, headers, signal});
  // A late abort can emit an additional request error after response headers.
  req.on('error', () => {});
  const [res] = await once(req, 'response');
  let bytes = 0;
  const parts = [];
  for await (const chunk of res) {
    bytes += chunk.length;
    if (bytes > maxBytes) { res.destroy(); throw new Error('Unexpected fixture size'); }
    parts.push(chunk);
  }
  const status = res.statusCode, tag = res.headers.etag;
  if (status === 304 && cache && bytes === 0 && tag === cache.tag) return {entry:cache, status, bytes};
  if (status !== 200 || bytes !== maxBytes || typeof tag !== 'string') throw new Error('Invalid origin response');
  return {entry:{body:Buffer.concat(parts, bytes), tag}, status, bytes};
}
// Validate data actually delivered to the reader, including conditional cache hits. Never compute totals from the plan.
function verify(entry, expected, size) {
  if (entry.tag !== etagFor(expected) || entry.body.length !== size ||
      !entry.body.equals(Buffer.alloc(size, byteFor(expected)))) throw new Error('Stale or corrupt fixture');
}
async function scenario(id, options, tariff, signal) {
  signal.throwIfAborted();
  const token = randomBytes(18).toString('hex');
  const {server, served, update} = origin(options, token);
  const row = {id, mobileBodyBytes:0, wifiBodyBytes:0, verifiedOpens:0, opens:[], prefetch:null};
  try {
    server.listen(0, LOCAL);
    await once(server, 'listening');
    const port = server.address().port;
    let cache = null;
    if (id === 'wifi-prefetch') {
      const loaded = await load(port, token, null, options.fileBytes, signal);
      cache = loaded.entry;
      verify(cache, 1, options.fileBytes);
      row.prefetch = {version:1, status:loaded.status, bodyBytes:loaded.bytes};
      row.wifiBodyBytes = loaded.bytes;
    }
    for (let open = 1; open <= options.opens; open++) {
      if (open === options.changeAt) update();
      const version = options.changeAt && open >= options.changeAt ? 2 : 1;
      const loaded = await load(port, token, id === 'direct' ? null : cache, options.fileBytes, signal);
      verify(loaded.entry, version, options.fileBytes);
      cache = loaded.entry;
      row.mobileBodyBytes += loaded.bytes;
      row.opens.push({open, version, status:loaded.status, bodyBytes:loaded.bytes});
      row.verifiedOpens++;
    }
    if (row.mobileBodyBytes + row.wifiBodyBytes !== served.bodyBytes || served.requests !== options.opens + Number(Boolean(row.prefetch))) {
      throw new Error('Measurement mismatch between origin and client');
    }
    row.origin = served;
    if (tariff) row.cost = projectCost(tariff, row.mobileBodyBytes);
    return row;
  } finally {
    if (server.listening) {
      const closed = new Promise((resolve,reject) => server.close(err => err ? reject(err) : resolve()));
      server.closeAllConnections();
      await closed;
    }
  }
}
export async function runCache(input = {}, tariff = null) {
  const config = cacheConfig(input);
  const signal = AbortSignal.timeout(30_000);
  const scenarios = [];
  for (const id of ['direct','device-cache','wifi-prefetch']) scenarios.push(await scenario(id, config, tariff, signal));
  return {cacheReportVersion:1, config, measurement:'Received HTTP response body bytes on loopback. Mobile and Wi-Fi are simulated labels. Headers and TCP/IP bytes excluded; not carrier billing.',
    tariff, scenarios};
}
