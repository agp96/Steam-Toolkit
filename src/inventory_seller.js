/**
 * Steam Toolkit - Inventory Seller & Price Fetcher
 *
 * Uses Steam's /market/orderbook first (with /market/priceoverview/ and listing
 * histogram fallbacks) plus shared session caching, epoch-based cancellation,
 * and polite delays between unique uncached items.
 */
const SBT_PriceFetcher = (() => {
  'use strict';

  const _cache = new Map();
  const _pendingTasks = new Map(); // taskKey -> Array<{ resolve, epoch }>
  const _queue = [];
  let _isProcessing = false;
  let _queueEpoch = 0;
  let _delayAbortController = null;

  const ORDERBOOK_DELAY_MS = 1200;
  const FALLBACK_DELAY_MS = 4000;
  const CACHE_TTL_OK_MS = 10 * 60 * 1000;
  const CACHE_TTL_EMPTY_MS = 5 * 60 * 1000;
  const CACHE_TTL_PARTIAL_MS = 60 * 1000;

  function makeItemKey(appid, marketHashName, currency = 3, country = 'ES') {
    return [appid, currency, country, marketHashName].join('_');
  }

  function getValidMemoryCache(key) {
    const entry = _cache.get(key);
    if (!entry) return null;
    if (!entry.expiresAt || Date.now() >= entry.expiresAt) {
      _cache.delete(key);
      return null;
    }
    return entry.data;
  }

  function setValidMemoryCache(key, data, ttlMs) {
    _cache.set(key, { data, expiresAt: Date.now() + ttlMs });
  }

  function getCacheTtlForResult(result) {
    if (!result) return 0;
    if (result.status === 'no_listings') return CACHE_TTL_EMPTY_MS;
    if (result.status === 'ok') {
      return (result.source === 'orderbook' || result.source === 'listing_page')
        ? CACHE_TTL_OK_MS
        : CACHE_TTL_PARTIAL_MS;
    }
    return 0;
  }

  function normalizeResult(rawResult, fallbackCurrency = 3) {
    if (!rawResult) {
      return {
        lowestSellCents: 0,
        medianPriceCents: 0,
        highestBuyCents: 0,
        qtyAtLowest: null,
        totalListings: null,
        currency: fallbackCurrency,
        status: 'error',
        source: 'error',
        orderbookRateLimited: false
      };
    }

    const lowest = rawResult.lowestSellCents ?? 0;
    const median = rawResult.medianPriceCents ?? 0;

    return {
      lowestSellCents: lowest,
      medianPriceCents: median,
      highestBuyCents: rawResult.highestBuyCents || 0,
      qtyAtLowest: rawResult.qtyAtLowest ?? null,
      totalListings: rawResult.totalListings ?? null,
      volume: rawResult.volume ?? null,
      currency: Number(rawResult.currency) || fallbackCurrency,
      status: rawResult.status || 'ok',
      source: rawResult.source || 'orderbook',
      orderbookRateLimited: Boolean(rawResult.orderbookRateLimited)
    };
  }

  async function fetchSingleItemPrice(task) {
    const sessionKey = SBT_Utils.makeMarketSessionCacheKey(task.country, task.currency, task.appid, task.marketHashName);
    const cachedMap = await SBT_Utils.getMarketSessionCache([sessionKey]);
    const sessionHit = cachedMap[sessionKey];
    if (sessionHit && (sessionHit.status === 'ok' || sessionHit.status === 'no_listings')) {
      const normalized = normalizeResult(sessionHit, task.currency);
      const ttlMs = getCacheTtlForResult(normalized) || CACHE_TTL_PARTIAL_MS;
      setValidMemoryCache(task.key, normalized, ttlMs);
      return { result: normalized, fromCache: true };
    }

    const pageCfg = (typeof SBT_Utils.parseApplicationConfig === 'function')
      ? SBT_Utils.parseApplicationConfig()
      : null;

    const rawResult = await SBT_Utils.fetchUnifiedMarketPrice({
      appId: task.appid,
      marketHashName: task.marketHashName,
      country: task.country,
      language: task.language || 'english',
      expectedCurrency: task.currency,
      loggedIn: pageCfg ? pageCfg.loggedIn : true,
      credentials: 'include',
      rateLimitRetryDelayMs: 0
    });

    const normalized = normalizeResult(rawResult, task.currency);
    const ttlMs = getCacheTtlForResult(normalized);
    if (ttlMs > 0) {
      normalized.fetchedAt = Date.now();
      setValidMemoryCache(task.key, normalized, ttlMs);
      SBT_Utils.saveMarketSessionCache(sessionKey, normalized, ttlMs);
    }
    return { result: normalized, fromCache: false };
  }

  async function fetchPrice(appid, marketHashName, currency = 3, country = 'ES', language = 'english') {
    const key = makeItemKey(appid, marketHashName, currency, country);
    const memHit = getValidMemoryCache(key);
    if (memHit) {
      return memHit;
    }

    const epoch = _queueEpoch;
    if (_pendingTasks.has(key)) {
      return new Promise((resolve) => {
        _pendingTasks.get(key).push({ resolve, epoch });
      });
    }

    return new Promise((resolve) => {
      _pendingTasks.set(key, [{ resolve, epoch }]);
      _queue.push({ appid, marketHashName, currency, country, language, key, epoch });
      processQueue();
    });
  }

  async function processQueue() {
    if (_isProcessing || _queue.length === 0) return;
    _isProcessing = true;

    try {
      while (_queue.length > 0) {
        const task = _queue.shift();
        if (task.epoch !== _queueEpoch) {
          notifyListeners(task.key, task.epoch, normalizeResult({ status: 'aborted', source: 'aborted' }));
          continue;
        }

        const memHit = getValidMemoryCache(task.key);
        if (memHit) {
          notifyListeners(task.key, task.epoch, memHit);
          continue;
        }

        const { result, fromCache } = await fetchSingleItemPrice(task);

        if (task.epoch !== _queueEpoch) {
          notifyListeners(task.key, task.epoch, normalizeResult({ status: 'aborted', source: 'aborted' }));
          continue;
        }

        notifyListeners(task.key, task.epoch, result);

        if (!fromCache && _queue.length > 0) {
          const waitMs = (result.source === 'orderbook' && !result.orderbookRateLimited)
            ? ORDERBOOK_DELAY_MS
            : FALLBACK_DELAY_MS;
          _delayAbortController = new AbortController();
          try {
            await SBT_Utils.delay(waitMs, _delayAbortController.signal);
          } catch (e) {
            // Delay aborted by abortFetching() — loop continues and checks task.epoch
          } finally {
            _delayAbortController = null;
          }
        }
      }
    } finally {
      _isProcessing = false;
      if (_queue.length > 0) {
        processQueue();
      } else if (typeof SBT_Utils.flushMarketSessionCache === 'function') {
        SBT_Utils.flushMarketSessionCache();
      }
    }
  }

  function notifyListeners(key, epoch, result) {
    const entries = _pendingTasks.get(key) || [];
    const remaining = [];
    for (const item of entries) {
      if (item.epoch === epoch) {
        try {
          item.resolve(result);
        } catch (e) {}
      } else {
        remaining.push(item);
      }
    }
    if (remaining.length > 0) {
      _pendingTasks.set(key, remaining);
    } else {
      _pendingTasks.delete(key);
    }
  }

  function getCachedPrice(appid, marketHashName, currency = 3, country = 'ES') {
    return getValidMemoryCache(makeItemKey(appid, marketHashName, currency, country));
  }

  function abortFetching() {
    const prevEpoch = _queueEpoch;
    _queueEpoch++;

    if (_delayAbortController) {
      _delayAbortController.abort();
      _delayAbortController = null;
    }

    const abortedRes = normalizeResult({ status: 'aborted', source: 'aborted' });
    for (let i = _queue.length - 1; i >= 0; i--) {
      if (_queue[i].epoch === prevEpoch) {
        const task = _queue.splice(i, 1)[0];
        notifyListeners(task.key, prevEpoch, abortedRes);
      }
    }

    for (const key of Array.from(_pendingTasks.keys())) {
      notifyListeners(key, prevEpoch, abortedRes);
    }
  }

  return {
    fetchPrice,
    getCachedPrice,
    abortFetching,
    ORDERBOOK_DELAY_MS
  };
})();

