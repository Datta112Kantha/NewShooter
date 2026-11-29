(function () {
  'use strict';

  const DOM = window.NewShooterDOM;

  function triggerClick(el) {
    if (!el) return;
    try {
      if (typeof el.onclick === 'function') {
        el.onclick.call(el, new MouseEvent('click', { bubbles: true, cancelable: true }));
      }
    } catch (_) {}
    try {
      el.click();
    } catch (_) {}
  }

  async function autoShareAndGetLink() {
    const shareBtn = document.querySelector('button[aria-label*="Share" i], [data-tooltip*="Share" i], [role="button"][aria-label*="Share" i]');
    if (shareBtn) {
      triggerClick(shareBtn);
      await DOM.sleep(300);
    }

    // Switch Restricted -> Anyone with the link if role option menu is present
    const accessTriggers = document.querySelectorAll('button, [role="button"], [role="combobox"], [role="menuitem"]');
    for (const el of accessTriggers) {
      const txt = (el.innerText || el.getAttribute('aria-label') || '').toLowerCase();
      if (txt.includes('restricted') || txt.includes('change to anyone')) {
        triggerClick(el);
        await DOM.sleep(300);
        const anyoneOpt = [...document.querySelectorAll('[role="menuitem"], [role="option"], li, button')]
          .find((cand) => (cand.innerText || '').toLowerCase().includes('anyone with the link'));
        if (anyoneOpt) {
          triggerClick(anyoneOpt);
          await DOM.sleep(300);
        }
        break;
      }
    }

    const copyBtn = [...document.querySelectorAll('button, [role="button"]')]
      .find((el) => (el.innerText || '').toLowerCase().includes('copy link'));
    if (copyBtn) {
      triggerClick(copyBtn);
      await DOM.sleep(200);
    }

    const linkInput = document.querySelector('input[readonly][value*="drive.google.com"], input[type="url"], input[value*="https://drive.google.com"]')
      || [...document.querySelectorAll('input')].find((el) => /drive\.google\.com/i.test(el.value || ''));
    const url = linkInput?.value || window.location.href;

    const doneBtn = [...document.querySelectorAll('button, [role="button"]')]
      .find((el) => (el.innerText || '').trim().toLowerCase() === 'done');
    if (doneBtn) {
      triggerClick(doneBtn);
    }

    return { ok: Boolean(url), url };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.action === 'DRIVE_GET_SHARE_LINK' || msg.action === 'DRIVE_AUTO_SHARE') {
      autoShareAndGetLink().then((res) => sendResponse(res));
      return true;
    }
    return false;
  });
})();
