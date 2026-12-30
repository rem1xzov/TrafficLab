// Run on a machine with Chrome. No web server or browser automation package.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const generate = (...args) => execFileSync(process.execPath,
  ['src/cli.js','--json','--requests','4',...args]).toString('base64');
const series = seed => generate('--repeat','2','--baseline','--profile','jitter','--delay-ms','5','--seed',seed);
const files = [series('42'),series('43'),generate('--fail-every','1')];
const harness = `<script>
(async () => {
  const files = ${JSON.stringify(files)}.map(x => atob(x));
  const inputs = document.querySelectorAll('input');
  const rows = () => document.querySelectorAll('tbody tr').length;
  const message = () => document.querySelector('#status').textContent;
  async function load(index, text) {
    const dt = new DataTransfer();
    dt.items.add(new File([text], 'data.json', {type:'application/json'}));
    inputs[index].files = dt.files;
    await inputs[index].onchange();
  }
  await load(0,files[0]);
  await load(1,files[0]);
  if (rows() !== 8 || !message().includes('совпадают') || document.querySelectorAll('td b').length !== 16) return;
  await load(1,files[1]);
  if (!message().includes('seed')) return;
  await load(1,files[2]);
  if (rows() !== 6 || !message().includes('schemaVersion')) return;
  await load(1,'<img src=x>');
  if (rows() !== 4 || document.querySelector('img')) return;
  document.querySelector('button').click();
  if (!rows()) document.body.dataset.result = 'passed';
})();
</script>`;
const dir = mkdtempSync(join(tmpdir(),'trafficlab-'));
try {
  const path = join(dir,'check.html');
  writeFileSync(path,readFileSync('viewer.html','utf8').replace('</html>',harness+'</html>'));
  const dom = execFileSync('google-chrome', ['--headless','--disable-background-networking',
    '--disable-extensions','--no-first-run','--disable-sync','--user-data-dir='+join(dir,'profile'),
    '--virtual-time-budget=10000','--dump-dom',pathToFileURL(path).href], {encoding:'utf8',timeout:30000});
  assert.ok(dom.includes('<body data-result="passed">'), 'Offline file comparison failed');
} finally {
  rmSync(dir,{recursive:true,force:true});
}
