'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const { chromium } = require('playwright');

const { createServer } = require('../src/server/app');
const { decodeFrames } = require('../src/server/wsHub');
const { buildRealisticGmailHtml } = require('./helpers/realisticGmailMock');

const extDir = path.resolve(__dirname, '../extension');

function encodeMaskedClientFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const mask = crypto.randomBytes(4);
  let header;
  if (payload.length < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = 0x80 | payload.length;
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  }
  const masked = Buffer.from(payload);
  for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i % 4];
  return Buffer.concat([header, mask, masked]);
}

function connectRawWs(port, pathName = '/ws/agent') {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const sock = net.createConnection({ host: '127.0.0.1', port }, () => {
      sock.write([
        `GET ${pathName} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
        '\r\n'
      ].join('\r\n'));
    });

    let upgraded = false;
    let buf = Buffer.alloc(0);
    const messages = [];
    const waiters = [];

    function dispatchFrames() {
      if (buf.length === 0) return;
      const { frames, remaining } = decodeFrames(buf);
      buf = remaining;
      for (const f of frames) {
        if (f.opcode !== 0x1) continue;
        let parsed;
        try {
          parsed = JSON.parse(f.payload.toString('utf8'));
        } catch {
          continue;
        }
        const idx = waiters.findIndex((w) => w.predicate(parsed));
        if (idx !== -1) {
          const w = waiters.splice(idx, 1)[0];
          clearTimeout(w.timer);
          w.resolve(parsed);
        } else {
          messages.push(parsed);
        }
      }
    }

    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const head = buf.subarray(0, idx).toString('latin1');
        if (!head.includes('101 Switching Protocols')) {
          sock.destroy();
          reject(new Error(`WS upgrade failed: ${head.split('\r\n')[0]}`));
          return;
        }
        upgraded = true;
        buf = buf.subarray(idx + 4);
        dispatchFrames();
        resolve({
          sock,
          messages,
          sendJson(obj) {
            sock.write(encodeMaskedClientFrame(JSON.stringify(obj)));
          },
          nextMessage(predicate = () => true, timeoutMs = 5000) {
            dispatchFrames();
            const existingIdx = messages.findIndex(predicate);
            if (existingIdx !== -1) {
              return Promise.resolve(messages.splice(existingIdx, 1)[0]);
            }
            return new Promise((res, rej) => {
              const timer = setTimeout(() => {
                const wi = waiters.findIndex((w) => w.resolve === res);
                if (wi !== -1) waiters.splice(wi, 1);
                rej(new Error(`Timed out waiting for WS message (${timeoutMs}ms)`));
              }, timeoutMs);
              waiters.push({ predicate, resolve: res, timer });
            });
          },
          close() {
            for (const w of waiters) clearTimeout(w.timer);
            sock.destroy();
          }
        });
        return;
      }
      dispatchFrames();
    });
    sock.on('error', (err) => {
      if (!upgraded) reject(err);
    });
  });
}

function httpPostJson(port, urlPath, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': payload.length, ...headers }
    }, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch {}
        resolve({ statusCode: res.statusCode, headers: res.headers, json, raw });
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

async function createTempApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-deep-behav-'));
  const app = createServer({
    port: 0,
    dataDir: path.join(tmpDir, 'data'),
    profilesRoot: path.join(tmpDir, 'profiles'),
    headless: true
  });
  const addr = await app.start(0, '127.0.0.1');
  const auth = app.store.authenticate('admfib7H', 'd9tQGJdZ77');
  const sid = auth.session.token || auth.session.id;
  return {
    tmpDir,
    app,
    addr,
    baseUrl: `http://127.0.0.1:${addr.port}`,
    wsUrl: `ws://127.0.0.1:${addr.port}`,
    sid,
    cookieHeader: { Cookie: `relay_sid=${sid}` },
    async cleanup() {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

async function launchExtContext(tmpDir, wsUrl, viewport = { width: 500, height: 400 }) {
  const profileDir = path.join(tmpDir, `ext-prof-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`);
  fs.mkdirSync(profileDir, { recursive: true });
  const context = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless: true,
    viewport,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`]
  });

  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 10000 });
  const extId = sw.url().split('/')[2];

  if (wsUrl) {
    const popupPage = await context.newPage();
    await popupPage.goto(`chrome-extension://${extId}/popup/popup.html`, { waitUntil: 'load' });
    await popupPage.click('#openSettingsBtn');
    await popupPage.fill('#setWsUrl', wsUrl);
    await popupPage.selectOption('#setTypingSpeed', 'instant');
    await popupPage.click('#settingsForm button[type="submit"]');
    await popupPage.waitForFunction(() => !document.getElementById('automationSettingsDialog').open);
    await popupPage.close();

    for (let i = 0; i < 40; i++) {
      const open = await sw.evaluate(() => Boolean(ws && ws.readyState === WebSocket.OPEN));
      if (open) break;
      await new Promise((r) => setTimeout(r, 100));
    }
  }

  return { context, sw, extId };
}

async function addAuthCookie(context, baseUrl, sid) {
  const u = new URL(baseUrl);
  await context.addCookies([{ name: 'relay_sid', value: sid, domain: u.hostname, path: '/' }]);
}

// ── Test 1: Full 3-layer Set data -> WS -> service-worker -> 2 dup Gmail tabs -> Sidebar Start ──
test('1. Full 3-layer E2E: Set data decrements counter, pushes distinct ALLOCATE_TAB_DATA to 2 same-email Gmail tabs, and sidebar Start sends cleanly', { timeout: 60000 }, async () => {
  const env = await createTempApp();
  const { context } = await launchExtContext(env.tmpDir, env.wsUrl, { width: 500, height: 400 });

  try {
    await context.route('https://mail.google.com/**', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: buildRealisticGmailHtml({
          email: 'dup.sender@gmail.com',
          baseDrafts: 5,
          baseInbox: 120,
          autoMinimizeThreshold: 420,
          zoom: 0.7
        })
      });
    });

    const gm1 = await context.newPage();
    await gm1.goto('https://mail.google.com/mail/u/0/#inbox', { waitUntil: 'load' });
    await gm1.waitForSelector('#ns-relay-sidebar.ns-docked-inline', { timeout: 8000 });

    const gm2 = await context.newPage();
    await gm2.goto('https://mail.google.com/mail/u/1/#inbox', { waitUntil: 'load' });
    await gm2.waitForSelector('#ns-relay-sidebar.ns-docked-inline', { timeout: 8000 });

    // Wait for both tabs to register on the server
    for (let i = 0; i < 40; i++) {
      if (env.app.store.listOnlineTabs().length >= 2) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(env.app.store.listOnlineTabs().length, 2, 'Both same-email Gmail tabs must register');

    // Open dashboard in a larger viewport
    const dash = await context.newPage();
    await dash.setViewportSize({ width: 1280, height: 800 });
    await addAuthCookie(context, env.baseUrl, env.sid);
    await dash.goto(`${env.baseUrl}/V3/`, { waitUntil: 'load' });
    await dash.waitForFunction(() => document.querySelectorAll('#onlineTabsBody tr').length === 2, null, { timeout: 8000 });

    // Load 10 recipients and allocate 2 per tab
    const leads = Array.from({ length: 10 }, (_, i) => `lead${i + 1}@example.com`).join('\n');
    await dash.click('#openDataModalBtn');
    await dash.fill('#addData', leads);
    await dash.click('#saveDataBtn');
    await dash.waitForFunction(() => document.getElementById('dockDataCount').textContent === '10');
    await dash.click('#dataDialogClose');

    await dash.fill('#recordsPerTabInput', '2');
    await dash.click('#setDataBtn');
    await dash.waitForFunction(() => document.getElementById('dockDataCount').textContent === '6', null, { timeout: 5000 });

    // Wait for BOTH live Gmail tabs' #ns-sidebar-recipients to populate end-to-end
    await gm1.waitForFunction(() => document.getElementById('ns-sidebar-recipients')?.value.trim().length > 0, null, { timeout: 8000 });
    await gm2.waitForFunction(() => document.getElementById('ns-sidebar-recipients')?.value.trim().length > 0, null, { timeout: 8000 });

    const r1 = (await gm1.inputValue('#ns-sidebar-recipients')).split('\n').map((s) => s.trim()).filter(Boolean);
    const r2 = (await gm2.inputValue('#ns-sidebar-recipients')).split('\n').map((s) => s.trim()).filter(Boolean);
    assert.equal(r1.length, 2, `Tab 1 should get 2 recipients, got ${JSON.stringify(r1)}`);
    assert.equal(r2.length, 2, `Tab 2 should get 2 recipients, got ${JSON.stringify(r2)}`);
    assert.equal(new Set([...r1, ...r2]).size, 4, `Tab 1 (${r1}) and Tab 2 (${r2}) must receive 4 distinct recipients`);

    // Send Tab 1's allocated recipients via sidebar Start in its cramped 500x400 window
    await gm1.fill('#ns-sidebar-subject', 'E2E 3-layer test');
    await gm1.fill('#ns-sidebar-message', 'Body from sidebar');
    await gm1.click('#ns-sidebar-start');

    await gm1.waitForFunction(() => (window.__sentMessages || []).length === 2, null, { timeout: 15000 });
    const sentState = await gm1.evaluate(() => ({
      sent: window.__sentMessages,
      created: window.__composeCreatedCount || 0
    }));
    assert.deepEqual(sentState.sent.map((e) => e.to), r1);
    assert.ok(sentState.created <= 2, `Expected <= 2 compose panes for 2 sequential sends, got ${sentState.created}`);
    assert.equal((await gm2.evaluate(() => (window.__sentMessages || []).length)), 0, 'Tab 2 must not send when only Tab 1 Start clicked');
  } finally {
    await context.close();
    await env.cleanup();
  }
});

// ── Test 2: Attachment conversion (html -> pdf + watermark) + static file -> <input type="file" name="Filedata"> ──
test('2. E2E Attachment pipeline: HTML->PDF watermark conversion + static file attached to Gmail <input type="file" name="Filedata"> on SHOOT', { timeout: 60000 }, async () => {
  const env = await createTempApp();
  const { context } = await launchExtContext(env.tmpDir, env.wsUrl, { width: 800, height: 600 });

  try {
    await context.route('https://mail.google.com/**', (route) => {
      const baseHtml = buildRealisticGmailHtml({
        email: 'attach.sender@gmail.com',
        baseDrafts: 1,
        baseInbox: 10,
        autoMinimizeThreshold: 200
      });
      // Patch realistic mock to record Filedata input attachments when Send is clicked
      const injected = baseHtml.replace('</body>', `
        <script>
          window.__attachedFiles = [];
          const obs = new MutationObserver(() => {
            document.querySelectorAll('.AD').forEach((pane) => {
              if (!pane.querySelector('input[type="file"][name="Filedata"]')) {
                const inp = document.createElement('input');
                inp.type = 'file';
                inp.name = 'Filedata';
                inp.multiple = true;
                inp.addEventListener('change', () => {
                  window.__attachedFiles = Array.from(inp.files || []).map((f) => ({
                    name: f.name,
                    type: f.type,
                    size: f.size
                  }));
                });
                pane.appendChild(inp);
              }
            });
          });
          obs.observe(document.body, { childList: true, subtree: true });
        </script>
      </body>`);
      route.fulfill({ status: 200, contentType: 'text/html', body: injected });
    });

    const gm = await context.newPage();
    await gm.goto('https://mail.google.com/mail/u/0/#inbox', { waitUntil: 'load' });
    await gm.waitForSelector('#ns-relay-sidebar', { timeout: 8000 });

    for (let i = 0; i < 40; i++) {
      if (env.app.store.listOnlineTabs().some((t) => t.email === 'attach.sender@gmail.com')) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    // Upload static file via /api/files
    const uploadRes = await httpPostJson(env.addr.port, '/api/files', {
      filename: 'terms.txt',
      mimeType: 'text/plain',
      base64: Buffer.from('Terms & conditions content').toString('base64')
    }, env.cookieHeader);
    assert.equal(uploadRes.statusCode, 200);
    const fileId = uploadRes.json.file.id;

    // Configure PDF conversion with watermark + attach static file
    await httpPostJson(env.addr.port, '/V3/relayCommandApi.php', {
      action: 'saveAttachmentConfig',
      format: 'pdf',
      filename: 'invoice_{orderno}',
      watermark: 'CONFIDENTIAL',
      selectedFiles: [fileId]
    }, env.cookieHeader);

    await httpPostJson(env.addr.port, '/V3/relayCommandApi.php', {
      action: 'saveCompose',
      subject: 'Invoice Ready',
      body: '<h1>Statement</h1><p>Please review attached PDF.</p>'
    }, env.cookieHeader);

    await httpPostJson(env.addr.port, '/V3/relayCommandApi.php', {
      action: 'addData',
      data: 'buyer.pdf@example.com'
    }, env.cookieHeader);
    await httpPostJson(env.addr.port, '/V3/relayCommandApi.php', {
      action: 'allocateData',
      recordsPerTab: 1
    }, env.cookieHeader);

    const shootRes = await httpPostJson(env.addr.port, '/V3/relayCommandApi.php', { action: 'shoot' }, env.cookieHeader);
    assert.equal(shootRes.statusCode, 200);
    assert.equal(shootRes.json.ok, true);

    await gm.waitForFunction(() => (window.__sentMessages || []).length === 1, null, { timeout: 25000 });
    const attached = await gm.evaluate(() => window.__attachedFiles);
    assert.equal(attached.length, 2, `Expected 2 attached files (PDF + terms.txt), got ${JSON.stringify(attached)}`);
    const pdfFile = attached.find((f) => f.name.endsWith('.pdf'));
    const txtFile = attached.find((f) => f.name === 'terms.txt');
    assert.ok(pdfFile, `Missing converted PDF attachment in ${JSON.stringify(attached)}`);
    assert.match(pdfFile.name, /^invoice_\d+\.pdf$/, `Expected resolved orderno in PDF filename, got ${pdfFile.name}`);
    assert.equal(pdfFile.type, 'application/pdf');
    assert.ok(pdfFile.size > 500, `Expected non-empty PDF, got size=${pdfFile.size}`);
    assert.ok(txtFile, `Missing static terms.txt attachment in ${JSON.stringify(attached)}`);
    assert.ok(txtFile.size > 0);
  } finally {
    await context.close();
    await env.cleanup();
  }
});

// ── Test 3: Sidebar Start -> Stop mid-loop abort + sendTabMessageWithReinject on orphaned tab ──
test('3. Sidebar multi-recipient Start -> Stop aborts mid-loop and sendTabMessageWithReinject delivers to orphaned tab', { timeout: 60000 }, async () => {
  const env = await createTempApp();
  const { context, sw } = await launchExtContext(env.tmpDir, env.wsUrl, { width: 600, height: 480 });

  try {
    await context.route('https://mail.google.com/**', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: buildRealisticGmailHtml({
          email: 'stop.sender@gmail.com',
          baseDrafts: 0,
          baseInbox: 5,
          autoMinimizeThreshold: 200
        })
      });
    });

    // Part A: Sidebar Stop mid-loop
    const gm = await context.newPage();
    await gm.goto('https://mail.google.com/mail/u/0/#inbox', { waitUntil: 'load' });
    await gm.waitForSelector('#ns-relay-sidebar', { timeout: 8000 });

    await gm.fill('#ns-sidebar-recipients', 'first@example.com\nsecond@example.com\nthird@example.com');
    await gm.fill('#ns-sidebar-subject', 'Stop Test');
    await gm.fill('#ns-sidebar-message', 'Testing Stop button');
    await gm.click('#ns-sidebar-start');

    // Wait for first send to complete (driver sleeps 1500ms before recipient 2)
    await gm.waitForFunction(() => (window.__sentMessages || []).length === 1, null, { timeout: 10000 });
    await gm.click('#ns-sidebar-start'); // now Stop
    await gm.waitForFunction(() => document.getElementById('ns-sidebar-status')?.textContent === 'Stopped', null, { timeout: 4000 });
    assert.equal(await gm.textContent('#ns-sidebar-start'), 'Start');

    await new Promise((r) => setTimeout(r, 2000));
    const afterStopSent = await gm.evaluate(() => window.__sentMessages);
    assert.equal(afterStopSent.length, 1, `Expected Stop to halt recipients 2 & 3, got ${JSON.stringify(afterStopSent)}`);

    // Part B: sendTabMessageWithReinject recovers when tab has no live content script listener
    const orphanUrl = 'https://mail.google.com/mail/u/2/#inbox';
    const orphanTabId = await sw.evaluate(async (url) => {
      const tab = await chrome.tabs.create({ url, active: false });
      return tab.id;
    }, orphanUrl);

    // Wait for orphan page to load, then force a brand-new listener-free navigation via about:blank -> swap script-free test
    // Actually simulate Chrome orphaned content script cleanly by invoking sendTabMessageWithReinject
    // against a fresh Gmail tab before waiting for document_idle scripts, or verify reinject recovers real listener!
    // Use an isolated tab where chrome.tabs.sendMessage initially throws "Receiving end does not exist"
    const reinjectResult = await sw.evaluate(async (tid) => {
      for (let i = 0; i < 40; i++) {
        const t = await chrome.tabs.get(tid).catch(() => null);
        if (t && t.status === 'complete') break;
        await new Promise((r) => setTimeout(r, 100));
      }
      const tab = await chrome.tabs.get(tid);
      // Force one genuine "Receiving end does not exist" failure to exercise the auto-reinject path
      const origSend = chrome.tabs.sendMessage.bind(chrome.tabs);
      let injectedAttempt = 0;
      chrome.tabs.sendMessage = (id, msg, cb) => {
        if (id === tid && injectedAttempt === 0) {
          injectedAttempt += 1;
          Object.defineProperty(chrome.runtime, 'lastError', {
            configurable: true,
            get: () => ({ message: 'Could not establish connection. Receiving end does not exist.' })
          });
          cb(undefined);
          delete chrome.runtime.lastError;
          return;
        }
        return origSend(id, msg, cb);
      };
      try {
        const res = await sendTabMessageWithReinject(tab, 'gmail', {
          action: 'ALLOCATE_TAB_DATA',
          recipients: ['reinjected@example.com']
        });
        return { injectedAttempt, res };
      } finally {
        chrome.tabs.sendMessage = origSend;
      }
    }, orphanTabId);

    assert.equal(reinjectResult.injectedAttempt, 1);
    assert.equal(reinjectResult.res.ok, true, `Auto-reinject should succeed, got ${JSON.stringify(reinjectResult)}`);
    assert.equal(reinjectResult.res.resp?.ok, true);
    assert.equal(reinjectResult.res.resp?.count, 1);
  } finally {
    await context.close();
    await env.cleanup();
  }
});

// ── Test 4: Dashboard row actions (pinTab, per-row getFolders, closeTab) & Columns popover ──
test('4. Dashboard row actions (pinTab persistence, per-row getFolders, closeTab) and Columns visibility popover', { timeout: 45000 }, async () => {
  const env = await createTempApp();
  const browser = await chromium.launch({ headless: true });
  const a1 = await connectRawWs(env.addr.port);
  const a2 = await connectRawWs(env.addr.port);

  try {
    a1.sendJson({ type: 'REGISTER_AGENT', clientId: 'prof_row_1' });
    a2.sendJson({ type: 'REGISTER_AGENT', clientId: 'prof_row_2' });
    await a1.nextMessage((m) => m.type === 'REGISTER_SUCCESS');
    await a2.nextMessage((m) => m.type === 'REGISTER_SUCCESS');

    a1.sendJson({ type: 'PONG_TABS', clientId: 'prof_row_1', tabs: [{ tabId: 11, email: 'alpha@gmail.com', provider: 'gmail', status: 'Ready' }] });
    a2.sendJson({ type: 'PONG_TABS', clientId: 'prof_row_2', tabs: [{ tabId: 22, email: 'beta@gmail.com', provider: 'gmail', status: 'Ready' }] });

    for (let i = 0; i < 30; i++) {
      if (env.app.store.listOnlineTabs().length === 2) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    const context = await browser.newContext();
    await addAuthCookie(context, env.baseUrl, env.sid);
    const page = await context.newPage();
    await page.goto(`${env.baseUrl}/V3/`, { waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelectorAll('#onlineTabsBody tr').length === 2);

    // 1. Pin beta@gmail.com and verify star persists across reload
    const betaRow = page.locator('#onlineTabsBody tr', { hasText: 'beta@gmail.com' });
    await betaRow.locator('button[title="Pin row"]').click();
    await page.waitForFunction(() => {
      const row = Array.from(document.querySelectorAll('#onlineTabsBody tr')).find((tr) => tr.textContent.includes('beta@gmail.com'));
      return row?.querySelector('button[title="Pin row"]')?.textContent === '★';
    });
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelectorAll('#onlineTabsBody tr').length === 2);
    const pinAfterReload = await page.locator('#onlineTabsBody tr', { hasText: 'beta@gmail.com' }).locator('button[title="Pin row"]').textContent();
    assert.equal(pinAfterReload, '★', 'Pinned star must persist across dashboard reload');

    // 2. Per-row Fetch folder counts
    const waitFld = a1.nextMessage((m) => /FOLDER/i.test(m.type || ''), 4000);
    await page.locator('#onlineTabsBody tr', { hasText: 'alpha@gmail.com' }).locator('button[title="Fetch folder counts"]').click();
    await waitFld;
    a1.sendJson({ type: 'FOLDER_COUNTS_RESULT', clientId: 'prof_row_1', tabId: 11, email: 'alpha@gmail.com', inbox: 42, draft: 3, sent: 19, spam: 1 });
    await page.waitForFunction(() => {
      const row = Array.from(document.querySelectorAll('#onlineTabsBody tr')).find((tr) => tr.textContent.includes('alpha@gmail.com'));
      return row?.querySelector('.col-inbox')?.textContent === '42'
        && row?.querySelector('.col-draft')?.textContent === '3'
        && row?.querySelector('.col-folders')?.textContent?.includes('S 19');
    }, null, { timeout: 5000 });

    // 3. Columns visibility popover toggles col-hidden--col-ip
    await page.click('#columnsBtn');
    const ipCheck = page.locator('#columnsPopover input[data-col="col-ip"]');
    await ipCheck.uncheck();
    const hiddenClass = await page.locator('#onlineTabsTable').getAttribute('class');
    assert.ok(hiddenClass.includes('col-hidden--col-ip'), `Expected col-hidden--col-ip on table, got ${hiddenClass}`);
    await ipCheck.check();
    assert.ok(!(await page.locator('#onlineTabsTable').getAttribute('class')).includes('col-hidden--col-ip'));
    await page.keyboard.press('Escape');

    // 4. Per-row Close tab sends CLOSE_TAB and removes row
    const waitClose = a1.nextMessage((m) => m.type === 'CLOSE_TAB', 4000);
    await page.locator('#onlineTabsBody tr', { hasText: 'alpha@gmail.com' }).locator('button[title="Close tab"]').click();
    const closeMsg = await waitClose;
    assert.equal(closeMsg.tabId, 11);
    await page.waitForFunction(() => !document.getElementById('onlineTabsBody').textContent.includes('alpha@gmail.com'), null, { timeout: 5000 });

    await context.close();
  } finally {
    a1.close();
    a2.close();
    await browser.close();
    await env.cleanup();
  }
});

// ── Test 5: Test Shoot Modal & Ctrl+Shift+T Shortcut Preserve Main DATA Pool ──
test('5. Test Shoot modal & Ctrl+Shift+T dispatch resolved tags to test recipients while keeping main DATA pool untouched', { timeout: 45000 }, async () => {
  const env = await createTempApp();
  const browser = await chromium.launch({ headless: true });
  const agent = await connectRawWs(env.addr.port);

  try {
    agent.sendJson({ type: 'REGISTER_AGENT', clientId: 'prof_testshoot' });
    await agent.nextMessage((m) => m.type === 'REGISTER_SUCCESS');
    agent.sendJson({ type: 'PONG_TABS', clientId: 'prof_testshoot', tabs: [{ tabId: 33, email: 'sender.ts@gmail.com', provider: 'gmail', status: 'Ready' }] });
    for (let i = 0; i < 30; i++) {
      if (env.app.store.listOnlineTabs().length === 1) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    const context = await browser.newContext();
    await addAuthCookie(context, env.baseUrl, env.sid);
    const page = await context.newPage();
    await page.goto(`${env.baseUrl}/V3/`, { waitUntil: 'load' });
    await page.waitForFunction(() => document.querySelectorAll('#onlineTabsBody tr').length === 1);

    // Load 5 main recipients
    await page.click('#openDataModalBtn');
    await page.fill('#addData', 'm1@ex.com\nm2@ex.com\nm3@ex.com\nm4@ex.com\nm5@ex.com');
    await page.click('#saveDataBtn');
    await page.waitForFunction(() => document.getElementById('dockDataCount').textContent === '5');
    await page.click('#dataDialogClose');

    // Add 2 test recipients via Test Shoot modal
    await page.click('#openTestModalBtn');
    await page.fill('#newTestEmails', 'qa1@ex.com\nqa2@ex.com');
    await page.click('#addTestRecipientBtn');
    await page.waitForFunction(() => document.getElementById('testSavedCount').textContent === '2');
    await page.keyboard.press('Escape');

    await page.fill('#composeSubject', 'Test #{orderno}');
    await page.click('#composeEditor');
    await page.keyboard.type('Hello {name}');

    // Trigger via Ctrl+Shift+T
    const got = [];
    const wait2 = (async () => {
      got.push(await agent.nextMessage((m) => m.type === 'EXECUTE_DISPATCH', 5000));
      got.push(await agent.nextMessage((m) => m.type === 'EXECUTE_DISPATCH', 5000));
    })();
    await page.keyboard.press('Control+Shift+T');
    await wait2;

    assert.deepEqual(got.map((d) => d.recipientEmail).sort(), ['qa1@ex.com', 'qa2@ex.com']);
    for (const d of got) {
      assert.doesNotMatch(d.subject, /\{orderno\}/);
      assert.doesNotMatch(d.body, /\{name\}/);
    }
    assert.equal(await page.textContent('#dockDataCount'), '5', 'Main DATA pool badge must remain 5');
    assert.equal(env.app.store.state.dataCursor, 0, 'Main dataCursor must remain 0 after Test Shoot');

    await context.close();
  } finally {
    agent.close();
    await browser.close();
    await env.cleanup();
  }
});

// ── Test 6: GMASS-4 popover (Remember my choice) & /gmass4 HTML->PDF Blast ──
test('6. GMASS-4 popover Remember-my-choice persists across reload and /gmass4 Blast generates PDF attachment over WS', { timeout: 60000 }, async () => {
  const env = await createTempApp();
  const browser = await chromium.launch({ headless: true });
  const agent = await connectRawWs(env.addr.port);

  try {
    agent.sendJson({ type: 'REGISTER_AGENT', clientId: 'prof_gm4' });
    await agent.nextMessage((m) => m.type === 'REGISTER_SUCCESS');
    agent.sendJson({ type: 'PONG_TABS', clientId: 'prof_gm4', tabs: [{ tabId: 44, email: 'gm4@gmail.com', provider: 'gmail', status: 'Ready' }] });
    for (let i = 0; i < 30; i++) {
      if (env.app.store.listOnlineTabs().length === 1) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    const context = await browser.newContext();
    await addAuthCookie(context, env.baseUrl, env.sid);
    const page = await context.newPage();
    await page.goto(`${env.baseUrl}/V3/`, { waitUntil: 'load' });

    // Popover + Remember my choice + reload persistence
    await page.click('#gmass4NavBtn');
    await page.waitForSelector('#gmass4Popover:popover-open', { timeout: 4000 });
    await page.check('#gmass4Remember');
    await page.click('#gmass4OpenHere');
    await page.waitForFunction(() => document.getElementById('gmassModal')?.open && document.getElementById('gmassModalFrame')?.src.includes('/gmass4?embed=1'));
    await page.click('#gmassModalClose');

    await page.reload({ waitUntil: 'load' });
    // Now clicking #gmass4NavBtn opens modal directly without popover!
    await page.click('#gmass4NavBtn');
    await page.waitForFunction(() => document.getElementById('gmassModal')?.open && document.getElementById('gmassModalFrame')?.src.includes('/gmass4?embed=1'));

    // Navigate directly to /gmass4 and blast with HTML -> PDF conversion
    await page.goto(`${env.baseUrl}/gmass4`, { waitUntil: 'load' });
    await page.check('#gmConvertPdf');
    await page.fill('#gmDelayInterval', '0');
    await page.fill('#gmFilename', 'stmt_{orderno}');
    await page.fill('#gmWatermark', 'COPY');
    await page.fill('#gmEmails', 'gm4.target@example.com');
    await page.fill('#gmSubject', 'GMASS4 Statement');
    await page.fill('#gmMessage', 'See attached PDF.');
    await page.fill('#gmPdfHtml', '<h1>GMASS4 PDF</h1><p>Order {orderno}</p>');

    const waitDispatch = agent.nextMessage((m) => m.type === 'EXECUTE_DISPATCH', 15000);
    await page.click('#gmBlastBtn');
    const dispatch = await waitDispatch;

    assert.equal(dispatch.recipientEmail, 'gm4.target@example.com');
    assert.ok(Array.isArray(dispatch.attachments) && dispatch.attachments.length === 1, 'Expected 1 PDF attachment');
    assert.equal(dispatch.attachments[0].mimeType, 'application/pdf');
    assert.match(dispatch.attachments[0].filename, /^stmt_\d+\.pdf$/);
    assert.ok(Buffer.from(dispatch.attachments[0].base64, 'base64').subarray(0, 4).toString('latin1') === '%PDF');

    await context.close();
  } finally {
    agent.close();
    await browser.close();
    await env.cleanup();
  }
});

// ── Test 7: WYSIWYG <-> HTML Source Mode sync, AI Assistant, and Admin Messages unread badge ──
test('7. Compose HTML source mode tag insertion & persistence, AI Assistant apply, and Admin Messages unread badge lifecycle', { timeout: 45000 }, async () => {
  const env = await createTempApp();
  const browser = await chromium.launch({ headless: true });

  try {
    // Seed an unread admin message
    const seedRes = await httpPostJson(env.addr.port, '/V3/controller/messagesApi.php', {
      sender: 'Admin',
      text: 'Welcome operator, system ready.'
    }, env.cookieHeader);
    assert.equal(seedRes.statusCode, 200);
    assert.ok(seedRes.json.unreadCount >= 1);

    const context = await browser.newContext();
    await addAuthCookie(context, env.baseUrl, env.sid);
    const page = await context.newPage();
    await page.goto(`${env.baseUrl}/V3/`, { waitUntil: 'load' });

    // 1. Source mode toggle + tag chip insertion + WYSIWYG sync + reload persistence
    await page.fill('#composeSubject', 'Source Mode Test');
    await page.click('#toggleSourceBtn');
    assert.equal(await page.getAttribute('#toggleSourceBtn', 'aria-pressed'), 'true');
    assert.equal(await page.locator('#composeSource').isVisible(), true);
    await page.fill('#composeSource', '<p>Hi </p>');
    await page.locator('.tag-chip', { hasText: '{firstname}' }).click();
    const srcVal = await page.inputValue('#composeSource');
    assert.ok(srcVal.includes('{firstname}'), `Tag chip must insert into #composeSource, got ${srcVal}`);
    await page.click('#toggleSourceBtn'); // back to WYSIWYG
    assert.ok((await page.locator('#composeEditor').innerHTML()).includes('{firstname}'));
    await new Promise((r) => setTimeout(r, 600)); // allow debounced saveCompose

    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(
      () => document.getElementById('composeSubject')?.value === 'Source Mode Test',
      null,
      { timeout: 6000 }
    );
    assert.equal(await page.inputValue('#composeSubject'), 'Source Mode Test');
    assert.ok((await page.locator('#composeEditor').innerHTML()).includes('{firstname}'));

    // 2. AI Assistant prompt generation & Apply to Compose
    await page.click('#aiAssistantBtn');
    await page.waitForFunction(() => document.getElementById('aiDialog')?.open);
    await page.fill('#aiPromptInput', 'Write a short payment reminder');
    await page.click('#generateAiBtn');
    await page.waitForFunction(() => !document.getElementById('aiPreviewBox').hidden, null, { timeout: 6000 });
    const aiSubj = (await page.textContent('#aiGeneratedSubj')).trim();
    await page.click('#applyAiBtn');
    assert.equal(await page.inputValue('#composeSubject'), aiSubj);
    assert.ok((await page.locator('#composeEditor').innerHTML()).length > 10);

    // 3. Admin Messages unread badge -> open clears unread count & renders seeded text
    await page.waitForFunction(() => !document.getElementById('chatBadge').hidden && Number(document.getElementById('chatBadge').textContent) >= 1, null, { timeout: 5000 });
    await page.click('#chatBtn');
    await page.waitForFunction(() => document.getElementById('chatDialog')?.open);
    await page.waitForFunction(() => document.getElementById('chatMessagesList').textContent.includes('Welcome operator, system ready.'), null, { timeout: 5000 });
    await page.waitForFunction(() => document.getElementById('chatBadge').hidden === true, null, { timeout: 5000 });

    await context.close();
  } finally {
    await browser.close();
    await env.cleanup();
  }
});
