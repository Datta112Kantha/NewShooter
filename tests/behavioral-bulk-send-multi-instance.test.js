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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-bulk-multi-'));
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

async function launchExtContext(tmpDir, wsUrl, label = 'prof', viewport = { width: 500, height: 400 }) {
  const profileDir = path.join(tmpDir, `ext-${label}-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`);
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

async function waitFor(predicate, timeoutMs = 10000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

// ── Test 1: Single-profile multi-window SHOOT with default recordsPerTab=5,
//    Login Pending tab present, and surviving the live 2.5s dashboard poll ────
test('1. Single-profile multi-window SHOOT: balanced round-robin allocation survives 2.5s polling and dispatches across all 3 Gmail tabs (ignoring Login Pending)', { timeout: 90000 }, async () => {
  const env = await createTempApp();
  env.app.store.state.shootSettings.gmail = 1;
  env.app.store.save();

  const { context } = await launchExtContext(env.tmpDir, env.wsUrl, 'single-multi');

  try {
    const emailBySlot = {
      0: 'win1@gmail.com',
      1: 'win2@gmail.com',
      2: 'win3@gmail.com'
    };

    await context.route('https://mail.google.com/**', (route) => {
      const m = route.request().url().match(/\/mail\/u\/(\d+)\//);
      const slot = m ? Number(m[1]) : 0;
      const email = emailBySlot[slot] || 'win1@gmail.com';
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: buildRealisticGmailHtml({
          email,
          baseDrafts: 2,
          baseInbox: 40,
          autoMinimizeThreshold: 420,
          strictPeopleKit: true,
          zoom: 0.7
        })
      });
    });

    await context.route('https://accounts.google.com/**', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><html><head><title>Sign in - Google Accounts</title></head><body><h1>Sign in</h1></body></html>'
      });
    });

    const gm1 = await context.newPage();
    await gm1.goto('https://mail.google.com/mail/u/0/#inbox', { waitUntil: 'load' });
    await gm1.waitForSelector('#ns-relay-sidebar.ns-docked-inline', { timeout: 10000 });

    const gm2 = await context.newPage();
    await gm2.goto('https://mail.google.com/mail/u/1/#inbox', { waitUntil: 'load' });
    await gm2.waitForSelector('#ns-relay-sidebar.ns-docked-inline', { timeout: 10000 });

    const gm3 = await context.newPage();
    await gm3.goto('https://mail.google.com/mail/u/2/#inbox', { waitUntil: 'load' });
    await gm3.waitForSelector('#ns-relay-sidebar.ns-docked-inline', { timeout: 10000 });

    // Also open an unauthenticated Login Pending tab (must NOT receive data or hijack sends)
    const loginTab = await context.newPage();
    await loginTab.goto('https://accounts.google.com/ServiceLogin?service=mail', { waitUntil: 'load' });

    await waitFor(() => {
      const tabs = env.app.store.listOnlineTabs();
      return tabs.some((t) => t.email === 'win1@gmail.com')
        && tabs.some((t) => t.email === 'win2@gmail.com')
        && tabs.some((t) => t.email === 'win3@gmail.com')
        && tabs.some((t) => t.status === 'login_pending');
    }, 12000);

    // Open dashboard in the SAME Chrome profile so live 2.5s startTabPingPolling runs
    const dash = await context.newPage();
    await dash.setViewportSize({ width: 1280, height: 800 });
    await addAuthCookie(context, env.baseUrl, env.sid);
    await dash.goto(`${env.baseUrl}/V3/`, { waitUntil: 'load' });
    await dash.waitForFunction(() => document.querySelectorAll('#onlineTabsBody tr').length === 4, null, { timeout: 10000 });

    // Load 5 recipients with DEFAULT recordsPerTab = 5
    // Previously: greedy slice gave ALL 5 to Tab #1 and 0 to Tab #2 & Tab #3!
    const recipients = ['r1@example.com', 'r2@example.com', 'r3@example.com', 'r4@example.com', 'r5@example.com'];
    await dash.click('#openDataModalBtn');
    await dash.fill('#addData', recipients.join('\n'));
    await dash.click('#saveDataBtn');
    await dash.waitForFunction(() => document.getElementById('dockDataCount').textContent === '5');
    await dash.click('#dataDialogClose');

    // Verify default recordsPerTab is 5 and click Set data
    assert.equal(await dash.inputValue('#recordsPerTabInput'), '5');
    await dash.click('#setDataBtn');
    await dash.waitForFunction(() => document.getElementById('dockDataCount').textContent === '0', null, { timeout: 5000 });

    // Wait > 3.2 seconds so the live 2.5s startTabPingPolling -> POST /api/tabs + WS PING_TABS cycle runs!
    // Previously, this wiped dataAllocated back to '' on every tab.
    await dash.waitForTimeout(3200);

    const tabsAfterPoll = env.app.store.listOnlineTabs();
    const readyTabsAfterPoll = tabsAfterPoll.filter((t) => ['win1@gmail.com', 'win2@gmail.com', 'win3@gmail.com'].includes(t.email));
    const loginPendingAfterPoll = tabsAfterPoll.find((t) => t.status === 'login_pending');
    assert.equal(readyTabsAfterPoll.length, 3, 'All 3 Gmail tabs must remain registered after 2.5s poll');
    assert.equal(String(loginPendingAfterPoll?.dataAllocated || ''), '', 'Login Pending tab must NOT be allocated data');

    const allocCounts = readyTabsAfterPoll
      .map((t) => String(t.dataAllocated || '').split(',').map((s) => s.trim()).filter(Boolean).length)
      .sort((a, b) => b - a);
    assert.deepEqual(allocCounts, [2, 2, 1], `5 emails across 3 tabs must balance [2, 2, 1] and survive 2.5s polling, got ${JSON.stringify(allocCounts)}`);

    // Compose and click real SHOOT button
    await dash.fill('#composeSubject', 'Multi-window Bulk Shoot');
    await dash.click('#composeEditor');
    await dash.keyboard.type('Distributed email body');
    await dash.waitForTimeout(450);

    await dash.click('#sendButton');

    // Wait for ALL 5 emails to be sent across the 3 Gmail pages
    await waitFor(async () => {
      const c1 = await gm1.evaluate(() => (window.__sentMessages || []).length);
      const c2 = await gm2.evaluate(() => (window.__sentMessages || []).length);
      const c3 = await gm3.evaluate(() => (window.__sentMessages || []).length);
      return (c1 + c2 + c3) === 5;
    }, 35000, 200);

    const s1 = await gm1.evaluate(() => window.__sentMessages || []);
    const s2 = await gm2.evaluate(() => window.__sentMessages || []);
    const s3 = await gm3.evaluate(() => window.__sentMessages || []);

    assert.ok(s1.length >= 1, `Tab 1 must send >= 1 email, got ${s1.length}`);
    assert.ok(s2.length >= 1, `Tab 2 must send >= 1 email, got ${s2.length}`);
    assert.ok(s3.length >= 1, `Tab 3 must send >= 1 email, got ${s3.length}`);
    assert.deepEqual([s1.length, s2.length, s3.length].sort((a, b) => b - a), [2, 2, 1]);

    const allSentTo = [...s1, ...s2, ...s3].map((m) => m.to).sort();
    assert.deepEqual(allSentTo, [...recipients].sort(), 'Every recipient must be sent exactly once across all 3 tabs');
  } finally {
    await context.close();
    await env.cleanup();
  }
});

