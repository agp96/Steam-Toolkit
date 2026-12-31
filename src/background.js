/**
 * Steam Toolkit — Background Service
 *
 * Handles Fanatical deal pricing, Drive (Google Drive / Google Sheets / OneDrive)
 * .ods library sync, Steam Store card/booster lookups, ASF IPC checks, STM bot list
 * caching, and shared market price session caching.
 */

const FANATICAL_STORE_ID = '15';
const ITAD_FANATICAL_SHOP_ID = 6;
const ITAD_DEFAULT_COUNTRY = 'ES';
const FANATICAL_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const FANATICAL_PARTIAL_TTL_MS = 5 * 60 * 1000; // 5 minutes for partial responses
const FANATICAL_EMPTY_TTL_MS = 30 * 60 * 1000; // 30 minutes for confirmed missing/empty ITAD+CheapShark responses
const APP_META_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const APP_META_EMPTY_TTL_MS = 30 * 60 * 1000; // 30 minutes
const FX_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const STM_BOTS_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const DEFAULT_USD_TO_EUR = 0.92;
const ODS_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000; // Auto-sync Drive every 6 hours
const ODS_SYNC_RETRY_COOLDOWN_MS = 5 * 60 * 1000; // Cooldown after failed background sync
const ODS_SYNC_FAIL_KEY = 'sbt_ods_sync_fail_v1';

let _activeSyncPromise = null;
let _usdRatesPromise = null;

browser.runtime.onMessage.addListener((message) => {
  if (!message || !message.action) return;

  if (message.action === 'SBT_GET_FANATICAL_PRICE') {
    return handleFanaticalPriceRequest(message.payload || {}).catch((error) => ({
      success: false,
      error: error.message
    }));
  }

  if (message.action === 'SBT_PARSE_ODS_BASE64') {
    return handleParseOdsBase64(message.base64).catch((error) => ({
      success: false,
      error: error.message
    }));
  }

  if (message.action === 'SBT_SYNC_DRIVE_URL') {
    return handleSyncDriveUrl(message.url).catch((error) => ({
      success: false,
      error: error.message
    }));
  }

  if (message.action === 'SBT_CHECK_ODS_GAME') {
    return handleCheckOdsGame(message.rawTitle).catch((error) => ({
      loaded: false,
      owned: false,
      error: error.message
    }));
  }

  if (message.action === 'SBT_GET_CARDS_AND_BOOSTER') {
    return handleCardsAndBoosterRequest(
      message.appId,
      Boolean(message.hasTradingCardsInDom),
      message.country,
      message.currency
    ).catch((error) => ({
      success: false,
      error: error.message
    }));
  }

  if (message.action === 'SBT_GET_APP_METADATA') {
    return handleAppMetadataRequest(message.appId).catch((error) => ({
      success: false,
      error: error.message
    }));
  }

  if (message.action === 'SBT_ASF_TEST_AND_STATUS') {
    return handleAsfTestAndStatus().catch((error) => ({
      success: false,
      error: error.message
    }));
  }

  if (message.action === 'SBT_STM_GET_BOTS_LIST') {
    return handleGetStmBotsList().catch((error) => ({
      success: false,
      error: error.message
    }));
  }

  if (message.action === 'SBT_GET_GAMECARD_PRICES_CACHE') {
    return handleGetSessionPricesCache(message.keys).catch((error) => ({
      success: false,
      prices: {},
      error: error.message
    }));
  }

  if (message.action === 'SBT_SET_GAMECARD_PRICE_CACHE') {
    return handleSetSessionPriceCache(message.key, message.data, message.ttlMs).catch((error) => ({
      success: false,
      error: error.message
    }));
  }

  if (message.action === 'SBT_SET_GAMECARD_PRICES_CACHE_BATCH') {
    return handleSetSessionPricesCacheBatch(message.entries).catch((error) => ({
      success: false,
      error: error.message
    }));
  }
});

// ──────────────────────────────────────────────
// .ODS Library Sync (Google Drive, Google Sheets & OneDrive)
// ──────────────────────────────────────────────

async function handleParseOdsBase64(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const parsedLib = await SBT_ODS.parseODSBuffer(bytes.buffer);
  await browser.storage.local.set({
    sbt_ods_library: parsedLib,
    sbt_ods_source: 'local'
  });
  return { success: true, totalGames: parsedLib.uniqueGames };
}

async function performSyncDriveUrl(cleanUrl) {
  const buffer = await downloadCloudOdsFile(cleanUrl);
  const parsedLib = await SBT_ODS.parseODSBuffer(buffer);

  await browser.storage.local.set({
    sbt_ods_library: parsedLib,
    sbt_ods_source: 'drive',
    sbt_drive_url: cleanUrl,
    sbt_drive_last_sync: Date.now()
  });
  await browser.storage.local.remove(['sbt_onedrive_url', 'sbt_onedrive_last_sync', ODS_SYNC_FAIL_KEY]).catch(() => {});

  return { success: true, totalGames: parsedLib.uniqueGames };
}

function handleSyncDriveUrl(rawUrl) {
  const cleanUrl = (rawUrl || '').trim();
  if (!cleanUrl) return Promise.reject(new Error('Empty URL'));

  const prev = _activeSyncPromise;
  const run = (async () => {
    if (prev) {
      await prev.catch(() => {});
    }
    return await performSyncDriveUrl(cleanUrl);
  })();

  _activeSyncPromise = run;
  return run.finally(() => {
    if (_activeSyncPromise === run) {
      _activeSyncPromise = null;
    }
  });
}

function isZipBuffer(buffer) {
  if (!buffer || buffer.byteLength < 4) return false;
  const view = new DataView(buffer);
  return view.getUint32(0, true) === 0x04034b50; // PK\x03\x04
}

async function fetchZipBuffer(url) {
  const resp = await fetch(url);
  if (!resp.ok) return null;
  const buf = await resp.arrayBuffer();
  return isZipBuffer(buf) ? buf : null;
}

