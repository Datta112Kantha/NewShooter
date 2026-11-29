'use strict';

/**
 * ============================================================================
 * E2E SHOOTER WINDOW MODES REGRESSION TEST SUITE (Requirement R3)
 * ============================================================================
 * Verifies that clicking "SHOOT" in the Web UI dashboard triggers genuine email
 * sending (server quota increments, email dispatched to webmail DOM) rather than
 * resizing the browser or firing synthetic window resize events.
 *
 * Tests BOTH:
 * 1. Large Window Configuration:
 *    - viewport: { width: 1280, height: 800 }
 *    - --window-size=1280,850
 * 2. Small Window Configuration:
 *    - viewport: { width: 480, height: 420 }
 *    - --window-size=500,550
 *
 * Runs in headed Chrome by default (headless: process.env.HEADLESS === 'true' ? true : false)
 * using Playwright launchPersistentContext with the unpacked extension loaded.
 * ============================================================================
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { createServer } = require('../src/server/app');

const isHeadless = process.env.HEADLESS === 'true';

// Helper to configure extension service worker to point to the test server WebSocket
async function setupExtensionWs(context, extDir, wsUrl) {
  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 10000 });
  const extId = sw.url().split('/')[2];

  const popupPage = await context.newPage();
  await popupPage.goto(`chrome-extension://${extId}/popup/popup.html`, { waitUntil: 'load' });
  await popupPage.click('#openSettingsBtn');
  await popupPage.fill('#setWsUrl', wsUrl);
  await popupPage.selectOption('#setTypingSpeed', 'instant');
  await popupPage.click('#settingsForm button[type="submit"]');
  await popupPage.waitForFunction(() => !document.getElementById('automationSettingsDialog').open);
  await popupPage.close();

  // Await WebSocket connection from service worker
  for (let i = 0; i < 40; i++) {
    const open = await sw.evaluate(() => Boolean(ws && ws.readyState === WebSocket.OPEN));
    if (open) break;
    await new Promise((r) => setTimeout(r, 100));
  }

  return { sw, extId };
}

test('R3 E2E: Large Window Configuration (1280x800) - Clicking Shoot sends emails without resizing browser', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-e2e-large-win-'));
  const extDir = path.resolve(__dirname, '../extension');

  const app = createServer({
    port: 0,
    dataDir: path.join(tmpDir, 'data'),
    profilesRoot: path.join(tmpDir, 'profiles'),
    headless: true
  });
  // Ensure instantaneous dispatch for tests
  app.store.state.shootSettings.gmail = 0;

  const addr = await app.start(0, '127.0.0.1');
  const wsUrl = `ws://127.0.0.1:${addr.port}`;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const profileDir = path.join(tmpDir, 'chrome-profile');
  fs.mkdirSync(profileDir, { recursive: true });

  const context = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless: isHeadless,
    viewport: { width: 1280, height: 800 },
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      `--disable-extensions-except=${extDir}`,
      `--load-extension=${extDir}`,
      '--window-size=1280,850'
    ]
  });

  try {
    await setupExtensionWs(context, extDir, wsUrl);

    // Mock Gmail in Large Desktop Mode (standard compose button is immediately visible)
    await context.route('https://mail.google.com/**', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html>
        <html>
        <head>
          <title>Inbox - largewin@gmail.com - Gmail</title>
        </head>
        <body>
          <input name="q" type="text" placeholder="Search mail" />
          <div id="desktopNav">
            <div gh="cm" role="button" class="T-I T-I-KE L3" onclick="
              document.getElementById('largeComposePane').hidden = false;
            ">Compose</div>
          </div>

          <div id="largeComposePane" hidden>
            <input aria-label="To" type="text" />
            <input name="subjectbox" type="text" />
            <div aria-label="Message Body" contenteditable="true" style="min-height:30px"></div>
            <div id="largeSendBtn" role="button" aria-label="Send">Send</div>
          </div>

          <script>
            window.__resizeEventCount = 0;
            window.__sentEmails = [];
            window.addEventListener('resize', function () {
              window.__resizeEventCount++;
            });
            document.getElementById('largeSendBtn').addEventListener('click', function () {
              window.__sentEmails.push({
                to: document.querySelector('input[aria-label="To"]').value,
                subject: document.querySelector('input[name="subjectbox"]').value,
                body: document.querySelector('div[aria-label="Message Body"]').innerHTML
              });
            });
          </script>
        </body>
        </html>`
      });
    });

    // 1. Open Gmail tab in Large Window
    const mailPage = await context.newPage();
    await mailPage.goto('https://mail.google.com/mail/u/0/#inbox', { waitUntil: 'load' });

    // Wait for tab discovery & INBOX_READY
    for (let i = 0; i < 40; i++) {
      if (app.store.listOnlineTabs().some((t) => t.email === 'largewin@gmail.com')) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(
      app.store.listOnlineTabs().some((t) => t.email === 'largewin@gmail.com'),
      'Expected Gmail tab to be announced as online'
    );

    // 2. Open Web UI Dashboard and sign in
    const dashPage = await context.newPage();
    await dashPage.goto(`${baseUrl}/Login.php`, { waitUntil: 'load' });
    await dashPage.fill('#usr', 'admfib7H');
    await dashPage.fill('#pas', 'd9tQGJdZ77');
    await Promise.all([dashPage.waitForURL('**/V3/'), dashPage.click('#loginButton')]);

    // 3. Allocate recipient data & compose subject/body in Web UI
    await dashPage.fill('#composeSubject', 'Large Window Shoot Test');
    await dashPage.click('#composeEditor');
    await dashPage.keyboard.type('Hello from large window mode!');

    // Seed recipient data into store
    app.store.addData(['largewin_target@example.com']);
    await dashPage.click('#setDataBtn');
    await dashPage.waitForFunction(
      () => document.getElementById('onlineTabsBody').innerText.includes('1 rec')
    );

    const quotaBefore = app.store.state.shootQuota.sentToday;

    // 4. Click SHOOT button in Web UI Dashboard
    await dashPage.click('#sendButton');

    // Handle confirm dialog if partial data modal appears
    try {
      const confirmBtn = dashPage.locator('#confirmYesBtn');
      if (await confirmBtn.isVisible({ timeout: 1000 })) {
        await confirmBtn.click();
      }
    } catch (_) { }

    // 5. Assert email received in Webmail DOM
    await mailPage.waitForFunction(
      () => window.__sentEmails && window.__sentEmails.length > 0,
      null,
      { timeout: 15000 }
    );
    const sentEmails = await mailPage.evaluate(() => window.__sentEmails);
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0].to, 'largewin_target@example.com');
    assert.equal(sentEmails[0].subject, 'Large Window Shoot Test');
    assert.match(sentEmails[0].body, /Hello from large window mode!/);

    // 6. Assert server quota increments
    for (let i = 0; i < 40; i++) {
      if (app.store.state.shootQuota.sentToday > quotaBefore) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(
      app.store.state.shootQuota.sentToday,
      quotaBefore + 1,
      'Server quota sentToday must increment by 1'
    );

    // 7. Assert that clicking shoot did NOT dispatch window resize events or alter document body zoom
    const resizeEvents = await mailPage.evaluate(() => window.__resizeEventCount);
    assert.equal(resizeEvents, 0, 'No window resize events should be triggered during shooting in large window');

    const bodyZoom = await mailPage.evaluate(() => document.body.style.zoom);
    assert.equal(bodyZoom, '', 'document.body.style.zoom must not be altered');

    await dashPage.close();
    await mailPage.close();
  } finally {
    await context.close();
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('R3 E2E: Small Window Configuration (480x420) - Clicking Shoot sends emails without resizing browser', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-e2e-small-win-'));
  const extDir = path.resolve(__dirname, '../extension');

  const app = createServer({
    port: 0,
    dataDir: path.join(tmpDir, 'data'),
    profilesRoot: path.join(tmpDir, 'profiles'),
    headless: true
  });
  app.store.state.shootSettings.gmail = 0;

  const addr = await app.start(0, '127.0.0.1');
  const wsUrl = `ws://127.0.0.1:${addr.port}`;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const profileDir = path.join(tmpDir, 'chrome-profile');
  fs.mkdirSync(profileDir, { recursive: true });

  // Launch persistent context in Small Window Configuration
  const context = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless: isHeadless,
    viewport: { width: 480, height: 420 },
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      `--disable-extensions-except=${extDir}`,
      `--load-extension=${extDir}`,
      '--window-size=500,550'
    ]
  });

  try {
    await setupExtensionWs(context, extDir, wsUrl);

    // Mock Gmail in Small Compact Mode:
    // - Desktop compose button (div[gh="cm"]) is NOT initially visible in the DOM (simulating collapsed drawer)
    // - Hamburger menu (button[aria-label="Main menu"]) reveals navigation drawer with .T-I.T-I-KE.L3
    // - Supports #compose URL hash navigation
    // - Tracks resize events to prove no synthetic resize occurs
    await context.route('https://mail.google.com/**', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html>
        <html>
        <head>
          <title>Inbox - smallwin@gmail.com - Gmail</title>
        </head>
        <body>
          <input name="q" type="text" placeholder="Search mail" />
          <button type="button" aria-label="Main menu" onclick="
            document.getElementById('collapsedDrawer').style.display = 'block';
          ">Menu</button>

          <div id="collapsedDrawer" style="display:none">
            <div class="T-I T-I-KE L3" role="button" onclick="
              document.getElementById('smallComposePane').hidden = false;
            ">Compose</div>
          </div>

          <div id="smallComposePane" hidden>
            <input aria-label="To" type="text" />
            <input name="subjectbox" type="text" />
            <div aria-label="Message Body" contenteditable="true" style="min-height:30px"></div>
            <div id="smallSendBtn" role="button" aria-label="Send">Send</div>
          </div>

          <script>
            window.__resizeEventCount = 0;
            window.__sentEmails = [];
            window.addEventListener('resize', function () {
              window.__resizeEventCount++;
            });
            window.addEventListener('hashchange', function () {
              if (window.location.hash.includes('compose')) {
                document.getElementById('smallComposePane').hidden = false;
              }
            });
            document.getElementById('smallSendBtn').addEventListener('click', function () {
              window.__sentEmails.push({
                to: document.querySelector('input[aria-label="To"]').value,
                subject: document.querySelector('input[name="subjectbox"]').value,
                body: document.querySelector('div[aria-label="Message Body"]').innerHTML
              });
            });
          </script>
        </body>
        </html>`
      });
    });

    // 1. Open Gmail tab in Small Window
    const mailPage = await context.newPage();
    await mailPage.goto('https://mail.google.com/mail/u/0/#inbox', { waitUntil: 'load' });

    // Wait for tab discovery & INBOX_READY
    for (let i = 0; i < 40; i++) {
      if (app.store.listOnlineTabs().some((t) => t.email === 'smallwin@gmail.com')) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(
      app.store.listOnlineTabs().some((t) => t.email === 'smallwin@gmail.com'),
      'Expected Gmail tab to be announced as online in small window'
    );

    // 2. Open Web UI Dashboard and sign in
    const dashPage = await context.newPage();
    await dashPage.goto(`${baseUrl}/Login.php`, { waitUntil: 'load' });
    await dashPage.fill('#usr', 'admfib7H');
    await dashPage.fill('#pas', 'd9tQGJdZ77');
    await Promise.all([dashPage.waitForURL('**/V3/'), dashPage.click('#loginButton')]);

    // 3. Allocate recipient data & compose subject/body in Web UI
    await dashPage.fill('#composeSubject', 'Small Window Shoot Test');
    await dashPage.click('#composeEditor');
    await dashPage.keyboard.type('Hello from small window mode!');

    app.store.addData(['smallwin_target@example.com']);
    await dashPage.click('#setDataBtn');
    await dashPage.waitForFunction(
      () => document.getElementById('onlineTabsBody').innerText.includes('1 rec')
    );

    const quotaBefore = app.store.state.shootQuota.sentToday;

    // 4. Click SHOOT button in Web UI Dashboard
    await dashPage.click('#sendButton');

    try {
      const confirmBtn = dashPage.locator('#confirmYesBtn');
      if (await confirmBtn.isVisible({ timeout: 1000 })) {
        await confirmBtn.click();
      }
    } catch (_) { }

    // 5. Assert email received in Webmail DOM (via drawer expansion / robust compose opening)
    await mailPage.waitForFunction(
      () => window.__sentEmails && window.__sentEmails.length > 0,
      null,
      { timeout: 15000 }
    );
    const sentEmails = await mailPage.evaluate(() => window.__sentEmails);
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0].to, 'smallwin_target@example.com');
    assert.equal(sentEmails[0].subject, 'Small Window Shoot Test');
    assert.match(sentEmails[0].body, /Hello from small window mode!/);

    // 6. Assert server quota increments
    for (let i = 0; i < 40; i++) {
      if (app.store.state.shootQuota.sentToday > quotaBefore) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(
      app.store.state.shootQuota.sentToday,
      quotaBefore + 1,
      'Server quota sentToday must increment by 1 in small window mode'
    );

    // 7. CRITICAL VERIFICATION: Shooter did NOT attempt to resize the browser window or fire synthetic resize events
    const resizeEvents = await mailPage.evaluate(() => window.__resizeEventCount);
    assert.equal(
      resizeEvents,
      0,
      'Clicking shoot in small window must NOT trigger synthetic window resize events (Root cause bug eliminated)'
    );

    const bodyZoom = await mailPage.evaluate(() => document.body.style.zoom);
    assert.equal(
      bodyZoom,
      '',
      'document.body.style.zoom must remain untouched (Fallback d zoom eliminated)'
    );

    await dashPage.close();
    await mailPage.close();
  } finally {
    await context.close();
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('R3 E2E: Small Window Outlook & Yahoo drivers send emails without browser resizing', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-e2e-out-y-win-'));
  const extDir = path.resolve(__dirname, '../extension');

  const app = createServer({
    port: 0,
    dataDir: path.join(tmpDir, 'data'),
    profilesRoot: path.join(tmpDir, 'profiles'),
    headless: true
  });
  app.store.state.shootSettings.outlook = 0;
  app.store.state.shootSettings.yahoo = 0;

  const addr = await app.start(0, '127.0.0.1');
  const wsUrl = `ws://127.0.0.1:${addr.port}`;

  const profileDir = path.join(tmpDir, 'chrome-profile');
  fs.mkdirSync(profileDir, { recursive: true });

  const context = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless: isHeadless,
    viewport: { width: 480, height: 420 },
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      `--disable-extensions-except=${extDir}`,
      `--load-extension=${extDir}`,
      '--window-size=500,550'
    ]
  });

  try {
    await setupExtensionWs(context, extDir, wsUrl);

    // Mock Outlook Small Window with compact Fluent button
    await context.route('https://outlook.live.com/**', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html><html><head><title>Mail - testout@outlook.com</title></head><body>
          <div id="MailList" data-folder-name="inbox"><span title="0 unread">0</span></div>
          <button type="button" data-testid="ComposeButton" aria-label="New mail" onclick="
            document.getElementById('outCompose').hidden = false;
          ">New mail</button>
          <div id="outCompose" hidden>
            <div aria-label="To" contenteditable="true" style="min-height:24px"></div>
            <input aria-label="Add a subject" type="text" />
            <div aria-label="Message body, press Alt+F10 to exit" contenteditable="true" style="min-height:30px"></div>
            <button id="outSendBtn" type="button" aria-label="Send">Send</button>
          </div>
          <script>
            window.__resizeCount = 0;
            window.__sent = null;
            window.addEventListener('resize', () => window.__resizeCount++);
            document.getElementById('outSendBtn').addEventListener('click', function () {
              window.__sent = {
                to: document.querySelector('div[aria-label="To"]').textContent.trim(),
                subject: document.querySelector('input[aria-label="Add a subject"]').value,
                body: document.querySelector('div[aria-label*="Message body"]').innerHTML
              };
            });
          </script>
        </body></html>`
      });
    });

    const outPage = await context.newPage();
    await outPage.goto('https://outlook.live.com/mail/0/', { waitUntil: 'load' });
    for (let i = 0; i < 40; i++) {
      if (app.store.listOnlineTabs().some((t) => t.email === 'testout@outlook.com')) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(app.store.listOnlineTabs().some((t) => t.email === 'testout@outlook.com'));

    // Dispatch send to Outlook tab
    app.wsHub.sendToAccount('testout@outlook.com', {
      type: 'EXECUTE_DISPATCH',
      taskId: 'task_out_test_1',
      accountId: 'testout@outlook.com',
      provider: 'outlook',
      recipientEmail: 'outtarget@example.com',
      subject: 'Outlook Compact Subject',
      body: '<p>Outlook Compact Body</p>'
    });

    await outPage.waitForFunction(() => Boolean(window.__sent), null, { timeout: 12000 });
    const outSent = await outPage.evaluate(() => window.__sent);
    assert.equal(outSent.to, 'outtarget@example.com');
    assert.equal(outSent.subject, 'Outlook Compact Subject');

    const outResizeCount = await outPage.evaluate(() => window.__resizeCount);
    assert.equal(outResizeCount, 0, 'Outlook driver must not trigger resize events');

    const outZoom = await outPage.evaluate(() => document.body.style.zoom);
    assert.equal(outZoom, '', 'Outlook driver must not alter document.body.style.zoom');
    await outPage.close();

    // Mock Yahoo Small Window with compact icon button
    await context.route('https://mail.yahoo.com/**', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html><html><head><title>testy@yahoo.com - Yahoo Mail</title></head><body>
          <div data-test-id="mail-reader">
            <div data-test-folder-name="Inbox"><span data-test-id="folder-count">1</span></div>
          </div>
          <button type="button" data-test-id="icon-btn-compose" aria-label="Compose" onclick="
            document.getElementById('yCompose').hidden = false;
          ">IconCompose</button>
          <div id="yCompose" hidden>
            <input id="message-to-field" type="text" />
            <input data-test-id="compose-subject" type="text" />
            <div data-test-id="rte"><div contenteditable="true" style="min-height:30px"></div></div>
            <button id="ySendBtn" type="button" data-test-id="compose-send-button">Send</button>
          </div>
          <script>
            window.__resizeCount = 0;
            window.__sent = null;
            window.addEventListener('resize', () => window.__resizeCount++);
            document.getElementById('ySendBtn').addEventListener('click', function () {
              window.__sent = {
                to: document.getElementById('message-to-field').value,
                subject: document.querySelector('[data-test-id="compose-subject"]').value,
                body: document.querySelector('[data-test-id="rte"] [contenteditable="true"]').innerHTML
              };
            });
          </script>
        </body></html>`
      });
    });

    const yPage = await context.newPage();
    await yPage.goto('https://mail.yahoo.com/d/folders/1', { waitUntil: 'load' });
    for (let i = 0; i < 40; i++) {
      if (app.store.listOnlineTabs().some((t) => t.email === 'testy@yahoo.com')) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(app.store.listOnlineTabs().some((t) => t.email === 'testy@yahoo.com'));

    // Dispatch send to Yahoo tab
    app.wsHub.sendToAccount('testy@yahoo.com', {
      type: 'EXECUTE_DISPATCH',
      taskId: 'task_y_test_1',
      accountId: 'testy@yahoo.com',
      provider: 'yahoo',
      recipientEmail: 'ytarget@example.com',
      subject: 'Yahoo Compact Subject',
      body: '<p>Yahoo Compact Body</p>'
    });

    await yPage.waitForFunction(() => Boolean(window.__sent), null, { timeout: 12000 });
    const ySent = await yPage.evaluate(() => window.__sent);
    assert.equal(ySent.to, 'ytarget@example.com');
    assert.equal(ySent.subject, 'Yahoo Compact Subject');

    const yResizeCount = await yPage.evaluate(() => window.__resizeCount);
    assert.equal(yResizeCount, 0, 'Yahoo driver must not trigger resize events');

    const yZoom = await yPage.evaluate(() => document.body.style.zoom);
    assert.equal(yZoom, '', 'Yahoo driver must not alter document.body.style.zoom');
    await yPage.close();
  } finally {
    await context.close();
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
