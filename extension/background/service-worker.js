/**
 * ============================================================================
 * ARCHITECTURAL COMPARISON & LESSONS LEARNED FROM relay-extension-original:
 * ============================================================================
 * 1. Background Service Worker Responsibilities:
 *    - Original (relay-extension-original/script/background.js):
 *      * Window arrangement (reOrderTabs, opencontainertabs) staggering windows with
 *        proportional sizing. Window reorganization was strictly performed during tab
 *        setup, NEVER during mail dispatch or shooting.
 *      * Native Messaging host (connectNative("bin4ry_pdf_bridge")) for local PDF generation.
 *      * Tab zoom bridge (setTabZoom) using chrome.tabs.setZoom API rather than mutating
 *        DOM document.body.style.zoom.
 *    - NewShooter (extension/background/service-worker.js):
 *      * Centralized WebSocket bridge connecting to Node controller (wsHub.js).
 *      * Routes EXECUTE_DISPATCH commands directly to target mail tabs.
 *      * Ensures mail windows are restored from minimized state before dispatching.
 *      * Maintains window tiling with a strict minimum tile width of 480px (REORDER_TABS)
 *        to prevent webmail SPAs from collapsing into unusable micro-layouts.
 *      * Proxy management via chrome.webRequest.onAuthRequired and Chrome DevTools Protocol
 *        (CDP) integration for organic keystrokes.
 * ============================================================================
 */

importScripts('../lib/server-config.js', '../lib/totp.js', '../lib/verification.js', '../lib/automation-settings.js', '../lib/window-layout.js');

const SERVER_CFG = self.BIN4RY_SERVER_CONFIG || {};
const DEFAULT_WS_URL = SERVER_CFG.wsUrl || 'ws://127.0.0.1:8080';
const DEFAULT_HTTP_URL = SERVER_CFG.httpUrl || DEFAULT_WS_URL.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
const IS_BAKED_HOSTED = Boolean(
  SERVER_CFG.baked ||
  (DEFAULT_WS_URL && !/^wss?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(DEFAULT_WS_URL))
);
const DEFAULT_STAGGER_ZOOM = 0.7;

let ws = null;
let currentWsUrl = '';
let wsReconnectTimer = null;
let wsReconnectAttempts = 0;
let cachedClientId = '';
let tabsSyncTimer = null;
let lastMovedMailWindowId = null;
let lastReorderAnchor = null;
let lastLogoutAt = 0;
let programmaticCreateInFlight = 0;
const programmaticMoveUntil = new Map();
const PROGRAMMATIC_MOVE_SUPPRESS_MS = 900;
let verificationPool = new self.Verification();

function markProgrammaticWindowMove(windowId, durationMs = PROGRAMMATIC_MOVE_SUPPRESS_MS) {
  const numericId = Number(windowId);
  if (!Number.isInteger(numericId) || numericId <= 0) return;
  programmaticMoveUntil.set(numericId, Date.now() + durationMs);
}

function isProgrammaticWindowMove(windowId) {
  const numericId = Number(windowId);
  if (!Number.isInteger(numericId) || numericId <= 0) return false;
  const until = programmaticMoveUntil.get(numericId) || 0;
  if (until <= 0) return false;
  if (Date.now() < until) return true;
  programmaticMoveUntil.delete(numericId);
  return false;
}
let activeProxyAuth = null;
let initPromise = null;
const authRetryCounts = new Map();
const pendingQueueTimers = new Set();
const pendingWsRequests = new Map();
const wsOpenWaiters = [];
const scheduledZoomTabs = new Set();
const cdpDetachTimers = new Map();

async function getOrCreateClientId() {
  if (cachedClientId) return cachedClientId;
  try {
    const stored = await chrome.storage.local.get(['relayClientId']);
    if (stored && stored.relayClientId) {
      cachedClientId = String(stored.relayClientId);
      return cachedClientId;
    }
  } catch { }
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  cachedClientId = `prof_${hex}`;
  try {
    await chrome.storage.local.set({ relayClientId: cachedClientId });
  } catch { }
  return cachedClientId;
}

function broadcastPopupEvent(payload) {
  try {
    const p = chrome.runtime.sendMessage(payload);
    if (p && typeof p.catch === 'function') p.catch(() => { });
  } catch { }
}

function scheduleTabsSync(delayMs = 450) {
  clearTimeout(tabsSyncTimer);
  tabsSyncTimer = setTimeout(async () => {
    tabsSyncTimer = null;
    broadcastPopupEvent({ action: 'TABS_CHANGED', ts: Date.now() });
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        const [tabs, clientId] = await Promise.all([
          queryMailAndLoginTabs(),
          getOrCreateClientId()
        ]);
        await sendWs({
          type: 'PONG_TABS',
          clientId,
          tabs,
          total: tabs.length,
          timestamp: Date.now()
        });
      } catch { }
    }
  }, delayMs);
}

function scheduleInitialTabZoom(tabId, zoomFactor = DEFAULT_STAGGER_ZOOM, { waitForNonBootstrap = false } = {}) {
  const numericTabId = Number(tabId);
  const factor = Number(zoomFactor);
  if (!Number.isInteger(numericTabId) || numericTabId <= 0) return;
  if (!Number.isFinite(factor) || factor < 0.25 || factor > 3) return;
  if (scheduledZoomTabs.has(numericTabId)) return;

  scheduledZoomTabs.add(numericTabId);

  const applyZoom = () => {
    try {
      Promise.resolve(chrome.tabs?.setZoomSettings?.(numericTabId, { scope: 'per-tab' }))
        .catch(() => { })
        .then(() => Promise.resolve(chrome.tabs?.setZoom?.(numericTabId, factor)).catch(() => { }));
    } catch { }
  };

  if (!waitForNonBootstrap) {
    applyZoom();
  }

  let cleaned = false;
  let timeoutId = null;

  const onCompleted = (details) => {
    if (details.tabId !== numericTabId || details.frameId !== 0) return;
    if (waitForNonBootstrap && String(details.url || '').includes('/rpa-bootstrap')) return;
    applyZoom();
    cleanup();
  };

  const onRemoved = (removedTabId) => {
    if (removedTabId === numericTabId) cleanup();
  };

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (timeoutId) clearTimeout(timeoutId);
    chrome.webNavigation?.onCompleted?.removeListener(onCompleted);
    chrome.tabs?.onRemoved?.removeListener(onRemoved);
    scheduledZoomTabs.delete(numericTabId);
  };

  chrome.webNavigation?.onCompleted?.addListener(onCompleted);
  chrome.tabs?.onRemoved?.addListener(onRemoved);
  timeoutId = setTimeout(cleanup, 25000);
}

function parseStandaloneProxy(raw) {
  let trimmed = String(raw || '').trim().replace(/^proxy[:=]/i, '');
  if (!trimmed || /^(direct|none|null|off)$/i.test(trimmed)) return null;
  if (/^[a-z0-9+.-]+:\/\//i.test(trimmed)) {
    const u = new URL(trimmed);
    const proto = u.protocol.replace(/:$/, '').toLowerCase();
    const scheme = proto.replace(/h$/, '').replace(/a$/, '');
    if (!['http', 'https', 'socks4', 'socks5'].includes(scheme)) {
      throw new Error(`Unsupported standalone proxy protocol: ${proto}`);
    }
    const port = Number(u.port || (scheme.startsWith('socks') ? 1080 : (scheme === 'https' ? 443 : 8080)));
    if (!u.hostname || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Invalid proxy host or port');
    }
    return {
      protocol: proto,
      scheme,
      host: u.hostname.replace(/^\[|\]$/g, ''),
      port,
      username: decodeURIComponent(u.username || ''),
      password: decodeURIComponent(u.password || '')
    };
  }
  if (trimmed.includes('|')) {
    const parts = trimmed.split('|').map((s) => s.trim());
    const port = Number(parts[1] || 8080);
    if (!parts[0] || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Invalid proxy host or port');
    }
    return { protocol: 'http', scheme: 'http', host: parts[0], port, username: parts[2] || '', password: parts.slice(3).join('|') };
  }
  if (trimmed.startsWith('[')) {
    const m = trimmed.match(/^\[([^\]]+)\]:(\d+)(?::([^:]*):(.*))?$/);
    if (!m) throw new Error('Invalid bracketed proxy format');
    return { protocol: 'http', scheme: 'http', host: m[1], port: Number(m[2]), username: m[3] || '', password: m[4] || '' };
  }
  const atIdx = trimmed.lastIndexOf('@');
  if (atIdx !== -1) {
    const authPart = trimmed.slice(0, atIdx);
    const addrPart = trimmed.slice(atIdx + 1);
    const colonIdx = authPart.indexOf(':');
    const username = colonIdx === -1 ? authPart : authPart.slice(0, colonIdx);
    const password = colonIdx === -1 ? '' : authPart.slice(colonIdx + 1);
    const [host = '', portStr = '8080'] = addrPart.split(':');
    return { protocol: 'http', scheme: 'http', host, port: Number(portStr), username, password };
  }
  const parts = trimmed.split(':');
  if (parts.length >= 4) {
    return {
      protocol: 'http',
      scheme: 'http',
      host: parts[0],
      port: Number(parts[1] || 8080),
      username: parts[2] || '',
      password: parts.slice(3).join(':')
    };
  }
  const port = Number(parts[1] || 8080);
  if (!parts[0] || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid proxy host or port');
  }
  return {
    protocol: 'http',
    scheme: 'http',
    host: parts[0],
    port,
    username: '',
    password: ''
  };
}

if (chrome.webRequest?.onAuthRequired) {
  const respondProxyAuth = (details, callback) => {
    if (!activeProxyAuth || (!activeProxyAuth.username && !activeProxyAuth.password)) {
      return callback({});
    }
    const attempts = (authRetryCounts.get(details.requestId) || 0) + 1;
    authRetryCounts.set(details.requestId, attempts);
    if (attempts > 2) {
      authRetryCounts.delete(details.requestId);
      return callback({ cancel: true });
    }
    return callback({
      authCredentials: {
        username: activeProxyAuth.username || '',
        password: activeProxyAuth.password || ''
      }
    });
  };

  chrome.webRequest.onAuthRequired.addListener(
    (details, callback) => {
      if (!details.isProxy) {
        return callback({});
      }
      if (activeProxyAuth) {
        respondProxyAuth(details, callback);
        return;
      }
      getSession(['standaloneProxyAuth'])
        .then((ses) => {
          if (!activeProxyAuth && ses?.standaloneProxyAuth) {
            activeProxyAuth = ses.standaloneProxyAuth;
          }
          if (activeProxyAuth) {
            respondProxyAuth(details, callback);
            return null;
          }
          return (initPromise || Promise.resolve())
            .then(() => getSession(['standaloneProxyAuth']))
            .then((ses2) => {
              if (!activeProxyAuth && ses2?.standaloneProxyAuth) {
                activeProxyAuth = ses2.standaloneProxyAuth;
              }
              respondProxyAuth(details, callback);
            });
        })
        .catch(() => callback({}));
    },
    { urls: ['<all_urls>'] },
    ['asyncBlocking']
  );

  const clearAuthTracker = (details) => {
    if (details?.requestId) authRetryCounts.delete(details.requestId);
  };
  chrome.webRequest.onCompleted?.addListener(clearAuthTracker, { urls: ['<all_urls>'] });
  chrome.webRequest.onErrorOccurred?.addListener(clearAuthTracker, { urls: ['<all_urls>'] });
}

// ── Storage Helpers (MV3 sleep-resilient) ────────────────────────────────────
async function getSession(keys) {
  try {
    if (chrome.storage?.session) return await chrome.storage.session.get(keys);
  } catch { }
  return chrome.storage.local.get(keys);
}

