/**
 * ui.mjs — Browser verification for the redaction banner gate (AC5), the
 * per-exchange measurement readout (TS-UI), and the detail modal's layout and
 * framed event-stream body.
 *
 * Separate from run.mjs on purpose: run.mjs must stay dependency-free and
 * headless, while this drives a real browser. The banner gate is a DOM-level
 * conditional (web/src/App.tsx) — asserting on the built bundle's text cannot
 * tell a gated banner from an unconditional one, so the only honest check is
 * to render the page and look. The same holds for the stats columns: only a
 * rendered table shows that a measured number reached the cell.
 *
 * The theme toggle is checked for the same reason: what a click changes, and
 * whether the choice survives a reload, is only visible in the rendered page.
 *
 * The Clear Logs confirmation is here too: a dialog's focus, its Esc and
 * Cancel exits, and what is left on the table afterwards only exist in the DOM.
 *
 * So is the page width: where the top bar's row and the content start, and how
 * wide the content is, only exist in the laid-out page.
 *
 * Usage:
 *   pnpm build && node test/verify/ui.mjs
 *
 * Requires the `playwright-cli` binary (npx playwright-cli). SKIPS with exit 0
 * when it is unavailable, so this never breaks a machine that has not installed
 * it; it does NOT silently pass.
 */

