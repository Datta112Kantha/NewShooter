'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { chromium } = require('playwright');

const { createServer } = require('../src/server/app');
const { decodeFrames } = require('../src/server/wsHub');
const { RelayStore } = require('../src/server/store');

const ADMIN_USER = 'admfib7H';
const ADMIN_PASS = 'd9tQGJdZ77';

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

function connectRawWs(port, pathName = '/', extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const sock = net.createConnection({ host: '127.0.0.1', port }, () => {
      const lines = [
        `GET ${pathName} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13'
      ];
      for (const [k, v] of Object.entries(extraHeaders)) lines.push(`${k}: ${v}`);
      lines.push('\r\n');
      sock.write(lines.join('\r\n'));
    });

    let upgraded = false;
    let closed = false;
    let buf = Buffer.alloc(0);
    const messages = [];
    const waiters = [];

    function dispatchFrames() {
      if (buf.length === 0) return;
      const { frames, remaining } = decodeFrames(buf);
      buf = remaining;
      for (const f of frames) {
        if (f.opcode === 0x8) {
          closed = true;
          continue;
        }
        if (f.opcode !== 0x1) continue;
        const parsed = JSON.parse(f.payload.toString('utf8'));
        const wIdx = waiters.findIndex((w) => w.predicate(parsed));
        if (wIdx !== -1) {
          const waiter = waiters.splice(wIdx, 1)[0];
          clearTimeout(waiter.timer);
          waiter.resolve(parsed);
        } else {
          messages.push(parsed);
        }
      }
    }

    const closePromise = new Promise((res) => {
      sock.on('close', () => {
        closed = true;
        res();
      });
    });

    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const head = buf.subarray(0, idx).toString('latin1');
        if (!head.includes('101 Switching Protocols')) {
          sock.destroy();
          reject(new Error('WS upgrade failed: ' + head.split('\r\n')[0]));
          return;
        }
        upgraded = true;
        buf = buf.subarray(idx + 4);
        dispatchFrames();
        resolve({
          sock,
          messages,
          closePromise,
          get closed() { return closed; },
          sendJson(obj) {
            sock.write(encodeMaskedClientFrame(JSON.stringify(obj)));
          },
          nextMessage(predicate = () => true, timeoutMs = 4000) {
            dispatchFrames();
            const existingIdx = messages.findIndex(predicate);
            if (existingIdx !== -1) {
              return Promise.resolve(messages.splice(existingIdx, 1)[0]);
            }
            return new Promise((res, rej) => {
              const timer = setTimeout(() => {
                const idx = waiters.findIndex((w) => w.resolve === res);
                if (idx !== -1) waiters.splice(idx, 1);
                rej(new Error('Timed out waiting for WS message'));
              }, timeoutMs);
              waiters.push({ predicate, resolve: res, timer });
            });
          },
          close() {
            for (const w of waiters) clearTimeout(w.timer);
            waiters.length = 0;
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withServer(opts, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-missing-cov-'));
  const app = createServer({
    port: 0,
    dataDir: path.join(tmpDir, 'data'),
    profilesRoot: path.join(tmpDir, 'profiles'),
    ...opts
  });
  const addr = await app.start(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn({ app, port: addr.port, baseUrl, tmpDir });
  } finally {
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function login(baseUrl, { usr = ADMIN_USER, pas = ADMIN_PASS, csrfToken, forceEvict = false, userAgent } = {}) {
  const payload = { usr, pas };
  if (csrfToken !== undefined) payload.csrf_token = csrfToken;
  if (forceEvict) payload.force_evict = true;
  const headers = { 'Content-Type': 'application/json' };
  if (userAgent) headers['User-Agent'] = userAgent;
  const resp = await fetch(`${baseUrl}/Login.php`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  });
  const data = await resp.json();
  const rawCookies = resp.headers.getSetCookie ? resp.headers.getSetCookie() : [resp.headers.get('set-cookie')].filter(Boolean);
  const relaySid = rawCookies.find((c) => c.startsWith('relay_sid='))?.split(';')[0] || '';
  return { status: resp.status, data, cookie: relaySid, rawCookies };
}

async function apiPost(baseUrl, urlPath, cookie, body = {}) {
  const resp = await fetch(`${baseUrl}${urlPath}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body)
  });
  return { status: resp.status, data: await resp.json() };
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. SHOOT abort mid-batch + daily quota limit blocking vs forceStart override
// ─────────────────────────────────────────────────────────────────────────────
test('SHOOT abort mid-batch halts remaining queued dispatches and returns cleanly to idle; daily quota blocks unless forceStart=true', async () => {
  await withServer({}, async ({ app, port, baseUrl }) => {
    const auth = await login(baseUrl);
    assert.equal(auth.status, 200);
    const cookie = auth.cookie;

    const dashWs = await connectRawWs(port, '/ws/dashboard', { Cookie: cookie });
    const agentWs = await connectRawWs(port, '/');
    try {
      agentWs.sendJson({
        type: 'REGISTER_AGENT',
        clientId: 'prof_shoot_abort',
        tabId: 501,
        email: 'shooter@gmail.com',
        provider: 'gmail',
        status: 'Idle'
      });
      await agentWs.nextMessage((m) => m.type === 'REGISTER_SUCCESS');

      app.store.upsertOnlineTab({
        tabKey: 'prof_shoot_abort:tab_501',
        clientId: 'prof_shoot_abort',
        tabId: 501,
        accountId: 'shooter@gmail.com',
        email: 'shooter@gmail.com',
        provider: 'gmail',
        dataAllocated: 'r1@ex.com, r2@ex.com, r3@ex.com',
        isActive: true,
        isBlocked: false,
        status: 'Idle'
      });
      await apiPost(baseUrl, '/V3/relayCommandApi.php', cookie, {
        action: 'saveCompose',
        subject: 'Batch test {user}',
        body: '<p>Hello</p>'
      });
      await apiPost(baseUrl, '/V3/relayCommandApi.php', cookie, {
        action: 'saveShootSettings',
        gmail: 1,
        forceStart: false
      });

      // Dispatch 3 recipients staggered by 1s each; abort right after recipient 1 arrives.
      const shootRes = await apiPost(baseUrl, '/V3/relayCommandApi.php', cookie, { action: 'shoot' });
      assert.equal(shootRes.data.ok, true);
      assert.equal(shootRes.data.queuedTasks, 3);

      const startedEvt = await dashWs.nextMessage((m) => m.type === 'SHOOT_STARTED');
      assert.equal(startedEvt.shootState.active, true);

      const firstDispatch = await agentWs.nextMessage((m) => m.type === 'EXECUTE_DISPATCH');
      assert.equal(firstDispatch.recipientEmail, 'r1@ex.com');

      const abortRes = await apiPost(baseUrl, '/V3/relayCommandApi.php', cookie, { action: 'abortShoot' });
      assert.equal(abortRes.data.ok, true);
      assert.equal(abortRes.data.abortedShootId, shootRes.data.shootId);

      const agentAbort = await agentWs.nextMessage((m) => m.type === 'ABORT_DISPATCH');
      assert.equal(agentAbort.campaignId, shootRes.data.shootId);

      const dashAbort = await dashWs.nextMessage((m) => m.type === 'SHOOT_ABORTED');
      assert.equal(dashAbort.shootState.active, false);

      // Wait past the 1s delay for r2@ex.com; no further dispatches may arrive.
      await sleep(1300);
      const leaked = agentWs.messages.filter((m) => m.type === 'EXECUTE_DISPATCH');
      assert.equal(leaked.length, 0, `Expected 0 dispatches after abort, got ${leaked.map((m) => m.recipientEmail).join(', ')}`);

      // Daily quota reached blocks normal SHOOT
      app.store.state.shootQuota.dailyLimit = 10;
      app.store.state.shootQuota.sentToday = 10;
      app.store.save();

      const blocked = await apiPost(baseUrl, '/V3/relayCommandApi.php', cookie, { action: 'shoot' });
      assert.equal(blocked.data.ok, false);
      assert.match(blocked.data.error, /Daily send limit/i);

      // Enabling forceStart overrides daily quota and starts a clean new shoot
      await apiPost(baseUrl, '/V3/relayCommandApi.php', cookie, {
        action: 'saveShootSettings',
        forceStart: true
      });
      const forced = await apiPost(baseUrl, '/V3/relayCommandApi.php', cookie, { action: 'shoot' });
      assert.equal(forced.data.ok, true);
      assert.notEqual(forced.data.shootId, shootRes.data.shootId);
      assert.equal(forced.data.queuedTasks, 3);

      const forcedFirst = await agentWs.nextMessage((m) => m.type === 'EXECUTE_DISPATCH' && m.campaignId === forced.data.shootId);
      assert.equal(forcedFirst.recipientEmail, 'r1@ex.com');
      await apiPost(baseUrl, '/V3/relayCommandApi.php', cookie, { action: 'abortShoot' });
    } finally {
      dashWs.close();
      agentWs.close();
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. GMASS-2 / GMASS-4 behavioral lifecycle: domain filter, Stop, Pause/Resume
// ─────────────────────────────────────────────────────────────────────────────
test('GMASS domain filter excludes non-matching domains end-to-end and Stop aborts remaining dispatches', async () => {
  await withServer({}, async ({ port, baseUrl }) => {
    const auth = await login(baseUrl);
    const cookie = auth.cookie;

    const gmailAgent = await connectRawWs(port, '/');
    const outlookAgent = await connectRawWs(port, '/');
    try {
      gmailAgent.sendJson({
        type: 'REGISTER_AGENT',
        clientId: 'prof_gm_g',
        tabId: 11,
        email: 'allowed@gmail.com',
        provider: 'gmail'
      });
      outlookAgent.sendJson({
        type: 'REGISTER_AGENT',
        clientId: 'prof_gm_o',
        tabId: 12,
        email: 'excluded@outlook.com',
        provider: 'outlook'
      });
      await gmailAgent.nextMessage((m) => m.type === 'REGISTER_SUCCESS');
      await outlookAgent.nextMessage((m) => m.type === 'REGISTER_SUCCESS');

      // Domain filter rejects campaign when no sender matches
      const noMatch = await apiPost(baseUrl, '/api/gmass/send', cookie, {
        emails: 'target1@ex.com',
        subject: 'Hi',
        message: '<p>Test</p>',
        selectedDomains: ['yahoo.com']
      });
      assert.equal(noMatch.status, 400);
      assert.match(noMatch.data.error, /No online sender tabs/i);

      // Domain filter routes all 3 messages exclusively to @gmail.com sender
      const filteredSend = await apiPost(baseUrl, '/api/gmass/send', cookie, {
        emails: 't1@ex.com\nt2@ex.com\nt3@ex.com',
        subject: 'Domain check',
        message: '<p>Only gmail</p>',
        selectedDomains: ['gmail.com'],
        staggerMs: 0
      });
      assert.equal(filteredSend.data.ok, true);
      assert.equal(filteredSend.data.count, 3);

      const g1 = await gmailAgent.nextMessage((m) => m.type === 'EXECUTE_DISPATCH');
      const g2 = await gmailAgent.nextMessage((m) => m.type === 'EXECUTE_DISPATCH');
      const g3 = await gmailAgent.nextMessage((m) => m.type === 'EXECUTE_DISPATCH');
      assert.deepEqual([g1.recipientEmail, g2.recipientEmail, g3.recipientEmail], ['t1@ex.com', 't2@ex.com', 't3@ex.com']);
      assert.ok(filteredSend.data.sentLog.every((e) => e.sender === 'allowed@gmail.com'));
      await sleep(150);
      assert.equal(
        outlookAgent.messages.filter((m) => m.type === 'EXECUTE_DISPATCH').length,
        0,
        'Excluded domain @outlook.com must never receive GMASS dispatches'
      );

      // Stop aborts remaining staggered GMASS dispatches
      const stopSend = await apiPost(baseUrl, '/api/gmass/send', cookie, {
        emails: 's1@ex.com\ns2@ex.com\ns3@ex.com',
        subject: 'Stop test',
        message: '<p>Body</p>',
        selectedDomains: ['gmail.com'],
        staggerMs: 250
      });
      assert.equal(stopSend.data.ok, true);
      const s1 = await gmailAgent.nextMessage((m) => m.type === 'EXECUTE_DISPATCH' && m.campaignId === stopSend.data.gmassId);
      assert.equal(s1.recipientEmail, 's1@ex.com');

      const stopRes = await apiPost(baseUrl, '/api/gmass/stop', cookie, {});
      assert.equal(stopRes.data.stopped, true);
      assert.equal(stopRes.data.gmass.active, false);
      assert.equal(stopRes.data.gmass.paused, false);
      assert.equal(stopRes.data.gmass.statusText, 'Stopped');
      await gmailAgent.nextMessage((m) => m.type === 'ABORT_DISPATCH');

      await sleep(700);
      const afterStop = gmailAgent.messages.filter((m) => m.type === 'EXECUTE_DISPATCH' && m.campaignId === stopSend.data.gmassId);
      assert.equal(afterStop.length, 0, 'No further GMASS dispatches may fire after Stop');
    } finally {
      gmailAgent.close();
      outlookAgent.close();
    }
  });
});

test('GMASS Pause halts remaining dispatches and Resume dispatches the remaining queued recipients', async () => {
  await withServer({}, async ({ port, baseUrl }) => {
    const auth = await login(baseUrl);
    const cookie = auth.cookie;

    const agentWs = await connectRawWs(port, '/');
    try {
      agentWs.sendJson({
        type: 'REGISTER_AGENT',
        clientId: 'prof_gm_pr',
        tabId: 19,
        email: 'pr@gmail.com',
        provider: 'gmail'
      });
      await agentWs.nextMessage((m) => m.type === 'REGISTER_SUCCESS');

      const sendRes = await apiPost(baseUrl, '/api/gmass/send', cookie, {
        emails: 'p1@ex.com\np2@ex.com\np3@ex.com',
        subject: 'Pause/Resume test',
        message: '<p>Body</p>',
        staggerMs: 250
      });
      assert.equal(sendRes.data.ok, true);

      const first = await agentWs.nextMessage((m) => m.type === 'EXECUTE_DISPATCH');
      assert.equal(first.recipientEmail, 'p1@ex.com');

      const pauseRes = await apiPost(baseUrl, '/api/gmass/pause', cookie, {});
      assert.equal(pauseRes.data.paused, true);
      await agentWs.nextMessage((m) => m.type === 'ABORT_DISPATCH');

      // Wait longer than stagger interval while paused: p2 & p3 must NOT dispatch.
      await sleep(450);
      const whilePaused = agentWs.messages.filter((m) => m.type === 'EXECUTE_DISPATCH');
      assert.equal(whilePaused.length, 0, 'No GMASS messages should dispatch while paused');

      // Resume must finish dispatching the remaining queued recipients (p2@ex.com, p3@ex.com).
      const resumeRes = await apiPost(baseUrl, '/api/gmass/resume', cookie, {});
      assert.equal(resumeRes.data.resumed, true);

      // GENUINE BUG IN src/server/app.js: /api/gmass/pause clears __isGmass timers and
      // /api/gmass/resume never re-schedules the remaining 'scheduled' entries in sentLog.
      const second = await agentWs.nextMessage((m) => m.type === 'EXECUTE_DISPATCH', 1500);
      const third = await agentWs.nextMessage((m) => m.type === 'EXECUTE_DISPATCH', 1500);
      assert.deepEqual([second.recipientEmail, third.recipientEmail], ['p2@ex.com', 'p3@ex.com']);
    } finally {
      agentWs.close();
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Dashboard table filter chips, search filter, and partial-allocation confirm
// ─────────────────────────────────────────────────────────────────────────────
test('Dashboard filter chips (Duplicates, Blocked, Inactive, Sent > 0), search box, and partial-allocation confirm dialog', async () => {
  await withServer({}, async ({ app, baseUrl }) => {
    app.store.upsertOnlineTab({ tabKey: 'f1:1', tabId: 1, accountId: 'f1', email: 'dup@gmail.com', provider: 'gmail', tabName: 'Dup One', isActive: true, isBlocked: false, sent: 0, dataAllocated: 'lead1@ex.com' });
    app.store.upsertOnlineTab({ tabKey: 'f2:2', tabId: 2, accountId: 'f2', email: 'dup@gmail.com', provider: 'gmail', tabName: 'Dup Two', isActive: true, isBlocked: false, sent: 3, dataAllocated: '' });
    app.store.upsertOnlineTab({ tabKey: 'f3:3', tabId: 3, accountId: 'f3', email: 'blocked@yahoo.com', provider: 'yahoo', tabName: 'Blocked Y', isActive: true, isBlocked: true, sent: 0, dataAllocated: 'lead2@ex.com' });
    app.store.upsertOnlineTab({ tabKey: 'f4:4', tabId: 4, accountId: 'f4', email: 'offline@outlook.com', provider: 'outlook', tabName: 'Off O', isActive: false, isBlocked: false, status: 'Offline', sent: 0, dataAllocated: '' });
    app.store.upsertOnlineTab({ tabKey: 'f5:5', tabId: 5, accountId: 'f5', email: 'clean@icloud.com', provider: 'icloud', tabName: 'Clean I', isActive: true, isBlocked: false, sent: 7, dataAllocated: 'lead3@ex.com' });

    const browser = await chromium.launch({ headless: true });
    try {
      const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
      await page.goto(`${baseUrl}/Login.php`, { waitUntil: 'load' });
      await page.fill('#usr', ADMIN_USER);
      await page.fill('#pas', ADMIN_PASS);
      await Promise.all([page.waitForURL('**/V3/'), page.click('#loginButton')]);
      await page.waitForFunction(() => document.querySelectorAll('#onlineTabsBody tr').length === 5);

      // Duplicates chip
      await page.click('.filter-chip[data-filter="duplicates"]');
      assert.equal(await page.locator('#onlineTabsBody tr').count(), 2);
      // Combine with Sent > 0 -> intersection is single row (Dup Two)
      await page.click('.filter-chip[data-filter="sent"]');
      assert.equal(await page.locator('#onlineTabsBody tr').count(), 1);
      assert.match(await page.locator('#onlineTabsBody').innerText(), /Dup Two/);
      // Turn off duplicates -> Sent > 0 leaves Dup Two + Clean I
      await page.click('.filter-chip[data-filter="duplicates"]');
      assert.equal(await page.locator('#onlineTabsBody tr').count(), 2);
      assert.match(await page.locator('#onlineTabsBody').innerText(), /clean@icloud\.com/);
      await page.click('.filter-chip[data-filter="sent"]');
      assert.equal(await page.locator('#onlineTabsBody tr').count(), 5);

      // Blocked chip
      await page.click('.filter-chip[data-filter="blocked"]');
      assert.equal(await page.locator('#onlineTabsBody tr').count(), 1);
      assert.match(await page.locator('#onlineTabsBody').innerText(), /blocked@yahoo\.com/);
      await page.click('.filter-chip[data-filter="blocked"]');

      // Inactive chip
      await page.click('.filter-chip[data-filter="inactive"]');
      assert.equal(await page.locator('#onlineTabsBody tr').count(), 1);
      assert.match(await page.locator('#onlineTabsBody').innerText(), /offline@outlook\.com/);
      await page.click('.filter-chip[data-filter="inactive"]');

      // Email search filter + empty match state
      await page.fill('#tabSearchInput', 'icloud');
      assert.equal(await page.locator('#onlineTabsBody tr').count(), 1);
      assert.match(await page.locator('#onlineTabsBody').innerText(), /clean@icloud\.com/);
      await page.fill('#tabSearchInput', 'no-such-sender@invalid');
      assert.match(await page.locator('#onlineTabsBody').innerText(), /No tabs match your current filter/i);
      await page.fill('#tabSearchInput', '');
      assert.equal(await page.locator('#onlineTabsBody tr').count(), 5);

      // Partial allocation SHOOT confirm dialog: No cancels, Yes proceeds
      await page.fill('#composeSubject', 'Partial Check');
      await page.click('#composeEditor');
      await page.keyboard.type('Body text');
      await page.waitForTimeout(450);

      await page.click('#sendButton');
      await page.waitForSelector('#confirmDialog[open]');
      assert.match(await page.locator('#confirmDialogMsg').innerText(), /1 tab\(s\) have no data loaded/i);
      await page.click('#confirmNoBtn');
      await page.waitForFunction(() => !document.getElementById('confirmDialog').open);
      assert.equal(app.store.state.shootState.active, false);

      await page.click('#sendButton');
      await page.waitForSelector('#confirmDialog[open]');
      await page.click('#confirmYesBtn');
      await page.waitForFunction(() => !document.getElementById('confirmDialog').open);
      await page.waitForFunction(() => document.getElementById('abortShootBtn').hidden === false, { timeout: 3000 });
      assert.equal(app.store.state.shootState.active, true);
    } finally {
      await browser.close();
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Concurrent session eviction (force_evict) + CSRF protection + logout invalidation
// ─────────────────────────────────────────────────────────────────────────────
test('Concurrent session eviction (force_evict), single-use CSRF protection, and logout WS/cookie invalidation end-to-end', async () => {
  await withServer({ sessionLimit: 2 }, async ({ port, baseUrl }) => {
    // Bogus and empty CSRF tokens must be rejected
    const badCsrf = await login(baseUrl, { csrfToken: 'forged-token-123' });
    assert.equal(badCsrf.status, 401);
    assert.match(badCsrf.data.error, /Security token expired/i);

    const emptyCsrf = await login(baseUrl, { csrfToken: '' });
    assert.equal(emptyCsrf.status, 401);
    assert.match(emptyCsrf.data.error, /Security token expired/i);

    // Fetch single-use CSRF token for Device 1 and reuse must fail
    const csrf1 = (await (await fetch(`${baseUrl}/api/auth/csrf`)).json()).csrfToken;
    const dev1 = await login(baseUrl, { csrfToken: csrf1, userAgent: 'Macintosh Chrome' });
    assert.equal(dev1.status, 200);
    assert.equal(dev1.data.status, 'ok');

    const replayCsrf = await login(baseUrl, { csrfToken: csrf1 });
    assert.equal(replayCsrf.status, 401);
    assert.match(replayCsrf.data.error, /Security token expired/i);

    // Device 2 logs in cleanly (reaches limit=2)
    const csrf2 = (await (await fetch(`${baseUrl}/api/auth/csrf`)).json()).csrfToken;
    const dev2 = await login(baseUrl, { csrfToken: csrf2, userAgent: 'Windows Chrome' });
    assert.equal(dev2.status, 200);

    // Connect dashboard WS for Device 2 so we can verify logout closes it
    const dev2Ws = await connectRawWs(port, '/ws/dashboard', { Cookie: dev2.cookie });
    try {
      // Device 3 without force_evict hits session limit
      const csrf3 = (await (await fetch(`${baseUrl}/api/auth/csrf`)).json()).csrfToken;
      const dev3Limit = await login(baseUrl, { csrfToken: csrf3, userAgent: 'Linux Chrome' });
      assert.equal(dev3Limit.status, 200);
      assert.equal(dev3Limit.data.status, 'limit');
      assert.equal(dev3Limit.data.action_required, 'limit_reached');
      assert.equal(dev3Limit.data.activeDevices.length, 2);
      assert.equal(dev3Limit.data.activeDevices[0].willSignOut, true);

      // Device 3 with force_evict evicts oldest (Device 1)
      const csrf3b = (await (await fetch(`${baseUrl}/api/auth/csrf`)).json()).csrfToken;
      const dev3 = await login(baseUrl, { csrfToken: csrf3b, forceEvict: true, userAgent: 'Linux Chrome' });
      assert.equal(dev3.status, 200);
      assert.equal(dev3.data.status, 'ok');
      assert.equal(dev3.data.evicted.length, 1);

      // Device 1 invalidated; Device 2 and Device 3 remain valid
      assert.equal((await fetch(`${baseUrl}/api/tabs`, { headers: { Cookie: dev1.cookie } })).status, 401);
      const dev1Page = await fetch(`${baseUrl}/V3/`, { headers: { Cookie: dev1.cookie }, redirect: 'manual' });
      assert.equal(dev1Page.status, 302);
      assert.equal(dev1Page.headers.get('location'), '/Login.php');
      assert.equal((await fetch(`${baseUrl}/api/tabs`, { headers: { Cookie: dev2.cookie } })).status, 200);
      assert.equal((await fetch(`${baseUrl}/api/tabs`, { headers: { Cookie: dev3.cookie } })).status, 200);

      // Logout Device 2 clears cookies, invalidates session, closes WS, leaves Device 3 valid
      const logoutResp = await fetch(`${baseUrl}/logout`, { headers: { Cookie: dev2.cookie }, redirect: 'manual' });
      assert.equal(logoutResp.status, 302);
      assert.equal(logoutResp.headers.get('location'), '/Login.php');
      const logoutCookies = logoutResp.headers.getSetCookie ? logoutResp.headers.getSetCookie() : [];
      assert.ok(logoutCookies.some((c) => c.startsWith('relay_sid=;') && c.includes('Max-Age=0')));
      assert.ok(logoutCookies.some((c) => c.startsWith('PHPSESSID=;') && c.includes('Max-Age=0')));

      await Promise.race([dev2Ws.closePromise, sleep(1500)]);
      assert.equal(dev2Ws.closed, true, 'Device 2 dashboard WS must close on logout');
      assert.equal((await fetch(`${baseUrl}/api/tabs`, { headers: { Cookie: dev2.cookie } })).status, 401);
      assert.equal((await fetch(`${baseUrl}/api/tabs`, { headers: { Cookie: dev3.cookie } })).status, 200);
    } finally {
      dev2Ws.close();
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Offline / closed tab mid-shoot recovery
// ─────────────────────────────────────────────────────────────────────────────
test('Offline tab disconnect mid-shoot lets remaining active tabs finish without hanging or falsely reviving disconnected tab', async () => {
  await withServer({}, async ({ app, port, baseUrl }) => {
    const auth = await login(baseUrl);
    const cookie = auth.cookie;

    const agentA = await connectRawWs(port, '/');
    const agentB = await connectRawWs(port, '/');
    try {
      agentA.sendJson({ type: 'REGISTER_AGENT', clientId: 'prof_mid_a', tabId: 10, email: 'taba@gmail.com', provider: 'gmail' });
      agentB.sendJson({ type: 'REGISTER_AGENT', clientId: 'prof_mid_b', tabId: 20, email: 'tabb@gmail.com', provider: 'gmail' });
      await agentA.nextMessage((m) => m.type === 'REGISTER_SUCCESS');
      await agentB.nextMessage((m) => m.type === 'REGISTER_SUCCESS');

      app.store.upsertOnlineTab({ tabKey: 'prof_mid_a:tab_10', clientId: 'prof_mid_a', tabId: 10, accountId: 'taba@gmail.com', email: 'taba@gmail.com', provider: 'gmail', dataAllocated: 'a1@ex.com, a2@ex.com', isActive: true });
      app.store.upsertOnlineTab({ tabKey: 'prof_mid_b:tab_20', clientId: 'prof_mid_b', tabId: 20, accountId: 'tabb@gmail.com', email: 'tabb@gmail.com', provider: 'gmail', dataAllocated: 'b1@ex.com, b2@ex.com', isActive: true });
      await apiPost(baseUrl, '/V3/relayCommandApi.php', cookie, { action: 'saveCompose', subject: 'Mid-shoot', body: '<p>Hi</p>' });
      await apiPost(baseUrl, '/V3/relayCommandApi.php', cookie, { action: 'saveShootSettings', gmail: 1 });

      const shoot = await apiPost(baseUrl, '/V3/relayCommandApi.php', cookie, { action: 'shoot' });
      assert.equal(shoot.data.ok, true);
      assert.equal(shoot.data.queuedTasks, 4);

      const a1 = await agentA.nextMessage((m) => m.type === 'EXECUTE_DISPATCH');
      const b1 = await agentB.nextMessage((m) => m.type === 'EXECUTE_DISPATCH');
      assert.equal(a1.recipientEmail, 'a1@ex.com');
      assert.equal(b1.recipientEmail, 'b1@ex.com');

      // Disconnect Agent A mid-shoot
      agentA.close();
      await sleep(100);
      assert.equal(app.store.state.onlineTabs['prof_mid_a:tab_10'].isActive, false);
      assert.equal(app.store.state.onlineTabs['prof_mid_a:tab_10'].status, 'Offline');

      // Agent B must still receive its second queued recipient cleanly
      const b2 = await agentB.nextMessage((m) => m.type === 'EXECUTE_DISPATCH', 2000);
      assert.equal(b2.recipientEmail, 'b2@ex.com');

      await sleep(200);
      // GENUINE BUG IN src/server/app.js (dispatchShoot timer handler):
      // Re-upserting stale snapshot `...task.tab` (with isActive: true) revives the
      // disconnected tab back to isActive: true / 'Queued (No Ext)' after it went Offline.
      const tabAAfter = app.store.state.onlineTabs['prof_mid_a:tab_10'];
      assert.equal(tabAAfter.isActive, false, `Disconnected tab A should stay Offline/inactive, got status="${tabAAfter.status}" isActive=${tabAAfter.isActive}`);
    } finally {
      agentA.close();
      agentB.close();
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. SMS Verification Pool WS IPC & Custom Tag circular ref / counter persistence
// ─────────────────────────────────────────────────────────────────────────────
test('SMS Verification Pool prevents concurrent double-claim, handles release/exhaustion/error/verify, and resets permanent errors only', async () => {
  await withServer({}, async ({ port, baseUrl }) => {
    const auth = await login(baseUrl);
    const cookie = auth.cookie;

    const syncRes = await apiPost(baseUrl, '/api/verification/sync', cookie, {
      raw: '+15550001111|https://sms.example/1\n+15550002222|https://sms.example/2'
    });
    assert.equal(syncRes.data.ok, true);
    assert.deepEqual(syncRes.data.stats, { total: 2, available: 2, in_use: 0, verified: 0, permanent_error: 0 });

    const a1 = await connectRawWs(port, '/');
    const a2 = await connectRawWs(port, '/');
    const a3 = await connectRawWs(port, '/');
    try {
      // Simultaneous claim from two agents must assign two DISTINCT numbers
      a1.sendJson({ type: 'SMS_POOL_REQUEST', requestId: 'c1', email: 'u1@gmail.com' });
      a2.sendJson({ type: 'SMS_POOL_REQUEST', requestId: 'c2', email: 'u2@gmail.com' });
      const [r1, r2] = await Promise.all([
        a1.nextMessage((m) => m.type === 'SMS_POOL_RESPONSE' && m.requestId === 'c1'),
        a2.nextMessage((m) => m.type === 'SMS_POOL_RESPONSE' && m.requestId === 'c2')
      ]);
      assert.ok(r1.item && r2.item);
      assert.notEqual(r1.item.phone, r2.item.phone);

      // Re-request by same email returns its existing lease (idempotent)
      a1.sendJson({ type: 'SMS_POOL_REQUEST', requestId: 'c1b', email: 'u1@gmail.com' });
      const r1b = await a1.nextMessage((m) => m.type === 'SMS_POOL_RESPONSE' && m.requestId === 'c1b');
      assert.equal(r1b.item.phone, r1.item.phone);

      // Third agent sees pool exhaustion -> null
      a3.sendJson({ type: 'SMS_POOL_REQUEST', requestId: 'c3', email: 'u3@gmail.com' });
      const r3 = await a3.nextMessage((m) => m.type === 'SMS_POOL_RESPONSE' && m.requestId === 'c3');
      assert.equal(r3.item, null);

      // Mark phone 1 as permanent error, release phone 2, then let agent 3 claim & verify phone 2
      a1.sendJson({ type: 'SMS_POOL_ERROR', phone: r1.item.phone, error: 'Blocked by Google' });
      a2.sendJson({ type: 'SMS_POOL_RELEASE', email: 'u2@gmail.com' });
      await sleep(120);

      a3.sendJson({ type: 'SMS_POOL_REQUEST', requestId: 'c3b', email: 'u3@gmail.com' });
      const r3b = await a3.nextMessage((m) => m.type === 'SMS_POOL_RESPONSE' && m.requestId === 'c3b');
      assert.equal(r3b.item.phone, r2.item.phone);

      a3.sendJson({ type: 'SMS_POOL_VERIFY', phone: r2.item.phone });
      // Attempting to release a verified number must be a no-op
      a3.sendJson({ type: 'SMS_POOL_RELEASE', phone: r2.item.phone });
      await sleep(120);

      const state = await (await fetch(`${baseUrl}/api/verification`, { headers: { Cookie: cookie } })).json();
      assert.deepEqual(state.stats, { total: 2, available: 0, in_use: 0, verified: 1, permanent_error: 1 });

      // Reset permanent errors frees only phone 1, leaving verified phone 2 intact
      const resetRes = await apiPost(baseUrl, '/api/verification/reset-errors', cookie, {});
      assert.equal(resetRes.data.resetCount, 1);
      assert.deepEqual(resetRes.data.stats, { total: 2, available: 1, in_use: 0, verified: 1, permanent_error: 0 });
    } finally {
      a1.close();
      a2.close();
      a3.close();
    }
  });
});

test('Custom tag sequential counter persists across dispatches and circular custom tags terminate safely during preview', async () => {
  await withServer({}, async ({ app, port, baseUrl, tmpDir }) => {
    const auth = await login(baseUrl);
    const cookie = auth.cookie;

    // Create sequential custom tag
    const tagRes = await apiPost(baseUrl, '/api/tags', cookie, {
      name: 'seqTier',
      values: ['ALPHA', 'BETA', 'GAMMA'],
      type: 'sequential'
    });
    assert.equal(tagRes.data.ok, true);

    const agentWs = await connectRawWs(port, '/');
    try {
      agentWs.sendJson({ type: 'REGISTER_AGENT', clientId: 'prof_seq', tabId: 77, email: 'seq@gmail.com', provider: 'gmail' });
      await agentWs.nextMessage((m) => m.type === 'REGISTER_SUCCESS');

      app.store.upsertOnlineTab({
        tabKey: 'prof_seq:tab_77',
        clientId: 'prof_seq',
        tabId: 77,
        accountId: 'seq@gmail.com',
        email: 'seq@gmail.com',
        provider: 'gmail',
        isActive: true
      });
      await apiPost(baseUrl, '/V3/relayCommandApi.php', cookie, {
        action: 'saveCompose',
        subject: 'Tier {seqTier}',
        body: '<p>Assigned {seqTier}</p>'
      });

      // Shoot 1: 2 recipients -> ALPHA, BETA
      await apiPost(baseUrl, '/V3/relayCommandApi.php', cookie, { action: 'addTestData', emails: 'd1@ex.com\nd2@ex.com' });
      const s1 = await apiPost(baseUrl, '/V3/relayCommandApi.php', cookie, { action: 'testShoot' });
      assert.equal(s1.data.ok, true);
      const m1 = await agentWs.nextMessage((m) => m.type === 'EXECUTE_DISPATCH');
      const m2 = await agentWs.nextMessage((m) => m.type === 'EXECUTE_DISPATCH');
      assert.equal(m1.subject, 'Tier ALPHA');
      assert.equal(m2.subject, 'Tier BETA');

      // Shoot 2: counter persists -> GAMMA, then wraps to ALPHA
      const s2 = await apiPost(baseUrl, '/V3/relayCommandApi.php', cookie, { action: 'testShoot' });
      assert.equal(s2.data.ok, true);
      const m3 = await agentWs.nextMessage((m) => m.type === 'EXECUTE_DISPATCH');
      const m4 = await agentWs.nextMessage((m) => m.type === 'EXECUTE_DISPATCH');
      assert.equal(m3.subject, 'Tier GAMMA');
      assert.equal(m4.subject, 'Tier ALPHA');

      // Verify counter is persisted on disk across fresh RelayStore reload
      const reloaded = new RelayStore({ dataDir: path.join(tmpDir, 'data') });
      assert.equal(reloaded.state.tagCounters['{seqTier}'], 4);

      // Circular tag definition: preview must terminate cleanly without stack overflow
      await apiPost(baseUrl, '/api/tags', cookie, { name: 'cycA', values: ['{cycB}'], type: 'static' });
      await apiPost(baseUrl, '/api/tags', cookie, { name: 'cycB', values: ['{cycA}'], type: 'static' });
      const preview = await apiPost(baseUrl, '/api/tags/preview', cookie, {
        template: 'Loop: {cycA}',
        recipient: 'check@ex.com'
      });
      assert.equal(preview.status, 200);
      assert.equal(preview.data.ok, true);
      assert.match(preview.data.output, /Loop:/);
    } finally {
      agentWs.close();
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. WebSocket agent disconnect -> Offline -> reconnect & PONG_TABS restores cleanly
// ─────────────────────────────────────────────────────────────────────────────
test('WS agent disconnect marks signed-in tabs Offline (prunes login-pending) and reconnect PONG_TABS restores Online without duplicates', async () => {
  await withServer({}, async ({ app, port, baseUrl }) => {
    const auth = await login(baseUrl);
    const cookie = auth.cookie;

    const dashWs = await connectRawWs(port, '/ws/dashboard', { Cookie: cookie });
    const agent1 = await connectRawWs(port, '/');
    let agent2 = null;
    try {
      agent1.sendJson({
        type: 'PONG_TABS',
        clientId: 'prof_reconn',
        tabs: [
          { tabId: 101, email: 'acc1@gmail.com', provider: 'gmail', title: 'Inbox 1', status: 'Idle', inboxCount: 12 },
          { tabId: 102, email: 'acc2@gmail.com', provider: 'gmail', title: 'Inbox 2', status: 'Idle', inboxCount: 5 },
          { tabId: 103, email: 'Login Pending', provider: 'gmail', url: 'https://accounts.google.com/ServiceLogin', status: 'login_pending' }
        ]
      });
      const initialUpd = await dashWs.nextMessage((m) => m.type === 'TABS_UPDATED' && m.onlineTabs.length === 3);
      assert.equal(initialUpd.onlineTabs.length, 3);

      // Seed allocated data & sent count on tab 101 to verify preservation across reconnect
      app.store.state.onlineTabs['prof_reconn:tab_101'].dataAllocated = 'keep@ex.com';
      app.store.state.onlineTabs['prof_reconn:tab_101'].sent = 4;
      app.store.save();

      // Disconnect agent -> signed-in tabs marked Offline, login_pending pruned
      agent1.close();
      const offUpd = await dashWs.nextMessage(
        (m) => m.type === 'TABS_UPDATED' && m.onlineTabs.length === 2 && m.onlineTabs.every((t) => t.status === 'Offline' && t.isActive === false)
      );
      assert.equal(offUpd.onlineTabs.length, 2);

      // Reconnect with same clientId and send PONG_TABS -> restores Online with NO duplicates
      agent2 = await connectRawWs(port, '/');
      agent2.sendJson({
        type: 'PONG_TABS',
        clientId: 'prof_reconn',
        tabs: [
          { tabId: 101, email: 'acc1@gmail.com', provider: 'gmail', title: 'Inbox 1', status: 'Idle', inboxCount: 13 },
          { tabId: 102, email: 'acc2@gmail.com', provider: 'gmail', title: 'Inbox 2', status: 'Idle', inboxCount: 6 }
        ]
      });
      const onUpd = await dashWs.nextMessage(
        (m) => m.type === 'TABS_UPDATED' && m.onlineTabs.length === 2 && m.onlineTabs.every((t) => t.isActive === true && t.status === 'Idle')
      );
      assert.equal(onUpd.onlineTabs.length, 2);
      assert.deepEqual(
        onUpd.onlineTabs.map((t) => t.key).sort(),
        ['prof_reconn:tab_101', 'prof_reconn:tab_102']
      );
      const t101 = onUpd.onlineTabs.find((t) => t.tabId === 101);
      assert.equal(t101.inbox, 13);
      assert.equal(t101.dataAllocated, 'keep@ex.com');
      assert.equal(t101.sent, 4);
    } finally {
      dashWs.close();
      agent1.close();
      if (agent2) agent2.close();
    }
  });
});
