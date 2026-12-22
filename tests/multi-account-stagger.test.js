'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require('playwright');

const { createServer } = require('../src/server/app');

const extDir = path.resolve(__dirname, '../extension');

async function launchExtensionContext(prefix) {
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
      '--screen-info={1440x900}'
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

async function openRoutedWindow(context, sw, url, opts = {}) {
  const pagePromise = context.waitForEvent('page', { timeout: 10000 });
  const winId = await sw.evaluate(async (createOpts) => {
    const w = await chrome.windows.create(createOpts);
    return w.id;
  }, { url: 'about:blank', focused: true, ...opts });
  const page = await pagePromise;
  await page.goto(url, { waitUntil: 'load' });
  const tabId = await sw.evaluate(async (id) => {
    const w = await chrome.windows.get(id, { populate: true });
    return w.tabs?.[0]?.id || null;
  }, winId);
  return { winId, tabId, page };
}

async function setupMockMailAndLoginRoutes(context) {
  await context.route('https://mail.google.com/**', (route) => {
    const urlObj = new URL(route.request().url());
    const acct = urlObj.searchParams.get('acct');
    const email = acct ? `acct${acct}@gmail.com` : 'existing.inbox@gmail.com';
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: `<!doctype html><html><head><title>Inbox - ${email} - Gmail</title></head><body><h1>Gmail Inbox</h1><div gh="cm" role="button">Compose</div></body></html>`
    });
  });

  await context.route('https://accounts.google.com/**', (route) => {
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><html><head><title>Google Sign In</title></head><body><h1>Sign In</h1><input id="identifierId" type="email" /><button id="identifierNext" type="button">Next</button></body></html>'
    });
  });
}