function extractGoogleDriveFileId(parsedUrl) {
  const pathMatch = parsedUrl.pathname.match(/\/file\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)/);
  if (pathMatch && pathMatch[1]) return pathMatch[1];

  const paramId = parsedUrl.searchParams.get('id');
  if (paramId && /^[a-zA-Z0-9_-]+$/.test(paramId)) return paramId;

  return null;
}

function extractGoogleSheetExportUrl(parsedUrl) {
  const pubMatch = parsedUrl.pathname.match(/\/spreadsheets\/(?:u\/\d+\/)?d\/e\/([a-zA-Z0-9_-]+)/);
  if (pubMatch && pubMatch[1]) {
    return 'https://docs.google.com/spreadsheets/d/e/' + encodeURIComponent(pubMatch[1]) + '/pub?output=ods';
  }
  const match = parsedUrl.pathname.match(/\/spreadsheets\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)/);
  if (match && match[1]) {
    return 'https://docs.google.com/spreadsheets/d/' + encodeURIComponent(match[1]) + '/export?format=ods';
  }
  return null;
}

function encodeUtf8Base64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\//g, '_').replace(/\+/g, '-').replace(/=+$/, '');
}

async function downloadCloudOdsFile(shareUrl) {
  let parsedUrl;
  try {
    parsedUrl = new URL(shareUrl.trim());
  } catch (e) {
    throw new Error('Invalid URL format.');
  }
  if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
    throw new Error('Only HTTP/HTTPS URLs are supported.');
  }

  const host = parsedUrl.hostname.toLowerCase();

  // 1. Google Sheets (export directly as .ods)
  if (host === 'docs.google.com') {
    const exportUrl = extractGoogleSheetExportUrl(parsedUrl);
    if (exportUrl) {
      const buf = await fetchZipBuffer(exportUrl);
      if (buf) return buf;
      throw new Error("Google Sheets did not return a valid .ods file. Ensure sharing is set to 'Anyone with the link'.");
    }
  }

  // 2. Google Drive (.ods file or Sheet linked via drive.google.com)
  if (host === 'drive.google.com' || host === 'drive.usercontent.google.com') {
    const fileId = extractGoogleDriveFileId(parsedUrl);
    if (fileId) {
      const candidates = [
        'https://drive.usercontent.google.com/download?id=' + encodeURIComponent(fileId) + '&export=download&confirm=t',
        'https://drive.google.com/uc?export=download&confirm=t&id=' + encodeURIComponent(fileId),
        'https://docs.google.com/spreadsheets/d/' + encodeURIComponent(fileId) + '/export?format=ods'
      ];
      for (const candidateUrl of candidates) {
        try {
          const buf = await fetchZipBuffer(candidateUrl);
          if (buf) return buf;
        } catch (e) { /* try next candidate */ }
      }
      throw new Error("Google Drive did not return a valid .ods file. Ensure sharing is set to 'Anyone with the link'.");
    }
  }

function isOneDriveHost(host) {
  return host === 'onedrive.live.com'
    || host.endsWith('.onedrive.live.com')
    || host === '1drv.ms'
    || host.endsWith('.1drv.ms')
    || host === '1drv.com'
    || host.endsWith('.1drv.com')
    || host.endsWith('.sharepoint.com');
}

  // 3. OneDrive / SharePoint / direct .ods URL
  const directUrlObj = new URL(parsedUrl.href);
  if (/embed/i.test(directUrlObj.pathname)) {
    directUrlObj.pathname = directUrlObj.pathname.replace(/embed(?=\/?$)/i, 'download');
  }
  if (!directUrlObj.searchParams.has('download')) {
    directUrlObj.searchParams.set('download', '1');
  }
  const directUrl = directUrlObj.href;

  if (isOneDriveHost(host)) {
    try {
      const b64 = encodeUtf8Base64Url(shareUrl.trim());
      const apiUrl = 'https://api.onedrive.com/v1.0/shares/u!' + b64 + '/root/content';
      const buf = await fetchZipBuffer(apiUrl);
      if (buf) return buf;
    } catch (e) { /* continue */ }
  }

  const resp = await fetch(directUrl);
  if (!resp.ok) throw new Error('HTTP ' + resp.status);

  const buffer = await resp.arrayBuffer();
  if (isZipBuffer(buffer)) return buffer;

  throw new Error("Drive blocked direct download. Share the file as 'Anyone with the link' or paste the Embed src URL for OneDrive.");
}

async function handleCheckOdsGame(rawTitle) {
  const stored = await browser.storage.local.get([
    'sbt_ods_library',
    'sbt_ods_source',
    'sbt_drive_url',
    'sbt_drive_last_sync',
    'sbt_onedrive_url',
    'sbt_onedrive_last_sync',
    ODS_SYNC_FAIL_KEY
  ]);

  let lib = stored.sbt_ods_library;
  const isLocalSource = stored.sbt_ods_source === 'local';
  const driveUrl = stored.sbt_drive_url || stored.sbt_onedrive_url;
  const lastSync = stored.sbt_drive_last_sync || stored.sbt_onedrive_last_sync || 0;

  const failEntry = stored[ODS_SYNC_FAIL_KEY];
  const inFailCooldown = Boolean(
    failEntry
    && failEntry.url
    && failEntry.url === driveUrl
    && failEntry.expiresAt
    && Date.now() < failEntry.expiresAt
  );
  if (!isLocalSource && driveUrl && !inFailCooldown && (!lib || (Date.now() - lastSync > ODS_SYNC_INTERVAL_MS))) {
    try {
      const syncPromise = _activeSyncPromise || handleSyncDriveUrl(driveUrl);
      const syncRes = await syncPromise;
      if (syncRes && syncRes.success) {
        const refreshed = await browser.storage.local.get('sbt_ods_library');
        lib = refreshed.sbt_ods_library;
      }
    } catch (e) {
      await browser.storage.local.set({
        [ODS_SYNC_FAIL_KEY]: {
          url: driveUrl,
          expiresAt: Date.now() + ODS_SYNC_RETRY_COOLDOWN_MS
        }
      }).catch(() => {});
    }
  }

  if (!lib || !lib.gamesMap) {
    return { loaded: false, owned: false, platforms: [], hasUrl: Boolean(driveUrl), source: stored.sbt_ods_source || null };
  }

  const match = SBT_ODS.findGameInLibrary(lib.gamesMap, rawTitle);
  const driveActive = !isLocalSource && Boolean(driveUrl);
  if (match) {
    return {
      loaded: true,
      owned: true,
      platforms: match.platforms,
      matchedTitle: match.originalTitle,
      totalGames: lib.uniqueGames,
      hasUrl: driveActive,
      hasSavedUrl: Boolean(driveUrl),
      source: stored.sbt_ods_source || null
    };
  }

  return {
    loaded: true,
    owned: false,
    platforms: [],
    totalGames: lib.uniqueGames,
    hasUrl: driveActive,
    hasSavedUrl: Boolean(driveUrl),
    source: stored.sbt_ods_source || null
  };
}