async function setSession(obj) {
  try {
    if (chrome.storage?.session) return await chrome.storage.session.set(obj);
  } catch { }
  return chrome.storage.local.set(obj);
}

async function extractRpaParamsFromUrl(urlStr, tabId) {
  if (!urlStr) return false;
  try {
    const u = new URL(urlStr);
    const acc = u.searchParams.get('rpa_account');
    const em = u.searchParams.get('rpa_email');
    const rpaWs = u.searchParams.get('rpa_ws');
    const rpaZoomRaw = u.searchParams.get('rpa_zoom');
    if (tabId != null && rpaZoomRaw !== null && rpaZoomRaw !== '') {
      const rpaZoom = Number(rpaZoomRaw);
      if (Number.isFinite(rpaZoom) && rpaZoom >= 0.25 && rpaZoom <= 3) {
        scheduleInitialTabZoom(tabId, rpaZoom, { waitForNonBootstrap: u.pathname === '/rpa-bootstrap' });
      }
    }
    const update = {};
    if (acc) update.rpa_account = acc;
    if (em) update.rpa_email = em;
    if (rpaWs) update.wsUrl = rpaWs;
    if (Object.keys(update).length > 0) {
      await chrome.storage.local.set(update);
      if (rpaWs) await connectWebSocket(rpaWs);
      else sendRegisterAgent();
      return true;
    }
  } catch { }
  return false;
}

async function ensureKeepAliveAlarm() {
  try {
    const existing = await chrome.alarms.get('relay_keepalive');
    if (!existing) {
      await chrome.alarms.create('relay_keepalive', { periodInMinutes: 0.4 });
    }
  } catch { }
}

async function initState() {
  const res = await chrome.storage.local.get(['verificationItems', 'wsUrl', 'rpa_account', 'rpa_email']);
  if (Array.isArray(res.verificationItems)) {
    verificationPool = self.Verification.fromJSON(res.verificationItems);
  }
  const ses = await getSession(['standaloneProxyAuth']);
  if (ses.standaloneProxyAuth) activeProxyAuth = ses.standaloneProxyAuth;
  await ensureKeepAliveAlarm();
  const tabs = await chrome.tabs.query({}).catch(() => []);
  let discovered = false;
  for (const t of tabs) {
    if (await extractRpaParamsFromUrl(t.url, t.id)) discovered = true;
  }
  if (!discovered) connectWebSocket();
}

chrome.runtime.onInstalled.addListener(() => { initPromise = initState(); });
chrome.runtime.onStartup.addListener(() => { initPromise = initState(); });
initPromise = initState();

// ── Extension Action Click Handler (Independent OS Popup Window) ────────────
if (chrome.action?.onClicked) {
  chrome.action.onClicked.addListener(async () => {
    try {
      const popupUrl = chrome.runtime.getURL('popup/popup.html');
      const allWindows = await chrome.windows.getAll({ populate: true }).catch(() => []);
      for (const win of allWindows) {
        if (win.tabs?.some((t) => t.url && (t.url.startsWith(popupUrl) || t.url.includes('popup/popup.html')))) {
          await chrome.windows.update(win.id, { focused: true }).catch(() => { });
          return;
        }
      }
      await chrome.windows.create({
        url: popupUrl,
        type: 'popup',
        width: 780,
        height: 680,
        focused: true
      });
    } catch (err) {
      console.warn('Failed to handle action click:', err);
    }
  });
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'relay_keepalive') {
    try {
      const tabs = await queryMailAndLoginTabs();
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        if (tabs.length > 0) {
          await connectWebSocket();
        } else {
          const stored = await chrome.storage.local.get(['wsUrl', 'rpa_account']);
          if (stored.wsUrl || stored.rpa_account) {
            await connectWebSocket();
          }
        }
      } else {
        await sendHeartbeat();
      }
    } catch (err) {
      console.warn('Keep-alive tick error:', err);
    }
    processLoginQueueTick();
  } else if (alarm.name === 'relay_login_queue') {
    processLoginQueueTick();
  }
});

// ── Verification Pool Persistence ────────────────────────────────────────────
async function saveVerificationPool() {
  await chrome.storage.local.set({ verificationItems: verificationPool.toJSON() });
}

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const ses = await getSession(['cdpLocks', 'tabEmails', 'pendingLogins', 'tabLiveInfo']);
  const locks = ses.cdpLocks || {};
  if (locks[tabId]) {
    delete locks[tabId];
    await setSession({ cdpLocks: locks });
  }
  const pending = ses.pendingLogins || {};
  if (pending[tabId]) {
    delete pending[tabId];
    await setSession({ pendingLogins: pending });
  }
  const liveInfo = ses.tabLiveInfo || {};
  if (liveInfo[tabId]) {
    delete liveInfo[tabId];
    await setSession({ tabLiveInfo: liveInfo });
  }
  const tabEmails = ses.tabEmails || {};
  const email = tabEmails[tabId];
  if (email) {
    const released = verificationPool.releaseByEmail(email);
    if (released > 0) await saveVerificationPool();
    delete tabEmails[tabId];
    await setSession({ tabEmails });
  }
  const detachTimer = cdpDetachTimers.get(tabId);
  if (detachTimer) {
    clearTimeout(detachTimer);
    cdpDetachTimers.delete(tabId);
  }
  scheduleTabsSync(300);
});

chrome.tabs.onCreated?.addListener(() => {
  scheduleTabsSync(450);
});

chrome.windows?.onRemoved?.addListener((windowId) => {
  programmaticMoveUntil.delete(Number(windowId));
  if (lastMovedMailWindowId === windowId) lastMovedMailWindowId = null;
});

chrome.windows?.onBoundsChanged?.addListener(async (win) => {
  if (!win || !win.id || (win.type && win.type !== 'normal') || win.state !== 'normal') return;
  if (programmaticCreateInFlight > 0 || isProgrammaticWindowMove(win.id)) return;
  try {
    const fullWin = await chrome.windows.get(win.id, { populate: true }).catch(() => null);
    if (!fullWin || !fullWin.tabs) return;
    if (programmaticCreateInFlight > 0 || isProgrammaticWindowMove(win.id)) return;
    const popupUrl = chrome.runtime.getURL('popup/popup.html');
    if (fullWin.tabs.some((t) => (t.url || '').includes(popupUrl) || (t.url || '').includes('popup/popup.html'))) {
      return;
    }
    if (fullWin.tabs.some((t) => MAIL_AND_LOGIN_URL_REGEX.test(t.url || t.pendingUrl || ''))) {
      lastMovedMailWindowId = win.id;
      lastReorderAnchor = null;
    }
  } catch { }
});

chrome.debugger?.onDetach?.addListener(async (source) => {
  if (!source?.tabId) return;
  const detachTimer = cdpDetachTimers.get(source.tabId);
  if (detachTimer) {
    clearTimeout(detachTimer);
    cdpDetachTimers.delete(source.tabId);
  }
  const ses = await getSession(['cdpLocks']);
  const locks = ses.cdpLocks || {};
  if (locks[source.tabId]) {
    delete locks[source.tabId];
    await setSession({ cdpLocks: locks });
  }
});

// ── URL Bootstrap Detection (?rpa_account=...&rpa_email=...&rpa_ws=...) ──────
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  const urlStr = changeInfo.url || tab?.url;
  if (urlStr) {
    await extractRpaParamsFromUrl(urlStr, tabId);
    // Automatically detach chrome.debugger once a tab enters webmail so the
    // 38px "started debugging this browser" banner never crowds 500x400 Gmail windows.
    if (WEBMAIL_PAGE_URL_REGEX.test(urlStr)) {
      detachCdp(tabId).catch(() => { });
    }
  }
  if (changeInfo.status === 'complete' || changeInfo.url || changeInfo.title) {
    if (!urlStr || MAIL_AND_LOGIN_URL_REGEX.test(urlStr)) {
      scheduleTabsSync(500);
    }
  }
});

// ── WebSocket Connection & Controller Bridge ─────────────────────────────────
function resolveWsOpenWaiters(ok) {
  while (wsOpenWaiters.length > 0) {
    const w = wsOpenWaiters.shift();
    clearTimeout(w.timer);
    w.resolve(ok);
  }
}

async function resolveTargetWsUrl(explicitUrl) {
  if (explicitUrl) return String(explicitUrl).trim();
  const [settings, stored] = await Promise.all([
    self.AutomationSettings.load(),
    chrome.storage.local.get(['wsUrl'])
  ]);
  let candidate = stored.wsUrl || settings.wsUrl || DEFAULT_WS_URL;
  // If this ZIP was downloaded from a hosted controller (e.g. Render) and storage
  // only holds the legacy localhost default without a manual override, upgrade it.
  if (
    IS_BAKED_HOSTED &&
    !settings.wsUrlManual &&
    (!candidate || candidate === 'ws://127.0.0.1:8080')
  ) {
    candidate = DEFAULT_WS_URL;
  }
  return candidate;
}

async function connectWebSocket(explicitUrl) {
  const targetUrl = await resolveTargetWsUrl(explicitUrl);

  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    if (currentWsUrl === targetUrl) return;
    try { ws.close(); } catch { }
    ws = null;
  }

  currentWsUrl = targetUrl;
  try {
    ws = new WebSocket(targetUrl);
  } catch {
    resolveWsOpenWaiters(false);
    broadcastPopupEvent({ action: 'WS_STATUS_CHANGED', connected: false, wsUrl: currentWsUrl });
    scheduleReconnect();
    return;
  }

  ws.onopen = async () => {
    clearTimeout(wsReconnectTimer);
    wsReconnectAttempts = 0;
    resolveWsOpenWaiters(true);
    broadcastPopupEvent({ action: 'WS_STATUS_CHANGED', connected: true, wsUrl: currentWsUrl });
    await sendRegisterAgent();
    await sendHeartbeat();
  };

  ws.onmessage = async (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    await handleControllerMessage(msg);
  };

  ws.onerror = () => {
    try { ws?.close(); } catch { }
  };

  ws.onclose = () => {
    ws = null;
    resolveWsOpenWaiters(false);
    broadcastPopupEvent({ action: 'WS_STATUS_CHANGED', connected: false, wsUrl: currentWsUrl });
    scheduleReconnect();
  };
}

function scheduleReconnect() {
  clearTimeout(wsReconnectTimer);
  wsReconnectAttempts = Math.min(wsReconnectAttempts + 1, 6);
  const delayMs = Math.min(15000, 3000 + wsReconnectAttempts * 2000);
  wsReconnectTimer = setTimeout(() => {
    connectWebSocket().catch(() => { });
  }, delayMs);
}

async function ensureWsConnected(explicitUrl, timeoutMs = 4000) {
  const targetUrl = await resolveTargetWsUrl(explicitUrl);
  if (ws && ws.readyState === WebSocket.OPEN && currentWsUrl === targetUrl) {
    return true;
  }
  await connectWebSocket(targetUrl);
  if (ws && ws.readyState === WebSocket.OPEN) return true;
  if (!ws) return false;
  return new Promise((resolve) => {
    const entry = {
      resolve,
      timer: setTimeout(() => {
        const idx = wsOpenWaiters.indexOf(entry);
        if (idx !== -1) wsOpenWaiters.splice(idx, 1);
        resolve(Boolean(ws && ws.readyState === WebSocket.OPEN));
      }, timeoutMs)
    };
    wsOpenWaiters.push(entry);
  });
}

async function sendWsRequest(payload, timeoutMs = 30000) {
  const connected = await ensureWsConnected(payload.wsUrl);
  if (!connected || !ws || ws.readyState !== WebSocket.OPEN) {
    throw new Error(`Controller WebSocket unreachable (${currentWsUrl || DEFAULT_WS_URL})`);
  }
  const clientId = await getOrCreateClientId();
  const requestId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const body = { clientId, ...payload, requestId };
  delete body.wsUrl;

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingWsRequests.delete(requestId);
      reject(new Error(`Controller request timed out (${payload.type})`));
    }, timeoutMs);
    pendingWsRequests.set(requestId, { resolve, reject, timer });
    ws.send(JSON.stringify(body));
  });
}

