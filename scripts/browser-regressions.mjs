import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { unzipSync } from 'fflate';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const portable = join(root, 'dist/index.html');
const portableHtml = await readFile(portable, 'utf8');
const source = await readFile(join(root, 'tests/fixtures/pq-gray-768.avif'));
const appReady = "document.readyState === 'complete' && document.getElementById('slider-exposure') && document.getElementById('workspace').hidden";
const chromePath = process.env.CHROME_BIN || (process.platform === 'darwin'
  ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  : 'google-chrome');
const profile = await mkdtemp(join(tmpdir(), 'lumina-chromium-'));
const dev = await createServer({
  root,
  clearScreen: false,
  server: { host: '127.0.0.1', port: 0 },
  plugins: [{
    name: 'browser-test-fixtures',
    configureServer({ middlewares }) {
      middlewares.use('/__test__', (request, response) => {
        response.setHeader('content-type', 'text/html; charset=utf-8');
        if (request.url === '/app') response.end(portableHtml);
        else if (request.url === '/no-webgl') {
          response.end(portableHtml.replace('<head>', `<head><script>
            const getTestContext = HTMLCanvasElement.prototype.getContext;
            HTMLCanvasElement.prototype.getContext = function(type, ...options) {
              return type === 'webgl2' ? null : getTestContext.call(this, type, ...options);
            };
          </script>`));
        } else response.end('<!doctype html><title>History fixture</title><p id="history-fixture">History fixture</p>');
      });
    }
  }]
});

await dev.listen();
const origin = `http://127.0.0.1:${dev.httpServer.address().port}`;
const chrome = spawn(chromePath, [
  '--headless=new', '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check',
  '--disable-background-networking', '--disable-sync', '--disable-component-update',
  '--enable-unsafe-swiftshader', '--use-angle=swiftshader', `--user-data-dir=${profile}`
], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });

const pending = new Map();
const errors = [];
let buffer = '';
let stderr = '';
let nextId = 0;
let closed;
chrome.stderr.setEncoding('utf8').on('data', (data) => { stderr = (stderr + data).slice(-6000); });
chrome.stdio[4].setEncoding('utf8').on('data', (data) => {
  buffer += data;
  for (let end = buffer.indexOf('\0'); end >= 0; end = buffer.indexOf('\0')) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (message.method === 'Runtime.exceptionThrown') {
      const details = message.params.exceptionDetails;
      errors.push(details.exception?.description || details.text);
    }
    const request = pending.get(message.id);
    if (!request) continue;
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  }
});
function rejectPending(error) {
  closed = error;
  for (const { reject, timer } of pending.values()) {
    clearTimeout(timer);
    reject(error);
  }
  pending.clear();
}
chrome.once('error', rejectPending);
chrome.once('exit', (code, signal) => rejectPending(new Error(`Chrome exited (${signal || code}). ${stderr}`)));
chrome.stdio[3].on('error', rejectPending);