// ──────────────────────────────────────────────
// Fanatical Deals (ITAD + CheapShark Fallback)
// ──────────────────────────────────────────────

async function readSessionTtlEntry(key) {
  const res = await getBucketEntries(TTL_CACHE_STORAGE_KEY, [key]);
  return res[key] || null;
}

async function writeSessionTtlEntry(key, payload, ttlMs) {
  await setBucketEntry(TTL_CACHE_STORAGE_KEY, TTL_CACHE_MAX_ENTRIES, key, payload, ttlMs);
}

async function getUsdRates() {
  const rateKey = 'sbt_usd_fx_rates_v1';
  const entry = await readSessionTtlEntry(rateKey);
  if (entry && entry.rates) {
    return entry.rates;
  }
  if (_usdRatesPromise) {
    return _usdRatesPromise;
  }
  _usdRatesPromise = (async () => {
    try {
      const resp = await fetch('https://api.frankfurter.app/latest?from=USD');
      if (resp.ok) {
        const data = await resp.json();
        if (data && data.rates && typeof data.rates === 'object') {
          const rates = { ...data.rates, USD: 1 };
          await writeSessionTtlEntry(rateKey, { rates }, FX_CACHE_TTL_MS);
          return rates;
        }
      }
    } catch (err) { /* ignore */ }
    return { USD: 1, EUR: DEFAULT_USD_TO_EUR };
  })();
  try {
    return await _usdRatesPromise;
  } finally {
    _usdRatesPromise = null;
  }
}

function buildFanaticalSearchUrl(gameName) {
  return gameName
    ? 'https://www.fanatical.com/en/search?search=' + encodeURIComponent(gameName)
    : 'https://www.fanatical.com/en/';
}

async function formatItadPrice(priceObj, targetCurrency = 3) {
  if (!priceObj || typeof priceObj.amount !== 'number' || priceObj.amount < 0) return null;
  const isoMap = SBT_Utils.ISO_TO_CURRENCY || { EUR: 3, USD: 1, GBP: 2 };
  const sourceCurrency = isoMap[String(priceObj.currency || '').toUpperCase()];
  if (sourceCurrency) {
    return formatAmountForTarget(Math.round(priceObj.amount * 100), sourceCurrency, targetCurrency, true);
  }
  return priceObj.amount.toFixed(2).replace('.', ',') + ' ' + (priceObj.currency || '');
}

function parseItadBundles(entry, rawBundles) {
  const bundlesList = Array.isArray(rawBundles) ? rawBundles : [];
  const now = Date.now();
  const activeBundles = [];
  const pastBundles = [];

  for (const b of bundlesList) {
    if (!b || typeof b !== 'object') continue;
    const expiryMs = b.expiry ? Date.parse(b.expiry) : NaN;
    const isActive = !b.expiry || (Number.isFinite(expiryMs) && expiryMs > now);
    const item = {
      title: typeof b.title === 'string' && b.title.trim() ? b.title.trim() : 'Bundle',
      store: (b.page && typeof b.page.name === 'string') ? b.page.name.trim() : '',
      url: sanitizeHttpUrl(b.details) || sanitizeHttpUrl(b.url),
      expiry: typeof b.expiry === 'string' ? b.expiry : null,
      expiryMs: Number.isFinite(expiryMs) ? expiryMs : 0
    };
    if (isActive) {
      activeBundles.push(item);
    } else {
      pastBundles.push(item);
    }
  }

  pastBundles.sort((a, b) => b.expiryMs - a.expiryMs);

  const reportedTotal = (entry && typeof entry.bundled === 'number' && Number.isFinite(entry.bundled) && entry.bundled >= 0)
    ? Math.round(entry.bundled)
    : 0;
  const totalCount = Math.max(reportedTotal, activeBundles.length + pastBundles.length);
  const infoUrl = sanitizeHttpUrl(entry && entry.urls && entry.urls.info)
    || sanitizeHttpUrl(entry && entry.urls && entry.urls.history);

  const stripExpiryMs = (b) => ({ title: b.title, store: b.store, url: b.url, expiry: b.expiry });

  return {
    totalCount,
    activeCount: activeBundles.length,
    activeBundles: activeBundles.slice(0, 3).map(stripExpiryMs),
    latestPast: pastBundles[0] ? stripExpiryMs(pastBundles[0]) : null,
    infoUrl
  };
}