// ── Test 2: TWO separate Chrome profiles / browser instances connected at once:
//    Profile A's dashboard poll MUST NOT wipe Profile B, and SHOOT sends across BOTH ──
test('2. Multi-browser-instance SHOOT: 2 separate Chrome profiles coexist across 2.5s dashboard polls and BOTH send emails', { timeout: 100000 }, async () => {
  const env = await createTempApp();
  env.app.store.state.shootSettings.gmail = 1;
  env.app.store.save();

  const instA = await launchExtContext(env.tmpDir, env.wsUrl, 'inst-a');
  const instB = await launchExtContext(env.tmpDir, env.wsUrl, 'inst-b');

  try {
    await instA.context.route('https://mail.google.com/**', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: buildRealisticGmailHtml({
          email: 'instA@gmail.com',
          baseDrafts: 1,
          baseInbox: 10,
          autoMinimizeThreshold: 420,
          strictPeopleKit: true,
          zoom: 0.7
        })
      });
    });

    await instB.context.route('https://mail.google.com/**', (route) => {
      const m = route.request().url().match(/\/mail\/u\/(\d+)\//);
      const email = m && m[1] === '1' ? 'instB2@gmail.com' : 'instB1@gmail.com';
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: buildRealisticGmailHtml({
          email,
          baseDrafts: 1,
          baseInbox: 20,
          autoMinimizeThreshold: 420,
          strictPeopleKit: true,
          zoom: 0.7
        })
      });
    });

    // Browser Instance A: 1 Gmail tab + /V3/ dashboard
    const gmA = await instA.context.newPage();
    await gmA.goto('https://mail.google.com/mail/u/0/#inbox', { waitUntil: 'load' });
    await gmA.waitForSelector('#ns-relay-sidebar.ns-docked-inline', { timeout: 10000 });

    // Browser Instance B: 2 Gmail tabs (separate Chromium profile + separate extension SW)
    const gmB1 = await instB.context.newPage();
    await gmB1.goto('https://mail.google.com/mail/u/0/#inbox', { waitUntil: 'load' });
    await gmB1.waitForSelector('#ns-relay-sidebar.ns-docked-inline', { timeout: 10000 });

    const gmB2 = await instB.context.newPage();
    await gmB2.goto('https://mail.google.com/mail/u/1/#inbox', { waitUntil: 'load' });
    await gmB2.waitForSelector('#ns-relay-sidebar.ns-docked-inline', { timeout: 10000 });

    await waitFor(() => {
      const emails = env.app.store.listOnlineTabs().map((t) => t.email);
      return emails.includes('instA@gmail.com') && emails.includes('instB1@gmail.com') && emails.includes('instB2@gmail.com');
    }, 12000);

    // Open /V3/ dashboard inside Browser Instance A
    const dash = await instA.context.newPage();
    await dash.setViewportSize({ width: 1280, height: 800 });
    await addAuthCookie(instA.context, env.baseUrl, env.sid);
    await dash.goto(`${env.baseUrl}/V3/`, { waitUntil: 'load' });
    await dash.waitForFunction(() => document.querySelectorAll('#onlineTabsBody tr').length === 3, null, { timeout: 10000 });

    // Wait > 3.2s so Instance A's startTabPingPolling() fires GET_OPEN_TABS + POST /api/tabs { snapshot: true }
    // Previously this WIPED Instance B's 2 tabs from store.state.onlineTabs!
    await dash.waitForTimeout(3200);

    const tabsAfterFirstPoll = env.app.store.listOnlineTabs();
    assert.equal(tabsAfterFirstPoll.length, 3, `All 3 tabs across BOTH Chrome profiles must survive 2.5s poll, got ${tabsAfterFirstPoll.map((t) => t.email)}`);
    const distinctClients = new Set(tabsAfterFirstPoll.map((t) => t.clientId).filter(Boolean));
    assert.equal(distinctClients.size, 2, 'Two distinct browser profile clientIds must be preserved on server');
    assert.equal(await dash.locator('#onlineTabsBody tr').count(), 3, 'Dashboard UI table must still show all 3 rows from both instances');

    // Load 6 recipients with default recordsPerTab = 5, click Set data, wait another 3s across a poll
    const leads = ['m1@ex.com', 'm2@ex.com', 'm3@ex.com', 'm4@ex.com', 'm5@ex.com', 'm6@ex.com'];
    await dash.click('#openDataModalBtn');
    await dash.fill('#addData', leads.join('\n'));
    await dash.click('#saveDataBtn');
    await dash.waitForFunction(() => document.getElementById('dockDataCount').textContent === '6');
    await dash.click('#dataDialogClose');

    await dash.click('#setDataBtn');
    await dash.waitForFunction(() => document.getElementById('dockDataCount').textContent === '0', null, { timeout: 5000 });
    await dash.waitForTimeout(3000);

    // Verify all 3 tabs across BOTH profiles retained 2 recipients each
    for (const em of ['instA@gmail.com', 'instB1@gmail.com', 'instB2@gmail.com']) {
      const row = env.app.store.listOnlineTabs().find((t) => t.email === em);
      assert.ok(row, `Expected tab ${em} to remain online`);
      const assigned = String(row.dataAllocated || '').split(',').map((s) => s.trim()).filter(Boolean);
      assert.equal(assigned.length, 2, `${em} should retain 2 allocated recipients after poll, got ${JSON.stringify(assigned)}`);
    }

    // Compose and click SHOOT
    await dash.fill('#composeSubject', 'Multi-Instance Bulk Shoot');
    await dash.click('#composeEditor');
    await dash.keyboard.type('Sent across two Chrome profiles');
    await dash.waitForTimeout(450);
    await dash.click('#sendButton');

    // Wait for all 6 emails across Instance A + Instance B
    await waitFor(async () => {
      const cA = await gmA.evaluate(() => (window.__sentMessages || []).length);
      const cB1 = await gmB1.evaluate(() => (window.__sentMessages || []).length);
      const cB2 = await gmB2.evaluate(() => (window.__sentMessages || []).length);
      return (cA + cB1 + cB2) === 6;
    }, 40000, 200);

    const sA = await gmA.evaluate(() => window.__sentMessages || []);
    const sB1 = await gmB1.evaluate(() => window.__sentMessages || []);
    const sB2 = await gmB2.evaluate(() => window.__sentMessages || []);
    assert.equal(sA.length, 2, `Instance A must send 2 emails, got ${sA.length}`);
    assert.equal(sB1.length, 2, `Instance B Tab 1 must send 2 emails, got ${sB1.length}`);
    assert.equal(sB2.length, 2, `Instance B Tab 2 must send 2 emails, got ${sB2.length}`);
    assert.deepEqual([...sA, ...sB1, ...sB2].map((m) => m.to).sort(), [...leads].sort());

    // Closing Instance A's Gmail tab must prune ONLY Instance A's tab while keeping Instance B's 2 tabs alive
    await gmA.close();
    await dash.click('#refreshAllBtn');
    await waitFor(() => {
      const emails = env.app.store.listOnlineTabs().map((t) => t.email);
      return !emails.includes('instA@gmail.com') && emails.includes('instB1@gmail.com') && emails.includes('instB2@gmail.com');
    }, 8000);
    assert.equal(env.app.store.listOnlineTabs().length, 2, 'Instance B tabs must remain intact when Instance A closes its mail tab');
  } finally {
    await instA.context.close();
    await instB.context.close();
    await env.cleanup();
  }
});

