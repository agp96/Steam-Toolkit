/**
 * Steam Toolkit - Inventory Bridge (MAIN world)
 *
 * Runs in the page context (MAIN world) to access Steam globals:
 * g_ActiveInventory, g_rgWalletInfo, g_sessionID, g_strCountryCode, g_strLanguage, UserYou.
 * Extracts clean item models from g_ActiveInventory (including m_rgChildInventories for
 * multi-context apps like Steam 753), loaded UserYou contexts, and DOM itemHolder/item rgItem.
 */

(function SBT_InventoryBridge() {
  'use strict';

  function extractCleanItem(rawAsset, rawDesc, defaultAppId, defaultContextId) {
    if (!rawAsset) return null;
    const desc = rawDesc || {};

    const assetid = String(rawAsset.assetid || rawAsset.id || '');
    if (!assetid) return null;

    const appid = String(rawAsset.appid || defaultAppId || '');
    const contextid = String(rawAsset.contextid || defaultContextId || '');
    const amount = parseInt(rawAsset.amount || 1, 10) || 1;
    const marketable = desc.marketable === 1 || desc.marketable === true;
    const iconUrl = desc.icon_url
      ? ('https://community.cloudflare.steamstatic.com/economy/image/' + desc.icon_url + '/96fx96f')
      : '';

    let publisherFee = null;
    if (desc.market_fee !== undefined && desc.market_fee !== null) {
      publisherFee = parseFloat(desc.market_fee);
    }

    return {
      assetid,
      appid,
      contextid,
      amount,
      name: desc.name || desc.market_name || '',
      market_hash_name: desc.market_hash_name || desc.market_name || desc.name || '',
      marketable,
      icon_url: iconUrl,
      publisher_fee: Number.isNaN(publisherFee) ? null : publisherFee
    };
  }

  function makeItemKey(clean) {
    return clean.appid + '_' + clean.contextid + '_' + clean.assetid;
  }

  function collectFromInventoryObject(inv, itemMap) {
    if (!inv || typeof inv !== 'object') return;
    const invAppId = String(inv.m_appid || '');
    const invContextId = String(inv.m_contextid || '');

    if (inv.m_rgAssets) {
      const descriptions = inv.m_rgDescriptions || {};
      for (const key in inv.m_rgAssets) {
        if (!Object.prototype.hasOwnProperty.call(inv.m_rgAssets, key)) continue;
        const asset = inv.m_rgAssets[key];
        if (!asset) continue;

        const classid = asset.classid;
        const instanceid = asset.instanceid || '0';
        const descKey = String(classid) + '_' + String(instanceid);
        const desc = descriptions[descKey] || descriptions[classid] || {};

        const clean = extractCleanItem(asset, desc, invAppId, invContextId);
        if (clean) {
          itemMap.set(makeItemKey(clean), clean);
        }
      }
    }

    // Multi-context inventories (e.g. Steam 753 contexts 1, 6, 7) store child inventories here.
    if (inv.m_rgChildInventories && typeof inv.m_rgChildInventories === 'object') {
      for (const ctxKey in inv.m_rgChildInventories) {
        if (!Object.prototype.hasOwnProperty.call(inv.m_rgChildInventories, ctxKey)) continue;
        collectFromInventoryObject(inv.m_rgChildInventories[ctxKey], itemMap);
      }
    }
  }

  function getCleanPageData() {
    const inv = window.g_ActiveInventory;
    const wallet = (typeof window.g_rgWalletInfo !== 'undefined' && window.g_rgWalletInfo) ? window.g_rgWalletInfo : {};
    const itemMap = new Map();

    const invAppId = String(inv && inv.m_appid ? inv.m_appid : '');
    const invContextId = String(inv && inv.m_contextid ? inv.m_contextid : '');

    // 1. Active inventory and any nested child context inventories
    collectFromInventoryObject(inv, itemMap);

    // 2. Loaded UserYou context inventories if available
    const userContexts = window.UserYou && window.UserYou.rgContexts;
    if (userContexts && typeof userContexts === 'object') {
      for (const appKey in userContexts) {
        if (!Object.prototype.hasOwnProperty.call(userContexts, appKey)) continue;
        const ctxGroup = userContexts[appKey];
        if (!ctxGroup || typeof ctxGroup !== 'object') continue;
        for (const ctxKey in ctxGroup) {
          if (!Object.prototype.hasOwnProperty.call(ctxGroup, ctxKey)) continue;
          const entry = ctxGroup[ctxKey];
          if (entry && entry.inventory) {
            collectFromInventoryObject(entry.inventory, itemMap);
          }
        }
      }
    }

    // 3. Scan DOM itemHolders and child .item elements for rgItem
    const holders = document.querySelectorAll('.itemHolder');
    for (let i = 0; i < holders.length; i++) {
      const holder = holders[i];
      const itemEl = holder.querySelector('.item');
      const rgItem = holder.rgItem || (itemEl && itemEl.rgItem);
      if (rgItem) {
        const desc = rgItem.description || rgItem;
        const clean = extractCleanItem(rgItem, desc, rgItem.appid || invAppId, rgItem.contextid || invContextId);
        if (clean) {
          const key = makeItemKey(clean);
          const existing = itemMap.get(key);
          if (!existing || (rgItem.description && clean.market_hash_name)) {
            itemMap.set(key, clean);
          }
        }
      }
    }

    const cleanItems = Array.from(itemMap.values());

    return {
      sessionId: window.g_sessionID || null,
      viewerSteamId: (typeof window.g_steamID !== 'undefined' && window.g_steamID) ? String(window.g_steamID) : null,
      country: window.g_strCountryCode || (wallet && wallet.wallet_country) || 'ES',
      language: window.g_strLanguage || 'english',
      walletInfo: {
        wallet_fee: wallet.wallet_fee !== undefined ? wallet.wallet_fee : true,
        wallet_fee_percent: parseFloat(wallet.wallet_fee_percent ?? 0.05),
        wallet_fee_minimum: parseInt(wallet.wallet_fee_minimum ?? 1, 10),
        wallet_fee_base: parseInt(wallet.wallet_fee_base ?? 0, 10),
        wallet_publisher_fee_percent_default: parseFloat(
          wallet.wallet_publisher_fee_percent_default ?? 0.10
        ),
        wallet_currency: wallet.wallet_currency || 0,
        wallet_country: wallet.wallet_country || window.g_strCountryCode || ''
      },
      activeInventory: inv ? {
        appid: invAppId,
        contextid: invContextId,
        steamid: String(inv.m_steamid || ''),
        totalItems: cleanItems.length,
        fullyLoaded: !!inv.m_bFullyLoaded
      } : null,
      items: cleanItems
    };
  }

  // Prototype 1.7 on Steam community pages defines Array.prototype.toJSON on a sealed prototype,
  // which causes native JSON.stringify() to double-encode arrays as strings. Serialize manually.
  function safeJsonStringify(val) {
    if (val === null || val === undefined) return 'null';
    const t = typeof val;
    if (t === 'boolean') return val ? 'true' : 'false';
    if (t === 'number') return Number.isFinite(val) ? String(val) : 'null';
    if (t === 'string') return JSON.stringify(val);
    if (Array.isArray(val)) {
      const parts = [];
      for (let i = 0; i < val.length; i++) {
        const el = val[i];
        parts.push(el === undefined || typeof el === 'function' ? 'null' : safeJsonStringify(el));
      }
      return '[' + parts.join(',') + ']';
    }
    if (t === 'object') {
      const keys = Object.keys(val);
      const parts = [];
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const v = val[k];
        if (v === undefined || typeof v === 'function') continue;
        parts.push(JSON.stringify(k) + ':' + safeJsonStringify(v));
      }
      return '{' + parts.join(',') + '}';
    }
    return 'null';
  }

  window.addEventListener('SBT_REQUEST_INVENTORY_DATA', () => {
    try {
      const data = getCleanPageData();
      const serialized = safeJsonStringify(data);
      window.dispatchEvent(new CustomEvent('SBT_RECEIVE_INVENTORY_DATA', {
        detail: serialized
      }));
    } catch (err) {
      console.error('[SBT] Error exporting inventory data from bridge:', err);
      window.dispatchEvent(new CustomEvent('SBT_RECEIVE_INVENTORY_DATA', {
        detail: safeJsonStringify({ error: err.message, items: [] })
      }));
    }
  });

  window.dispatchEvent(new CustomEvent('SBT_BRIDGE_READY'));
})();