async function sendWs(payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    await ensureWsConnected();
  }
  if (ws && ws.readyState === WebSocket.OPEN) {
    const clientId = payload.clientId || await getOrCreateClientId();
    ws.send(JSON.stringify({ clientId, ...payload }));
    return true;
  }
  return false;
}

async function sendRegisterAgent() {
  const [local, clientId] = await Promise.all([
    chrome.storage.local.get(['rpa_account', 'rpa_email', 'rpa_proxy']),
    getOrCreateClientId()
  ]);
  await sendWs({
    type: 'REGISTER_AGENT',
    clientId,
    accountId: local.rpa_account || local.rpa_email || clientId,
    email: local.rpa_email || '',
    proxy: local.rpa_proxy || '',
    provider: local.rpa_email ? detectProviderFromEmail(local.rpa_email) : 'gmail'
  });
}

const MAIL_AND_LOGIN_URL_REGEX = /mail\.google\.com|accounts\.google\.com|outlook\.(live|office|office365)\.com|login\.live\.com|login\.microsoftonline\.com|mail\.yahoo\.com|login\.yahoo\.com/i;
const LOGIN_PAGE_URL_REGEX = /accounts\.google\.com|login\.live\.com|login\.microsoftonline\.com|login\.yahoo\.com/i;
const WEBMAIL_PAGE_URL_REGEX = /mail\.google\.com|outlook\.(live|office|office365)\.com|mail\.yahoo\.com/i;

function detectProviderFromUrlOrEmail(url, email) {
  const u = String(url || '').toLowerCase();
  if (/outlook\.(live|office|office365)\.com|login\.live\.com|login\.microsoftonline\.com/.test(u)) return 'outlook';
  if (/yahoo\.com|login\.yahoo\.com|mail\.yahoo\.com/.test(u)) return 'yahoo';
  if (/google\.com|accounts\.google\.com|mail\.google\.com/.test(u)) return 'gmail';
  return detectProviderFromEmail(email || url);
}

function detectProviderFromEmail(email) {
  const lo = String(email || '').toLowerCase();
  if (/@(outlook|hotmail|live|msn|office365)\./.test(lo)) return 'outlook';
  if (/@(yahoo|ymail|rocketmail)\./.test(lo)) return 'yahoo';
  return 'gmail';
}

async function queryMailAndLoginTabs() {
  const [tabs, ses, local, clientId] = await Promise.all([
    chrome.tabs.query({}).catch(() => []),
    getSession(['pendingLogins', 'tabEmails', 'verificationStatuses', 'tabLiveInfo']),
    chrome.storage.local.get(['rpa_account', 'rpa_email']),
    getOrCreateClientId()
  ]);
  const pending = ses.pendingLogins || {};
  const emails = ses.tabEmails || {};
  const vs = ses.verificationStatuses || {};
  const liveInfo = ses.tabLiveInfo || {};

  const mailAndLoginTabs = tabs.filter((t) => {
    const u = t.pendingUrl || t.url || '';
    return MAIL_AND_LOGIN_URL_REGEX.test(u) || Boolean(pending[t.id]);
  });

  return mailAndLoginTabs.map((t) => {
    const acc = pending[t.id];
    const u = t.pendingUrl || t.url || (acc ? getProviderLoginUrl(acc.provider || 'gmail') : '');
    const isLogin = LOGIN_PAGE_URL_REGEX.test(u);
    const isMail = WEBMAIL_PAGE_URL_REGEX.test(u);
    const emailMatch = (isLogin && t.pendingUrl) ? '' : t.title?.match(/[\w.-]+@[\w.-]+\.\w+/)?.[0];

    let email = emails[t.id] || acc?.email || emailMatch || '';
    if (!email && isLogin) {
      email = acc?.email || 'Login Pending';
    }

    const info = liveInfo[t.id] || {};
    const verif = email && email !== 'Login Pending' ? vs[String(email).trim().toLowerCase()] : null;
    const provider = info.provider || acc?.provider || detectProviderFromUrlOrEmail(u, email);

    let status = info.status || 'Active';
    if (verif) {
      status = verif.statusText || 'Verification';
    } else if (isLogin) {
      status = 'login_pending';
    } else if (isMail) {
      status = info.status || 'Ready';
    }

    return {
      tabId: t.id,
      id: t.id,
      clientId,
      tabKey: `${clientId}:tab_${t.id}`,
      windowId: t.windowId,
      email,
      provider,
      tabName: (isLogin && t.pendingUrl) ? (email || 'Login Pending') : (t.title || email || `${provider} Tab`),
      title: (isLogin && t.pendingUrl) ? 'Login Pending' : (t.title || ''),
      url: u,
      active: Boolean(t.active),
      status,
      inboxCount: info.inboxCount ?? 0,
      draftCount: info.draftCount ?? 0,
      sentCount: info.sentCount ?? 0,
      spamCount: info.spamCount ?? 0
    };
  });
}

async function sendHeartbeat() {
  const [mailTabs, clientId] = await Promise.all([
    queryMailAndLoginTabs(),
    getOrCreateClientId()
  ]);
  await sendWs({ type: 'HEARTBEAT', clientId, tabs: mailTabs });
}

const PROVIDER_MAIL_PATTERNS = {
  gmail: /mail\.google\.com/i,
  outlook: /outlook\.(live|office|office365)\.com/i,
  yahoo: /mail\.yahoo\.com/i
};

const ALL_MAIL_URL_PATTERNS = [
  'https://mail.google.com/*',
  'https://outlook.live.com/*',
  'https://outlook.office.com/*',
  'https://outlook.office365.com/*',
  'https://mail.yahoo.com/*'
];

async function findTargetMailTab(msg) {
  if (msg.clientId) {
    const myClientId = await getOrCreateClientId();
    if (String(msg.clientId).trim() !== myClientId) {
      return null;
    }
  }
  const allTabs = await chrome.tabs.query({});
  const provider = msg.provider || 'gmail';
  const rx = PROVIDER_MAIL_PATTERNS[provider] || PROVIDER_MAIL_PATTERNS.gmail;
  const requestedTabId = Number(msg.tabId);
  if (Number.isInteger(requestedTabId) && requestedTabId > 0) {
    const exact = allTabs.find((t) => t.id === requestedTabId);
    if (exact) {
      return rx.test(exact.url || '') ? exact : null;
    }
    const candidates = allTabs.filter((t) => rx.test(t.url || ''));
    if (candidates.length === 0) return null;
    if (requestedTabId > 1 && candidates.length > 1) {
      if (msg.email) {
        const emLower = String(msg.email).toLowerCase();
        const emailMatches = candidates.filter((t) => (t.title || '').toLowerCase().includes(emLower));
        if (emailMatches.length === 1) return emailMatches[0];
      }
      return null;
    }
    if (msg.email) {
      const byTitle = candidates.find((t) => (t.title || '').toLowerCase().includes(msg.email.toLowerCase()));
      if (byTitle) return byTitle;
    }
    return candidates[0];
  }
  const candidates = allTabs.filter((t) => rx.test(t.url || ''));
  if (candidates.length === 0) return null;
  if (msg.email) {
    const byTitle = candidates.find((t) => (t.title || '').toLowerCase().includes(msg.email.toLowerCase()));
    if (byTitle) return byTitle;
  }
  return candidates[0];
}

function getMailDriverFileForTab(tab, fallbackProvider = 'gmail') {
  const u = String(tab?.url || '').toLowerCase();
  if (/outlook\.(live|office|office365)\.com/.test(u) || fallbackProvider === 'outlook') {
    return 'content/outlook-driver.js';
  }
  if (/mail\.yahoo\.com/.test(u) || fallbackProvider === 'yahoo') {
    return 'content/yahoo-driver.js';
  }
  return 'content/gmail-driver.js';
}

async function sendTabMessageWithReinject(tab, provider, message) {
  const trySend = () => new Promise((resolve) => {
    chrome.tabs.sendMessage(tab.id, message, (resp) => {
      if (chrome.runtime.lastError) {
        return resolve({ ok: false, error: chrome.runtime.lastError.message });
      }
      resolve({ ok: true, resp });
    });
  });

  const first = await trySend();
  if (first.ok) return first;

  // If the extension was reloaded while mail tabs stayed open, their old content
  // scripts are orphaned ("Receiving end does not exist"). Auto-reinject and retry.
  if (chrome.scripting?.executeScript && /receiving end|could not establish|context invalidated/i.test(first.error || '')) {
    try {
      const driverFile = getMailDriverFileForTab(tab, provider);
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['lib/tag-processor.js', 'content/dom-utils.js', driverFile]
      });
      await sleep(350);
      return await trySend();
    } catch (err) {
      return { ok: false, error: err?.message || first.error };
    }
  }
  return first;
}