// ── Test 3: Same-email multi-instance isolation, offline profile non-hijacking,
//    and extension findTargetMailTab guard against Login Pending / foreign clientId ──
test('3. Routing isolation: offline profile tasks are never hijacked by same-email peer, and findTargetMailTab rejects login-pending / foreign-client dispatches', { timeout: 60000 }, async () => {
  const env = await createTempApp();
  env.app.store.state.shootSettings.gmail = 1;
  env.app.store.save();

  let sockA;
  let sockB;
  let ext;

  try {
    // Part A: Server WS isolation when two profiles share the exact same Gmail address & tabId
    sockA = await connectRawWs(env.addr.port, '/ws/agent');
    sockB = await connectRawWs(env.addr.port, '/ws/agent');

    sockA.sendJson({
      type: 'PONG_TABS',
      clientId: 'prof_alpha',
      tabs: [{ tabId: 101, email: 'shared.sender@gmail.com', provider: 'gmail', status: 'Ready' }]
    });
    sockB.sendJson({
      type: 'PONG_TABS',
      clientId: 'prof_beta',
      tabs: [{ tabId: 101, email: 'shared.sender@gmail.com', provider: 'gmail', status: 'Ready' }]
    });

    await waitFor(() => env.app.store.listOnlineTabs().length === 2, 5000);

    // Load 4 emails with default recordsPerTab=5 -> must balance 2 & 2 across BOTH profiles
    await httpPostJson(env.addr.port, '/V3/relayCommandApi.php', {
      action: 'addData',
      data: 'u1@ex.com\nu2@ex.com\nu3@ex.com\nu4@ex.com'
    }, env.cookieHeader);

    await httpPostJson(env.addr.port, '/V3/relayCommandApi.php', {
      action: 'saveCompose',
      subject: 'Peer Isolation',
      body: 'Hello'
    }, env.cookieHeader);

    const shootRes = await httpPostJson(env.addr.port, '/V3/relayCommandApi.php', {
      action: 'shoot'
    }, env.cookieHeader);
    assert.equal(shootRes.json.ok, true);
    assert.equal(shootRes.json.queuedTasks, 4);

    const firstA = await sockA.nextMessage((m) => m.type === 'EXECUTE_DISPATCH', 3000);
    const firstB = await sockB.nextMessage((m) => m.type === 'EXECUTE_DISPATCH', 3000);
    assert.equal(firstA.clientId, 'prof_alpha');
    assert.equal(firstB.clientId, 'prof_beta');

    // Disconnect prof_beta before its 2nd task fires (1s delay)
    sockB.close();
    await waitFor(() => env.app.store.state.onlineTabs['prof_beta:tab_101']?.isActive === false, 3000);

    // Wait for prof_alpha's 2nd task + past prof_beta's scheduled window
    const secondA = await sockA.nextMessage((m) => m.type === 'EXECUTE_DISPATCH', 3000);
    assert.equal(secondA.clientId, 'prof_alpha');
    await new Promise((r) => setTimeout(r, 700));

    // prof_alpha MUST NOT have received prof_beta's 2nd task!
    const leaked = sockA.messages.filter((m) => m.type === 'EXECUTE_DISPATCH');
    assert.equal(leaked.length, 0, `prof_alpha must NOT hijack disconnected prof_beta's tasks, got ${JSON.stringify(leaked)}`);

    // Part B: Extension service-worker findTargetMailTab guard
    ext = await launchExtContext(env.tmpDir, env.wsUrl, 'sw-guard');
    await ext.context.route('https://mail.google.com/**', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: buildRealisticGmailHtml({ email: 'guard1@gmail.com', zoom: 0.7 })
      });
    });
    await ext.context.route('https://accounts.google.com/**', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><html><head><title>Sign in</title></head><body>Sign in</body></html>'
      });
    });

    const mailPage = await ext.context.newPage();
    await mailPage.goto('https://mail.google.com/mail/u/0/#inbox', { waitUntil: 'load' });
    await mailPage.waitForSelector('#ns-relay-sidebar', { timeout: 10000 });

    const loginPage = await ext.context.newPage();
    await loginPage.goto('https://accounts.google.com/ServiceLogin?service=mail', { waitUntil: 'load' });

    const probe = await ext.sw.evaluate(async () => {
      const all = await chrome.tabs.query({});
      const loginTab = all.find((t) => /accounts\.google\.com/i.test(t.url || ''));
      const mailTab = all.find((t) => /mail\.google\.com/i.test(t.url || ''));
      const myCid = await getOrCreateClientId();
      const hitLogin = await findTargetMailTab({ tabId: loginTab.id, clientId: myCid, provider: 'gmail' });
      const hitForeign = await findTargetMailTab({ tabId: mailTab.id, clientId: 'prof_other_browser', provider: 'gmail' });
      const hitExact = await findTargetMailTab({ tabId: mailTab.id, clientId: myCid, provider: 'gmail' });
      return {
        hitLogin: Boolean(hitLogin),
        hitForeign: Boolean(hitForeign),
        hitExactId: hitExact?.id || null,
        mailTabId: mailTab.id
      };
    });

    assert.equal(probe.hitLogin, false, 'findTargetMailTab must NOT fall back to candidates[0] when target tabId is a Login Pending tab');
    assert.equal(probe.hitForeign, false, 'findTargetMailTab must reject dispatches stamped for another browser profile clientId');
    assert.equal(probe.hitExactId, probe.mailTabId, 'findTargetMailTab must match exact mail tab when tabId & clientId match');
  } finally {
    sockA?.close();
    sockB?.close();
    if (ext) await ext.context.close();
    await env.cleanup();
  }
});