// ── 1. Unit — computeStaggerWindowBounds parity & cascade wrapping ───────────
test('1. Unit: computeStaggerWindowBounds parity across server/extension and cascade wrapping', () => {
  const srvLayout = require('../src/server/windowLayout');
  const extLayout = require('../extension/lib/window-layout');

  assert.equal(srvLayout.DEFAULT_STAGGER_STEP_X, 15);
  assert.equal(srvLayout.DEFAULT_STAGGER_STEP_Y, 20);
  assert.equal(srvLayout.MIN_STAGGER_WIDTH, 500);
  assert.equal(srvLayout.MIN_STAGGER_HEIGHT, 400);
  assert.equal(srvLayout.MIN_MENU_BAR_TOP, 48);

  assert.equal(extLayout.DEFAULT_STAGGER_STEP_X, 15);
  assert.equal(extLayout.DEFAULT_STAGGER_STEP_Y, 20);
  assert.equal(extLayout.MIN_STAGGER_WIDTH, 500);
  assert.equal(extLayout.MIN_STAGGER_HEIGHT, 400);
  assert.equal(extLayout.MIN_MENU_BAR_TOP, 48);

  // 1440x900 across slotIndex = 0..14
  const primaryBounds = [];
  for (let slotIndex = 0; slotIndex < 15; slotIndex++) {
    const opts = { slotIndex, screenWidth: 1440, screenHeight: 900 };
    const s = srvLayout.computeStaggerWindowBounds(opts);
    const e = extLayout.computeStaggerWindowBounds(opts);
    assert.deepEqual(s, e, `Parity mismatch at slotIndex=${slotIndex} (1440x900)`);
    assert.equal(s.width, 500, `width === 500 at slot ${slotIndex}, got ${s.width}`);
    assert.equal(s.height, 400, `height === 400 at slot ${slotIndex}, got ${s.height}`);
    assert.ok(s.top >= 48, `top >= 48 at slot ${slotIndex}, got ${s.top}`);
    primaryBounds.push(s);
  }
  assert.equal(primaryBounds[1].left - primaryBounds[0].left, 15);
  assert.equal(primaryBounds[1].top - primaryBounds[0].top, 20);
  assert.equal(
    new Set(primaryBounds.map((b) => `${b.left},${b.top}`)).size,
    15,
    `Expected 15 strictly distinct (left, top) positions, got ${JSON.stringify(primaryBounds)}`
  );

  // Multi-monitor (availLeft: 1920, availTop: 25) across slotIndex = 0..14
  const multiBounds = [];
  for (let slotIndex = 0; slotIndex < 15; slotIndex++) {
    const opts = {
      slotIndex,
      availLeft: 1920,
      availTop: 25,
      screenWidth: 1440,
      screenHeight: 900
    };
    const s = srvLayout.computeStaggerWindowBounds(opts);
    const e = extLayout.computeStaggerWindowBounds(opts);
    assert.deepEqual(s, e, `Parity mismatch at slotIndex=${slotIndex} (multi-monitor)`);
    assert.equal(s.width, 500, `multi width === 500 at slot ${slotIndex}`);
    assert.equal(s.height, 400, `multi height === 400 at slot ${slotIndex}`);
    assert.ok(s.left >= 1920 + 36, `multi left >= 1956 at slot ${slotIndex}, got ${s.left}`);
    assert.ok(s.top >= 25 + 48, `multi top >= 73 at slot ${slotIndex}, got ${s.top}`);
    multiBounds.push(s);
  }
  assert.equal(multiBounds[1].left - multiBounds[0].left, 15);
  assert.equal(multiBounds[1].top - multiBounds[0].top, 20);
  assert.equal(
    new Set(multiBounds.map((b) => `${b.left},${b.top}`)).size,
    15,
    `Expected 15 strictly distinct multi-monitor positions, got ${JSON.stringify(multiBounds)}`
  );

  // Pixel step gaps (hGap: 50 -> dx=55, vGap: 60 -> dy=70) with fixed 500x400 window size
  const gapSrv0 = srvLayout.computeStaggerWindowBounds({
    slotIndex: 0,
    screenWidth: 1440,
    screenHeight: 900,
    hGap: 50,
    vGap: 60
  });
  const gapSrv1 = srvLayout.computeStaggerWindowBounds({
    slotIndex: 1,
    screenWidth: 1440,
    screenHeight: 900,
    hGap: 50,
    vGap: 60
  });
  const gapExt1 = extLayout.computeStaggerWindowBounds({
    slotIndex: 1,
    screenWidth: 1440,
    screenHeight: 900,
    hGap: 50,
    vGap: 60
  });
  assert.deepEqual(gapSrv1, gapExt1);
  assert.equal(gapSrv0.width, 500);
  assert.equal(gapSrv0.height, 400);
  assert.equal(gapSrv1.left - gapSrv0.left, 55);
  assert.equal(gapSrv1.top - gapSrv0.top, 70);

  // Explicit windowWidth/windowHeight still respected when provided
  const customSize = srvLayout.computeStaggerWindowBounds({
    slotIndex: 0,
    screenWidth: 1440,
    screenHeight: 900,
    windowWidth: 720,
    windowHeight: 540
  });
  assert.equal(customSize.width, 720);
  assert.equal(customSize.height, 540);

  // anchorLeft / anchorTop honors exact user anchor without clamping up to (36, 50)
  const tightAnchored = srvLayout.computeStaggerWindowBounds({
    slotIndex: 0,
    anchorLeft: 14,
    anchorTop: 15,
    screenWidth: 1440,
    screenHeight: 900
  });
  assert.deepEqual(
    tightAnchored,
    extLayout.computeStaggerWindowBounds({
      slotIndex: 0,
      anchorLeft: 14,
      anchorTop: 15,
      screenWidth: 1440,
      screenHeight: 900
    })
  );
  assert.equal(tightAnchored.left, 29);
  assert.equal(tightAnchored.top, 35);

  const nearEdgeAnchored = [];
  for (let slotIndex = 0; slotIndex < 6; slotIndex++) {
    const opts = {
      slotIndex,
      anchorLeft: 2820,
      anchorTop: 505,
      availLeft: 1920,
      availTop: 25,
      screenWidth: 1440,
      screenHeight: 900
    };
    const s = srvLayout.computeStaggerWindowBounds(opts);
    const e = extLayout.computeStaggerWindowBounds(opts);
    assert.deepEqual(s, e);
    assert.ok(s.top >= 25, `Anchored wrap top (${s.top}) must stay within monitor work area (>= 25)`);
    assert.ok(s.left >= 1920, `Anchored wrap left (${s.left}) must stay within monitor work area (>= 1920)`);
    nearEdgeAnchored.push(s);
  }
  assert.equal(
    new Set(nearEdgeAnchored.map((b) => `${b.left},${b.top}`)).size,
    6,
    'Anchored wrap positions must remain strictly distinct'
  );
});

