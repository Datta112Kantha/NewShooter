'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { createServer } = require('../src/server/app');
const { buildRealisticGmailHtml } = require('./helpers/realisticGmailMock');

async function waitForWsOpen(sw, timeoutMs = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const open = await sw.evaluate(() => Boolean(ws && ws.readyState === WebSocket.OPEN));
    if (open) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

async function waitForOnlineTab(app, email, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const tab = app.store.listOnlineTabs().find((t) => t.email === email);
    if (tab) return tab;
    await new Promise((r) => setTimeout(r, 120));
  }
  return null;
}

test('Behavioral Realistic Gmail 500x400 @ 0.7 zoom: single-compose, collapsed Recipients, #sent preservation, lazy folder counts, ALLOCATE_TAB_DATA', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-behavioral-gm-'));
  const extDir = path.resolve(__dirname, '../extension');
  const app = createServer({
    port: 0,
    dataDir: path.join(tmpDir, 'data'),
    profilesRoot: path.join(tmpDir, 'profiles'),
    headless: true
  });
  const addr = await app.start(0, '127.0.0.1');
  const wsUrl = `ws://127.0.0.1:${addr.port}`;

  const profileDir = path.join(tmpDir, 'ext-profile');
  fs.mkdirSync(profileDir, { recursive: true });
  const context = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 500, height: 400 },
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`]
  });

  try {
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

    assert.equal(await waitForWsOpen(sw), true, 'Expected extension WS connected');

    // -------------------------------------------------------------------------
    // 1. Sidebar Start send in 500x400 @ 0.7 zoom with auto-minimized Compose,
    //    collapsed PeopleKit Recipients, lazy .bsU badges (877/5), and single-compose invariant.
    // -------------------------------------------------------------------------
    const inboxEmail = 'narrowstart@gmail.com';
    await context.route('https://mail.google.com/mail/u/0/**', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: buildRealisticGmailHtml({
          email: inboxEmail,
          folderTitle: 'Inbox',
          baseInbox: 877,
          baseDrafts: 5,
          lazyBadgeDelayMs: 1100,
          autoMinimizeThreshold: 420,
          autoMinimizeDelayMs: 40,
          collapseRecipients: true,
          initialComposeOpen: true,
          zoom: 0.7
        })
      });
    });

    const page1 = await context.newPage();
    await page1.goto('https://mail.google.com/mail/u/0/#inbox?compose=new', { waitUntil: 'load' });

    const tab1 = await waitForOnlineTab(app, inboxEmail);
    assert.ok(tab1, 'Expected narrowstart@gmail.com INBOX_READY');

    // Sidebar docks inline with expanded default and lower z-index than Compose dialog
    await page1.waitForSelector('#ns-relay-sidebar.ns-docked-inline', { timeout: 6000 });
    assert.equal(await page1.evaluate(() => sessionStorage.getItem('ns_sidebar_collapsed')), 'false');

    // Wait for lazy .bsU folder badges (~1.1s) to propagate via FOLDER_COUNTS_RESULT
    let updatedTab1 = null;
    for (let i = 0; i < 45; i++) {
      updatedTab1 = app.store.listOnlineTabs().find((t) => t.email === inboxEmail);
      if (updatedTab1 && updatedTab1.inbox === 877 && updatedTab1.draft >= 5) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(updatedTab1?.inbox, 877, `Expected lazy inbox badge 877, got ${updatedTab1?.inbox}`);
    assert.ok(updatedTab1?.draft >= 5, `Expected lazy draft badge >= 5, got ${updatedTab1?.draft}`);

    // Wait until initial auto-open has expanded the single compose dialog
    await page1.waitForFunction(() => {
      const inp = document.querySelector('input.agP.aFw');
      return Boolean(inp && inp.getBoundingClientRect().width > 0);
    }, null, { timeout: 6000 });

    // Confirm strict single-compose BEFORE sending
    const preSendState = await page1.evaluate(() => ({
      created: window.__composeCreatedCount,
      active: window.__getActiveComposeDialogsCount(),
      drafts: window.__currentDraftsCount
    }));
    assert.equal(preSendState.created, 1, `Expected 1 compose created, got ${preSendState.created}`);
    assert.equal(preSendState.active, 1, `Expected 1 active .AD dialog, got ${preSendState.active}`);
    assert.equal(preSendState.drafts, 6, `Expected Drafts 5 -> 6 for 1 open compose, got ${preSendState.drafts}`);

    // Send via sidebar Start WITHOUT maximizing the 500x400 window
    await page1.fill('#ns-sidebar-recipients', 'alice@example.com');
    await page1.fill('#ns-sidebar-subject', 'Narrow Sidebar Start');
    await page1.fill('#ns-sidebar-message', '<p>Sent at 500x400 without maximizing</p>');
    await page1.click('#ns-sidebar-start');

    await page1.waitForFunction(() => window.__sentMessages.length === 1, null, { timeout: 12000 });
    await page1.waitForFunction(() => {
      const s = document.getElementById('ns-sidebar-status');
      return Boolean(s && s.textContent.includes('Done'));
    }, null, { timeout: 5000 });
    const sent1 = await page1.evaluate(() => ({
      msg: window.__sentMessages[0],
      created: window.__composeCreatedCount,
      active: window.__getActiveComposeDialogsCount(),
      drafts: window.__currentDraftsCount,
      hashHistory: window.__hashHistory,
      statusText: document.getElementById('ns-sidebar-status').textContent
    }));
    assert.equal(sent1.msg.to, 'alice@example.com');
    assert.equal(sent1.msg.subject, 'Narrow Sidebar Start');
    assert.equal(sent1.msg.composeCountAtSend, 1, 'Expected single compose at send');
    assert.equal(sent1.msg.activeDialogsAtSend, 1, 'Expected 1 active .AD dialog at send');
    assert.ok(sent1.msg.sidebarZIndex < sent1.msg.composeZIndex, `Expected sidebar z-index (${sent1.msg.sidebarZIndex}) < compose z-index (${sent1.msg.composeZIndex})`);
    assert.equal(sent1.created, 1, 'Expected zero duplicate compose panes created');
    assert.equal(sent1.active, 0, 'Expected zero stray blank compose panes after send');
    assert.equal(sent1.drafts, 5, 'Expected Drafts count restored to 5 (no leak)');
    assert.ok(sent1.statusText.includes('Done'), `Expected Done status, got ${sent1.statusText}`);

    // Test ALLOCATE_TAB_DATA on Gmail tab
    const gmAllocRes = await sw.evaluate(async (email) => {
      const tabs = await chrome.tabs.query({ url: 'https://mail.google.com/mail/u/0/*' });
      const target = tabs[0];
      return await chrome.tabs.sendMessage(target.id, {
        action: 'ALLOCATE_TAB_DATA',
        recipients: ['g1@example.com', 'g2@example.com', 'g3@example.com']
      });
    }, inboxEmail);
    assert.deepEqual(gmAllocRes, { ok: true, count: 3 });
    assert.equal(await page1.inputValue('#ns-sidebar-recipients'), 'g1@example.com\ng2@example.com\ng3@example.com');
    assert.equal(await page1.textContent('#ns-sidebar-status'), 'Allocated 3 rec');
    await page1.close();

    // -------------------------------------------------------------------------
    // 2. EXECUTE_DISPATCH in 500x400 @ 0.7 zoom with staggered lazy badges &
    //    initially collapsed Recipients row + auto-minimize triggered on Compose click
    // -------------------------------------------------------------------------
    const dispatchEmail = 'narrowdispatch@gmail.com';
    await context.route('https://mail.google.com/mail/u/1/**', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: buildRealisticGmailHtml({
          email: dispatchEmail,
          folderTitle: 'Inbox',
          baseInbox: 412,
          baseDrafts: 3,
          lazyBadgeDelayMs: 1000,
          lazyBadgeMode: 'staggered',
          autoMinimizeThreshold: 420,
          autoMinimizeDelayMs: 30,
          collapseRecipients: true,
          initialComposeOpen: false,
          zoom: 0.7
        })
      });
    });

    const page2 = await context.newPage();
    await page2.goto('https://mail.google.com/mail/u/1/#inbox', { waitUntil: 'load' });
    assert.ok(await waitForOnlineTab(app, dispatchEmail), 'Expected narrowdispatch@gmail.com INBOX_READY');

    // Verify staggered lazy badges (Inbox first, Drafts ~260ms later) both propagate
    let updatedTab2 = null;
    for (let i = 0; i < 45; i++) {
      updatedTab2 = app.store.listOnlineTabs().find((t) => t.email === dispatchEmail);
      if (updatedTab2 && updatedTab2.inbox === 412 && updatedTab2.draft >= 3) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(updatedTab2?.inbox, 412, `Expected staggered inbox 412, got ${updatedTab2?.inbox}`);
    assert.ok(updatedTab2?.draft >= 3, `Expected staggered draft >= 3, got ${updatedTab2?.draft}`);

    // Dispatch send via WS -> EXECUTE_DISPATCH
    app.wsHub.sendToAccount(dispatchEmail, {
      type: 'EXECUTE_DISPATCH',
      taskId: 'narrow_dispatch_1',
      accountId: dispatchEmail,
      provider: 'gmail',
      recipientEmail: 'bob@example.com',
      subject: 'Narrow EXECUTE_DISPATCH',
      body: '<p>Dispatched cleanly</p>'
    });

    await page2.waitForFunction(() => window.__sentMessages.length === 1, null, { timeout: 12000 });
    const sent2 = await page2.evaluate(() => ({
      msg: window.__sentMessages[0],
      created: window.__composeCreatedCount,
      active: window.__getActiveComposeDialogsCount(),
      drafts: window.__currentDraftsCount
    }));
    assert.equal(sent2.msg.to, 'bob@example.com');
    assert.equal(sent2.msg.subject, 'Narrow EXECUTE_DISPATCH');
    assert.equal(sent2.created, 1, 'Expected exactly 1 compose dialog created during EXECUTE_DISPATCH');
    assert.equal(sent2.active, 0, 'Expected no stray compose dialogs after EXECUTE_DISPATCH');
    assert.equal(sent2.drafts, 3, 'Expected Drafts count restored to 3 (no leak)');
    await page2.close();

    // -------------------------------------------------------------------------
    // 3. Sending from #sent (Sent Mail) with Compose button hidden so hash
    //    fallback runs — MUST stay on #sent (?compose=new), never kick to #inbox,
    //    and spawn strictly 1 compose dialog.
    // -------------------------------------------------------------------------
    const sentFolderEmail = 'sentfolder@gmail.com';
    await context.route('https://mail.google.com/mail/u/2/**', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: buildRealisticGmailHtml({
          email: sentFolderEmail,
          folderTitle: 'Sent Mail',
          baseInbox: 120,
          baseDrafts: 2,
          lazyBadgeDelayMs: 900,
          autoMinimizeThreshold: 420,
          autoMinimizeDelayMs: 25,
          collapseRecipients: true,
          hideComposeButton: true,
          initialComposeOpen: false,
          zoom: 0.7
        })
      });
    });

    const page3 = await context.newPage();
    await page3.goto('https://mail.google.com/mail/u/2/#sent', { waitUntil: 'load' });
    assert.ok(await waitForOnlineTab(app, sentFolderEmail), 'Expected sentfolder@gmail.com INBOX_READY');

    app.wsHub.sendToAccount(sentFolderEmail, {
      type: 'EXECUTE_DISPATCH',
      taskId: 'sent_folder_task_1',
      accountId: sentFolderEmail,
      provider: 'gmail',
      recipientEmail: 'charlie@example.com',
      subject: 'From Sent Folder',
      body: '<p>Stay on #sent</p>'
    });

    await page3.waitForFunction(() => window.__sentMessages.length === 1, null, { timeout: 12000 });
    const sent3 = await page3.evaluate(() => ({
      msg: window.__sentMessages[0],
      hash: window.location.hash,
      hashHistory: window.__hashHistory,
      created: window.__composeCreatedCount,
      active: window.__getActiveComposeDialogsCount(),
      drafts: window.__currentDraftsCount
    }));
    assert.equal(sent3.msg.to, 'charlie@example.com');
    assert.ok(sent3.hash.startsWith('#sent'), `Expected to stay on #sent, got ${sent3.hash}`);
    assert.ok(!sent3.hashHistory.some((h) => h.startsWith('#inbox')), `Unexpected redirect to #inbox: ${JSON.stringify(sent3.hashHistory)}`);
    assert.equal(sent3.created, 1, `Expected 1 compose created on #sent, got ${sent3.created}`);
    assert.equal(sent3.active, 0, 'Expected no stray compose dialogs after send');
    assert.equal(sent3.drafts, 2, 'Expected Drafts count restored to 2');
    await page3.close();

    // -------------------------------------------------------------------------
    // 4. ALLOCATE_TAB_DATA populates #ns-sidebar-recipients in Outlook & Yahoo
    // -------------------------------------------------------------------------
    await context.route('https://outlook.live.com/**', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html><html><head><title>Mail - alloc@outlook.com</title></head><body>
          <div id="MailList" data-folder-name="inbox"><span title="0 unread">0</span></div>
        </body></html>`
      });
    });

    const outPage = await context.newPage();
    await outPage.goto('https://outlook.live.com/mail/0/', { waitUntil: 'load' });
    await outPage.waitForSelector('#ns-relay-sidebar', { timeout: 6000 });

    const outAllocRes = await sw.evaluate(async () => {
      const tabs = await chrome.tabs.query({ url: 'https://outlook.live.com/*' });
      return await chrome.tabs.sendMessage(tabs[0].id, {
        action: 'ALLOCATE_TAB_DATA',
        recipients: ['o1@example.com', 'o2@example.com']
      });
    });
    assert.deepEqual(outAllocRes, { ok: true, count: 2 });
    assert.equal(await outPage.inputValue('#ns-sidebar-recipients'), 'o1@example.com\no2@example.com');
    assert.equal(await outPage.textContent('#ns-sidebar-status'), 'Allocated 2 rec');
    await outPage.close();

    await context.route('https://mail.yahoo.com/**', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html><html><head><title>alloc@yahoo.com - Yahoo Mail</title></head><body>
          <div data-test-id="mail-reader"><div data-test-folder-name="Inbox"><span data-test-id="folder-count">1</span></div></div>
        </body></html>`
      });
    });

    const yPage = await context.newPage();
    await yPage.goto('https://mail.yahoo.com/d/folders/1', { waitUntil: 'load' });
    await yPage.waitForSelector('#ns-relay-sidebar', { timeout: 6000 });

    const yAllocRes = await sw.evaluate(async () => {
      const tabs = await chrome.tabs.query({ url: 'https://mail.yahoo.com/*' });
      return await chrome.tabs.sendMessage(tabs[0].id, {
        action: 'ALLOCATE_TAB_DATA',
        recipients: ['y1@example.com', 'y2@example.com', 'y3@example.com', 'y4@example.com']
      });
    });
    assert.deepEqual(yAllocRes, { ok: true, count: 4 });
    assert.equal(await yPage.inputValue('#ns-sidebar-recipients'), 'y1@example.com\ny2@example.com\ny3@example.com\ny4@example.com');
    assert.equal(await yPage.textContent('#ns-sidebar-status'), 'Allocated 4 rec');
    await yPage.close();

    // -------------------------------------------------------------------------
    // 5. Collapsed PeopleKit Recipients row with aria-only lazy counts + no auto-minimize
    //    verifies ensureToFieldExpanded() expands <input class="agP aFw"> without spawning
    //    a duplicate compose dialog, and aria-label fallback reports non-zero inbox/draft.
    // -------------------------------------------------------------------------
    const ariaEmail = 'ariacounts@gmail.com';
    await context.route('https://mail.google.com/mail/u/3/**', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: buildRealisticGmailHtml({
          email: ariaEmail,
          folderTitle: 'Inbox',
          baseInbox: 256,
          baseDrafts: 4,
          lazyBadgeDelayMs: 950,
          lazyBadgeMode: 'ariaOnly',
          autoMinimizeThreshold: 0, // keep open with collapsed Recipients row
          collapseRecipients: true,
          initialComposeOpen: true,
          recipientExpandDelayMs: 80
        })
      });
    });

    const page5 = await context.newPage();
    await page5.goto('https://mail.google.com/mail/u/3/#inbox', { waitUntil: 'load' });
    assert.ok(await waitForOnlineTab(app, ariaEmail), 'Expected ariacounts@gmail.com INBOX_READY');

    let updatedTab5 = null;
    for (let i = 0; i < 45; i++) {
      updatedTab5 = app.store.listOnlineTabs().find((t) => t.email === ariaEmail);
      if (updatedTab5 && updatedTab5.inbox === 256 && updatedTab5.draft >= 4) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.equal(updatedTab5?.inbox, 256, `Expected aria-label fallback inbox 256, got ${updatedTab5?.inbox}`);
    assert.ok(updatedTab5?.draft >= 4, `Expected aria-label fallback draft >= 4, got ${updatedTab5?.draft}`);

    // Verify open compose with collapsed Recipients was expanded cleanly (1 compose only)
    await page5.waitForFunction(() => {
      const inp = document.querySelector('input.agP.aFw');
      return Boolean(inp && inp.getBoundingClientRect().width > 0);
    }, null, { timeout: 6000 });
    assert.equal(await page5.evaluate(() => window.__composeCreatedCount), 1);

    await page5.close();
  } finally {
    await context.close();
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Behavioral Strict PeopleKit + Hidden/Minimized Compose (4 consecutive sends, delayed expand, decoy Cc/photo/From inputs, zero no-recipient errors)', { timeout: 60000 }, async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-strict-peoplekit-'));
  const extDir = path.resolve(__dirname, '../extension');
  const app = createServer({
    port: 0,
    dataDir: path.join(tmpDir, 'data'),
    profilesRoot: path.join(tmpDir, 'profiles'),
    headless: true
  });
  const addr = await app.start(0, '127.0.0.1');
  const wsUrl = `ws://127.0.0.1:${addr.port}`;

  const profileDir = path.join(tmpDir, 'ext-profile');
  fs.mkdirSync(profileDir, { recursive: true });
  let context = null;
  try {
    context = await chromium.launchPersistentContext(profileDir, {
      channel: 'chromium',
      headless: true,
      viewport: { width: 500, height: 400 },
      ignoreDefaultArgs: ['--disable-extensions'],
      args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`]
    });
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

    for (let i = 0; i < 30; i++) {
      const open = await sw.evaluate(() => Boolean(ws && ws.readyState === WebSocket.OPEN));
      if (open) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    const strictEmail = 'strict.pk@gmail.com';
    await context.route('https://mail.google.com/mail/u/8/**', (route) => {
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: buildRealisticGmailHtml({
          email: strictEmail,
          folderTitle: 'Inbox',
          baseInbox: 50,
          baseDrafts: 2,
          autoMinimizeThreshold: 450,
          autoMinimizeDelayMs: 30,
          collapseRecipients: true,
          initialComposeOpen: true,
          zoom: 0.7,
          recipientExpandDelayMs: 60,
          strictPeopleKit: true,
          includeDecoyInputs: true,
          toggleHeaderMinimizes: true,
          expandDelayMs: 350
        })
      });
    });

    const page = await context.newPage();
    await page.goto('https://mail.google.com/mail/u/8/#inbox', { waitUntil: 'load' });
    await page.waitForSelector('#ns-relay-sidebar.ns-docked-inline', { timeout: 8000 });
    assert.ok(await waitForOnlineTab(app, strictEmail), 'Expected strict.pk@gmail.com INBOX_READY');

    // Run 4 consecutive sends starting from hidden/minimized Compose box each time
    const targets = ['pk1@example.com', 'pk2@example.com', 'pk3@example.com', 'pk4@example.com'];
    for (let idx = 0; idx < targets.length; idx++) {
      // Force any open pane minimized before send (or spawn a fresh minimized one on #2-#4)
      await page.evaluate(() => {
        const pane = document.querySelector('#composeDock .AD');
        if (pane && pane.dataset.composeMinimized !== 'true') {
          const btn = pane.querySelector('button.Hl');
          if (btn) btn.click();
        }
      });
      await new Promise((r) => setTimeout(r, 120));

      await page.fill('#ns-sidebar-recipients', targets[idx]);
      await page.fill('#ns-sidebar-subject', `Strict PK #${idx + 1}`);
      await page.fill('#ns-sidebar-message', `Body ${idx + 1}`);
      await page.click('#ns-sidebar-start');

      await page.waitForFunction(
        (expectedLen) => (window.__sentMessages || []).length === expectedLen
          && document.getElementById('ns-sidebar-start')?.textContent === 'Start',
        idx + 1,
        { timeout: 15000 }
      );
    }

    const result = await page.evaluate(() => ({
      sent: window.__sentMessages,
      noRecipientErrors: window.__noRecipientErrors
    }));
    assert.equal(result.noRecipientErrors, 0, 'Must NEVER trigger "Please specify at least one recipient"');
    assert.equal(result.sent.length, 4);
    assert.deepEqual(result.sent.map((m) => m.to), targets);
    for (let i = 0; i < 4; i++) {
      assert.deepEqual(result.sent[i].committedChips, [targets[i]], `Send #${i + 1} must commit a PeopleKit chip`);
      assert.equal(result.sent[i].ccDecoy, '', 'Must never type recipient into Cc decoy input');
      assert.equal(result.sent[i].photoDecoy, '', 'Must never type recipient into Insert photo URL decoy input');
      assert.equal(result.sent[i].fromDecoy, '', 'Must never type recipient into From combobox decoy input');
    }

    await page.close();
  } finally {
    if (context) await context.close();
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
