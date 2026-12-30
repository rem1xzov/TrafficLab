import { runCache } from './cache-lab.js';
import { makeTariff } from './cache-cost.js';

const HELP = `TrafficLab cache — compare direct loads, on-device caching and a simulated Wi-Fi prefetch
Usage: node src/cli.js cache [options]
--opens N           opens of the same fixture (1..200, default 10)
--file-bytes N      fixture payload in bytes (1..262144, default 65536)
--change-at N       replace before open N (2..opens or 0 for no change, default 0)
--cap-gb N          hypothetical included monthly mobile volume (decimal GB)
--rub-per-gb N      hypothetical price per excess decimal GB (both tariff settings required)
--prior-gb N        other eligible usage in same month (default 0, requires tariff)
--sessions N        monthly number of identical cold-start sessions (default 1, requires tariff)
--json              emit a cache-specific JSON report
All transfers are real localhost HTTP, not traffic on mobile or Wi-Fi interfaces.
GET, ETag and 304 headers cost real bytes but are not included in the body counters.`;
const optionalNumbers = new Map([['--opens','opens'],['--file-bytes','fileBytes'],['--change-at','changeAt']]);
const tariffKeys = new Map([['--cap-gb','capGb'],['--rub-per-gb','rubPerGb'],['--prior-gb','priorGb'],['--sessions','sessions']]);
export async function cacheMain(args) {
  if (args.length === 1 && args[0] === '--help') {console.log(HELP);return;}
  const options = {}, tariffOptions = {}, seen = new Set();
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (seen.has(flag)) throw new Error('Duplicate flag: ' + flag);
    seen.add(flag);
    if (flag === '--json') continue;
    if (!optionalNumbers.has(flag) && !tariffKeys.has(flag)) throw new Error('Unknown cache option: ' + flag);
    const raw = args[++i];
    if (raw === undefined || raw.startsWith('--')) throw new Error('Missing number for ' + flag);
    if (tariffKeys.has(flag)) tariffOptions[tariffKeys.get(flag)] = raw;
    else {
      if (!/^(0|[1-9]\d{0,6})$/.test(raw)) throw new Error('Expected integer for ' + flag);
      options[optionalNumbers.get(flag)] = Number(raw);
    }
  }
  const report = await runCache(options, makeTariff(tariffOptions));
  if (seen.has('--json')) console.log(JSON.stringify(report, null, 2));
  else {
    console.table(report.scenarios.map(({id, mobileBodyBytes, wifiBodyBytes, verifiedOpens, cost}) =>
      ({scenario:id, mobileBodyBytes, wifiBodyBytes, verifiedOpens, ...(cost ? {incrementalRub:cost.incrementalSurchargeRub} : {})})));
    console.log(report.measurement);
    if (report.tariff) console.log('Incremental RUB: hypothetical extra monthly overage above already incurred charges; not a bill or full service price.');
  }
}