async function fetchItadPricesPayload(appId, country = ITAD_DEFAULT_COUNTRY, shops = null) {
  const body = {
    country: country || ITAD_DEFAULT_COUNTRY,
    apps: [appId]
  };
  if (Array.isArray(shops) && shops.length > 0) {
    body.shops = shops;
  }

  const resp = await fetch('https://api.augmentedsteam.com/prices/v2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!resp.ok) return null;

  const json = await resp.json().catch(() => null);
  return (json && typeof json === 'object') ? json : null;
}

async function parseItadBestPrices(entry, targetCurrency) {
  if (!entry || typeof entry !== 'object') return null;

  let current = null;
  if (entry.current && entry.current.price) {
    const price = await formatItadPrice(entry.current.price, targetCurrency);
    if (price) {
      const regular = (await formatItadPrice(entry.current.regular, targetCurrency)) || price;
      const cut = Math.round(Number(entry.current.cut || 0));
      current = {
        price,
        regular,
        cut,
        shop: (entry.current.shop && typeof entry.current.shop.name === 'string')
          ? entry.current.shop.name.trim()
          : '',
        voucher: (typeof entry.current.voucher === 'string' && entry.current.voucher.trim())
          ? entry.current.voucher.trim()
          : null,
        url: sanitizeHttpUrl(entry.current.url)
      };
    }
  }

  let lowest = null;
  if (entry.lowest && entry.lowest.price) {
    const price = await formatItadPrice(entry.lowest.price, targetCurrency);
    if (price) {
      const cut = Math.round(Number(entry.lowest.cut || 0));
      lowest = {
        price,
        cut,
        shop: (entry.lowest.shop && typeof entry.lowest.shop.name === 'string')
          ? entry.lowest.shop.name.trim()
          : '',
        timestamp: typeof entry.lowest.timestamp === 'string' ? entry.lowest.timestamp : null
      };
    }
  }

  const infoUrl = sanitizeHttpUrl(entry.urls && entry.urls.info);
  const historyUrl = sanitizeHttpUrl(entry.urls && entry.urls.history) || infoUrl;

  if (!current && !lowest) return null;
  return { current, lowest, infoUrl, historyUrl };
}

async function fetchFanaticalFromItad(appId, fallbackTitle = '', country = ITAD_DEFAULT_COUNTRY, targetCurrency = 3) {
  const numericId = parseInt(appId, 10);
  if (!numericId || Number.isNaN(numericId)) return null;

  const key = 'app/' + numericId;
  const allJson = await fetchItadPricesPayload(numericId, country, null).catch(() => null);
  const allEntry = allJson && allJson.prices && allJson.prices[key];

  let fanJson = null;
  let fanAttempted = false;
  if (!allJson) {
    fanAttempted = true;
    fanJson = await fetchItadPricesPayload(numericId, country, [ITAD_FANATICAL_SHOP_ID]).catch(() => null);
  } else if (allEntry && allEntry.current && (!allEntry.current.shop || allEntry.current.shop.id !== ITAD_FANATICAL_SHOP_ID)) {
    fanAttempted = true;
    fanJson = await fetchItadPricesPayload(numericId, country, [ITAD_FANATICAL_SHOP_ID]).catch(() => null);
  }

  const fanEntry = fanJson && fanJson.prices && fanJson.prices[key];
  const bundleSourceJson = allJson || fanJson;
  const bundleSourceEntry = allEntry || fanEntry;
  const bundles = (bundleSourceEntry || (bundleSourceJson && Array.isArray(bundleSourceJson.bundles)))
    ? parseItadBundles(bundleSourceEntry, bundleSourceJson && bundleSourceJson.bundles)
    : null;

  const bestPrices = await parseItadBestPrices(allEntry, targetCurrency);

  let deal = null;
  const dealEntry = fanEntry || (allEntry && allEntry.current && allEntry.current.shop && allEntry.current.shop.id === ITAD_FANATICAL_SHOP_ID ? allEntry : null);
  const current = dealEntry && dealEntry.current;
  if (current && current.price && (!current.shop || current.shop.id === ITAD_FANATICAL_SHOP_ID)) {
    const currentPrice = await formatItadPrice(current.price, targetCurrency);
    if (currentPrice) {
      const retailPrice = (await formatItadPrice(current.regular, targetCurrency)) || currentPrice;
      const discountPercent = Math.round(Number(current.cut || 0));

      let lowestPrice = null;
      if (dealEntry.lowest && dealEntry.lowest.price && (!dealEntry.lowest.shop || dealEntry.lowest.shop.id === ITAD_FANATICAL_SHOP_ID)) {
        lowestPrice = await formatItadPrice(dealEntry.lowest.price, targetCurrency);
      }

      deal = {
        gameName: fallbackTitle,
        currentPrice,
        retailPrice,
        discountPercent,
        isOnSale: discountPercent > 0,
        lowestPrice,
        voucher: current.voucher || null,
        url: buildFanaticalSearchUrl(fallbackTitle)
      };
    }
  }

  const complete = Boolean(allJson) && (!fanAttempted || Boolean(fanJson));
  if (!deal && !bundles && !bestPrices) {
    return complete ? { deal: null, bundles: null, bestPrices: null, complete: true } : null;
  }
  return { deal, bundles, bestPrices, complete };
}

async function handleFanaticalPriceRequest({ appId, cleanTitle, country = ITAD_DEFAULT_COUNTRY, currency = 3 }) {
  const safeCountry = String(country || ITAD_DEFAULT_COUNTRY).toUpperCase();
  const targetCurrency = Number(currency) || SBT_Utils.inferCurrencyFromCountry(safeCountry);
  const cacheKey = 'sbt_fanatical_v6_' + safeCountry + '_' + targetCurrency + '_' + (appId || (cleanTitle || '').toLowerCase());

  const cachedEntry = await readSessionTtlEntry(cacheKey);
  if (cachedEntry && cachedEntry.data) {
    const c = cachedEntry.data;
    if (c.deal === null && c.bundles === null && c.bestPrices === null) {
      return { success: false, error: 'Not available on Fanatical' };
    }
    return { success: true, data: cachedEntry.data };
  }

  let itadResult = null;
  if (appId) {
    try { itadResult = await fetchFanaticalFromItad(appId, cleanTitle, safeCountry, targetCurrency); } catch (e) {}
  }

  let deal = itadResult ? itadResult.deal : null;
  const bundles = itadResult ? itadResult.bundles : null;
  const bestPrices = itadResult ? itadResult.bestPrices : null;

  let cheapSharkCheckedApp = false;
  if (!deal && appId) {
    try {
      const csApp = await fetchPriceBySteamAppId(appId, cleanTitle, targetCurrency);
      cheapSharkCheckedApp = csApp.foundGame;
      deal = csApp.deal;
    } catch (e) {}
  }
  if (!deal && !cheapSharkCheckedApp && cleanTitle) {
    try { deal = await fetchPriceByTitle(cleanTitle, appId, targetCurrency); } catch (e) {}
  }

  if (deal !== null || bundles !== null || bestPrices !== null) {
    const data = { deal, bundles, bestPrices };
    const ttlMs = (itadResult && itadResult.complete) ? FANATICAL_CACHE_TTL_MS : FANATICAL_PARTIAL_TTL_MS;
    await writeSessionTtlEntry(cacheKey, { data }, ttlMs);
    return { success: true, data };
  }

  if (itadResult && itadResult.complete) {
    await writeSessionTtlEntry(cacheKey, { data: { deal: null, bundles: null, bestPrices: null } }, FANATICAL_EMPTY_TTL_MS);
  }

  return { success: false, error: 'Not available on Fanatical' };
}

// ──────────────────────────────────────────────
// HowLongToBeat & OpenCritic (via Augmented Steam App API)
// ──────────────────────────────────────────────

function sanitizeHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') ? parsed.href : null;
  } catch (e) {
    return null;
  }
}