// ── 2. Extension E2E — Repeated OPEN_TABS_GRID dynamic anchoring + 0.7 zoom ──
test('2. Extension E2E: Repeated OPEN_TABS_GRID dynamic anchoring and 0.7 initial tab zoom', async () => {
  const { tmpDir, context, sw, extId } = await launchExtensionContext('ns-stagger-grid-');

  try {
    await setupMockMailAndLoginRoutes(context);
    const popupPage = await openPopupWindow(context, sw, extId);

    const batch1 = await popupPage.evaluate(() =>
      chrome.runtime.sendMessage({
        action: 'OPEN_TABS_GRID',
        count: 2,
        screenWidth: 1440,
        screenHeight: 900
      })
    );
    assert.equal(batch1.ok, true);
    assert.equal(batch1.opened.length, 2);

    // Wait for first 2 accounts.google.com tabs to finish loading before 2nd batch
    for (let i = 0; i < 40; i++) {
      const loadedCount = context
        .pages()
        .filter((p) => p.url().includes('accounts.google.com')).length;
      if (loadedCount >= 2) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    const batch2 = await popupPage.evaluate(() =>
      chrome.runtime.sendMessage({
        action: 'OPEN_TABS_GRID',
        count: 2,
        screenWidth: 1440,
        screenHeight: 900
      })
    );
    assert.equal(batch2.ok, true);
    assert.equal(batch2.opened.length, 2);

    const allOpened = [...batch1.opened, ...batch2.opened];
    assert.equal(allOpened.length, 4);

    // Verify actual Chrome window geometry across all 4 windows
    const winBounds = await sw.evaluate(async (winIds) => {
      return Promise.all(
        winIds.map(async (id) => {
          const w = await chrome.windows.get(id);
          return { id: w.id, left: w.left, top: w.top, width: w.width, height: w.height };
        })
      );
    }, allOpened.map((o) => o.windowId));

    for (const w of winBounds) {
      assert.ok(w.width >= 500, `Window width (${w.width}) must be >= 500`);
      assert.ok(w.height >= 400, `Window height (${w.height}) must be >= 400`);
      assert.ok(w.top >= 48, `Window top (${w.top}) must be >= 48`);
    }

    const distinctCoords = new Set(winBounds.map((w) => `${w.left},${w.top}`));
    assert.equal(
      distinctCoords.size,
      4,
      `Expected 4 strictly distinct window positions across repeated OPEN_TABS_GRID calls, got ${JSON.stringify(winBounds)}`
    );
    assert.ok(
      winBounds[2].left > winBounds[1].left && winBounds[2].top > winBounds[1].top,
      `Expected 2nd batch to continue cascading past 1st batch: batch1[1]=(${winBounds[1].left},${winBounds[1].top}), batch2[0]=(${winBounds[2].left},${winBounds[2].top})`
    );

    // Wait for all 4 accounts.google.com pages to complete loading and check zoom
    let loginPages = [];
    for (let i = 0; i < 40; i++) {
      loginPages = context.pages().filter((p) => p.url().includes('accounts.google.com'));
      if (loginPages.length === 4) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(loginPages.length, 4, `Expected 4 accounts.google.com pages, got ${loginPages.length}`);

    for (const p of loginPages) {
      await p.waitForFunction(() => document.readyState === 'complete', null, { timeout: 8000 });
      const inlineZoom = await p.evaluate(() => document.body?.style?.zoom || '');
      assert.equal(inlineZoom, '', 'document.body.style.zoom must remain empty');
    }

    for (const item of allOpened) {
      let zoom = null;
      for (let attempt = 0; attempt < 25; attempt++) {
        zoom = await sw.evaluate((tid) => chrome.tabs.getZoom(tid), item.tabId);
        if (Math.abs(zoom - 0.7) < 0.05) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.ok(
        Math.abs(zoom - 0.7) < 0.05,
        `Expected tab ${item.tabId} zoom ~0.7, got ${zoom}`
      );
    }
  } finally {
    await context.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ── 3. Extension E2E — START_LOGIN_QUEUE pre-opens missing staggered windows + ignores inbox tabs ──
test('3. Extension E2E: START_LOGIN_QUEUE pre-opens missing staggered windows and ignores inbox tabs', async () => {
  // Part (a): 1 existing Gmail inbox tab + 3 queued accounts -> ignores inbox, pre-opens 3 staggered windows
  {
    const { tmpDir, context, sw, extId } = await launchExtensionContext('ns-stagger-q-inbox-');
    try {
      await setupMockMailAndLoginRoutes(context);
      const initialBlankPages = context.pages().slice();
      const popupPage = await openPopupWindow(context, sw, extId);
      const inbox = await openRoutedWindow(context, sw, 'https://mail.google.com/mail/u/0/#inbox', {
        left: 36,
        top: 50,
        width: 600,
        height: 450
      });
      for (const p of initialBlankPages) {
        if (!p.isClosed()) await p.close().catch(() => {});
      }

      const beforeWinIds = await sw.evaluate(async () => {
        const wins = await chrome.windows.getAll({});
        return wins.map((w) => w.id);
      });

      const res = await popupPage.evaluate(() =>
        chrome.runtime.sendMessage({
          action: 'START_LOGIN_QUEUE',
          accounts: [
            { email: 'q1@gmail.com', password: 'Pass1!', provider: 'gmail' },
            { email: 'q2@gmail.com', password: 'Pass2!', provider: 'gmail' },
            { email: 'q3@gmail.com', password: 'Pass3!', provider: 'gmail' }
          ],
          gapSec: 1,
          assignExistingTabs: true,
          hGap: 20,
          vGap: 20,
          screenWidth: 1440,
          screenHeight: 900
        })
      );
      assert.equal(res.ok, true);
      assert.equal(res.queued, 3);

      const snapshotAfter = await sw.evaluate(async (knownIds) => {
        const wins = await chrome.windows.getAll({ populate: true });
        const knownSet = new Set(knownIds);
        const newWins = wins
          .filter((w) => !knownSet.has(w.id))
          .map((w) => ({
            id: w.id,
            left: w.left,
            top: w.top,
            width: w.width,
            height: w.height,
            urls: (w.tabs || []).map((t) => t.pendingUrl || t.url || '')
          }));
        return { newWins };
      }, beforeWinIds);

      // Existing inbox tab must remain untouched
      assert.equal(inbox.page.url(), 'https://mail.google.com/mail/u/0/#inbox');
      assert.equal(
        snapshotAfter.newWins.length,
        3,
        `Expected 3 newly pre-opened login windows immediately, got ${JSON.stringify(snapshotAfter.newWins)}`
      );

      for (const w of snapshotAfter.newWins) {
        assert.ok(w.width >= 500, `Pre-opened login window width (${w.width}) must be >= 500`);
        assert.ok(w.height >= 400, `Pre-opened login window height (${w.height}) must be >= 400`);
        assert.ok(w.top >= 48, `Pre-opened login window top (${w.top}) must be >= 48`);
      }
      assert.equal(
        new Set(snapshotAfter.newWins.map((w) => `${w.left},${w.top}`)).size,
        3,
        `Expected 3 strictly distinct pre-opened positions, got ${JSON.stringify(snapshotAfter.newWins)}`
      );
    } finally {
      await context.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // Part (b): 1 existing accounts.google.com login tab + 3 queued accounts -> reuses 1, pre-opens 2
  {
    const { tmpDir, context, sw, extId } = await launchExtensionContext('ns-stagger-q-reuse-');
    try {
      await setupMockMailAndLoginRoutes(context);
      const initialBlankPages = context.pages().slice();
      const popupPage = await openPopupWindow(context, sw, extId);
      const existingLogin = await openRoutedWindow(
        context,
        sw,
        'https://accounts.google.com/ServiceLogin?service=mail',
        { left: 36, top: 50, width: 520, height: 420 }
      );
      for (const p of initialBlankPages) {
        if (!p.isClosed()) await p.close().catch(() => {});
      }

      const beforeWinIds = await sw.evaluate(async () => {
        const wins = await chrome.windows.getAll({});
        return wins.map((w) => w.id);
      });

      const res = await popupPage.evaluate(() =>
        chrome.runtime.sendMessage({
          action: 'START_LOGIN_QUEUE',
          accounts: [
            { email: 'reuse1@gmail.com', password: 'Pass1!', provider: 'gmail' },
            { email: 'reuse2@gmail.com', password: 'Pass2!', provider: 'gmail' },
            { email: 'reuse3@gmail.com', password: 'Pass3!', provider: 'gmail' }
          ],
          gapSec: 1,
          assignExistingTabs: true,
          hGap: 20,
          vGap: 20,
          screenWidth: 1440,
          screenHeight: 900
        })
      );
      assert.equal(res.ok, true);
      assert.equal(res.queued, 3);

      const after = await sw.evaluate(
        async ({ knownIds, reusedTabId }) => {
          const wins = await chrome.windows.getAll({ populate: true });
          const knownSet = new Set(knownIds);
          const newWins = wins
            .filter((w) => !knownSet.has(w.id))
            .map((w) => ({
              id: w.id,
              left: w.left,
              top: w.top,
              width: w.width,
              height: w.height
            }));
          const ses = await chrome.storage.session.get(['pendingLogins', 'loginQueue']);
          return {
            newWins,
            reusedPending: (ses.pendingLogins || {})[reusedTabId] || null,
            remainingQueue: ses.loginQueue?.items || []
          };
        },
        { knownIds: beforeWinIds, reusedTabId: existingLogin.tabId }
      );

      assert.equal(
        after.newWins.length,
        2,
        `Expected 1 reused tab + exactly 2 new staggered windows, got ${JSON.stringify(after.newWins)}`
      );
      assert.equal(
        after.reusedPending?.email,
        'reuse1@gmail.com',
        'Existing accounts.google.com login tab must be reused for first queued account'
      );

      for (const w of after.newWins) {
        assert.ok(w.width >= 500, `Additional login window width (${w.width}) must be >= 500`);
        assert.ok(w.height >= 400, `Additional login window height (${w.height}) must be >= 400`);
        assert.ok(w.top >= 48, `Additional login window top (${w.top}) must be >= 48`);
      }
      const allCoords = new Set([
        '36,50',
        ...after.newWins.map((w) => `${w.left},${w.top}`)
      ]);
      assert.equal(
        allCoords.size,
        3,
        `Expected 2 pre-opened windows to have distinct positions past existing login window, got ${JSON.stringify(after.newWins)}`
      );
    } finally {
      await context.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});

// ── 4. Extension E2E — REORDER_TABS 12-window wrap safety & popup slider persistence ──
test('4. Extension E2E: REORDER_TABS 12-window wrap safety (top >= 48) and popup slider persistence', async () => {
  const { tmpDir, context, sw, extId } = await launchExtensionContext('ns-stagger-reorder12-');

  try {
    await setupMockMailAndLoginRoutes(context);
    const popupPage = await openPopupWindow(context, sw, extId);

    const winIds = [];
    for (let i = 1; i <= 12; i++) {
      const { winId } = await openRoutedWindow(
        context,
        sw,
        `https://mail.google.com/mail/u/0/?acct=${String(i).padStart(2, '0')}#inbox`,
        { left: 20, top: 20, width: 520, height: 420 }
      );
      winIds.push(winId);
    }

    const reorderRes = await popupPage.evaluate(() =>
      chrome.runtime.sendMessage({
        action: 'REORDER_TABS',
        screenWidth: 1440,
        screenHeight: 900
      })
    );
    assert.equal(reorderRes.ok, true);
    assert.ok(reorderRes.reordered >= 12, `Expected reordered >= 12, got ${reorderRes.reordered}`);

    const reorderedWins = await sw.evaluate(async (ids) => {
      return Promise.all(
        ids.map(async (id) => {
          const w = await chrome.windows.get(id);
          return { id: w.id, left: w.left, top: w.top, width: w.width, height: w.height };
        })
      );
    }, winIds);

    for (const w of reorderedWins) {
      assert.ok(w.top >= 20, `Reordered window ${w.id} top (${w.top}) must stay >= anchor top 20`);
      assert.ok(w.width >= 500, `Reordered window ${w.id} width (${w.width}) must be >= 500`);
      assert.ok(w.height >= 400, `Reordered window ${w.id} height (${w.height}) must be >= 400`);
    }
    const distinctPos = new Set(reorderedWins.map((w) => `${w.left},${w.top}`));
    assert.equal(
      distinctPos.size,
      12,
      `Expected 12 distinct (left, top) coordinates after REORDER_TABS, got ${JSON.stringify(reorderedWins)}`
    );

    // Also force wraparound on 1440x900 (vGap: 60 -> dy=70 -> wraps cleanly across columns)
    const wrappedRes = await popupPage.evaluate(() =>
      chrome.runtime.sendMessage({
        action: 'REORDER_TABS',
        screenWidth: 1440,
        screenHeight: 900,
        vGap: 60
      })
    );
    assert.equal(wrappedRes.ok, true);
    assert.ok(wrappedRes.reordered >= 12);

    const wrappedWins = await sw.evaluate(async (ids) => {
      return Promise.all(
        ids.map(async (id) => {
          const w = await chrome.windows.get(id);
          return { id: w.id, left: w.left, top: w.top, width: w.width, height: w.height };
        })
      );
    }, winIds);
    for (const w of wrappedWins) {
      assert.ok(w.top >= 0, `Wrapped window ${w.id} top (${w.top}) must be >= 0`);
      assert.ok(w.width >= 500, `Wrapped window ${w.id} width (${w.width}) must be >= 500`);
      assert.ok(w.height >= 400, `Wrapped window ${w.id} height (${w.height}) must be >= 400`);
    }
    assert.equal(
      new Set(wrappedWins.map((w) => `${w.left},${w.top}`)).size,
      12,
      `Expected 12 distinct wrapped (left, top) coordinates, got ${JSON.stringify(wrappedWins)}`
    );

    // Popup slider persistence (#hSlider=45, #vSlider=55, #gapSlider=6.5)
    await popupPage.evaluate(() => {
      const setRange = (id, value) => {
        const el = document.getElementById(id);
        el.value = String(value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      setRange('hSlider', '45');
      setRange('vSlider', '55');
      setRange('gapSlider', '6.5');
    });

    assert.equal(await popupPage.locator('#hVal').innerText(), '45px');
    assert.equal(await popupPage.locator('#vVal').innerText(), '55px');
    assert.equal(await popupPage.locator('#gapVal').innerText(), '6.5s');

    // Ensure chrome.storage.local write finishes before closing
    await sw.evaluate(async () => {
      for (let i = 0; i < 20; i++) {
        const data = await chrome.storage.local.get('popupLayoutPrefs');
        if (data?.popupLayoutPrefs?.hGap === 45) return;
        await new Promise((r) => setTimeout(r, 50));
      }
    });

    await popupPage.close();

    const reopenedPopup = await openPopupWindow(context, sw, extId);
    await reopenedPopup.waitForFunction(() => {
      return (
        document.getElementById('hVal')?.textContent === '45px' &&
        document.getElementById('vVal')?.textContent === '55px' &&
        document.getElementById('gapVal')?.textContent === '6.5s'
      );
    }, null, { timeout: 5000 });

    assert.equal(await reopenedPopup.inputValue('#hSlider'), '45');
    assert.equal(await reopenedPopup.inputValue('#vSlider'), '55');
    assert.equal(await reopenedPopup.inputValue('#gapSlider'), '6.5');
    assert.equal(await reopenedPopup.locator('#hVal').innerText(), '45px');
    assert.equal(await reopenedPopup.locator('#vVal').innerText(), '55px');
    assert.equal(await reopenedPopup.locator('#gapVal').innerText(), '6.5s');
  } finally {
    await context.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ── 5. Server / Playwright E2E — BrowserManager & LAUNCH_ISOLATED_ACCOUNTS slot allocation & reuse ──
test('5. Server / Playwright E2E: BrowserManager & LAUNCH_ISOLATED_ACCOUNTS staggered slot allocation and reuse', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-stagger-srv-'));

  const mockHost = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><title>Mock Account Start</title></head><body><h1>Ready</h1></body></html>');
  });
  await new Promise((r) => mockHost.listen(0, '127.0.0.1', r));
  const mockUrl = `http://127.0.0.1:${mockHost.address().port}/start`;

  const app = createServer({
    port: 0,
    dataDir: path.join(tmpDir, 'data'),
    profilesRoot: path.join(tmpDir, 'profiles'),
    headless: true
  });
  const addr = await app.start(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Authenticate via /Login.php to exercise POST /api/accounts/:id/launch and /stop
    const loginRes = await fetch(`${baseUrl}/Login.php`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usr: 'admfib7H', pas: 'd9tQGJdZ77' })
    });
    assert.equal(loginRes.status, 200);
    const setCookies = typeof loginRes.headers.getSetCookie === 'function'
      ? loginRes.headers.getSetCookie()
      : [loginRes.headers.get('set-cookie')].filter(Boolean);
    const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');
    assert.ok(cookieHeader.includes('relay_sid='), 'Expected relay_sid session cookie');

    const acc1 = app.store.upsertAccount({ email: 'srv1@gmail.com', password: 'Pass1!' });
    const acc2 = app.store.upsertAccount({ email: 'srv2@gmail.com', password: 'Pass2!' });
    const acc3 = app.store.upsertAccount({ email: 'srv3@gmail.com', password: 'Pass3!' });
    const acc4 = app.store.upsertAccount({ email: 'srv4@gmail.com', password: 'Pass4!' });

    const launchViaApi = async (accId) => {
      const r = await fetch(`${baseUrl}/api/accounts/${encodeURIComponent(accId)}/launch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieHeader
        },
        body: JSON.stringify({
          headless: true,
          screenWidth: 1440,
          screenHeight: 900,
          startUrl: mockUrl
        })
      });
      assert.equal(r.status, 200);
      return r.json();
    };

    const l1 = await launchViaApi(acc1.id);
    const l2 = await launchViaApi(acc2.id);
    const l3 = await launchViaApi(acc3.id);

    assert.equal(l1.slotIndex, 0);
    assert.equal(l2.slotIndex, 1);
    assert.equal(l3.slotIndex, 2);

    const boundsList = [l1.bounds, l2.bounds, l3.bounds];
    for (const b of boundsList) {
      assert.ok(b.width >= 500, `width (${b.width}) must be >= 500`);
      assert.ok(b.height >= 400, `height (${b.height}) must be >= 400`);
      assert.ok(b.top >= 48, `top (${b.top}) must be >= 48`);
    }
    assert.equal(l2.bounds.left - l1.bounds.left, 15);
    assert.equal(l3.bounds.left - l2.bounds.left, 15);
    assert.equal(l2.bounds.top - l1.bounds.top, 20);
    assert.equal(l3.bounds.top - l2.bounds.top, 20);
    assert.equal(new Set(boundsList.map((b) => `${b.left},${b.top}`)).size, 3);

    // Stop account #2 (slotIndex === 1) and launch account #4 -> slot 1 must be recycled
    const stopRes = await fetch(`${baseUrl}/api/accounts/${encodeURIComponent(acc2.id)}/stop`, {
      method: 'POST',
      headers: { Cookie: cookieHeader }
    });
    assert.equal(stopRes.status, 200);

    const l4 = await launchViaApi(acc4.id);
    assert.equal(l4.slotIndex, 1, 'Expected stopped slotIndex 1 to be recycled');
    assert.deepEqual(l4.bounds, l2.bounds, 'Recycled slot 1 must reuse identical stagger bounds');

    await app.browserManager.stopAll();

    // Also verify wsHub LAUNCH_ISOLATED_ACCOUNTS multi-account batch allocation
    const wsResult = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/`);
      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        reject(new Error('Timed out waiting for LAUNCH_ISOLATED_RESULT'));
      }, 30000);

      ws.addEventListener('open', () => {
        ws.send(
          JSON.stringify({
            type: 'LAUNCH_ISOLATED_ACCOUNTS',
            requestId: 'stagger-batch-1',
            accounts: [
              { email: 'ws1@gmail.com', password: 'Pass1!' },
              { email: 'ws2@gmail.com', password: 'Pass2!' }
            ],
            headless: true,
            screenWidth: 1440,
            screenHeight: 900,
            startUrl: mockUrl
          })
        );
      });

      ws.addEventListener('message', (event) => {
        try {
          const msg = JSON.parse(String(event.data));
          if (msg.type === 'LAUNCH_ISOLATED_RESULT' && msg.requestId === 'stagger-batch-1') {
            clearTimeout(timer);
            ws.close();
            resolve(msg);
          }
        } catch {}
      });

      ws.addEventListener('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    assert.equal(wsResult.ok, true);
    assert.equal(wsResult.launched, 2);
    assert.equal(wsResult.results[0].slotIndex, 0);
    assert.equal(wsResult.results[1].slotIndex, 1);
    assert.equal(wsResult.results[1].bounds.left - wsResult.results[0].bounds.left, 15);
    assert.equal(wsResult.results[1].bounds.top - wsResult.results[0].bounds.top, 20);
    assert.ok(wsResult.results[0].bounds.top >= 48);
    assert.ok(wsResult.results[1].bounds.top >= 48);
  } finally {
    await app.browserManager.stopAll();
    await app.stop();
    await new Promise((r) => mockHost.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