import { execFileSync, spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const SERVER_ENTRY = path.join(ROOT, 'server', 'dist', 'index.js');
const MOCK = path.join(ROOT, 'test', 'mock-upstream.mjs');
const PORT = 8098;
const MOCK_PORT = 9098;
const APP_URL = `http://localhost:${PORT}/__gateway/app/`;
const CFG_URL = `http://localhost:${PORT}/__gateway/api/config`;
const SESSION = 'tap-ui-verify';

let passed = 0;
let failed = 0;

function pass(id, label, evidence) {
  passed++;
  console.log(`  ✓ ${id} ${label}\n      ${evidence}`);
}

function fail(id, label, evidence) {
  failed++;
  console.log(`  ✗ ${id} ${label}\n      ${evidence}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Run a playwright-cli subcommand. Returns stdout (trimmed). */
function pw(...args) {
  return execFileSync(
    'npx',
    ['--no-install', 'playwright-cli', `-s=${SESSION}`, ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  ).trim();
}

/**
 * Read the banner's text (null when absent) together with a positive anchor
 * proving the app actually rendered. Without the anchor, "no banner" is also
 * what a 404, a thrown bundle or a slow fetch looks like — so the absence
 * assertion in UI1 would pass on a blank page and prove nothing.
 */
function readPage() {
  const raw = pw(
    '--raw',
    'eval',
    "JSON.stringify({rendered: !!document.querySelector('.tab-btn'), banner: document.querySelector('.warning-banner') ? document.querySelector('.warning-banner').textContent : null})",
  );
  // --raw still wraps the eval result in quotes; unwrap twice.
  return JSON.parse(JSON.parse(raw));
}

/**
 * Read the /tokens-sse row's TTFT, token-count and Tok/s cells, located by
 * header text so the test does not encode the column order. `rendered` is the
 * anchor: without it, "no row" and "no page" look the same.
 */
function readStatsRow() {
  const raw = pw(
    '--raw',
    'eval',
    "JSON.stringify((function(){" +
      "var t=document.querySelector('.log-table');" +
      "if(!t)return{rendered:false};" +
      "var heads=Array.prototype.map.call(t.querySelectorAll('thead th'),function(th){return th.textContent.trim()});" +
      "var rows=Array.prototype.slice.call(t.querySelectorAll('tbody tr'));" +
      "var r=rows.filter(function(tr){return tr.cells[2]&&tr.cells[2].textContent.trim()==='/tokens-sse'})[0];" +
      "if(!r)return{rendered:true,heads:heads,row:null};" +
      "var c=Array.prototype.map.call(r.cells,function(td){return td.textContent.trim()});" +
      "return{rendered:true,heads:heads,ttft:c[heads.indexOf('TTFT')]," +
      "inTok:c[heads.indexOf('In')],outTok:c[heads.indexOf('Out')],tps:c[heads.indexOf('Tok/s')]}" +
      "})())",
  );
  return JSON.parse(JSON.parse(raw));
}

/**
 * Where the close button sits relative to the summary row: every child of the
 * row whose box intersects the button's. A screenshot is the only other way to
 * catch two absolutely-positioned things sharing a corner.
 */
function readCloseButtonOverlap() {
  const raw = pw(
    '--raw',
    'eval',
    "JSON.stringify((function(){" +
      "var btn=document.querySelector('.log-detail-close');" +
      "var row=document.querySelector('.detail-summary');" +
      "if(!btn||!row)return{found:false};" +
      "var b=btn.getBoundingClientRect();" +
      "var hits=Array.prototype.slice.call(row.children).filter(function(el){" +
      "var r=el.getBoundingClientRect();" +
      "return r.width>0&&r.height>0&&r.left<b.right&&r.right>b.left&&r.top<b.bottom&&r.bottom>b.top})" +
      ".map(function(el){return el.textContent.trim()});" +
      "return{found:true,hits:hits}" +
      "})())",
  );
  return JSON.parse(JSON.parse(raw));
}

/** The response pane's rendered body text and the labels of its buttons. */
function readResponseBody() {
  const raw = pw(
    '--raw',
    'eval',
    "JSON.stringify((function(){" +
      "var panes=document.querySelectorAll('.log-detail-modal .pane');" +
      "var p=panes[panes.length-1];" +
      "if(!p)return{found:false};" +
      "var box=p.querySelector('.code-block pre, .json-tree-block');" +
      "var labels=Array.prototype.map.call(p.querySelectorAll('.body-section-label button')," +
      "function(b){return b.textContent.trim()});" +
      "return{found:true,text:box?box.textContent:null,frames:p.querySelectorAll('.sse-frame').length," +
      "labels:labels}" +
      "})())",
  );
  return JSON.parse(JSON.parse(raw));
}

/** Click the response pane's format toggle (Raw <-> Beautify). */
function toggleResponseFormat() {
  pw(
    'eval',
    "(function(){" +
      "var panes=document.querySelectorAll('.log-detail-modal .pane');" +
      "var p=panes[panes.length-1];" +
      "if(!p)return false;" +
      "var b=Array.prototype.slice.call(p.querySelectorAll('.body-section-label button'))" +
      ".filter(function(x){var t=x.textContent.trim();return t==='Raw'||t==='Beautify'})[0];" +
      "if(b)b.click();return!!b})()",
  );
}

/** Open the /tokens-sse row's detail modal and return its stats line text. */
function readDetailStatsLine() {
  pw(
    'eval',
    "(function(){" +
      "var rows=Array.prototype.slice.call(document.querySelectorAll('.log-table tbody tr'));" +
      "var r=rows.filter(function(tr){return tr.cells[2]&&tr.cells[2].textContent.trim()==='/tokens-sse'})[0];" +
      "if(r)r.click();return!!r})()",
  );
  const raw = pw(
    '--raw',
    'eval',
    "JSON.stringify(document.querySelector('.stats-line')?document.querySelector('.stats-line').textContent:null)",
  );
  return JSON.parse(JSON.parse(raw));
}

/** Close the detail modal if open. */
function closeDetailModal() {
  pw(
    'eval',
    "(function(){var b=document.querySelector('.log-detail-close');if(b)b.click();return!!b})()",
  );
}

/** Switch to a top-level tab by its label text ('Logs' or 'Config'). */
function switchTab(label) {
  pw(
    'eval',
    `(function(){var b=Array.prototype.slice.call(document.querySelectorAll('.tab-btn'))` +
      `.filter(function(x){return x.textContent.trim()===${JSON.stringify(label)}})[0];` +
      `if(b)b.click();return!!b})()`,
  );
}

/**
 * The Clear Logs dialog (null when closed: title, body, button labels in DOM
 * order, the focused element's text), the number of log rows, and the
 * toolbar's result message. `rendered` anchors the absence checks.
 */
function readClearState() {
  const raw = pw(
    '--raw',
    'eval',
    "JSON.stringify((function(){" +
      "var t=document.querySelector('.log-table');" +
      "if(!t)return{rendered:false};" +
      "var d=document.querySelector('.dialog[role=dialog]');" +
      "var msg=document.querySelector('.toolbar-msg');" +
      "var a=document.activeElement;" +
      "return{rendered:true," +
      "dialog:d?{title:d.querySelector('.dialog-title').textContent.trim()," +
      "body:d.querySelector('.dialog-body').textContent.trim()," +
      "buttons:Array.prototype.map.call(d.querySelectorAll('button'),function(b){return b.textContent.trim()})}:null," +
      "focused:a&&a!==document.body?a.textContent.trim():null," +
      "rows:t.querySelectorAll('tbody tr:not(:has(.table-empty))').length," +
      "msg:msg?msg.textContent.trim():null}" +
      "})())",
  );
  return JSON.parse(JSON.parse(raw));
}

/** The theme toggle's label, the theme forced on <html> (null = follow system) and the page background. */
function readTheme() {
  const raw = pw(
    '--raw',
    'eval',
    "JSON.stringify((function(){" +
      "var b=document.querySelector('.theme-toggle');" +
      "return{label:b?b.getAttribute('aria-label'):null,forced:document.documentElement.getAttribute('data-theme')," +
      "bg:getComputedStyle(document.body).backgroundColor}" +
      "})())",
  );
  return JSON.parse(JSON.parse(raw));
}

/**
 * The top bar's inner row and the page container: each one's content left x
 * and content width (border box minus left and right padding), with the
 * viewport width they were measured at.
 */
function readPageWidth() {
  const raw = pw(
    '--raw',
    'eval',
    "JSON.stringify((function(){" +
      "function box(sel){var el=document.querySelector(sel);if(!el)return null;" +
      "var r=el.getBoundingClientRect(),s=getComputedStyle(el);" +
      "var pl=parseFloat(s.paddingLeft),pr=parseFloat(s.paddingRight);" +
      "return{left:r.left+pl,width:r.width-pl-pr}}" +
      "return{viewport:window.innerWidth,bar:box('.topbar-inner'),main:box('.container')}" +
      "})())",
  );
  return JSON.parse(JSON.parse(raw));
}

/** Number of log records the API currently returns (first page). */
async function countApiLogs() {
  const res = await fetch(`http://localhost:${PORT}/__gateway/api/logs?limit=50`);
  if (!res.ok) throw new Error(`GET /logs -> ${res.status}`);
  return (await res.json()).items.length;
}

/**
 * Measure bounding-rect heights and top offsets for all elements matching
 * `selector`, optionally under a forced `data-pointer` attribute on <html>.
 */
function measureControls(selector, pointerMode = null) {
  const raw = pw(
    '--raw',
    'eval',
    `JSON.stringify((function(){` +
      `var root=document.documentElement;` +
      `var prev=root.getAttribute('data-pointer');` +
      `if(${JSON.stringify(pointerMode)})root.setAttribute('data-pointer',${JSON.stringify(pointerMode)});` +
      `else root.removeAttribute('data-pointer');` +
      `var els=Array.prototype.slice.call(document.querySelectorAll(${JSON.stringify(selector)}));` +
      `var items=els.map(function(el){var r=el.getBoundingClientRect();` +
      `return{tag:el.tagName.toLowerCase(),label:(el.id||el.textContent||'').trim(),height:r.height,top:r.top}});` +
      `if(prev===null)root.removeAttribute('data-pointer');else root.setAttribute('data-pointer',prev);` +
      `return items})())`,
  );
  return JSON.parse(JSON.parse(raw));
}

function checkHeights(items, target, tolerance = 0.5) {
  if (items.length === 0) return { ok: false, detail: 'no matching controls found' };
  const heights = items.map((x) => x.height);
  const min = Math.min(...heights);
  const max = Math.max(...heights);
  const allNearTarget = heights.every((h) => Math.abs(h - target) <= tolerance);
  const allEqual = max - min <= tolerance;
  const summary = items.map((x) => `${x.tag}(${x.label})=${x.height.toFixed(1)}px`).join(', ');
  return { ok: allNearTarget && allEqual, detail: summary };
}

async function putConfig(body) {
  const res = await fetch(CFG_URL, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`PUT /config -> ${res.status}`);
}

/** Resolves once the gateway answers, or rejects after ~10s. */
function waitForGateway() {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 10_000;
    const tick = () => {
      http
        .get(`http://localhost:${PORT}/__gateway/api/config`, (res) => {
          res.resume();
          resolve();
        })
        .on('error', () => {
          if (Date.now() > deadline) reject(new Error('gateway did not start'));
          else setTimeout(tick, 200);
        });
    };
    tick();
  });
}