function parsePositiveMinutes(value) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : null;
}

async function handleAppMetadataRequest(appId) {
  const numericId = parseInt(appId, 10);
  if (!numericId || Number.isNaN(numericId)) {
    return { success: false, error: 'Invalid appId' };
  }

  const cacheKey = 'sbt_app_meta_v1_' + numericId;
  const cachedEntry = await readSessionTtlEntry(cacheKey);
  if (cachedEntry && cachedEntry.data) {
    return { success: true, data: cachedEntry.data };
  }

  const resp = await fetch('https://api.augmentedsteam.com/app/' + numericId + '/v2');
  if (!resp.ok) {
    return { success: false, error: 'HTTP ' + resp.status };
  }

  const json = await resp.json().catch(() => null);
  if (!json || typeof json !== 'object') {
    return { success: false, error: 'Invalid response' };
  }

  let hltb = null;
  if (json.hltb && typeof json.hltb === 'object') {
    const story = parsePositiveMinutes(json.hltb.story);
    const extras = parsePositiveMinutes(json.hltb.extras);
    const complete = parsePositiveMinutes(json.hltb.complete);
    const url = sanitizeHttpUrl(json.hltb.url);
    if (story || extras || complete || url) {
      hltb = { story, extras, complete, url };
    }
  }

  let opencritic = null;
  const rawOc = json.reviews && json.reviews.opencritic;
  if (rawOc && typeof rawOc === 'object' && rawOc.score !== null && rawOc.score !== undefined && rawOc.score !== '') {
    const score = Number(rawOc.score);
    if (Number.isFinite(score) && score >= 0 && score <= 100) {
      opencritic = {
        score: Math.round(score),
        verdict: typeof rawOc.verdict === 'string' ? rawOc.verdict.trim() : '',
        url: sanitizeHttpUrl(rawOc.url)
      };
    }
  }

  const data = { hltb, opencritic };
  const hasUsefulData = Boolean((hltb && (hltb.story || hltb.extras || hltb.complete)) || opencritic);
  await writeSessionTtlEntry(
    cacheKey,
    { data },
    hasUsefulData ? APP_META_CACHE_TTL_MS : APP_META_EMPTY_TTL_MS
  );

  return { success: true, data };
}

async function fetchPriceBySteamAppId(appId, fallbackTitle, targetCurrency = 3) {
  const url = 'https://www.cheapshark.com/api/1.0/games?steamAppID=' + encodeURIComponent(appId);
  const resp = await fetch(url);
  if (!resp.ok) return { foundGame: false, deal: null };
  const games = await resp.json();
  if (!Array.isArray(games) || games.length === 0) return { foundGame: false, deal: null };
  const deal = await fetchDealDetails(games[0].gameID, fallbackTitle, targetCurrency);
  return { foundGame: true, deal };
}

async function fetchPriceByTitle(title, originalAppId, targetCurrency = 3) {
  const url = 'https://www.cheapshark.com/api/1.0/games?title=' + encodeURIComponent(title) + '&limit=5';
  const resp = await fetch(url);
  if (!resp.ok) return null;
  const games = await resp.json();
  if (!Array.isArray(games) || games.length === 0) return null;

  const normalizedTarget = SBT_ODS.normalizeTitle(title);
  const strAppId = originalAppId ? String(originalAppId) : '';
  const matched = (strAppId && games.find((g) => g.steamAppID === strAppId))
    || games.find((g) => (!g.steamAppID || (strAppId && g.steamAppID === strAppId)) && SBT_ODS.normalizeTitle(g.external) === normalizedTarget);

  if (!matched) return null;
  return await fetchDealDetails(matched.gameID, title, targetCurrency);
}

