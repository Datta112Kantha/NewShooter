(function (g) {
  'use strict';

  const FIRST_NAMES = [
    'Jane', 'John', 'Alex', 'Morgan', 'Taylor', 'Jordan', 'Emily', 'Daniel', 'Sophia', 'Liam',
    'Olivia', 'Noah', 'Ava', 'Ethan', 'Mia', 'Lucas', 'Chloe', 'Mason', 'Harper', 'Logan'
  ];

  const LAST_NAMES = [
    'Doe', 'Smith', 'Johnson', 'Williams', 'Brown', 'Jones', 'Garcia', 'Miller', 'Davis', 'Rodriguez',
    'Martinez', 'Hernandez', 'Lopez', 'Gonzalez', 'Wilson', 'Anderson', 'Thomas', 'Taylor', 'Moore', 'Jackson'
  ];

  const JOB_TITLES = [
    'Account Executive', 'Operations Manager', 'Product Lead', 'Solutions Architect', 'Customer Success Specialist',
    'Billing Coordinator', 'Senior Analyst', 'Technical Director', 'Finance Associate', 'Support Lead'
  ];

  const COMPANIES = [
    'Northstar Digital', 'Apex Commerce', 'BlueRidge Logistics', 'Cloudcrest Labs', 'Summit Retail Group',
    'Meridian Services', 'Horizon Supply Co.', 'Evergreen Partners', 'Pinnacle Cloud', 'Vanguard Systems'
  ];

  const DOMAINS = [
    'northstardigital.example', 'apexcommerce.example', 'blueridge.example', 'cloudcrest.example', 'summitretail.example'
  ];

  const PRODUCTS = [
    'Cloud Workspace Suite', 'Enterprise Relay Plan', 'Smart Analytics Module', 'Priority Support Pack',
    'Managed Backup Vault', 'Compliance Audit Toolkit', 'Dedicated IP Add-on', 'Pro Automation Bundle'
  ];

  const CATEGORIES = ['Software', 'Cloud Services', 'Subscription', 'Digital Tools', 'Enterprise'];
  const DEPARTMENTS = ['Billing', 'Customer Support', 'Technical Support', 'Sales', 'Account Management'];
  const PLANS = ['Basic', 'Starter', 'Professional', 'Business', 'Enterprise'];
  const CARRIERS = ['FedEx', 'UPS', 'USPS', 'DHL', 'OnTrac'];
  const PAY_METHODS = ['Credit Card', 'Debit Card', 'PayPal', 'Bank Transfer', 'Apple Pay', 'Google Pay'];
  const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD'];
  const STREETS = [
    '412 Oakwood Ave', '742 Evergreen Terrace', '1180 Market St', '590 Cedar Lane', '205 Pinecrest Blvd', '88 Harbor Way'
  ];
  const CITIES = ['Austin', 'Seattle', 'Denver', 'Chicago', 'Boston', 'Phoenix', 'Atlanta', 'Portland'];
  const STATES = ['TX', 'WA', 'CO', 'IL', 'MA', 'AZ', 'GA', 'OR'];
  const COUNTRIES = ['United States', 'Canada', 'United Kingdom', 'Australia', 'Germany'];

  function randInt(min, max) {
    const lo = Math.ceil(Math.min(min, max));
    const hi = Math.floor(Math.max(min, max));
    return Math.floor(Math.random() * (hi - lo + 1)) + lo;
  }

  function pick(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  }

  function randomDigits(len) {
    let out = '';
    for (let i = 0; i < len; i++) out += String(randInt(0, 9));
    return out;
  }

  function randomAlphaNum(len) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let out = '';
    for (let i = 0; i < len; i++) out += chars[Math.floor(Math.random() * chars.length)];
    return out;
  }

  function generateUuid() {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
      }
    } catch { }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = Math.floor(Math.random() * 16);
      const v = c === 'x' ? r : ((r & 0x3) | 0x8);
      return v.toString(16);
    });
  }

  /**
   * Evaluate spintax expressions like `{Hello|Hi|Hey {there|friend}}`.
   * Preserves `<style>...</style>` CSS blocks and ignores `{key: value}` rules without `|`.
   */
  function resolveSpintax(input) {
    let text = String(input ?? '');
    if (!text.includes('{') || !text.includes('|')) return text;

    const styleBlocks = [];
    text = text.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (match) => {
      const token = `__NEWSHOOTER_STYLE_BLOCK_${styleBlocks.length}__`;
      styleBlocks.push(match);
      return token;
    });

    let passes = 0;
    const innermostRe = /\{([^{}]*\|[^{}]*)\}/g;
    while (passes < 12 && innermostRe.test(text)) {
      innermostRe.lastIndex = 0;
      text = text.replace(innermostRe, (_, inner) => {
        const opts = inner.split('|');
        return opts[Math.floor(Math.random() * opts.length)];
      });
      passes++;
    }

    for (let i = 0; i < styleBlocks.length; i++) {
      text = text.replace(`__NEWSHOOTER_STYLE_BLOCK_${i}__`, styleBlocks[i]);
    }
    return text;
  }

  function buildBuiltinTagValues(recipientEmail, senderName = '') {
    const cleanEmail = String(recipientEmail || '').trim();
    const user = cleanEmail.includes('@') ? cleanEmail.split('@')[0] : cleanEmail;

    const firstName = pick(FIRST_NAMES);
    const lastName = pick(LAST_NAMES);
    const fullName = `${firstName} ${lastName}`;
    const domain = pick(DOMAINS);
    const now = new Date();

    const plusDays = (days) => {
      const d = new Date(now);
      d.setDate(d.getDate() + days);
      return d;
    };
    const fmtLong = (d) => d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
    const fmtShort = (d) => d.toLocaleDateString('en-US');
    const fmtTime24 = (d) => d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });

    const qty = randInt(2, 4);
    const maxUnit = Number((400 / (4 * 1.08)).toFixed(2));
    const unitPrice = Number((70.99 + Math.random() * (maxUnit - 70.99)).toFixed(2));
    const subtotal = Number((qty * unitPrice).toFixed(2));
    const tax = Number((subtotal * 0.08).toFixed(2));
    const grandTotal = (subtotal + tax).toFixed(2);
    const cityIdx = randInt(0, CITIES.length - 1);

    return {
      '{email}': cleanEmail,
      '{user}': user,
      '{name}': fullName,
      '{firstname}': firstName,
      '{lastname}': lastName,
      '{salutation}': pick(['Mr.', 'Ms.', 'Mrs.', 'Dr.']),
      '{jobtitle}': pick(JOB_TITLES),
      '{senderName}': senderName || 'Relay Sender',
      '{greet}': pick(['Hi', 'Hello', 'Dear', 'Good day', 'Greetings']),
      '{closing}': pick(['Best regards', 'Kind regards', 'Sincerely', 'Thank you', 'Warm regards', 'With appreciation']),
      '{company}': pick(COMPANIES),
      '{department}': pick(DEPARTMENTS),
      '{supportemail}': `support@${domain}`,
      '{website}': `https://${domain}`,
      '{orderno}': randomDigits(10),
      '{orderid}': pick(['Order ID', 'Order Number', 'Order No', 'Order Id', 'Order #', 'Order Ref']),
      '{refno}': randomAlphaNum(6),
      '{product}': pick(['Item', 'Product', 'Service', 'Product Name', 'Description']),
      '{productname}': pick(PRODUCTS),
      '{category}': pick(CATEGORIES),
      '{sku}': `SKU-${randomAlphaNum(8)}`,
      '{qty}': String(qty),
      '{unitprice}': `$${unitPrice.toFixed(2)}`,
      '{subtotal}': `$${subtotal.toFixed(2)}`,
      '{tax}': `$${tax.toFixed(2)}`,
      '{amount}': `$${randInt(250, 400)}`,
      '{grandtotal}': `$${grandTotal}`,
      '{total}': pick(['Total', 'Total Amount', 'Grand Total', 'Balance', 'Final Amount']),
      '{currency}': pick(CURRENCIES),
      '{discount}': `${randInt(5, 30)}%`,
      '{paymethod}': pick(PAY_METHODS),
      '{cardlast4}': randomDigits(4),
      '{transid}': `TXN-${randomAlphaNum(10)}`,
      '{accountno}': `ACC-${randomDigits(8)}`,
      '{plan}': pick(PLANS),
      '{memberid}': `MBR-${randomDigits(7)}`,
      '{time}': pick(['period', 'term', 'duration', 'cycle']),
      '{renewaldate}': fmtLong(plusDays(30)),
      '{trialends}': fmtLong(plusDays(7)),
      '{date}': fmtShort(now),
      '{longdate}': fmtLong(now),
      '{tomorrow}': fmtLong(plusDays(1)),
      '{expiry}': fmtLong(plusDays(30)),
      '{time24}': fmtTime24(now),
      '{year}': String(now.getFullYear()),
      '{rtime}': pick(['24 hours', '48 hours', '2 business days', '24-48 hours', '1-2 business days']),
      '{resbytime}': fmtLong(plusDays(1)),
      '{tracking}': randomAlphaNum(12),
      '{carrier}': pick(CARRIERS),
      '{estdelivery}': fmtLong(plusDays(7)),
      '{ticket}': `TKT-${randomDigits(7)}`,
      '{caseno}': `CASE-${randomDigits(6)}`,
      '{phone}': `+1 (${randInt(200, 899)}) 555-${randomDigits(4)}`,
      '{address}': pick(STREETS),
      '{city}': CITIES[cityIdx],
      '{state}': STATES[cityIdx],
      '{country}': pick(COUNTRIES),
      '{zip}': String(randInt(10001, 99500)),
      '{ip}': `198.51.${randInt(1, 254)}.${randInt(2, 254)}`,
      '{uuid}': generateUuid(),
      '{url}': `https://${domain}/portal/${randomAlphaNum(6).toLowerCase()}`
    };
  }

  function normalizeCustomTagDef(rawDef) {
    if (typeof rawDef === 'string') {
      return { values: [rawDef], type: 'static' };
    }
    if (Array.isArray(rawDef)) {
      return { values: rawDef.map(String), type: 'random' };
    }
    if (rawDef && typeof rawDef === 'object' && Array.isArray(rawDef.values)) {
      return { values: rawDef.values.map(String), type: rawDef.type || 'sequential' };
    }
    return null;
  }

  function resolveCustomTagValue(tagKey, resolvedMap, lowerLookup, normalizedCustom, tagCounters, visited = new Set()) {
    if (Object.prototype.hasOwnProperty.call(resolvedMap, tagKey)) {
      return resolvedMap[tagKey];
    }
    if (visited.has(tagKey)) {
      return tagKey; // Cycle protection
    }

    const def = normalizedCustom[tagKey];
    if (!def || def.values.length === 0) {
      return tagKey;
    }

    let chosen;
    if (def.type === 'random') {
      chosen = String(pick(def.values));
    } else if (def.type === 'static') {
      chosen = String(def.values[0] ?? '');
    } else {
      const cur = Number(tagCounters[tagKey] || 0);
      chosen = String(def.values[cur % def.values.length]);
      tagCounters[tagKey] = cur + 1;
    }

    const nextVisited = new Set(visited);
    nextVisited.add(tagKey);

    chosen = resolveSpintax(chosen);
    chosen = chosen.replace(/\{[^{}]+\}/g, (nestedKey) => {
      if (Object.prototype.hasOwnProperty.call(normalizedCustom, nestedKey)) {
        return resolveCustomTagValue(nestedKey, resolvedMap, lowerLookup, normalizedCustom, tagCounters, nextVisited);
      }
      if (Object.prototype.hasOwnProperty.call(resolvedMap, nestedKey)) {
        return resolvedMap[nestedKey];
      }
      const lowerNested = nestedKey.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(lowerLookup, lowerNested)) {
        return lowerLookup[lowerNested];
      }
      return nestedKey;
    });

    resolvedMap[tagKey] = chosen;
    lowerLookup[tagKey.toLowerCase()] = chosen;
    return chosen;
  }

  /**
   * Resolve Spintax + all 63 Built-in Faker Tags + `{min-max}` ranges + Custom sequential/random/static tags.
   * 100% parity with src/core/tagEngine.js.
   */
  function processTags(recipientEmail, payload, options = {}) {
    const rawCustom = options.customTags || options.tagsData || options.tags || {};
    const tagCounters = options.tagCounters || {};
    const senderName = options.senderName || '';
    const exclude = new Set(Array.isArray(options.exclude) ? options.exclude : []);
    const excludeFn = typeof options.excludeFn === 'function' ? options.excludeFn : null;
    const cache = options.cache && typeof options.cache === 'object' ? options.cache : null;

    if (cache) {
      cache.tags = cache.tags || {};
      cache.ranges = cache.ranges || {};
    }

    const resolvedMap = buildBuiltinTagValues(recipientEmail, senderName);
    if (cache) {
      Object.assign(resolvedMap, cache.tags);
    }

    const lowerLookup = {};
    for (const [k, v] of Object.entries(resolvedMap)) {
      lowerLookup[k.toLowerCase()] = v;
    }

    const normalizedCustom = {};
    for (const [rawKey, rawDef] of Object.entries(rawCustom || {})) {
      const def = normalizeCustomTagDef(rawDef);
      if (!def || def.values.length === 0) continue;
      let key = String(rawKey).trim();
      if (!key.startsWith('{')) key = `{${key}}`;
      normalizedCustom[key] = def;
    }

    for (const tagKey of Object.keys(normalizedCustom)) {
      if (cache && Object.prototype.hasOwnProperty.call(cache.tags, tagKey)) {
        resolvedMap[tagKey] = cache.tags[tagKey];
        lowerLookup[tagKey.toLowerCase()] = cache.tags[tagKey];
        continue;
      }
      delete resolvedMap[tagKey];
      resolveCustomTagValue(tagKey, resolvedMap, lowerLookup, normalizedCustom, tagCounters, new Set());
    }

    if (cache) {
      Object.assign(cache.tags, resolvedMap);
    }

    const rangeCache = cache ? cache.ranges : {};

    function replaceToken(tok) {
      const lower = tok.toLowerCase();
      if (lower === '{random_digit}' || lower === '{digit}') {
        return String(randInt(0, 9));
      }
      if (Object.prototype.hasOwnProperty.call(resolvedMap, tok)) {
        return resolvedMap[tok];
      }
      if (Object.prototype.hasOwnProperty.call(lowerLookup, lower)) {
        return lowerLookup[lower];
      }
      const rangeMatch = tok.match(/^\{\s*(\d+)\s*-\s*(\d+)\s*\}$/);
      if (rangeMatch) {
        let min = parseInt(rangeMatch[1], 10);
        let max = parseInt(rangeMatch[2], 10);
        if (min > max) [min, max] = [max, min];
        const cacheKey = `${min}-${max}`;
        if (!(cacheKey in rangeCache)) {
          rangeCache[cacheKey] = randInt(min, max);
        }
        return String(rangeCache[cacheKey]);
      }
      return tok;
    }

    function walk(val, fieldKey = null) {
      if (fieldKey !== null) {
        if (exclude.has(fieldKey)) return val;
        if (excludeFn && excludeFn(fieldKey, val)) return val;
      }
      if (typeof val === 'string') {
        const styles = [];
        let safeStr = val.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, (m) => {
          const idx = styles.length;
          styles.push(m);
          return `__NEWSHOOTER_CSS_${idx}__`;
        });
        safeStr = resolveSpintax(safeStr);
        safeStr = safeStr.replace(/\{[^{}]+\}/g, replaceToken);
        for (let i = 0; i < styles.length; i++) {
          safeStr = safeStr.replace(`__NEWSHOOTER_CSS_${i}__`, styles[i]);
        }
        return safeStr;
      }
      if (Array.isArray(val)) return val.map((item) => walk(item, fieldKey));
      if (val && typeof val === 'object') {
        const out = {};
        for (const k of Object.keys(val)) out[k] = walk(val[k], k);
        return out;
      }
      return val;
    }

    return walk(payload);
  }

  const api = {
    resolveSpintax,
    processTags,
    buildBuiltinTagValues
  };

  g.NewShooterTags = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this));