async function handleControllerMessage(msg) {
  const type = String(msg.type || '').toUpperCase();

  if (msg.requestId && pendingWsRequests.has(msg.requestId)) {
    const pending = pendingWsRequests.get(msg.requestId);
    pendingWsRequests.delete(msg.requestId);
    clearTimeout(pending.timer);
    pending.resolve(msg);
    return;
  }

  if (type === 'REGISTER_SUCCESS') {
    const toStore = {};
    const hasRealAccount = Boolean(
      msg.email ||
      msg.password ||
      (msg.accountId && !String(msg.accountId).startsWith('prof_') && !String(msg.accountId).startsWith('ext_'))
    );
    if (hasRealAccount) {
      toStore.rpa_account = msg.accountId || '';
      toStore.rpa_email = msg.email || '';
      toStore.rpa_password = msg.password || '';
      toStore.rpa_recovery = msg.recovery || '';
      toStore.rpa_twoFa = msg.twoFa || '';
      toStore.rpa_provider = msg.provider || 'gmail';
    }
    if (msg.customTags && typeof msg.customTags === 'object') {
      toStore.customTags = msg.customTags;
    }
    if (Object.keys(toStore).length > 0) {
      await chrome.storage.local.set(toStore);
    }
    if (msg.automationSettings) {
      await self.AutomationSettings.save(msg.automationSettings);
    }
    return;
  }

  if (type === 'TAGS_UPDATED') {
    if (msg.customTags && typeof msg.customTags === 'object') {
      await chrome.storage.local.set({ customTags: msg.customTags });
    }
    return;
  }

  if (type === 'EXECUTE_DISPATCH' || type === 'START_DISPATCH') {
    const tab = await findTargetMailTab(msg);
    if (!tab) {
      sendWs({
        type: 'TASK_STATUS_UPDATE',
        taskId: msg.taskId,
        tabKey: msg.tabKey,
        tabId: msg.tabId,
        accountId: msg.accountId,
        status: 'FAILED',
        errorMessage: `No open ${msg.provider || 'mail'} tab available`
      });
      return;
    }
    // Restore minimized mail windows and activate inactive tabs without thrashing OS focus
    // across already-visible normal windows during concurrent multi-window bulk sends.
    if (tab.windowId) {
      try {
        const win = await chrome.windows.get(tab.windowId);
        if (win && win.state === 'minimized') {
          markProgrammaticWindowMove(tab.windowId);
          await chrome.windows.update(tab.windowId, { state: 'normal', focused: true });
        }
      } catch (_) { }
    }
    if (tab.active === false) {
      try {
        await chrome.tabs.update(tab.id, { active: true });
      } catch (_) { }
    }
    const delivery = await sendTabMessageWithReinject(tab, msg.provider || 'gmail', {
      action: 'EXECUTE_DISPATCH',
      payload: msg
    });
    if (!delivery.ok) {
      sendWs({
        type: 'TASK_STATUS_UPDATE',
        taskId: msg.taskId,
        tabKey: msg.tabKey,
        accountId: msg.accountId,
        tabId: tab.id,
        status: 'FAILED',
        errorMessage: delivery.error || 'Failed to deliver message to mail tab'
      });
    }
    return;
  }

  if (type === 'ALLOCATE_TAB_DATA') {
    if (msg.clientId) {
      const myClientId = await getOrCreateClientId();
      if (String(msg.clientId).trim() !== myClientId) return;
    }
    const allTabs = await chrome.tabs.query({}).catch(() => []);
    let target = null;
    if (msg.tabId != null && msg.tabId !== '') {
      const exact = allTabs.find((t) => t.id === Number(msg.tabId));
      if (exact && WEBMAIL_PAGE_URL_REGEX.test(exact.url || '')) {
        target = exact;
      }
    }
    if (!target && msg.email) {
      const emailLower = String(msg.email).trim().toLowerCase();
      const ses = await getSession(['tabEmails']);
      const tabEmails = ses.tabEmails || {};
      const mailTabs = allTabs.filter((t) => WEBMAIL_PAGE_URL_REGEX.test(t.url || ''));
      target = mailTabs.find((t) => String(tabEmails[t.id] || '').trim().toLowerCase() === emailLower)
        || mailTabs.find((t) => (t.title || '').toLowerCase().includes(emailLower))
        || null;
    }
    if (!target) return;
    const recipients = Array.isArray(msg.recipients) ? msg.recipients : [];
    const provider = msg.provider || detectProviderFromUrlOrEmail(target.url, msg.email);
    await sendTabMessageWithReinject(target, provider, {
      action: 'ALLOCATE_TAB_DATA',
      recipients
    });
    return;
  }

  if (type === 'ABORT_DISPATCH') {
    const tabs = await chrome.tabs.query({ url: ALL_MAIL_URL_PATTERNS });
    for (const t of tabs) {
      chrome.tabs.sendMessage(t.id, { action: 'ABORT_DISPATCH' }).catch(() => { });
    }
    return;
  }

  if (type === 'FETCH_FOLDERS') {
    let tabs = [];
    if (msg.tabId) {
      const exact = await chrome.tabs.get(Number(msg.tabId)).catch(() => null);
      if (exact && /mail\.google\.com|outlook\.(live|office|office365)\.com|mail\.yahoo\.com/i.test(exact.url || '')) {
        tabs = [exact];
      }
    }
    if (tabs.length === 0) {
      tabs = await chrome.tabs.query({ url: ALL_MAIL_URL_PATTERNS });
    }
    for (const t of tabs) {
      await sendTabMessageWithReinject(t, detectProviderFromUrlOrEmail(t.url, ''), { action: 'FETCH_FOLDERS' });
    }
    return;
  }

  if (type === 'RELOAD_TABS') {
    const ids = Array.isArray(msg.tabIds) ? msg.tabIds : null;
    if (ids && ids.length > 0) {
      let reloadedAny = false;
      for (const id of ids) {
        const existing = await chrome.tabs.get(Number(id)).catch(() => null);
        if (existing) {
          await chrome.tabs.reload(existing.id).catch(() => { });
          reloadedAny = true;
        }
      }
      if (!reloadedAny) {
        const tabs = await chrome.tabs.query({ url: ALL_MAIL_URL_PATTERNS });
        for (const t of tabs) chrome.tabs.reload(t.id).catch(() => { });
      }
    } else {
      const tabs = await chrome.tabs.query({ url: ALL_MAIL_URL_PATTERNS });
      for (const t of tabs) chrome.tabs.reload(t.id).catch(() => { });
    }
    return;
  }

  if (type === 'CLOSE_TAB' && msg.tabId) {
    chrome.tabs.remove(Number(msg.tabId)).catch(() => { });
    return;
  }

  if (type === 'CLOSE_WINDOW' || type === 'CLOSE_BROWSER') {
    const wins = await chrome.windows.getAll();
    for (const w of wins) chrome.windows.remove(w.id).catch(() => { });
    return;
  }

  if (type === 'PING_TABS' || type === 'PING') {
    const tabList = await queryMailAndLoginTabs();
    sendWs({
      type: 'PONG_TABS',
      requestId: msg.requestId,
      tabs: tabList,
      timestamp: Date.now()
    });
    return;
  }
}

// ── CDP Debugger Helpers (Click + Enter + Humanized Organic Typing) ──────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const randJitter = (base, variation) => Math.max(0, base + (Math.random() * 2 - 1) * variation);

async function detachCdp(tabId) {
  const numericId = Number(tabId);
  if (!Number.isInteger(numericId) || numericId <= 0) return;
  const existingTimer = cdpDetachTimers.get(numericId);
  if (existingTimer) {
    clearTimeout(existingTimer);
    cdpDetachTimers.delete(numericId);
  }
  const ses = await getSession(['cdpLocks']);
  const locks = ses.cdpLocks || {};
  if (!locks[numericId]) return;
  delete locks[numericId];
  await setSession({ cdpLocks: locks });
  await new Promise((resolve) => {
    try {
      chrome.debugger.detach({ tabId: numericId }, () => {
        void chrome.runtime.lastError;
        resolve();
      });
    } catch {
      resolve();
    }
  });
}

function scheduleCdpIdleDetach(tabId, delayMs = 8000) {
  const numericId = Number(tabId);
  if (!Number.isInteger(numericId) || numericId <= 0) return;
  const existing = cdpDetachTimers.get(numericId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    cdpDetachTimers.delete(numericId);
    detachCdp(numericId).catch(() => { });
  }, delayMs);
  cdpDetachTimers.set(numericId, timer);
}

async function ensureCdpAttached(tabId) {
  scheduleCdpIdleDetach(tabId);
  const ses = await getSession(['cdpLocks']);
  const locks = ses.cdpLocks || {};
  if (locks[tabId]) return;
  await new Promise((resolve, reject) => {
    chrome.debugger.attach({ tabId }, '1.3', () => {
      if (chrome.runtime.lastError && !/Another debugger/i.test(chrome.runtime.lastError.message)) {
        return reject(new Error(chrome.runtime.lastError.message));
      }
      resolve();
    });
  });
  locks[tabId] = true;
  await setSession({ cdpLocks: locks });
}

function cdpSend(tabId, method, params) {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand({ tabId }, method, params, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(res);
    });
  });
}