async function fetchDealDetails(gameID, fallbackTitle = '', targetCurrency = 3) {
  const url = 'https://www.cheapshark.com/api/1.0/games?id=' + encodeURIComponent(gameID);
  const resp = await fetch(url);
  if (!resp.ok) return null;

  const details = await resp.json();
  const deals = details.deals || [];
  const fanaticalDeal = deals.find((d) => d.storeID === FANATICAL_STORE_ID);
  if (!fanaticalDeal) return null;

  const retailUsd = parseFloat(fanaticalDeal.retailPrice || '0');
  const priceUsd = parseFloat(fanaticalDeal.price || '0');
  const savings = Math.round(parseFloat(fanaticalDeal.savings || '0'));
  const gameName = (details.info && details.info.title) || fallbackTitle || '';

  const [currentPrice, retailPrice] = await Promise.all([
    formatAmountForTarget(Math.round(priceUsd * 100), 1, targetCurrency, true),
    formatAmountForTarget(Math.round(retailUsd * 100), 1, targetCurrency, true)
  ]);

  return {
    gameName,
    currentPrice,
    retailPrice,
    discountPercent: savings,
    isOnSale: savings > 0,
    lowestPrice: null,
    voucher: null,
    url: buildFanaticalSearchUrl(gameName)
  };
}

// ──────────────────────────────────────────────
// Steam Store Cards & Booster Pack Market Info
// ──────────────────────────────────────────────

async function formatAmountForTarget(minorAmount, eCurrency, targetCurrency = 3, allowZero = false) {
  if (typeof minorAmount !== 'number' || (allowZero ? minorAmount < 0 : minorAmount <= 0)) return null;
  const sourceCurrency = Number(eCurrency) || Number(targetCurrency) || 3;
  const target = Number(targetCurrency) || sourceCurrency;

  if (sourceCurrency !== target) {
    const isoCodes = SBT_Utils.CURRENCY_ISO_CODES || { 1: 'USD', 2: 'GBP', 3: 'EUR' };
    const sourceIso = isoCodes[sourceCurrency];
    const targetIso = isoCodes[target];
    if (sourceIso && targetIso) {
      const rates = await getUsdRates();
      const sourceRate = rates[sourceIso];
      const targetRate = rates[targetIso];
      if (typeof sourceRate === 'number' && sourceRate > 0 && typeof targetRate === 'number' && targetRate > 0) {
        const converted = Math.round(minorAmount * (targetRate / sourceRate));
        return SBT_Utils.formatPriceMinorUnits(converted, target);
      }
    }
  }
  return SBT_Utils.formatPriceMinorUnits(minorAmount, sourceCurrency);
}

async function handleCardsAndBoosterRequest(
  appId,
  hasTradingCardsInDom = false,
  country = ITAD_DEFAULT_COUNTRY,
  currency = 3
) {
  if (!appId) return { success: false };

  const safeCountry = String(country || ITAD_DEFAULT_COUNTRY).toUpperCase();
  const targetCurrency = Number(currency) || SBT_Utils.inferCurrencyFromCountry(safeCountry);
  const cacheKey = 'sbt_market_buyorder_v8_' + safeCountry + '_' + targetCurrency + '_' + appId;

  const cachedEntry = await readSessionTtlEntry(cacheKey);
  if (cachedEntry && cachedEntry.data) {
    return {
      success: true,
      data: {
        ...cachedEntry.data,
        hasCards: Boolean(cachedEntry.data.hasCards || hasTradingCardsInDom)
      }
    };
  }

  const strAppId = String(appId);
  let cardsRes;
  let boosterRes = null;

  if (hasTradingCardsInDom) {
    [cardsRes, boosterRes] = await Promise.all([
      SBT_Utils.searchAppMarketItems(strAppId, 'item_class_2', { cardborder: ['cardborder_0'] }, 1, 'include'),
      SBT_Utils.searchAppMarketItems(strAppId, 'item_class_5', {}, 1, 'include')
    ]);
  } else {
    cardsRes = await SBT_Utils.searchAppMarketItems(strAppId, 'item_class_2', { cardborder: ['cardborder_0'] }, 1, 'include');
    const foundCards = (cardsRes.ok && cardsRes.data && cardsRes.data.total_count) || 0;
    if (foundCards > 0) {
      boosterRes = await SBT_Utils.searchAppMarketItems(strAppId, 'item_class_5', {}, 1, 'include');
    }
  }

  const totalCards = (cardsRes && cardsRes.ok && cardsRes.data && cardsRes.data.total_count) || 0;
  let boosterPrice = null;
  let boosterBuyOrderCount = null;
  let boosterTotalBuyOrders = null;
  let boosterMarketUrl = null;
  const boosterResults = boosterRes && boosterRes.ok && boosterRes.data && boosterRes.data.results;

  if (Array.isArray(boosterResults) && boosterResults.length > 0) {
    const item = boosterResults[0];
    const assetDesc = item.asset_description;
    const marketHashName = item.strHash || (assetDesc && assetDesc.market_hash_name) || item.hash_name || item.name;

    if (marketHashName) {
      boosterMarketUrl = SBT_Utils.buildMarketListingUrl(753, marketHashName);
      const boosterInfo = await fetchBoosterMarketPrice(marketHashName, safeCountry, targetCurrency);
      if (boosterInfo) {
        boosterPrice = boosterInfo.price;
        boosterBuyOrderCount = boosterInfo.buyOrderCount;
        boosterTotalBuyOrders = boosterInfo.totalBuyOrders;
      }

      if (!boosterPrice && typeof item.sell_price === 'number' && item.sell_price > 0) {
        const formatted = await formatAmountForTarget(item.sell_price, item.eCurrency || 1, targetCurrency);
        if (formatted) boosterPrice = formatted + ' (sell)';
      }
    }
  }

  const data = {
    hasCards: totalCards > 0 || Boolean(boosterPrice) || hasTradingCardsInDom,
    totalCards,
    boosterPrice,
    boosterBuyOrderCount,
    boosterTotalBuyOrders,
    boosterMarketUrl
  };

  const cardsValid = Boolean(cardsRes && cardsRes.ok && cardsRes.data && cardsRes.data.success !== false);
  const boosterValid = !boosterRes || Boolean(boosterRes.ok && boosterRes.data && boosterRes.data.success !== false);
  const searchSucceeded = cardsValid && boosterValid;
  if (searchSucceeded) {
    let ttlMs = 0;
    if (boosterPrice && !boosterPrice.includes('(sell)') && data.totalCards > 0) {
      ttlMs = 6 * 60 * 60 * 1000;
    } else if (boosterPrice && data.totalCards > 0) {
      ttlMs = 30 * 60 * 1000;
    } else if (!hasTradingCardsInDom && !data.hasCards) {
      ttlMs = 30 * 60 * 1000;
    } else if (data.hasCards) {
      ttlMs = data.totalCards > 0 ? 15 * 60 * 1000 : 5 * 60 * 1000;
    }

    if (ttlMs > 0) {
      await writeSessionTtlEntry(cacheKey, { data }, ttlMs);
    }
  }

  return { success: true, data };
}

