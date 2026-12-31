/**
 * Steam Toolkit — Shared Utilities
 *
 * Centralizes DOM creation, delay/abort helpers, Steam currency tables,
 * price parsing/formatting, and Steam Community Market orderbook/fallback lookups.
 * Safe in both background scripts (no document) and content scripts.
 */

const SBT_Utils = (() => {
  'use strict';

  const CURRENCY_SYMBOLS = {
    1: '$',        // USD
    2: '\u00A3',   // GBP £
    3: '\u20AC',   // EUR €
    4: 'CHF',      // CHF
    5: '\u20BD',   // RUB ₽
    6: 'z\u0142',  // PLN zł
    7: 'R$',       // BRL
    8: '\u00A5',   // JPY ¥
    9: 'kr',       // NOK
    10: 'Rp',      // IDR
    11: 'RM',      // MYR
    12: '\u20B1',  // PHP ₱
    13: 'S$',      // SGD
    14: '\u0E3F',  // THB ฿
    15: '\u20AB',  // VND ₫
    16: '\u20A9',  // KRW ₩
    17: 'TL',      // TRY
    18: '\u20B4',  // UAH ₴
    19: 'Mex$',    // MXN
    20: 'CDN$',    // CAD
    21: 'A$',      // AUD
    22: 'NZ$',     // NZD
    23: 'CN\u00A5',// CNY
    24: '\u20B9',  // INR ₹
    25: 'CLP$',    // CLP
    26: 'PEN',     // PEN
    27: 'COP$',    // COP
    28: 'ZAR',     // ZAR
    29: 'HK$',     // HKD
    30: 'NT$',     // TWD
    31: 'SAR',     // SAR
    32: 'AED',     // AED
    34: 'ARS$',    // ARS
    35: '\u20AA',  // ILS ₪
    37: 'KZT',     // KZT
    38: 'KD',      // KWD
    39: 'QR',      // QAR
    40: '\u20A1',  // CRC ₡
    41: 'UYU$'     // UYU
  };

  const CURRENCY_ISO_CODES = {
    1: 'USD', 2: 'GBP', 3: 'EUR', 4: 'CHF', 5: 'RUB', 6: 'PLN', 7: 'BRL',
    8: 'JPY', 9: 'NOK', 10: 'IDR', 11: 'MYR', 12: 'PHP', 13: 'SGD', 14: 'THB',
    15: 'VND', 16: 'KRW', 17: 'TRY', 18: 'UAH', 19: 'MXN', 20: 'CAD', 21: 'AUD',
    22: 'NZD', 23: 'CNY', 24: 'INR', 25: 'CLP', 26: 'PEN', 27: 'COP', 28: 'ZAR',
    29: 'HKD', 30: 'TWD', 31: 'SAR', 32: 'AED', 34: 'ARS', 35: 'ILS', 37: 'KZT',
    38: 'KWD', 39: 'QAR', 40: 'CRC', 41: 'UYU'
  };

  const ISO_TO_CURRENCY = Object.fromEntries(
    Object.entries(CURRENCY_ISO_CODES).map(([code, iso]) => [iso, Number(code)])
  );

  const DEFAULT_CURRENCY_SYMBOL = '\u20AC';
  const ZERO_DECIMAL_CURRENCIES = new Set([8, 10, 15, 16, 25, 27, 37, 40]);

  const COUNTRY_TO_CURRENCY = {
    ES: 3, DE: 3, FR: 3, IT: 3, PT: 3, NL: 3, BE: 3, AT: 3, FI: 3, IE: 3,
    GR: 3, LU: 3, SK: 3, SI: 3, EE: 3, LV: 3, LT: 3, CY: 3, MT: 3, HR: 3,
    US: 1, GB: 2, UK: 2, CH: 4, RU: 5, PL: 6, BR: 7, JP: 8, NO: 9,
    ID: 10, MY: 11, PH: 12, SG: 13, TH: 14, VN: 15, KR: 16, TR: 1, UA: 18,
    MX: 19, CA: 20, AU: 21, NZ: 22, CN: 23, IN: 24, CL: 25, PE: 26, CO: 27,
    ZA: 28, HK: 29, TW: 30, SA: 31, AE: 32, AR: 1, IL: 35, KZ: 37, KW: 38,
    QA: 39, CR: 40, UY: 41
  };

  const MARKET_ACTION_HEADERS = {
    'Accept': 'application/json',
    'x-valve-request-type': 'queryAction'
  };

  function el(tag, cls, text) {
    if (typeof document === 'undefined') return null;
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function attachModalEscape(overlay, onClose) {
    if (typeof document === 'undefined' || !overlay || typeof onClose !== 'function') return () => {};
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return;
      if (!overlay.parentNode) {
        document.removeEventListener('keydown', onKeyDown, true);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }

  function createModalShell(opts = {}) {
    if (typeof document === 'undefined') return null;
    let modalOverlay = null;
    let detachModalEscape = null;

    const close = () => {
      if (detachModalEscape) {
        detachModalEscape();
        detachModalEscape = null;
      }
      if (modalOverlay) {
        modalOverlay.remove();
        modalOverlay = null;
      }
      if (typeof opts.onClose === 'function') {
        opts.onClose();
      }
    };

    const overlayCls = 'sbt-modal-overlay sbt-visible' + (opts.overlayClass ? (' ' + opts.overlayClass) : '');
    const overlay = el('div', overlayCls);
    modalOverlay = overlay;

    if (opts.closeOnBackdrop !== false) {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) close();
      });
    }

    detachModalEscape = attachModalEscape(overlay, () => {
      if (typeof opts.onEscape === 'function') {
        opts.onEscape(close);
      } else {
        close();
      }
    });

    const modalCls = 'sbt-modal' + (opts.modalClass ? (' ' + opts.modalClass) : '');
    const modal = el('div', modalCls);
    overlay.appendChild(modal);

    if (opts.withHeader) {
      const header = el('div', 'sbt-modal-header');
      header.appendChild(el('div', 'sbt-modal-title', opts.title || ''));
      const closeBtn = el('button', 'sbt-modal-close', opts.closeLabel || '\u00D7');
      closeBtn.type = 'button';
      closeBtn.addEventListener('click', () => {
        if (typeof opts.onDismiss === 'function') {
          opts.onDismiss(close);
        } else {
          close();
        }
      });
      header.appendChild(closeBtn);
      modal.appendChild(header);
    } else if (opts.title) {
      modal.appendChild(el('div', 'sbt-modal-title', opts.title));
    }

    return { overlay, modal, close };
  }

  function delay(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      let onAbort = null;
      const timer = setTimeout(() => {
        if (signal && onAbort) {
          signal.removeEventListener('abort', onAbort);
        }
        resolve();
      }, ms);
      if (signal) {
        onAbort = () => {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  function getCurrencySymbol(walletCurrency) {
    return CURRENCY_SYMBOLS[Number(walletCurrency)] || DEFAULT_CURRENCY_SYMBOL;
  }

  function inferCurrencyFromText(text) {
    if (!text || typeof text !== 'string') return 0;

    // Prefix / unambiguous currency symbols first (US$ must precede S$)
    const symbolChecks = [
      ['Mex$', 19], ['CDN$', 20], ['CA$', 20], ['ARS$', 34], ['CLP$', 25],
      ['COP$', 27], ['COL$', 27], ['UYU$', 41], ['NZ$', 22], ['HK$', 29],
      ['NT$', 30], ['CN\u00A5', 23], ['US$', 1], ['A$', 21], ['AU$', 21],
      ['S$', 13], ['S/.', 26], ['R$', 7], ['\u20AC', 3], ['\u00A3', 2],
      ['\u20BD', 5], ['z\u0142', 6], ['\u00A5', 8], ['\u20B1', 12],
      ['\u0E3F', 14], ['\u20AB', 15], ['\u20A9', 16], ['\u20B4', 18],
      ['\u20B9', 24], ['\u20AA', 35], ['\u20A1', 40], ['$', 1]
    ];
    for (const [symbol, code] of symbolChecks) {
      if (text.includes(symbol)) return code;
    }

    if (/(?:^|[^A-Za-z])S\/(?=\s*\d|$)/.test(text)) {
      return 26;
    }

    // Alphabetic currency codes require digits nearby and word boundaries to avoid prose false positives (e.g. "DRM", "Free")
    if (!/\d/.test(text)) return 0;
    const codeChecks = [
      ['CHF', 4], ['kr', 9], ['Rp', 10], ['RM', 11], ['TL', 17],
      ['PEN', 26], ['ZAR', 28], ['SAR', 31], ['AED', 32], ['KZT', 37],
      ['KD', 38], ['QR', 39]
    ];
    for (const [label, code] of codeChecks) {
      const re = new RegExp('(?:^|[^A-Za-z])' + label + '(?=$|[^A-Za-z])');
      if (re.test(text)) return code;
    }
    return 0;
  }

  function inferCurrencyFromCountry(country) {
    if (!country || typeof country !== 'string') return 3;
    return COUNTRY_TO_CURRENCY[country.trim().toUpperCase()] || 3;
  }

  function parseSteamPriceToCents(priceStr) {
    if (typeof priceStr === 'number') {
      return Math.max(0, Math.round(priceStr));
    }
    if (!priceStr || typeof priceStr !== 'string') {
      return 0;
    }

    let cleaned = priceStr.trim();
    if (/^\s*-/.test(cleaned)) return 0;
    cleaned = cleaned.replace(/&#(\d+);/g, (m, dec) => String.fromCharCode(Number(dec)));
    cleaned = cleaned.replace(/&[a-zA-Z]+;/g, '');
    cleaned = cleaned.replace(/,--/g, ',00').replace(/\.--/g, '.00');
    cleaned = cleaned.replace(/([.,])-/g, '$100');
    cleaned = cleaned.replace(/[^0-9.,]/g, '');
    if (!cleaned) return 0;

    const lastComma = cleaned.lastIndexOf(',');
    const lastDot = cleaned.lastIndexOf('.');

    let standardNumStr = cleaned;
    if (lastComma !== -1 && lastDot !== -1) {
      standardNumStr = lastComma > lastDot
        ? cleaned.replace(/\./g, '').replace(',', '.')
        : cleaned.replace(/,/g, '');
    } else if (/^[1-9]\d{0,2}(?:,\d{3})+$/.test(cleaned)) {
      standardNumStr = cleaned.replace(/,/g, '');
    } else if (/^[1-9]\d{0,2}(?:\.\d{3})+$/.test(cleaned)) {
      standardNumStr = cleaned.replace(/\./g, '');
    } else if (lastComma !== -1) {
      standardNumStr = cleaned.replace(',', '.');
    }

    const floatVal = parseFloat(standardNumStr);
    if (Number.isNaN(floatVal) || floatVal < 0) {
      return 0;
    }

    return Math.round(floatVal * 100);
  }

  function formatPriceMinorUnits(cents, currencyCode = 3) {
    const safeCents = Math.max(0, Math.round(Number(cents) || 0));
    const code = Number(currencyCode) || 3;
    const symbol = getCurrencySymbol(code);

    if (ZERO_DECIMAL_CURRENCIES.has(code) && safeCents % 100 === 0) {
      return symbol + Math.round(safeCents / 100).toLocaleString();
    }

    const major = (safeCents / 100).toFixed(2);
    if (code === 3) {
      return major.replace('.', ',') + '\u20AC';
    }
    if (code === 1) {
      return '$' + major;
    }
    if (code === 2) {
      return '\u00A3' + major;
    }

    return symbol ? (major + ' ' + symbol) : major;
  }

  function encodeMarketHashName(marketHashName) {
    return encodeURIComponent(marketHashName)
      .replace(/!/g, '%21')
      .replace(/'/g, '%27')
      .replace(/\(/g, '%28')
      .replace(/\)/g, '%29')
      .replace(/\*/g, '%2A');
  }

  function buildMarketListingUrl(appId, marketHashName) {
    return 'https://steamcommunity.com/market/listings/' + encodeURIComponent(String(appId)) + '/' + encodeMarketHashName(marketHashName);
  }

  function parseJsonAttribute(element, attrName) {
    if (!element) return null;
    const raw = element.getAttribute(attrName);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  const HTML_LANG_TO_STEAM = {
    es: { country: 'ES', language: 'spanish' },
    en: { country: 'US', language: 'english' },
    de: { country: 'DE', language: 'german' },
    fr: { country: 'FR', language: 'french' },
    it: { country: 'IT', language: 'italian' },
    pt: { country: 'BR', language: 'portuguese' },
    ru: { country: 'RU', language: 'russian' },
    pl: { country: 'PL', language: 'polish' },
    ja: { country: 'JP', language: 'japanese' },
    ko: { country: 'KR', language: 'koreana' },
    zh: { country: 'CN', language: 'schinese' }
  };

  function parseApplicationConfig() {
    if (typeof document === 'undefined') {
      return { country: 'ES', language: 'english', loggedIn: false, steamId: null, expectedCurrency: 3 };
    }

    const appConfigEl = document.getElementById('application_config');
    const configData = parseJsonAttribute(appConfigEl, 'data-config') || {};
    const userInfoData = parseJsonAttribute(appConfigEl, 'data-userinfo') || {};

    const htmlLangRaw = (document.documentElement && document.documentElement.lang)
      ? String(document.documentElement.lang).trim().toLowerCase()
      : '';
    const htmlLangBase = htmlLangRaw.split(/[-_]/)[0];
    const langHint = HTML_LANG_TO_STEAM[htmlLangBase] || null;

    const country = String(userInfoData.country_code || configData.COUNTRY || (langHint && langHint.country) || 'ES').toUpperCase();
    const language = String(configData.LANGUAGE || (langHint && langHint.language) || 'english');
    const explicitLoggedOut = Boolean(appConfigEl && userInfoData && !Array.isArray(userInfoData) && userInfoData.logged_in === false);
    const loggedIn = explicitLoggedOut
      ? false
      : Boolean(
          (userInfoData && userInfoData.logged_in) ||
          document.getElementById('account_pulldown') ||
          document.getElementById('header_wallet_balance') ||
          document.querySelector('#global_actions a.user_avatar[href], .responsive_menu_user_wallet a, .responsive_menu_user_area a[href*="/id/"], .responsive_menu_user_area a[href*="/profiles/"]')
        );
    const steamId = userInfoData && userInfoData.steamid ? String(userInfoData.steamid) : null;

    const walletEl = document.querySelector('#header_wallet_balance, .responsive_menu_user_wallet a');
    const walletCurrency = inferCurrencyFromText(walletEl ? walletEl.textContent : '');
    const expectedCurrency = walletCurrency || inferCurrencyFromCountry(country);

    return {
      country,
      language,
      loggedIn,
      steamId,
      expectedCurrency
    };
  }

  function getOwnProfileIdsFromDom() {
    if (typeof document === 'undefined') {
      return {
        loggedIn: false,
        explicitLoggedOut: false,
        ownSteamId: null,
        ownVanity: null,
        hasSettingsLink: false,
        visitedProfileSteamId: null,
        ownAvatarHref: ''
      };
    }
    const appConfigEl = document.getElementById('application_config');
    const userInfoData = parseJsonAttribute(appConfigEl, 'data-userinfo');
    const explicitLoggedOut = Boolean(
      appConfigEl && userInfoData && !Array.isArray(userInfoData) && userInfoData.logged_in === false
    );
    const cfg = parseApplicationConfig();
    const scriptSteamMatch = getScriptTextMatch(/\bg_steamID\s*=\s*(['"]?)(\d+)\1/);
    const scriptSteamId = scriptSteamMatch && scriptSteamMatch[2] && scriptSteamMatch[2] !== '0'
      ? scriptSteamMatch[2]
      : null;

    const avatarLink = document.querySelector(
      '#global_actions a.user_avatar[href], #account_dropdown a[href*="/id/"], #account_dropdown a[href*="/profiles/"], .responsive_menu_user_area a[href*="/id/"], .responsive_menu_user_area a[href*="/profiles/"]'
    );
    const ownAvatarHref = avatarLink ? (avatarLink.getAttribute('href') || avatarLink.href || '') : '';
    const avatarVanityMatch = ownAvatarHref.match(/\/id\/([^/?#]+)/i);
    const avatarProfileMatch = ownAvatarHref.match(/\/profiles\/(\d+)/i);

    const settingsLink = document.querySelector('a[href*="/edit/settings"]');
    const settingsHref = settingsLink ? (settingsLink.getAttribute('href') || settingsLink.href || '') : '';
    const settingsVanityMatch = settingsHref.match(/\/id\/([^/?#]+)/i);
    const settingsProfileMatch = settingsHref.match(/\/profiles\/(\d+)/i);

    const profileSteamMatch = getScriptTextMatch(/g_rgProfileData\s*=\s*\{[^}]*"steamid"\s*:\s*"(\d+)"/);
    const visitedProfileSteamId = profileSteamMatch && profileSteamMatch[1] ? profileSteamMatch[1] : null;

    return {
      loggedIn: cfg.loggedIn,
      explicitLoggedOut,
      ownSteamId: cfg.steamId || scriptSteamId || (avatarProfileMatch && avatarProfileMatch[1]) || (settingsProfileMatch && settingsProfileMatch[1]) || null,
      ownVanity: (avatarVanityMatch && avatarVanityMatch[1]) || (settingsVanityMatch && settingsVanityMatch[1]) || null,
      hasSettingsLink: Boolean(settingsLink),
      visitedProfileSteamId,
      ownAvatarHref
    };
  }

  function isOwnSteamPage(sectionRegex, opts = {}) {
    if (typeof window === 'undefined' || typeof document === 'undefined') return false;
    const path = window.location.pathname || '';
    if (sectionRegex && !sectionRegex.test(path)) return false;

    const info = getOwnProfileIdsFromDom();
    if (info.explicitLoggedOut) return false;
    if (/^\/my\//i.test(path)) return true;

    const profileMatch = path.match(/\/profiles\/(\d+)/i);
    if (profileMatch) {
      if (info.ownSteamId) return profileMatch[1] === String(info.ownSteamId);
      if (opts.fallbackMatch !== undefined) return Boolean(opts.fallbackMatch);
      return Boolean(opts.defaultWhenUnknown);
    }

    const vanityMatch = path.match(/\/id\/([^/?#]+)/i);
    if (vanityMatch) {
      if (info.ownVanity) {
        return info.ownVanity.toLowerCase() === vanityMatch[1].toLowerCase();
      }
      if (info.visitedProfileSteamId && info.ownSteamId) {
        return String(info.visitedProfileSteamId) === String(info.ownSteamId);
      }
      if (opts.fallbackMatch !== undefined) return Boolean(opts.fallbackMatch);
      return Boolean(opts.defaultWhenUnknown);
    }

    if (opts.fallbackMatch !== undefined) return Boolean(opts.fallbackMatch);
    return info.hasSettingsLink || Boolean(opts.defaultWhenUnknown);
  }

  function toFiniteNumber(value) {
    if (value === null || value === undefined || value === '') return NaN;
    const num = Number(value);
    return Number.isFinite(num) ? num : NaN;
  }

  function extractTopCompactQty(orders, targetPrice) {
    if (!Array.isArray(orders) || orders.length < 2) return null;
    const firstPrice = toFiniteNumber(orders[0]);
    const firstQty = toFiniteNumber(orders[1]);
    const target = toFiniteNumber(targetPrice);
    if (Number.isFinite(firstPrice) && Number.isFinite(firstQty) && firstPrice === target && firstQty > 0) {
      return Math.round(firstQty);
    }
    return null;
  }

  function parseOrderbookBook(book, fallbackCurrency = 3) {
    if (!book || typeof book !== 'object') return null;

    const currency = Number(book.eCurrency) || fallbackCurrency;
    const rawMinSell = toFiniteNumber(book.amtMinSellOrder);
    let minSell = rawMinSell > 0 ? rawMinSell : 0;

    if (minSell <= 0 && Array.isArray(book.rgCompactSellOrders) && book.rgCompactSellOrders.length >= 2) {
      const firstSellPrice = toFiniteNumber(book.rgCompactSellOrders[0]) || 0;
      if (firstSellPrice > 0) {
        minSell = firstSellPrice;
      }
    }
    const qtyAtLowest = minSell > 0 ? extractTopCompactQty(book.rgCompactSellOrders, minSell) : null;

    const rawTotal = toFiniteNumber(book.cSellOrders);
    const totalListings = rawTotal >= 0 ? Math.round(rawTotal) : null;

    const rawMaxBuy = toFiniteNumber(book.amtMaxBuyOrder);
    let highestBuyCents = rawMaxBuy > 0 ? rawMaxBuy : 0;
    if (highestBuyCents <= 0 && Array.isArray(book.rgCompactBuyOrders) && book.rgCompactBuyOrders.length >= 2) {
      const firstBuyPrice = toFiniteNumber(book.rgCompactBuyOrders[0]) || 0;
      if (firstBuyPrice > 0) {
        highestBuyCents = firstBuyPrice;
      }
    }

    const rawTotalBuy = toFiniteNumber(book.cBuyOrders);
    let totalBuyOrders = rawTotalBuy >= 0 ? Math.round(rawTotalBuy) : null;
    let qtyAtHighestBuy = highestBuyCents > 0
      ? extractTopCompactQty(book.rgCompactBuyOrders, highestBuyCents)
      : null;

    const hasEmptyBuyBook = totalBuyOrders === 0
      || (Array.isArray(book.rgCompactBuyOrders) && book.rgCompactBuyOrders.length === 0);
    if (highestBuyCents <= 0 && hasEmptyBuyBook) {
      qtyAtHighestBuy = 0;
      if (totalBuyOrders === null) totalBuyOrders = 0;
    }

    if (minSell > 0) {
      return {
        status: 'ok',
        lowestSellCents: minSell,
        currency,
        qtyAtLowest,
        totalListings,
        highestBuyCents,
        qtyAtHighestBuy,
        totalBuyOrders,
        source: 'orderbook'
      };
    }

    const hasEmptySellBook = totalListings === 0
      || (Array.isArray(book.rgCompactSellOrders) && book.rgCompactSellOrders.length === 0);
    if (hasEmptySellBook || highestBuyCents > 0) {
      return {
        status: 'no_listings',
        lowestSellCents: 0,
        currency,
        qtyAtLowest: hasEmptySellBook ? 0 : null,
        totalListings: hasEmptySellBook ? 0 : null,
        highestBuyCents,
        qtyAtHighestBuy,
        totalBuyOrders,
        source: 'orderbook'
      };
    }

    return null;
  }

  async function fetchMarketAction(path, actionName, params, credentials = 'include') {
    try {
      const url = 'https://steamcommunity.com' + path
        + '?q=' + encodeURIComponent(actionName)
        + '&qp=' + encodeURIComponent(JSON.stringify(params));
      const resp = await fetch(url, { credentials, headers: MARKET_ACTION_HEADERS });
      if (!resp.ok) {
        return { ok: false, status: resp.status, data: null };
      }
      const rawText = await resp.text();
      let json = null;
      try {
        json = JSON.parse(rawText);
      } catch (e) {
        return { ok: false, status: resp.status, data: null };
      }
      if (!json || typeof json !== 'object') {
        return { ok: false, status: resp.status, data: null };
      }
      return { ok: true, status: resp.status, data: json.data ?? null };
    } catch (err) {
      return { ok: false, status: 0, data: null };
    }
  }

  async function fetchMarketOrderbook(appId, marketHashName, expectedCurrency = 3, credentials = 'include') {
    const obRes = await fetchMarketAction('/market/orderbook', 'Load', [Number(appId), marketHashName], credentials);
    if (obRes.status === 429) {
      return { rateLimited: true, rawCurrency: 0, result: null };
    }
    const book = obRes.ok && obRes.data && obRes.data.success ? obRes.data.data : null;
    if (!book || typeof book !== 'object') {
      return { rateLimited: false, rawCurrency: 0, result: null };
    }
    return {
      rateLimited: false,
      rawCurrency: Number(book.eCurrency) || 0,
      result: parseOrderbookBook(book, expectedCurrency)
    };
  }

  async function fetchPriceOverview(appId, marketHashName, country = 'ES', currency = 3, credentials = 'include') {
    const url = 'https://steamcommunity.com/market/priceoverview/?country=' +
      encodeURIComponent(country) +
      '&currency=' + encodeURIComponent(currency) +
      '&appid=' + encodeURIComponent(appId) +
      '&market_hash_name=' + encodeURIComponent(marketHashName);

    try {
      const resp = await fetch(url, { credentials });
      if (resp.status === 429) {
        return { rateLimited: true, result: null };
      }
      if (!resp.ok) {
        return { rateLimited: false, result: null };
      }

      const data = await resp.json().catch(() => null);
      if (!data || !data.success) {
        return { rateLimited: false, result: null };
      }

      const lowestCents = data.lowest_price ? parseSteamPriceToCents(data.lowest_price) : 0;
      const medianCents = data.median_price ? parseSteamPriceToCents(data.median_price) : 0;

      if (lowestCents > 0 || medianCents > 0) {
        const volume = data.volume
          ? (parseInt(String(data.volume).replace(/\D/g, ''), 10) || null)
          : null;
        return {
          rateLimited: false,
          result: {
            status: 'ok',
            lowestSellCents: lowestCents,
            medianPriceCents: medianCents,
            currency: Number(currency) || 3,
            qtyAtLowest: null,
            totalListings: null,
            volume,
            highestBuyCents: 0,
            source: 'priceoverview'
          }
        };
      }

      return {
        rateLimited: false,
        result: {
          status: 'no_listings',
          lowestSellCents: 0,
          medianPriceCents: 0,
          currency: Number(currency) || 3,
          qtyAtLowest: 0,
          totalListings: 0,
          highestBuyCents: 0,
          source: 'priceoverview'
        }
      };
    } catch (e) {
      return { rateLimited: false, result: null };
    }
  }

  function extractItemNameIdFromHtml(html) {
    if (!html) return null;
    const match = html.match(/Market_LoadOrderSpread\(\s*(\d+)\s*\)/i)
      || html.match(/ItemActivityTicker\.Start\(\s*(\d+)\s*\)/i)
      || html.match(/item_nameid["']?\s*[:=]\s*["']?(\d+)/i);
    return match && match[1] ? match[1] : null;
  }

  function extractTotalListingsFromSummary(summaryHtml) {
    if (!summaryHtml || typeof summaryHtml !== 'string') return null;
    const matches = summaryHtml.match(/market_commodity_orders_header_promote[^>]*>\s*([^<]+?)\s*</gi);
    if (!matches || matches.length < 2) return null;

    for (const entry of matches) {
      const textMatch = entry.match(/>\s*([^<]+?)\s*</);
      if (!textMatch || !textMatch[1]) continue;
      const raw = textMatch[1].trim();
      if (!/^\d{1,3}(?:[.,\s\u00A0]\d{3})*$|^\d+$/.test(raw)) continue;
      const parsed = parseInt(raw.replace(/\D/g, ''), 10);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return null;
  }

  async function fetchListingPriceFallback(appId, marketHashName, country = 'ES', language = 'english', currency = 3, credentials = 'include') {
    const listingUrl = buildMarketListingUrl(appId, marketHashName);
    try {
      const resp = await fetch(listingUrl, { credentials });
      if (resp.status === 429) {
        return { rateLimited: true, result: null };
      }
      if (!resp.ok) {
        return { rateLimited: false, result: null };
      }

      const html = await resp.text();
      let lowestCents = 0;
      let qtyAtLowest = null;
      let totalListings = null;
      let highestBuyCents = 0;
      let qtyAtHighestBuy = null;
      let totalBuyOrders = null;

      const itemId = extractItemNameIdFromHtml(html);
      if (itemId) {
        const histUrl = 'https://steamcommunity.com/market/itemordershistogram?country=' +
          encodeURIComponent(country) +
          '&language=' + encodeURIComponent(language) +
          '&currency=' + encodeURIComponent(currency) +
          '&item_nameid=' + encodeURIComponent(itemId) +
          '&two_factor=0';

        const histResp = await fetch(histUrl, { credentials });
        if (histResp.status === 429) {
          return { rateLimited: true, result: null };
        }
        if (histResp.ok) {
          const hist = await histResp.json().catch(() => null);
          if (hist) {
            if (hist.lowest_sell_order) {
              lowestCents = parseInt(hist.lowest_sell_order, 10) || 0;
            }
            if (hist.highest_buy_order) {
              highestBuyCents = parseInt(hist.highest_buy_order, 10) || 0;
            }
            totalListings = extractTotalListingsFromSummary(hist.sell_order_summary);
            totalBuyOrders = extractTotalListingsFromSummary(hist.buy_order_summary);
            if (Array.isArray(hist.buy_order_graph) && hist.buy_order_graph.length > 0) {
              const firstBuy = hist.buy_order_graph[0];
              if (highestBuyCents <= 0 && typeof firstBuy[0] === 'number') {
                highestBuyCents = Math.round(firstBuy[0] * 100);
              }
              if (typeof firstBuy[1] === 'number' && firstBuy[1] > 0) {
                qtyAtHighestBuy = firstBuy[1];
              }
            } else if (hist.success === 1 && highestBuyCents <= 0) {
              qtyAtHighestBuy = 0;
              totalBuyOrders = 0;
            }
            if (Array.isArray(hist.sell_order_graph) && hist.sell_order_graph.length > 0) {
              const firstPoint = hist.sell_order_graph[0];
              if (lowestCents <= 0 && typeof firstPoint[0] === 'number') {
                lowestCents = Math.round(firstPoint[0] * 100);
              }
              if (typeof firstPoint[1] === 'number' && firstPoint[1] > 0) {
                qtyAtLowest = firstPoint[1];
              }
            }
            if (hist.success === 1 && lowestCents <= 0 && (!hist.sell_order_graph || hist.sell_order_graph.length === 0)) {
              return {
                rateLimited: false,
                result: {
                  status: 'no_listings',
                  lowestSellCents: 0,
                  medianPriceCents: 0,
                  currency: Number(currency) || 3,
                  qtyAtLowest: 0,
                  totalListings: 0,
                  highestBuyCents,
                  qtyAtHighestBuy,
                  totalBuyOrders,
                  source: 'listing_page'
                }
              };
            }
          }
        }
      }

      if (lowestCents <= 0) {
        const listingInfoMatch = html.match(/"converted_price"\s*:\s*(\d+)[\s\S]*?"converted_fee"\s*:\s*(\d+)/i);
        if (listingInfoMatch && listingInfoMatch[1]) {
          lowestCents = (parseInt(listingInfoMatch[1], 10) || 0) + (parseInt(listingInfoMatch[2] || '0', 10) || 0);
        }
      }

      if (lowestCents <= 0) {
        const priceMatch = html.match(/class="[^"]*market_listing_price_with_fee[^"]*"[^>]*>[\s\S]*?([0-9]+[.,][0-9]{2}[^<\r\n]*)/i)
          || html.match(/market_commodity_orders_header_prompts[\s\S]*?([0-9]+[.,][0-9]{2}[^<\r\n]*)/i)
          || html.match(/(?:A partir de|Starting at):?\s*<[^>]+>\s*([0-9]+[.,][0-9]{2}[^<\r\n]*)/i);
        if (priceMatch && priceMatch[1]) {
          lowestCents = parseSteamPriceToCents(priceMatch[1]);
        }
      }

      if (lowestCents > 0) {
        return {
          rateLimited: false,
          result: {
            status: 'ok',
            lowestSellCents: lowestCents,
            medianPriceCents: lowestCents,
            currency: Number(currency) || 3,
            qtyAtLowest,
            totalListings,
            highestBuyCents,
            qtyAtHighestBuy,
            totalBuyOrders,
            source: 'listing_page'
          }
        };
      }

      if (highestBuyCents > 0) {
        return {
          rateLimited: false,
          result: {
            status: 'no_listings',
            lowestSellCents: 0,
            medianPriceCents: 0,
            currency: Number(currency) || 3,
            qtyAtLowest: 0,
            totalListings: 0,
            highestBuyCents,
            qtyAtHighestBuy,
            totalBuyOrders,
            source: 'listing_page'
          }
        };
      }

      return { rateLimited: false, result: null };
    } catch (e) {
      return { rateLimited: false, result: null };
    }
  }

  const _pendingSessionWrites = new Map();
  let _sessionFlushTimer = null;

  function makeMarketSessionCacheKey(country, currency, appId, marketHashName) {
    return String(country || 'ES').toUpperCase()
      + '_' + String(Number(currency) || 3)
      + '_' + String(appId)
      + '_' + String(marketHashName);
  }

  async function getMarketSessionCache(keys) {
    if (!Array.isArray(keys) || keys.length === 0) return {};
    if (typeof browser === 'undefined' || !browser.runtime || !browser.runtime.sendMessage) {
      return {};
    }
    try {
      const resp = await browser.runtime.sendMessage({
        action: 'SBT_GET_GAMECARD_PRICES_CACHE',
        keys
      });
      return (resp && resp.success && resp.prices) ? resp.prices : {};
    } catch (e) {
      return {};
    }
  }

  function flushMarketSessionCache() {
    if (_sessionFlushTimer !== null) {
      clearTimeout(_sessionFlushTimer);
      _sessionFlushTimer = null;
    }
    if (_pendingSessionWrites.size === 0) return Promise.resolve();
    if (typeof browser === 'undefined' || !browser.runtime || !browser.runtime.sendMessage) {
      _pendingSessionWrites.clear();
      return Promise.resolve();
    }

    const entries = Array.from(_pendingSessionWrites.values());
    _pendingSessionWrites.clear();

    if (entries.length === 1) {
      const single = entries[0];
      return browser.runtime.sendMessage({
        action: 'SBT_SET_GAMECARD_PRICE_CACHE',
        key: single.key,
        data: single.data,
        ttlMs: single.ttlMs
      }).catch(() => {});
    }

    return browser.runtime.sendMessage({
      action: 'SBT_SET_GAMECARD_PRICES_CACHE_BATCH',
      entries
    }).catch(() => {});
  }

  function saveMarketSessionCache(key, data, ttlMs) {
    if (!key || !data || typeof ttlMs !== 'number' || ttlMs <= 0) return;
    if (typeof browser === 'undefined' || !browser.runtime || !browser.runtime.sendMessage) {
      return;
    }
    _pendingSessionWrites.set(key, { key, data, ttlMs });
    if (_sessionFlushTimer !== null) clearTimeout(_sessionFlushTimer);
    _sessionFlushTimer = setTimeout(() => {
      _sessionFlushTimer = null;
      flushMarketSessionCache();
    }, 80);
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('pagehide', () => { flushMarketSessionCache(); });
  }

  function scoreMarketPriceCompleteness(data) {
    if (!data || (data.status !== 'ok' && data.status !== 'no_listings')) return -1;
    let score = 0;
    if (data.status === 'ok' && data.lowestSellCents > 0) score += 1;
    if (typeof data.qtyAtLowest === 'number' && data.qtyAtLowest > 0) score += 1;
    if (typeof data.totalListings === 'number' && data.totalListings > 0) score += 1;
    if (data.highestBuyCents > 0) score += 1;
    if (typeof data.qtyAtHighestBuy === 'number' && data.qtyAtHighestBuy > 0) score += 1;
    if (typeof data.totalBuyOrders === 'number' && data.totalBuyOrders >= 0) score += 1;
    return score;
  }

  function chooseBetterPriceData(fresh, fallback, opts = {}) {
    if (!fallback) return fresh;
    if (!fresh) return fallback;
    if (fresh.status === 'ok' || fresh.status === 'no_listings') {
      const freshScore = scoreMarketPriceCompleteness(fresh);
      const fallbackScore = scoreMarketPriceCompleteness(fallback);
      const fallbackFresh = typeof opts.isFallbackFresh === 'function'
        ? opts.isFallbackFresh(fallback)
        : true;
      if (freshScore > fallbackScore) return fresh;
      if (freshScore < fallbackScore && fallbackFresh) return fallback;
      return fresh;
    }
    return fallback;
  }

  async function searchAppMarketItems(appId, itemClass, extraFilters = {}, count = 100, credentials = 'include') {
    const filters = {
      Game: ['app_' + String(appId)],
      item_class: [itemClass],
      ...extraFilters
    };
    const params = [{
      appid: 753,
      filters,
      start: 0,
      count
    }];
    return fetchMarketAction('/market/actions', 'Search', params, credentials);
  }

  function mergeListingCounts(baseResult, listingResult) {
    if (!baseResult || !listingResult || (listingResult.status !== 'ok' && listingResult.status !== 'no_listings')) {
      return baseResult;
    }
    const upgradedStatus = (baseResult.status === 'no_listings' && listingResult.status === 'ok')
      ? 'ok'
      : baseResult.status;
    const mergedLowest = baseResult.lowestSellCents > 0
      ? baseResult.lowestSellCents
      : (listingResult.lowestSellCents || 0);
    const mergedMedian = baseResult.medianPriceCents > 0
      ? baseResult.medianPriceCents
      : (listingResult.medianPriceCents || 0);
    const mergedQty = (typeof baseResult.qtyAtLowest === 'number' && baseResult.qtyAtLowest > 0)
      ? baseResult.qtyAtLowest
      : listingResult.qtyAtLowest;
    const mergedTotal = (typeof baseResult.totalListings === 'number' && baseResult.totalListings > 0)
      ? baseResult.totalListings
      : listingResult.totalListings;
    const mergedBuy = baseResult.highestBuyCents > 0
      ? baseResult.highestBuyCents
      : (listingResult.highestBuyCents || 0);
    const mergedQtyBuy = (typeof baseResult.qtyAtHighestBuy === 'number' && baseResult.qtyAtHighestBuy >= 0)
      ? baseResult.qtyAtHighestBuy
      : listingResult.qtyAtHighestBuy;
    const mergedTotalBuy = (typeof baseResult.totalBuyOrders === 'number' && baseResult.totalBuyOrders >= 0)
      ? baseResult.totalBuyOrders
      : listingResult.totalBuyOrders;
    const upgradedSource = (baseResult.source === 'priceoverview' && listingResult.source === 'listing_page')
      ? 'listing_page'
      : baseResult.source;

    return {
      ...baseResult,
      status: upgradedStatus,
      lowestSellCents: mergedLowest,
      medianPriceCents: mergedMedian,
      qtyAtLowest: mergedQty,
      totalListings: mergedTotal,
      highestBuyCents: mergedBuy,
      qtyAtHighestBuy: mergedQtyBuy ?? null,
      totalBuyOrders: mergedTotalBuy ?? null,
      source: upgradedSource
    };
  }

  async function maybeEnrichWithListing(
    baseResult,
    requireAllCounts,
    appId,
    marketHashName,
    country,
    language,
    expectedCurrency,
    credentials,
    preferBuyCounts = false
  ) {
    const isOk = baseResult.status === 'ok';
    const needsBuyForNoListings = baseResult.status === 'no_listings'
      && preferBuyCounts
      && baseResult.highestBuyCents <= 0
      && baseResult.totalBuyOrders == null;
    if (!isOk && !needsBuyForNoListings) {
      return baseResult;
    }
    const needsSellCounts = isOk && (requireAllCounts
      ? (baseResult.qtyAtLowest == null || baseResult.totalListings == null)
      : (baseResult.qtyAtLowest == null && baseResult.totalListings == null));
    const needsBuyCounts = Boolean(
      preferBuyCounts && (baseResult.qtyAtHighestBuy == null || baseResult.totalBuyOrders == null)
    );
    if (!needsSellCounts && !needsBuyCounts) {
      return baseResult;
    }
    const listing = await fetchListingPriceFallback(
      appId,
      marketHashName,
      country,
      language,
      expectedCurrency,
      credentials
    );
    if (listing.rateLimited) {
      return baseResult;
    }
    return listing.result ? mergeListingCounts(baseResult, listing.result) : baseResult;
  }

  async function fetchUnifiedMarketPrice({
    appId = 753,
    marketHashName,
    country = 'ES',
    language = 'english',
    expectedCurrency = 3,
    loggedIn = true,
    credentials = 'include',
    rateLimitRetryDelayMs = 2500,
    retryOrderbook = false,
    preferListingCounts = false,
    preferBuyCounts = false,
    skipOrderbook = false
  }) {
    let backupOrderbook = null;
    let ob = { rateLimited: Boolean(skipOrderbook), rawCurrency: 0, result: null };

    if (!skipOrderbook) {
      ob = await fetchMarketOrderbook(appId, marketHashName, expectedCurrency, credentials);

      if (ob.rateLimited) {
        if (rateLimitRetryDelayMs > 0) {
          await delay(rateLimitRetryDelayMs);
          const obRetry = await fetchMarketOrderbook(appId, marketHashName, expectedCurrency, credentials);
          if (!obRetry.rateLimited && obRetry.result) {
            ob = obRetry;
          }
        }
        if (ob.rateLimited) {
          const poAfter429 = await fetchPriceOverview(appId, marketHashName, country, expectedCurrency, credentials);
          if (poAfter429.result) {
            return { ...poAfter429.result, orderbookRateLimited: true };
          }
          return {
            status: 'rate_limited',
            lowestSellCents: 0,
            medianPriceCents: 0,
            highestBuyCents: 0,
            currency: expectedCurrency,
            source: 'rate_limited',
            orderbookRateLimited: true
          };
        }
      } else if (!ob.result && retryOrderbook) {
        await delay(500);
        const obRetry = await fetchMarketOrderbook(appId, marketHashName, expectedCurrency, credentials);
        if (!obRetry.rateLimited && obRetry.result) {
          ob = obRetry;
        }
      }

      if (ob.result) {
        const currencyMismatchLoggedOut = !loggedIn
          && expectedCurrency
          && ob.rawCurrency
          && ob.rawCurrency !== expectedCurrency;

        if (!currencyMismatchLoggedOut) {
          if (preferListingCounts || preferBuyCounts) {
            return await maybeEnrichWithListing(
              ob.result,
              false,
              appId,
              marketHashName,
              country,
              language,
              expectedCurrency,
              credentials,
              preferBuyCounts
            );
          }
          return ob.result;
        }
        backupOrderbook = ob.result;
      }
    }

    const po = await fetchPriceOverview(appId, marketHashName, country, expectedCurrency, credentials);
    if (po.rateLimited) {
      return backupOrderbook || {
        status: 'rate_limited',
        lowestSellCents: 0,
        medianPriceCents: 0,
        highestBuyCents: 0,
        currency: expectedCurrency,
        source: 'rate_limited',
        orderbookRateLimited: Boolean(skipOrderbook)
      };
    }
    if (po.result && (po.result.status === 'no_listings' || po.result.lowestSellCents > 0 || po.result.medianPriceCents > 0)) {
      if (preferListingCounts || preferBuyCounts) {
        const enriched = await maybeEnrichWithListing(
          po.result,
          true,
          appId,
          marketHashName,
          country,
          language,
          expectedCurrency,
          credentials,
          preferBuyCounts
        );
        return skipOrderbook ? { ...enriched, orderbookRateLimited: true } : enriched;
      }
      return skipOrderbook ? { ...po.result, orderbookRateLimited: true } : po.result;
    }

    const listing = await fetchListingPriceFallback(
      appId,
      marketHashName,
      country,
      language,
      expectedCurrency,
      credentials
    );
    if (listing.rateLimited) {
      return backupOrderbook || {
        status: 'rate_limited',
        lowestSellCents: 0,
        medianPriceCents: 0,
        highestBuyCents: 0,
        currency: expectedCurrency,
        source: 'rate_limited',
        orderbookRateLimited: Boolean(skipOrderbook)
      };
    }
    if (listing.result) {
      return skipOrderbook ? { ...listing.result, orderbookRateLimited: true } : listing.result;
    }

    return backupOrderbook || {
      status: 'error',
      lowestSellCents: 0,
      medianPriceCents: 0,
      highestBuyCents: 0,
      currency: expectedCurrency,
      source: 'error',
      orderbookRateLimited: Boolean(skipOrderbook)
    };
  }

  const TRACKED_SORT_MODES = [
    { value: 'pinned_first', label: 'Pinned first' },
    { value: 'id_desc', label: 'ID (newest first)' },
    { value: 'id_asc', label: 'ID (oldest first)' },
    { value: 'unpinned_first', label: 'Unpinned first' }
  ];
  const VALID_TRACKED_SORT_MODES = new Set(TRACKED_SORT_MODES.map((m) => m.value));

  function getScriptTextMatch(regex) {
    if (typeof document === 'undefined') return null;
    const scripts = document.querySelectorAll('script');
    for (const script of scripts) {
      const text = script.textContent || '';
      const match = text.match(regex);
      if (match) return match;
    }
    return null;
  }

  function parseSteamSessionId() {
    if (typeof document === 'undefined') return null;
    const match = getScriptTextMatch(/\bg_sessionID\s*=\s*(['"])([^'"]+)\1/);
    if (match && match[2]) return match[2];

    const cookies = (document.cookie || '').split(';');
    for (const cookie of cookies) {
      const idx = cookie.indexOf('=');
      if (idx === -1) continue;
      const name = cookie.slice(0, idx).trim();
      if (name === 'sessionid') {
        const val = cookie.slice(idx + 1).trim();
        if (val) return val;
      }
    }
    return null;
  }

  function formatShortDate(ts) {
    if (!Number.isFinite(ts) || ts <= 0) return '';
    const d = new Date(ts);
    const pad = (n) => (n < 10 ? '0' + n : String(n));
    const yy = String(d.getFullYear()).slice(-2);
    return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + yy;
  }

  function isMeaningfulTrackedRecord(rec, mapKey) {
    if (!rec || typeof rec !== 'object') return false;
    if (Array.isArray(rec.pinnedIds) && rec.pinnedIds.length > 0) return true;
    if (Number.isFinite(rec.initializedAt) && rec.initializedAt > 0) return true;
    const map = rec.knownItems || rec[mapKey];
    return Boolean(map && typeof map === 'object' && Object.keys(map).length > 0);
  }

  function pickMostPinnedRecord(records, mapKey) {
    const valid = records.filter((r) => isMeaningfulTrackedRecord(r, mapKey));
    if (valid.length === 0) return null;
    valid.sort((a, b) => {
      const pinA = Array.isArray(a.pinnedIds) ? a.pinnedIds.length : 0;
      const pinB = Array.isArray(b.pinnedIds) ? b.pinnedIds.length : 0;
      return pinB - pinA;
    });
    return valid[0];
  }

  function getAccountStorageScope() {
    const info = getOwnProfileIdsFromDom();
    if (info.ownSteamId) return info.ownSteamId;

    const accountMatch = getScriptTextMatch(/\bg_AccountID\s*=\s*(\d+)\b/);
    if (accountMatch && accountMatch[1] && Number(accountMatch[1]) > 0) {
      try {
        return (BigInt('76561197960265728') + BigInt(accountMatch[1])).toString();
      } catch (e) { /* fall through */ }
    }

    if (info.ownVanity) return 'id_' + info.ownVanity.toLowerCase();

    if (typeof window !== 'undefined' && window.location) {
      const path = window.location.pathname || '';
      const profMatch = path.match(/\/profiles\/(\d+)/i);
      if (profMatch && profMatch[1]) return profMatch[1];
      const idMatch = path.match(/\/id\/([^/?#]+)/i);
      if (idMatch && idMatch[1]) return 'id_' + idMatch[1].toLowerCase();
    }
    return 'default';
  }

  function getTrackedAccountCandidateKeys(baseKey, legacyPrefix) {
    const keys = new Set();
    if (baseKey) keys.add(baseKey);
    if (legacyPrefix) {
      const info = getOwnProfileIdsFromDom();
      const scope = getAccountStorageScope();
      if (scope) keys.add(legacyPrefix + scope);
      if (info.ownSteamId) keys.add(legacyPrefix + info.ownSteamId);
      if (info.ownVanity) {
        keys.add(legacyPrefix + info.ownVanity);
        keys.add(legacyPrefix + info.ownVanity.toLowerCase());
        keys.add(legacyPrefix + 'id_' + info.ownVanity.toLowerCase());
      }
      keys.add(legacyPrefix + 'my');
      keys.add(legacyPrefix + 'default');
    }
    return Array.from(keys);
  }

  async function loadTrackedCollectionState(storageKey, mapKey = 'knownItems', legacyPrefix = '', candidateKeys = null, unscopedBaseKey = '') {
    let raw = null;
    let migratedFromLegacy = false;

    try {
      if (typeof browser !== 'undefined' && browser.storage && browser.storage.local) {
        const res = await browser.storage.local.get(storageKey);
        raw = res && res[storageKey] ? res[storageKey] : null;

        if (!isMeaningfulTrackedRecord(raw, mapKey) && (legacyPrefix || (Array.isArray(candidateKeys) && candidateKeys.length > 0))) {
          const keysToFetch = new Set(Array.isArray(candidateKeys) ? candidateKeys : []);
          if (legacyPrefix && typeof browser.storage.local.getKeys === 'function') {
            const allKeys = await browser.storage.local.getKeys().catch(() => null);
            if (Array.isArray(allKeys)) {
              for (const k of allKeys) {
                if (typeof k === 'string' && k.startsWith(legacyPrefix)) {
                  keysToFetch.add(k);
                }
              }
            }
          }
          keysToFetch.delete(storageKey);

          if (keysToFetch.size > 0) {
            const storedCandidates = await browser.storage.local.get(Array.from(keysToFetch)).catch(() => null);
            if (storedCandidates && typeof storedCandidates === 'object') {
              const matches = Object.values(storedCandidates);
              const bestLegacy = pickMostPinnedRecord(matches, mapKey);
              if (bestLegacy) {
                raw = bestLegacy;
                migratedFromLegacy = true;
              }
            }
          }
        }
      }
    } catch (e) {
      raw = null;
    }

    const pinnedIds = Array.isArray(raw && raw.pinnedIds)
      ? raw.pinnedIds.map((id) => String(id)).filter(Boolean)
      : [];
    const sortMode = raw && VALID_TRACKED_SORT_MODES.has(raw.sortMode) ? raw.sortMode : 'pinned_first';
    const rawMap = (raw && raw.knownItems) || (raw && raw[mapKey]) || {};
    const knownItems = rawMap && typeof rawMap === 'object' ? { ...rawMap } : {};

    const state = {
      sortMode,
      pinnedSet: new Set(pinnedIds),
      initializedAt: raw && Number.isFinite(raw.initializedAt) ? raw.initializedAt : 0,
      knownItems,
      hadStoredData: isMeaningfulTrackedRecord(raw, mapKey),
      migratedUnscopedV2: Boolean(raw && raw.migratedUnscopedV2)
    };

    if (!state.migratedUnscopedV2 && unscopedBaseKey && unscopedBaseKey !== storageKey) {
      try {
        if (typeof browser !== 'undefined' && browser.storage && browser.storage.local) {
          const baseRes = await browser.storage.local.get(unscopedBaseKey);
          const baseRec = baseRes && baseRes[unscopedBaseKey];
          if (baseRec && Array.isArray(baseRec.pinnedIds)) {
            for (const id of baseRec.pinnedIds) {
              if (id) state.pinnedSet.add(String(id));
            }
          }
        }
      } catch (e) { /* ignore */ }
      state.migratedUnscopedV2 = true;
      migratedFromLegacy = true;
    }

    if (migratedFromLegacy) {
      await saveTrackedCollectionState(storageKey, state, mapKey);
    }

    return state;
  }

  async function saveTrackedCollectionState(storageKey, state, mapKey = 'knownItems') {
    if (!state || !storageKey) return;
    if (typeof browser === 'undefined' || !browser.storage || !browser.storage.local) return;

    const payload = {
      sortMode: state.sortMode,
      pinnedIds: Array.from(state.pinnedSet),
      initializedAt: state.initializedAt,
      migratedUnscopedV2: Boolean(state.migratedUnscopedV2),
      [mapKey]: state.knownItems
    };

    try {
      await browser.storage.local.set({ [storageKey]: payload });
    } catch (e) {
      console.warn('[SBT] browser.storage.local.set failed:', e);
    }
  }

  async function syncTrackedCollectionState(storageKey, state, observedIds, opts = {}) {
    if (!state) return false;
    const now = Date.now();
    const allowPrune = opts.allowPrune !== false;
    const forceBaseline = Boolean(opts.forceBaseline);
    const ignoreIds = opts.ignoreIds || null;
    const idSet = new Set();
    for (const rawId of observedIds) {
      const id = String(rawId || '');
      if (id && !(ignoreIds && ignoreIds.has(id))) {
        idSet.add(id);
      }
    }

    let dirty = false;
    if (!state.initializedAt && Object.keys(state.knownItems).length === 0) {
      state.initializedAt = now;
      for (const id of idSet) {
        state.knownItems[id] = { firstSeenAt: now, isBaseline: true };
      }
      if (allowPrune && opts.prunePinned) {
        for (const pinnedId of Array.from(state.pinnedSet)) {
          if (!idSet.has(pinnedId)) {
            state.pinnedSet.delete(pinnedId);
          }
        }
      }
      dirty = true;
    } else {
      if (allowPrune) {
        for (const existingId of Object.keys(state.knownItems)) {
          if (!idSet.has(existingId)) {
            delete state.knownItems[existingId];
            dirty = true;
          }
        }
        if (opts.prunePinned) {
          for (const pinnedId of Array.from(state.pinnedSet)) {
            if (!idSet.has(pinnedId)) {
              state.pinnedSet.delete(pinnedId);
              dirty = true;
            }
          }
        }
      }

      for (const id of idSet) {
        if (!state.knownItems[id]) {
          state.knownItems[id] = {
            firstSeenAt: forceBaseline ? (state.initializedAt || now) : now,
            isBaseline: forceBaseline
          };
          dirty = true;
        }
      }
    }

    if (dirty && storageKey) {
      await saveTrackedCollectionState(storageKey, state, opts.mapKey || 'knownItems');
    }
    return dirty;
  }

  function compareTrackedItems(a, b, sortMode, state, isProtectedFn) {
    if (sortMode === 'id_asc') {
      return a.numericVal - b.numericVal;
    }
    if (sortMode === 'pinned_first') {
      const pinA = isProtectedFn && isProtectedFn(a, state) ? 1 : 0;
      const pinB = isProtectedFn && isProtectedFn(b, state) ? 1 : 0;
      if (pinA !== pinB) return pinB - pinA;
      return b.numericVal - a.numericVal;
    }
    if (sortMode === 'unpinned_first') {
      const pinA = isProtectedFn && isProtectedFn(a, state) ? 1 : 0;
      const pinB = isProtectedFn && isProtectedFn(b, state) ? 1 : 0;
      if (pinA !== pinB) return pinA - pinB;
      return b.numericVal - a.numericVal;
    }
    return b.numericVal - a.numericVal;
  }

  /**
   * Check whether a confirmation modal should be skipped for a given storage key.
   */
  async function shouldSkipConfirm(storageKey) {
    if (!storageKey || typeof browser === 'undefined' || !browser.storage || !browser.storage.local) {
      return false;
    }
    try {
      const res = await browser.storage.local.get(storageKey);
      return Boolean(res && res[storageKey] === true);
    } catch {
      return false;
    }
  }

  /**
   * Persist whether a confirmation modal should be skipped permanently.
   */
  async function setSkipConfirm(storageKey, value = true) {
    if (!storageKey || typeof browser === 'undefined' || !browser.storage || !browser.storage.local) {
      return false;
    }
    try {
      await browser.storage.local.set({ [storageKey]: Boolean(value) });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Render a reusable Steam-themed confirmation modal for tracked collection actions.
   */
  function showTrackedConfirmModal(opts) {
    if (typeof document === 'undefined' || !opts) return () => {};
    const prevModal = document.querySelector('.sbt-tracked-confirm-modal');
    if (prevModal) prevModal.remove();

    let shell = null;
    shell = createModalShell({
      overlayClass: 'sbt-tracked-confirm-modal',
      modalClass: 'sbt-games-modal',
      withHeader: true,
      title: opts.title || 'Confirm'
    });
    if (!shell) return () => {};

    const body = el('div', 'sbt-games-modal-body');
    if (opts.summaryText) {
      body.appendChild(el('p', 'sbt-games-modal-text', opts.summaryText));
    }
    for (const warnText of (opts.warnings || [])) {
      if (warnText) body.appendChild(el('p', 'sbt-games-modal-warn', warnText));
    }

    const items = opts.items || [];
    if (items.length > 0) {
      const previewList = el('ul', 'sbt-groups-modal-list');
      const previewLimit = 8;
      for (let i = 0; i < Math.min(items.length, previewLimit); i++) {
        previewList.appendChild(el('li', '', items[i]));
      }
      if (items.length > previewLimit) {
        previewList.appendChild(el('li', 'sbt-groups-modal-more', '...and ' + (items.length - previewLimit) + ' more'));
      }
      body.appendChild(previewList);
    }

    let skipCheckbox = null;
    if (opts.skipStorageKey) {
      const skipLabel = el('label', 'sbt-confirm-skip-label');
      skipCheckbox = el('input', 'sbt-confirm-skip-checkbox');
      skipCheckbox.type = 'checkbox';
      skipCheckbox.checked = false;
      skipLabel.appendChild(skipCheckbox);
      skipLabel.appendChild(el('span', 'sbt-confirm-skip-text', opts.skipLabel || "Don't show this warning again"));
      body.appendChild(skipLabel);
    }
    shell.modal.appendChild(body);

    const footer = el('div', 'sbt-modal-footer');
    const actions = el('div', 'sbt-modal-actions');

    const cancelBtn = el('button', 'sbt-btn sbt-btn-secondary', 'Cancel');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', shell.close);

    const confirmBtn = el('button', 'sbt-btn sbt-btn-danger', opts.confirmLabel || 'Confirm');
    confirmBtn.type = 'button';
    confirmBtn.addEventListener('click', async () => {
      const shouldSaveSkip = Boolean(opts.skipStorageKey && skipCheckbox && skipCheckbox.checked);
      shell.close();
      if (shouldSaveSkip) {
        await setSkipConfirm(opts.skipStorageKey, true);
      }
      if (typeof opts.onConfirm === 'function') opts.onConfirm();
    });

    actions.appendChild(cancelBtn);
    actions.appendChild(confirmBtn);
    footer.appendChild(actions);
    shell.modal.appendChild(footer);

    document.body.appendChild(shell.overlay);
    return shell.close;
  }

  function createResetWarningButton(skipStorageKey, onReset) {
    const btn = el('button', 'sbt-btn sbt-btn-secondary sbt-btn-sm sbt-reset-warn-btn', 'Reset warning');
    btn.type = 'button';
    btn.title = 'Re-enable the confirmation warning dialog';
    btn.style.display = 'none';
    btn.addEventListener('click', async () => {
      await setSkipConfirm(skipStorageKey, false);
      btn.style.display = 'none';
      if (typeof onReset === 'function') onReset();
    });
    return btn;
  }

  async function refreshResetWarningButton(btn, skipStorageKey) {
    if (!btn || !skipStorageKey) return false;
    const skipped = await shouldSkipConfirm(skipStorageKey);
    btn.style.display = skipped ? 'inline-flex' : 'none';
    return skipped;
  }

  function createRenderScheduler(renderFn, shouldSkipFn, debounceMs = 150) {
    let isRendering = false;
    let pendingRender = false;
    let debounceTimer = null;

    async function run() {
      if (isRendering) {
        pendingRender = true;
        return;
      }
      isRendering = true;
      try {
        do {
          pendingRender = false;
          await renderFn();
        } while (pendingRender);
      } finally {
        isRendering = false;
      }
    }

    function schedule() {
      if (typeof shouldSkipFn === 'function' && shouldSkipFn()) return;
      if (debounceTimer !== null) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (typeof shouldSkipFn === 'function' && shouldSkipFn()) return;
        run();
      }, debounceMs);
    }

    return { run, schedule };
  }

  function renderTrackedPinButton(actionsEl, opts) {
    if (!actionsEl || !opts) return null;
    const btnClass = opts.btnClass || 'sbt-group-pin-btn';
    let pinBtn = actionsEl.querySelector('.' + btnClass);

    if (opts.hidden) {
      if (pinBtn) pinBtn.remove();
      return null;
    }

    if (!pinBtn) {
      const classes = ['sbt-btn', 'sbt-btn-sm', 'sbt-group-pin-btn'];
      if (btnClass !== 'sbt-group-pin-btn') classes.push(btnClass);
      pinBtn = el('button', classes.join(' '));
      pinBtn.type = 'button';
      pinBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (typeof opts.onToggle === 'function') opts.onToggle();
      });
      if (opts.insertBeforeEl && opts.insertBeforeEl.parentNode === actionsEl) {
        actionsEl.insertBefore(pinBtn, opts.insertBeforeEl);
      } else if (opts.prepend) {
        actionsEl.insertBefore(pinBtn, actionsEl.firstChild);
      } else {
        actionsEl.appendChild(pinBtn);
      }
    }

    const isPinned = Boolean(opts.isPinned);
    pinBtn.textContent = isPinned ? 'Pinned' : 'Pin';
    pinBtn.setAttribute('aria-pressed', isPinned ? 'true' : 'false');
    pinBtn.title = isPinned ? opts.pinnedTitle : opts.unpinnedTitle;
    pinBtn.classList.toggle('sbt-group-pin-active', isPinned);
    pinBtn.disabled = Boolean(opts.disabled);
    return pinBtn;
  }

  async function postFormWithRateLimitRetry(url, bodyString, parseOkResponseFn, opts = {}) {
    const rateLimitDelayMs = opts.rateLimitDelayMs || 2500;
    const isAbortedFn = opts.isAbortedFn || (() => false);
    const signal = opts.signal || null;

    for (let attempt = 0; attempt < 2; attempt++) {
      if (isAbortedFn() || (signal && signal.aborted)) {
        return { ok: false, aborted: true, reason: 'Stopped' };
      }

      let res;
      try {
        res = await fetch(url, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'X-Requested-With': 'XMLHttpRequest'
          },
          body: bodyString,
          signal: signal || undefined
        });
      } catch (err) {
        if (err && err.name === 'AbortError') {
          return { ok: false, aborted: true, reason: 'Stopped' };
        }
        return { ok: false, reason: 'Network error' };
      }

      if (res.status === 429) {
        if (attempt === 0 && !isAbortedFn() && !(signal && signal.aborted)) {
          try {
            await delay(rateLimitDelayMs, signal);
          } catch (err) {
            if (err && err.name === 'AbortError') {
              return { ok: false, aborted: true, reason: 'Stopped' };
            }
          }
          continue;
        }
        return { ok: false, reason: 'Rate limited (429)' };
      }

      if (!res.ok) {
        return { ok: false, reason: 'HTTP ' + res.status };
      }

      let text = '';
      try {
        text = await res.text();
      } catch (e) {
        return { ok: true };
      }
      return typeof parseOkResponseFn === 'function' ? parseOkResponseFn(text) : { ok: true };
    }

    return { ok: false, reason: 'Rate limited' };
  }

  async function runTrackedBatchLoop(targets, processItemFn, opts = {}) {
    const stepDelayMs = opts.stepDelayMs || 450;
    const maxConsecutiveFailures = opts.maxConsecutiveFailures || 3;
    const isAbortedFn = opts.isAbortedFn || (() => false);
    const signal = opts.signal || null;
    const shouldSkipItemFn = opts.shouldSkipItemFn || (() => false);
    const onItemOutcome = opts.onItemOutcome || (() => {});
    const onStepTick = opts.onStepTick || (() => {});

    let succeeded = 0;
    let failed = 0;
    let consecutiveFailures = 0;
    let lastError = '';

    for (let i = 0; i < targets.length; i++) {
      if (isAbortedFn() || (signal && signal.aborted)) break;
      const target = targets[i];
      if (!target || shouldSkipItemFn(target)) continue;

      const res = await processItemFn(target);
      if ((res && res.aborted) || isAbortedFn() || (signal && signal.aborted)) {
        break;
      }
      if (res && res.ok) {
        succeeded++;
        consecutiveFailures = 0;
      } else {
        failed++;
        consecutiveFailures++;
        lastError = (res && res.reason) || 'Failed';
        if (consecutiveFailures >= maxConsecutiveFailures) {
          onItemOutcome(target, res);
          onStepTick();
          break;
        }
      }

      onItemOutcome(target, res);
      onStepTick();

      if (!isAbortedFn() && !(signal && signal.aborted) && i < targets.length - 1) {
        try {
          await delay(stepDelayMs, signal);
        } catch (err) {
          if (err && err.name === 'AbortError') break;
        }
      }
    }

    return { succeeded, failed, lastError };
  }

  return {
    CURRENCY_SYMBOLS,
    CURRENCY_ISO_CODES,
    ISO_TO_CURRENCY,
    DEFAULT_CURRENCY_SYMBOL,
    ZERO_DECIMAL_CURRENCIES,
    COUNTRY_TO_CURRENCY,
    TRACKED_SORT_MODES,
    VALID_TRACKED_SORT_MODES,
    el,
    attachModalEscape,
    createModalShell,
    delay,
    getScriptTextMatch,
    parseSteamSessionId,
    formatShortDate,
    getAccountStorageScope,
    getTrackedAccountCandidateKeys,
    loadTrackedCollectionState,
    saveTrackedCollectionState,
    syncTrackedCollectionState,
    compareTrackedItems,
    shouldSkipConfirm,
    setSkipConfirm,
    showTrackedConfirmModal,
    createResetWarningButton,
    refreshResetWarningButton,
    createRenderScheduler,
    renderTrackedPinButton,
    postFormWithRateLimitRetry,
    runTrackedBatchLoop,
    getCurrencySymbol,
    inferCurrencyFromText,
    inferCurrencyFromCountry,
    parseSteamPriceToCents,
    formatPriceMinorUnits,
    encodeMarketHashName,
    buildMarketListingUrl,
    parseJsonAttribute,
    parseApplicationConfig,
    getOwnProfileIdsFromDom,
    isOwnSteamPage,
    extractTopCompactQty,
    parseOrderbookBook,
    fetchMarketAction,
    fetchMarketOrderbook,
    fetchPriceOverview,
    extractItemNameIdFromHtml,
    extractTotalListingsFromSummary,
    fetchListingPriceFallback,
    makeMarketSessionCacheKey,
    getMarketSessionCache,
    flushMarketSessionCache,
    saveMarketSessionCache,
    scoreMarketPriceCompleteness,
    chooseBetterPriceData,
    searchAppMarketItems,
    fetchUnifiedMarketPrice
  };
})();