async function cdpClick(tabId, x, y) {
  await ensureCdpAttached(tabId);
  await cdpSend(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  await sleep(25);
  await cdpSend(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(35);
  await cdpSend(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}

async function cdpEnter(tabId) {
  await ensureCdpAttached(tabId);
  await cdpSend(tabId, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, key: 'Enter', code: 'Enter' });
  await cdpSend(tabId, 'Input.dispatchKeyEvent', { type: 'char', text: '\r', key: 'Enter', code: 'Enter' });
  await cdpSend(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, key: 'Enter', code: 'Enter' });
}

async function cdpTypeOrganic(tabId, text) {
  const settings = await self.AutomationSettings.load();
  const profile = self.AutomationSettings.getTypingProfile(settings);
  await ensureCdpAttached(tabId);

  const str = String(text || '');
  if (profile.base === 0) {
    await cdpSend(tabId, 'Input.insertText', { text: str });
    return;
  }

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const code = ch.charCodeAt(0);
    if (code >= 32 && code <= 126) {
      // rawKeyDown has NO text field so Chrome does not insert twice alongside char
      await cdpSend(tabId, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', key: ch });
      await cdpSend(tabId, 'Input.dispatchKeyEvent', { type: 'char', text: ch, key: ch });
      await cdpSend(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    } else {
      await cdpSend(tabId, 'Input.insertText', { text: ch });
    }
    const delay = (ch === ' ' || ch === '.' || ch === '@')
      ? randJitter(profile.pauseBase, profile.pauseVariation)
      : randJitter(profile.base, profile.variation);
    if (delay > 0) await sleep(delay);
  }
}

function getProviderLoginUrl(provider) {
  if (provider === 'outlook') return 'https://login.live.com/';
  if (provider === 'yahoo') return 'https://login.yahoo.com/';
  return 'https://accounts.google.com/ServiceLogin?service=mail';
}

// ── Tiled Grid Window Opener & Tab Controls ──────────────────────────────────
async function getLastMailWindowAnchor() {
  const [allWindows, ses] = await Promise.all([
    chrome.windows.getAll({ populate: true }).catch(() => []),
    getSession(['pendingLogins'])
  ]);
  const pending = ses.pendingLogins || {};
  const popupUrl = chrome.runtime.getURL('popup/popup.html');

  const matching = allWindows
    .filter((win) => {
      if (!win || (win.type && win.type !== 'normal')) return false;
      const tabs = win.tabs || [];
      if (tabs.some((t) => {
        const u = t.pendingUrl || t.url || '';
        return u.startsWith(popupUrl) || u.includes('popup/popup.html');
      })) {
        return false;
      }
      return tabs.some((t) => {
        const u = t.pendingUrl || t.url || '';
        return MAIL_AND_LOGIN_URL_REGEX.test(u) || Boolean(pending[t.id]);
      });
    })
    .sort((a, b) => (Number(a.id || 0) - Number(b.id || 0)));

  if (matching.length === 0) return null;
  // Prefer the mail window the user explicitly dragged/repositioned, else the last mail window
  const movedAnchor = lastMovedMailWindowId
    ? matching.find((w) => w.id === lastMovedMailWindowId && w.state === 'normal')
    : null;
  const chosen = movedAnchor || matching[matching.length - 1];
  return { left: chosen.left, top: chosen.top, windowId: chosen.id, count: matching.length };
}

async function openTabsGrid({
  count,
  provider = 'gmail',
  accounts = [],
  hGap = 10,
  vGap = 10,
  hVal,
  vVal,
  stagger = true,
  layout,
  screenWidth,
  screenHeight,
  availLeft = 0,
  availTop = 0,
  startUrls = [],
  baseX = 36,
  baseY = 48,
  slotOffset,
  anchorToExisting = true,
  zoomFactor = DEFAULT_STAGGER_ZOOM
}) {
  const n = Math.max(1, Math.min(20, Number(count || 1)));
  const isStagger = (layout === 'tile' || layout === 'grid' || stagger === false) ? false : Boolean(stagger || layout === 'stagger');

  const hPercent = Math.max(10, Math.min(100, Number(hVal ?? hGap ?? 20)));
  const vPercent = Math.max(10, Math.min(100, Number(vVal ?? vGap ?? 20)));
  const gapX = Math.max(0, Math.round(Number(hGap ?? 15) * 0.4));
  const gapY = Math.max(0, Math.round(Number(vGap ?? 15) * 0.4));
  const cols = Math.ceil(Math.sqrt(n));
  // Default to conservative 800x600 when screen bounds are unknown in tile mode so bounds stay >50% visible even on headless displays
  const tileAvailW = Math.max(640, Number(screenWidth || 800));
  const tileAvailH = Math.max(520, Number(screenHeight || 600));
  const tileW = Math.max(240, Math.min(tileAvailW, Math.round(tileAvailW * (hPercent / 100))));
  const tileH = Math.max(240, Math.min(tileAvailH, Math.round(tileAvailH * (vPercent / 100))));

  const hasExplicitSlotOffset = slotOffset !== null && slotOffset !== undefined && slotOffset !== '' && Number.isFinite(Number(slotOffset));
  const slotStart = hasExplicitSlotOffset ? Number(slotOffset) : 0;
  const anchor = (isStagger && anchorToExisting && (!hasExplicitSlotOffset || slotStart === 0))
    ? await getLastMailWindowAnchor()
    : null;

  const opened = [];

  for (let i = 0; i < n; i++) {
    let left, top, w, h;
    if (isStagger) {
      const bounds = self.WindowLayout.computeStaggerWindowBounds({
        ...(anchor ? { anchorLeft: anchor.left, anchorTop: anchor.top, slotIndex: i } : { slotIndex: slotStart + i }),
        availLeft,
        availTop,
        screenWidth,
        screenHeight,
        hVal,
        vVal,
        hGap,
        vGap,
        baseX,
        baseY
      });
      left = bounds.left;
      top = bounds.top;
      w = bounds.width;
      h = bounds.height;
    } else {
      // Tiled grid positioning
      w = tileW;
      h = tileH;
      const col = i % cols;
      const row = Math.floor(i / cols);
      left = Math.max(0, Math.min(Math.max(0, tileAvailW - Math.ceil(w * 0.65)), col * (w + gapX)));
      top = Math.max(0, Math.min(Math.max(0, tileAvailH - Math.ceil(h * 0.65)), row * (h + gapY)));
    }
    const acc = accounts[i] || null;
    const targetProvider = acc?.provider || provider;
    const targetUrl = startUrls[i] || getProviderLoginUrl(targetProvider);

    let win;
    programmaticCreateInFlight += 1;
    try {
      try {
        win = await chrome.windows.create({
          url: targetUrl,
          left,
          top,
          width: w,
          height: h,
          focused: true
        });
      } catch {
        win = await chrome.windows.create({
          url: targetUrl,
          focused: true
        });
      }
      if (win?.id) markProgrammaticWindowMove(win.id);
    } finally {
      programmaticCreateInFlight = Math.max(0, programmaticCreateInFlight - 1);
    }
    const tabId = win.tabs?.[0]?.id;
    if (acc && tabId) {
      const ses = await getSession(['pendingLogins']);
      const pending = ses.pendingLogins || {};
      pending[tabId] = acc;
      await setSession({ pendingLogins: pending });
    }
    if (isStagger && tabId && zoomFactor !== false && zoomFactor !== null && zoomFactor !== '' && Number.isFinite(Number(zoomFactor))) {
      scheduleInitialTabZoom(tabId, Number(zoomFactor));
    }
    opened.push({ windowId: win.id, tabId, left, top, width: w, height: h });
  }

  // Clear explicit moved anchor after opening a batch so subsequent batches cascade from the new tail
  lastMovedMailWindowId = null;
  lastReorderAnchor = null;

  await ensureKeepAliveAlarm();

  try {
    const tabs = await queryMailAndLoginTabs();
    if (tabs.length > 0) {
      await sendWs({
        type: 'PONG_TABS',
        tabs,
        timestamp: Date.now()
      });
    }
    broadcastPopupEvent({ action: 'TABS_CHANGED', ts: Date.now() });
  } catch (err) {
    console.warn('Failed to broadcast tabs after openTabsGrid:', err);
  }

  return opened;
}

async function applyStandaloneProxy(proxyStr) {
  if (!chrome.proxy?.settings) throw new Error('chrome.proxy API unavailable');
  const trimmed = String(proxyStr || '').trim();
  const parsed = parseStandaloneProxy(trimmed);
  if (!parsed) {
    activeProxyAuth = null;
    await setSession({ standaloneProxyAuth: null });
    await self.AutomationSettings.save({ standaloneProxy: '' });
    await new Promise((res) => chrome.proxy.settings.clear({ scope: 'regular' }, res));
    return { mode: 'direct' };
  }
  if (parsed.username || parsed.password) {
    activeProxyAuth = { username: parsed.username, password: parsed.password };
    await setSession({ standaloneProxyAuth: activeProxyAuth });
  } else {
    activeProxyAuth = null;
    await setSession({ standaloneProxyAuth: null });
  }
  await self.AutomationSettings.save({ standaloneProxy: trimmed });

  await new Promise((res) => {
    chrome.proxy.settings.set({
      value: {
        mode: 'fixed_servers',
        rules: {
          singleProxy: { scheme: parsed.scheme, host: parsed.host, port: parsed.port },
          bypassList: ['127.0.0.1', 'localhost']
        }
      },
      scope: 'regular'
    }, res);
  });

  const requiresBridge = parsed.scheme.startsWith('socks') && Boolean(parsed.username || parsed.password);
  return {
    mode: 'fixed_servers',
    scheme: parsed.scheme,
    host: parsed.host,
    port: parsed.port,
    hasAuth: Boolean(parsed.username),
    requiresBridge,
    warning: requiresBridge ? 'Chromium chrome.proxy does not natively authenticate SOCKS5; use Controller Isolated Launch for SOCKS5 auth.' : ''
  };
}

let queueTickRunning = false;
async function processLoginQueueTick() {
  if (queueTickRunning) return;
  queueTickRunning = true;
  try {
    const ses = await getSession(['loginQueue', 'pendingLogins']);
    const q = ses.loginQueue;
    if (!q || !Array.isArray(q.items) || q.items.length === 0) return;

    const now = Date.now();
    if (q.nextAt && now + 50 < q.nextAt) {
      const waitMs = q.nextAt - now;
      const t = setTimeout(() => { pendingQueueTimers.delete(t); processLoginQueueTick(); }, waitMs);
      pendingQueueTimers.add(t);
      chrome.alarms.create('relay_login_queue', { when: q.nextAt });
      return;
    }

    const item = q.items.shift();
    if (item) {
      const acc = item.account;
      if (acc.proxy) {
        await applyStandaloneProxy(acc.proxy).catch(() => { });
      }
      const existingTab = item.targetTabId
        ? await chrome.tabs.get(item.targetTabId).catch(() => null)
        : null;
      if (existingTab) {
        const pending = ses.pendingLogins || {};
        pending[existingTab.id] = acc;
        await setSession({ pendingLogins: pending });
        await chrome.tabs.update(existingTab.id, { url: getProviderLoginUrl(acc.provider || 'gmail') }).catch(() => { });
      } else {
        await openTabsGrid({
          count: 1,
          provider: acc.provider || 'gmail',
          stagger: true,
          anchorToExisting: true,
          slotOffset: item.staggerSlot || 0,
          accounts: [acc],
          hGap: q.hGap,
          vGap: q.vGap,
          screenWidth: q.screenWidth,
          screenHeight: q.screenHeight,
          availLeft: q.availLeft,
          availTop: q.availTop
        });
      }
    }

    if (q.items.length > 0) {
      q.nextAt = Date.now() + Math.max(1000, Number(q.gapMs || 4000));
      await setSession({ loginQueue: q });
      const waitMs = q.nextAt - Date.now();
      const t = setTimeout(() => { pendingQueueTimers.delete(t); processLoginQueueTick(); }, waitMs);
      pendingQueueTimers.add(t);
      chrome.alarms.create('relay_login_queue', { when: q.nextAt });
    } else {
      await setSession({ loginQueue: null });
    }
  } finally {
    queueTickRunning = false;
  }
}

async function startLoginQueue({
  accounts = [],
  gapSec = 4,
  assignExistingTabs = true,
  hGap = 10,
  vGap = 10,
  screenWidth,
  screenHeight,
  availLeft = 0,
  availTop = 0
}) {
  for (const t of pendingQueueTimers) clearTimeout(t);
  pendingQueueTimers.clear();
  if (!Array.isArray(accounts) || accounts.length === 0) return { queued: 0 };

  let availableLoginTabs = [];
  if (assignExistingTabs !== false) {
    const allTabs = await chrome.tabs.query({});
    const popupUrl = chrome.runtime.getURL('popup/popup.html');
    availableLoginTabs = allTabs.filter((t) => {
      const u = t.pendingUrl || t.url || '';
      if (!u || u.startsWith(popupUrl) || u.includes('popup/popup.html')) return false;
      if (WEBMAIL_PAGE_URL_REGEX.test(u)) return false;
      return LOGIN_PAGE_URL_REGEX.test(u) || /^about:blank$/i.test(u);
    });
  }

  const reusedTabs = availableLoginTabs.slice(0, accounts.length);
  const reusedCount = reusedTabs.length;
  let preOpened = [];
  if (accounts.length > reusedCount) {
    const missing = accounts.slice(reusedCount);
    preOpened = await openTabsGrid({
      count: missing.length,
      provider: missing[0]?.provider || 'gmail',
      accounts: [],
      startUrls: missing.map((a) => getProviderLoginUrl(a.provider || 'gmail')),
      hGap,
      vGap,
      stagger: true,
      anchorToExisting: true,
      screenWidth,
      screenHeight,
      availLeft,
      availTop
    });
  }

  const items = accounts.map((acc, idx) => ({
    account: acc,
    targetTabId: idx < reusedCount ? reusedTabs[idx].id : (preOpened[idx - reusedCount]?.tabId || null),
    staggerSlot: idx
  }));

  await setSession({
    loginQueue: {
      items,
      gapMs: Math.max(1000, Number(gapSec || 4) * 1000),
      nextAt: Date.now(),
      hGap,
      vGap,
      screenWidth,
      screenHeight,
      availLeft,
      availTop
    }
  });
  await processLoginQueueTick();
  return { queued: items.length };
}

async function recordVerificationStatus(payload) {
  const email = String(payload.email || '').trim().toLowerCase();
  if (!email) return;
  const ses = await getSession(['verificationStatuses']);
  const statuses = ses.verificationStatuses || {};
  statuses[email] = {
    email,
    statusText: payload.statusText || payload.step || payload.status || '',
    severity: payload.severity || 'action',
    code: payload.code || '',
    ts: Date.now()
  };
  await setSession({ verificationStatuses: statuses });
  sendWs({
    type: 'VERIFICATION_STATUS',
    accountId: payload.accountId || email,
    email,
    tabId: payload.tabId,
    statusText: statuses[email].statusText,
    severity: statuses[email].severity,
    code: statuses[email].code
  });
  chrome.runtime.sendMessage({ action: 'VERIFICATION_STATUS_UPDATE', statuses }).catch(() => { });
}

// ── Runtime Message Router (Popup + Content Scripts) ─────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    const tabId = sender.tab?.id;

    switch (msg.action) {
      case 'BOOTSTRAP_RPA': {
        const update = {};
        if (msg.accountId) update.rpa_account = msg.accountId;
        if (msg.email) update.rpa_email = msg.email;
        if (msg.wsUrl) update.wsUrl = msg.wsUrl;
        if (Object.keys(update).length > 0) {
          await chrome.storage.local.set(update);
        }
        if (msg.wsUrl) await connectWebSocket(msg.wsUrl);
        else await sendRegisterAgent();
        for (let i = 0; i < 20; i++) {
          const cur = await chrome.storage.local.get(['rpa_password']);
          if (cur.rpa_password) break;
          await sleep(50);
        }
        return sendResponse({ ok: true });
      }

      case 'CDP_CLICK':
        if (!tabId) return sendResponse({ ok: false });
        await cdpClick(tabId, msg.x, msg.y);
        return sendResponse({ ok: true });

      case 'CDP_ENTER':
        if (!tabId) return sendResponse({ ok: false });
        await cdpEnter(tabId);
        return sendResponse({ ok: true });

      case 'CDP_TYPE':
        if (!tabId) return sendResponse({ ok: false });
        await cdpTypeOrganic(tabId, msg.text);
        return sendResponse({ ok: true });

      case 'CDP_DETACH':
        if (tabId) await detachCdp(tabId);
        return sendResponse({ ok: true });

      case 'GET_CUSTOM_TAGS': {
        const stored = await chrome.storage.local.get(['customTags', 'tagCounters']);
        let customTags = (stored.customTags && typeof stored.customTags === 'object') ? stored.customTags : null;
        if (!customTags || Object.keys(customTags).length === 0) {
          try {
            const wsTarget = await resolveTargetWsUrl();
            const httpBase = wsTarget
              .replace(/^wss:/i, 'https:')
              .replace(/^ws:/i, 'http:')
              .replace(/\/ws(\/.*)?$/i, '')
              .replace(/\/+$/, '');
            const resp = await fetch(`${httpBase || DEFAULT_HTTP_URL}/V3/relay.php`, { method: 'GET' });
            if (resp.ok) {
              const data = await resp.json().catch(() => null);
              if (data && data.tags && typeof data.tags === 'object' && !Array.isArray(data.tags)) {
                customTags = data.tags;
                await chrome.storage.local.set({ customTags });
              }
            }
          } catch { }
        }
        return sendResponse({
          ok: true,
          customTags: customTags || {},
          tagCounters: stored.tagCounters || {}
        });
      }

      case 'SAVE_TAG_COUNTERS': {
        if (msg.tagCounters && typeof msg.tagCounters === 'object') {
          await chrome.storage.local.set({ tagCounters: msg.tagCounters });
        }
        return sendResponse({ ok: true });
      }

      case 'GENERATE_TOTP': {
        const code = await self.NewShooterTOTP.generateTOTP(msg.secret);
        return sendResponse({ ok: true, code });
      }

      case 'GET_AUTOMATION_SETTINGS': {
        const settings = await self.AutomationSettings.load();
        return sendResponse({ ok: true, settings });
      }

      case 'SYNC_SERVER_URL':
      case 'UPDATE_SETTINGS':
      case 'UPDATE_AUTOMATION_SETTINGS': {
        const updateSettings = msg.settings || (msg.wsUrl ? { wsUrl: msg.wsUrl } : {});
        const settings = await self.AutomationSettings.save(updateSettings);
        const targetWsUrl = updateSettings.wsUrl || msg.wsUrl;
        if (targetWsUrl) {
          await chrome.storage.local.set({ wsUrl: targetWsUrl });
          connectWebSocket(targetWsUrl);
        }
        return sendResponse({ ok: true, settings });
      }

      case 'GET_PENDING_LOGIN': {
        const settings = await self.AutomationSettings.load();
        const ses = await getSession(['pendingLogins']);
        const pending = ses.pendingLogins || {};
        if (tabId && pending[tabId]) {
          return sendResponse({ ok: true, account: pending[tabId], settings });
        }
        const local = await chrome.storage.local.get(['rpa_email', 'rpa_password', 'rpa_recovery', 'rpa_twoFa']);
        if (local.rpa_email && local.rpa_password) {
          return sendResponse({
            ok: true,
            account: {
              email: local.rpa_email,
              password: local.rpa_password,
              recovery: local.rpa_recovery || '',
              twoFa: local.rpa_twoFa || ''
            },
            settings
          });
        }
        return sendResponse({ ok: false, settings });
      }

      case 'INBOX_READY': {
        if (lastLogoutAt > 0 && (Date.now() - lastLogoutAt) < 1200) {
          return sendResponse({ ok: true, ignored: true });
        }
        const [ses, local] = await Promise.all([
          getSession(['tabEmails', 'verificationStatuses', 'tabLiveInfo']),
          chrome.storage.local.get(['rpa_account', 'rpa_email'])
        ]);
        const te = ses.tabEmails || {};
        const resolvedEmail = msg.email || (tabId ? te[tabId] : '') || local.rpa_email || '';
        const liveInfo = ses.tabLiveInfo || {};
        if (tabId) {
          liveInfo[tabId] = {
            status: 'Ready',
            inboxCount: msg.inboxCount || 0,
            draftCount: msg.draftCount || 0,
            sentCount: msg.sentCount || 0,
            spamCount: msg.spamCount || 0,
            provider: msg.provider || detectProviderFromEmail(resolvedEmail),
            isBlocked: Boolean(msg.isBlocked),
            lastUpdated: Date.now()
          };
        }
        if (tabId && resolvedEmail) {
          te[tabId] = resolvedEmail;
          const vs = ses.verificationStatuses || {};
          delete vs[String(resolvedEmail).trim().toLowerCase()];
          await setSession({ tabEmails: te, verificationStatuses: vs, tabLiveInfo: liveInfo });
          chrome.runtime.sendMessage({ action: 'VERIFICATION_STATUS_UPDATE', statuses: vs }).catch(() => { });
        } else if (tabId) {
          await setSession({ tabLiveInfo: liveInfo });
        }
        sendWs({
          type: 'AGENT_INBOX_READY',
          accountId: msg.accountId || local.rpa_account || resolvedEmail,
          tabId,
          email: resolvedEmail,
          provider: msg.provider || 'gmail',
          tabName: sender.tab?.title || resolvedEmail,
          inboxCount: msg.inboxCount || 0,
          draftCount: msg.draftCount || 0,
          sentCount: msg.sentCount || 0,
          spamCount: msg.spamCount || 0,
          isBlocked: Boolean(msg.isBlocked)
        });
        return sendResponse({ ok: true });
      }

      case 'GDS_SKIPPED': {
        const entry = { url: msg.url || '', tabId, ts: Date.now() };
        await setSession({ lastGdsSkipped: entry });
        sendWs({
          type: 'TASK_STATUS_UPDATE',
          tabId,
          status: 'GDS_SKIPPED',
          step: 'GDS Skipped',
          url: entry.url
        });
        return sendResponse({ ok: true, ...entry });
      }

      case 'REPORT_VERIFICATION_STATUS': {
        await recordVerificationStatus({ ...msg, tabId });
        return sendResponse({ ok: true });
      }

      case 'GET_VERIFICATION_STATUSES': {
        const ses = await getSession(['verificationStatuses']);
        return sendResponse({ ok: true, statuses: ses.verificationStatuses || {} });
      }

      case 'CLEAR_VERIFICATION_STATUSES': {
        await setSession({ verificationStatuses: {} });
        return sendResponse({ ok: true, statuses: {} });
      }

      case 'DISPATCH_STATUS':
      case 'TASK_STATUS_UPDATE': {
        const effectiveTabId = tabId || (Number.isInteger(Number(msg.tabId)) && Number(msg.tabId) > 0 ? Number(msg.tabId) : undefined);
        const [ses, local] = await Promise.all([
          getSession(['tabEmails', 'tabLiveInfo', 'verificationStatuses']),
          chrome.storage.local.get(['rpa_account', 'rpa_email'])
        ]);
        const resolvedEmail = msg.email || (effectiveTabId ? ses.tabEmails?.[effectiveTabId] : '') || local.rpa_email || '';
        const emailKey = resolvedEmail ? String(resolvedEmail).trim().toLowerCase() : '';
        const statusUpper = String(msg.status || '').toUpperCase();
        const isCompleted = statusUpper === 'SENT' || statusUpper === 'COMPLETED';
        const isFatalAccountError = /wrong\s*password|disabled|suspended|deleted|banned|limit for sending/i.test(
          String(msg.errorMessage || msg.step || '')
        );

        if (effectiveTabId) {
          const liveInfo = ses.tabLiveInfo || {};
          const nextTabStatus = isCompleted
            ? (statusUpper === 'COMPLETED' ? 'Completed' : 'Ready')
            : (statusUpper === 'FAILED' ? (msg.step || 'Error') : (msg.status || msg.step || 'Active'));
          liveInfo[effectiveTabId] = {
            ...(liveInfo[effectiveTabId] || {}),
            status: nextTabStatus,
            lastUpdated: Date.now()
          };
          await setSession({ tabLiveInfo: liveInfo });
        }

        if (emailKey && isCompleted) {
          const vs = ses.verificationStatuses || {};
          if (vs[emailKey] && vs[emailKey].severity !== 'fatal') {
            delete vs[emailKey];
            await setSession({ verificationStatuses: vs });
            broadcastPopupEvent({ action: 'VERIFICATION_STATUS_UPDATE', statuses: vs });
          }
        } else if (emailKey && (statusUpper === 'BLOCKED' || (statusUpper === 'FAILED' && isFatalAccountError))) {
          await recordVerificationStatus({
            email: resolvedEmail,
            tabId: effectiveTabId,
            statusText: msg.step || msg.errorMessage || msg.status,
            severity: isFatalAccountError ? 'fatal' : 'action',
            code: msg.step
          });
        }
        sendWs({
          type: 'TASK_STATUS_UPDATE',
          taskId: msg.taskId,
          accountId: msg.accountId || local.rpa_account || resolvedEmail,
          email: resolvedEmail,
          tabId: effectiveTabId,
          step: msg.step,
          status: msg.status,
          errorMessage: msg.errorMessage
        });
        return sendResponse({ ok: true });
      }

      case 'FOLDER_COUNTS_RESULT': {
        const [ses, local] = await Promise.all([
          getSession(['tabEmails', 'tabLiveInfo']),
          chrome.storage.local.get(['rpa_account', 'rpa_email'])
        ]);
        const resolvedEmail = msg.email || (tabId ? ses.tabEmails?.[tabId] : '') || local.rpa_email || '';
        if (tabId) {
          const liveInfo = ses.tabLiveInfo || {};
          liveInfo[tabId] = {
            ...(liveInfo[tabId] || {}),
            inboxCount: msg.inbox ?? 0,
            draftCount: msg.draft ?? 0,
            sentCount: msg.sent ?? 0,
            spamCount: msg.spam ?? 0,
            isBlocked: Boolean(msg.isBlocked),
            lastUpdated: Date.now()
          };
          await setSession({ tabLiveInfo: liveInfo });
        }
        sendWs({
          type: 'FOLDER_COUNTS_RESULT',
          tabId,
          accountId: msg.accountId || local.rpa_account || resolvedEmail,
          email: resolvedEmail,
          inbox: msg.inbox,
          draft: msg.draft,
          sent: msg.sent,
          spam: msg.spam,
          isBlocked: Boolean(msg.isBlocked)
        });
        return sendResponse({ ok: true });
      }

      case 'CAPTCHA_DETECTED': {
        const settings = await self.AutomationSettings.load();
        if (settings.notifyOnCaptcha && chrome.notifications) {
          chrome.notifications.create(`captcha_${tabId || Date.now()}`, {
            type: 'basic',
            iconUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
            title: 'Captcha Detected',
            message: `${msg.email || 'Account'} paused on security challenge.`
          });
        }
        await recordVerificationStatus({
          email: msg.email,
          accountId: msg.accountId,
          tabId,
          statusText: 'Captcha',
          severity: 'action',
          code: 'CAPTCHA'
        });
        sendWs({
          type: 'TASK_STATUS_UPDATE',
          accountId: msg.accountId || msg.email,
          tabId,
          status: 'BLOCKED',
          step: 'Captcha Required'
        });
        let closed = false;
        if (settings.closeOnCaptcha && !settings.disableTabCloseOnError && tabId) {
          await chrome.tabs.remove(tabId).catch(() => { });
          closed = true;
        }
        return sendResponse({ ok: true, settings, closed });
      }

      case 'CAPTCHA_RESOLVED': {
        const settings = await self.AutomationSettings.load();
        if (settings.notifyOnCaptcha && chrome.notifications) {
          chrome.notifications.create(`captcha_ok_${tabId || Date.now()}`, {
            type: 'basic',
            iconUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
            title: 'Captcha Solved',
            message: `${msg.email || 'Account'} continuing login.`
          });
        }
        if (msg.email) {
          const ses = await getSession(['verificationStatuses']);
          const vs = ses.verificationStatuses || {};
          delete vs[String(msg.email).trim().toLowerCase()];
          await setSession({ verificationStatuses: vs });
          chrome.runtime.sendMessage({ action: 'VERIFICATION_STATUS_UPDATE', statuses: vs }).catch(() => { });
        }
        return sendResponse({ ok: true });
      }

      // SMS Verification Pool Messages
      case 'SMS_POOL_SYNC': {
        const result = verificationPool.syncFromString(msg.raw || '');
        await saveVerificationPool();
        return sendResponse({ ok: true, result, stats: verificationPool.getStats(), items: verificationPool.toJSON() });
      }
      case 'SMS_POOL_STATE':
        return sendResponse({ ok: true, stats: verificationPool.getStats(), items: verificationPool.toJSON(), raw: verificationPool.toInputString() });
      case 'SMS_POOL_CLEAR':
        verificationPool = new self.Verification();
        await saveVerificationPool();
        return sendResponse({ ok: true, stats: verificationPool.getStats(), items: [] });
      case 'SMS_POOL_RESET_ERRORS':
        verificationPool.resetPermanentErrors();
        await saveVerificationPool();
        return sendResponse({ ok: true, stats: verificationPool.getStats(), items: verificationPool.toJSON() });
      case 'SMS_POOL_CLAIM': {
        const item = verificationPool.getNextAvailable(msg.email);
        await saveVerificationPool();
        if (tabId && msg.email) {
          const ses = await getSession(['tabEmails']);
          const te = ses.tabEmails || {};
          te[tabId] = msg.email;
          await setSession({ tabEmails: te });
        }
        return sendResponse({ ok: Boolean(item), item });
      }
      case 'SMS_POOL_VERIFY':
        verificationPool.markVerified(msg.phone);
        await saveVerificationPool();
        return sendResponse({ ok: true });
      case 'SMS_POOL_ERROR':
        verificationPool.markPermanentError(msg.phone, msg.error);
        await saveVerificationPool();
        return sendResponse({ ok: true });
      case 'SMS_POOL_RELEASE': {
        if (msg.phone) verificationPool.release(msg.phone);
        else if (msg.email) verificationPool.releaseByEmail(msg.email);
        await saveVerificationPool();
        return sendResponse({ ok: true });
      }
      case 'FETCH_SMS_OTP': {
        try {
          const resp = await fetch(msg.url);
          const text = await resp.text();
          const match = text.match(/[Gg][-\s]?(\d{6})/) || text.match(/\b(\d{6})\b/);
          return sendResponse({ ok: Boolean(match), code: match ? match[1] : null, body: text.slice(0, 500) });
        } catch (err) {
          return sendResponse({ ok: false, error: err.message });
        }
      }

      // Popup Controls
      case 'OPEN_TABS_GRID':
        return sendResponse({ ok: true, opened: await openTabsGrid(msg) });

      case 'GET_OPEN_TABS': {
        const [tabList, allBrowserTabs, ses, clientId] = await Promise.all([
          queryMailAndLoginTabs(),
          chrome.tabs.query({}).catch(() => []),
          getSession(['verificationStatuses']),
          getOrCreateClientId()
        ]);
        const totalBrowserTabs = allBrowserTabs.length;
        return sendResponse({
          ok: true,
          clientId,
          tabs: tabList,
          total: tabList.length,
          totalBrowserTabs,
          timestamp: Date.now(),
          statuses: ses.verificationStatuses || {}
        });
      }

      case 'GET_TOTAL_TABS': {
        const [tabList, allBrowserTabs] = await Promise.all([
          queryMailAndLoginTabs(),
          chrome.tabs.query({}).catch(() => [])
        ]);
        return sendResponse({
          ok: true,
          total: tabList.length,
          totalBrowserTabs: allBrowserTabs.length,
          timestamp: Date.now()
        });
      }

      case 'FOCUS_TAB': {
        if (msg.windowId) {
          markProgrammaticWindowMove(msg.windowId);
          await chrome.windows.update(Number(msg.windowId), { focused: true }).catch(() => { });
        }
        if (msg.tabId) await chrome.tabs.update(Number(msg.tabId), { active: true }).catch(() => { });
        return sendResponse({ ok: true });
      }

      case 'RELOAD_TAB': {
        if (msg.tabId) await chrome.tabs.reload(Number(msg.tabId)).catch(() => { });
        return sendResponse({ ok: true });
      }

      case 'CLOSE_TAB': {
        if (msg.tabId) await chrome.tabs.remove(Number(msg.tabId)).catch(() => { });
        return sendResponse({ ok: true });
      }

      case 'MAXIMIZE_TAB_WINDOW': {
        let winId = msg.windowId ? Number(msg.windowId) : null;
        if (!winId && msg.tabId) {
          const tab = await chrome.tabs.get(Number(msg.tabId)).catch(() => null);
          if (tab?.windowId) winId = tab.windowId;
        }
        if (winId) {
          markProgrammaticWindowMove(winId);
          await chrome.windows.update(winId, { state: 'maximized', focused: true }).catch(() => { });
        }
        return sendResponse({ ok: true, windowId: winId });
      }

      case 'PING_TABS': {
        const tabList = await queryMailAndLoginTabs();
        sendWs({
          type: 'PONG_TABS',
          tabs: tabList,
          timestamp: Date.now()
        }).catch(() => { });
        return sendResponse({
          ok: true,
          tabs: tabList,
          total: tabList.length,
          timestamp: Date.now()
        });
      }

      case 'REORDER_TABS': {
        const [allWindows, ses] = await Promise.all([
          chrome.windows.getAll({ populate: true }).catch(() => []),
          getSession(['pendingLogins', 'tabEmails'])
        ]);
        const pending = ses.pendingLogins || {};
        const emails = ses.tabEmails || {};
        const popupUrl = chrome.runtime.getURL('popup/popup.html');

        const mailItems = [];
        const winMetaById = new Map();
        let popupWindowId = null;
        for (const win of allWindows) {
          if (!win.tabs || win.tabs.length === 0) continue;
          if (win.tabs.some((t) => t.url && (t.url.startsWith(popupUrl) || t.url.includes('popup/popup.html')))) {
            if (win.focused || popupWindowId === null) popupWindowId = win.id;
            continue;
          }
          for (const t of win.tabs) {
            const u = t.url || t.pendingUrl || '';
            if (MAIL_AND_LOGIN_URL_REGEX.test(u) || Boolean(pending[t.id])) {
              const emailMatch = t.title?.match(/[\w.-]+@[\w.-]+\.\w+/)?.[0] || '';
              const email = (emails[t.id] || pending[t.id]?.email || emailMatch || '').toLowerCase();
              winMetaById.set(win.id, { left: win.left, top: win.top, state: win.state });
              mailItems.push({
                windowId: win.id,
                winState: win.state,
                tab: t,
                email,
                url: u
              });
            }
          }
        }

        mailItems.sort((a, b) => {
          if (a.email && b.email) {
            const cmp = a.email.localeCompare(b.email);
            if (cmp !== 0) return cmp;
          } else if (a.email && !b.email) {
            return -1;
          } else if (!a.email && b.email) {
            return 1;
          }
          if (a.windowId !== b.windowId) return Number(a.windowId) - Number(b.windowId);
          return Number(a.tab.id) - Number(b.tab.id);
        });

        const availW = Math.max(640, Number(msg.screenWidth || 1440));
        const availH = Math.max(520, Number(msg.screenHeight || 900));
        const count = mailItems.length;
        const uniqueWinCount = Math.max(1, new Set(mailItems.map((m) => m.windowId)).size);

        // Choose reorder anchor deterministically: honor a real user-dragged normal mail window,
        // else reuse the prior reorder anchor if a normal mail window still sits there (prevents
        // drift when tight screens wrap horizontally left of slot 0), otherwise anchor to the
        // top-left-most normal mail window (lowest top, left, id).
        let reorderAnchor = null;
        if (uniqueWinCount > 1) {
          let chosenMeta = null;
          if (lastMovedMailWindowId && winMetaById.has(lastMovedMailWindowId)) {
            const movedMeta = winMetaById.get(lastMovedMailWindowId);
            if (movedMeta && movedMeta.state === 'normal' && Number.isFinite(movedMeta.left) && Number.isFinite(movedMeta.top)) {
              chosenMeta = movedMeta;
            }
          }
          if (!chosenMeta && lastReorderAnchor && Number.isFinite(lastReorderAnchor.left) && Number.isFinite(lastReorderAnchor.top)) {
            const stillAnchored = Array.from(winMetaById.values()).some(
              (m) => m && m.state === 'normal' && m.left === lastReorderAnchor.left && m.top === lastReorderAnchor.top
            );
            if (stillAnchored) {
              chosenMeta = lastReorderAnchor;
            }
          }
          if (!chosenMeta) {
            const normalEntries = Array.from(winMetaById.entries()).filter(
              ([, meta]) => meta && meta.state === 'normal' && Number.isFinite(meta.left) && Number.isFinite(meta.top)
            );
            if (normalEntries.length > 0) {
              normalEntries.sort(([idA, a], [idB, b]) => {
                if (a.top !== b.top) return a.top - b.top;
                if (a.left !== b.left) return a.left - b.left;
                return Number(idA) - Number(idB);
              });
              chosenMeta = normalEntries[0][1];
            }
          }
          if (chosenMeta) {
            reorderAnchor = { left: chosenMeta.left, top: chosenMeta.top };
          }
        }

        const positionedWindows = new Set();
        const orderedWindowIds = [];
        let winSlot = 0;
        const windowTabIndex = new Map();

        // Pass 1: Restore non-normal windows and position all windows deterministically
        for (let i = 0; i < count; i++) {
          const item = mailItems[i];
          if (!positionedWindows.has(item.windowId)) {
            let left, top, w, h;
            if (msg.layout === 'tile') {
              const cols = Math.ceil(Math.sqrt(uniqueWinCount));
              const rows = Math.ceil(uniqueWinCount / cols);
              w = Math.max(480, Math.floor(availW / cols));
              h = Math.max(240, Math.floor(availH / rows));
              const col = winSlot % cols;
              const row = Math.floor(winSlot / cols);
              left = Math.max(0, Math.min(availW - w, col * w));
              top = Math.max(0, Math.min(availH - h, row * h));
            } else {
              const bounds = self.WindowLayout.computeStaggerWindowBounds({
                slotIndex: winSlot,
                ...(reorderAnchor ? { anchorLeft: reorderAnchor.left, anchorTop: reorderAnchor.top, includeAnchorAtSlotZero: true } : {}),
                availLeft: msg.availLeft,
                availTop: msg.availTop,
                screenWidth: msg.screenWidth,
                screenHeight: msg.screenHeight,
                hVal: msg.hVal,
                vVal: msg.vVal,
                hGap: msg.hGap ?? 10,
                vGap: msg.vGap ?? 10,
                baseX: msg.baseX,
                baseY: msg.baseY
              });
              left = bounds.left;
              top = bounds.top;
              w = bounds.width;
              h = bounds.height;
            }

            if (item.winState && item.winState !== 'normal') {
              markProgrammaticWindowMove(item.windowId);
              await chrome.windows.update(item.windowId, { state: 'normal' }).catch(() => { });
            }
            markProgrammaticWindowMove(item.windowId);
            await chrome.windows.update(item.windowId, {
              left,
              top,
              width: w,
              height: h,
              focused: false
            }).catch(() => { });
            positionedWindows.add(item.windowId);
            orderedWindowIds.push(item.windowId);
            winSlot += 1;
          }

          const targetIdx = windowTabIndex.get(item.windowId) || 0;
          windowTabIndex.set(item.windowId, targetIdx + 1);
          await chrome.tabs.move(item.tab.id, { index: targetIdx }).catch(() => { });
        }

        // Pass 2: Focus mail windows strictly in slot order (0 -> N-1) so OS Z-order
        // staircase matches the visual stagger/tile order on every reorder attempt.
        for (const winId of orderedWindowIds) {
          markProgrammaticWindowMove(winId);
          await chrome.windows.update(winId, { focused: true }).catch(() => { });
          await sleep(35);
        }

        // Never leave lastMovedMailWindowId pointing at the programmatic tail window;
        // persist reorderAnchor so repeat clicks remain idempotent even on tight-screen wraps.
        lastMovedMailWindowId = null;
        lastReorderAnchor = (msg.layout !== 'tile' && reorderAnchor)
          ? { left: reorderAnchor.left, top: reorderAnchor.top }
          : null;

        // Pass 3: Bring Control Browser popup back on top of the reordered mail staircase
        if (popupWindowId !== null) {
          await sleep(40);
          markProgrammaticWindowMove(popupWindowId);
          await chrome.windows.update(popupWindowId, { focused: true }).catch(() => { });
        }

        const refreshedTabs = await queryMailAndLoginTabs();
        sendWs({ type: 'PONG_TABS', tabs: refreshedTabs, total: refreshedTabs.length, timestamp: Date.now() }).catch(() => { });
        broadcastPopupEvent({ action: 'TABS_CHANGED', ts: Date.now() });

        return sendResponse({ ok: true, reordered: count });
      }

      case 'RELOAD_ALL_TABS': {
        const tabs = await chrome.tabs.query({}).catch(() => []);
        const mailTabs = tabs.filter((t) =>
          /mail\.google\.com|accounts\.google\.com|outlook\.(live|office|office365)\.com|login\.live\.com|login\.microsoftonline\.com|mail\.yahoo\.com|login\.yahoo\.com/i.test(t.url || '')
        );
        await Promise.all(mailTabs.map((t) => chrome.tabs.reload(t.id).catch(() => { })));
        return sendResponse({ ok: true, reloaded: mailTabs.length });
      }

      case 'CLOSE_ALL_MAIL_TABS': {
        const tabs = await chrome.tabs.query({}).catch(() => []);
        for (const t of tabs) {
          if (/google|outlook|yahoo|live\.com|microsoftonline/i.test(t.url || '')) {
            await chrome.tabs.remove(t.id).catch(() => { });
          }
        }
        lastMovedMailWindowId = null;
        lastReorderAnchor = null;
        return sendResponse({ ok: true });
      }

      case 'LOGOUT_ALL_ACCOUNTS': {
        lastLogoutAt = Date.now();
        const domains = [
          'google.com', 'gmail.com', 'accounts.google.com', 'mail.google.com', 'myaccount.google.com', 'accounts.youtube.com',
          'live.com', 'login.live.com', 'microsoftonline.com', 'outlook.com', 'outlook.live.com', 'outlook.office.com', 'outlook.office365.com',
          'office.com', 'office365.com',
          'yahoo.com', 'login.yahoo.com', 'mail.yahoo.com'
        ];
        const providerOrigins = [
          'https://mail.google.com',
          'https://accounts.google.com',
          'https://myaccount.google.com',
          'https://outlook.live.com',
          'https://outlook.office.com',
          'https://outlook.office365.com',
          'https://login.live.com',
          'https://login.microsoftonline.com',
          'https://mail.yahoo.com',
          'https://login.yahoo.com'
        ];
        const stores = await chrome.cookies.getAllCookieStores().catch(() => [{ id: undefined }]);
        const storeIds = stores.length > 0 ? stores.map((s) => s.id) : [undefined];
        const seenCookies = new Set();
        let removed = 0;

        for (const storeId of storeIds) {
          for (const domain of domains) {
            const baseQuery = { domain, ...(storeId ? { storeId } : {}) };
            // Query both unpartitioned and CHIPS partitioned cookies (with safe fallback)
            let list = [];
            try {
              const partList = await chrome.cookies.getAll({ ...baseQuery, partitionKey: {} });
              if (Array.isArray(partList)) list = partList;
            } catch {
              list = await chrome.cookies.getAll(baseQuery).catch(() => []);
            }
            // Also fetch unpartitioned explicitly if partitionKey query returned empty
            if (list.length === 0) {
              list = await chrome.cookies.getAll(baseQuery).catch(() => []);
            }

            const uniqueBatch = [];
            for (const c of (list || [])) {
              const partKeyStr = c.partitionKey ? JSON.stringify(c.partitionKey) : '';
              const key = `${c.storeId || ''}|${partKeyStr}|${c.domain || ''}|${c.path || '/'}|${c.name || ''}`;
              if (seenCookies.has(key)) continue;
              seenCookies.add(key);
              uniqueBatch.push(c);
            }

            await Promise.all(uniqueBatch.map((c) => {
              const proto = c.secure ? 'https' : 'http';
              const host = String(c.domain || domain).replace(/^\./, '');
              const url = `${proto}://${host}${c.path || '/'}`;
              removed += 1;
              const removeDetails = {
                url,
                name: c.name,
                ...(c.storeId ? { storeId: c.storeId } : {}),
                ...(c.partitionKey ? { partitionKey: c.partitionKey } : {})
              };
              return chrome.cookies.remove(removeDetails).catch(() => {
                // Retry without partitionKey if Chromium rejects it
                if (removeDetails.partitionKey) {
                  delete removeDetails.partitionKey;
                  return chrome.cookies.remove(removeDetails).catch(() => { });
                }
              });
            }));
          }
        }

        // Clear provider origin site data (localStorage, indexedDB, cacheStorage, serviceWorkers)
        // using browsingData permission while leaving unrelated origins untouched.
        if (chrome.browsingData?.remove) {
          try {
            await chrome.browsingData.remove(
              { origins: providerOrigins },
              { localStorage: true, indexedDB: true, cacheStorage: true, serviceWorkers: true }
            );
          } catch { }
        }

        const tabs = await chrome.tabs.query({}).catch(() => []);
        let redirected = 0;
        for (const t of tabs) {
          const url = t.url || t.pendingUrl || '';
          let targetLoginUrl = null;
          if (/mail\.google\.com|accounts\.google\.com|myaccount\.google\.com|gmail\.com/i.test(url)) {
            targetLoginUrl = 'https://accounts.google.com/Logout?continue=https%3A%2F%2Faccounts.google.com%2FServiceLogin%3Fservice%3Dmail';
          } else if (/outlook\.(live|office|office365)\.com|login\.live\.com|login\.microsoftonline\.com|live\.com/i.test(url)) {
            targetLoginUrl = 'https://login.live.com/logout.srf';
          } else if (/mail\.yahoo\.com|login\.yahoo\.com/i.test(url)) {
            targetLoginUrl = 'https://login.yahoo.com/account/logout';
          }
          if (targetLoginUrl) {
            await chrome.tabs.update(t.id, { url: targetLoginUrl }).catch(() => { });
            redirected += 1;
          }
        }

        for (const timer of pendingQueueTimers) clearTimeout(timer);
        pendingQueueTimers.clear();
        lastLogoutAt = Date.now();
        await chrome.alarms.clear('relay_login_queue').catch(() => { });
        await setSession({ pendingLogins: {}, tabEmails: {}, verificationStatuses: {}, tabLiveInfo: {}, loginQueue: null });
        broadcastPopupEvent({ action: 'VERIFICATION_STATUS_UPDATE', statuses: {} });
        const refreshedTabs = await queryMailAndLoginTabs();
        sendWs({ type: 'PONG_TABS', tabs: refreshedTabs, total: refreshedTabs.length, timestamp: Date.now() }).catch(() => { });
        broadcastPopupEvent({ action: 'TABS_CHANGED', ts: Date.now() });

        return sendResponse({ ok: true, removed, redirected });
      }

      case 'SET_STANDALONE_PROXY':
        return sendResponse({ ok: true, config: await applyStandaloneProxy(msg.proxy) });

      case 'START_LOGIN_QUEUE': {
        const res = await startLoginQueue({
          accounts: msg.accounts,
          gapSec: msg.gapSec,
          assignExistingTabs: msg.assignExistingTabs !== false,
          hGap: msg.hGap,
          vGap: msg.vGap,
          screenWidth: msg.screenWidth,
          screenHeight: msg.screenHeight,
          availLeft: msg.availLeft,
          availTop: msg.availTop
        });
        return sendResponse({ ok: true, ...res });
      }

      case 'GET_WS_STATUS':
        return sendResponse({
          ok: true,
          connected: Boolean(ws && ws.readyState === WebSocket.OPEN),
          wsUrl: currentWsUrl || DEFAULT_WS_URL,
          clientId: await getOrCreateClientId()
        });

      case 'LAUNCH_ISOLATED_ACCOUNTS': {
        const accountCount = Math.max(1, Array.isArray(msg.accounts) ? msg.accounts.length : 1);
        const timeoutMs = Math.max(60000, accountCount * 45000);
        const res = await sendWsRequest({
          type: 'LAUNCH_ISOLATED_ACCOUNTS',
          bulk: msg.bulk || '',
          accounts: msg.accounts || [],
          defaultProxy: msg.defaultProxy || '',
          headless: msg.headless,
          startUrl: msg.startUrl,
          ipCheckUrl: msg.ipCheckUrl,
          wsUrl: msg.wsUrl,
          hGap: msg.hGap,
          vGap: msg.vGap,
          screenWidth: msg.screenWidth,
          screenHeight: msg.screenHeight,
          availLeft: msg.availLeft,
          availTop: msg.availTop
        }, timeoutMs);
        return sendResponse(res);
      }

      default:
        return sendResponse({ ok: false, error: 'Unknown action' });
    }
  })().catch((err) => {
    try { sendResponse({ ok: false, error: err.message }); } catch { }
  });
  return true; // keep channel open for async response
});