async function buildBoosterInfoFromBook(book, targetCurrency) {
  const buyOrderPrice = await formatAmountForTarget(Number(book.amtMaxBuyOrder), book.eCurrency, targetCurrency);
  if (buyOrderPrice) {
    const rawTotalBuy = book.cBuyOrders !== null && book.cBuyOrders !== undefined && book.cBuyOrders !== ''
      ? Number(book.cBuyOrders)
      : NaN;
    return {
      price: buyOrderPrice,
      buyOrderCount: SBT_Utils.extractTopCompactQty(book.rgCompactBuyOrders, book.amtMaxBuyOrder),
      totalBuyOrders: Number.isFinite(rawTotalBuy) && rawTotalBuy >= 0 ? Math.round(rawTotalBuy) : null
    };
  }

  const sellOrderPrice = await formatAmountForTarget(Number(book.amtMinSellOrder), book.eCurrency, targetCurrency);
  if (sellOrderPrice) {
    return {
      price: sellOrderPrice + ' (sell)',
      buyOrderCount: null,
      totalBuyOrders: null
    };
  }

  return null;
}

async function fetchBoosterMarketPrice(marketHashName, country, targetCurrency) {
  try {
    let obRes = await SBT_Utils.fetchMarketAction('/market/orderbook', 'Load', [753, marketHashName], 'include');
    if (!obRes.ok && obRes.status !== 429) {
      obRes = await SBT_Utils.fetchMarketAction('/market/orderbook', 'Load', [753, marketHashName], 'omit');
    }

    const book = obRes.ok && obRes.data && obRes.data.success ? obRes.data.data : null;
    const bookCurrency = book ? Number(book.eCurrency) : 0;
    const isoCodes = SBT_Utils.CURRENCY_ISO_CODES || { 1: 'USD', 2: 'GBP', 3: 'EUR' };
    const convertibleCurrency = bookCurrency === Number(targetCurrency)
      || Boolean(isoCodes[bookCurrency] && isoCodes[Number(targetCurrency)]);

    if (book && (!bookCurrency || convertibleCurrency)) {
      const info = await buildBoosterInfoFromBook(book, targetCurrency);
      if (info) return info;
    }

    const po = await SBT_Utils.fetchPriceOverview(753, marketHashName, country, targetCurrency, 'omit');
    if (po.result && po.result.status === 'ok' && po.result.lowestSellCents > 0) {
      return {
        price: SBT_Utils.formatPriceMinorUnits(po.result.lowestSellCents, targetCurrency) + ' (sell)',
        buyOrderCount: null,
        totalBuyOrders: null
      };
    }

    if (book) {
      const info = await buildBoosterInfoFromBook(book, targetCurrency);
      if (info) return info;
    }
  } catch (err) {
    console.warn('[SBT] Error fetching booster price:', err);
  }
  return null;
}

// ──────────────────────────────────────────────
// ArchiSteamFarm (Local IPC) & STM Bot Directory
// ──────────────────────────────────────────────

async function getAsfConfig() {
  const stored = await browser.storage.local.get('sbt_asf_config');
  return stored.sbt_asf_config || {
    ipcUrl: '',
    ipcPassword: '',
    botName: 'ASF'
  };
}

function normalizeAsfIpcBaseUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : ('http://' + trimmed);
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch (e) {
    throw new Error('Invalid ASF IPC URL format');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('ASF IPC URL must use HTTP or HTTPS');
  }
  return (parsed.origin + parsed.pathname).replace(/\/+$/, '');
}

async function handleAsfTestAndStatus() {
  const cfg = await getAsfConfig();
  if (!cfg.ipcUrl) {
    return { success: false, error: 'ASF IPC URL is not configured' };
  }

  const baseUrl = normalizeAsfIpcBaseUrl(cfg.ipcUrl);
  const botName = cfg.botName || 'ASF';
  const headers = { 'Accept': 'application/json', 'Content-Type': 'application/json' };
  if (cfg.ipcPassword) {
    headers['Authentication'] = cfg.ipcPassword;
  }

  let resp;
  try {
    resp = await fetch(baseUrl + '/Api/Bot/' + encodeURIComponent(botName), { method: 'GET', headers });
  } catch (err) {
    throw new Error('Cannot reach ASF at ' + baseUrl + ' (' + err.message + ')');
  }

  if (!resp.ok) {
    const hint = resp.status === 401 || resp.status === 403 ? ' (check IPC Password)' : '';
    throw new Error('HTTP ' + resp.status + hint);
  }

  const json = await resp.json().catch(() => null);
  if (!json || json.Success === false) {
    return { success: false, error: (json && json.Message) || 'Invalid ASF response' };
  }
  const resultMap = json.Result && typeof json.Result === 'object' ? json.Result : {};
  const botData = resultMap[botName]
    || Object.entries(resultMap).find(([k]) => k.toLowerCase() === botName.toLowerCase())?.[1]
    || null;
  if (!botData) {
    return { success: false, error: 'Bot "' + botName + '" not found in ASF' };
  }
  return {
    success: true,
    data: json.Result,
    message: json.Message,
    botOnline: botData.IsConnectedAndLoggedOn !== false,
    keepRunning: botData.KeepRunning !== false
  };
}