// ── Test 4: GMASS-4 rapid 100ms blast across 2 separate Chrome profiles:
//    GMASS preserves multi-profile tab count & per-tab queue prevents Compose races ──
test('4. Multi-instance GMASS-4 blast (100ms stagger): sees both Chrome profiles and serializes rapid dispatches cleanly per tab', { timeout: 100000 }, async () => {
  const env = await createTempApp();
  const instA = await launchExtContext(env.tmpDir, env.wsUrl, 'gmass-a');
  const instB = await launchExtContext(env.tmpDir, env.wsUrl, 'gmass-b');

  try {
    await instA.context.route('https://mail.google.com/**', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: buildRealisticGmailHtml({
          email: 'gmassA@gmail.com',
          autoMinimizeThreshold: 420,
          strictPeopleKit: true,
          zoom: 0.7
        })
      });
    });
    await instB.context.route('https://mail.google.com/**', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: buildRealisticGmailHtml({
          email: 'gmassB@gmail.com',
          autoMinimizeThreshold: 420,
          strictPeopleKit: true,
          zoom: 0.7
        })
      });
    });

    const gmA = await instA.context.newPage();
    await gmA.goto('https://mail.google.com/mail/u/0/#inbox', { waitUntil: 'load' });
    await gmA.waitForSelector('#ns-relay-sidebar.ns-docked-inline', { timeout: 10000 });

    const gmB = await instB.context.newPage();
    await gmB.goto('https://mail.google.com/mail/u/0/#inbox', { waitUntil: 'load' });
    await gmB.waitForSelector('#ns-relay-sidebar.ns-docked-inline', { timeout: 10000 });

    await waitFor(() => {
      const emails = env.app.store.listOnlineTabs().map((t) => t.email);
      return emails.includes('gmassA@gmail.com') && emails.includes('gmassB@gmail.com');
    }, 12000);

    // Open /gmass4 in Instance A — previously queryExtensionTabs overwrote onlineTabs with only Instance A's 1 tab!
    const gmassPage = await instA.context.newPage();
    await gmassPage.setViewportSize({ width: 1280, height: 800 });
    await addAuthCookie(instA.context, env.baseUrl, env.sid);
    await gmassPage.goto(`${env.baseUrl}/gmass4`, { waitUntil: 'load' });
    await gmassPage.waitForTimeout(1500);

    assert.equal(await gmassPage.textContent('#gmStateCount'), '2', 'GMASS-4 must show BOTH Chrome instances (2 ready tabs), not overwrite with local profile only');

    // Blast 4 emails with rapid 100ms stagger (much faster than single Gmail send duration)
    const targets = ['gm1@ex.com', 'gm2@ex.com', 'gm3@ex.com', 'gm4@ex.com'];
    await gmassPage.fill('#gmEmails', targets.join('\n'));
    await gmassPage.fill('#gmSubject', 'GMASS Multi-Instance {email}');
    await gmassPage.fill('#gmMessage', '<p>Rapid serialized dispatch</p>');
    await gmassPage.click('#gmBlastBtn');

    // Both instances should receive 2 emails each and serialize them without Compose collision
    await waitFor(async () => {
      const cA = await gmA.evaluate(() => (window.__sentMessages || []).length);
      const cB = await gmB.evaluate(() => (window.__sentMessages || []).length);
      return (cA + cB) === 4;
    }, 40000, 200);

    const sA = await gmA.evaluate(() => window.__sentMessages || []);
    const sB = await gmB.evaluate(() => window.__sentMessages || []);
    assert.equal(sA.length, 2, `Instance A must send 2 GMASS emails cleanly, got ${sA.length}`);
    assert.equal(sB.length, 2, `Instance B must send 2 GMASS emails cleanly, got ${sB.length}`);
    assert.deepEqual([...sA, ...sB].map((m) => m.to).sort(), [...targets].sort());
  } finally {
    await instA.context.close();
    await instB.context.close();
    await env.cleanup();
  }
});