// ── External Message Router (Direct Dashboard-to-Extension Wakeup) ───────────
if (chrome.runtime?.onMessageExternal) {
  chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
    (async () => {
      const action = msg?.action || msg?.type;
      if (action === 'GET_OPEN_TABS' || action === 'PING_TABS') {
        const [tabs, allBrowserTabs, clientId] = await Promise.all([
          queryMailAndLoginTabs(),
          chrome.tabs.query({}).catch(() => []),
          getOrCreateClientId()
        ]);
        const totalBrowserTabs = allBrowserTabs.length;
        await sendWs({
          type: 'PONG_TABS',
          clientId,
          tabs,
          total: tabs.length,
          totalBrowserTabs,
          timestamp: Date.now()
        }).catch(() => { });
        return sendResponse({
          ok: true,
          clientId,
          tabs,
          total: tabs.length,
          totalBrowserTabs,
          timestamp: Date.now()
        });
      }
      if (action === 'GET_TOTAL_TABS') {
        const [tabs, allBrowserTabs] = await Promise.all([
          queryMailAndLoginTabs(),
          chrome.tabs.query({}).catch(() => [])
        ]);
        return sendResponse({
          ok: true,
          total: tabs.length,
          totalBrowserTabs: allBrowserTabs.length,
          timestamp: Date.now()
        });
      }
      if (action === 'RELOAD_ALL_TABS') {
        const tabs = await chrome.tabs.query({}).catch(() => []);
        const mailTabs = tabs.filter((t) =>
          /mail\.google\.com|accounts\.google\.com|outlook\.(live|office|office365)\.com|login\.live\.com|login\.microsoftonline\.com|mail\.yahoo\.com|login\.yahoo\.com/i.test(t.url || '')
        );
        await Promise.all(mailTabs.map((t) => chrome.tabs.reload(t.id).catch(() => { })));
        return sendResponse({ ok: true, reloaded: mailTabs.length });
      }
      if (action === 'SYNC_SERVER_URL' || action === 'UPDATE_SETTINGS') {
        const targetWsUrl = msg.wsUrl || msg.settings?.wsUrl;
        if (targetWsUrl) {
          await chrome.storage.local.set({ wsUrl: targetWsUrl });
          connectWebSocket(targetWsUrl);
        }
        return sendResponse({ ok: true, wsUrl: targetWsUrl });
      }
      return sendResponse({ ok: false, error: 'Unknown external action' });
    })().catch((err) => {
      try { sendResponse({ ok: false, error: err.message }); } catch { }
    });
    return true; // keep channel open for async response
  });
}
