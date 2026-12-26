'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { chromium } = require('playwright');

const extDir = path.resolve(__dirname, '../extension');
const extLayout = require('../extension/lib/window-layout');
const srvLayout = require('../src/server/windowLayout');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function encodeServerTextFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  let header;
  if (payload.length < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = payload.length;
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  return Buffer.concat([header, payload]);
}

function startMockWsServer() {
  return new Promise((resolve) => {
    const sockets = new Set();
    let onConnectedResolve = null;
    const connectedPromise = new Promise((r) => { onConnectedResolve = r; });

    const server = http.createServer((req, res) => {
      res.writeHead(404);
      res.end();
    });

    server.on('upgrade', (req, socket) => {
      const key = req.headers['sec-websocket-key'];
      const accept = crypto
        .createHash('sha1')
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
      );
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.on('error', () => sockets.delete(socket));
      if (onConnectedResolve) {
        const fn = onConnectedResolve;
        onConnectedResolve = null;
        fn(socket);
      }
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        wsUrl: `ws://127.0.0.1:${addr.port}/ws/agent`,
        waitForClient(timeoutMs = 8000) {
          if (sockets.size > 0) return Promise.resolve([...sockets][0]);
          return Promise.race([
            connectedPromise,
            new Promise((_, rej) => setTimeout(() => rej(new Error('Timed out waiting for extension WS client')), timeoutMs))
          ]);
        },
        sendJson(obj) {
          const frame = encodeServerTextFrame(JSON.stringify(obj));
          for (const sock of sockets) {
            if (!sock.destroyed) sock.write(frame);
          }
        },
        async close() {
          for (const sock of sockets) sock.destroy();
          await new Promise((r) => server.close(r));
        }
      });
    });
  });
}

async function launchExtensionContext(prefix, screenArg = '--screen-info={1440x900}') {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const profileDir = path.join(tmpDir, 'profile');
  fs.mkdirSync(profileDir, { recursive: true });

  const context = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless: true,
    viewport: null,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      `--disable-extensions-except=${extDir}`,
      `--load-extension=${extDir}`,
      screenArg
    ]
  });

  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 10000 });
  const extId = sw.url().split('/')[2];

  return { tmpDir, context, sw, extId };
}

async function openPopupWindow(context, sw, extId) {
  const popupUrl = `chrome-extension://${extId}/popup/popup.html`;
  const popupPagePromise = context.waitForEvent('page', { timeout: 10000 });
  const winId = await sw.evaluate(async (url) => {
    const w = await chrome.windows.create({
      url,
      type: 'popup',
      width: 780,
      height: 680,
      left: 620,
      top: 120,
      focused: true
    });
    return w.id;
  }, popupUrl);
  const popupPage = await popupPagePromise;
  await popupPage.waitForLoadState('load');
  await popupPage.setViewportSize({ width: 780, height: 680 });
  return { popupPage, popupWinId: winId };
}

async function setupMockMailRoutes(context) {
  await context.route('https://mail.google.com/**', (route) => {
    const u = new URL(route.request().url());
    const email = u.searchParams.get('email') || 'shared.sender@gmail.com';
    const label = u.searchParams.get('label') || 'Inbox';
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: `<!doctype html><html><head><title>${label} - ${email} - Gmail</title></head><body><h1>Gmail</h1><div class="gb_d" aria-label="Google Account: (${email})"></div></body></html>`
    });
  });
  await context.route('https://outlook.live.com/**', (route) => {
    const u = new URL(route.request().url());
    const email = u.searchParams.get('email') || 'outlook.user@outlook.com';
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: `<!doctype html><html><head><title>Mail - ${email} - Outlook</title></head><body><h1>Outlook</h1></body></html>`
    });
  });
  await context.route('https://accounts.google.com/**', (route) => {
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><head><title>Google Sign In</title></head><body><h1>Sign In</h1></body></html>'
    });
  });
}

async function getWindowBoundsSnapshot(sw, winIds) {
  return sw.evaluate(async (ids) => {
    return Promise.all(
      ids.map(async (id) => {
        const w = await chrome.windows.get(id);
        return { id: w.id, left: w.left, top: w.top, width: w.width, height: w.height, state: w.state, focused: w.focused };
      })
    );
  }, winIds);
}

