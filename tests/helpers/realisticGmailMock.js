'use strict';

/**
 * Reusable realistic 2026 Gmail HTML/JS simulator for Playwright E2E tests.
 * Reproduces:
 * - Modern 2026 left navigation rail (.aeN.nH.oy8Mbf[role="navigation"], without legacy .nn)
 * - Unrelated search combobox (input[name="q"][role="combobox"]) to catch sloppy To selectors
 * - Responsive auto-minimizing Compose drawer when available width (viewport - sidebar) is cramped
 * - Collapsed PeopleKit Recipients row where <input peoplekit-id class="agP aFw"> stays display:none (0x0)
 *   until the Recipients row is clicked or focused
 * - Stateful #inbox?compose=new / #sent?compose=new hashchange router that spawns a NEW .AD dialog
 *   on every redundant trigger (Compose btn, ?compose=new hash, or 'c' key), tracks
 *   window.__composeCreatedCount, and increments/decrements Drafts count
 * - Lazy-rendered .bsU Inbox/Draft badges appearing ~1.0-1.2s after initial load
 */
function buildRealisticGmailHtml(options = {}) {
  const {
    email = 'sender@gmail.com',
    folderTitle = 'Inbox',
    baseInbox = 877,
    baseDrafts = 5,
    baseSent = 42,
    baseSpam = 1,
    lazyBadgeDelayMs = 1100,
    lazyBadgeMode = 'bsU', // 'bsU' | 'ariaOnly' | 'staggered'
    autoMinimizeThreshold = 420,
    autoMinimizeDelayMs = 40,
    collapseRecipients = true,
    hideComposeButton = false,
    useHamburgerMenu = false,
    initialComposeOpen = false,
    zoom = 1,
    recipientExpandDelayMs = 0,
    strictPeopleKit = false,
    includeDecoyInputs = false,
    toggleHeaderMinimizes = false,
    expandDelayMs = 0
  } = options;

  const config = {
    email,
    folderTitle,
    baseInbox,
    baseDrafts,
    baseSent,
    baseSpam,
    lazyBadgeDelayMs,
    lazyBadgeMode,
    autoMinimizeThreshold,
    autoMinimizeDelayMs,
    collapseRecipients,
    hideComposeButton,
    useHamburgerMenu,
    initialComposeOpen,
    zoom,
    recipientExpandDelayMs,
    strictPeopleKit,
    includeDecoyInputs,
    toggleHeaderMinimizes,
    expandDelayMs
  };

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${folderTitle} - ${email} - Gmail</title>
  <style>
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      font-family: system-ui, -apple-system, sans-serif;
      background: #f6f8fc;
      color: #202124;
    }
    .gm-app {
      display: flex;
      flex-direction: column;
      height: 100%;
    }
    .gm-topbar {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 8px;
      background: #f6f8fc;
      border-bottom: 1px solid #e0e3eb;
      height: 40px;
      flex-shrink: 0;
    }
    .gm-search {
      flex: 1;
      min-width: 80px;
      padding: 5px 8px;
      border: 1px solid #dadce0;
      border-radius: 16px;
      font-size: 12px;
      background: #eaf1fb;
    }
    .gm-account {
      font-size: 11px;
      color: #444746;
      white-space: nowrap;
      text-decoration: none;
    }
    .gm-shell {
      display: flex;
      flex: 1;
      min-height: 0;
      position: relative;
    }
    /* Real 2026 Gmail dropped legacy .nn class */
    .aeN.nH.oy8Mbf {
      width: 112px;
      flex: 0 0 112px;
      background: #f6f8fc;
      padding: 6px;
      border-right: 1px solid #e0e3eb;
      overflow-y: auto;
    }
    .T-I.T-I-KE.L3 {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      padding: 8px 10px;
      margin-bottom: 8px;
      background: #c2e7ff;
      color: #001d35;
      border-radius: 12px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      user-select: none;
    }
    .gm-nav-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 4px 6px;
      border-radius: 8px;
      font-size: 11px;
      margin-bottom: 2px;
    }
    .gm-nav-item a {
      color: #202124;
      text-decoration: none;
    }
    .bsU {
      font-size: 10px;
      font-weight: 700;
      color: #444746;
    }
    .gm-main {
      flex: 1;
      min-width: 0;
      padding: 8px;
      background: #ffffff;
      overflow-y: auto;
    }
    .gm-folder-heading {
      font-size: 13px;
      font-weight: 600;
      margin-bottom: 6px;
    }
    .gm-dock {
      position: fixed;
      right: 8px;
      bottom: 0;
      display: flex;
      align-items: flex-end;
      gap: 6px;
      z-index: 100;
      pointer-events: none;
    }
    .AD {
      width: 310px;
      max-width: calc(100vw - 16px);
      background: #ffffff;
      border: 1px solid #dadce0;
      border-bottom: none;
      border-radius: 8px 8px 0 0;
      box-shadow: 0 8px 24px rgba(0,0,0,0.22);
      z-index: 100;
      pointer-events: auto;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .AD[data-compose-minimized="true"] {
      width: 190px;
    }
    .Hm {
      display: flex;
      align-items: center;
      justify-content: space-between;
      height: 30px;
      padding: 0 8px;
      background: #f2f6fc;
      border-bottom: 1px solid #dadce0;
      cursor: pointer;
      user-select: none;
      font-size: 12px;
      font-weight: 600;
    }
    .Hm-actions {
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .Hl, .Hq, .Ha {
      background: transparent;
      border: none;
      cursor: pointer;
      font-size: 12px;
      line-height: 1;
      padding: 2px 4px;
      color: #444746;
    }
    .compose-body {
      display: flex;
      flex-direction: column;
      padding: 6px 8px;
      gap: 6px;
    }
    .aoD.hl {
      border-bottom: 1px solid #eceff1;
      padding: 4px 2px;
      min-height: 26px;
      cursor: text;
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .oL.aDm {
      font-size: 11px;
      color: #5f6368;
      cursor: text;
      flex: 1;
    }
    input.agP.aFw {
      border: none;
      outline: none;
      font-size: 12px;
      width: 100%;
      height: 22px;
    }
    input[name="subjectbox"] {
      border: none;
      border-bottom: 1px solid #eceff1;
      outline: none;
      font-size: 12px;
      padding: 4px 2px;
      width: 100%;
    }
    .Am.Al.editable {
      min-height: 70px;
      max-height: 140px;
      overflow-y: auto;
      outline: none;
      font-size: 12px;
      padding: 4px 2px;
    }
    .compose-footer {
      display: flex;
      justify-content: flex-start;
      padding-top: 4px;
    }
    .aoO {
      background: #0b57d0;
      color: #ffffff;
      border: none;
      border-radius: 16px;
      padding: 6px 16px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      user-select: none;
    }
  </style>
</head>
<body>
  <div class="gm-app">
    <div class="gm-topbar">
      <button type="button" id="mainMenuBtn" aria-label="Main menu">☰</button>
      <input class="gm-search" name="q" type="text" role="combobox" aria-label="Search mail" placeholder="Search mail" />
      <a class="gm-account" href="#account" aria-label="Google Account: Test Sender (${email})">${email}</a>
    </div>
    <div class="gm-shell">
      <div class="aeN nH oy8Mbf" role="navigation" id="leftRail">
        <div id="composeSlot"></div>
        <div class="gm-nav-item aim" id="navInbox">
          <a href="#inbox" aria-label="Inbox">Inbox</a>
        </div>
        <div class="gm-nav-item aim" id="navSent">
          <a href="#sent" aria-label="Sent">Sent</a>
        </div>
        <div class="gm-nav-item aim" id="navDrafts">
          <a href="#drafts" aria-label="Drafts">Drafts</a>
        </div>
        <div class="gm-nav-item aim" id="navSpam">
          <a href="#spam" aria-label="Spam">Spam</a>
        </div>
      </div>
      <div class="gm-main" role="main">
        <div class="gm-folder-heading" id="mainFolderLabel">${folderTitle}</div>
        <div id="mailRows">
          <div style="font-size:11px;color:#5f6368;">No messages selected</div>
        </div>
      </div>
    </div>
    <div class="gm-dock" id="composeDock"></div>
  </div>

  <script>
    (function () {
      const CFG = ${JSON.stringify(config)};
      if (CFG.zoom && CFG.zoom !== 1) {
        document.documentElement.style.zoom = String(CFG.zoom);
      }

      window.__composeCreatedCount = 0;
      window.__baseDraftsCount = CFG.baseDrafts;
      window.__activeDraftsCount = 0;
      window.__currentDraftsCount = CFG.baseDrafts;
      window.__sentMessages = [];
      window.__noRecipientErrors = 0;
      window.__hashHistory = [window.location.hash];
      window.__composeSpawnLog = [];
      window.__badgesRendered = false;
      window.__getActiveComposeDialogsCount = function () {
        return document.querySelectorAll('#composeDock .AD').length;
      };

      let inboxBadgeEl = null;
      let draftsBadgeEl = null;
      let sentBadgeEl = null;
      let spamBadgeEl = null;
      let navExpanded = !CFG.useHamburgerMenu;

      function syncDraftBadge() {
        window.__currentDraftsCount = window.__baseDraftsCount + window.__activeDraftsCount;
        if (draftsBadgeEl) {
          draftsBadgeEl.textContent = String(window.__currentDraftsCount);
        }
        const draftsLink = document.querySelector('#navDrafts a');
        if (draftsLink && window.__badgesRendered) {
          draftsLink.setAttribute('aria-label', 'Drafts ' + window.__currentDraftsCount);
        }
      }

      function mountComposeButton() {
        const slot = document.getElementById('composeSlot');
        slot.textContent = '';
        if (CFG.hideComposeButton) return;
        if (CFG.useHamburgerMenu && !navExpanded) return;
        const btn = document.createElement('div');
        btn.className = 'T-I T-I-KE L3';
        btn.setAttribute('gh', 'cm');
        btn.setAttribute('role', 'button');
        btn.textContent = 'Compose';
        btn.addEventListener('click', function () {
          spawnComposeDialog('compose-button');
        });
        slot.appendChild(btn);
      }

      mountComposeButton();

      document.getElementById('mainMenuBtn').addEventListener('click', function () {
        navExpanded = true;
        document.getElementById('leftRail').style.display = 'block';
        mountComposeButton();
      });

      if (CFG.useHamburgerMenu) {
        document.getElementById('leftRail').style.display = 'none';
      }

      function renderBadge(containerId, count, ariaText, mode) {
        const container = document.getElementById(containerId);
        const link = container.querySelector('a');
        if (mode === 'ariaOnly') {
          link.setAttribute('aria-label', ariaText);
          return null;
        }
        const b = document.createElement('div');
        b.className = 'bsU';
        b.textContent = String(count);
        container.appendChild(b);
        link.setAttribute('aria-label', ariaText);
        return b;
      }

      // Lazy-rendered .bsU badges simulating real Gmail boot timing
      setTimeout(function () {
        if (CFG.lazyBadgeMode === 'staggered') {
          inboxBadgeEl = renderBadge('navInbox', CFG.baseInbox, 'Inbox ' + CFG.baseInbox + ' unread', 'bsU');
          setTimeout(function () {
            window.__badgesRendered = true;
            draftsBadgeEl = renderBadge('navDrafts', window.__currentDraftsCount, 'Drafts ' + window.__currentDraftsCount, 'bsU');
            sentBadgeEl = renderBadge('navSent', CFG.baseSent, 'Sent ' + CFG.baseSent, 'bsU');
            spamBadgeEl = renderBadge('navSpam', CFG.baseSpam, 'Spam ' + CFG.baseSpam, 'bsU');
            syncDraftBadge();
          }, 260);
          return;
        }
        window.__badgesRendered = true;
        inboxBadgeEl = renderBadge('navInbox', CFG.baseInbox, 'Inbox ' + CFG.baseInbox + ' unread', CFG.lazyBadgeMode);
        draftsBadgeEl = renderBadge('navDrafts', window.__currentDraftsCount, 'Drafts ' + window.__currentDraftsCount, CFG.lazyBadgeMode);
        sentBadgeEl = renderBadge('navSent', CFG.baseSent, 'Sent ' + CFG.baseSent, CFG.lazyBadgeMode);
        spamBadgeEl = renderBadge('navSpam', CFG.baseSpam, 'Spam ' + CFG.baseSpam, CFG.lazyBadgeMode);
        syncDraftBadge();
      }, CFG.lazyBadgeDelayMs);

      function getAvailableWidth() {
        const sb = document.getElementById('ns-relay-sidebar');
        const sbWidth = sb ? sb.getBoundingClientRect().width : 0;
        const rail = document.getElementById('leftRail');
        const railWidth = rail && rail.offsetParent !== null ? rail.getBoundingClientRect().width : 0;
        return window.innerWidth - sbWidth;
      }

      function spawnComposeDialog(reason) {
        window.__composeCreatedCount += 1;
        window.__activeDraftsCount += 1;
        const composeId = window.__composeCreatedCount;
        window.__composeSpawnLog.push({ composeId, reason, hash: window.location.hash, ts: Date.now() });
        syncDraftBadge();

        const dock = document.getElementById('composeDock');
        const pane = document.createElement('div');
        pane.className = 'AD';
        pane.setAttribute('role', 'dialog');
        pane.setAttribute('aria-label', 'New Message');
        pane.dataset.composeId = String(composeId);
        pane.dataset.composeMinimized = 'false';

        let userExpanded = false;

        const header = document.createElement('div');
        header.className = 'Hm';
        const title = document.createElement('span');
        title.className = 'aYF';
        title.textContent = 'New Message';

        const actions = document.createElement('div');
        actions.className = 'Hm-actions';

        const minMaxBtn = document.createElement('button');
        minMaxBtn.type = 'button';
        minMaxBtn.className = 'Hl';
        minMaxBtn.setAttribute('aria-label', 'Minimize');
        minMaxBtn.textContent = '—';

        const popoutBtn = document.createElement('button');
        popoutBtn.type = 'button';
        popoutBtn.className = 'Hq';
        popoutBtn.setAttribute('aria-label', 'Full screen');
        popoutBtn.textContent = '↗';

        const closeBtn = document.createElement('img');
        closeBtn.className = 'Ha';
        closeBtn.setAttribute('aria-label', 'Save & close');
        closeBtn.setAttribute('alt', '×');
        closeBtn.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
        closeBtn.style.width = '12px';
        closeBtn.style.height = '12px';

        actions.append(minMaxBtn, popoutBtn, closeBtn);
        header.append(title, actions);

        const body = document.createElement('div');
        body.className = 'compose-body';

        // Optional decoy inputs placed BEFORE To row to catch overbroad selectors (Cc/Bcc/photo/From)
        let ccDecoyInput = null;
        let photoDecoyInput = null;
        let fromDecoyInput = null;
        if (CFG.includeDecoyInputs) {
          const ccWrap = document.createElement('div');
          ccWrap.setAttribute('name', 'cc');
          ccDecoyInput = document.createElement('input');
          ccDecoyInput.setAttribute('peoplekit-id', 'pk-cc-' + composeId);
          ccDecoyInput.className = 'agP aFw';
          ccDecoyInput.type = 'text';
          ccDecoyInput.setAttribute('role', 'combobox');
          ccDecoyInput.setAttribute('aria-label', 'Cc recipients');
          ccWrap.appendChild(ccDecoyInput);

          photoDecoyInput = document.createElement('input');
          photoDecoyInput.type = 'text';
          photoDecoyInput.setAttribute('aria-label', 'Insert photo URL');

          fromDecoyInput = document.createElement('input');
          fromDecoyInput.type = 'text';
          fromDecoyInput.setAttribute('role', 'combobox');
          fromDecoyInput.setAttribute('aria-label', 'From alias');

          body.append(ccWrap, photoDecoyInput, fromDecoyInput);
        }

        // Collapsed PeopleKit Recipients row
        const recipientsRow = document.createElement('div');
        recipientsRow.className = 'aoD hl';
        recipientsRow.setAttribute('name', 'to');
        recipientsRow.setAttribute('aria-label', 'Recipients');

        const chipContainer = document.createElement('div');
        chipContainer.className = 'peoplekit-chips';
        chipContainer.style.display = 'flex';
        chipContainer.style.flexWrap = 'wrap';
        chipContainer.style.gap = '4px';

        const hiddenToInput = document.createElement('input');
        hiddenToInput.type = 'hidden';
        hiddenToInput.name = 'to';
        hiddenToInput.value = '';

        const recipientsPlaceholder = document.createElement('div');
        recipientsPlaceholder.className = 'oL aDm';
        recipientsPlaceholder.textContent = 'Recipients';

        const toInput = document.createElement('input');
        toInput.setAttribute('peoplekit-id', 'pk-' + composeId);
        toInput.className = 'agP aFw';
        toInput.type = 'text';
        toInput.setAttribute('role', 'combobox');
        toInput.setAttribute('aria-label', 'To recipients');

        const committedRecipients = [];
        let lastInputEventWasTrustedLike = !CFG.strictPeopleKit;

        function commitRecipientChip() {
          const val = String(toInput.value || '').trim();
          if (!val || !val.includes('@')) return false;
          if (CFG.strictPeopleKit && !lastInputEventWasTrustedLike) {
            toInput.value = '';
            return false;
          }
          if (!committedRecipients.includes(val)) {
            committedRecipients.push(val);
            const chip = document.createElement('span');
            chip.className = 'vR';
            chip.setAttribute('data-hovercard-id', val);
            chip.setAttribute('email', val);
            chip.textContent = val;
            chipContainer.appendChild(chip);
          }
          hiddenToInput.value = committedRecipients.join(', ');
          toInput.value = '';
          return true;
        }

        if (CFG.strictPeopleKit) {
          toInput.addEventListener('input', function (e) {
            // Accept InputEvent (insertText / insertFromPaste) or execCommand('insertText')
            if (e instanceof InputEvent || (e && typeof e.inputType === 'string' && e.inputType.length > 0)) {
              lastInputEventWasTrustedLike = true;
            }
          });
          toInput.addEventListener('paste', function (e) {
            const txt = e.clipboardData && e.clipboardData.getData('text/plain');
            if (txt) {
              lastInputEventWasTrustedLike = true;
              toInput.value = txt;
            }
          });
          toInput.addEventListener('change', function () {
            // Premature change on partial text without '@' wipes raw buffer like strict PeopleKit
            const cur = String(toInput.value || '').trim();
            if (cur && !cur.includes('@')) {
              toInput.value = '';
              lastInputEventWasTrustedLike = false;
            }
          });
          toInput.addEventListener('keydown', function (e) {
            if (e.key === 'Enter' || e.key === 'Tab') {
              commitRecipientChip();
            }
          });
          toInput.addEventListener('blur', function () {
            commitRecipientChip();
          });
        }

        if (CFG.collapseRecipients) {
          toInput.style.display = 'none';
          toInput.style.width = '0px';
          toInput.style.height = '0px';
        } else {
          recipientsPlaceholder.style.display = 'none';
        }

        function expandRecipients() {
          const doExpand = function () {
            recipientsPlaceholder.style.display = 'none';
            toInput.style.display = 'block';
            toInput.style.width = '100%';
            toInput.style.height = '22px';
            toInput.focus();
          };
          if (CFG.recipientExpandDelayMs > 0) {
            setTimeout(doExpand, CFG.recipientExpandDelayMs);
          } else {
            doExpand();
          }
        }

        recipientsRow.addEventListener('click', expandRecipients);
        recipientsRow.addEventListener('focus', expandRecipients);
        recipientsPlaceholder.addEventListener('click', expandRecipients);

        recipientsRow.append(chipContainer, hiddenToInput, recipientsPlaceholder, toInput);

        const subjInput = document.createElement('input');
        subjInput.name = 'subjectbox';
        subjInput.type = 'text';
        subjInput.placeholder = 'Subject';
        subjInput.setAttribute('aria-label', 'Subject');

        const bodyEditor = document.createElement('div');
        bodyEditor.className = 'Am Al editable';
        bodyEditor.setAttribute('aria-label', 'Message Body');
        bodyEditor.setAttribute('role', 'textbox');
        bodyEditor.setAttribute('contenteditable', 'true');

        const footer = document.createElement('div');
        footer.className = 'compose-footer';
        const sendBtn = document.createElement('div');
        sendBtn.setAttribute('role', 'button');
        sendBtn.className = 'T-I J-J5-Ji aoO v7 T-I-atl L3';
        sendBtn.setAttribute('aria-label', 'Send');
        sendBtn.setAttribute('data-tooltip', 'Send');
        sendBtn.textContent = 'Send';
        footer.appendChild(sendBtn);

        body.append(recipientsRow, subjInput, bodyEditor, footer);
        pane.append(header, body);
        dock.appendChild(pane);

        function setMinimized(next) {
          pane.dataset.composeMinimized = next ? 'true' : 'false';
          body.style.display = next ? 'none' : 'flex';
          minMaxBtn.setAttribute('aria-label', next ? 'Maximize' : 'Minimize');
          minMaxBtn.textContent = next ? '□' : '—';
        }

        function toggleMinimizedWithOptionalDelay() {
          const currentlyMin = pane.dataset.composeMinimized === 'true';
          if (currentlyMin) {
            userExpanded = true;
            if (CFG.expandDelayMs > 0) {
              setTimeout(() => setMinimized(false), CFG.expandDelayMs);
            } else {
              setMinimized(false);
            }
          } else {
            setMinimized(true);
          }
        }

        minMaxBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          toggleMinimizedWithOptionalDelay();
        });

        popoutBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          userExpanded = true;
          if (CFG.expandDelayMs > 0 && pane.dataset.composeMinimized === 'true') {
            setTimeout(() => setMinimized(false), CFG.expandDelayMs);
          } else {
            setMinimized(false);
          }
        });

        header.addEventListener('click', function () {
          if (pane.dataset.composeMinimized === 'true') {
            toggleMinimizedWithOptionalDelay();
          } else if (CFG.toggleHeaderMinimizes) {
            setMinimized(true);
          }
        });

        closeBtn.addEventListener('click', function (e) {
          e.stopPropagation();
          pane.remove();
          window.__activeDraftsCount = Math.max(0, window.__activeDraftsCount - 1);
          syncDraftBadge();
        });

        sendBtn.addEventListener('click', function () {
          const sb = document.getElementById('ns-relay-sidebar');
          const sbStyle = sb ? window.getComputedStyle(sb) : null;
          const paneStyle = window.getComputedStyle(pane);
          if (CFG.strictPeopleKit && committedRecipients.length === 0) {
            window.__noRecipientErrors += 1;
            const alertDlg = document.createElement('div');
            alertDlg.setAttribute('role', 'alertdialog');
            alertDlg.style.cssText = 'position:fixed;left:40px;top:40px;background:#fff;border:1px solid #d93025;padding:12px;z-index:9999;';
            alertDlg.textContent = 'Error: Please specify at least one recipient.';
            document.body.appendChild(alertDlg);
            return;
          }
          const finalTo = committedRecipients.length > 0 ? committedRecipients.join(', ') : toInput.value;
          window.__sentMessages.push({
            composeId,
            to: finalTo,
            committedChips: committedRecipients.slice(),
            ccDecoy: ccDecoyInput ? ccDecoyInput.value : '',
            photoDecoy: photoDecoyInput ? photoDecoyInput.value : '',
            fromDecoy: fromDecoyInput ? fromDecoyInput.value : '',
            subject: subjInput.value,
            body: bodyEditor.innerHTML,
            hashAtSend: window.location.hash,
            folderAtSend: (window.location.hash || '#inbox').split('?')[0],
            composeCountAtSend: window.__composeCreatedCount,
            activeDialogsAtSend: document.querySelectorAll('#composeDock .AD').length,
            draftsAtSend: window.__currentDraftsCount,
            sidebarZIndex: sbStyle ? Number(sbStyle.zIndex) || 0 : 0,
            composeZIndex: Number(paneStyle.zIndex) || 0
          });
          pane.remove();
          window.__activeDraftsCount = Math.max(0, window.__activeDraftsCount - 1);
          syncDraftBadge();
        });

        // Responsive auto-minimize when sidebar + viewport leave cramped width
        function maybeAutoMinimize() {
          if (userExpanded || !pane.isConnected) return;
          if (getAvailableWidth() < CFG.autoMinimizeThreshold) {
            setMinimized(true);
          }
        }
        if (CFG.autoMinimizeDelayMs > 0) {
          setTimeout(maybeAutoMinimize, CFG.autoMinimizeDelayMs);
        } else {
          maybeAutoMinimize();
        }
      }

      // Real hashchange router: spawns a NEW compose dialog on EVERY ?compose=new navigation
      function updateFolderLabel() {
        const base = (window.location.hash || '#inbox').split('?')[0].toLowerCase();
        const label = document.getElementById('mainFolderLabel');
        if (base === '#sent') label.textContent = 'Sent Mail';
        else if (base === '#drafts') label.textContent = 'Drafts';
        else if (base === '#spam') label.textContent = 'Spam';
        else label.textContent = 'Inbox';
      }

      window.addEventListener('hashchange', function () {
        window.__hashHistory.push(window.location.hash);
        updateFolderLabel();
        if (/compose=new/i.test(window.location.hash)) {
          spawnComposeDialog('hashchange:' + window.location.hash);
        }
      });

      // Standard Gmail 'c' shortcut spawns a NEW compose dialog every time
      window.addEventListener('keydown', function (e) {
        if (e.key !== 'c' && e.key !== 'C') return;
        const t = e.target;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
        spawnComposeDialog('shortcut:c');
      });

      updateFolderLabel();
      if (CFG.initialComposeOpen || /compose=new/i.test(window.location.hash)) {
        spawnComposeDialog('initial');
      }
    })();
  </script>
</body>
</html>`;
}

module.exports = { buildRealisticGmailHtml };
