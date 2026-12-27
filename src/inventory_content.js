/**
 * Steam Toolkit - Inventory Content Script
 *
 * Orchestrates inventory inspection, selection mode, shift-click range selection,
 * bridge communication, and launching the mass sell flow.
 * Tracks selected item snapshots across inventory tabs and keys prices by (appid, market_hash_name).
 */

(function SBT_InventoryContent() {
  'use strict';

  let _bridgeData = {
    sessionId: null,
    viewerSteamId: null,
    country: 'ES',
    language: 'spanish',
    walletInfo: { wallet_currency: 3 },
    activeInventory: null,
    items: []
  };

  const _itemDictByAssetId = new Map();
  const _selectedItemsMap = new Map(); // assetid -> item snapshot
  let _isSelectMode = false;
  let _ownInventory = true;
  let _lastClickedHolder = null;
  let _syncDebounceTimer = null;
  let _bridgeRetryTimer = null;
  let _bridgeRetryCount = 0;

  function requestBridgeData() {
    return new Promise((resolve) => {
      let timerId = null;
      const handler = (evt) => {
        window.removeEventListener('SBT_RECEIVE_INVENTORY_DATA', handler);
        if (timerId !== null) clearTimeout(timerId);
        let data = evt.detail;
        if (typeof data === 'string') {
          try {
            data = JSON.parse(data);
          } catch (e) {
            data = { _timedOut: true };
          }
        }
        resolve(data || { _timedOut: true });
      };
      window.addEventListener('SBT_RECEIVE_INVENTORY_DATA', handler);
      window.dispatchEvent(new CustomEvent('SBT_REQUEST_INVENTORY_DATA'));

      timerId = setTimeout(() => {
        window.removeEventListener('SBT_RECEIVE_INVENTORY_DATA', handler);
        resolve({ _timedOut: true });
      }, 1500);
    });
  }

  function scheduleBridgeRetry() {
    if (_bridgeRetryTimer !== null || _bridgeRetryCount >= 6) return;
    _bridgeRetryCount++;
    _bridgeRetryTimer = setTimeout(async () => {
      _bridgeRetryTimer = null;
      const ok = await syncInventoryData();
      if (ok && !document.querySelector('.sbt-inv-toolbar')) {
        initToolbar();
      }
    }, 600);
  }

  function isOwnInventory(data) {
    if (!data || !data.sessionId) return false;
    const pageCfg = (typeof SBT_Utils.parseApplicationConfig === 'function')
      ? SBT_Utils.parseApplicationConfig()
      : null;
    const viewerId = data.viewerSteamId || (pageCfg && pageCfg.steamId) || null;
    const ownerId = data.activeInventory && data.activeInventory.steamid;
    if (!viewerId) return false;
    if (ownerId && String(ownerId) !== String(viewerId)) return false;
    return true;
  }

  function disableForForeignInventory() {
    _ownInventory = false;
    _isSelectMode = false;
    const invContainer = document.querySelector('#inventories');
    if (invContainer) invContainer.classList.remove('sbt-selection-mode-active');
    handleDeselectAll();
    const toolbar = document.querySelector('.sbt-inv-toolbar');
    if (toolbar) toolbar.remove();
  }

  async function syncInventoryData() {
    const data = await requestBridgeData();
    if (!data || data._timedOut || !Array.isArray(data.items)) {
      if (data && data._timedOut) {
        scheduleBridgeRetry();
      }
      return _ownInventory;
    }

    _bridgeRetryCount = 0;
    const hasOwnershipSignal = Boolean(data.activeInventory || data.viewerSteamId || data.sessionId === null);
    if (hasOwnershipSignal && !isOwnInventory(data)) {
      _bridgeData = data;
      disableForForeignInventory();
      return false;
    }

    if (isOwnInventory(data)) {
      _ownInventory = true;
    }
    _bridgeData = data;
    data.items.forEach((item) => {
      const id = String(item.assetid);
      const existing = _itemDictByAssetId.get(id);
      // Avoid overwriting a previously resolved item name with an incomplete snapshot
      const merged = (existing && !item.market_hash_name && existing.market_hash_name)
        ? { ...existing, ...item, name: existing.name, market_hash_name: existing.market_hash_name }
        : item;
      _itemDictByAssetId.set(id, merged);
      if (_selectedItemsMap.has(id)) {
        _selectedItemsMap.set(id, merged);
      }
    });
    return _ownInventory;
  }

  function extractAssetInfoFromElement(elem) {
    if (!elem) return null;
    let target = elem;
    if (!target.classList.contains('item')) {
      target = elem.querySelector('.item') || elem;
    }

    const idAttr = target.id || '';
    const m = idAttr.match(/(?:item)?([0-9]+)_([0-9]+)_([0-9]+)/);
    if (m) {
      return { appid: m[1], contextid: m[2], assetid: m[3] };
    }
    return null;
  }

  function getAllVisibleItemHolders() {
    const root = document.querySelector('#inventories') || document;
    return Array.from(root.querySelectorAll('.itemHolder')).filter((h) => {
      return h.offsetParent !== null && h.querySelector('.item');
    });
  }

  function toggleItemSelection(holder, forceState = null) {
    const info = extractAssetInfoFromElement(holder);
    if (!info) return;

    const isSelected = _selectedItemsMap.has(info.assetid);
    const targetState = forceState !== null ? forceState : !isSelected;

    if (targetState) {
      const existingItem = _itemDictByAssetId.get(info.assetid);
      if (existingItem && (existingItem.marketable === false || existingItem.marketable === 0)) {
        return;
      }
      const itemSnapshot = existingItem || {
        assetid: info.assetid,
        appid: info.appid,
        contextid: info.contextid,
        amount: 1,
        name: 'Item ' + info.assetid,
        market_hash_name: '',
        marketable: true
      };
      _selectedItemsMap.set(info.assetid, itemSnapshot);
      holder.classList.add('sbt-item-selected');
      if (!existingItem) {
        syncInventoryData();
      }
    } else {
      _selectedItemsMap.delete(info.assetid);
      holder.classList.remove('sbt-item-selected');
    }

    SBT_InventoryUI.updateToolbarCount(_selectedItemsMap.size);
  }

  function handleInventoryClickCapture(e) {
    if (!_isSelectMode) return;
    const holder = e.target.closest('.itemHolder');
    if (!holder) return;

    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();

    const allHolders = getAllVisibleItemHolders();
    const currentIndex = allHolders.indexOf(holder);

    if (e.shiftKey && _lastClickedHolder && currentIndex !== -1) {
      const lastIndex = allHolders.indexOf(_lastClickedHolder);
      if (lastIndex !== -1) {
        const start = Math.min(currentIndex, lastIndex);
        const end = Math.max(currentIndex, lastIndex);
        const clickedId = extractAssetInfoFromElement(holder)?.assetid;
        const shouldSelect = !clickedId || !_selectedItemsMap.has(clickedId);

        for (let i = start; i <= end; i++) {
          toggleItemSelection(allHolders[i], shouldSelect);
        }
        _lastClickedHolder = holder;
        return;
      }
    }

    toggleItemSelection(holder);
    _lastClickedHolder = holder;
  }

  function handleSelectAllMarketable() {
    syncInventoryData().then(() => {
      const holders = getAllVisibleItemHolders();
      holders.forEach((holder) => {
        const info = extractAssetInfoFromElement(holder);
        if (!info) return;
        const item = _itemDictByAssetId.get(info.assetid);
        if (item && item.marketable) {
          toggleItemSelection(holder, true);
        }
      });
    });
  }

  function handleDeselectAll() {
    _selectedItemsMap.clear();
    document.querySelectorAll('.sbt-item-selected').forEach((node) => {
      node.classList.remove('sbt-item-selected');
    });
    SBT_InventoryUI.updateToolbarCount(0);
  }

  function handleToggleSelectMode() {
    _isSelectMode = !_isSelectMode;
    const invContainer = document.querySelector('#inventories');
    if (invContainer) {
      if (_isSelectMode) {
        invContainer.classList.add('sbt-selection-mode-active');
      } else {
        invContainer.classList.remove('sbt-selection-mode-active');
      }
    }
    initToolbar();
  }

  async function handleOpenModal() {
    const allowed = await syncInventoryData();
    if (!allowed || !_ownInventory || _selectedItemsMap.size === 0) return;

    const selectedList = [];
    let incompleteCount = 0;
    _selectedItemsMap.forEach((storedItem, assetid) => {
      const item = _itemDictByAssetId.get(assetid) || storedItem;
      if (!item) return;
      if (!item.market_hash_name) {
        if (item.marketable !== false && item.marketable !== 0) incompleteCount++;
        return;
      }
      if (item.marketable === false || item.marketable === 0) {
        return;
      }
      selectedList.push({ ...item });
    });

    if (selectedList.length === 0) {
      SBT_InventoryUI.showToolbarNotice(
        incompleteCount > 0
          ? 'Selected items are still loading details from Steam. Wait a moment and try again.'
          : 'None of the selected items are marketable.'
      );
      return;
    }

    let modalAborted = false;

    const country = _bridgeData.country || _bridgeData.walletInfo?.wallet_country || 'ES';
    const currency = _bridgeData.walletInfo?.wallet_currency || SBT_Utils.inferCurrencyFromCountry(country);
    const language = _bridgeData.language || 'english';
    const modalWalletInfo = {
      ...(_bridgeData.walletInfo || {}),
      wallet_country: country,
      wallet_currency: currency
    };

    const modalController = SBT_InventoryUI.showSellModal(
      selectedList,
      modalWalletInfo,
      {
        onClose: () => {
          modalAborted = true;
          SBT_PriceFetcher.abortFetching();
        },
        onConfirmSale: (activeRows, callbacks) => {
          modalAborted = true;
          SBT_PriceFetcher.abortFetching();
          executeMassSale(activeRows, callbacks);
        }
      }
    );

    const uniqueTargets = new Map();
    for (const item of selectedList) {
      const appid = String(item.appid || _bridgeData.activeInventory?.appid || '753');
      const key = appid + '_' + item.market_hash_name;
      if (!uniqueTargets.has(key)) {
        uniqueTargets.set(key, { appid, marketHashName: item.market_hash_name });
      }
    }

    const targets = Array.from(uniqueTargets.values());

    (async () => {
      let hitRateLimit = false;
      for (let i = 0; i < targets.length; i++) {
        if (modalAborted) break;
        const target = targets[i];

        const priceData = await SBT_PriceFetcher.fetchPrice(
          target.appid,
          target.marketHashName,
          currency,
          country,
          language
        );

        if (modalAborted) break;

        if (priceData && modalController) {
          modalController.setRowPriceData(target.appid, target.marketHashName, priceData);
        }

        if (priceData && priceData.status === 'rate_limited') {
          hitRateLimit = true;
          modalAborted = true;
          SBT_PriceFetcher.abortFetching();
          for (let j = i + 1; j < targets.length; j++) {
            const rem = targets[j];
            if (modalController) {
              modalController.setRowPriceData(rem.appid, rem.marketHashName, {
                status: 'rate_limited',
                lowestSellCents: 0,
                medianPriceCents: 0
              });
            }
          }
          break;
        }
      }
      if (modalController && typeof modalController.markFetchingDone === 'function') {
        modalController.markFetchingDone(hitRateLimit);
      }
    })();
  }

  async function executeMassSale(activeRows, callbacks) {
    const sessionId = _bridgeData.sessionId;
    if (!sessionId) {
      if (callbacks && typeof callbacks.onComplete === 'function') {
        callbacks.onComplete({ total: activeRows.length, succeeded: 0, failed: activeRows.length, error: 'Missing Steam Session ID' });
      }
      SBT_InventoryUI.showToolbarNotice('Could not find a valid Steam Session ID.');
      return;
    }

    const itemsToSell = activeRows.map((r) => ({
      ...r.item,
      priceReceiveCents: r.priceReceiveCents,
      _rowState: r
    }));

    const batchRes = await SBT_InventorySeller.sellBatch(
      itemsToSell,
      sessionId,
      (current, total, item, res) => {
        callbacks.onProgress(current, total, item, res, item._rowState);
        if (res.success) {
          _selectedItemsMap.delete(String(item.assetid));
          const keyId = item.appid + '_' + item.contextid + '_' + item.assetid;
          const itemNode = document.getElementById('item' + keyId) || document.getElementById(keyId);
          const holder = itemNode ? itemNode.closest('.itemHolder') : null;
          if (holder) {
            holder.classList.remove('sbt-item-selected');
          }
        }
      }
    );

    SBT_InventoryUI.updateToolbarCount(_selectedItemsMap.size);
    callbacks.onComplete(batchRes);
  }

  function initToolbar() {
    if (!_ownInventory) return;
    const leftCol = document.querySelector('.inventory_page_left');
    const pageControls = document.querySelector('#inventory_pagecontrols');
    const parent = leftCol ||
                   (pageControls && pageControls.parentNode) ||
                   document.querySelector('#inventories') ||
                   document.querySelector('.inventory_page_right');
    if (!parent) return;

    const anchor = (pageControls && pageControls.parentNode === parent) ? pageControls : null;

    SBT_InventoryUI.renderToolbar(parent, {
      isSelectMode: _isSelectMode,
      selectedCount: _selectedItemsMap.size
    }, {
      onToggleSelectMode: handleToggleSelectMode,
      onSelectAllMarketable: handleSelectAllMarketable,
      onDeselectAll: handleDeselectAll,
      onOpenModal: handleOpenModal
    }, anchor);
  }

  function setupCaptureListener() {
    const invWrapper = document.querySelector('#inventories') || document.body;
    invWrapper.addEventListener('click', handleInventoryClickCapture, true);
  }

  function isOwnInventoryUrl(pageCfg) {
    const path = window.location.pathname || '';
    if (path.startsWith('/my/')) return true;

    const profileMatch = path.match(/\/profiles\/(\d+)\/inventory/);
    if (profileMatch && pageCfg && pageCfg.steamId) {
      return profileMatch[1] === String(pageCfg.steamId);
    }

    const customMatch = path.match(/\/id\/([^/?#]+)\/inventory/);
    if (customMatch) {
      const avatarLink = document.querySelector('#global_actions a.user_avatar[href], #account_dropdown a[href*="/id/"]');
      const ownHref = avatarLink ? (avatarLink.getAttribute('href') || avatarLink.href || '') : '';
      const ownCustom = ownHref.match(/\/id\/([^/?#]+)/);
      if (ownCustom) {
        return ownCustom[1].toLowerCase() === customMatch[1].toLowerCase();
      }
    }
    return true;
  }

  function isOnlyOwnToolbarMutation(mutations) {
    return mutations.every((m) => {
      if (m.type !== 'childList') return false;
      const nodes = [...m.addedNodes, ...m.removedNodes];
      return nodes.length > 0 && nodes.every((n) => n.nodeType === 1 && n.classList.contains('sbt-inv-toolbar'));
    });
  }

  function scheduleSyncAndToolbar() {
    if (_syncDebounceTimer !== null) clearTimeout(_syncDebounceTimer);
    _syncDebounceTimer = setTimeout(async () => {
      _syncDebounceTimer = null;
      const own = await syncInventoryData();
      if (own && !document.querySelector('.sbt-inv-toolbar')) {
        initToolbar();
      }
    }, 150);
  }

  async function init() {
    const pageCfg = (typeof SBT_Utils.parseApplicationConfig === 'function')
      ? SBT_Utils.parseApplicationConfig()
      : null;
    if (pageCfg && pageCfg.loggedIn === false) return;
    if (!isOwnInventoryUrl(pageCfg)) {
      _ownInventory = false;
      return;
    }

    setupCaptureListener();
    window.addEventListener('SBT_BRIDGE_READY', scheduleSyncAndToolbar);

    const own = await syncInventoryData();
    if (own) {
      initToolbar();
    }

    const observer = new MutationObserver((mutations) => {
      if (isOnlyOwnToolbarMutation(mutations)) return;
      if (_ownInventory && !document.querySelector('.sbt-inv-toolbar')) {
        initToolbar();
      }
      scheduleSyncAndToolbar();
    });

    const inventoriesNode = document.querySelector('#inventories');
    const controlsNode = document.querySelector('#inventory_pagecontrols');
    if (inventoriesNode) {
      observer.observe(inventoriesNode, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style']
      });
    }
    if (controlsNode && controlsNode !== inventoriesNode) {
      observer.observe(controlsNode, { childList: true, subtree: false });
    }
    if (!inventoriesNode && !controlsNode) {
      observer.observe(document.body, { childList: true, subtree: false });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