test('1. Parity & tight-screen bounds: window-layout.js and src/server/windowLayout.js stay 100% identical', () => {
  for (const [sw, sh, ax, ay] of [
    [1366, 768, 36, 48],
    [1366, 768, 800, 350],
    [1536, 864, 36, 48],
    [1536, 864, 306, 408],
    [1536, 864, 900, 440],
    [1440, 900, 14, 15]
  ]) {
    const seen = new Set();
    for (let i = 0; i < 10; i++) {
      const opts = {
        slotIndex: i,
        anchorLeft: ax,
        anchorTop: ay,
        includeAnchorAtSlotZero: true,
        screenWidth: sw,
        screenHeight: sh
      };
      const extB = extLayout.computeStaggerWindowBounds(opts);
      const srvB = srvLayout.computeStaggerWindowBounds(opts);
      assert.deepEqual(extB, srvB, `Parity mismatch for ${sw}x${sh} anchor (${ax},${ay}) slot ${i}`);
      assert.ok(extB.left >= 0 && extB.left + extB.width <= sw, `Out of X bounds: ${JSON.stringify(extB)} on ${sw}x${sh}`);
      assert.ok(extB.top >= 0 && extB.top + extB.height <= sh, `Out of Y bounds: ${JSON.stringify(extB)} on ${sw}x${sh}`);
      seen.add(`${extB.left},${extB.top}`);
    }
    assert.equal(seen.size, 10, `Expected 10 distinct coordinates for ${sw}x${sh} anchor (${ax},${ay})`);
  }
});