const SBT_InventorySeller = (() => {
  'use strict';

  const DEFAULT_SELL_DELAY = 1350;
  const RATE_LIMIT_RETRY_DELAY_MS = 2500;
  const MAX_CONSECUTIVE_FAILURES = 3;
  let _abortController = null;
  let _isSelling = false;

  async function sellSingleItem(item, sessionId) {
    if (!item || !item.assetid || !sessionId) {
      return { success: false, status: 'Missing item data or sessionid' };
    }

    const price = Math.max(1, Math.round(Number(item.priceReceiveCents) || 1));
    const url = 'https://steamcommunity.com/market/sellitem/';

    const params = new URLSearchParams();
    params.append('sessionid', sessionId);
    params.append('appid', String(item.appid));
    params.append('contextid', String(item.contextid));
    params.append('assetid', String(item.assetid));
    params.append('amount', '1');
    params.append('price', String(price));

    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
        },
        body: params.toString(),
        credentials: 'include'
      });

      if (response.status === 429) {
        return { success: false, rateLimited: true, status: 'Rate limited (429)' };
      }

      if (!response.ok) {
        return { success: false, status: 'HTTP ' + response.status };
      }

      const data = await response.json();
      if (data && data.success) {
        if (data.requires_confirmation) {
          return { success: true, status: 'Needs Mobile Confirmation', details: data };
        }
        return { success: true, status: 'Listed successfully', details: data };
      }
      const errorMsg = (data && data.message) ? data.message : 'Unknown Steam error';
      return { success: false, status: 'Error: ' + errorMsg, details: data };
    } catch (err) {
      return { success: false, status: 'Exception: ' + err.message };
    }
  }

  function appendRemainingResults(items, results, onProgress, statusText = 'Canceled by user') {
    let added = 0;
    for (let j = results.length; j < items.length; j++) {
      const skippedRes = { success: false, status: statusText };
      results.push({ item: items[j], ...skippedRes });
      added++;
      if (onProgress) {
        onProgress(j + 1, items.length, items[j], skippedRes);
      }
    }
    return added;
  }

  async function sellBatch(items, sessionId, onProgress, sellDelay = DEFAULT_SELL_DELAY) {
    if (_isSelling) {
      return { total: 0, succeeded: 0, failed: 0, results: [], error: 'Sale in progress' };
    }

    _isSelling = true;
    _abortController = new AbortController();
    const signal = _abortController.signal;

    const results = [];
    let succeeded = 0;
    let failed = 0;
    let consecutiveFailures = 0;

    try {
      for (let i = 0; i < items.length; i++) {
        if (signal.aborted) {
          failed += appendRemainingResults(items, results, onProgress, 'Canceled by user');
          break;
        }

        const item = items[i];
        let res = await sellSingleItem(item, sessionId);
        if (res.rateLimited && !signal.aborted) {
          await SBT_Utils.delay(RATE_LIMIT_RETRY_DELAY_MS, signal);
          res = await sellSingleItem(item, sessionId);
        }

        results.push({ item, ...res });

        if (res.success) {
          succeeded++;
          consecutiveFailures = 0;
        } else {
          failed++;
          consecutiveFailures++;
        }

        if (onProgress) {
          onProgress(i + 1, items.length, item, res);
        }

        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          failed += appendRemainingResults(items, results, onProgress, 'Stopped: ' + res.status);
          break;
        }

        if (i < items.length - 1 && !signal.aborted) {
          await SBT_Utils.delay(sellDelay, signal);
        }
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        failed += appendRemainingResults(items, results, onProgress, 'Canceled by user');
      } else {
        console.error('[SBT] Batch selling error:', err);
      }
    }

    _isSelling = false;
    _abortController = null;

    return { total: items.length, succeeded, failed, results };
  }

  function abort() {
    if (_abortController) {
      _abortController.abort();
    }
  }

  function isSelling() {
    return _isSelling;
  }

  return {
    sellSingleItem,
    sellBatch,
    abort,
    isSelling,
    DEFAULT_SELL_DELAY
  };
})();
