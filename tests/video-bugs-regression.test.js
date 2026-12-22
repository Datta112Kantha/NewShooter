'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const { createServer } = require('../src/server/app');
const { decodeFrames } = require('../src/server/wsHub');
const { PREDEFINED_TAG_CATALOG, processTags: serverProcessTags } = require('../src/core/tagEngine');
const extTags = require('../extension/lib/tag-processor');
const extLayout = require('../extension/lib/window-layout');
const srvLayout = require('../src/server/windowLayout');

function encodeMaskedClientFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const mask = crypto.randomBytes(4);
  let header;
  if (payload.length < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = 0x80 | payload.length;
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  }
  const masked = Buffer.from(payload);
  for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i % 4];
  return Buffer.concat([header, mask, masked]);
}

function connectRawWs(port, pathName = '/', extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const sock = net.createConnection({ host: '127.0.0.1', port }, () => {
      const lines = [
        `GET ${pathName} HTTP/1.1`,
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${key}`,
        'Sec-WebSocket-Version: 13'
      ];
      for (const [k, v] of Object.entries(extraHeaders)) lines.push(`${k}: ${v}`);
      lines.push('\r\n');
      sock.write(lines.join('\r\n'));
    });

    let upgraded = false;
    let buf = Buffer.alloc(0);
    const messages = [];
    const waiters = [];

    function dispatchFrames() {
      if (buf.length === 0) return;
      const { frames, remaining } = decodeFrames(buf);
      buf = remaining;
      for (const f of frames) {
        if (f.opcode !== 0x1) continue;
        const parsed = JSON.parse(f.payload.toString('utf8'));
        const wIdx = waiters.findIndex((w) => w.predicate(parsed));
        if (wIdx !== -1) {
          const waiter = waiters.splice(wIdx, 1)[0];
          clearTimeout(waiter.timer);
          waiter.resolve(parsed);
        } else {
          messages.push(parsed);
        }
      }
    }

    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const head = buf.subarray(0, idx).toString('latin1');
        if (!head.includes('101 Switching Protocols')) {
          sock.destroy();
          reject(new Error('WS upgrade failed: ' + head.split('\r\n')[0]));
          return;
        }
        upgraded = true;
        buf = buf.subarray(idx + 4);
        dispatchFrames();
        resolve({
          sock,
          messages,
          sendJson(obj) {
            sock.write(encodeMaskedClientFrame(JSON.stringify(obj)));
          },
          nextMessage(predicate = () => true, timeoutMs = 5000) {
            dispatchFrames();
            const existingIdx = messages.findIndex(predicate);
            if (existingIdx !== -1) {
              return Promise.resolve(messages.splice(existingIdx, 1)[0]);
            }
            return new Promise((res, rej) => {
              const timer = setTimeout(() => {
                const idx = waiters.findIndex((w) => w.resolve === res);
                if (idx !== -1) waiters.splice(idx, 1);
                rej(new Error('Timed out waiting for WS message'));
              }, timeoutMs);
              waiters.push({ predicate, resolve: res, timer });
            });
          },
          close() {
            for (const w of waiters) clearTimeout(w.timer);
            sock.destroy();
          }
        });
        return;
      }
      dispatchFrames();
    });

    sock.on('error', (err) => {
      if (!upgraded) reject(err);
    });
  });
}

function httpGetBuffer(port, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: urlPath, method: 'GET', headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, buffer: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

function httpPostJson(port, urlPath, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: urlPath,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': payload.length, ...headers }
    }, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c));
      res.on('end', () => {
        try { resolve({ statusCode: res.statusCode, json: JSON.parse(raw) }); }
        catch { resolve({ statusCode: res.statusCode, raw }); }
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function extractFileFromZip(zipBuf, targetRelPath) {
  let offset = 0;
  while (offset + 30 <= zipBuf.length) {
    const sig = zipBuf.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const method = zipBuf.readUInt16LE(offset + 8);
    const compSize = zipBuf.readUInt32LE(offset + 18);
    const nameLen = zipBuf.readUInt16LE(offset + 26);
    const extraLen = zipBuf.readUInt16LE(offset + 28);
    const name = zipBuf.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    const dataStart = offset + 30 + nameLen + extraLen;
    const dataBuf = zipBuf.subarray(dataStart, dataStart + compSize);
    if (name === targetRelPath) {
      return method === 8 ? zlib.inflateRawSync(dataBuf).toString('utf8') : dataBuf.toString('utf8');
    }
    offset = dataStart + compSize;
  }
  return null;
}

// ── Test 1: Bugs #1 & #5 — Hosted Server Config Injection + Multi-Profile Bulk Shoot ──
test('Bug #1 & #5: Downloaded extension ZIP bakes hosted Render WS URL and bulk SHOOT routes to ALL tabs across colliding multi-profile tabIds', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-video-bug15-'));
  const app = createServer({
    port: 0,
    dataDir: path.join(tmpDir, 'data'),
    profilesRoot: path.join(tmpDir, 'profiles')
  });
  const addr = await app.start(0, '127.0.0.1');

  try {
    // 1. Verify BOTH /api/download-extension AND /downloads/bin4ry-relay-extension.zip inject Render origin
    for (const dlPath of ['/api/download-extension', '/downloads/bin4ry-relay-extension.zip']) {
      const resp = await httpGetBuffer(addr.port, dlPath, {
        Host: 'shooter-yvt3.onrender.com',
        'X-Forwarded-Proto': 'https'
      });
      assert.equal(resp.statusCode, 200, `${dlPath} must return 200`);
      const cfgSrc = extractFileFromZip(resp.buffer, 'lib/server-config.js');
      assert.ok(cfgSrc, `${dlPath} ZIP must include lib/server-config.js`);
      assert.match(cfgSrc, /wsUrl:\s*"wss:\/\/shooter-yvt3\.onrender\.com"/);
      assert.match(cfgSrc, /httpUrl:\s*"https:\/\/shooter-yvt3\.onrender\.com"/);
      assert.match(cfgSrc, /baked:\s*true/);
    }

    // 2. Authenticate dashboard session
    const auth = app.store.authenticate('admfib7H', 'd9tQGJdZ77');
    const sid = auth.session.token || auth.session.id;
    const cookieHeader = { Cookie: `relay_sid=${sid}` };

    // 3. Connect TWO distinct Chrome profiles (prof_1 and prof_2) with COLLIDING Chrome tabIds (101, 102, 103)
    const prof1 = await connectRawWs(addr.port, '/ws/agent');
    const prof2 = await connectRawWs(addr.port, '/ws/agent');

    prof1.sendJson({ type: 'REGISTER_AGENT', clientId: 'prof_1', accountId: 'prof_1', email: '' });
    const reg1 = await prof1.nextMessage((m) => m.type === 'REGISTER_SUCCESS');
    assert.equal(reg1.ok, true);
    assert.ok(reg1.customTags && typeof reg1.customTags === 'object', 'REGISTER_SUCCESS must include customTags');

    prof2.sendJson({ type: 'REGISTER_AGENT', clientId: 'prof_2', accountId: 'prof_2', email: '' });
    const reg2 = await prof2.nextMessage((m) => m.type === 'REGISTER_SUCCESS');
    assert.equal(reg2.ok, true);

    prof1.sendJson({
      type: 'PONG_TABS',
      clientId: 'prof_1',
      tabs: [
        { tabId: 101, email: 'p1.a@gmail.com', provider: 'gmail', status: 'Ready', url: 'https://mail.google.com/mail/u/0/#inbox' },
        { tabId: 102, email: 'p1.b@gmail.com', provider: 'gmail', status: 'Ready', url: 'https://mail.google.com/mail/u/1/#inbox' },
        { tabId: 103, email: 'p1.c@gmail.com', provider: 'gmail', status: 'Ready', url: 'https://mail.google.com/mail/u/2/#inbox' }
      ]
    });
    prof2.sendJson({
      type: 'PONG_TABS',
      clientId: 'prof_2',
      tabs: [
        { tabId: 101, email: 'p2.a@gmail.com', provider: 'gmail', status: 'Ready', url: 'https://mail.google.com/mail/u/0/#inbox' },
        { tabId: 102, email: 'p2.b@gmail.com', provider: 'gmail', status: 'Ready', url: 'https://mail.google.com/mail/u/1/#inbox' },
        { tabId: 103, email: 'p2.c@gmail.com', provider: 'gmail', status: 'Ready', url: 'https://mail.google.com/mail/u/2/#inbox' }
      ]
    });

    for (let i = 0; i < 30; i++) {
      if (app.store.listOnlineTabs().length === 6) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const all6 = app.store.listOnlineTabs();
    assert.equal(all6.length, 6, `Both profiles' 3 colliding tabIds must coexist (expected 6, got ${all6.length})`);

    // 4. Load 6 recipients, allocate 1 per tab, save compose, and fire BULK SHOOT
    await httpPostJson(addr.port, '/V3/relayCommandApi.php', {
      action: 'addData',
      data: 'r1@ex.com\nr2@ex.com\nr3@ex.com\nr4@ex.com\nr5@ex.com\nr6@ex.com'
    }, cookieHeader);
    await httpPostJson(addr.port, '/V3/relayCommandApi.php', {
      action: 'allocateData',
      recordsPerTab: 1
    }, cookieHeader);
    await httpPostJson(addr.port, '/V3/relayCommandApi.php', {
      action: 'saveCompose',
      subject: 'Hello {firstname} #{orderno}',
      body: '<p>Total: {grandtotal}</p>'
    }, cookieHeader);

    const p1Dispatches = [];
    const p2Dispatches = [];
    const collect3 = async (client, out) => {
      for (let i = 0; i < 3; i++) {
        out.push(await client.nextMessage((m) => m.type === 'EXECUTE_DISPATCH', 4000));
      }
    };
    const waitAll = Promise.all([collect3(prof1, p1Dispatches), collect3(prof2, p2Dispatches)]);

    const shootRes = await httpPostJson(addr.port, '/V3/relayCommandApi.php', { action: 'shoot' }, cookieHeader);
    assert.equal(shootRes.statusCode, 200);
    assert.equal(shootRes.json.ok, true);
    assert.equal(shootRes.json.queuedTasks, 6);

    await waitAll;
    assert.equal(p1Dispatches.length, 3, 'Profile 1 must receive EXECUTE_DISPATCH for all 3 of its tabs');
    assert.equal(p2Dispatches.length, 3, 'Profile 2 must receive EXECUTE_DISPATCH for all 3 of its tabs');
    assert.deepEqual(p1Dispatches.map((d) => d.tabId).sort((a, b) => a - b), [101, 102, 103]);
    assert.deepEqual(p2Dispatches.map((d) => d.tabId).sort((a, b) => a - b), [101, 102, 103]);
    assert.ok(p1Dispatches.every((d) => d.tagsResolved === true));

    // No tab should be stuck in 'Queued (No Ext)'
    const afterShootTabs = app.store.listOnlineTabs();
    assert.ok(
      afterShootTabs.every((t) => t.status !== 'Queued (No Ext)'),
      `No tab should be Queued (No Ext), got: ${JSON.stringify(afterShootTabs.map((t) => [t.key, t.status]))}`
    );

    // 5. Closing tab 103 in prof_1 prunes ONLY prof_1:tab_103, leaving prof_2:tab_103 intact
    prof1.sendJson({
      type: 'PONG_TABS',
      clientId: 'prof_1',
      tabs: [
        { tabId: 101, email: 'p1.a@gmail.com', provider: 'gmail', status: 'Ready' },
        { tabId: 102, email: 'p1.b@gmail.com', provider: 'gmail', status: 'Ready' }
      ]
    });
    for (let i = 0; i < 30; i++) {
      if (app.store.listOnlineTabs().length === 5) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(app.store.listOnlineTabs().length, 5);
    assert.ok(app.store.listOnlineTabs().some((t) => t.clientId === 'prof_2' && t.tabId === 103));

    // 6. Disconnecting prof_1 marks ALL of prof_1's tabs offline while prof_2 stays active
    prof1.close();
    for (let i = 0; i < 30; i++) {
      const p1Tabs = app.store.listOnlineTabs().filter((t) => t.clientId === 'prof_1');
      if (p1Tabs.every((t) => t.isActive === false && t.status === 'Offline')) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const p1TabsFinal = app.store.listOnlineTabs().filter((t) => t.clientId === 'prof_1');
    const p2TabsFinal = app.store.listOnlineTabs().filter((t) => t.clientId === 'prof_2');
    assert.equal(p1TabsFinal.length, 2);
    assert.ok(p1TabsFinal.every((t) => t.isActive === false && t.status === 'Offline'));
    assert.equal(p2TabsFinal.length, 3);
    assert.ok(p2TabsFinal.every((t) => t.isActive === true));

    prof2.close();
  } finally {
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ── Test 2: Bug #4 — Full 63-Tag Extension Parity + WS Custom Tag Sync + /api/tags/preview ──
test('Bug #4: extension/lib/tag-processor.js resolves all 63 predefined tags + custom tags, WS syncs TAGS_UPDATED to agents, and /api/tags/preview evaluates dynamically', async () => {
  // 1. Every single one of the 63 catalog tags resolves cleanly in extension/lib/tag-processor.js
  assert.equal(PREDEFINED_TAG_CATALOG.length, 63);
  const allTagTemplate = PREDEFINED_TAG_CATALOG.map((t) => `${t.key}`).join(' | ');
  const extEvaluated = extTags.processTags('alice.smith@example.com', allTagTemplate, {
    senderName: 'Billing Desk',
    customTags: {
      '{status}': { values: ['Approved', 'Verified'], type: 'sequential' },
      '{price}': { values: ['$99', '$149'], type: 'random' },
      '{nested}': { values: ['{status} for {company}'], type: 'static' }
    },
    tagCounters: {}
  });
  assert.doesNotMatch(
    extEvaluated,
    /\{[^{}]+\}/,
    `All 63 predefined tags must resolve in extension/lib/tag-processor.js; leftover: ${extEvaluated.match(/\{[^{}]+\}/g)}`
  );

  // Case-insensitive + custom tag sequential/random/nested + CSS style preservation
  const counters = {};
  const htmlTemplate = '<style>.box { color: red; }</style><p>{Hi|Hello} {FIRSTNAME}, {sendername}: {status} {price} {nested} #{random_digit}{10-99}</p>';
  const pass1 = extTags.processTags('bob@example.com', htmlTemplate, {
    senderName: 'Support Team',
    customTags: {
      '{status}': { values: ['Alpha', 'Beta'], type: 'sequential' },
      '{price}': { values: ['$10'], type: 'static' },
      '{nested}': { values: ['Code:{status}'], type: 'static' }
    },
    tagCounters: counters
  });
  assert.ok(pass1.includes('<style>.box { color: red; }</style>'), 'CSS <style> block must be preserved verbatim');
  assert.ok(pass1.includes('Support Team'));
  assert.ok(pass1.includes('Alpha'));
  assert.ok(pass1.includes('$10'));
  assert.ok(pass1.includes('Code:Alpha'));
  assert.doesNotMatch(pass1.replace(/<style>[\s\S]*?<\/style>/, ''), /\{[^{}]+\}/);

  const pass2 = extTags.processTags('bob@example.com', '{status}', {
    customTags: { '{status}': { values: ['Alpha', 'Beta'], type: 'sequential' } },
    tagCounters: counters
  });
  assert.equal(pass2, 'Beta', 'Sequential custom tag counter must advance to second value');

  // Verify server engine also handles case-insensitive built-in keys cleanly
  const srvCase = serverProcessTags('bob@example.com', '{sendername} {GRANDTOTAL}', { senderName: 'Ops' });
  assert.match(srvCase, /^Ops \$\d+\.\d{2}$/);

  // 2. Server broadcasts TAGS_UPDATED to agents & /api/tags/preview evaluates dynamically
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-video-bug4-'));
  const app = createServer({
    port: 0,
    dataDir: path.join(tmpDir, 'data'),
    profilesRoot: path.join(tmpDir, 'profiles')
  });
  const addr = await app.start(0, '127.0.0.1');

  try {
    const auth = app.store.authenticate('admfib7H', 'd9tQGJdZ77');
    const sid = auth.session.token || auth.session.id;
    const cookieHeader = { Cookie: `relay_sid=${sid}` };

    const agent = await connectRawWs(addr.port, '/ws/agent');
    agent.sendJson({ type: 'REGISTER_AGENT', clientId: 'prof_tag_sync' });
    await agent.nextMessage((m) => m.type === 'REGISTER_SUCCESS');

    const waitTagBroadcast = agent.nextMessage((m) => m.type === 'TAGS_UPDATED');
    const createRes = await httpPostJson(addr.port, '/V3/tags/tags.php', {
      name: 'promo',
      values: ['SAVE20', 'VIP50'],
      type: 'random'
    }, cookieHeader);
    assert.equal(createRes.statusCode, 200);
    const tagMsg = await waitTagBroadcast;
    assert.ok(tagMsg.customTags['{promo}'], 'Connected extension agent must receive TAGS_UPDATED with new custom tag');

    const previewRes = await httpPostJson(addr.port, '/api/tags/preview', {
      template: '{Hello|Hi} {name} #{orderno} {grandtotal} {promo} {random_digit} {100-999}'
    }, cookieHeader);
    assert.equal(previewRes.statusCode, 200);
    assert.equal(previewRes.json.ok, true);
    assert.doesNotMatch(previewRes.json.output, /\{[^{}]+\}/);
    assert.match(previewRes.json.output, /(SAVE20|VIP50)/);

    agent.close();
  } finally {
    await app.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ── Test 3: Bug #2 — Anchored Cascade Geometry (Profile 1 Top-Left & Profile 2 Center-Right) ──
test('Bug #2: Window layout anchors tightly to user window without (36,50) jump or left-edge teleport wrap', () => {
  // Profile 1: User drags Window #1 to (14, 15) and opens 9 more at H=10px, V=10px
  const p1 = [];
  for (let i = 0; i < 9; i++) {
    const b = extLayout.computeStaggerWindowBounds({
      slotIndex: i,
      anchorLeft: 14,
      anchorTop: 15,
      hGap: 10,
      vGap: 10,
      screenWidth: 1440,
      screenHeight: 900
    });
    assert.deepEqual(b, srvLayout.computeStaggerWindowBounds({
      slotIndex: i,
      anchorLeft: 14,
      anchorTop: 15,
      hGap: 10,
      vGap: 10,
      screenWidth: 1440,
      screenHeight: 900
    }));
    p1.push(b);
  }
  assert.deepEqual(p1[0], { left: 29, top: 35, width: 500, height: 400 });
  assert.deepEqual(p1[1], { left: 44, top: 55, width: 500, height: 400 });
  assert.deepEqual(p1[8], { left: 149, top: 195, width: 500, height: 400 });

  // Profile 2: User drags Window #1 to center (620, 15) and opens 15 more at H=10px, V=10px
  for (let i = 0; i < 15; i++) {
    const b = extLayout.computeStaggerWindowBounds({
      slotIndex: i,
      anchorLeft: 620,
      anchorTop: 15,
      hGap: 10,
      vGap: 10,
      screenWidth: 1440,
      screenHeight: 900
    });
    assert.ok(b.left >= 620, `Profile 2 window #${i + 2} must NOT teleport to left edge (got left=${b.left})`);
    assert.equal(b.left, 620 + (i + 1) * 15);
    assert.equal(b.top, 15 + (i + 1) * 20);
  }

  // Reorder anchor preservation (includeAnchorAtSlotZero: true keeps Window #1 at anchor)
  const r0 = extLayout.computeStaggerWindowBounds({
    slotIndex: 0,
    anchorLeft: 620,
    anchorTop: 15,
    includeAnchorAtSlotZero: true,
    hGap: 10,
    vGap: 10,
    screenWidth: 1440,
    screenHeight: 900
  });
  const r1 = extLayout.computeStaggerWindowBounds({
    slotIndex: 1,
    anchorLeft: 620,
    anchorTop: 15,
    includeAnchorAtSlotZero: true,
    hGap: 10,
    vGap: 10,
    screenWidth: 1440,
    screenHeight: 900
  });
  assert.deepEqual(r0, { left: 620, top: 15, width: 500, height: 400 });
  assert.deepEqual(r1, { left: 635, top: 35, width: 500, height: 400 });
});

// ── Test 4: Bug #6 & Bonus — Manifest browsingData + Zero-CDP gds-driver check ──
test('Bug #6 & Bonus: manifest declares browsingData permission and gds-driver / gmail-driver do not call CDP', () => {
  const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../extension/manifest.json'), 'utf8'));
  assert.ok(manifest.permissions.includes('browsingData'), 'manifest.json must declare browsingData permission');
  assert.ok(manifest.permissions.includes('cookies'), 'manifest.json must declare cookies permission');

  const gdsSrc = fs.readFileSync(path.resolve(__dirname, '../extension/content/gds-driver.js'), 'utf8');
  assert.equal(gdsSrc.includes('cdpClickElement'), false, 'gds-driver.js must use native DOM clicks, not CDP');

  const gmailSrc = fs.readFileSync(path.resolve(__dirname, '../extension/content/gmail-driver.js'), 'utf8');
  assert.equal(gmailSrc.includes('cdpClickElement'), false, 'gmail-driver.js must use native DOM clicks, not CDP');
  assert.equal(gmailSrc.includes('CDP_ENTER'), false, 'gmail-driver.js must not invoke CDP_ENTER');
});
