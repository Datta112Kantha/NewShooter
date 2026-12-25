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

  const TO_FIELD_SELECTOR = 'input.agP.aFw, input[peoplekit-id], input[aria-label="To" i], input[aria-label^="To " i], input[aria-label*="To recipients" i], input[aria-label*="To (" i], input[aria-label*="To:" i], textarea[name="to"]';
  const COMPOSE_TO_FIELD_SELECTOR = `${TO_FIELD_SELECTOR}, input[aria-label*="To" i]:not([name="q"]):not([name="subjectbox"]):not([aria-label*="Search" i]), input[role="combobox"]:not([name="q"]):not([name="subjectbox"]):not([aria-label*="Search" i])`;
  const COMPOSE_CONTAINER_SELECTOR = '.AD, .nH.Hd, div[role="dialog"]';
  const RECIPIENTS_ROW_SELECTOR = 'div.aoD.hl, div[name="to"], [aria-label="Recipients" i], [aria-label*="Recipients" i], .aoD, .aH9, .oL.aDm';
  const SUBJECT_SELECTOR = 'input[name="subjectbox"], input[aria-label*="Subject" i]';
  const BODY_SELECTOR = 'div.Am.Al.editable, div[aria-label*="Message Body" i][contenteditable="true"], div[role="textbox"][contenteditable="true"]';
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

  let pendingAllocatedRecipients = null;
  let composeOpeningInFlight = null;
  let sendAttempted = false;
  let folderRetryActive = false;
  let folderRetryObserver = null;
  let folderRetryTimer = null;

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
    const readCount = (badgeSelectors, ariaSelectors = []) => {
      let sawBadgeZero = false;
      for (const sel of badgeSelectors) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const raw = (el.innerText || el.textContent || '').replace(/\D+/g, '');
        if (!raw) continue;
        const n = parseInt(raw, 10);
        if (Number.isFinite(n)) {
          if (n > 0) return n;
          sawBadgeZero = true;
        }
      }
      for (const sel of ariaSelectors) {
        const el = document.querySelector(sel);
        if (!el) continue;
        const label = el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('data-tooltip') || '';
        const m = label.match(/(\d[\d,]*)\s*(?:unread|draft|message|item)/i)
          || label.match(/\b(?:inbox|drafts?|sent|spam)\s+(\d[\d,]*)\b/i)
          || label.match(/\((\d[\d,]*)\)/);
        if (m) {
          const n = parseInt(m[1].replace(/\D+/g, ''), 10);
          if (Number.isFinite(n) && n > 0) return n;
        }
      }
      return sawBadgeZero ? 0 : 0;
    };
    const bodyText = (document.body?.innerText || '').toLowerCase();
    const isBlocked = bodyText.includes('you have reached a limit for sending mail')
      || bodyText.includes('account has been disabled')
      || bodyText.includes('unusual activity');

    return {
      inbox: readCount(
        ['a[href*="#inbox"] ~ .bsU', '[data-tooltip*="Inbox" i] .bsU', '.TO[data-tooltip*="Inbox" i] .bsU', '[aria-label*="Inbox" i] .bsU'],
        ['a[href*="#inbox"][aria-label]', '[data-tooltip*="Inbox" i][aria-label]', '.aim a[href*="#inbox"]']
      ),
      draft: readCount(
        ['a[href*="#drafts"] ~ .bsU', '[data-tooltip*="Drafts" i] .bsU', '.TO[data-tooltip*="Drafts" i] .bsU', '[aria-label*="Drafts" i] .bsU'],
        ['a[href*="#drafts"][aria-label]', '[data-tooltip*="Drafts" i][aria-label]', '.aim a[href*="#drafts"]']
      ),
      sent: readCount(
        ['a[href*="#sent"] ~ .bsU', '[data-tooltip*="Sent" i] .bsU'],
        ['a[href*="#sent"][aria-label]']
      ),
      spam: readCount(
        ['a[href*="#spam"] ~ .bsU', '[data-tooltip*="Spam" i] .bsU'],
        ['a[href*="#spam"][aria-label]']
      ),
      isBlocked
    };
  }

  function emitFolderCounts(folders) {
    try {
      chrome.runtime.sendMessage({
        action: 'FOLDER_COUNTS_RESULT',
        email: extractEmailFromDom(),
        ...folders
      });
    } catch { }
  }

  function stopFolderCountRetry() {
    folderRetryActive = false;
    if (folderRetryObserver) {
      try { folderRetryObserver.disconnect(); } catch { }
      folderRetryObserver = null;
    }
    if (folderRetryTimer) {
      clearTimeout(folderRetryTimer);
      folderRetryTimer = null;
    }
  }

  function startLazyFolderCountRetry(initialFolders) {
    if (folderRetryActive) return;
    if (initialFolders && initialFolders.inbox > 0 && initialFolders.draft > 0) return;
    folderRetryActive = true;

    const deadline = Date.now() + 15000;
    let partialDeadline = 0;
    let lastReportedKey = `${initialFolders?.inbox || 0}:${initialFolders?.draft || 0}:${initialFolders?.sent || 0}:${initialFolders?.spam || 0}`;

    const checkAndEmit = () => {
      if (!folderRetryActive) return false;
      const f = scrapeFolderCounts();
      const key = `${f.inbox}:${f.draft}:${f.sent}:${f.spam}`;
      if (f.inbox > 0 || f.draft > 0) {
        if (key !== lastReportedKey) {
          lastReportedKey = key;
          emitFolderCounts(f);
        }
        if (f.inbox > 0 && f.draft > 0) {
          stopFolderCountRetry();
          return true;
        }
        // Wait briefly in case the companion badge (e.g. Drafts after Inbox) renders lazily right after
        if (!partialDeadline) partialDeadline = Date.now() + 2000;
        if (Date.now() >= partialDeadline) {
          stopFolderCountRetry();
          return true;
        }
      }
      if (Date.now() >= deadline) {
        stopFolderCountRetry();
        return false;
      }
      return false;
    };

    if (typeof MutationObserver !== 'undefined' && document.body) {
      let obsScheduled = false;
      folderRetryObserver = new MutationObserver(() => {
        if (obsScheduled || !folderRetryActive) return;
        obsScheduled = true;
        setTimeout(() => {
          obsScheduled = false;
          checkAndEmit();
        }, 120);
      });
      folderRetryObserver.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['aria-label', 'data-tooltip']
      });
    }

    const pollDelays = [450, 650, 900, 1200, 1500, 2000, 2500, 3000];
    let idx = 0;
    const scheduleNext = () => {
      if (!folderRetryActive) return;
      if (idx >= pollDelays.length || Date.now() >= deadline) {
        stopFolderCountRetry();
        return;
      }
      folderRetryTimer = setTimeout(() => {
        if (checkAndEmit()) return;
        scheduleNext();
      }, pollDelays[idx++]);
    };
    scheduleNext();
  }

  function isComposeElementVisible(el) {
    return Boolean(el && el.isConnected && !el.closest('#ns-relay-sidebar') && DOM.isElementVisible(el));
  }

  function findVisibleToField(rootNode = document) {
    const isScoped = rootNode && rootNode !== document;
    const selector = isScoped ? COMPOSE_TO_FIELD_SELECTOR : TO_FIELD_SELECTOR;
    const candidates = rootNode.querySelectorAll(selector);
    for (const el of candidates) {
      if (el.closest('#ns-relay-sidebar')) continue;
      if (el.matches('input[name="q"], input[aria-label*="Search" i]')) continue;
      if (DOM.isElementVisible(el)) return el;
    }
    return null;
  }

  /**
   * Detects any open visible Compose dialog (including panes where Gmail has
   * collapsed the PeopleKit Recipients row so the To <input> is hidden).
   */
  function findAnyVisibleComposeDialog() {
    const panes = document.querySelectorAll(COMPOSE_CONTAINER_SELECTOR);
    for (let i = panes.length - 1; i >= 0; i--) {
      const pane = panes[i];
      if (!pane || !pane.isConnected || pane.closest('#ns-relay-sidebar')) continue;
      if (!DOM.isElementVisible(pane)) continue;
      const hasVisibleTo = Boolean(findVisibleToField(pane));
      const hasVisibleSubj = Array.from(pane.querySelectorAll(SUBJECT_SELECTOR)).some(isComposeElementVisible);
      const hasVisibleBody = Array.from(pane.querySelectorAll(BODY_SELECTOR)).some(isComposeElementVisible);
      const hasVisibleRecipientsRow = Array.from(pane.querySelectorAll(RECIPIENTS_ROW_SELECTOR)).some(isComposeElementVisible);
      if (hasVisibleTo || hasVisibleSubj || hasVisibleBody || hasVisibleRecipientsRow) {
        return pane;
      }
    }
    return null;
  }

  function findActiveComposeDialog() {
    const toEl = findVisibleToField(document);
    if (toEl) {
      const pane = toEl.closest(COMPOSE_CONTAINER_SELECTOR);
      if (pane) return pane;
    }
    const openDialog = findAnyVisibleComposeDialog();
    if (openDialog) return openDialog;
    const panes = document.querySelectorAll('.AD, .nH.Hd, div[role="dialog"][aria-label*="New Message" i], div[role="dialog"][aria-label*="Compose" i]');
    for (let i = panes.length - 1; i >= 0; i--) {
      if (findVisibleToField(panes[i])) return panes[i];
    }
    return null;
  }

  /**
   * Clicks Gmail's collapsed PeopleKit "Recipients" row so the hidden To <input>
   * (input.agP.aFw / input[peoplekit-id]) expands and becomes visible/focused.
   */
  async function ensureToFieldExpanded(scope = null, timeoutMs = 1800) {
    const root = scope || findAnyVisibleComposeDialog() || document;
    const existing = findVisibleToField(root);
    if (existing) return existing;
    if (!scope && root === document) return null;

    const deadline = Date.now() + timeoutMs;
    const targets = Array.from(root.querySelectorAll(RECIPIENTS_ROW_SELECTOR))
      .filter((el) => isComposeElementVisible(el));

    for (const target of targets) {
      if (Date.now() >= deadline) break;
      DOM.simulateClick(target);
      try { target.focus(); } catch { }
      target.dispatchEvent(new FocusEvent('focus', { bubbles: true }));
      target.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));

      const remaining = Math.max(120, Math.min(350, deadline - Date.now()));
      const revealed = await DOM.waitForElement(() => findVisibleToField(root) || findVisibleToField(document), remaining, 50);
      if (revealed) return revealed;
    }

    const finalRemaining = deadline - Date.now();
    if (finalRemaining > 0) {
      return await DOM.waitForElement(() => findVisibleToField(root) || findVisibleToField(document), finalRemaining, 60);
    }
    return findVisibleToField(root) || findVisibleToField(document);
  }

  function findMinimizedComposePanes() {
    const panes = Array.from(document.querySelectorAll(
      '.AD, .nH.Hd, div[role="dialog"], .aDh, [data-compose-minimized="true"]'
    ));
    return panes.filter((pane) => {
      if (!pane || !pane.isConnected || pane.closest('#ns-relay-sidebar')) return false;
      return Boolean(
        pane.classList.contains('AD') ||
        pane.classList.contains('Hd') ||
        pane.dataset.composeMinimized === 'true' ||
        pane.querySelector('input[name="subjectbox"], .Hm, .Hp, .aYF, [aria-label*="New Message" i], [aria-label*="Maximize" i], [aria-label*="Maximise" i], [aria-label*="Expand" i]') ||
        /new message|compose/i.test(pane.getAttribute('aria-label') || '')
      );
    });
  }

  async function checkOpenOrExpandedCompose(scope = null) {
    if (findVisibleToField(document)) return true;
    const openDialog = findAnyVisibleComposeDialog() || (scope && scope.isConnected && DOM.isElementVisible(scope) && Array.from(scope.querySelectorAll(`${SUBJECT_SELECTOR}, ${BODY_SELECTOR}, ${RECIPIENTS_ROW_SELECTOR}`)).some(isComposeElementVisible) ? scope : null);
    if (openDialog) {
      await ensureToFieldExpanded(openDialog, 1000);
      return true;
    }
    return false;
  }

  /**
   * Detects a minimized Gmail "New Message" compose bar (where the dialog header
   * is visible at the bottom-right, but the To/Subject/Body inputs are hidden)
   * and expands it using native DOM clicks.
   */
  async function restoreMinimizedCompose() {
    if (await checkOpenOrExpandedCompose()) return true;

    const panes = findMinimizedComposePanes();
    const expandGroups = [
      'button.Hl, .Hl, button[aria-label*="Maximi" i], img[aria-label*="Maximi" i], [role="button"][aria-label*="Maximi" i], [data-tooltip*="Maximi" i]',
      'button[aria-label*="Expand" i], img[aria-label*="Expand" i], [role="button"][aria-label*="Expand" i], [data-tooltip*="Expand" i]',
      'button[aria-label*="Restore" i], img[aria-label*="Restore" i], [role="button"][aria-label*="Restore" i], [data-tooltip*="Restore" i]',
      'button.Hq, .Hq, button[aria-label*="Full screen" i], img[aria-label*="Full screen" i], [data-tooltip*="Full screen" i]'
    ];

    for (let i = panes.length - 1; i >= 0; i--) {
      const pane = panes[i];
      if (!pane || !pane.isConnected) continue;
      if (await checkOpenOrExpandedCompose(pane)) return true;

      // 1. Try explicit Maximize / Maximise / Expand / Restore / Pop-out buttons on the minimized bar
      for (const groupSel of expandGroups) {
        const expandBtn = Array.from(pane.querySelectorAll(groupSel)).find((el) => isComposeElementVisible(el));
        if (expandBtn) {
          DOM.simulateClick(expandBtn);
          await DOM.sleep(300);
          if (await checkOpenOrExpandedCompose(pane)) return true;
        }
      }

      // 2. Clicking the minimized Gmail title bar (.Hm / .Hp / .aYF / .hy / heading / .a3E) expands it
      const headerBar = Array.from(pane.querySelectorAll('.Hm, .Hp, .aYF, .hy, [role="heading"], .a3E'))
        .find((el) => isComposeElementVisible(el));
      if (headerBar) {
        DOM.simulateClick(headerBar);
        await DOM.sleep(350);
        if (await checkOpenOrExpandedCompose(pane)) return true;
      }

      // 3. Fallback: click the minimized bar root if visible
      if (isComposeElementVisible(pane)) {
        DOM.simulateClick(pane);
        await DOM.sleep(300);
        if (await checkOpenOrExpandedCompose(pane)) return true;
      }
    }

    return await checkOpenOrExpandedCompose();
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

  async function waitForVisibleToField(timeoutMs = 2500, scope = null) {
    const root = scope || document;
    return DOM.waitForElement(() => findVisibleToField(root) || findVisibleToField(document), timeoutMs, 120);
  }

  function getCurrentBaseFolderHash() {
    const raw = String(window.location.hash || '').trim();
    const base = raw.split('?')[0];
    if (base && /^#(inbox|sent|starred|snoozed|important|drafts|all|spam|trash|scheduled|category\/[^?]+|label\/[^?]+)$/i.test(base)) {
      return base;
    }
    return '#inbox';
  }

  async function ensureExistingComposeReady() {
    if (findVisibleToField(document)) return true;
    const openDialog = findAnyVisibleComposeDialog();
    if (openDialog) {
      await ensureToFieldExpanded(openDialog, 1200);
      return true;
    }
    if (await restoreMinimizedCompose()) return true;
    return false;
  }

  async function waitForComposeAfterTrigger(timeoutMs = 2500) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (findVisibleToField(document)) return true;

      const openDialog = findAnyVisibleComposeDialog();
      if (openDialog) {
        await ensureToFieldExpanded(openDialog, 1000);
        return true;
      }

      if (findMinimizedComposePanes().length > 0) {
        if (await restoreMinimizedCompose()) return true;
      }

      await DOM.sleep(100);
    }
    return await ensureExistingComposeReady();
  }

  async function _openGmailComposeInner() {
    // 1. Reuse any already open (visible To OR visible dialog with collapsed Recipients) or minimized pane
    if (await ensureExistingComposeReady()) return true;

    // 2. Drain stale compose panes only if >= 3 exist
    await drainExcessComposePanes();

    // 3. Direct native DOM click on Compose button (never blocked by fixed overlays, no CDP banner)
    let composeBtn = await DOM.waitForElement(COMPOSE_BTN_SELECTORS, 1500);
    if (composeBtn) {
      if (await ensureExistingComposeReady()) return true;
      DOM.simulateClick(composeBtn);
      if (await waitForComposeAfterTrigger(2500)) return true;
    }

    // 4. Fallback a) Expand collapsed left navigation drawer via hamburger menu
    if (await ensureExistingComposeReady()) return true;
    const menuBtn = document.querySelector(
      'button[aria-label*="Main menu" i], [aria-label*="Main menu" i][role="button"], div[aria-label*="Main menu" i]'
    );
    if (menuBtn) {
      DOM.simulateClick(menuBtn);
      await DOM.sleep(300);
      if (await ensureExistingComposeReady()) return true;
      composeBtn = await DOM.waitForElement(COMPOSE_BTN_SELECTORS, 2000);
      if (composeBtn) {
        if (await ensureExistingComposeReady()) return true;
        DOM.simulateClick(composeBtn);
        if (await waitForComposeAfterTrigger(2500)) return true;
      }
    }

    // 5. Fallback b) URL Hash navigation preserving current folder (e.g. #sent?compose=new)
    if (await ensureExistingComposeReady()) return true;
    try {
      const baseHash = getCurrentBaseFolderHash();
      const targetHash = `${baseHash}?compose=new`;
      if (window.location.hash.includes('compose')) {
        window.location.hash = baseHash;
        await DOM.sleep(220);
        if (await ensureExistingComposeReady()) return true;
      }
      window.location.hash = targetHash;
      if (await waitForComposeAfterTrigger(2500)) return true;

      if (baseHash !== '#inbox' && findMinimizedComposePanes().length === 0 && !findAnyVisibleComposeDialog()) {
        window.location.hash = '#inbox?compose=new';
        if (await waitForComposeAfterTrigger(2500)) return true;
      }
    } catch (_) { }

    // 6. Fallback c) Standard Gmail keyboard shortcut 'c'
    if (await ensureExistingComposeReady()) return true;
    DOM.simulateKeyPress('c');
    if (await waitForComposeAfterTrigger(2000)) return true;

    return false;
  }

  async function openGmailCompose() {
    if (composeOpeningInFlight) {
      return await composeOpeningInFlight;
    }
    composeOpeningInFlight = _openGmailComposeInner().finally(() => {
      composeOpeningInFlight = null;
    });
    return await composeOpeningInFlight;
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
    sendAttempted = true;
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

      const ensureExpandedIfMinimized = async (currentScope) => {
        const looksMinimized = currentScope && currentScope !== document && (
          currentScope.dataset?.composeMinimized === 'true' ||
          !findAnyVisibleComposeDialog()
        );
        if (looksMinimized && findMinimizedComposePanes().length > 0) {
          await restoreMinimizedCompose();
          return findActiveComposeDialog() || currentScope;
        }
        return currentScope;
      };

      let scope = findActiveComposeDialog() || document;
      const toField = findVisibleToField(scope)
        || await ensureToFieldExpanded(scope, 2500)
        || await waitForVisibleToField(6000, scope);
      if (!toField) throw new Error('Recipient To field not found');

      // Native DOM typing + Enter + blur (matching original srv.js, zero CDP infobar)
      await DOM.typeOrganic(toField, recipientEmail, { useCdp: false, fast: true });
      await DOM.sleep(100);
      DOM.pressEnter(toField);
      await DOM.sleep(150);

      const subjSelector = 'input[name="subjectbox"], input[aria-label*="Subject" i]';
      if (!Array.from(scope.querySelectorAll(subjSelector)).some(isComposeElementVisible)) {
        scope = await ensureExpandedIfMinimized(scope);
      }
      const subjField = Array.from(scope.querySelectorAll(subjSelector)).find(isComposeElementVisible)
        || scope.querySelector(subjSelector)
        || await DOM.waitForElement(subjSelector, 6000);
      if (!subjField) throw new Error('Subject input not found');
      await DOM.typeOrganic(subjField, resolved.subject, { useCdp: false, fast: true });

      const bodySelector = 'div.Am.Al.editable, div[aria-label*="Message Body" i][contenteditable="true"], div[role="textbox"][contenteditable="true"]';
      if (!Array.from(scope.querySelectorAll(bodySelector)).some(isComposeElementVisible)) {
        scope = await ensureExpandedIfMinimized(scope);
      }
      const bodyField = Array.from(scope.querySelectorAll(bodySelector)).find(isComposeElementVisible)
        || scope.querySelector(bodySelector)
        || await DOM.waitForElement(bodySelector, 6000);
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
      let sendBtn = Array.from(scope.querySelectorAll(sendSelector)).find((el) => DOM.isElementVisible(el));
      if (!sendBtn) {
        scope = await ensureExpandedIfMinimized(scope);
        sendBtn = Array.from(scope.querySelectorAll(sendSelector)).find((el) => DOM.isElementVisible(el))
          || await DOM.waitForElement(sendSelector, 6000);
      }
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
        width: clamp(132px, 28vw, 212px);
        max-height: calc(100vh - 12px);
        margin: 4px 4px 4px 4px;
        z-index: 20;
        overflow-y: auto;
      }
      #ns-relay-sidebar.ns-docked-floating {
        position: fixed;
        left: 8px;
        bottom: 8px;
        width: clamp(148px, 34vw, 218px);
        max-height: 82vh;
        z-index: 20;
        overflow-y: auto;
      }
      @media (max-width: 650px), (max-height: 480px) {
        #ns-relay-sidebar.ns-docked-inline,
        #ns-relay-sidebar.ns-docked-floating {
          width: clamp(118px, 28vw, 152px);
          max-height: calc(100vh - 8px);
          margin: 2px 3px 2px 3px;
          font-size: 10px;
          border-radius: 7px;
          z-index: 20;
        }
        #ns-relay-sidebar .ns-sb-head {
          padding: 4px 6px !important;
        }
        #ns-relay-sidebar .ns-sb-body {
          padding: 5px !important;
          gap: 3px !important;
        }
        #ns-relay-sidebar textarea {
          min-height: 30px !important;
          padding: 3px 4px !important;
          font-size: 9.5px !important;
        }
        #ns-relay-sidebar input {
          padding: 3px 4px !important;
          font-size: 9.5px !important;
        }
        #ns-relay-sidebar #ns-sidebar-status {
          max-width: 78px !important;
          font-size: 9px !important;
        }
        #ns-relay-sidebar #ns-sidebar-start {
          padding: 3px 8px !important;
          font-size: 9.5px !important;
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
    if (pendingAllocatedRecipients !== null) {
      const queued = pendingAllocatedRecipients;
      pendingAllocatedRecipients = null;
      applyAllocatedRecipients(queued);
    }
  }

  function applyAllocatedRecipients(recipients) {
    const list = Array.isArray(recipients)
      ? recipients.map((r) => String(r ?? '').trim()).filter(Boolean)
      : [];
    const recArea = document.getElementById('ns-sidebar-recipients');
    const statusLine = document.getElementById('ns-sidebar-status');
    if (!recArea) {
      pendingAllocatedRecipients = list;
      if (document.body) {
        mountRelaySidebar();
      }
      return list;
    }
    recArea.value = list.join('\n');
    recArea.dispatchEvent(new Event('input', { bubbles: true }));
    recArea.dispatchEvent(new Event('change', { bubbles: true }));
    if (statusLine) {
      statusLine.style.color = '#4ade80';
      statusLine.title = '';
      statusLine.textContent = `Allocated ${list.length} rec`;
    }
    pendingAllocatedRecipients = null;
    return list;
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
      if (sendAttempted) return;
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
    if (folders.inbox === 0 && folders.draft === 0) {
      startLazyFolderCountRetry(folders);
    }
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
      emitFolderCounts(f);
      sendResponse({ ok: true, ...f });
      return true;
    }
    if (msg.action === 'ALLOCATE_TAB_DATA') {
      const list = applyAllocatedRecipients(msg.recipients || []);
      sendResponse({ ok: true, count: list.length });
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
