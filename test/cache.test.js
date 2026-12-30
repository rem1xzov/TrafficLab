import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cacheConfig, runCache } from '../src/cache-lab.js';
import { makeTariff, projectCost } from '../src/cache-cost.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
function invoke(...args) {
  return spawnSync(process.execPath, [cli,'cache',...args], {encoding:'utf8',timeout:15000});
}
const compact = rows => rows.map(s => [s.id,s.mobileBodyBytes,s.wifiBodyBytes,s.verifiedOpens]);
test('real conditional HTTP: ten stable reads and verified sample payload counters', async () => {
  const {scenarios,tariff} = await runCache({opens:10,fileBytes:251});
  assert.equal(tariff,null);
  assert.deepEqual(compact(scenarios), [['direct',2510,0,10],['device-cache',251,0,10],['wifi-prefetch',0,251,10]]);
  for (const [i,row] of scenarios.entries()) {
    assert.equal(row.origin.requests,10+Number(i===2));
    assert.equal(row.origin.notModified,[0,9,10][i]);
    assert.equal(row.cost,undefined);
    assert.ok(row.opens.every(e=>e.version === 1 && e.bodyBytes === (e.status===200 ? 251 : 0)));
    assert.equal(row.origin.bodyBytes,row.mobileBodyBytes+row.wifiBodyBytes);
  }
});
test('real CLI: same-sized changed file invalidates both caches, including the prefetched copy', () => {
  const result = invoke('--opens','10','--file-bytes','65536','--change-at','6','--cap-gb','1','--prior-gb','0.9998','--rub-per-gb','30','--sessions','1000','--json');
  assert.equal(result.status,0,result.stderr);
  const {cacheReportVersion,scenarios} = JSON.parse(result.stdout);
  assert.equal(cacheReportVersion,1);
  assert.deepEqual(compact(scenarios),[['direct',655360,0,10],['device-cache',131072,0,10],['wifi-prefetch',65536,65536,10]]);
  assert.deepEqual(scenarios.map(s=>s.cost.incrementalSurchargeRub),[19.65,3.93,1.96]);
  for (const row of scenarios) {
    assert.deepEqual(row.opens.map(e=>e.version),[1,1,1,1,1,2,2,2,2,2]);
    assert.equal(row.opens[5].status,200);
  }
});
test('cost is optional and requires a complete explicit model; thresholds are decimal not binary', () => {
  assert.equal(makeTariff({}),null);
  for (const bad of [{capGb:'1'},{rubPerGb:'1'},{sessions:'2'},{priorGb:'1'},
    {capGb:'1e2',rubPerGb:1},{capGb:'0.0000000001',rubPerGb:1},{capGb:0,rubPerGb:'1.234'},
    {capGb:0,rubPerGb:'-1'},{capGb:0,rubPerGb:'1234567890'},{capGb:0,rubPerGb:1,sessions:0}]) {
    assert.throws(()=>makeTariff(bad));
  }
  const t=makeTariff({capGb:1,rubPerGb:'2.50',priorGb:2,sessions:2});
  assert.deepEqual(projectCost(t,500000000),{projectedAddedMobileBytes:1000000000,priorSurchargeRub:2.5,projectedSurchargeRub:5,incrementalSurchargeRub:2.5});
  const u=makeTariff({capGb:1,rubPerGb:'10.00',priorGb:'0.999999999'});
  assert.equal(projectCost(u,1).projectedSurchargeRub,0); // exact threshold
  assert.equal(projectCost(u,500001).projectedSurchargeRub,0.01); // half a kopeck rounds up once
});
test('resource limits, unsupported inputs and external targets rejected', () => {
  for (const options of [{opens:0},{opens:201},{fileBytes:0},{fileBytes:262145},{changeAt:1},{changeAt:11},{changeAt:-1},{opens:1.5},{url:'http://outside.invalid'},{proxy:true}]) {
    assert.throws(()=>cacheConfig(options));
  }
  for (const args of [['--url','http://example.invalid'],['--opens','2','--opens','3'],['--file-bytes','--json'],
    ['--change-at','01'],['--cap-gb','999999','--rub-per-gb','1'],['--json','--help']]) {
    const result=invoke(...args);
    assert.equal(result.status,1);assert.equal(result.stdout,'');assert.match(result.stderr,/TrafficLab/);
  }
});
test('single opening still counts exactly one body via the deliberately prefetched link', async () => {
  const {scenarios} = await runCache({opens:1,fileBytes:1});
  assert.deepEqual(compact(scenarios),[['direct',1,0,1],['device-cache',1,0,1],['wifi-prefetch',0,1,1]]);
});