function call(method, params = {}, sessionId) {
  if (closed) return Promise.reject(closed);
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Chrome timed out on ${method}. ${stderr}`));
    }, 15000);
    pending.set(id, { resolve, reject, timer });
    chrome.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
  });
}

try {
  const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
  await call('Runtime.enable', {}, sessionId);
  await call('Page.enable', {}, sessionId);

  async function evaluate(expression) {
    const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  }
  async function waitFor(expression, timeout = 30000) {
    const until = performance.now() + timeout;
    while (performance.now() < until) {
      const result = await evaluate(expression);
      if (result) return result;
      await delay(50);
    }
    throw new Error(`Page did not reach expected state: ${expression}\n${await evaluate("document.getElementById('toast')?.textContent || document.body?.innerText.slice(0, 1000)")}`);
  }
  async function navigate(url) {
    const result = await call('Page.navigate', { url }, sessionId);
    if (result.errorText) throw new Error(result.errorText);
  }
  async function importFixture() {
    await evaluate(`(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([Uint8Array.fromBase64(${JSON.stringify(source.toString('base64'))})], 'fixture.avif', { type: 'image/avif' }));
      const input = document.getElementById('file-input');
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor("document.getElementById('meta-name')?.textContent === 'fixture.avif'");
    assert.equal(await evaluate("document.querySelector('#meta-peak-nits strong').textContent"), '990 nits');
  }

  await navigate(`${origin}/tests/browser/pipeline.html`);
  const result = await waitFor('document.documentElement?.dataset.result', 60000);
  console.log(await evaluate("document.querySelector('#status').textContent"));
  assert.equal(result, 'pass', await evaluate("Array.from(document.querySelectorAll('.fail'), (entry) => entry.textContent).join('\\n')"));

  async function checkLayout(width, height, stage) {
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    const pageWidth = await evaluate('document.documentElement.scrollWidth');
    assert.ok(pageWidth <= width, `${stage} overflows at ${width}px: ${pageWidth}px`);
    if (stage === 'editor') {
      const bounds = await evaluate(`(() => {
        const { top, bottom } = document.getElementById('btn-export').getBoundingClientRect();
        return { top, bottom, height: innerHeight };
      })()`);
      assert.ok(bounds.top >= 0 && bounds.bottom <= bounds.height, `Download button is clipped at ${width} × ${height}`);
    }
  }

  await navigate(origin);
  await waitFor(appReady);
  await checkLayout(1280, 800, 'welcome');
  await checkLayout(360, 780, 'welcome');
  const example = await evaluate('Array.from(document.querySelectorAll("#select-example-scene option")).find(o => o.value.endsWith(".jxr"))?.value');
  if (example) {
    await evaluate(`(() => {
      const select = document.getElementById('select-example-scene');
      select.value = ${JSON.stringify(example)};
      select.dispatchEvent(new Event('change'));
    })()`);
    await waitFor(`document.getElementById('meta-name').textContent === ${JSON.stringify(example)}`);
    console.log('Opened a JPEG XR example.');
  } else await importFixture();
  await checkLayout(360, 780, 'editor');
  await checkLayout(1280, 800, 'editor');
  await evaluate(`(() => {
    document.getElementById('advanced-grade').open = true;
    const scroll = document.getElementById('settings-scroll');
    scroll.scrollTop = scroll.scrollHeight;
  })()`);
  await checkLayout(1024, 640, 'editor');
  await call('Emulation.clearDeviceMetricsOverride', {}, sessionId);
  console.log('Desktop and mobile layouts fit their viewport.');

  await navigate(pathToFileURL(portable).href);
  await waitFor(appReady);
  await importFixture();
  console.log('Portable HTML opens HDR AVIF from disk.');

  await navigate(`${origin}/__test__/app`);
  await waitFor(appReady);
  await evaluate("window.addEventListener('pageshow', event => { window.restoredFromCache = event.persisted; }); true");
  await navigate(`${origin}/__test__/another-page`);
  await waitFor("Boolean(document.getElementById('history-fixture'))");
  const history = await call('Page.getNavigationHistory', {}, sessionId);
  await call('Page.navigateToHistoryEntry', { entryId: history.entries[history.currentIndex - 1].id }, sessionId);
  await waitFor(appReady);
  assert.equal(await evaluate('window.restoredFromCache'), true, 'the page must be restored from the back-forward cache');
  await importFixture();
  console.log('Returning from the back-forward cache keeps the processing service available.');

  await navigate(`${origin}/__test__/no-webgl`);
  await waitFor("document.getElementById('renderer-status')?.textContent.includes('WebGL 2 is unavailable')");
  await importFixture();
  const downloadPath = join(profile, 'downloads');
  await call('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath });
  await evaluate(`(() => {
    const input = document.getElementById('file-input');
    const format = document.getElementById('select-export-format');
    format.value = 'png16pq';
    format.dispatchEvent(new Event('change'));
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.fromBase64(${JSON.stringify(source.toString('base64'))})], 'batch.avif', { type: 'image/avif' }));
    transfer.items.add(new File([transfer.files[0]], 'second.avif', { type: 'image/avif' }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor("!document.getElementById('export').inert && !document.getElementById('btn-batch-start').hidden");
  await evaluate("document.getElementById('btn-batch-start').click()");
  const deadline = performance.now() + 10_000;
  let downloaded;
  while (performance.now() < deadline) {
    try {
      downloaded = await readFile(join(downloadPath, 'Lumina.zip'));
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await delay(50);
    }
  }
  assert.ok(downloaded, 'Chrome did not download the archive');
  assert.deepEqual(Object.keys(unzipSync(downloaded)), ['batch.png', 'second.png']);
  console.log('Import and an actual ZIP download work without WebGL2.');
  assert.deepEqual(errors, [], 'Uncaught browser errors');
} finally {
  if (!closed) {
    const exit = once(chrome, 'exit').catch(() => {});
    await call('Browser.close').catch(() => chrome.kill());
    await Promise.race([exit, delay(2000)]);
    if (chrome.exitCode === null && chrome.signalCode === null) chrome.kill();
  }
  await dev.close();
  await rm(profile, { recursive: true, force: true });
}