test('2. Repeat Reorder Tabs idempotency (1+9 windows, 4x clicks), real user drag re-anchor, and popup focus', async () => {
  const { tmpDir, context, sw, extId } = await launchExtensionContext('ns-beh-reorder-');

  try {
    await setupMockMailRoutes(context);
    const { popupPage, popupWinId } = await openPopupWindow(context, sw, extId);

    // Open 1 + 9 Gmail windows via OPEN_TABS_GRID (using about:blank + page.goto so context.route intercepts 100% of requests with zero real network calls)
    const openGridAndRoute = async (count, targetUrls) => {
      const pendingPages = [];
      const onPage = (p) => pendingPages.push(p);
      context.on('page', onPage);
      let res;
      try {
        res = await popupPage.evaluate((n) =>
          chrome.runtime.sendMessage({
            action: 'OPEN_TABS_GRID',
            count: n,
            provider: 'gmail',
            startUrls: Array(n).fill('about:blank'),
            screenWidth: 1440,
            screenHeight: 900
          }), count);
        for (let i = 0; i < 40 && pendingPages.length < count; i++) await sleep(50);
      } finally {
        context.off('page', onPage);
      }
      assert.equal(res.ok, true);
      assert.equal(res.opened.length, count);
      const pageList = pendingPages.slice(0, count);
      assert.equal(pageList.length, count, `Expected ${count} created pages, got ${pageList.length}`);
      await Promise.all(
        pageList.map((p, idx) => p.goto(targetUrls[idx], { waitUntil: 'load' }))
      );
      return res.opened;
    };

    const opened1 = await openGridAndRoute(1, ['https://mail.google.com/mail/u/0/?email=acct01@gmail.com#inbox']);
    const urls9 = Array.from({ length: 9 }, (_, i) =>
      `https://mail.google.com/mail/u/0/?email=acct${String(i + 2).padStart(2, '0')}@gmail.com#inbox`
    );
    const opened9 = await openGridAndRoute(9, urls9);

    const allWinIds = [...opened1, ...opened9].map((o) => o.windowId);
    assert.equal(allWinIds.length, 10);

    // Wait for tabs to finish loading so popup displays all 10
    await popupPage.click('#openExistingBtn');
    await popupPage.waitForFunction(() => document.getElementById('noOfTabs')?.textContent === '10', null, { timeout: 10000 });

    const clickReorderAndSnapshot = async () => {
      await popupPage.evaluate(() => {
        const el = document.getElementById('popupStatusMsg');
        if (el) el.textContent = '';
      });
      await popupPage.click('#reorderTabsBtn');
      await popupPage.waitForFunction(() => {
        const el = document.getElementById('popupStatusMsg');
        return el && el.textContent.includes('Reordered 10 tab(s).');
      }, null, { timeout: 10000 });
      // Wait 450ms+ so Chromium emits onBoundsChanged events between clicks
      await sleep(450);
      return getWindowBoundsSnapshot(sw, allWinIds);
    };

    const snap1 = await clickReorderAndSnapshot();
    const snap2 = await clickReorderAndSnapshot();
    const snap3 = await clickReorderAndSnapshot();
    const snap4 = await clickReorderAndSnapshot();

    const coordsOnly = (snap) => snap.map(({ id, left, top }) => ({ id, left, top }));
    assert.deepEqual(coordsOnly(snap2), coordsOnly(snap1), 'Click 2 drifted from Click 1');
    assert.deepEqual(coordsOnly(snap3), coordsOnly(snap1), 'Click 3 drifted from Click 1');
    assert.deepEqual(coordsOnly(snap4), coordsOnly(snap1), 'Click 4 drifted from Click 1');

    // Verify zero horizontal scatter and exact cascade steps from top-left window
    const sorted = snap1.slice().sort((a, b) => a.top - b.top || a.left - b.left);
    assert.equal(new Set(sorted.map((w) => `${w.left},${w.top}`)).size, 10);
    for (let i = 1; i < sorted.length; i++) {
      assert.equal(sorted[i].left - sorted[i - 1].left, 15, `Step X mismatch at index ${i}`);
      assert.equal(sorted[i].top - sorted[i - 1].top, 20, `Step Y mismatch at index ${i}`);
    }

    // Popup window must stay focused / regain focus after Reorder Tabs
    const popupWinAfter = await sw.evaluate((id) => chrome.windows.get(id), popupWinId);
    assert.equal(popupWinAfter.focused, true, 'Control Browser - BIN4RY popup window must remain focused after Reorder Tabs');

    // Wait for programmatic move suppression (900ms) to expire, then move Window 1 manually
    await sleep(1100);
    await sw.evaluate(async (winId) => {
      await chrome.windows.update(winId, { left: 220, top: 140 });
    }, allWinIds[0]);
    await sleep(350);

    const movedSnap1 = await clickReorderAndSnapshot();
    const movedSnap2 = await clickReorderAndSnapshot();

    assert.deepEqual(coordsOnly(movedSnap2), coordsOnly(movedSnap1), 'Repeat click after moving Window 1 drifted');
    const screenMetrics = await popupPage.evaluate(() => ({
      availW: window.screen?.availWidth || 1440,
      availH: window.screen?.availHeight || 900,
      availLeft: Number(window.screen?.availLeft || 0),
      availTop: Number(window.screen?.availTop || 0)
    }));
    const expectedMovedSlot0 = extLayout.computeStaggerWindowBounds({
      slotIndex: 0,
      anchorLeft: 220,
      anchorTop: 140,
      includeAnchorAtSlotZero: true,
      screenWidth: screenMetrics.availW,
      screenHeight: screenMetrics.availH,
      availLeft: screenMetrics.availLeft,
      availTop: screenMetrics.availTop
    });
    const expectedMovedSlot9 = extLayout.computeStaggerWindowBounds({
      slotIndex: 9,
      anchorLeft: 220,
      anchorTop: 140,
      includeAnchorAtSlotZero: true,
      screenWidth: screenMetrics.availW,
      screenHeight: screenMetrics.availH,
      availLeft: screenMetrics.availLeft,
      availTop: screenMetrics.availTop
    });
    assert.ok(
      movedSnap1.some((w) => w.left === expectedMovedSlot0.left && w.top === expectedMovedSlot0.top),
      `Anchor slot 0 (${expectedMovedSlot0.left},${expectedMovedSlot0.top}) must be present after moving Window 1: ${JSON.stringify(coordsOnly(movedSnap1))}`
    );
    assert.ok(
      movedSnap1.some((w) => w.left === expectedMovedSlot9.left && w.top === expectedMovedSlot9.top),
      `Slot 9 (${expectedMovedSlot9.left},${expectedMovedSlot9.top}) must match layout math from moved Window 1: ${JSON.stringify(coordsOnly(movedSnap1))}`
    );

    // Move a NON-slot-0 tail window (Window 10) after suppression expires and verify repeat reorder stays idempotent
    await sleep(1100);
    await sw.evaluate(async (winId) => {
      await chrome.windows.update(winId, { left: 100, top: 90 });
    }, allWinIds[9]);
    await sleep(350);

    const tailMoveSnap1 = await clickReorderAndSnapshot();
    const tailMoveSnap2 = await clickReorderAndSnapshot();
    assert.deepEqual(coordsOnly(tailMoveSnap2), coordsOnly(tailMoveSnap1), 'Repeat click after moving non-slot-0 window drifted');
    const tailSlot0 = tailMoveSnap1.find((w) => w.id === allWinIds[0]);
    assert.equal(tailSlot0.left, 100);
    assert.equal(tailSlot0.top, 90);

    // Unfocus popup by focusing a mail window, send REORDER_TABS, verify popup regains focus
    await sw.evaluate((id) => chrome.windows.update(id, { focused: true }), allWinIds[0]);
    await sleep(150);
    await popupPage.evaluate(() => chrome.runtime.sendMessage({ action: 'REORDER_TABS', screenWidth: 1440, screenHeight: 900 }));
    await sleep(250);
    const popupRegained = await sw.evaluate((id) => chrome.windows.get(id), popupWinId);
    assert.equal(popupRegained.focused, true, 'Popup window must regain focus after REORDER_TABS');
  } finally {
    await context.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('3. Error isolation per-tab vs email-wide, SENT recovery, and fatal/BLOCKED verificationStatuses', async () => {
  const { tmpDir, context, sw, extId } = await launchExtensionContext('ns-beh-errors-');

  try {
    await setupMockMailRoutes(context);
    const { popupPage } = await openPopupWindow(context, sw, extId);

    const sharedEmail = 'shared.sender@gmail.com';
    const tabIds = [];
    for (let i = 1; i <= 3; i++) {
      const pagePromise = context.waitForEvent('page', { timeout: 10000 });
      const winId = await sw.evaluate(async () => {
        const w = await chrome.windows.create({ url: 'about:blank', width: 520, height: 420, focused: false });
        return w.id;
      });
      const page = await pagePromise;
      await page.goto(`https://mail.google.com/mail/u/0/?email=${encodeURIComponent(sharedEmail)}&label=Tab${i}`, { waitUntil: 'load' });
      const tid = await sw.evaluate(async (id) => {
        const w = await chrome.windows.get(id, { populate: true });
        return w.tabs[0].id;
      }, winId);
      tabIds.push(tid);
    }

    // All 3 tabs register INBOX_READY with the SAME email via real isolated-world sender.tab.id
    for (const tid of tabIds) {
      await sw.evaluate(async ({ tabId, email }) => {
        await chrome.scripting.executeScript({
          target: { tabId },
          func: (em) => chrome.runtime.sendMessage({
            action: 'INBOX_READY',
            email: em,
            provider: 'gmail',
            inboxCount: 10,
            draftCount: 1,
            sentCount: 5,
            spamCount: 0
          }),
          args: [email]
        });
      }, { tabId: tid, email: sharedEmail });
    }
    // Allow gmail-driver.js initial boot poll (450ms) to finish before injecting FAILED
    await sleep(650);

    // Tab 1 reports transient compose failure
    await sw.evaluate(async ({ tabId, email }) => {
      await chrome.scripting.executeScript({
        target: { tabId },
        func: (em) => chrome.runtime.sendMessage({
          action: 'TASK_STATUS_UPDATE',
          email: em,
          status: 'FAILED',
          step: 'Error',
          errorMessage: 'Gmail Compose box could not be opened'
        }),
        args: [email]
      });
    }, { tabId: tabIds[0], email: sharedEmail });
    await sleep(250);

    const afterFail = await popupPage.evaluate(() => chrome.runtime.sendMessage({ action: 'GET_OPEN_TABS' }));
    assert.equal(afterFail.ok, true);
    const byId = Object.fromEntries(afterFail.tabs.map((t) => [t.id, t]));
    assert.equal(byId[tabIds[0]].status, 'Error', 'Only Tab 1 should report Error');
    assert.equal(byId[tabIds[1]].status, 'Ready', 'Sibling Tab 2 must remain Ready');
    assert.equal(byId[tabIds[2]].status, 'Ready', 'Sibling Tab 3 must remain Ready');
    assert.equal(
      afterFail.statuses[sharedEmail.toLowerCase()],
      undefined,
      'Transient FAILED send error must NOT write email-wide verificationStatuses'
    );

    // Tab 1 reports SENT -> recovers cleanly to Ready
    await sw.evaluate(async ({ tabId, email }) => {
      await chrome.scripting.executeScript({
        target: { tabId },
        func: (em) => chrome.runtime.sendMessage({
          action: 'TASK_STATUS_UPDATE',
          email: em,
          status: 'SENT',
          step: 'Sent'
        }),
        args: [email]
      });
    }, { tabId: tabIds[0], email: sharedEmail });
    await sleep(250);

    const afterSent = await popupPage.evaluate(() => chrome.runtime.sendMessage({ action: 'GET_OPEN_TABS' }));
    const byIdSent = Object.fromEntries(afterSent.tabs.map((t) => [t.id, t]));
    assert.equal(byIdSent[tabIds[0]].status, 'Ready', 'Tab 1 must recover to Ready after SENT');
    assert.equal(byIdSent[tabIds[1]].status, 'Ready');
    assert.equal(byIdSent[tabIds[2]].status, 'Ready');

    // Non-fatal BLOCKED writes verificationStatuses (severity: action), and SENT clears it
    await sw.evaluate(async ({ tabId, email }) => {
      await chrome.scripting.executeScript({
        target: { tabId },
        func: (em) => chrome.runtime.sendMessage({
          action: 'TASK_STATUS_UPDATE',
          email: em,
          status: 'BLOCKED',
          step: 'Captcha Required',
          errorMessage: 'Captcha required'
        }),
        args: [email]
      });
    }, { tabId: tabIds[0], email: sharedEmail });
    await sleep(250);

    const afterBlocked = await popupPage.evaluate(() => chrome.runtime.sendMessage({ action: 'GET_VERIFICATION_STATUSES' }));
    assert.ok(afterBlocked.statuses[sharedEmail.toLowerCase()], 'BLOCKED must populate verificationStatuses');
    assert.equal(afterBlocked.statuses[sharedEmail.toLowerCase()].severity, 'action');

    await sw.evaluate(async ({ tabId, email }) => {
      await chrome.scripting.executeScript({
        target: { tabId },
        func: (em) => chrome.runtime.sendMessage({
          action: 'TASK_STATUS_UPDATE',
          email: em,
          status: 'SENT',
          step: 'Sent'
        }),
        args: [email]
      });
    }, { tabId: tabIds[0], email: sharedEmail });
    await sleep(250);

    const afterBlockedCleared = await popupPage.evaluate(() => chrome.runtime.sendMessage({ action: 'GET_VERIFICATION_STATUSES' }));
    assert.equal(
      afterBlockedCleared.statuses[sharedEmail.toLowerCase()],
      undefined,
      'SENT must clear non-fatal BLOCKED entry from verificationStatuses'
    );

    // Fatal account error ("limit for sending" / "disabled") populates fatal verificationStatuses and SENT does NOT clear it
    await sw.evaluate(async ({ tabId, email }) => {
      await chrome.scripting.executeScript({
        target: { tabId },
        func: (em) => chrome.runtime.sendMessage({
          action: 'TASK_STATUS_UPDATE',
          email: em,
          status: 'FAILED',
          step: 'Account Limited',
          errorMessage: 'You have reached a limit for sending mail'
        }),
        args: [email]
      });
    }, { tabId: tabIds[0], email: sharedEmail });
    await sleep(250);

    const afterFatal = await popupPage.evaluate(() => chrome.runtime.sendMessage({ action: 'GET_VERIFICATION_STATUSES' }));
    assert.ok(afterFatal.statuses[sharedEmail.toLowerCase()], 'Fatal sending limit error must populate verificationStatuses');
    assert.equal(afterFatal.statuses[sharedEmail.toLowerCase()].severity, 'fatal');

    await sw.evaluate(async ({ tabId, email }) => {
      await chrome.scripting.executeScript({
        target: { tabId },
        func: (em) => chrome.runtime.sendMessage({
          action: 'TASK_STATUS_UPDATE',
          email: em,
          status: 'SENT',
          step: 'Sent'
        }),
        args: [email]
      });
    }, { tabId: tabIds[0], email: sharedEmail });
    await sleep(250);

    const afterFatalAndSent = await popupPage.evaluate(() => chrome.runtime.sendMessage({ action: 'GET_VERIFICATION_STATUSES' }));
    assert.ok(afterFatalAndSent.statuses[sharedEmail.toLowerCase()], 'Fatal verificationStatuses entry must NOT be cleared by non-fatal SENT');
  } finally {
    await context.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('4. ALLOCATE_TAB_DATA WS bridge routes to exact target tab by tabId and email fallback (Gmail + Outlook)', async () => {
  const mockWs = await startMockWsServer();
  const { tmpDir, context, sw, extId } = await launchExtensionContext('ns-beh-alloc-');

  try {
    await setupMockMailRoutes(context);
    const { popupPage } = await openPopupWindow(context, sw, extId);

    const openMailTab = async (url) => {
      const pagePromise = context.waitForEvent('page', { timeout: 10000 });
      const winId = await sw.evaluate(async () => {
        const w = await chrome.windows.create({ url: 'about:blank', width: 520, height: 420, focused: false });
        return w.id;
      });
      const page = await pagePromise;
      await page.goto(url, { waitUntil: 'load' });
      const tabId = await sw.evaluate(async (id) => {
        const w = await chrome.windows.get(id, { populate: true });
        return w.tabs[0].id;
      }, winId);
      return { winId, tabId, page };
    };

    const g1 = await openMailTab('https://mail.google.com/mail/u/0/?email=g1@gmail.com#inbox');
    const g2 = await openMailTab('https://mail.google.com/mail/u/1/?email=g2@gmail.com#inbox');
    const o1 = await openMailTab('https://outlook.live.com/mail/0/?email=o1@outlook.com');

    // Attach isolated-world listeners inside each tab to capture exact delivered ALLOCATE_TAB_DATA messages
    for (const tab of [g1, g2, o1]) {
      await sw.evaluate(async (tid) => {
        await chrome.scripting.executeScript({
          target: { tabId: tid },
          func: () => {
            window.__allocReceived = [];
            chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
              if (msg?.action === 'ALLOCATE_TAB_DATA') {
                window.__allocReceived.push(msg.recipients);
                sendResponse({ ok: true, count: (msg.recipients || []).length });
                return true;
              }
            });
          }
        });
      }, tab.tabId);
    }

    // Point extension service worker to mock WS server
    await popupPage.evaluate((wsUrl) =>
      chrome.runtime.sendMessage({
        action: 'UPDATE_AUTOMATION_SETTINGS',
        settings: { wsUrl, wsUrlManual: true }
      }), mockWs.wsUrl);
    await mockWs.waitForClient(8000);
    await sleep(200);

    // 1. Route by explicit tabId to g2
    mockWs.sendJson({
      type: 'ALLOCATE_TAB_DATA',
      tabId: g2.tabId,
      email: 'g2@gmail.com',
      recipients: ['r1@example.com', 'r2@example.com']
    });
    // 2. Route by email fallback (no tabId) to Outlook tab o1
    mockWs.sendJson({
      type: 'ALLOCATE_TAB_DATA',
      email: 'o1@outlook.com',
      recipients: ['outlook-rec@example.com']
    });
    await sleep(450);

    const readReceived = async (tid) => {
      const [res] = await sw.evaluate(async (id) => {
        return chrome.scripting.executeScript({
          target: { tabId: id },
          func: () => window.__allocReceived || []
        });
      }, tid);
      return res?.result || [];
    };

    const g1Rec = await readReceived(g1.tabId);
    const g2Rec = await readReceived(g2.tabId);
    const o1Rec = await readReceived(o1.tabId);

    assert.deepEqual(g1Rec, [], 'Unrelated tab g1 must NOT receive g2 or o1 allocation');
    assert.deepEqual(g2Rec, [['r1@example.com', 'r2@example.com']], 'Exact tabId target g2 must receive its recipients');
    assert.deepEqual(o1Rec, [['outlook-rec@example.com']], 'Outlook tab o1 must receive email-fallback allocation');
  } finally {
    await mockWs.close();
    await context.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('5. Popup polish: #popupStatusMsg clears/updates on Open/Open Existing/Re-fetch/Reload/Close All and #matchHint grammar', async () => {
  const { tmpDir, context, sw, extId } = await launchExtensionContext('ns-beh-popup-');

  try {
    await setupMockMailRoutes(context);
    const { popupPage } = await openPopupWindow(context, sw, extId);

    // Open 10 mocked Gmail tabs via about:blank + page.goto so context.route intercepts 100% cleanly
    const urls10 = Array.from({ length: 10 }, (_, i) =>
      `https://mail.google.com/mail/u/0/?email=pop${String(i + 1).padStart(2, '0')}@gmail.com#inbox`
    );
    const pendingPages = [];
    const onPage = (p) => pendingPages.push(p);
    context.on('page', onPage);
    try {
      await popupPage.evaluate(() =>
        chrome.runtime.sendMessage({
          action: 'OPEN_TABS_GRID',
          count: 10,
          provider: 'gmail',
          startUrls: Array(10).fill('about:blank'),
          screenWidth: 1440,
          screenHeight: 900
        })
      );
      for (let i = 0; i < 40 && pendingPages.length < 10; i++) await sleep(50);
    } finally {
      context.off('page', onPage);
    }
    assert.equal(pendingPages.length, 10);
    await Promise.all(pendingPages.map((p, idx) => p.goto(urls10[idx], { waitUntil: 'load' })));
    await popupPage.click('#openExistingBtn');
    await popupPage.waitForFunction(() => document.getElementById('noOfTabs')?.textContent === '10', null, { timeout: 10000 });

    const setLoginIds = async (text) => {
      await popupPage.evaluate((val) => {
        const box = document.getElementById('loginIds');
        box.innerText = val;
        box.dispatchEvent(new Event('input', { bubbles: true }));
      }, text);
    };

    await setLoginIds('one@gmail.com Pass1!');
    assert.equal(await popupPage.locator('#matchHint').innerText(), '1 ID vs 10 tabs');

    // Trigger Reorder -> status becomes "Reordered 10 tab(s)."
    const seedReorderStatus = async () => {
      await popupPage.click('#reorderTabsBtn');
      await popupPage.waitForFunction(() =>
        document.getElementById('popupStatusMsg')?.textContent?.includes('Reordered 10 tab(s).'),
      null,
      { timeout: 10000 }
      );
    };

    // Open Existing must clear stale Reordered text
    await seedReorderStatus();
    await popupPage.click('#openExistingBtn');
    await popupPage.waitForFunction(() =>
      !document.getElementById('popupStatusMsg')?.textContent?.includes('Reordered'),
    null,
    { timeout: 5000 }
    );

    // Re-fetch active tabs must update/clear stale Reordered text
    await seedReorderStatus();
    await popupPage.click('#refreshAllBtn');
    await popupPage.waitForFunction(() =>
      !document.getElementById('popupStatusMsg')?.textContent?.includes('Reordered'),
    null,
    { timeout: 5000 }
    );

    // Reload button must update/clear stale Reordered text
    await seedReorderStatus();
    await popupPage.click('#reloadTabsBtn');
    await popupPage.waitForFunction(() =>
      !document.getElementById('popupStatusMsg')?.textContent?.includes('Reordered'),
    null,
    { timeout: 5000 }
    );

    // Close All must update/clear stale Reordered text
    await seedReorderStatus();
    await popupPage.click('#closeAllBtn');
    await popupPage.waitForFunction(() =>
      !document.getElementById('popupStatusMsg')?.textContent?.includes('Reordered') &&
      document.getElementById('noOfTabs')?.textContent === '0',
    null,
    { timeout: 10000 }
    );

    // Open 1 tab -> verify #popupStatusMsg updates to Opened 1 tab and #matchHint displays "2 IDs vs 1 tab"
    await popupPage.selectOption('#tabNumber', '1');
    await popupPage.click('#openTabsBtn');
    await popupPage.waitForFunction(() =>
      document.getElementById('popupStatusMsg')?.textContent?.includes('Opened 1 tab.') &&
      document.getElementById('noOfTabs')?.textContent === '1',
    null,
    { timeout: 10000 }
    );

    await setLoginIds('one@gmail.com Pass1!\ntwo@gmail.com Pass2!');
    assert.equal(await popupPage.locator('#matchHint').innerText(), '2 IDs vs 1 tab');
  } finally {
    await context.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ── Test 6: Reorder Tabs Z-order Focus Staircase & URL-Hash Stability Across Repeat Reorders ──
test('6. Reorder Tabs raises windows in strict slot staircase order (0 -> N-1 -> popup) and stays stable when same-email URLs mutate', async () => {
  const { tmpDir, context, sw, extId } = await launchExtensionContext('ns-behav-reorder-focus-order-');

  try {
    await context.route('https://mail.google.com/**', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><html><head><title>Inbox - same.user@gmail.com - Gmail</title></head><body><h1>Gmail</h1></body></html>'
      });
    });

    const { popupPage, popupWinId } = await openPopupWindow(context, sw, extId);
    await popupPage.selectOption('#tabNumber', '5');
    await popupPage.click('#openTabsBtn');

    // Wait for 5 mail windows to open
    let mailWinIds = [];
    for (let i = 0; i < 50; i++) {
      mailWinIds = await sw.evaluate(async (pWinId) => {
        const wins = await chrome.windows.getAll({ populate: true });
        return wins
          .filter((w) => w.id !== pWinId && (w.tabs || []).some((t) => /mail\.google\.com|accounts\.google\.com/i.test(t.url || t.pendingUrl || '')))
          .map((w) => w.id)
          .sort((a, b) => a - b);
      }, popupWinId);
      if (mailWinIds.length === 5) break;
      await new Promise((r) => setTimeout(r, 120));
    }
    assert.equal(mailWinIds.length, 5, `Expected 5 mail windows, got ${mailWinIds.length}`);

    // Wait for Playwright to attach ALL non-popup pages (1 initial + 5 opened = 6)
    let pages = [];
    for (let i = 0; i < 40; i++) {
      pages = context.pages().filter((p) => p !== popupPage);
      if (pages.length >= 6) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(pages.length >= 5, `Expected >= 5 Playwright pages, got ${pages.length}`);

    // Navigate all non-popup pages to same-email mail URLs with different hashes, then read all mail/login window IDs
    const initialHashes = ['#inbox', '#sent', '#drafts', '#inbox?compose=new', '#inbox', '#sent'];
    await Promise.all(pages.map((p, idx) => p.goto(`https://mail.google.com/mail/u/0/${initialHashes[idx % initialHashes.length]}`, { waitUntil: 'load' })));

    mailWinIds = await sw.evaluate(async (pWinId) => {
      const wins = await chrome.windows.getAll({ populate: true });
      return wins
        .filter((w) => w.id !== pWinId && (w.tabs || []).some((t) => /mail\.google\.com|accounts\.google\.com/i.test(t.url || t.pendingUrl || '')))
        .map((w) => w.id)
        .sort((a, b) => a - b);
    }, popupWinId);
    assert.ok(mailWinIds.length >= 5, `Expected >= 5 mail windows, got ${mailWinIds.length}`);

    // Instrument chrome.windows.update inside SW to record every focused: true call cleanly
    await sw.evaluate(() => {
      if (!globalThis.__origWinUpdate) {
        globalThis.__origWinUpdate = chrome.windows.update.bind(chrome.windows);
      }
      globalThis.__focusTrace = [];
      chrome.windows.update = (winId, info, ...rest) => {
        if (info && info.focused === true) {
          globalThis.__focusTrace.push(Number(winId));
        }
        return globalThis.__origWinUpdate(winId, info, ...rest);
      };
    });

    const expectedFocusOrder = [...mailWinIds, popupWinId];
    let baselineBounds = null;

    for (let attempt = 1; attempt <= 3; attempt++) {
      // Deliberately scramble manual focus order before each reorder AND mutate tab 0's hash!
      await sw.evaluate(async ([w2, w4, w0]) => {
        await globalThis.__origWinUpdate(w2, { focused: true });
        await globalThis.__origWinUpdate(w4, { focused: true });
        await globalThis.__origWinUpdate(w0, { focused: true });
        globalThis.__focusTrace = [];
      }, [mailWinIds[2], mailWinIds[4], mailWinIds[0]]);

      const nextHash = attempt === 1 ? '#sent' : (attempt === 2 ? '#inbox?compose=new' : '#drafts');
      await pages[0].evaluate((h) => { window.location.hash = h; }, nextHash);
      await new Promise((r) => setTimeout(r, 150));

      const res = await popupPage.evaluate(async () =>
        chrome.runtime.sendMessage({
          action: 'REORDER_TABS',
          hGap: 10,
          vGap: 10,
          screenWidth: 1440,
          screenHeight: 900
        })
      );
      assert.equal(res.ok, true);

      const focusTrace = await sw.evaluate(() => globalThis.__focusTrace.slice());
      assert.deepEqual(
        focusTrace,
        expectedFocusOrder,
        `Attempt ${attempt}: expected strict staircase focus order ${JSON.stringify(expectedFocusOrder)}, got ${JSON.stringify(focusTrace)}`
      );

      const snap = await getWindowBoundsSnapshot(sw, mailWinIds);
      const posByWin = Object.fromEntries(snap.map((w) => [w.id, `${w.left},${w.top}`]));
      if (!baselineBounds) {
        baselineBounds = posByWin;
      } else {
        assert.deepEqual(
          posByWin,
          baselineBounds,
          `Attempt ${attempt}: window slot positions drifted/shuffled after URL hash change! baseline=${JSON.stringify(baselineBounds)} actual=${JSON.stringify(posByWin)}`
        );
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    // Restore original chrome.windows.update
    await sw.evaluate(() => {
      if (globalThis.__origWinUpdate) {
        chrome.windows.update = globalThis.__origWinUpdate;
      }
    });
  } finally {
    await context.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
