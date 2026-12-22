'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');

const extDir = path.resolve(__dirname, '../extension');

async function launchExtensionContext(prefix) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const profileDir = path.join(tmpDir, 'profile');
  fs.mkdirSync(profileDir, { recursive: true });

  const context = await chromium.launchPersistentContext(profileDir, {
    channel: 'chromium',
    headless: true,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`]
  });

  let sw = context.serviceWorkers()[0];
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 10000 });
  const extId = sw.url().split('/')[2];

  return { tmpDir, context, sw, extId };
}

async function openPopupWindow(context, sw, extId) {
  const popupUrl = `chrome-extension://${extId}/popup/popup.html`;
  const popupPagePromise = context.waitForEvent('page', { timeout: 10000 });
  await sw.evaluate(async (url) => {
    await chrome.windows.create({
      url,
      type: 'popup',
      width: 780,
      height: 680,
      focused: true
    });
  }, popupUrl);
  const popupPage = await popupPagePromise;
  await popupPage.waitForLoadState('load');
  await popupPage.setViewportSize({ width: 780, height: 680 });
  return popupPage;
}

async function setupMailAndLoginRoutes(context, overrides = {}) {
  const gmailTitle = overrides.gmailTitle || 'Gmail - Inbox (charlie@gmail.com)';
  const outlookTitle = overrides.outlookTitle || 'Outlook Mail (alice@outlook.com)';
  const yahooTitle = overrides.yahooTitle || 'Yahoo Mail (bob@yahoo.com)';

  await context.route('https://mail.google.com/**', (route) => {
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: `<!doctype html><html><head><title>${gmailTitle}</title></head><body><h1>Gmail</h1></body></html>`
    });
  });
  await context.route('https://outlook.live.com/**', (route) => {
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: `<!doctype html><html><head><title>${outlookTitle}</title></head><body><h1>Outlook</h1></body></html>`
    });
  });
  await context.route('https://mail.yahoo.com/**', (route) => {
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: `<!doctype html><html><head><title>${yahooTitle}</title></head><body><h1>Yahoo</h1></body></html>`
    });
  });
  await context.route('https://accounts.google.com/**', (route) => {
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><head><title>Google Sign In</title></head><body><h1>Sign In</h1></body></html>'
    });
  });
  await context.route('https://login.live.com/**', (route) => {
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><head><title>Microsoft Sign In</title></head><body><h1>Sign In</h1></body></html>'
    });
  });
  await context.route('https://login.yahoo.com/**', (route) => {
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><head><title>Yahoo Sign In</title></head><body><h1>Sign In</h1></body></html>'
    });
  });
  await context.route('https://www.google.com/**', (route) => {
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><head><title>Google Search</title></head><body><h1>Search Results</h1></body></html>'
    });
  });
  await context.route('https://example.com/**', (route) => {
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><head><title>Example Domain</title></head><body><h1>Example</h1></body></html>'
    });
  });
}

