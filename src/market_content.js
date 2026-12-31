/**
 * Steam Toolkit — Steam Market Orders & Listings Overlay
 *
 * Enhances Steam Community Market pages (/market/, /market/activelistings, /market/buyorders):
 * - Under each active buy order ("bid" column), shows the current highest buy order price
 *   plus counts at that top price and total buy orders: Top: <price> (<qty> · <total>).
 * - Under each active sell listing ("price" column), shows the current lowest active sell price
 *   plus counts at that lowest price and total listings: Low: <price> (<qty> · <total>).
 * - Handles Steam's React SSR hydration, client-side pagination, SPA navigation, and rate limits.
 */

(function SBT_MarketMain() {
  'use strict';

  const el = SBT_Utils.el;
  const SUPPORTED_PATH_RE = /^\/market(?:\/(?:activelistings|buyorders))?\/?$/i;
  const GRID_COL_RE = /(?:^|;)\s*--grid-column\s*:\s*(price|bid)\b/i;

  const CACHE_TTL_OK_MS = 10 * 60 * 1000;
  const CACHE_TTL_PARTIAL_MS = 60 * 1000;
  const MAX_MEMORY_CACHE_ENTRIES = 1000;
  const ORDERBOOK_DELAY_MS = 500;
  const BADGE_FETCH_DELAY_MS = 350;
  const FALLBACK_DELAY_MS = 2000;
  const RATE_LIMIT_RETRY_DELAY_MS = 2500;
  const OBSERVER_DEBOUNCE_MS = 180;

  let _activeRunId = 0;
  let _activeRunAbort = null;
  let _activeRunSignature = null;
  let _lastPathname = '';
  let _debounceTimer = null;
  let _barDismissed = false;
  const _memoryCache = new Map();

  function isSupportedMarketPage() {
    return SUPPORTED_PATH_RE.test(window.location.pathname || '');
  }

  function extractMarketItemFromHref(href) {
    if (!href) return null;
    const match = String(href).match(/\/market\/listings\/(\d+)\/([^?#]+)/);
    if (!match || !match[1] || !match[2]) return null;

    const appId = Number(match[1]);
    if (!Number.isFinite(appId) || appId <= 0) return null;

    let marketHashName = match[2];
    try {
      marketHashName = decodeURIComponent(match[2]);
    } catch (e) {
      // Preserve raw encoded name if decoding fails
    }

    return {
      appId,
      marketHashName,
      listingUrl: SBT_Utils.buildMarketListingUrl(appId, marketHashName)
    };
  }

  function parseUserCellPrice(cell, kind) {
    if (!cell) return { cents: 0, currency: 0 };

    const children = Array.from(cell.children).filter(
      (child) => !child.classList.contains('sbt-mkt-meta')
    );

    // Index 0 in Steam's market column stack is always the column label span.
    for (let i = 1; i < children.length; i++) {
      let text = (children[i].textContent || '').replace(/\s+/g, ' ').trim();
      if (!text || !/\d/.test(text)) continue;

      // Active sell listings place seller-receives price inside parentheses after buyer-pays price.
      if (kind === 'sell') {
        text = text.split('(')[0].trim();
      }
      const cents = SBT_Utils.parseSteamPriceToCents(text);
      if (cents > 0) {
        return {
          cents,
          currency: SBT_Utils.inferCurrencyFromText(text)
        };
      }
    }

    return { cents: 0, currency: 0 };
  }

  const NON_BADGE_HASH_RE = /^\d+-:[^/]+:(?:\s*\(Emoticon\))?$/i;
  const NON_BADGE_SUFFIX_RE = /\((?:Profile\s+Background|Mini-Profile\s+Background|Emoticon|Animated\s+Avatar|Avatar\s+Frame|Chat\s+Sticker|Sticker|Chat\s+Effect)\)\s*$/i;
  const NON_BADGE_ROW_TYPE_RE = /(?:profile\s+background|mini-profile\s+background|fondo\s+de\s+perfil|fondos\s+de\s+perfil|arri[eè]re-plan\s+de\s+profil|profilhintergrund|sfondo\s+del\s+profilo|t[lł]o\s+profilu|plano\s+de\s+fundo|фон\s+профиля|профильный\s+фон|プロフィール背景|个人资料背景|個人檔案背景|프로필\s+배경|emoticon|emoticono|emotic[oó]n|[eé]motic[oô]ne|emotikona|смайлик|絵文字|表情|이모티콘|animated\s+avatar|avatar\s+frame|chat\s+sticker|sticker\b)/i;

  function isNonBadgeCommunityItem(row, marketHashName) {
    if (marketHashName) {
      const hash = String(marketHashName);
      if (NON_BADGE_HASH_RE.test(hash) || NON_BADGE_SUFFIX_RE.test(hash)) {
        return true;
      }
    }

    const nameCol = findNameColumnContainer(row);
    if (!nameCol) return false;
    const cellContainer = nameCol.closest('[style*="--grid-column"]');
    const searchRoot = (cellContainer && cellContainer !== row) ? cellContainer : nameCol;
    const clone = searchRoot.cloneNode(true);
    clone.querySelectorAll('a[href*="/market/listings/"], .sbt-mkt-badge, .sbt-mkt-meta').forEach((n) => n.remove());
    const typeText = (clone.textContent || '').replace(/\s+/g, ' ').trim();
    return Boolean(typeText && NON_BADGE_ROW_TYPE_RE.test(typeText));
  }

  function extractGameBadgeTarget(row, appId, marketHashName) {
    if (appId !== 753) return null;
    if (isNonBadgeCommunityItem(row, marketHashName)) return null;

    let gameAppId = null;
    const storeLink = row.querySelector('a[href*="store.steampowered.com/app/"], a[href*="/app/"]');
    if (storeLink) {
      const storeMatch = String(storeLink.getAttribute('href') || storeLink.href || '').match(/\/app\/(\d+)/);
      if (storeMatch && storeMatch[1]) {
        gameAppId = storeMatch[1];
      }
    }

    if (!gameAppId && marketHashName) {
      const hashMatch = String(marketHashName).match(/^(\d+)-/);
      if (hashMatch && hashMatch[1]) {
        gameAppId = hashMatch[1];
      }
    }

    if (!gameAppId) return null;

    const isFoil = /\(Foil(?:\s+Trading\s+Card)?\)\s*$/i.test(String(marketHashName || ''));
    return {
      gameAppId,
      isFoil,
      badgeKey: 'BADGE_ME_' + gameAppId + '_' + (isFoil ? '1' : '0'),
      gamecardsUrl: 'https://steamcommunity.com/my/gamecards/' + gameAppId + '/' + (isFoil ? '?border=1' : '')
    };
  }

  function findNameColumnContainer(row) {
    const listingLinks = row.querySelectorAll('a[href*="/market/listings/"]');
    for (const link of listingLinks) {
      if (link.closest('.sbt-mkt-meta, .sbt-mkt-badge') || link.getAttribute('aria-hidden') === 'true') continue;
      if (!link.querySelector('img') && link.parentElement) {
        return link.parentElement;
      }
    }
    return null;
  }

  function collectVisibleRows() {
    const cells = document.querySelectorAll('[style*="--grid-column"]');
    const rows = [];
    const seenCells = new Set();

    for (const cell of cells) {
      if (seenCells.has(cell) || cell.closest('[hidden]')) continue;

      const styleAttr = cell.getAttribute('style') || '';
      const colMatch = styleAttr.match(GRID_COL_RE);
      if (!colMatch) continue;

      const kind = colMatch[1].toLowerCase() === 'bid' ? 'buy' : 'sell';
      const row = cell.parentElement;
      if (!row || row.closest('[hidden]')) continue;

      const anchor = row.querySelector('a[href*="/market/listings/"]');
      const item = extractMarketItemFromHref(anchor ? anchor.getAttribute('href') : '');
      if (!item) continue;

      seenCells.add(cell);
      const userPrice = parseUserCellPrice(cell, kind);
      const listingUrl = (anchor && anchor.href) || item.listingUrl;
      const itemKey = kind + ':' + item.appId + ':' + item.marketHashName + ':' + userPrice.cents;
      const badgeTarget = kind === 'buy' ? extractGameBadgeTarget(row, item.appId, item.marketHashName) : null;
      const nameColEl = badgeTarget ? findNameColumnContainer(row) : null;

      rows.push({
        kind,
        cell,
        row,
        appId: item.appId,
        marketHashName: item.marketHashName,
        listingUrl,
        userPriceCents: userPrice.cents,
        userCurrency: userPrice.currency,
        itemKey,
        badgeTarget,
        nameColEl,
        metaEl: null,
        badgeEl: null
      });
    }

    return rows;
  }

  function detectMarketContext(rows) {
    const base = SBT_Utils.parseApplicationConfig();
    let expectedCurrency = base.expectedCurrency;

    for (const row of rows) {
      if (row.userCurrency > 0) {
        expectedCurrency = row.userCurrency;
        break;
      }
    }

    return {
      ...base,
      loggedIn: base.loggedIn || rows.length > 0,
      expectedCurrency
    };
  }

  function isSellDataComplete(data) {
    if (!data) return false;
    if (data.status === 'no_listings') return true;
    if (data.status !== 'ok' || !(data.lowestSellCents > 0)) return false;
    if (data.source === 'orderbook' || data.source === 'listing_page') return true;
    return typeof data.qtyAtLowest === 'number'
      && data.qtyAtLowest > 0
      && typeof data.totalListings === 'number'
      && data.totalListings > 0;
  }

  function isBuyDataComplete(data) {
    if (!data || (data.status !== 'ok' && data.status !== 'no_listings')) {
      return false;
    }
    if (data.source === 'orderbook') {
      if (data.highestBuyCents > 0) {
        return typeof data.qtyAtHighestBuy === 'number' || typeof data.totalBuyOrders === 'number';
      }
      return typeof data.totalBuyOrders === 'number';
    }
    if (data.source === 'listing_page') {
      return data.highestBuyCents > 0 || typeof data.totalBuyOrders === 'number';
    }
    return false;
  }

  function isFreshWithinWindow(data) {
    if (!data) return false;
    const fetchedAt = Number(data.fetchedAt) || 0;
    if (!Number.isFinite(fetchedAt) || fetchedAt <= 0) return false;
    return (Date.now() - fetchedAt) < CACHE_TTL_OK_MS;
  }

  function isDataCompleteForNeeds(data, needsSell, needsBuy) {
    if (!data || !isFreshWithinWindow(data)) return false;
    return (!needsSell || isSellDataComplete(data)) && (!needsBuy || isBuyDataComplete(data));
  }

  const FRESH_CACHE_OPTS = { isFallbackFresh: isFreshWithinWindow };

  function setMemoryCacheEntry(key, data, expiresAt) {
    if (_memoryCache.size >= MAX_MEMORY_CACHE_ENTRIES && !_memoryCache.has(key)) {
      const now = Date.now();
      for (const [k, v] of _memoryCache.entries()) {
        if (!v || v.expiresAt <= now) {
          _memoryCache.delete(k);
        }
      }
      if (_memoryCache.size >= MAX_MEMORY_CACHE_ENTRIES) {
        const oldestKey = _memoryCache.keys().next().value;
        if (oldestKey !== undefined) _memoryCache.delete(oldestKey);
      }
    }
    _memoryCache.set(key, { data, expiresAt });
  }

  function saveCachedPrice(key, data, needsSell, needsBuy) {
    if (!data || (data.status !== 'ok' && data.status !== 'no_listings')) return;
    if (data.status === 'no_listings' && data.highestBuyCents <= 0 && data.totalBuyOrders == null && data.totalListings == null) {
      return;
    }

    const stored = data.fetchedAt ? data : { ...data, fetchedAt: Date.now() };
    const isComplete = (!needsSell || isSellDataComplete(stored)) && (!needsBuy || isBuyDataComplete(stored));
    const ttlMs = isComplete ? CACHE_TTL_OK_MS : CACHE_TTL_PARTIAL_MS;

    setMemoryCacheEntry(key, stored, Date.now() + ttlMs);
    SBT_Utils.saveMarketSessionCache(key, stored, ttlMs);
  }

  function getFreshMemoryEntry(key) {
    const entry = _memoryCache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= Date.now() || !isFreshWithinWindow(entry.data)) {
      _memoryCache.delete(key);
      return null;
    }
    return entry.data;
  }

  function formatAgeLabel(fetchedAt) {
    const ts = Number(fetchedAt) || 0;
    if (!ts) return '';
    const mins = Math.floor(Math.max(0, Date.now() - ts) / 60000);
    return mins < 1 ? 'just now' : (mins + 'm ago');
  }

  function formatCounts(qtyAtTop, totalCount) {
    const hasQty = typeof qtyAtTop === 'number' && qtyAtTop > 0;
    const hasTotal = typeof totalCount === 'number' && totalCount > 0;

    if (hasQty && hasTotal) {
      return '(' + qtyAtTop.toLocaleString() + ' \u00B7 ' + totalCount.toLocaleString() + ')';
    }
    if (hasQty) {
      return '(' + qtyAtTop.toLocaleString() + ')';
    }
    if (hasTotal) {
      return '(' + totalCount.toLocaleString() + ')';
    }
    return '';
  }

  function ensureRowMeta(rowEntry, forceReset) {
    let metaEl = rowEntry.cell.querySelector(':scope > .sbt-mkt-meta');
    const keyChanged = !metaEl || metaEl.dataset.sbtKey !== rowEntry.itemKey;

    if (!metaEl) {
      metaEl = el('div', 'sbt-mkt-meta sbt-mkt-loading', 'Loading\u2026');
      metaEl.dataset.sbtMkt = '1';
      metaEl.dataset.sbtKey = rowEntry.itemKey;
      rowEntry.cell.appendChild(metaEl);
    } else if (keyChanged || forceReset) {
      metaEl.dataset.sbtKey = rowEntry.itemKey;
      metaEl.className = 'sbt-mkt-meta sbt-mkt-loading';
      metaEl.removeAttribute('title');
      metaEl.textContent = 'Loading\u2026';
    }

    rowEntry.metaEl = metaEl;
    return metaEl;
  }

  function ensureRowBadge(rowEntry, forceReset) {
    if (!rowEntry.nameColEl || !rowEntry.badgeTarget) return null;
    const badgeKey = rowEntry.badgeTarget.badgeKey;
    let badgeEl = rowEntry.nameColEl.querySelector('.sbt-mkt-badge');

    if (badgeEl && (badgeEl.dataset.sbtBadgeKey !== badgeKey || forceReset)) {
      badgeEl.remove();
      badgeEl = null;
    }

    rowEntry.badgeEl = badgeEl;
    return badgeEl;
  }

  function renderRowBadge(rowEntry, badgeData) {
    if (!rowEntry.nameColEl || !rowEntry.badgeTarget) return;

    const existing = rowEntry.nameColEl.querySelector('.sbt-mkt-badge');
    if (!badgeData || badgeData.status !== 'ok' || !(badgeData.total > 0)) {
      if (existing) existing.remove();
      rowEntry.badgeEl = null;
      return;
    }

    const badgeEl = existing || el('div', 'sbt-mkt-badge');
    badgeEl.className = 'sbt-mkt-badge';
    badgeEl.dataset.sbtMkt = '1';
    badgeEl.dataset.sbtBadgeKey = rowEntry.badgeTarget.badgeKey;
    badgeEl.textContent = '';

    const owned = Math.max(0, Number(badgeData.owned) || 0);
    const total = Math.max(1, Number(badgeData.total) || 1);
    const missing = Math.max(0, total - owned);
    const level = Number(badgeData.level) || 0;

    let colorClass = 'sbt-mkt-badge-partial';
    if (owned >= total) {
      colorClass = 'sbt-mkt-badge-done';
    } else if (owned === 0) {
      colorClass = 'sbt-mkt-badge-empty';
    }

    const link = el('a', 'sbt-mkt-badge-link ' + colorClass, owned + '/' + total + ' cards');
    link.href = rowEntry.badgeTarget.gamecardsUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.addEventListener('click', (e) => e.stopPropagation());

    const tipParts = [owned + '/' + total + ' cards collected'];
    if (missing > 0) {
      tipParts.push(missing + ' needed');
    } else {
      tipParts.push('Ready to craft!');
    }
    if (level > 0) {
      tipParts.push('Badge Level ' + level);
    }
    const ageLabel = formatAgeLabel(badgeData.fetchedAt);
    if (ageLabel) {
      tipParts.push('Updated ' + ageLabel);
    }
    badgeEl.title = tipParts.join(' \u00B7 ');
    badgeEl.appendChild(link);

    if (!badgeEl.parentNode) {
      rowEntry.nameColEl.appendChild(badgeEl);
    }
    rowEntry.badgeEl = badgeEl;
  }

  function parseGamecardBadgeHtml(html) {
    if (!html || typeof html !== 'string') return { status: 'error' };

    let total = 0;
    let owned = 0;
    let level = 0;
    let hasCraftBtn = false;
    let isLoginPage = false;

    if (typeof DOMParser !== 'undefined') {
      try {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        isLoginPage = Boolean(doc.querySelector('#loginForm, form[action*="/login"]'));
        const allCards = doc.querySelectorAll('.badge_card_set_card');
        if (allCards && allCards.length > 0) {
          total = allCards.length;
          owned = doc.querySelectorAll('.badge_card_set_card.owned').length;
        }
        hasCraftBtn = Boolean(doc.querySelector('.badge_craft_button'));
        const infoNode = doc.querySelector('.badge_info_title, .badge_info_description, meta[name="Description"]');
        const infoText = infoNode
          ? (infoNode.getAttribute('content') || infoNode.textContent || '')
          : '';
        const lvMatch = infoText.match(/(?:Level|Nivel|de nivel|N[íi]vel|Niveau|Stufe|Livello|Poziom|\u0423\u0440\u043E\u0432\u0435\u043D\u044C)\s+(\d+)/i);
        if (lvMatch) level = parseInt(lvMatch[1], 10) || 0;

        if (total === 0) {
          const fallbackSources = [
            doc.querySelector('.progress_info_bold, .badge_progress_info')?.textContent || '',
            doc.querySelector('meta[name="Description"]')?.getAttribute('content') || ''
          ];
          for (const txt of fallbackSources) {
            const countMatch = txt.match(/(\d+)\s+(?:de|of|von|sur|di|z|\u0438\u0437)\s+(\d+)/i);
            if (countMatch) {
              owned = parseInt(countMatch[1], 10) || 0;
              total = parseInt(countMatch[2], 10) || 0;
              break;
            }
            const doneMatch = txt.match(/todos\s+los\s+(\d+)\s+(?:cromos|cartas)|all\s+(\d+)\s+cards?\s+collected/i);
            if (doneMatch) {
              total = parseInt(doneMatch[1] || doneMatch[2], 10) || 0;
              owned = total;
              break;
            }
          }
        }
      } catch (e) {
        // Fall through to regex parser
      }
    }

    if (total === 0) {
      const cardMatches = html.match(/class="[^"]*\bbadge_card_set_card\b[^"]*"/g);
      if (cardMatches && cardMatches.length > 0) {
        total = cardMatches.length;
        const ownedMatches = html.match(/class="[^"]*\bbadge_card_set_card\b[^"]*\bowned\b[^"]*|class="[^"]*\bowned\b[^"]*\bbadge_card_set_card\b[^"]*"/g);
        owned = ownedMatches ? ownedMatches.length : 0;
      } else {
        const metaMatch = html.match(/<meta[^>]+name=["']Description["'][^>]+content=["']([^"']+)["']/i);
        const descText = (metaMatch && metaMatch[1]) || html;
        const countMatch = descText.match(/(\d+)\s+(?:de|of|von|sur|di|z|\u0438\u0437)\s+(\d+)\s*(?:cromos|cartas|cards|Karten|cartes|carte|kart|\u043A\u0430\u0440\u0442\u043E\u0447\u0435\u043A)?/i);
        if (countMatch) {
          owned = parseInt(countMatch[1], 10) || 0;
          total = parseInt(countMatch[2], 10) || 0;
        }
      }
      if (!level) {
        const lvHtml = html.match(/(?:Level|Nivel|de nivel|N[íi]vel|Niveau|Stufe|Livello|Poziom|\u0423\u0440\u043E\u0432\u0435\u043D\u044C)\s+(\d+)/i);
        if (lvHtml) level = parseInt(lvHtml[1], 10) || 0;
      }
      if (!hasCraftBtn) {
        hasCraftBtn = /badge_craft_button/i.test(html);
      }
      if (!isLoginPage) {
        isLoginPage = /id=["']loginForm["']/i.test(html);
      }
    }

    if (total > 0) {
      return {
        status: 'ok',
        owned: Math.min(owned, total),
        total,
        level,
        readyToCraft: hasCraftBtn || owned >= total
      };
    }

    if (isLoginPage) {
      return { status: 'error' };
    }

    return { status: 'no_cards', owned: 0, total: 0, level: 0 };
  }

  async function fetchGamecardBadgeProgress(gamecardsUrl) {
    try {
      const resp = await fetch(gamecardsUrl, { credentials: 'include' });
      if (resp.status === 429) {
        return { status: 'rate_limited' };
      }
      if (!resp.ok) {
        return { status: 'error' };
      }
      const html = await resp.text();
      return parseGamecardBadgeHtml(html);
    } catch (err) {
      return { status: 'error' };
    }
  }

  function saveCachedBadge(key, data) {
    if (!data || (data.status !== 'ok' && data.status !== 'no_cards')) return;
    const stored = data.fetchedAt ? data : { ...data, fetchedAt: Date.now() };
    setMemoryCacheEntry(key, stored, Date.now() + CACHE_TTL_OK_MS);
    SBT_Utils.saveMarketSessionCache(key, stored, CACHE_TTL_OK_MS);
  }

  function buildPriceLink(href, text, valueClass) {
    const link = el('a', valueClass, text);
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.addEventListener('click', (e) => e.stopPropagation());
    return link;
  }

  function renderErrorRetry(metaEl, labelText) {
    const btn = el('button', 'sbt-mkt-retry', labelText);
    btn.type = 'button';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      reconcileAndFetch({ forceRefresh: false, retryFailed: true });
    });
    metaEl.appendChild(btn);
  }

  function renderRowMeta(rowEntry, priceData, context) {
    const metaEl = rowEntry.metaEl || ensureRowMeta(rowEntry, false);
    metaEl.className = 'sbt-mkt-meta';
    metaEl.textContent = '';

    const marketCurrency = (priceData && priceData.currency) || context.expectedCurrency;
    const sameCurrency = !rowEntry.userCurrency || rowEntry.userCurrency === marketCurrency;

    if (rowEntry.kind === 'buy') {
      const topBidCents = (priceData && priceData.highestBuyCents) || 0;
      if (topBidCents > 0) {
        const formatted = SBT_Utils.formatPriceMinorUnits(topBidCents, marketCurrency);
        const isOutbid = sameCurrency && rowEntry.userPriceCents > 0 && topBidCents > rowEntry.userPriceCents;
        const valClass = isOutbid ? 'sbt-mkt-val sbt-mkt-warn' : 'sbt-mkt-val sbt-mkt-best';

        metaEl.appendChild(el('span', 'sbt-mkt-label', 'Top: '));
        metaEl.appendChild(buildPriceLink(rowEntry.listingUrl, formatted, valClass));

        const countsStr = formatCounts(priceData.qtyAtHighestBuy, priceData.totalBuyOrders);
        if (countsStr) {
          metaEl.appendChild(document.createTextNode(' '));
          metaEl.appendChild(el('span', 'sbt-mkt-counts', countsStr));
        }

        const tipParts = ['Highest buy order: ' + formatted];
        if (typeof priceData.qtyAtHighestBuy === 'number' && priceData.qtyAtHighestBuy > 0) {
          tipParts.push(priceData.qtyAtHighestBuy.toLocaleString() + ' at this price');
        }
        if (typeof priceData.totalBuyOrders === 'number' && priceData.totalBuyOrders > 0) {
          tipParts.push(priceData.totalBuyOrders.toLocaleString() + ' total buy orders');
        }
        if (isOutbid) {
          tipParts.push('Outbid by +' + SBT_Utils.formatPriceMinorUnits(topBidCents - rowEntry.userPriceCents, marketCurrency));
        }
        const ageLabel = formatAgeLabel(priceData.fetchedAt);
        if (ageLabel) tipParts.push('Updated ' + ageLabel);
        metaEl.title = tipParts.join(' \u00B7 ');
        return;
      }

      if (priceData && (priceData.status === 'rate_limited' || (priceData.orderbookRateLimited && priceData.totalBuyOrders == null))) {
        metaEl.title = 'Rate limited by Steam Market — click to retry';
        renderErrorRetry(metaEl, 'Rate limited \u21BB');
        return;
      }

      const hasVerifiedBuyBook = Boolean(
        priceData
        && (priceData.source === 'orderbook' || priceData.source === 'listing_page')
        && (priceData.status === 'ok' || priceData.status === 'no_listings')
        && typeof priceData.totalBuyOrders === 'number'
      );
      if (hasVerifiedBuyBook) {
        metaEl.title = 'No active buy orders found';
        metaEl.appendChild(el('span', 'sbt-mkt-muted', 'No buy orders'));
        return;
      }

      metaEl.title = 'Could not load buy orders — click to retry';
      renderErrorRetry(metaEl, 'Unavailable \u21BB');
      return;
    }

    // Active sell listing row ("price" column) -> lowest current sell ask & counts
    const lowAskCents = (priceData && priceData.lowestSellCents) || 0;
    if (priceData && priceData.status === 'ok' && lowAskCents > 0) {
      const formatted = SBT_Utils.formatPriceMinorUnits(lowAskCents, marketCurrency);
      const isUndercut = sameCurrency && rowEntry.userPriceCents > 0 && lowAskCents < rowEntry.userPriceCents;
      const valClass = isUndercut ? 'sbt-mkt-val sbt-mkt-warn' : 'sbt-mkt-val sbt-mkt-best';

      metaEl.appendChild(el('span', 'sbt-mkt-label', 'Low: '));
      metaEl.appendChild(buildPriceLink(rowEntry.listingUrl, formatted, valClass));

      const countsStr = formatCounts(priceData.qtyAtLowest, priceData.totalListings);
      if (countsStr) {
        metaEl.appendChild(document.createTextNode(' '));
        metaEl.appendChild(el('span', 'sbt-mkt-counts', countsStr));
      }

      const tipParts = ['Lowest sell listing: ' + formatted];
      if (typeof priceData.qtyAtLowest === 'number' && priceData.qtyAtLowest > 0) {
        tipParts.push(priceData.qtyAtLowest.toLocaleString() + ' at this price');
      }
      if (typeof priceData.totalListings === 'number' && priceData.totalListings > 0) {
        tipParts.push(priceData.totalListings.toLocaleString() + ' listed');
      }
      if (isUndercut) {
        tipParts.push('Undercut by -' + SBT_Utils.formatPriceMinorUnits(rowEntry.userPriceCents - lowAskCents, marketCurrency));
      }
      const ageLabel = formatAgeLabel(priceData.fetchedAt);
      if (ageLabel) tipParts.push('Updated ' + ageLabel);
      metaEl.title = tipParts.join(' \u00B7 ');
      return;
    }

    if (priceData && priceData.status === 'no_listings') {
      metaEl.title = 'No active sell listings on Steam Market';
      metaEl.appendChild(el('span', 'sbt-mkt-muted', 'No listings'));
      return;
    }

    if (priceData && priceData.status === 'rate_limited') {
      metaEl.title = 'Rate limited by Steam Market — click to retry';
      renderErrorRetry(metaEl, 'Rate limited \u21BB');
      return;
    }

    metaEl.title = 'Could not load market price — click to retry';
    renderErrorRetry(metaEl, 'Unavailable \u21BB');
  }

  function removeFloatingBar() {
    const existing = document.getElementById('sbt-mkt-bar');
    if (existing) existing.remove();
  }

  function updateFloatingBar(doneCount, totalCount, isLoading, hitRateLimit, oldestFetchedAt) {
    if (_barDismissed || totalCount === 0 || !isSupportedMarketPage()) {
      removeFloatingBar();
      return;
    }

    let bar = document.getElementById('sbt-mkt-bar');
    if (!bar) {
      bar = el('div', 'sbt-mkt-bar');
      bar.id = 'sbt-mkt-bar';

      const status = el('span', 'sbt-mkt-bar-status');
      const refreshBtn = el('button', 'sbt-btn sbt-btn-sm', '\u21BB Refresh');
      refreshBtn.type = 'button';
      refreshBtn.addEventListener('click', () => reconcileAndFetch({ forceRefresh: true }));

      const closeBtn = el('button', 'sbt-btn sbt-btn-sm sbt-mkt-close', '\u00D7');
      closeBtn.type = 'button';
      closeBtn.title = 'Hide bar';
      closeBtn.addEventListener('click', () => {
        _barDismissed = true;
        removeFloatingBar();
      });

      bar.appendChild(el('span', 'sbt-header-title', 'Steam Toolkit'));
      bar.appendChild(status);
      bar.appendChild(refreshBtn);
      bar.appendChild(closeBtn);
      document.body.appendChild(bar);
    }

    const statusEl = bar.querySelector('.sbt-mkt-bar-status');
    const refreshEl = bar.querySelector('.sbt-btn');
    if (statusEl) {
      if (isLoading) {
        statusEl.textContent = 'Market: ' + doneCount + '/' + totalCount;
        statusEl.title = 'Updating Steam Market prices...';
      } else if (hitRateLimit) {
        statusEl.textContent = 'Rate limited (' + doneCount + '/' + totalCount + ')';
        statusEl.title = 'Some items hit Steam rate limits. Click Refresh to retry.';
      } else {
        const ageLabel = formatAgeLabel(oldestFetchedAt);
        statusEl.textContent = ageLabel
          ? 'Market: ' + totalCount + '/' + totalCount + ' \u00B7 ' + ageLabel
          : 'Market: ' + totalCount + '/' + totalCount;
        statusEl.title = 'Cached for 10 min. Auto-updates when >= 10 min old, or click Refresh.';
      }
    }
    if (refreshEl) {
      refreshEl.disabled = isLoading;
    }
  }

  function cancelActiveRun() {
    _activeRunId++;
    _activeRunSignature = null;
    if (_activeRunAbort) {
      _activeRunAbort.abort();
      _activeRunAbort = null;
    }
  }

  function isRowInViewport(row) {
    if (!row || typeof row.getBoundingClientRect !== 'function') return false;
    const rect = row.getBoundingClientRect();
    return rect.bottom >= 0 && rect.top <= (window.innerHeight || 900);
  }

  async function reconcileAndFetch({ forceRefresh = false, retryFailed = false } = {}) {
    if (!isSupportedMarketPage()) {
      cancelActiveRun();
      removeFloatingBar();
      return;
    }

    const rows = collectVisibleRows();
    if (rows.length === 0) {
      cancelActiveRun();
      removeFloatingBar();
      return;
    }

    const signature = rows.map((r) => r.itemKey).join('|');
    const hasUnrenderedRow = rows.some((row) => {
      const metaEl = row.cell.querySelector(':scope > .sbt-mkt-meta');
      if (!metaEl || metaEl.dataset.sbtKey !== row.itemKey) return true;
      if (row.badgeTarget && row.nameColEl) {
        const badgeEl = row.nameColEl.querySelector('.sbt-mkt-badge');
        if (badgeEl && badgeEl.dataset.sbtBadgeKey !== row.badgeTarget.badgeKey) return true;
      }
      return false;
    });

    if (!forceRefresh && !retryFailed && !hasUnrenderedRow && signature === _activeRunSignature) {
      return;
    }

    cancelActiveRun();
    const runId = _activeRunId;
    const abortController = new AbortController();
    _activeRunAbort = abortController;
    _activeRunSignature = signature;
    if (forceRefresh) {
      _barDismissed = false;
    }

    const context = detectMarketContext(rows);
    const taskMap = new Map();
    const badgeTaskMap = new Map();

    rows.forEach((rowEntry, index) => {
      ensureRowMeta(rowEntry, forceRefresh);
      ensureRowBadge(rowEntry, forceRefresh);

      const cacheKey = SBT_Utils.makeMarketSessionCacheKey(
        context.country,
        context.expectedCurrency,
        rowEntry.appId,
        rowEntry.marketHashName
      );
      let task = taskMap.get(cacheKey);
      if (!task) {
        task = {
          cacheKey,
          appId: rowEntry.appId,
          marketHashName: rowEntry.marketHashName,
          needsSell: false,
          needsBuy: false,
          inViewport: false,
          firstIndex: index,
          rows: [],
          fallbackData: null
        };
        taskMap.set(cacheKey, task);
      }
      if (rowEntry.kind === 'sell') task.needsSell = true;
      if (rowEntry.kind === 'buy') task.needsBuy = true;
      if (isRowInViewport(rowEntry.row)) task.inViewport = true;
      task.rows.push(rowEntry);

      if (rowEntry.badgeTarget && rowEntry.nameColEl) {
        const bKey = rowEntry.badgeTarget.badgeKey;
        let bTask = badgeTaskMap.get(bKey);
        if (!bTask) {
          bTask = {
            badgeKey: bKey,
            gamecardsUrl: rowEntry.badgeTarget.gamecardsUrl,
            inViewport: false,
            firstIndex: index,
            rows: []
          };
          badgeTaskMap.set(bKey, bTask);
        }
        if (isRowInViewport(rowEntry.row)) bTask.inViewport = true;
        bTask.rows.push(rowEntry);
      }
    });

    const allTasks = Array.from(taskMap.values());
    const allBadgeTasks = Array.from(badgeTaskMap.values());
    const allCacheKeys = [
      ...allTasks.map((t) => t.cacheKey),
      ...allBadgeTasks.map((b) => b.badgeKey)
    ];
    const sessionCachedMap = forceRefresh ? {} : await SBT_Utils.getMarketSessionCache(allCacheKeys);
    if (runId !== _activeRunId) return;

    const badgeToFetch = [];
    for (const bTask of allBadgeTasks) {
      const memBadge = forceRefresh ? null : getFreshMemoryEntry(bTask.badgeKey);
      const rawSessBadge = sessionCachedMap[bTask.badgeKey] || null;
      const sessBadge = rawSessBadge && isFreshWithinWindow(rawSessBadge) ? rawSessBadge : null;
      const cachedBadge = memBadge || sessBadge;

      if (cachedBadge && (cachedBadge.status === 'ok' || cachedBadge.status === 'no_cards')) {
        const fetchedAt = Number(cachedBadge.fetchedAt) || Date.now();
        const memExpires = Math.max(1000, CACHE_TTL_OK_MS - Math.max(0, Date.now() - fetchedAt));
        setMemoryCacheEntry(bTask.badgeKey, cachedBadge, Date.now() + memExpires);
        bTask.rows.forEach((r) => renderRowBadge(r, cachedBadge));
      } else {
        badgeToFetch.push(bTask);
      }
    }

    const toFetch = [];
    let completedTasks = 0;
    let oldestFetchedAt = 0;
    const recordFetchedTimestamp = (ts) => {
      const n = Number(ts) || 0;
      if (n > 0 && (oldestFetchedAt === 0 || n < oldestFetchedAt)) {
        oldestFetchedAt = n;
      }
    };

    for (const task of allTasks) {
      const memData = forceRefresh ? null : getFreshMemoryEntry(task.cacheKey);
      const rawSession = sessionCachedMap[task.cacheKey] || null;
      const sessionData = rawSession && isFreshWithinWindow(rawSession) ? rawSession : null;
      const bestCached = SBT_Utils.chooseBetterPriceData(memData, sessionData, FRESH_CACHE_OPTS);

      if (bestCached && isDataCompleteForNeeds(bestCached, task.needsSell, task.needsBuy)) {
        const fetchedAt = Number(bestCached.fetchedAt) || Date.now();
        const memExpires = Math.max(1000, CACHE_TTL_OK_MS - Math.max(0, Date.now() - fetchedAt));
        setMemoryCacheEntry(task.cacheKey, bestCached, Date.now() + memExpires);
        task.rows.forEach((r) => renderRowMeta(r, bestCached, context));
        recordFetchedTimestamp(fetchedAt);
        completedTasks++;
      } else {
        if (bestCached) {
          task.fallbackData = bestCached;
          task.rows.forEach((r) => renderRowMeta(r, bestCached, context));
        } else if (retryFailed) {
          task.rows.forEach((r) => ensureRowMeta(r, true));
        }
        toFetch.push(task);
      }
    }

    if (toFetch.length === 0 && badgeToFetch.length === 0) {
      updateFloatingBar(allTasks.length, allTasks.length, false, false, oldestFetchedAt);
      return;
    }

    // Prioritize items currently inside the viewport while preserving DOM order otherwise.
    toFetch.sort((a, b) => {
      if (a.inViewport !== b.inViewport) return a.inViewport ? -1 : 1;
      return a.firstIndex - b.firstIndex;
    });
    badgeToFetch.sort((a, b) => {
      if (a.inViewport !== b.inViewport) return a.inViewport ? -1 : 1;
      return a.firstIndex - b.firstIndex;
    });

    updateFloatingBar(completedTasks, allTasks.length, toFetch.length > 0, false, oldestFetchedAt);
    let hitRateLimit = false;
    let orderbookBlocked = false;

    for (let i = 0; i < toFetch.length; i++) {
      if (runId !== _activeRunId) return;
      const task = toFetch[i];

      const freshData = await SBT_Utils.fetchUnifiedMarketPrice({
        appId: task.appId,
        marketHashName: task.marketHashName,
        country: context.country,
        language: context.language,
        expectedCurrency: context.expectedCurrency,
        loggedIn: context.loggedIn,
        credentials: 'include',
        rateLimitRetryDelayMs: RATE_LIMIT_RETRY_DELAY_MS,
        retryOrderbook: true,
        preferListingCounts: task.needsSell,
        preferBuyCounts: task.needsBuy,
        skipOrderbook: orderbookBlocked
      });

      if (runId !== _activeRunId) return;

      if (freshData && freshData.orderbookRateLimited) {
        orderbookBlocked = true;
      }

      const freshWithTs = freshData && (freshData.status === 'ok' || freshData.status === 'no_listings')
        ? { ...freshData, fetchedAt: Date.now() }
        : freshData;

      const finalData = SBT_Utils.chooseBetterPriceData(freshWithTs, task.fallbackData, FRESH_CACHE_OPTS);
      task.rows.forEach((r) => renderRowMeta(r, finalData, context));
      completedTasks++;

      if (finalData === freshWithTs) {
        saveCachedPrice(task.cacheKey, finalData, task.needsSell, task.needsBuy);
        if (finalData.fetchedAt) recordFetchedTimestamp(finalData.fetchedAt);
      } else if (finalData && finalData.fetchedAt) {
        recordFetchedTimestamp(finalData.fetchedAt);
      }

      if (task.needsBuy && freshData.orderbookRateLimited && !freshData.highestBuyCents) {
        hitRateLimit = true;
      }

      if (freshData.status === 'rate_limited') {
        hitRateLimit = true;
        for (let j = i + 1; j < toFetch.length; j++) {
          const remaining = toFetch[j];
          if (!remaining.fallbackData) {
            const rlData = {
              status: 'rate_limited',
              lowestSellCents: 0,
              highestBuyCents: 0,
              currency: context.expectedCurrency,
              source: 'rate_limited'
            };
            remaining.rows.forEach((r) => renderRowMeta(r, rlData, context));
          }
        }
        break;
      }

      updateFloatingBar(completedTasks, allTasks.length, i < toFetch.length - 1, false, oldestFetchedAt);

      if (i < toFetch.length - 1) {
        const waitMs = (freshData.source === 'orderbook' && !freshData.orderbookRateLimited)
          ? ORDERBOOK_DELAY_MS
          : FALLBACK_DELAY_MS;
        try {
          await SBT_Utils.delay(waitMs, abortController.signal);
        } catch (err) {
          if (err && err.name === 'AbortError') return;
        }
      }
    }

    if (runId !== _activeRunId) return;

    // Skip badge lookups if market orderbook requests just triggered rate limiting
    if (!hitRateLimit) {
      for (let i = 0; i < badgeToFetch.length; i++) {
        if (runId !== _activeRunId) return;
        const bTask = badgeToFetch[i];

        const badgeRes = await fetchGamecardBadgeProgress(bTask.gamecardsUrl);
        if (runId !== _activeRunId) return;

        if (badgeRes.status === 'rate_limited') {
          hitRateLimit = true;
          break;
        }

        if (badgeRes.status === 'ok' || badgeRes.status === 'no_cards') {
          const withTs = { ...badgeRes, fetchedAt: Date.now() };
          saveCachedBadge(bTask.badgeKey, withTs);
          bTask.rows.forEach((r) => renderRowBadge(r, withTs));
        }

        if (i < badgeToFetch.length - 1) {
          try {
            await SBT_Utils.delay(BADGE_FETCH_DELAY_MS, abortController.signal);
          } catch (err) {
            if (err && err.name === 'AbortError') return;
          }
        }
      }
    }

    if (runId !== _activeRunId) return;
    if (typeof SBT_Utils.flushMarketSessionCache === 'function') {
      SBT_Utils.flushMarketSessionCache();
    }
    updateFloatingBar(completedTasks, allTasks.length, false, hitRateLimit, oldestFetchedAt);
  }

  function isOwnMutationNode(node) {
    if (!node) return false;
    const elNode = node.nodeType === 1 ? node : node.parentElement;
    if (!elNode || elNode.nodeType !== 1) return false;
    return elNode.id === 'sbt-mkt-bar'
      || elNode.classList.contains('sbt-mkt-meta')
      || elNode.classList.contains('sbt-mkt-badge')
      || Boolean(elNode.closest('#sbt-mkt-bar, .sbt-mkt-meta, .sbt-mkt-badge'));
  }

  function scheduleReconcile() {
    if (_debounceTimer) clearTimeout(_debounceTimer);
    _debounceTimer = setTimeout(() => {
      _debounceTimer = null;
      const currentPath = window.location.pathname || '';
      if (currentPath !== _lastPathname) {
        _lastPathname = currentPath;
        _activeRunSignature = null;
        _barDismissed = false;
      }
      reconcileAndFetch({ forceRefresh: false });
    }, OBSERVER_DEBOUNCE_MS);
  }

  function init() {
    _lastPathname = window.location.pathname || '';

    const observer = new MutationObserver((mutations) => {
      const pathChanged = (window.location.pathname || '') !== _lastPathname;
      if (!pathChanged) {
        const hasRelevantMutation = mutations.some((m) => {
          if (isOwnMutationNode(m.target)) return false;
          if (m.type === 'characterData' || m.type === 'attributes') {
            return true;
          }
          for (const node of (m.addedNodes || [])) {
            if (!isOwnMutationNode(node)) return true;
          }
          for (const node of (m.removedNodes || [])) {
            if (!isOwnMutationNode(node)) return true;
          }
          return false;
        });
        if (!hasRelevantMutation) return;
      }
      scheduleReconcile();
    });

    if (document.body) {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['href', 'hidden']
      });
    }

    window.addEventListener('popstate', scheduleReconcile);
    reconcileAndFetch({ forceRefresh: false });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