async function main() {
  try {
    execFileSync('npx', ['--no-install', 'playwright-cli', '--version'], {
      stdio: 'ignore',
    });
  } catch {
    console.log('\n[UI] SKIPPED — playwright-cli not available.');
    console.log('     Install with: npm install -g @playwright/cli@latest');
    process.exit(0);
  }

  await fs.access(SERVER_ENTRY).catch(() => {
    console.error('[UI] server/dist not built. Run `pnpm build` first.');
    process.exit(1);
  });

  // Isolated data dir so this never touches the developer's config.json or logs/.
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tap-ui-'));
  const server = spawn('node', [SERVER_ENTRY], {
    env: { ...process.env, PORT: String(PORT), TAP_DATA_DIR: dataDir },
    stdio: 'ignore',
  });
  // An upstream that reports token usage, so the stats columns have something
  // real to show — the numbers must come from a genuine exchange, not a fixture.
  const mock = spawn('node', [MOCK, String(MOCK_PORT)], { stdio: 'ignore' });

  try {
    await waitForGateway();
    console.log('\n[UI] Redaction banner gate (AC5)');

    pw('open', APP_URL);
    await sleep(1500);

    // UI1 — a fresh install defaults to redaction on, so no banner. The
    // `rendered` anchor is what makes the absence meaningful.
    const on = readPage();
    if (on.rendered && on.banner === null) {
      pass('UI1', 'Redaction ON (schema default) -> banner absent', 'app rendered, no .warning-banner node');
    } else if (!on.rendered) {
      fail('UI1', 'Redaction ON (schema default) -> banner absent',
        'app did not render (no .tab-btn) — absence of banner proves nothing here');
    } else {
      fail('UI1', 'Redaction ON (schema default) -> banner absent', `banner rendered: ${JSON.stringify(on.banner)}`);
    }

    // UI2 — turning redaction off must bring the warning back.
    await putConfig({ redact: { enabled: false } });
    pw('reload');
    await sleep(1500);
    const offText = readPage().banner;
    if (offText !== null && offText.includes('Redaction is off')) {
      pass('UI2', 'Redaction OFF -> banner present', JSON.stringify(offText));
    } else {
      fail('UI2', 'Redaction OFF -> banner present', `got ${JSON.stringify(offText)}`);
    }

    // UI3 — a failed config fetch must FAIL CLOSED: unknown state still warns.
    pw('route', '**/__gateway/api/config', '--status=500');
    pw('reload');
    await sleep(1500);
    const errText = readPage().banner;
    if (errText !== null && errText.includes('redaction state unknown')) {
      pass('UI3', 'Config fetch fails -> banner present (fail closed)', JSON.stringify(errText));
    } else {
      fail('UI3', 'Config fetch fails -> banner present (fail closed)', `got ${JSON.stringify(errText)}`);
    }
    pw('unroute');

    console.log('\n[UI] Measurement readout + detail modal');

    // One real exchange through the gateway to a usage-reporting upstream.
    await putConfig({ baseUrl: `http://localhost:${MOCK_PORT}` });
    const exchange = await fetch(`http://localhost:${PORT}/tokens-sse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"stream":true}',
    });
    await exchange.text();
    await sleep(300);
    pw('reload');
    await sleep(1500);

    // UI4 — the log table shows that exchange's TTFT, token counts and rate.
    const row = readStatsRow();
    const cells = `TTFT=${JSON.stringify(row.ttft)} In=${JSON.stringify(row.inTok)} ` +
      `Out=${JSON.stringify(row.outTok)} Tok/s=${JSON.stringify(row.tps)}`;
    if (!row.rendered) {
      fail('UI4', 'Log table shows TTFT, token counts + Tok/s', 'log table did not render');
    } else if (row.row === null) {
      fail('UI4', 'Log table shows TTFT, token counts + Tok/s',
        `no /tokens-sse row; headers=${JSON.stringify(row.heads)}`);
    } else if (/^\d+ms$/.test(row.ttft) && row.inTok === '25' && row.outTok === '120' &&
        Number(row.tps) > 0) {
      pass('UI4', 'Log table shows TTFT, token counts + Tok/s', cells);
    } else {
      fail('UI4', 'Log table shows TTFT, token counts + Tok/s',
        `${cells} headers=${JSON.stringify(row.heads)}`);
    }

    // UI5 — the detail modal reads duration and TTFT off one line, with the
    // token counts behind the rate. Opens the modal for UI6 and UI7.
    const line = readDetailStatsLine();
    if (line !== null && /Duration: \d+ms/.test(line) && line.includes('TTFT:') &&
        line.includes('In: 25 tok') && line.includes('Out: 120 tok') && line.includes('tok/s')) {
      pass('UI5', 'Detail line carries duration, TTFT, token counts and rate', JSON.stringify(line));
    } else {
      fail('UI5', 'Detail line carries duration, TTFT, token counts and rate',
        `got ${JSON.stringify(line)}`);
    }

    // UI6 — nothing in the summary row sits under the close button.
    const overlap = readCloseButtonOverlap();
    if (!overlap.found) {
      fail('UI6', 'Close button overlaps nothing', 'close button or summary row not rendered');
    } else if (overlap.hits.length === 0) {
      pass('UI6', 'Close button overlaps nothing', 'no summary-row child intersects its box');
    } else {
      fail('UI6', 'Close button overlaps nothing', `overlapped by ${JSON.stringify(overlap.hits)}`);
    }

    // UI7 — the captured event stream reads as frames whose JSON payload is a
    // tree (one frame per event, `data:` no longer raw text), and the toggle
    // puts the recorded bytes back.
    const beautified = readResponseBody();
    if (!beautified.found || beautified.text === null) {
      fail('UI7', 'SSE frames render JSON trees, toggle restores raw',
        `response pane body not rendered: ${JSON.stringify(beautified)}`);
    } else if (beautified.frames !== 5 || !beautified.text.includes('event: message_start') ||
        !beautified.text.includes('message_start') ||
        beautified.text.includes('data: {"type":"message_start"')) {
      fail('UI7', 'SSE frames render JSON trees, toggle restores raw',
        `not framed: frames=${beautified.frames} ` +
        `${JSON.stringify(beautified.text.slice(0, 160))} labels=${JSON.stringify(beautified.labels)}`);
    } else {
      toggleResponseFormat();
      await sleep(300);
      const rawBody = readResponseBody();
      if (rawBody.text !== null && rawBody.frames === 0 &&
          rawBody.text.includes('data: {"type":"message_start"')) {
        pass('UI7', 'SSE frames render JSON trees, toggle restores raw',
          `frames=${beautified.frames} tree=${JSON.stringify(beautified.text.slice(0, 80))} ` +
          `raw=${JSON.stringify(rawBody.text.slice(0, 80))}`);
      } else {
        fail('UI7', 'SSE frames render JSON trees, toggle restores raw',
          `toggle did not restore raw: ${JSON.stringify(rawBody)}`);
      }
    }

    console.log('\n[UI] Control heights (joy design)');

    // UI8 — same-row Logs toolbar buttons are 30px and equal height, and Config
    // inputs + action buttons are 30px and equal height (desktop).
    closeDetailModal();
    await sleep(200);
    const logsBtns = measureControls('.logs-toolbar button');
    const logsTops = logsBtns.map((x) => x.top);
    const logsSameRow = logsBtns.length >= 2 && Math.max(...logsTops) - Math.min(...logsTops) <= 1;
    const logsCheck = checkHeights(logsBtns, 30);

    switchTab('Config');
    await sleep(300);
    const cfgControls = measureControls('.config-form input[type="text"], .config-form input[type="number"], .config-form select, .form-actions button');
    const cfgBtns = cfgControls.filter((x) => x.tag === 'button');
    const cfgInputs = cfgControls.filter((x) => x.tag === 'input' || x.tag === 'select');
    const cfgBtnsSameRow = cfgBtns.length >= 2 &&
      Math.max(...cfgBtns.map((x) => x.top)) - Math.min(...cfgBtns.map((x) => x.top)) <= 1;
    const cfgCheck = checkHeights(cfgControls, 30);

    if (logsSameRow && logsCheck.ok && cfgInputs.length > 0 && cfgBtnsSameRow && cfgCheck.ok) {
      pass('UI8', 'Same-row buttons and form inputs are 30px and equal height (desktop)',
        `logs: [${logsCheck.detail}]; config: [${cfgCheck.detail}]`);
    } else {
      fail('UI8', 'Same-row buttons and form inputs are 30px and equal height (desktop)',
        `logsSameRow=${logsSameRow} logs=[${logsCheck.detail}] cfgInputs=${cfgInputs.length} cfgBtnsSameRow=${cfgBtnsSameRow} config=[${cfgCheck.detail}]`);
    }

    // UI9 — coarse pointer (data-pointer="coarse") scales inputs and buttons
    // together to 44px and keeps them equal height.
    const coarseControls = measureControls(
      '.config-form input[type="text"], .config-form input[type="number"], .config-form select, .form-actions button',
      'coarse',
    );
    const coarseCheck = checkHeights(coarseControls, 44);
    if (coarseControls.length >= 2 && coarseCheck.ok) {
      pass('UI9', 'Coarse pointer scales inputs and buttons to 44px equally',
        `config(coarse): [${coarseCheck.detail}]`);
    } else {
      fail('UI9', 'Coarse pointer scales inputs and buttons to 44px equally',
        `config(coarse): [${coarseCheck.detail}]`);
    }

    console.log('\n[UI] Clear Logs confirmation');

    // UI10 — Clear Logs asks first: a dialog that names what it deletes, Cancel
    // on the left and focused, the destructive button on the right. Esc and
    // Cancel both close it and leave every log in place.
    switchTab('Logs');
    await sleep(1000);
    const before = readClearState();
    pw('click', '.logs-toolbar .btn-danger');
    await sleep(300);
    const opened = readClearState();
    pw('press', 'Escape');
    await sleep(300);
    const afterEsc = readClearState();
    pw('click', '.logs-toolbar .btn-danger');
    await sleep(300);
    pw('click', '.dialog .btn:not(.btn-danger-solid)');
    await sleep(300);
    const afterCancel = readClearState();
    const apiAfterCancel = await countApiLogs();
    const dialogOk = opened.dialog !== null &&
      opened.dialog.body === 'All request logs will be deleted. This cannot be undone.' &&
      JSON.stringify(opened.dialog.buttons) === JSON.stringify(['Cancel', 'Clear Logs']) &&
      opened.focused === 'Cancel';
    const keptOk = before.rows > 0 && afterEsc.dialog === null && afterEsc.focused === 'Clear Logs' &&
      afterCancel.dialog === null && afterCancel.rows === before.rows && apiAfterCancel > 0;
    if (before.rendered && dialogOk && keptOk) {
      pass('UI10', 'Clear Logs asks in a dialog; Esc and Cancel keep the logs',
        `dialog=${JSON.stringify(opened.dialog)} focused=${JSON.stringify(opened.focused)}; ` +
        `rows before=${before.rows} afterEsc=${afterEsc.rows} afterCancel=${afterCancel.rows} api=${apiAfterCancel}`);
    } else {
      fail('UI10', 'Clear Logs asks in a dialog; Esc and Cancel keep the logs',
        `before=${JSON.stringify(before)} opened=${JSON.stringify(opened)} ` +
        `afterEsc=${JSON.stringify(afterEsc)} afterCancel=${JSON.stringify(afterCancel)} api=${apiAfterCancel}`);
    }

    // UI11 — confirming deletes everything and says so in place.
    const files = (await fs.readdir(path.join(dataDir, 'logs'))).filter((f) => f.endsWith('.jsonl')).length;
    const expectedMsg = 'Request logs cleared.';
    pw('click', '.logs-toolbar .btn-danger');
    await sleep(300);
    pw('click', '.dialog .btn-danger-solid');
    await sleep(800);
    const cleared = readClearState();
    const apiAfterClear = await countApiLogs();
    if (files > 0 && cleared.dialog === null && cleared.rows === 0 && cleared.msg === expectedMsg &&
        apiAfterClear === 0) {
      pass('UI11', 'Confirming clears every log and says so in place',
        `msg=${JSON.stringify(cleared.msg)} rows=${cleared.rows} api=${apiAfterClear}`);
    } else {
      fail('UI11', 'Confirming clears every log and says so in place',
        `expected ${JSON.stringify(expectedMsg)}; got ${JSON.stringify(cleared)} api=${apiAfterClear}`);
    }

    console.log('\n[UI] Theme toggle');

    // UI12 — System → Light → Dark → System, and a manual choice survives a reload.
    const themeStart = readTheme();
    pw('click', '.theme-toggle');
    const themeLight = readTheme();
    pw('click', '.theme-toggle');
    const themeDark = readTheme();
    pw('reload');
    await sleep(1500);
    const themeReloaded = readTheme();
    pw('click', '.theme-toggle');
    const themeEnd = readTheme();
    const themeOk = themeStart.label === 'Theme: System' && themeStart.forced === null &&
      themeLight.label === 'Theme: Light' && themeLight.forced === 'light' &&
      themeDark.label === 'Theme: Dark' && themeDark.forced === 'dark' && themeDark.bg !== themeLight.bg &&
      JSON.stringify(themeReloaded) === JSON.stringify(themeDark) &&
      JSON.stringify(themeEnd) === JSON.stringify(themeStart);
    const themeDetail = [themeStart, themeLight, themeDark, themeReloaded, themeEnd]
      .map((t) => `${t.label} ${t.bg}`).join(' | ');
    if (themeOk) {
      pass('UI12', 'Theme cycles System, Light, Dark and survives a reload', themeDetail);
    } else {
      fail('UI12', 'Theme cycles System, Light, Dark and survives a reload', themeDetail);
    }

    console.log('\n[UI] Page width (joy design)');

    // UI13 — a wide page at 1920px: the top bar's row and the content start at
    // the same x, and both are 1232px wide (--joy-page-max 1280 minus the two
    // 24px gutters).
    pw('resize', '1920', '1000');
    await sleep(300);
    const width = readPageWidth();
    const widthDetail = `viewport=${width.viewport} ` +
      `bar=${width.bar ? `left ${width.bar.left} width ${width.bar.width}` : 'missing'} ` +
      `main=${width.main ? `left ${width.main.left} width ${width.main.width}` : 'missing'}`;
    if (width.viewport === 1920 && width.bar !== null && width.main !== null &&
        Math.abs(width.bar.left - width.main.left) <= 0.5 &&
        Math.abs(width.main.width - 1232) <= 0.5 && Math.abs(width.bar.width - 1232) <= 0.5) {
      pass('UI13', 'Top bar and content share a left edge; content is 1232px at 1920', widthDetail);
    } else {
      fail('UI13', 'Top bar and content share a left edge; content is 1232px at 1920', widthDetail);
    }
  } catch (e) {
    fail('UI', 'browser verification', String(e));
  } finally {
    try {
      pw('close');
    } catch {
      /* browser may already be gone */
    }
    server.kill();
    mock.kill();
    await fs.rm(dataDir, { recursive: true, force: true });
  }

  console.log(`\n=== UI RESULT: PASS ${passed} | FAIL ${failed} ===`);
  process.exit(failed === 0 ? 0 : 1);
}

main();