// ── Test 1: Popup Button Placement, Visibility & Non-Occlusion (780×680) ─────
test('1. Popup Button Placement, Visibility & Non-Occlusion (default 780x680)', async () => {
  const { tmpDir, context, sw, extId } = await launchExtensionContext('ns-e2e-popup-layout-');

  try {
    await setupMailAndLoginRoutes(context);
    const popupPage = await openPopupWindow(context, sw, extId);

    // 1. Assert #reorderTabsBtn placement inside SESSION card next to #openExistingBtn
    const sessionCheck = await popupPage.evaluate(() => {
      const card = document.querySelector('section[aria-labelledby="sessionHeading"]');
      if (!card) return { found: false };
      const buttons = Array.from(card.querySelectorAll('button')).map((b) => ({
        id: b.id,
        text: b.textContent.trim()
      }));
      return { found: true, buttons };
    });
    assert.equal(sessionCheck.found, true, 'SESSION card must exist');
    assert.deepEqual(
      sessionCheck.buttons,
      [
        { id: 'openExistingBtn', text: 'Open Existing' },
        { id: 'reorderTabsBtn', text: 'Reorder Tabs' }
      ],
      'SESSION card must contain exactly #openExistingBtn and #reorderTabsBtn'
    );

    // 2. Assert #logoutAllBtn placement inside OPEN TABS card footer .ext-btn-row next to #closeAllBtn
    const footerCheck = await popupPage.evaluate(() => {
      const card = document.querySelector('section[aria-labelledby="liveTabsHeading"]');
      if (!card) return { found: false };
      const footer = card.querySelector(':scope > .ext-btn-row');
      if (!footer) return { found: false };
      const buttons = Array.from(footer.querySelectorAll('button')).map((b) => ({
        id: b.id,
        text: b.textContent.trim()
      }));
      return { found: true, buttons };
    });
    assert.equal(footerCheck.found, true, 'OPEN TABS footer .ext-btn-row must exist');
    assert.deepEqual(
      footerCheck.buttons,
      [
        { id: 'logoutAllBtn', text: 'Logout All' },
        { id: 'closeAllBtn', text: 'Close All' }
      ],
      'OPEN TABS footer must contain exactly #logoutAllBtn and #closeAllBtn'
    );

    // 3. Assert #verifBody is collapsed by default
    const initialVerif = await popupPage.evaluate(() => {
      const body = document.getElementById('verifBody');
      return {
        hidden: body.hidden,
        display: getComputedStyle(body).display
      };
    });
    assert.equal(initialVerif.hidden, true, '#verifBody must have hidden=true by default');
    assert.equal(initialVerif.display, 'none', '#verifBody computed display must be none by default');

    // 4. Verify bounding rects inside 780x680 viewport & elementFromPoint hits each button directly
    const initialGeom = await popupPage.evaluate(() => {
      const checkBtn = (id) => {
        const el = document.getElementById(id);
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const hit = document.elementFromPoint(cx, cy);
        return {
          rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
          hitsSelf: Boolean(hit && (hit === el || el.contains(hit)))
        };
      };
      return {
        vw: window.innerWidth,
        vh: window.innerHeight,
        reorder: checkBtn('reorderTabsBtn'),
        logout: checkBtn('logoutAllBtn')
      };
    });
    assert.equal(initialGeom.vw, 780);
    assert.equal(initialGeom.vh, 680);
    for (const [name, g] of [['reorderTabsBtn', initialGeom.reorder], ['logoutAllBtn', initialGeom.logout]]) {
      assert.ok(g.rect.width > 0 && g.rect.height > 0, `${name} must have non-zero size`);
      assert.ok(
        g.rect.left >= 0 && g.rect.top >= 0 && g.rect.right <= 780 && g.rect.bottom <= 680,
        `${name} rect ${JSON.stringify(g.rect)} must fit within 780x680 viewport`
      );
      assert.equal(g.hitsSelf, true, `${name} must not be occluded at center point`);
    }

    // 5. Expand Phone Verification & verify non-overlap and direct hit-testing
    await popupPage.click('#verifToggleBtn');
    const expandedGeom = await popupPage.evaluate(() => {
      const verifBody = document.getElementById('verifBody');
      const verifPanel = document.querySelector('.verification-panel');
      const logoutBtn = document.getElementById('logoutAllBtn');
      const reorderBtn = document.getElementById('reorderTabsBtn');

      const logoutRectBeforeScroll = logoutBtn.getBoundingClientRect();
      const verifPanelRectBeforeScroll = verifPanel.getBoundingClientRect();

      const hitAfterScroll = (el) => {
        el.scrollIntoView({ block: 'center', inline: 'nearest' });
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const hit = document.elementFromPoint(cx, cy);
        return Boolean(hit && (hit === el || el.contains(hit)));
      };

      return {
        hidden: verifBody.hidden,
        display: getComputedStyle(verifBody).display,
        logoutBottom: logoutRectBeforeScroll.bottom,
        verifPanelTop: verifPanelRectBeforeScroll.top,
        reorderHits: hitAfterScroll(reorderBtn),
        logoutHits: hitAfterScroll(logoutBtn)
      };
    });
    assert.equal(expandedGeom.hidden, false, '#verifBody must become unhidden');
    assert.equal(expandedGeom.display, 'flex', '#verifBody display must be flex when expanded');
    assert.ok(
      expandedGeom.verifPanelTop >= expandedGeom.logoutBottom,
      `verification-panel top (${expandedGeom.verifPanelTop}) must be >= #logoutAllBtn bottom (${expandedGeom.logoutBottom})`
    );
    assert.equal(expandedGeom.reorderHits, true, '#reorderTabsBtn must remain unoccluded when verification expanded');
    assert.equal(expandedGeom.logoutHits, true, '#logoutAllBtn must remain unoccluded when verification expanded');

    // 6. Open 12 mocked mail tabs, refresh popup tab list, verify internal #tabList scroll & zero occlusion
    for (let i = 1; i <= 12; i++) {
      const p = await context.newPage();
      await p.goto(`https://mail.google.com/mail/u/${i}/#inbox`, { waitUntil: 'load' });
    }
    await popupPage.click('#openExistingBtn');
    await popupPage.waitForFunction(() => document.querySelectorAll('#tabList .tab-row').length === 12);

    const manyTabsGeom = await popupPage.evaluate(() => {
      const tabList = document.getElementById('tabList');
      const logoutBtn = document.getElementById('logoutAllBtn');
      const verifPanel = document.querySelector('.verification-panel');
      const logoutRect = logoutBtn.getBoundingClientRect();
      const verifPanelRect = verifPanel.getBoundingClientRect();

      logoutBtn.scrollIntoView({ block: 'center', inline: 'nearest' });
      const r = logoutBtn.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);

      return {
        rowCount: document.querySelectorAll('#tabList .tab-row').length,
        scrollHeight: tabList.scrollHeight,
        clientHeight: tabList.clientHeight,
        logoutBottom: logoutRect.bottom,
        verifPanelTop: verifPanelRect.top,
        logoutVisible: r.width > 0 && r.height > 0,
        logoutHits: Boolean(hit && (hit === logoutBtn || logoutBtn.contains(hit)))
      };
    });
    assert.equal(manyTabsGeom.rowCount, 12);
    assert.ok(
      manyTabsGeom.scrollHeight > manyTabsGeom.clientHeight,
      `#tabList must scroll internally (scrollHeight=${manyTabsGeom.scrollHeight}, clientHeight=${manyTabsGeom.clientHeight})`
    );
    assert.ok(
      manyTabsGeom.verifPanelTop >= manyTabsGeom.logoutBottom,
      `verification-panel top (${manyTabsGeom.verifPanelTop}) must be >= #logoutAllBtn bottom (${manyTabsGeom.logoutBottom}) with 12 tabs`
    );
    assert.equal(manyTabsGeom.logoutVisible, true);
    assert.equal(manyTabsGeom.logoutHits, true, '#logoutAllBtn must remain unoccluded with 12 tabs open');
  } finally {
    await context.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ── Test 2: Reorder Tabs E2E (Title Email Sort, Maximized Restore, Stagger & Tile) ──
test('2. Reorder Tabs E2E: Title email sort, maximized window restore, multi-window stagger & tile', async () => {
  const { tmpDir, context, sw, extId } = await launchExtensionContext('ns-e2e-reorder-');

  try {
    await setupMailAndLoginRoutes(context, {
      gmailTitle: 'Inbox - charlie@gmail.com',
      outlookTitle: 'Mail - alice@outlook.com',
      yahooTitle: 'Inbox - bob@yahoo.com'
    });

    const popupPage = await openPopupWindow(context, sw, extId);

    // Helper: create a blank tab/window via chrome.windows.create/chrome.tabs.create and navigate via Playwright
    // so context.route intercepts 100% of requests with zero real network calls.
    async function openRoutedWindow(url, opts = {}) {
      const pagePromise = context.waitForEvent('page', { timeout: 10000 });
      const winId = await sw.evaluate(async (createOpts) => {
        const w = await chrome.windows.create(createOpts);
        return w.id;
      }, { url: 'about:blank', focused: true, ...opts });
      const page = await pagePromise;
      await page.goto(url, { waitUntil: 'load' });
      return { winId, page };
    }

    async function openRoutedTabInWindow(winId, url) {
      const pagePromise = context.waitForEvent('page', { timeout: 10000 });
      await sw.evaluate(async (id) => {
        await chrome.tabs.create({ windowId: id, url: 'about:blank', active: true });
      }, winId);
      const page = await pagePromise;
      await page.goto(url, { waitUntil: 'load' });
      return page;
    }

    // ── Part (a): 3 tabs with emails ONLY in document.title inside one maximized window ──
    const { winId: singleWinId } = await openRoutedWindow('https://mail.google.com/mail/u/0/#inbox');
    await openRoutedTabInWindow(singleWinId, 'https://outlook.live.com/mail/0/');
    await openRoutedTabInWindow(singleWinId, 'https://mail.yahoo.com/d/');

    // Verify emails are NOT stored in tabEmails / pendingLogins (must come ONLY from document.title)
    const sesBeforeReorder = await sw.evaluate(() => chrome.storage.session.get(['tabEmails', 'pendingLogins']));
    assert.equal(Object.keys(sesBeforeReorder.tabEmails || {}).length, 0);
    assert.equal(Object.keys(sesBeforeReorder.pendingLogins || {}).length, 0);

    // Maximize the window
    await sw.evaluate(async (winId) => {
      await chrome.windows.update(winId, { state: 'maximized' });
    }, singleWinId);

    await sw.evaluate(async (winId) => {
      for (let i = 0; i < 30; i++) {
        const w = await chrome.windows.get(winId);
        if (w.state === 'maximized') return;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error('Window did not enter maximized state');
    }, singleWinId);

    // Click Reorder Tabs in popup
    await popupPage.click('#reorderTabsBtn');
    await popupPage.waitForFunction(() => {
      const el = document.getElementById('popupStatusMsg');
      return el && el.textContent.includes('Reordered 3 tab(s).') && el.classList.contains('is-ok');
    });

    const singleWinAfter = await sw.evaluate(async (winId) => {
      const w = await chrome.windows.get(winId, { populate: true });
      const tabs = w.tabs
        .slice()
        .sort((a, b) => a.index - b.index)
        .map((t) => ({ index: t.index, title: t.title, url: t.url }));
      return { state: w.state, width: w.width, height: w.height, top: w.top, left: w.left, tabs };
    }, singleWinId);

    assert.equal(singleWinAfter.state, 'normal', 'Maximized window must be restored to normal state');
    assert.ok(singleWinAfter.width >= 480, `Restored width (${singleWinAfter.width}) must be >= 480`);
    assert.ok(singleWinAfter.top >= 48, `Restored top (${singleWinAfter.top}) must be >= 48`);
    assert.equal(singleWinAfter.tabs.length, 3);
    assert.ok(singleWinAfter.tabs[0].title.includes('alice@outlook.com'), `Index 0 expected alice@outlook.com, got ${singleWinAfter.tabs[0].title}`);
    assert.ok(singleWinAfter.tabs[1].title.includes('bob@yahoo.com'), `Index 1 expected bob@yahoo.com, got ${singleWinAfter.tabs[1].title}`);
    assert.ok(singleWinAfter.tabs[2].title.includes('charlie@gmail.com'), `Index 2 expected charlie@gmail.com, got ${singleWinAfter.tabs[2].title}`);

    // Close the single multi-tab window before Part (b)
    await sw.evaluate((winId) => chrome.windows.remove(winId), singleWinId);

    // ── Part (b): Multiple separate mail windows (default stagger + layout: 'tile') ──
    const separateWinIds = [];
    for (const url of [
      'https://mail.google.com/mail/u/0/#inbox',
      'https://outlook.live.com/mail/0/',
      'https://mail.yahoo.com/d/'
    ]) {
      const { winId } = await openRoutedWindow(url, { width: 600, height: 420, left: 20, top: 20 });
      separateWinIds.push(winId);
    }

    // Clear previous status text so waitForFunction observes the fresh reorder response
    await popupPage.evaluate(() => {
      const el = document.getElementById('popupStatusMsg');
      if (el) { el.textContent = ''; el.className = 'popup-status-msg'; }
    });

    await popupPage.click('#reorderTabsBtn');
    await popupPage.waitForFunction(() => {
      const el = document.getElementById('popupStatusMsg');
      return el && el.textContent.includes('Reordered 3 tab(s).') && el.classList.contains('is-ok');
    });

    const staggeredWins = await sw.evaluate(async (winIds) => {
      return Promise.all(winIds.map(async (id) => {
        const w = await chrome.windows.get(id, { populate: true });
        return {
          id: w.id,
          state: w.state,
          left: w.left,
          top: w.top,
          width: w.width,
          height: w.height,
          title: w.tabs[0]?.title || ''
        };
      }));
    }, separateWinIds);

    for (const w of staggeredWins) {
      assert.equal(w.state, 'normal');
      assert.ok(w.width >= 480, `Staggered window width (${w.width}) must be >= 480`);
      assert.ok(w.top >= 20, `Staggered window top (${w.top}) must honor anchor (>= 20)`);
    }
    const staggerPositions = new Set(staggeredWins.map((w) => `${w.left},${w.top}`));
    assert.equal(staggerPositions.size, 3, `Expected 3 distinct staggered positions, got ${JSON.stringify(staggeredWins)}`);

    // Now test layout: 'tile'
    const tileRes = await popupPage.evaluate(async () => {
      return chrome.runtime.sendMessage({
        action: 'REORDER_TABS',
        layout: 'tile',
        screenWidth: 1440,
        screenHeight: 900
      });
    });
    assert.equal(tileRes.ok, true, 'REORDER_TABS tile must return ok: true');
    assert.ok(tileRes.reordered >= 3, `Expected reordered >= 3, got ${tileRes.reordered}`);

    const tiledWins = await sw.evaluate(async (winIds) => {
      return Promise.all(winIds.map(async (id) => {
        const w = await chrome.windows.get(id);
        return { id: w.id, state: w.state, left: w.left, top: w.top, width: w.width, height: w.height };
      }));
    }, separateWinIds);

    for (const w of tiledWins) {
      assert.equal(w.state, 'normal');
      assert.ok(w.width >= 480, `Tiled window width (${w.width}) must be >= 480`);
    }
    const tilePositions = new Set(tiledWins.map((w) => `${w.left},${w.top}`));
    assert.equal(tilePositions.size, 3, `Expected 3 distinct tiled positions, got ${JSON.stringify(tiledWins)}`);
  } finally {
    await context.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ── Test 3: Logout All E2E (Deduplicated Cookie Sweep, Scoped Redirects, Session Cleanup, Popup Refresh) ──
test('3. Logout All E2E: Deduplicated cookie sweep, scoped redirects, session cleanup & popup refresh', async () => {
  const { tmpDir, context, sw, extId } = await launchExtensionContext('ns-e2e-logout-');

  try {
    await setupMailAndLoginRoutes(context);

    // Seed provider cookies across overlapping domains + an unrelated example.com cookie
    await context.addCookies([
      { name: 'SID', value: 'g1', domain: '.google.com', path: '/' },
      { name: 'LSID', value: 'g2', domain: 'accounts.google.com', path: '/' },
      { name: 'MSPAuth', value: 'm1', domain: '.live.com', path: '/' },
      { name: 'OWA', value: 'm2', domain: 'outlook.live.com', path: '/' },
      { name: 'Y', value: 'y1', domain: '.yahoo.com', path: '/' },
      { name: 'KEEP_ME', value: 'stay', domain: 'example.com', path: '/' }
    ]);

    // Open mocked mail pages + unrelated non-mail Google Search + example.com
    const pageGmail = await context.newPage();
    await pageGmail.goto('https://mail.google.com/mail/u/0/#inbox', { waitUntil: 'load' });

    const pageOutlook = await context.newPage();
    await pageOutlook.goto('https://outlook.live.com/mail/0/', { waitUntil: 'load' });

    const pageYahoo = await context.newPage();
    await pageYahoo.goto('https://mail.yahoo.com/d/', { waitUntil: 'load' });

    const pageGoogleSearch = await context.newPage();
    await pageGoogleSearch.goto('https://www.google.com/search?q=keep', { waitUntil: 'load' });

    const pageExample = await context.newPage();
    await pageExample.goto('https://example.com/', { waitUntil: 'load' });

    // Seed session storage keys (pendingLogins, tabEmails, verificationStatuses, tabLiveInfo, loginQueue)
    await sw.evaluate(async () => {
      const tabs = await chrome.tabs.query({});
      const gmailTab = tabs.find((t) => (t.url || '').includes('mail.google.com'));
      const outlookTab = tabs.find((t) => (t.url || '').includes('outlook.live.com'));
      const yahooTab = tabs.find((t) => (t.url || '').includes('mail.yahoo.com'));

      await chrome.storage.session.set({
        pendingLogins: {
          [gmailTab.id]: { email: 'charlie@gmail.com', provider: 'gmail' }
        },
        tabEmails: {
          [gmailTab.id]: 'charlie@gmail.com',
          [outlookTab.id]: 'alice@outlook.com',
          [yahooTab.id]: 'bob@yahoo.com'
        },
        verificationStatuses: {
          'charlie@gmail.com': { email: 'charlie@gmail.com', statusText: 'Captcha', severity: 'action' }
        },
        tabLiveInfo: {
          [gmailTab.id]: { status: 'Ready', inboxCount: 5 }
        },
        loginQueue: {
          items: [{ account: { email: 'queued@gmail.com', provider: 'gmail' }, targetTabId: null }],
          gapMs: 4000,
          nextAt: Date.now() + 60000
        }
      });
    });

    const popupPage = await openPopupWindow(context, sw, extId);
    await popupPage.waitForFunction(() => document.querySelectorAll('#tabList .tab-row').length === 3);

    // Click #logoutAllBtn in the popup
    await popupPage.click('#logoutAllBtn');

    // Wait for #popupStatusMsg to report Logged out and cookies cleared
    await popupPage.waitForFunction(() => {
      const el = document.getElementById('popupStatusMsg');
      const txt = el?.textContent || '';
      return txt.includes('Logged out') && txt.includes('cookies cleared') && el.classList.contains('is-ok');
    });

    const statusText = await popupPage.locator('#popupStatusMsg').innerText();
    assert.match(statusText, /Logged out 3 tab\(s\) \(5 cookies cleared\)\./, `Unexpected logout status: ${statusText}`);

    // Wait for mail tabs to finish redirecting to login pages
    await Promise.all([
      pageGmail.waitForURL(/accounts\.google\.com/, { timeout: 8000 }),
      pageOutlook.waitForURL(/login\.live\.com/, { timeout: 8000 }),
      pageYahoo.waitForURL(/login\.yahoo\.com/, { timeout: 8000 })
    ]);

    // Verify scoped redirects: mail tabs redirected, unrelated tabs untouched
    assert.ok(pageGmail.url().includes('accounts.google.com'), `Expected Gmail redirect, got ${pageGmail.url()}`);
    assert.ok(pageOutlook.url().includes('login.live.com'), `Expected Outlook redirect, got ${pageOutlook.url()}`);
    assert.ok(pageYahoo.url().includes('login.yahoo.com'), `Expected Yahoo redirect, got ${pageYahoo.url()}`);
    assert.equal(pageGoogleSearch.url(), 'https://www.google.com/search?q=keep', 'Non-mail Google Search tab must NOT be redirected');
    assert.equal(pageExample.url(), 'https://example.com/', 'Unrelated example.com tab must NOT be redirected');

    // Verify provider cookies removed (0 remaining) and example.com cookie intact
    const remainingCookies = await context.cookies();
    const remainingProviderCookies = remainingCookies.filter((c) =>
      /google\.com|live\.com|yahoo\.com|microsoftonline\.com|office\.com/i.test(c.domain)
    );
    assert.equal(remainingProviderCookies.length, 0, `Expected 0 provider cookies, got ${JSON.stringify(remainingProviderCookies)}`);
    const exampleCookies = remainingCookies.filter((c) => c.domain === 'example.com' && c.name === 'KEEP_ME' && c.value === 'stay');
    assert.equal(exampleCookies.length, 1, 'Unrelated example.com cookie must remain intact');

    // Verify chrome.storage.session keys are cleared/empty
    const sessionAfter = await sw.evaluate(() =>
      chrome.storage.session.get(['pendingLogins', 'tabEmails', 'verificationStatuses', 'tabLiveInfo', 'loginQueue'])
    );
    assert.deepEqual(sessionAfter.pendingLogins || {}, {}, 'pendingLogins must be cleared');
    assert.deepEqual(sessionAfter.tabEmails || {}, {}, 'tabEmails must be cleared');
    assert.deepEqual(sessionAfter.verificationStatuses || {}, {}, 'verificationStatuses must be cleared');
    assert.deepEqual(sessionAfter.tabLiveInfo || {}, {}, 'tabLiveInfo must be cleared');
    assert.equal(sessionAfter.loginQueue ?? null, null, 'loginQueue must be cleared');

    // Verify #tabList refreshed to show the redirected login tabs ('Login Pending' / login URLs)
    await popupPage.waitForFunction(() => {
      const titles = Array.from(document.querySelectorAll('#tabList .tab-row__title'));
      if (titles.length !== 3) return false;
      const urls = titles.map((el) => el.title || '');
      return (
        urls.some((u) => u.includes('accounts.google.com')) &&
        urls.some((u) => u.includes('login.live.com')) &&
        urls.some((u) => u.includes('login.yahoo.com'))
      );
    }, null, { timeout: 8000 });

    const tabListSnapshot = await popupPage.evaluate(() =>
      Array.from(document.querySelectorAll('#tabList .tab-row')).map((row) => {
        const badge = row.querySelector('.tab-badge')?.textContent || '';
        const titleEl = row.querySelector('.tab-row__title');
        return {
          badge,
          text: titleEl?.textContent || '',
          url: titleEl?.title || ''
        };
      })
    );
    assert.equal(tabListSnapshot.length, 3);
    assert.ok(
      tabListSnapshot.every((r) => /Login Pending/i.test(r.text) || /(accounts\.google\.com|login\.live\.com|login\.yahoo\.com)/.test(r.url)),
      `#tabList rows must reflect redirected login tabs, got ${JSON.stringify(tabListSnapshot)}`
    );
  } finally {
    await context.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