async function handleGetStmBotsList() {
  const cached = await readSessionTtlEntry('sbt_asf_stm_bots_v2');
  if (cached && Array.isArray(cached.bots)) {
    return { success: true, bots: cached.bots };
  }

  const resp = await fetch('https://asf.justarchi.net/Api/Listing/Bots');
  if (!resp.ok) throw new Error('Could not retrieve ASF STM bot list (HTTP ' + resp.status + ')');
  const rawText = await resp.text();
  const safeText = rawText.replace(/"SteamID"\s*:\s*(\d+)/g, '"SteamID":"$1"');
  const json = JSON.parse(safeText);
  const botsList = (json.Result || []).filter((b) => b.MatchableTypes && b.MatchableTypes.includes(2));

  await writeSessionTtlEntry('sbt_asf_stm_bots_v2', { bots: botsList }, STM_BOTS_CACHE_TTL_MS);
  return { success: true, bots: botsList };
}

// ──────────────────────────────────────────────
// Unified Bounded Session Cache (TTL + Memory Fallback)
// ──────────────────────────────────────────────

const SESSION_CACHE_STORAGE_KEY = 'sbt_gamecard_prices_v1';
const SESSION_CACHE_MAX_ENTRIES = 1500;
const TTL_CACHE_STORAGE_KEY = 'sbt_ttl_cache_v1';
const TTL_CACHE_MAX_ENTRIES = 400;

const _memoryBuckets = {};
const _bucketQueues = {};

function getBucketStorageArea() {
  if (browser.storage && browser.storage.local) return browser.storage.local;
  if (browser.storage && browser.storage.session) return browser.storage.session;
  return null;
}

async function readCacheBucket(bucketKey) {
  const storageArea = getBucketStorageArea();
  if (storageArea) {
    try {
      const stored = await storageArea.get(bucketKey);
      const map = stored && stored[bucketKey];
      if (map && typeof map === 'object') {
        _memoryBuckets[bucketKey] = map;
        return map;
      }
    } catch (e) { /* fall back to memory */ }
  }
  return _memoryBuckets[bucketKey] || {};
}

async function writeCacheBucket(bucketKey, map) {
  _memoryBuckets[bucketKey] = map;
  const storageArea = getBucketStorageArea();
  if (storageArea) {
    try {
      await storageArea.set({ [bucketKey]: map });
    } catch (e) { /* ignore quota errors */ }
  }
}

async function getBucketEntries(bucketKey, keys) {
  if (!Array.isArray(keys) || keys.length === 0) return {};
  const map = await readCacheBucket(bucketKey);
  const now = Date.now();
  const result = {};

  for (const key of keys) {
    if (typeof key !== 'string' || !key) continue;
    const entry = map[key];
    if (entry && (!entry.expiresAt || now < entry.expiresAt)) {
      result[key] = entry;
    }
  }
  return result;
}

function setBucketEntriesBatch(bucketKey, maxEntries, batchItems) {
  const validItems = (Array.isArray(batchItems) ? batchItems : []).filter(
    (item) => item && typeof item.key === 'string' && item.key && item.payload && typeof item.ttlMs === 'number' && item.ttlMs > 0
  );
  if (validItems.length === 0) {
    return Promise.resolve({ success: false });
  }

  const prevQueue = _bucketQueues[bucketKey] || Promise.resolve();
  const task = prevQueue.then(async () => {
    const existing = await readCacheBucket(bucketKey);
    const now = Date.now();
    const pruned = {};

    for (const [k, entry] of Object.entries(existing)) {
      if (entry && (!entry.expiresAt || now < entry.expiresAt)) {
        pruned[k] = entry;
      }
    }

    for (const item of validItems) {
      pruned[item.key] = {
        ...item.payload,
        updatedAt: now,
        expiresAt: now + item.ttlMs
      };
    }

    const entries = Object.entries(pruned);
    if (entries.length > maxEntries) {
      entries.sort((a, b) => (a[1].updatedAt || a[1].expiresAt || 0) - (b[1].updatedAt || b[1].expiresAt || 0));
      const trimmed = {};
      for (const [k, v] of entries.slice(entries.length - maxEntries)) {
        trimmed[k] = v;
      }
      await writeCacheBucket(bucketKey, trimmed);
    } else {
      await writeCacheBucket(bucketKey, pruned);
    }

    return { success: true };
  });

  _bucketQueues[bucketKey] = task.catch(() => {});
  return task;
}

function setBucketEntry(bucketKey, maxEntries, key, payload, ttlMs) {
  return setBucketEntriesBatch(bucketKey, maxEntries, [{ key, payload, ttlMs }]);
}

async function handleGetSessionPricesCache(keys) {
  const entries = await getBucketEntries(SESSION_CACHE_STORAGE_KEY, keys);
  const prices = {};
  for (const [k, entry] of Object.entries(entries)) {
    if (entry && entry.data) {
      const fetchedAt = entry.data.fetchedAt || entry.updatedAt || null;
      prices[k] = fetchedAt && !entry.data.fetchedAt
        ? { ...entry.data, fetchedAt }
        : entry.data;
    }
  }
  return { success: true, prices };
}

function handleSetSessionPriceCache(key, data, ttlMs) {
  if (!data) return Promise.resolve({ success: false });
  return setBucketEntry(SESSION_CACHE_STORAGE_KEY, SESSION_CACHE_MAX_ENTRIES, key, { data }, ttlMs);
}

function handleSetSessionPricesCacheBatch(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return Promise.resolve({ success: false });
  }
  const batchItems = entries
    .filter((e) => e && typeof e.key === 'string' && e.data && typeof e.ttlMs === 'number' && e.ttlMs > 0)
    .map((e) => ({ key: e.key, payload: { data: e.data }, ttlMs: e.ttlMs }));
  return setBucketEntriesBatch(SESSION_CACHE_STORAGE_KEY, SESSION_CACHE_MAX_ENTRIES, batchItems);
}
