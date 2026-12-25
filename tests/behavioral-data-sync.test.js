'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const http = require('node:http');
const { chromium } = require('playwright');

const { createServer } = require('../src/server/app');
const { encodeFrame, decodeFrames } = require('../src/server/wsHub');

function encodeClientTextFrame(str) {
  const payload = Buffer.from(str, 'utf8');
  const mask = crypto.randomBytes(4);
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i % 4];
  let header;
  if (payload.length < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = 0x80 | payload.length;
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 0x80 | 127;
    header.writeUInt32BE(Math.floor(payload.length / 0x100000000), 2);
    header.writeUInt32BE(payload.length >>> 0, 6);
  }
  return Buffer.concat([header, mask, masked]);
}

function connectRawWs(port, wsPath = '/', headers = {}) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const sock = net.createConnection({ host: '127.0.0.1', port }, () => {
      const reqHeaders = [
        `GET ${wsPath} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13',
        ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
        '\r\n'
      ].join('\r\n');
      sock.write(reqHeaders);
    });

    let buf = Buffer.alloc(0);
    let upgraded = false;
    const messages = [];
    const waiters = [];

    const dispatch = (msg) => {
      const idx = waiters.findIndex((w) => w.pred(msg));
      if (idx !== -1) {
        const [w] = waiters.splice(idx, 1);
        clearTimeout(w.timer);
        w.resolve(msg);
      } else {
        messages.push(msg);
      }
    };

    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const sep = buf.indexOf('\r\n\r\n');
        if (sep === -1) return;
        const head = buf.subarray(0, sep).toString('utf8');
        if (!head.startsWith('HTTP/1.1 101')) {
          sock.destroy();
          return reject(new Error(`WS upgrade failed: ${head.split('\r\n')[0]}`));
        }
        buf = buf.subarray(sep + 4);
        upgraded = true;
        resolve({
          socket: sock,
          messages,
          sendJson(obj) {
            sock.write(encodeClientTextFrame(JSON.stringify(obj)));
          },
          nextMessage(pred = () => true, timeoutMs = 4000) {
            const idx = messages.findIndex(pred);
            if (idx !== -1) return Promise.resolve(messages.splice(idx, 1)[0]);
            return new Promise((res, rej) => {
              const timer = setTimeout(() => {
                const wi = waiters.findIndex((x) => x.timer === timer);
                if (wi !== -1) waiters.splice(wi, 1);
                rej(new Error(`Timed out waiting for WS message (${timeoutMs}ms)`));
              }, timeoutMs);
              waiters.push({ pred, resolve: res, reject: rej, timer });
            });
          },
          close() {
            try { sock.write(encodeFrame(0x8, Buffer.alloc(0))); } catch {}
            sock.end();
          }
        });
      }

      const { frames, remaining } = decodeFrames(buf);
      buf = remaining;
      for (const f of frames) {
        if (f.opcode === 0x1) {
          try {
            dispatch(JSON.parse(f.payload.toString('utf8')));
          } catch {}
        } else if (f.opcode === 0x9) {
          sock.write(encodeFrame(0xa, f.payload));
        }
      }
    });

    sock.on('error', (err) => {
      if (!upgraded) reject(err);
    });
  });
}

function httpPostJson(port, urlPath, body, cookie = '') {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        ...(cookie ? { Cookie: cookie } : {})
      }
    }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch {}
        resolve({ statusCode: res.statusCode, json, body: data });
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function parseLuminance(rgbStr) {
  const m = String(rgbStr || '').match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
  if (!m) return null;
  const [, r, g, b] = m.map(Number);
  const srgb = [r, g, b].map((c) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * srgb[0] + 0.7152 * srgb[1] + 0.0722 * srgb[2];
}

function contrastRatio(fg, bg) {
  const l1 = parseLuminance(fg);
  const l2 = parseLuminance(bg);
  if (l1 == null || l2 == null) return null;
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

async function waitFor(fn, timeoutMs = 4000, intervalMs = 40) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

test('Behavioral Bug 1A: DATA pool counter decrements on Set data, persists across reload, and stops cleanly at 0', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-data-sync-'));
  const app = createServer({
    port: 0,
    dataDir: path.join(tmpDir, 'data'),
    profilesRoot: path.join(tmpDir, 'profiles')
  });
  const addr = await app.start(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  app.store.upsertOnlineTab({
    tabKey: 'prof_a:tab_1',
    clientId: 'prof_a',
    accountId: 'acc_a',
    tabId: 1,
    email: 'sender-a@gmail.com',
    provider: 'gmail',
    tabName: 'Gmail A',
    status: 'Idle',
    isActive: true
  });
  app.store.upsertOnlineTab({
    tabKey: 'prof_b:tab_2',
    clientId: 'prof_b',
    accountId: 'acc_b',
    tabId: 2,
    email: 'sender-b@gmail.com',
    provider: 'gmail',
    tabName: 'Gmail B',
    status: 'Idle',
    isActive: true
  });

  const browser = await chromium.launch({ headless: true });
  const errors = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await page.goto(`${baseUrl}/Login.php`, { waitUntil: 'load' });
    await page.fill('#usr', 'admfib7H');
    await page.fill('#pas', 'd9tQGJdZ77');
    await Promise.all([
      page.waitForURL('**/V3/'),
      page.click('#loginButton')
    ]);
    await page.waitForSelector('#onlineTabsBody tr');

    const cookies = await context.cookies();
    const sid = cookies.find((c) => c.name === 'relay_sid')?.value;
    const cookieHeader = sid ? `relay_sid=${sid}` : '';

    // Add 20 emails through Data modal
    const emails20 = Array.from({ length: 20 }, (_, i) => `lead${i + 1}@example.com`);
    await page.click('#openDataModalBtn');
    await page.fill('#addData', emails20.join('\n'));
    await page.click('#saveDataBtn');
    await page.waitForFunction(() => document.getElementById('dockDataCount').textContent === '20');
    assert.equal(await page.textContent('#dockDataCount'), '20');
    assert.equal(await page.textContent('#modalDataCount'), '20');
    await page.click('#dataDialogClose');

    // Set 5 per tab across 2 tabs -> 10 consumed, 10 remaining
    await page.fill('#recordsPerTabInput', '5');
    await page.click('#setDataBtn');
    await page.waitForFunction(() => document.getElementById('dockDataCount').textContent === '10');
    assert.equal(await page.textContent('#dockDataCount'), '10');
    assert.equal(await page.textContent('#modalDataCount'), '10');

    // Loaded data preview should contain only the remaining 10
    const remainingAfter1 = await page.inputValue('#loadedData');
    const linesAfter1 = remainingAfter1.split('\n').filter(Boolean);
    assert.equal(linesAfter1.length, 10);
    assert.equal(linesAfter1[0], 'lead11@example.com');
    assert.equal(linesAfter1[9], 'lead20@example.com');

    // API getData returns remaining count + metadata
    const getDataRes = await httpPostJson(addr.port, '/V3/relayCommandApi.php', { action: 'getData' }, cookieHeader);
    assert.equal(getDataRes.statusCode, 200);
    assert.equal(getDataRes.json.total, 10);
    assert.equal(getDataRes.json.remaining, 10);
    assert.equal(getDataRes.json.allTotal, 20);
    assert.equal(getDataRes.json.cursor, 10);
    assert.equal(getDataRes.json.data.length, 10);

    // Reload page -> remaining count persists as '10'
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => document.getElementById('dockDataCount').textContent === '10');
    assert.equal(await page.textContent('#dockDataCount'), '10');
    assert.equal(await page.textContent('#modalDataCount'), '10');
    assert.equal((await page.inputValue('#loadedData')).split('\n').filter(Boolean).length, 10);

    // 2nd click -> consumes remaining 10 -> drops to '0'
    await page.fill('#recordsPerTabInput', '5');
    await page.click('#setDataBtn');
    await page.waitForFunction(() => document.getElementById('dockDataCount').textContent === '0');
    assert.equal(await page.textContent('#dockDataCount'), '0');
    assert.equal(await page.textContent('#modalDataCount'), '0');
    assert.equal((await page.inputValue('#loadedData')).trim(), '');

    // 3rd click -> stays '0' cleanly without errors
    await page.click('#setDataBtn');
    await page.waitForTimeout(250);
    assert.equal(await page.textContent('#dockDataCount'), '0');
    assert.equal(await page.textContent('#modalDataCount'), '0');

    // Opening data modal also shows 0 remaining
    await page.click('#openDataModalBtn');
    await page.waitForFunction(() => document.getElementById('modalDataCount').textContent === '0');
    assert.equal((await page.inputValue('#loadedData')).trim(), '');

    assert.deepEqual(errors, [], `Unexpected browser errors: ${errors.join('; ')}`);
  } finally {
    await browser.close();
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Behavioral Bug 1B: allocateData pushes distinct ALLOCATE_TAB_DATA payloads over WS to colliding tabIds across profiles and duplicate-email tabs', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-alloc-ws-'));
  const app = createServer({
    port: 0,
    dataDir: path.join(tmpDir, 'data'),
    profilesRoot: path.join(tmpDir, 'profiles')
  });
  const addr = await app.start(0, '127.0.0.1');

  const sess = app.store.authenticate('admfib7H', 'd9tQGJdZ77', { forceEvict: true });
  assert.equal(sess.ok, true);
  const cookieHeader = `relay_sid=${sess.session.token}`;

  let prof1;
  let prof2;
  let dupSock1;
  let dupSock2;

  try {
    prof1 = await connectRawWs(addr.port, '/');
    prof2 = await connectRawWs(addr.port, '/');

    // Colliding tabId 101 across two Chrome profiles + duplicate email inside prof1
    prof1.sendJson({
      type: 'PONG_TABS',
      clientId: 'prof_1',
      tabs: [
        { tabId: 101, email: 'shared@gmail.com', provider: 'gmail', status: 'Ready' },
        { tabId: 102, email: 'shared@gmail.com', provider: 'gmail', status: 'Ready' }
      ]
    });
    prof2.sendJson({
      type: 'PONG_TABS',
      clientId: 'prof_2',
      tabs: [
        { tabId: 101, email: 'p2@gmail.com', provider: 'gmail', status: 'Ready' }
      ]
    });

    // Separate sockets registering duplicate-email tabs with NO clientId
    dupSock1 = await connectRawWs(addr.port, '/');
    dupSock2 = await connectRawWs(addr.port, '/');
    dupSock1.sendJson({
      type: 'REGISTER_AGENT',
      tabId: 301,
      email: 'dup-direct@gmail.com',
      provider: 'gmail',
      status: 'Ready'
    });
    dupSock2.sendJson({
      type: 'REGISTER_AGENT',
      tabId: 302,
      email: 'dup-direct@gmail.com',
      provider: 'gmail',
      status: 'Ready'
    });

    await waitFor(() => app.store.listOnlineTabs().length === 5);

    const dashboardWs = await connectRawWs(addr.port, '/ws/dashboard', {
      Origin: `http://127.0.0.1:${addr.port}`,
      Cookie: cookieHeader
    });
    await dashboardWs.nextMessage((m) => m.type === 'DASHBOARD_SYNC');

    const emails = Array.from({ length: 15 }, (_, i) => `target${i + 1}@example.com`).join('\n');
    await httpPostJson(addr.port, '/V3/relayCommandApi.php', { action: 'addData', data: emails }, cookieHeader);

    const p1Msgs = [];
    const p2Msgs = [];
    const waitAll = Promise.all([
      (async () => {
        p1Msgs.push(await prof1.nextMessage((m) => m.type === 'ALLOCATE_TAB_DATA', 4000));
        p1Msgs.push(await prof1.nextMessage((m) => m.type === 'ALLOCATE_TAB_DATA', 4000));
      })(),
      (async () => {
        p2Msgs.push(await prof2.nextMessage((m) => m.type === 'ALLOCATE_TAB_DATA', 4000));
      })(),
      dupSock1.nextMessage((m) => m.type === 'ALLOCATE_TAB_DATA', 4000),
      dupSock2.nextMessage((m) => m.type === 'ALLOCATE_TAB_DATA', 4000),
      dashboardWs.nextMessage((m) => m.type === 'DATA_UPDATED' && m.total === 5)
    ]);

    const allocRes = await httpPostJson(addr.port, '/V3/relayCommandApi.php', {
      action: 'allocateData',
      recordsPerTab: 2
    }, cookieHeader);
    assert.equal(allocRes.statusCode, 200);
    assert.equal(allocRes.json.remaining, 5);
    assert.equal(allocRes.json.allocations.length, 5);

    const [, , d1Msg, d2Msg, dataUpdatedMsg] = await waitAll;
    assert.equal(dataUpdatedMsg.total, 5);

    // Prof 1 received its two colliding/duplicate tabs with distinct recipients
    assert.deepEqual(p1Msgs.map((m) => m.tabId).sort((a, b) => a - b), [101, 102]);
    assert.ok(p1Msgs.every((m) => m.clientId === 'prof_1' && m.email === 'shared@gmail.com' && m.recipients.length === 2));

    // Prof 2 received its colliding tabId 101 separately
    assert.equal(p2Msgs.length, 1);
    assert.equal(p2Msgs[0].tabId, 101);
    assert.equal(p2Msgs[0].clientId, 'prof_2');
    assert.equal(p2Msgs[0].tabKey, 'prof_2:tab_101');
    assert.equal(p2Msgs[0].email, 'p2@gmail.com');
    assert.equal(p2Msgs[0].recipients.length, 2);

    // Separate duplicate-email sockets each received their own distinct tabId + slice
    assert.equal(d1Msg.tabId, 301);
    assert.equal(d1Msg.email, 'dup-direct@gmail.com');
    assert.equal(d2Msg.tabId, 302);
    assert.equal(d2Msg.email, 'dup-direct@gmail.com');

    // All 10 allocated recipients must be strictly disjoint
    const allAssigned = [
      ...p1Msgs.flatMap((m) => m.recipients),
      ...p2Msgs.flatMap((m) => m.recipients),
      ...d1Msg.recipients,
      ...d2Msg.recipients
    ];
    assert.equal(allAssigned.length, 10);
    assert.equal(new Set(allAssigned).size, 10, 'Every tab must receive a distinct recipient slice');

    dashboardWs.close();
  } finally {
    prof1?.close();
    prof2?.close();
    dupSock1?.close();
    dupSock2?.close();
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Behavioral Bug 6C & UI affordance: direct tabs render Direct (not 127.0.0.1), proxied tabs render real IP, and #refreshAllBtn is clearly enabled in light & dark modes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-ip-ui-'));
  const app = createServer({
    port: 0,
    dataDir: path.join(tmpDir, 'data'),
    profilesRoot: path.join(tmpDir, 'profiles')
  });
  const addr = await app.start(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  // Store-level default must be '' (not '127.0.0.1')
  const directStoreTab = app.store.upsertOnlineTab({
    tabKey: 'direct_store:tab_1',
    clientId: 'direct_store',
    tabId: 1,
    email: 'store-direct@gmail.com',
    provider: 'gmail',
    status: 'Idle',
    isActive: true
  });
  assert.equal(directStoreTab.ip, '');

  const directAgent = await connectRawWs(addr.port, '/');
  const regDirectAgent = await connectRawWs(addr.port, '/');
  const proxiedAgent = await connectRawWs(addr.port, '/');

  directAgent.sendJson({
    type: 'PONG_TABS',
    clientId: 'prof_direct',
    tabs: [
      { tabId: 11, email: 'ws-direct@gmail.com', provider: 'gmail', status: 'Ready' }
    ]
  });
  regDirectAgent.sendJson({
    type: 'REGISTER_AGENT',
    clientId: 'prof_reg_direct',
    tabId: 12,
    email: 'reg-direct@gmail.com',
    provider: 'gmail',
    status: 'Ready'
  });
  proxiedAgent.sendJson({
    type: 'PONG_TABS',
    clientId: 'prof_proxied',
    tabs: [
      {
        tabId: 13,
        email: 'ws-proxied@gmail.com',
        provider: 'gmail',
        status: 'Ready',
        ip: '203.0.113.42',
        proxy: 'socks5://u:p@203.0.113.42:1080'
      }
    ]
  });

  await waitFor(() => app.store.listOnlineTabs().length === 4);

  const browser = await chromium.launch({ headless: true });
  const errors = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await page.goto(`${baseUrl}/Login.php`, { waitUntil: 'load' });
    await page.fill('#usr', 'admfib7H');
    await page.fill('#pas', 'd9tQGJdZ77');
    await Promise.all([
      page.waitForURL('**/V3/'),
      page.click('#loginButton')
    ]);
    await page.waitForFunction(() => document.querySelectorAll('#onlineTabsBody tr').length === 4);

    // Check IP column text for each tab
    const rowMap = await page.evaluate(() => {
      const map = {};
      for (const tr of document.querySelectorAll('#onlineTabsBody tr')) {
        const emailCell = tr.querySelector('td.col-email');
        const email = emailCell?.getAttribute('title')?.trim() || emailCell?.textContent?.trim() || '';
        const ip = tr.querySelector('td.col-ip .ip-link')?.textContent?.trim() || '';
        map[email] = ip;
      }
      return map;
    });
    assert.equal(rowMap['store-direct@gmail.com'], 'Direct');
    assert.equal(rowMap['ws-direct@gmail.com'], 'Direct');
    assert.equal(rowMap['reg-direct@gmail.com'], 'Direct');
    assert.equal(rowMap['ws-proxied@gmail.com'], '203.0.113.42');
    const bodyText = await page.locator('#onlineTabsBody').innerText();
    assert.ok(!bodyText.includes('127.0.0.1'), `No row should render 127.0.0.1, got: ${bodyText}`);

    // Verify #refreshAllBtn is enabled, clickable, and visually distinct from :disabled in BOTH light and dark modes
    assert.equal(await page.isEnabled('#refreshAllBtn'), true);
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => {
        document.documentElement.dataset.theme = t;
        const meta = document.querySelector('meta[name="color-scheme"]');
        if (meta) meta.setAttribute('content', t);
      }, theme);
      await page.waitForTimeout(80);

      const styles = await page.evaluate(() => {
        const btn = document.getElementById('refreshAllBtn');
        const clone = btn.cloneNode(true);
        clone.id = 'refreshAllBtn_disabled_probe';
        clone.disabled = true;
        btn.parentNode.appendChild(clone);
        const en = getComputedStyle(btn);
        const dis = getComputedStyle(clone);
        const result = {
          enabled: {
            color: en.color,
            backgroundColor: en.backgroundColor,
            borderColor: en.borderColor,
            opacity: Number(en.opacity),
            cursor: en.cursor
          },
          disabled: {
            color: dis.color,
            backgroundColor: dis.backgroundColor,
            borderColor: dis.borderColor,
            opacity: Number(dis.opacity),
            cursor: dis.cursor
          }
        };
        clone.remove();
        return result;
      });

      assert.equal(styles.enabled.cursor, 'pointer', `${theme}: #refreshAllBtn cursor should be pointer`);
      assert.equal(styles.enabled.opacity, 1, `${theme}: #refreshAllBtn opacity should be 1`);
      assert.ok(styles.disabled.opacity < styles.enabled.opacity, `${theme}: disabled button must be visibly dimmer`);
      assert.equal(styles.disabled.cursor, 'not-allowed', `${theme}: disabled button cursor must be not-allowed`);
      assert.notEqual(styles.enabled.color, styles.disabled.color, `${theme}: enabled and disabled text colors must differ`);
      assert.notEqual(styles.enabled.backgroundColor, styles.disabled.backgroundColor, `${theme}: enabled and disabled backgrounds must differ`);

      // For light mode where background is opaque, check strong contrast >= 4.5
      if (theme === 'light') {
        const ratio = contrastRatio(styles.enabled.color, styles.enabled.backgroundColor);
        assert.ok(ratio && ratio >= 4.5, `Light mode #refreshAllBtn contrast too low: ${ratio}`);
      }
    }

    // Clicking #refreshAllBtn triggers toast & PING_TABS
    const pingPromise = directAgent.nextMessage((m) => m.type === 'PING_TABS', 4000);
    await page.click('#refreshAllBtn');
    await pingPromise;
    await page.waitForFunction(() => document.getElementById('toastRegion')?.innerText.includes('Tabs Refreshed'));

    assert.deepEqual(errors, [], `Unexpected browser errors: ${errors.join('; ')}`);
  } finally {
    directAgent.close();
    regDirectAgent.close();
    proxiedAgent.close();
    await browser.close();
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Behavioral Bug #8a: GMASS Pause halts remaining dispatches and Resume dispatches remaining queued recipients', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-gmass-resume-'));
  const app = createServer({
    port: 0,
    dataDir: path.join(tmpDir, 'data'),
    profilesRoot: path.join(tmpDir, 'profiles')
  });
  const addr = await app.start(0, '127.0.0.1');
  const sess = app.store.authenticate('admfib7H', 'd9tQGJdZ77', { forceEvict: true });
  const cookieHeader = `relay_sid=${sess.session.token}`;

  let agent;
  try {
    agent = await connectRawWs(addr.port, '/');
    agent.sendJson({
      type: 'PONG_TABS',
      clientId: 'prof_gm',
      tabs: [{ tabId: 1, email: 'sender@gmail.com', provider: 'gmail', status: 'Ready' }]
    });
    await waitFor(() => app.store.listOnlineTabs().length === 1);

    const sendRes = await httpPostJson(addr.port, '/api/gmass/send', {
      emails: 'p1@ex.com\np2@ex.com\np3@ex.com',
      subject: 'Hi',
      message: '<p>Body</p>',
      staggerMs: 250
    }, cookieHeader);
    assert.equal(sendRes.statusCode, 200);

    const first = await agent.nextMessage((m) => m.type === 'EXECUTE_DISPATCH', 2000);
    assert.equal(first.recipientEmail, 'p1@ex.com');

    // Pause before p2/p3 fire
    const pauseRes = await httpPostJson(addr.port, '/api/gmass/pause', {}, cookieHeader);
    assert.equal(pauseRes.statusCode, 200);
    assert.equal(pauseRes.json.paused, true);

    await new Promise((r) => setTimeout(r, 400));
    const earlyDispatches = agent.messages.filter((m) => m.type === 'EXECUTE_DISPATCH');
    assert.equal(earlyDispatches.length, 0, 'No dispatches should fire while paused');

    // Resume and verify p2 & p3 both dispatch
    const resumeRes = await httpPostJson(addr.port, '/api/gmass/resume', {}, cookieHeader);
    assert.equal(resumeRes.statusCode, 200);
    assert.equal(resumeRes.json.resumed, true);
    assert.equal(resumeRes.json.remaining, 2);

    const second = await agent.nextMessage((m) => m.type === 'EXECUTE_DISPATCH', 2000);
    const third = await agent.nextMessage((m) => m.type === 'EXECUTE_DISPATCH', 2000);
    assert.deepEqual([second.recipientEmail, third.recipientEmail].sort(), ['p2@ex.com', 'p3@ex.com']);
    await waitFor(() => app.store.state.gmass.active === false);
  } finally {
    agent?.close();
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Behavioral Bug #8b: Tab disconnect mid-shoot preserves isActive=false / Offline instead of reviving', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-disconnect-shoot-'));
  const app = createServer({
    port: 0,
    dataDir: path.join(tmpDir, 'data'),
    profilesRoot: path.join(tmpDir, 'profiles')
  });
  const addr = await app.start(0, '127.0.0.1');
  const sess = app.store.authenticate('admfib7H', 'd9tQGJdZ77', { forceEvict: true });
  const cookieHeader = `relay_sid=${sess.session.token}`;

  let agentA;
  let agentB;
  try {
    agentA = await connectRawWs(addr.port, '/');
    agentB = await connectRawWs(addr.port, '/');
    agentA.sendJson({
      type: 'PONG_TABS',
      clientId: 'prof_a',
      tabs: [{ tabId: 1, email: 'a@gmail.com', provider: 'gmail', status: 'Ready' }]
    });
    agentB.sendJson({
      type: 'PONG_TABS',
      clientId: 'prof_b',
      tabs: [{ tabId: 2, email: 'b@gmail.com', provider: 'gmail', status: 'Ready' }]
    });
    await waitFor(() => app.store.listOnlineTabs().length === 2);

    await httpPostJson(addr.port, '/V3/relayCommandApi.php', {
      action: 'saveShootSettings',
      gmail: 1
    }, cookieHeader);
    await httpPostJson(addr.port, '/V3/relayCommandApi.php', {
      action: 'saveCompose',
      subject: 'Sub',
      body: '<p>Msg</p>'
    }, cookieHeader);
    await httpPostJson(addr.port, '/V3/relayCommandApi.php', {
      action: 'addData',
      data: 'r1@ex.com\nr2@ex.com\nr3@ex.com\nr4@ex.com'
    }, cookieHeader);
    await httpPostJson(addr.port, '/V3/relayCommandApi.php', {
      action: 'allocateData',
      recordsPerTab: 2
    }, cookieHeader);

    const shootRes = await httpPostJson(addr.port, '/V3/relayCommandApi.php', { action: 'shoot' }, cookieHeader);
    assert.equal(shootRes.statusCode, 200);
    assert.equal(shootRes.json.queuedTasks, 4);

    // Wait for first dispatch on both tabs, then disconnect agentA before its 2nd task fires
    await agentA.nextMessage((m) => m.type === 'EXECUTE_DISPATCH', 3000);
    await agentB.nextMessage((m) => m.type === 'EXECUTE_DISPATCH', 3000);
    agentA.close();
    await waitFor(() => app.store.state.onlineTabs['prof_a:tab_1']?.isActive === false);

    // Agent B receives its 2nd task cleanly
    await agentB.nextMessage((m) => m.type === 'EXECUTE_DISPATCH', 4000);
    await new Promise((r) => setTimeout(r, 300));

    const tabAAfter = app.store.state.onlineTabs['prof_a:tab_1'];
    assert.equal(tabAAfter.isActive, false, 'Disconnected tab must remain isActive=false');
    assert.equal(tabAAfter.status, 'Offline', 'Disconnected tab must remain Offline');
  } finally {
    agentA?.close();
    agentB?.close();
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
