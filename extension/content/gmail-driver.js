(function () {
  'use strict';

  /**
   * ============================================================================
   * Gmail Webmail Automation Driver (Original srv.js Parity + Small Window Safe)
   * ============================================================================
   * - Direct native DOM clicks & value setters (NO chrome.debugger on Gmail, so
   *   Chrome never renders the 38px "started debugging this browser" banner in
   *   500x400 windows and overlays never hijack click coordinates).
   * - Detects & expands minimized Gmail "New Message" compose bars automatically,
   *   drains excess (>= 3) stale compose panes, and handles compact 500x400 views.
   * - Docks #ns-relay-sidebar inline inside Gmail's left rail (.nH.oy8Mbf.nn.aeN)
   *   expanded by default, with responsive compact styling for 500x400 @ 0.7 zoom.
   * - Syncs custom tags + tag counters from service-worker.js for local sends.
   * ============================================================================
   */

  const DOM = window.NewShooterDOM;
  const TAGS = window.NewShooterTags;
  let abortFlag = false;

  const TO_FIELD_SELECTOR = 'input.agP.aFw, input[peoplekit-id], input[aria-label*="To" i], textarea[name="to"]';
  const COMPOSE_BTN_SELECTORS = [
    'div[gh="cm"]',
    '[role="button"][gh="cm"]',
    '.T-I.T-I-KE.L3',
    'div[role="navigation"] [role="button"][gh="cm"]',
    '[data-action="compose"]',
    'div[jscontroller] [aria-label*="Compose" i]',
    'button[aria-label*="Compose" i]:not([role="textbox"])',
    '[aria-label*="Compose" i]:not([role="textbox"]):not([contenteditable="true"])'
  ].join(', ');

  function extractEmailFromDom() {
    const titleMatch = (document.title || '').match(/[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}/);
    if (titleMatch) return titleMatch[0];
    const aria = document.querySelector('a[aria-label*="@gmail.com"], a[aria-label*="@"], [aria-label*="Google Account:" i], [aria-label*="Google Account" i]');
    const m = (aria?.getAttribute('aria-label') || '').match(/[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}/);
    if (m) return m[0];
    const accountEl = document.querySelector('[data-email], .gb_d[aria-label], .gb_A[aria-label]');
    if (accountEl) {
      const em = (accountEl.getAttribute('data-email') || accountEl.getAttribute('aria-label') || '').match(/[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}/);
      if (em) return em[0];
    }
    return '';
  }

  function scrapeFolderCounts() {
    const readCount = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return 0;
      const n = parseInt((el.innerText || '').replace(/\D+/g, ''), 10);
      return Number.isFinite(n) ? n : 0;
    };
    const bodyText = (document.body?.innerText || '').toLowerCase();
    const isBlocked = bodyText.includes('you have reached a limit for sending mail')
      || bodyText.includes('account has been disabled')
      || bodyText.includes('unusual activity');

    return {
      inbox: readCount('a[href*="#inbox"] ~ .bsU, [data-tooltip="Inbox"] .bsU'),
      draft: readCount('a[href*="#drafts"] ~ .bsU, [data-tooltip="Drafts"] .bsU'),
      sent: readCount('a[href*="#sent"] ~ .bsU, [data-tooltip="Sent"] .bsU'),
      spam: readCount('a[href*="#spam"] ~ .bsU, [data-tooltip="Spam"] .bsU'),
      isBlocked
    };
  }

  function findVisibleToField(rootNode = document) {
    const candidates = rootNode.querySelectorAll(TO_FIELD_SELECTOR);
    for (const el of candidates) {
      if (DOM.isElementVisible(el)) return el;
    }
    return null;
  }

  function findActiveComposeDialog() {
    const toEl = findVisibleToField(document);
    if (toEl) {
      const pane = toEl.closest('.AD, .nH.Hd, div[role="dialog"]');
      if (pane) return pane;
    }
    const panes = document.querySelectorAll('.AD, .nH.Hd, div[role="dialog"][aria-label*="New Message" i], div[role="dialog"][aria-label*="Compose" i]');
    for (let i = panes.length - 1; i >= 0; i--) {
      if (findVisibleToField(panes[i])) return panes[i];
    }
    return null;
  }

  /**
   * Detects a minimized Gmail "New Message" compose bar (where the dialog header
   * is visible at the bottom-right, but the To/Subject/Body inputs are hidden)
   * and expands it using native DOM clicks.
   */
  async function restoreMinimizedCompose() {
    if (findVisibleToField(document)) return true;

    const panes = Array.from(document.querySelectorAll(
      '.AD, .nH.Hd, div[role="dialog"], .aDh, [data-compose-minimized="true"]'
    ));

    for (let i = panes.length - 1; i >= 0; i--) {
      const pane = panes[i];
      if (!pane || !pane.isConnected) continue;
      // Only consider containers that look like a Gmail compose pane
      const looksLikeCompose = Boolean(
        pane.classList.contains('AD') ||
        pane.classList.contains('Hd') ||
        pane.dataset.composeMinimized === 'true' ||
        pane.querySelector('input[name="subjectbox"], .Hm, .Hp, .aYF, [aria-label*="New Message" i], [aria-label*="Maximize" i], [aria-label*="Expand" i]') ||
        /new message|compose/i.test(pane.getAttribute('aria-label') || pane.textContent || '')
      );
      if (!looksLikeCompose) continue;
      if (findVisibleToField(pane)) return true;

      // 1. Try explicit Maximize / Maximise / Expand button on the minimized compose bar
      const expandSelectors = [
        'button.Hl',
        '.Hl',
        'button[aria-label*="Maximi" i]',
        'img[aria-label*="Maximi" i]',
        'button[aria-label*="Expand" i]',
        'img[aria-label*="Expand" i]',
        'button[aria-label*="Restore" i]',
        'img[aria-label*="Restore" i]',
        '[data-tooltip*="Maximi" i]',
        '[data-tooltip*="Expand" i]',
        '[role="button"][aria-label*="Maximi" i]',
        '[role="button"][aria-label*="Expand" i]'
      ].join(', ');
      const expandBtn = pane.querySelector(expandSelectors);
      if (expandBtn && DOM.isElementVisible(expandBtn)) {
        DOM.simulateClick(expandBtn);
        await DOM.sleep(300);
        if (findVisibleToField(document)) return true;
      }

      // 2. Clicking the minimized Gmail title bar (.Hm / .Hp / .aYF / heading) expands it
      const headerBar = pane.querySelector('.Hm, .Hp, .aYF, .hy, [role="heading"], .a3E');
      if (headerBar && DOM.isElementVisible(headerBar)) {
        DOM.simulateClick(headerBar);
        await DOM.sleep(350);
        if (findVisibleToField(document)) return true;
      }

      // 3. Fallback: click the minimized bar root if visible
      if (DOM.isElementVisible(pane)) {
        DOM.simulateClick(pane);
        await DOM.sleep(300);
        if (findVisibleToField(document)) return true;
      }
    }

    return Boolean(findVisibleToField(document));
  }

  /**
   * Original srv.js parity (#drainAndClosePanes): Gmail caps simultaneous compose
   * panes at 3. Drain excess stale panes so a fresh compose window can always open.
   */
  async function drainExcessComposePanes() {
    const panes = Array.from(document.querySelectorAll('.AD'));
    if (panes.length < 3) return;
    for (let i = 0; i < panes.length - 1; i++) {
      const closeBtn = panes[i].querySelector(
        'img[aria-label*="Save & close" i], img[aria-label*="Close" i], [data-tooltip*="Save & close" i], .Ha'
      );
      if (closeBtn) {
        DOM.simulateClick(closeBtn);
        await DOM.sleep(150);
      }
    }
  }

  async function waitForVisibleToField(timeoutMs = 2500) {
    return DOM.waitForElement(() => findVisibleToField(document), timeoutMs, 150);
  }

  async function openGmailCompose() {
    // 1. Already open and visible
    if (findVisibleToField(document)) return true;

    // 2. If Gmail minimized the "New Message" compose bar (very common at 500x400), expand it first
    if (await restoreMinimizedCompose()) return true;

    // 3. Drain stale compose panes if >= 3 exist
    await drainExcessComposePanes();

    // 4. Direct native DOM click on Compose button (never blocked by fixed overlays, no CDP banner)
    let composeBtn = await DOM.waitForElement(COMPOSE_BTN_SELECTORS, 1500);
    if (composeBtn) {
      DOM.simulateClick(composeBtn);
      if (await waitForVisibleToField(2500)) return true;
      if (await restoreMinimizedCompose()) return true;
    }

    // 5. Fallback a) Expand collapsed left navigation drawer via hamburger menu
    const menuBtn = document.querySelector(
      'button[aria-label*="Main menu" i], [aria-label*="Main menu" i][role="button"], div[aria-label*="Main menu" i]'
    );
    if (menuBtn) {
      DOM.simulateClick(menuBtn);
      await DOM.sleep(300);
      composeBtn = await DOM.waitForElement(COMPOSE_BTN_SELECTORS, 2000);
      if (composeBtn) {
        DOM.simulateClick(composeBtn);
        if (await waitForVisibleToField(2500)) return true;
        if (await restoreMinimizedCompose()) return true;
      }
    }

    // 6. Fallback b) URL Hash navigation (even if ?compose=new was already present & minimized!)
    try {
      if (window.location.hash.includes('compose')) {
        window.location.hash = '#inbox';
        await DOM.sleep(220);
      }
      window.location.hash = '#inbox?compose=new';
      if (await waitForVisibleToField(2500)) return true;
      if (await restoreMinimizedCompose()) return true;
    } catch (_) { }

    // 7. Fallback c) Standard Gmail keyboard shortcut 'c'
    DOM.simulateKeyPress('c');
    if (await waitForVisibleToField(2000)) return true;
    if (await restoreMinimizedCompose()) return true;

    return false;
  }

  async function resolveTemplateWithSyncedTags(recipientEmail, payload) {
    const subject = payload.subject ?? '';
    const body = payload.body ?? '';
    if (payload.tagsResolved || !TAGS) {
      return { subject, body };
    }
    let customTags = payload.customTags || {};
    let tagCounters = payload.tagCounters || {};
    try {
      const resp = await chrome.runtime.sendMessage({ action: 'GET_CUSTOM_TAGS' });
      if (resp?.ok) {
        customTags = { ...(resp.customTags || {}), ...customTags };
        tagCounters = { ...(resp.tagCounters || {}), ...tagCounters };
      }
    } catch { }
    const resolved = TAGS.processTags(
      recipientEmail,
      { subject, body },
      {
        customTags,
        tagCounters,
        senderName: payload.senderName || ''
      }
    );
    try {
      chrome.runtime.sendMessage({ action: 'SAVE_TAG_COUNTERS', tagCounters }).catch(() => { });
    } catch { }
    return resolved;
  }

  async function executeSend(payload) {
    abortFlag = false;
    const { taskId, recipientEmail, attachments = [] } = payload;
    const resolved = await resolveTemplateWithSyncedTags(recipientEmail, payload);

    const report = (status, step, errorMessage) => {
      try {
        chrome.runtime.sendMessage({
          action: 'TASK_STATUS_UPDATE',
          taskId,
          tabKey: payload.tabKey,
          clientId: payload.clientId,
          accountId: payload.accountId,
          email: extractEmailFromDom() || payload.accountId,
          status,
          step,
          errorMessage
        });
      } catch { }
    };

    try {
      const composeOpened = await openGmailCompose();
      if (!composeOpened) throw new Error('Gmail Compose box could not be opened');

      if (abortFlag) {
        report('ABORTED', 'Aborted');
        return { ok: false, aborted: true };
      }

      const scope = findActiveComposeDialog() || document;
      const toField = findVisibleToField(scope) || await waitForVisibleToField(6000);
      if (!toField) throw new Error('Recipient To field not found');

      // Native DOM typing + Enter + blur (matching original srv.js, zero CDP infobar)
      await DOM.typeOrganic(toField, recipientEmail, { useCdp: false, fast: true });
      await DOM.sleep(100);
      DOM.pressEnter(toField);
      await DOM.sleep(150);

      const subjField = (scope.querySelector('input[name="subjectbox"], input[aria-label*="Subject" i]'))
        || await DOM.waitForElement('input[name="subjectbox"], input[aria-label*="Subject" i]', 6000);
      if (!subjField) throw new Error('Subject input not found');
      await DOM.typeOrganic(subjField, resolved.subject, { useCdp: false, fast: true });

      const bodyField = (scope.querySelector('div.Am.Al.editable, div[aria-label*="Message Body" i][contenteditable="true"], div[role="textbox"][contenteditable="true"]'))
        || await DOM.waitForElement('div.Am.Al.editable, div[aria-label*="Message Body" i][contenteditable="true"], div[role="textbox"][contenteditable="true"]', 6000);
      if (!bodyField) throw new Error('Compose body editor not found');
      bodyField.focus();
      DOM.setSafeHtml(bodyField, resolved.body);
      bodyField.dispatchEvent(new Event('input', { bubbles: true }));

      if (Array.isArray(attachments) && attachments.length > 0) {
        const fileInput = scope.querySelector('input[type="file"][name="Filedata"], input[type="file"]')
          || document.querySelector('input[type="file"][name="Filedata"], input[type="file"]');
        if (fileInput) {
          const dt = DOM.decodeBase64Files(attachments);
          fileInput.files = dt.files;
          fileInput.dispatchEvent(new Event('change', { bubbles: true }));
          await DOM.sleep(1000);
        }
      }

      if (abortFlag) {
        report('ABORTED', 'Aborted before send');
        return { ok: false, aborted: true };
      }

      const sendSelector = 'div[role="button"][aria-label^="Send" i], div[role="button"][aria-label*="Send" i][data-tooltip*="Send" i], .T-I.J-J5-Ji.aoO.v7.T-I-atl.L3, div[role="button"][aria-label*="Send" i]';
      const sendBtn = Array.from(scope.querySelectorAll(sendSelector)).find((el) => DOM.isElementVisible(el))
        || await DOM.waitForElement(sendSelector, 6000);
      if (!sendBtn) throw new Error('Send button not found');
      DOM.simulateClick(sendBtn);
      await DOM.sleep(1200);

      const folders = scrapeFolderCounts();
      if (folders.isBlocked) {
        report('BLOCKED', 'Send Limit Reached', 'Gmail daily sending limit reached');
        return { ok: false, error: 'Gmail daily sending limit reached' };
      }
      report('SENT', 'Completed');
      return { ok: true };
    } catch (err) {
      report('FAILED', 'Error', err.message);
      return { ok: false, error: err.message };
    }
  }

  function injectSidebarStyles() {
    if (document.getElementById('ns-relay-sidebar-style')) return;
    const style = document.createElement('style');
    style.id = 'ns-relay-sidebar-style';
    style.textContent = `
      #ns-relay-sidebar {
        background: #18181b;
        color: #e4e4e7;
        border: 1px solid #3f3f46;
        border-radius: 10px;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.35);
        font-family: system-ui, -apple-system, sans-serif;
        font-size: 12px;
        overflow: hidden;
        box-sizing: border-box;
      }
      #ns-relay-sidebar.ns-docked-inline {
        position: relative;
        flex: 0 0 auto;
        align-self: flex-start;
        width: clamp(148px, 32vw, 218px);
        max-height: calc(100vh - 12px);
        margin: 4px 4px 4px 6px;
        z-index: 40;
        overflow-y: auto;
      }
      #ns-relay-sidebar.ns-docked-floating {
        position: fixed;
        left: 8px;
        bottom: 8px;
        width: clamp(160px, 38vw, 224px);
        max-height: 82vh;
        z-index: 2147483000;
        overflow-y: auto;
      }
      @media (max-width: 650px), (max-height: 480px) {
        #ns-relay-sidebar.ns-docked-inline,
        #ns-relay-sidebar.ns-docked-floating {
          width: clamp(136px, 35vw, 178px);
          font-size: 10.5px;
          border-radius: 8px;
        }
        #ns-relay-sidebar .ns-sb-head {
          padding: 5px 8px !important;
        }
        #ns-relay-sidebar .ns-sb-body {
          padding: 6px !important;
          gap: 4px !important;
        }
        #ns-relay-sidebar textarea {
          min-height: 36px !important;
          padding: 4px !important;
          font-size: 10px !important;
        }
        #ns-relay-sidebar input {
          padding: 4px !important;
          font-size: 10px !important;
        }
        #ns-relay-sidebar #ns-sidebar-start {
          padding: 4px 10px !important;
          font-size: 10px !important;
        }
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  let sidebarMountedByThisInstance = false;
  function mountRelaySidebar() {
    if (sidebarMountedByThisInstance && document.getElementById('ns-relay-sidebar')) return;
    if (!document.body) return;
    // Remove any orphaned sidebar left behind from an extension reload in an older isolated world
    const existingOrphan = document.getElementById('ns-relay-sidebar');
    if (existingOrphan) existingOrphan.remove();
    sidebarMountedByThisInstance = true;

    injectSidebarStyles();

    const root = document.createElement('aside');
    root.id = 'ns-relay-sidebar';

    const header = document.createElement('div');
    header.className = 'ns-sb-head';
    Object.assign(header.style, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '8px 10px',
      background: '#09090b',
      borderBottom: '1px solid #27272a',
      cursor: 'pointer',
      userSelect: 'none',
      webkitUserSelect: 'none'
    });

    const titleWrap = document.createElement('div');
    Object.assign(titleWrap.style, { display: 'flex', alignItems: 'center', gap: '6px', fontWeight: '700', fontSize: '11px' });
    const dot = document.createElement('span');
    Object.assign(dot.style, { width: '7px', height: '7px', borderRadius: '999px', background: '#22c55e', display: 'inline-block' });
    const emailLabel = extractEmailFromDom() || 'gmail';
    const shortId = Array.from(emailLabel).reduce((a, c) => ((a * 31 + c.charCodeAt(0)) & 0xffffff), 7).toString(16).slice(0, 6);
    const idSpan = document.createElement('span');
    idSpan.id = 'ns-sidebar-id';
    idSpan.textContent = `ID · ${shortId}`;
    titleWrap.append(dot, idSpan);

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.textContent = '−';
    Object.assign(toggleBtn.style, {
      background: 'transparent',
      border: 'none',
      color: '#a1a1aa',
      cursor: 'pointer',
      fontSize: '14px',
      lineHeight: '1',
      pointerEvents: 'none'
    });
    header.append(titleWrap, toggleBtn);

    const bodyWrap = document.createElement('div');
    bodyWrap.className = 'ns-sb-body';
    Object.assign(bodyWrap.style, { padding: '8px', display: 'flex', flexDirection: 'column', gap: '6px' });

    const makeLbl = (txt) => {
      const l = document.createElement('label');
      l.textContent = txt;
      Object.assign(l.style, { fontSize: '10px', fontWeight: '700', color: '#a1a1aa', letterSpacing: '0.04em', display: 'block' });
      return l;
    };

    const recArea = document.createElement('textarea');
    recArea.id = 'ns-sidebar-recipients';
    recArea.placeholder = 'One email per line';
    Object.assign(recArea.style, {
      width: '100%', minHeight: '52px', background: '#09090b', color: '#f4f4f5', border: '1px solid #3f3f46',
      borderRadius: '6px', padding: '5px', fontSize: '11px', boxSizing: 'border-box', resize: 'vertical'
    });

    const subjIn = document.createElement('input');
    subjIn.id = 'ns-sidebar-subject';
    subjIn.type = 'text';
    subjIn.placeholder = 'Subject...';
    Object.assign(subjIn.style, {
      width: '100%', background: '#09090b', color: '#f4f4f5', border: '1px solid #3f3f46',
      borderRadius: '6px', padding: '5px', fontSize: '11px', boxSizing: 'border-box'
    });

    const msgArea = document.createElement('textarea');
    msgArea.id = 'ns-sidebar-message';
    msgArea.placeholder = 'HTML or message text...';
    Object.assign(msgArea.style, {
      width: '100%', minHeight: '48px', background: '#09090b', color: '#f4f4f5', border: '1px solid #3f3f46',
      borderRadius: '6px', padding: '5px', fontSize: '11px', boxSizing: 'border-box', resize: 'vertical'
    });

    const footerRow = document.createElement('div');
    Object.assign(footerRow.style, { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', marginTop: '2px' });

    const statusLine = document.createElement('span');
    statusLine.id = 'ns-sidebar-status';
    statusLine.textContent = 'Ready';
    Object.assign(statusLine.style, { fontSize: '10px', color: '#a1a1aa', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '120px' });

    const startBtn = document.createElement('button');
    startBtn.id = 'ns-sidebar-start';
    startBtn.type = 'button';
    startBtn.textContent = 'Start';
    Object.assign(startBtn.style, {
      background: '#16a34a', color: '#ffffff', border: 'none', borderRadius: '6px',
      padding: '5px 12px', fontSize: '11px', fontWeight: '700', cursor: 'pointer', flexShrink: '0'
    });

    footerRow.append(statusLine, startBtn);
    bodyWrap.append(makeLbl('RECIPIENTS'), recArea, makeLbl('SUBJECT'), subjIn, makeLbl('MESSAGE'), msgArea, footerRow);
    root.append(header, bodyWrap);

    // Default EXPANDED (Option A — original srv.js parity) unless explicitly collapsed in session
    const STORAGE_KEY = 'ns_sidebar_collapsed';
    let collapsed = false;
    try {
      const saved = sessionStorage.getItem(STORAGE_KEY);
      if (saved !== null) {
        collapsed = saved === 'true';
      }
    } catch {}

    const setCollapsed = (next) => {
      collapsed = Boolean(next);
      try {
        sessionStorage.setItem(STORAGE_KEY, String(collapsed));
      } catch {}
      bodyWrap.style.display = collapsed ? 'none' : 'flex';
      toggleBtn.textContent = collapsed ? '+' : '−';
    };
    setCollapsed(collapsed);

    header.addEventListener('click', (e) => {
      e.stopPropagation();
      e.preventDefault();
      setCollapsed(!collapsed);
    });

    let localRunning = false;
    startBtn.addEventListener('click', async () => {
      if (localRunning) {
        abortFlag = true;
        localRunning = false;
        startBtn.textContent = 'Start';
        startBtn.style.background = '#16a34a';
        statusLine.style.color = '#a1a1aa';
        statusLine.textContent = 'Stopped';
        return;
      }
      const recipients = recArea.value.split(/[\r\n,;]+/).map((s) => s.trim()).filter((s) => s.includes('@'));
      if (recipients.length === 0) {
        statusLine.style.color = '#fbbf24';
        statusLine.textContent = 'Add recipients';
        return;
      }
      localRunning = true;
      abortFlag = false;
      startBtn.textContent = 'Stop';
      startBtn.style.background = '#dc2626';
      statusLine.style.color = '#a1a1aa';

      let sentCount = 0;
      let failedCount = 0;
      let lastError = '';
      for (let i = 0; i < recipients.length; i++) {
        if (abortFlag) break;
        statusLine.textContent = `Sending ${i + 1}/${recipients.length}`;
        const res = await executeSend({
          taskId: `local_${Date.now()}_${i}`,
          recipientEmail: recipients[i],
          subject: subjIn.value,
          body: msgArea.value
        });
        if (res?.ok) {
          sentCount += 1;
        } else if (!res?.aborted) {
          failedCount += 1;
          lastError = res?.error || 'Send failed';
          statusLine.style.color = '#f87171';
          statusLine.title = lastError;
          statusLine.textContent = `Err: ${lastError}`;
        }
        if (i < recipients.length - 1 && !abortFlag) {
          await DOM.sleep(1500);
        }
      }

      localRunning = false;
      startBtn.textContent = 'Start';
      startBtn.style.background = '#16a34a';
      if (!abortFlag) {
        if (failedCount === 0) {
          statusLine.style.color = '#4ade80';
          statusLine.title = '';
          statusLine.textContent = `Done (${sentCount})`;
        } else if (sentCount > 0) {
          statusLine.style.color = '#fbbf24';
          statusLine.title = lastError;
          statusLine.textContent = `Sent ${sentCount}, Err ${failedCount}`;
        } else {
          statusLine.style.color = '#f87171';
          statusLine.title = lastError;
          statusLine.textContent = `Failed: ${lastError}`;
        }
      }
    });

    // Original srv.js parity: dock inline right before Gmail's left navigation rail when present
    // Real 2026 Gmail uses .aeN.nH.oy8Mbf[role="navigation"] (dropped legacy .nn class)
    const gmailLeftRail = document.querySelector('.nH.oy8Mbf.nn.aeN, .nH.oy8Mbf.aeN, .aeN[role="navigation"]');
    if (gmailLeftRail && gmailLeftRail.parentElement) {
      root.className = 'ns-docked-inline';
      gmailLeftRail.parentElement.insertBefore(root, gmailLeftRail);
    } else {
      root.className = 'ns-docked-floating';
      document.body.appendChild(root);
    }

    window.__newShooterGmailSidebar = { setCollapsed, root };
    window.__newShooterGmailOpenCompose = openGmailCompose;
  }

  let autoComposeAttempted = false;
  function maybeAutoOpenCompose() {
    if (autoComposeAttempted) return;
    // Only auto-open on real Gmail shell (or when compose button / minimized pane already exists)
    const hasGmailShell = Boolean(
      document.querySelector('.nH.oy8Mbf.nn.aeN, .nH.oy8Mbf.aeN, .aeN[role="navigation"], .T-I.T-I-KE.L3, .AD, .nH.Hd') ||
      (document.querySelector('div[gh="cm"]') && DOM.isElementVisible(document.querySelector('div[gh="cm"]')))
    );
    if (!hasGmailShell) return;
    autoComposeAttempted = true;
    setTimeout(() => {
      openGmailCompose().catch(() => { });
    }, 650);
  }

  let inboxAnnounced = false;
  function announceReady() {
    if (inboxAnnounced) return true;
    const url = window.location.href || '';
    const isInboxUrl = url.includes('mail.google.com') || url.includes('#inbox');
    const hasSearch = !!document.querySelector('input[name="q"]');
    const hasMain = !!document.querySelector('[role="main"], div[gh="tl"], .AO, #gb, div[gh="cm"]');
    if (!isInboxUrl && !hasSearch && !hasMain) return false;

    const email = extractEmailFromDom() || (document.title.match(/[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}/)?.[0] || '');
    if (!email) return false;

    inboxAnnounced = true;
    mountRelaySidebar();
    const idSpan = document.getElementById('ns-sidebar-id');
    if (idSpan) {
      const shortId = Array.from(email).reduce((a, c) => ((a * 31 + c.charCodeAt(0)) & 0xffffff), 7).toString(16).slice(0, 6);
      idSpan.textContent = `ID · ${shortId}`;
    }
    const folders = scrapeFolderCounts();
    chrome.runtime.sendMessage({
      action: 'INBOX_READY',
      email,
      provider: 'gmail',
      inboxCount: folders.inbox,
      draftCount: folders.draft,
      sentCount: folders.sent,
      spamCount: folders.spam,
      isBlocked: folders.isBlocked
    });
    maybeAutoOpenCompose();
    return true;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.action === 'EXECUTE_DISPATCH') {
      executeSend(msg.payload);
      sendResponse({ ok: true });
      return true;
    }
    if (msg.action === 'ABORT_DISPATCH') {
      abortFlag = true;
      if (msg.reload) setTimeout(() => window.location.reload(), 200);
      sendResponse({ ok: true });
      return true;
    }
    if (msg.action === 'FETCH_FOLDERS') {
      const f = scrapeFolderCounts();
      chrome.runtime.sendMessage({ action: 'FOLDER_COUNTS_RESULT', email: extractEmailFromDom(), ...f });
      sendResponse({ ok: true, ...f });
      return true;
    }
    return false;
  });

  (async function pollInboxReady() {
    for (let i = 0; i < 16; i++) {
      await DOM.sleep(i === 0 ? 450 : 1000);
      if (announceReady()) break;
    }
  })();
})();
