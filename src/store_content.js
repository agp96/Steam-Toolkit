/**
 * Steam Badge Tools — Store Page Content Script
 * Single-row 7-block panel with progressive rendering:
 * .ODS | Cards & Booster | Best/Low | Fanatical | Bundles | Main | OpenCritic
 */

(function SBT_StoreMain() {
  'use strict';

  const el = SBT_Utils.el;

  const PLATFORM_TAG_MAP = {
    'steam': { label: 'Steam', cls: 'sbt-plat-steam' },
    'epic games': { label: 'Epic', cls: 'sbt-plat-epic' },
    'epic': { label: 'Epic', cls: 'sbt-plat-epic' },
    'gog': { label: 'GOG', cls: 'sbt-plat-gog' },
    'xbox': { label: 'Xbox', cls: 'sbt-plat-xbox' },
    'rockstar': { label: 'Rockstar', cls: 'sbt-plat-rockstar' },
    'battle.net': { label: 'Battle.net', cls: 'sbt-plat-battlenet' },
    'meta': { label: 'Meta', cls: 'sbt-plat-meta' },
    'ea': { label: 'EA', cls: 'sbt-plat-ea' },
    'ubisoft': { label: 'Ubisoft', cls: 'sbt-plat-ubisoft' },
    'amazon': { label: 'Amazon', cls: 'sbt-plat-amazon' },
    'indiegala': { label: 'Indiegala', cls: 'sbt-plat-indiegala' }
  };

  function getPurchaseArea() {
    return document.querySelector('#game_area_purchase .game_area_purchase_game_wrapper, #game_area_purchase .game_area_purchase_game, #game_area_purchase');
  }

  function formatDurationMinutes(minutes) {
    if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) return null;
    if (minutes < 60) {
      return Math.round(minutes) + 'm';
    }
    const hours = minutes / 60;
    if (hours >= 100) {
      return Math.round(hours) + 'h';
    }
    return (Math.round(hours * 10) / 10).toString().replace(/\.0$/, '') + 'h';
  }

  function getOpenCriticTierClass(verdict) {
    const key = String(verdict || '').trim().toLowerCase();
    if (key === 'mighty') return 'sbt-oc-mighty';
    if (key === 'strong') return 'sbt-oc-strong';
    if (key === 'fair') return 'sbt-oc-fair';
    if (key === 'weak') return 'sbt-oc-weak';
    return 'sbt-oc-neutral';
  }

  function getPlatformTagMeta(platform) {
    const raw = String(platform || '').trim();
    const key = raw.toLowerCase();
    return PLATFORM_TAG_MAP[key] || { label: raw, cls: 'sbt-plat-default' };
  }

  function formatShortDate(isoStr) {
    if (!isoStr || typeof isoStr !== 'string') return '';
    const ms = Date.parse(isoStr);
    if (!Number.isFinite(ms)) return '';
    try {
      return new Date(ms).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
    } catch (e) {
      return isoStr.slice(0, 7);
    }
  }

  function createExternalLink(cls, text, url, title) {
    const node = url ? el('a', cls, text) : el('span', cls, text);
    if (url) {
      node.href = url;
      node.target = '_blank';
      node.rel = 'noopener noreferrer';
    }
    if (title) node.title = title;
    return node;
  }

  function openDriveLinkModal(currentUrl, onSynced) {
    if (document.querySelector('.sbt-drive-modal')) return;

    const overlay = el('div', 'sbt-modal-overlay sbt-visible sbt-drive-modal');
    const modal = el('div', 'sbt-modal');
    let detachEsc = () => {};
    const close = () => {
      detachEsc();
      overlay.remove();
    };

    detachEsc = SBT_Utils.attachModalEscape(overlay, close);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });

    modal.appendChild(el('div', 'sbt-modal-title', '🔗 Link Cloud .ODS Library'));
    modal.appendChild(el('div', 'sbt-modal-text', 'Paste a shared Google Drive, Google Sheets, or OneDrive link to your .ods file (must allow Anyone with the link).'));

    const input = el('input', 'sbt-calc-input');
    input.type = 'url';
    input.style.width = '100%';
    input.style.boxSizing = 'border-box';
    input.style.marginBottom = '8px';
    input.placeholder = 'https://docs.google.com/spreadsheets/d/...';
    input.value = currentUrl || '';
    modal.appendChild(input);

    const errorEl = el('div', 'sbt-modal-text sbt-gc-price-error');
    errorEl.style.display = 'none';
    errorEl.style.marginBottom = '8px';
    modal.appendChild(errorEl);

    const actions = el('div', 'sbt-modal-actions');
    const cancelBtn = el('button', 'sbt-btn sbt-btn-cancel', 'Cancel');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', close);

    const syncBtn = el('button', 'sbt-btn sbt-btn-craft', 'Sync Library');
    syncBtn.type = 'button';

    const submitSync = async () => {
      const url = input.value.trim();
      if (!url) {
        errorEl.textContent = 'Please paste a valid link.';
        errorEl.style.display = 'block';
        return;
      }
      errorEl.style.display = 'none';
      syncBtn.disabled = true;
      syncBtn.textContent = '⏳ Syncing...';

      try {
        const res = await browser.runtime.sendMessage({ action: 'SBT_SYNC_DRIVE_URL', url });
        if (res && res.success) {
          close();
          await onSynced();
          return;
        }
        errorEl.textContent = `Could not download (${res?.error || 'Error'}).`;
        errorEl.style.display = 'block';
      } catch (err) {
        errorEl.textContent = `Could not download (${err?.message || 'Error'}).`;
        errorEl.style.display = 'block';
      }
      syncBtn.disabled = false;
      syncBtn.textContent = 'Sync Library';
    };

    syncBtn.addEventListener('click', submitSync);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitSync();
      }
    });

    actions.append(cancelBtn, syncBtn);
    modal.appendChild(actions);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    input.focus();
  }

  function renderOdsColumn(colOds, ods, rawTitle, onOdsUpdated) {
    colOds.textContent = '';

    if (!ods) {
      colOds.appendChild(el('div', 'sbt-store-ods-status sbt-status-not-loaded', '📚 Checking .ODS…'));
    } else if (!ods.loaded) {
      const odsStatusEl = el('div', 'sbt-store-ods-status sbt-status-not-loaded', '📚 .ODS unlinked');
      odsStatusEl.title = '.ODS library not linked';
      colOds.appendChild(odsStatusEl);
    } else if (ods.owned) {
      const platforms = Array.isArray(ods.platforms) ? ods.platforms : [];
      const tagsRow = el('div', 'sbt-ods-tags');
      tagsRow.title = ods.matchedTitle
        ? `Matched "${ods.matchedTitle}" in .ODS (${platforms.join(' · ')})`
        : `In your .ODS library: ${platforms.join(' · ')}`;
      for (const platform of platforms) {
        const meta = getPlatformTagMeta(platform);
        const tag = el('span', `sbt-ods-tag ${meta.cls}`, meta.label);
        tag.title = ods.matchedTitle
          ? `Owned on ${platform} (${ods.matchedTitle})`
          : `Owned on ${platform}`;
        tagsRow.appendChild(tag);
      }
      colOds.appendChild(tagsRow);
    } else {
      const odsStatusEl = el('div', 'sbt-store-ods-status sbt-status-not-owned', '❌ Not in .ODS');
      odsStatusEl.title = `Not found in your .ODS library (${ods.totalGames} games)`;
      colOds.appendChild(odsStatusEl);
    }

    const controlsRow = el('div', 'sbt-store-ods-controls');
    const hasUrl = Boolean(ods && ods.hasUrl);

    const linkDriveBtn = el('button', 'sbt-ods-action-btn', hasUrl ? '🔄 Sync' : '🔗 Drive');
    linkDriveBtn.type = 'button';
    linkDriveBtn.title = hasUrl ? 'Sync shared Drive .ods file' : 'Link shared Drive .ods file';
    linkDriveBtn.addEventListener('click', async () => {
      const stored = await browser.storage.local.get(['sbt_drive_url']);
      const savedUrl = stored.sbt_drive_url || '';
      openDriveLinkModal(savedUrl, async () => {
        const updatedOds = await browser.runtime.sendMessage({ action: 'SBT_CHECK_ODS_GAME', rawTitle }).catch(() => null);
        onOdsUpdated(updatedOds || { loaded: false, owned: false });
      });
    });
    controlsRow.appendChild(linkDriveBtn);

    const fileBtn = el('button', 'sbt-ods-action-btn', '📂 File');
    fileBtn.type = 'button';
    fileBtn.title = 'Load local .ods library file';
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.ods';
    fileInput.style.display = 'none';

    const showFileError = (msg) => {
      fileBtn.textContent = '⚠️ Error';
      fileBtn.title = msg || 'Failed to parse .ods file';
      setTimeout(() => {
        if (fileBtn.isConnected) {
          fileBtn.textContent = '📂 File';
          fileBtn.title = 'Load local .ods library file';
        }
      }, 2500);
    };

    fileBtn.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      fileBtn.textContent = '⏳...';

      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const base64 = String(reader.result || '').split(',')[1] || '';
          const res = await browser.runtime.sendMessage({
            action: 'SBT_PARSE_ODS_BASE64',
            base64
          });
          if (res && res.success) {
            const updatedOds = await browser.runtime.sendMessage({ action: 'SBT_CHECK_ODS_GAME', rawTitle }).catch(() => null);
            onOdsUpdated(updatedOds || { loaded: false, owned: false });
          } else {
            showFileError(res && res.error);
          }
        } catch (err) {
          showFileError(err && err.message);
        } finally {
          fileInput.value = '';
        }
      };
      reader.onerror = () => {
        showFileError('Could not read selected file');
        fileInput.value = '';
      };
      reader.readAsDataURL(file);
    });

    controlsRow.appendChild(fileBtn);
    controlsRow.appendChild(fileInput);
    colOds.appendChild(controlsRow);
  }

  function renderCardsColumn(colCards, market, hasTradingCardsInDom) {
    colCards.textContent = '';

    if (!market) {
      colCards.appendChild(el('div', 'sbt-store-ods-status sbt-cards-yes', hasTradingCardsInDom ? '🃏 Has cards' : '🃏 Checking…'));
      colCards.appendChild(el('div', 'sbt-store-cards-info sbt-cards-muted', 'Booster: loading…'));
      return;
    }

    if (market.hasCards) {
      const countRow = el('div', 'sbt-store-ods-status sbt-cards-yes');
      countRow.textContent = market.totalCards > 0
        ? `🃏 ${market.totalCards} cards`
        : '🃏 Has cards';
      colCards.appendChild(countRow);

      const boosterRow = el('div', 'sbt-store-cards-info');
      if (market.boosterPrice) {
        boosterRow.appendChild(el('span', '', 'Booster: '));
        const boosterTooltipParts = ['View Booster Pack on Steam Community Market'];
        if (typeof market.boosterBuyOrderCount === 'number' && market.boosterBuyOrderCount > 0) {
          boosterTooltipParts.push(market.boosterBuyOrderCount.toLocaleString() + ' buy orders at this price');
        }
        if (typeof market.boosterTotalBuyOrders === 'number' && market.boosterTotalBuyOrders > 0) {
          boosterTooltipParts.push(market.boosterTotalBuyOrders.toLocaleString() + ' total buy orders');
        }
        const tip = boosterTooltipParts.join(' · ');

        const boosterLink = createExternalLink('sbt-booster-price-link', market.boosterPrice, market.boosterMarketUrl, tip);
        boosterRow.appendChild(boosterLink);

        if (typeof market.boosterBuyOrderCount === 'number' && market.boosterBuyOrderCount > 0) {
          const qtySpan = el('span', 'sbt-booster-qty', ` (${market.boosterBuyOrderCount.toLocaleString()})`);
          qtySpan.title = tip;
          boosterRow.appendChild(qtySpan);
        }
      } else {
        const noneEl = el('span', 'sbt-cards-muted', 'Booster: none');
        noneEl.title = 'Booster Pack: no active listings';
        boosterRow.appendChild(noneEl);
      }
      colCards.appendChild(boosterRow);
    } else {
      const noCardsRow = el('div', 'sbt-store-ods-status sbt-cards-no', '🚫 No cards');
      noCardsRow.title = 'No Steam trading cards';
      colCards.appendChild(noCardsRow);
    }
  }

  function renderBestColumn(colBest, bestPrices, loading) {
    colBest.textContent = '';

    const bestCurrentRow = el('div', 'sbt-best-row');
    bestCurrentRow.appendChild(el('span', 'sbt-best-label', 'Best:'));
    if (loading) {
      bestCurrentRow.appendChild(el('span', 'sbt-store-na', '…'));
    } else if (bestPrices && bestPrices.current && bestPrices.current.price) {
      const cur = bestPrices.current;
      const curTips = [`Best Price Now: ${cur.price}`];
      if (cur.cut > 0) curTips.push(`-${cur.cut}%`);
      if (cur.shop) curTips.push(cur.shop);
      if (cur.voucher) curTips.push(`Voucher: ${cur.voucher}`);
      const curUrl = cur.url || bestPrices.infoUrl;
      bestCurrentRow.title = curTips.join(' · ');
      bestCurrentRow.appendChild(
        createExternalLink(curUrl ? 'sbt-best-current sbt-best-link' : 'sbt-best-current', cur.price, curUrl)
      );
    } else {
      bestCurrentRow.title = 'Best Price Now unavailable';
      bestCurrentRow.appendChild(el('span', 'sbt-store-na', 'N/A'));
    }
    colBest.appendChild(bestCurrentRow);

    const bestLowRow = el('div', 'sbt-best-row');
    bestLowRow.appendChild(el('span', 'sbt-best-label', 'Low:'));
    if (loading) {
      bestLowRow.appendChild(el('span', 'sbt-store-na', '…'));
    } else if (bestPrices && bestPrices.lowest && bestPrices.lowest.price) {
      const low = bestPrices.lowest;
      const lowTips = [`Low Price Ever: ${low.price}`];
      if (low.cut > 0) lowTips.push(`-${low.cut}%`);
      if (low.shop) lowTips.push(low.shop);
      const lowDt = formatShortDate(low.timestamp);
      if (lowDt) lowTips.push(lowDt);
      const lowUrl = bestPrices.historyUrl || bestPrices.infoUrl;
      bestLowRow.title = lowTips.join(' · ');
      bestLowRow.appendChild(
        createExternalLink(lowUrl ? 'sbt-best-low sbt-best-link' : 'sbt-best-low', low.price, lowUrl)
      );
    } else {
      bestLowRow.title = 'Low Price Ever unavailable';
      bestLowRow.appendChild(el('span', 'sbt-store-na', 'N/A'));
    }
    colBest.appendChild(bestLowRow);
  }

  function renderFanaticalColumn(colFanatical, fanatical, loading) {
    colFanatical.textContent = '';

    const fanTopRow = el('div', 'sbt-store-meta-row sbt-fanatical-top-row');
    fanTopRow.appendChild(el('span', 'sbt-fanatical-brand-tag', 'FANATICAL'));
    if (fanatical && fanatical.isOnSale && fanatical.discountPercent > 0) {
      fanTopRow.appendChild(el('span', 'sbt-fanatical-discount', `-${fanatical.discountPercent}%`));
    }
    colFanatical.appendChild(fanTopRow);

    const fanBottomRow = el('div', 'sbt-fanatical-bottom-row');
    if (loading) {
      fanBottomRow.appendChild(el('span', 'sbt-store-na', '…'));
    } else if (fanatical) {
      const priceGroup = el('div', 'sbt-fanatical-price-group');
      const tooltipParts = [];
      if (fanatical.lowestPrice) tooltipParts.push(`Historical low on Fanatical: ${fanatical.lowestPrice}`);
      if (fanatical.voucher) tooltipParts.push(`Voucher: ${fanatical.voucher}`);
      if (tooltipParts.length === 0) tooltipParts.push('View deal on Fanatical');

      if (fanatical.isOnSale && fanatical.discountPercent > 0) {
        priceGroup.appendChild(el('span', 'sbt-fanatical-retail', fanatical.retailPrice));
      }

      const priceNode = createExternalLink(
        fanatical.url ? 'sbt-fanatical-current sbt-fanatical-current-link' : 'sbt-fanatical-current',
        fanatical.currentPrice,
        fanatical.url,
        tooltipParts.join(' · ')
      );
      priceGroup.appendChild(priceNode);
      fanBottomRow.appendChild(priceGroup);
    } else {
      const noDealEl = el('span', 'sbt-store-na', 'N/A');
      noDealEl.title = 'Not available on Fanatical';
      fanBottomRow.appendChild(noDealEl);
    }
    colFanatical.appendChild(fanBottomRow);
  }

  function renderBundlesColumn(colBundles, bundles, loading) {
    colBundles.textContent = '';

    const bundleTagCls = (bundles && bundles.activeCount > 0)
      ? 'sbt-bundle-brand-tag sbt-bundle-tag-active'
      : 'sbt-bundle-brand-tag';
    const bundleTopRow = el('div', 'sbt-store-meta-row');
    bundleTopRow.appendChild(el('span', bundleTagCls, 'BUNDLES'));
    colBundles.appendChild(bundleTopRow);

    const bundleValRow = el('div', 'sbt-store-col-value');
    if (loading) {
      bundleValRow.appendChild(el('span', 'sbt-store-na', '…'));
    } else if (bundles && bundles.activeCount > 0) {
      const firstActive = bundles.activeBundles && bundles.activeBundles[0];
      const label = bundles.activeCount > 1 ? `Active (${bundles.activeCount})` : 'Active';
      const targetUrl = (firstActive && firstActive.url) || bundles.infoUrl;
      const tipLines = bundles.activeBundles.map((b) => {
        const bits = [b.title];
        if (b.store) bits.push(b.store);
        return bits.join(' · ');
      });
      if (bundles.totalCount > bundles.activeCount) {
        tipLines.push(`${bundles.totalCount} total bundles (ITAD)`);
      }
      colBundles.title = 'Currently in bundle: ' + tipLines.join(' | ');
      bundleValRow.appendChild(createExternalLink('sbt-bundle-status sbt-bundle-active', label, targetUrl));
    } else if (bundles && bundles.totalCount > 0) {
      const label = `${bundles.totalCount} past`;
      const targetUrl = bundles.infoUrl || (bundles.latestPast && bundles.latestPast.url);
      const tipParts = [`Bundled ${bundles.totalCount} ${bundles.totalCount === 1 ? 'time' : 'times'} (ITAD)`];
      if (bundles.latestPast) {
        const lastBits = [bundles.latestPast.title];
        if (bundles.latestPast.store) lastBits.push(bundles.latestPast.store);
        const dt = formatShortDate(bundles.latestPast.expiry);
        if (dt) lastBits.push(dt);
        tipParts.push('Last: ' + lastBits.join(' · '));
      }
      colBundles.title = tipParts.join(' — ');
      bundleValRow.appendChild(createExternalLink('sbt-bundle-status sbt-bundle-past', label, targetUrl));
    } else if (bundles) {
      colBundles.title = 'Never bundled (IsThereAnyDeal)';
      if (bundles.infoUrl) {
        bundleValRow.appendChild(createExternalLink('sbt-store-na sbt-bundle-none-link', 'None', bundles.infoUrl));
      } else {
        bundleValRow.appendChild(el('span', 'sbt-store-na', 'None'));
      }
    } else {
      colBundles.title = 'Bundle info unavailable';
      bundleValRow.appendChild(el('span', 'sbt-store-na', 'N/A'));
    }
    colBundles.appendChild(bundleValRow);
  }

  function renderHltbColumn(colHltb, hltb, loading) {
    colHltb.textContent = '';

    const storyStr = hltb ? formatDurationMinutes(hltb.story) : null;
    const extrasStr = hltb ? formatDurationMinutes(hltb.extras) : null;
    const completeStr = hltb ? formatDurationMinutes(hltb.complete) : null;

    let hltbLabel = '⏱ Main';
    let hltbValue = null;
    if (storyStr) {
      hltbLabel = '⏱ Main';
      hltbValue = storyStr;
    } else if (extrasStr) {
      hltbLabel = '⏱ Extras';
      hltbValue = extrasStr;
    } else if (completeStr) {
      hltbLabel = '⏱ Comp.';
      hltbValue = completeStr;
    }

    const hltbTooltipParts = [];
    if (storyStr) hltbTooltipParts.push(`Main Story: ${storyStr}`);
    if (extrasStr) hltbTooltipParts.push(`Main + Extras: ${extrasStr}`);
    if (completeStr) hltbTooltipParts.push(`Completionist: ${completeStr}`);
    colHltb.title = loading
      ? 'Loading HowLongToBeat…'
      : (hltbTooltipParts.length > 0 ? hltbTooltipParts.join(' · ') : 'Duration not available on HowLongToBeat');

    colHltb.appendChild(el('div', 'sbt-store-col-label', hltbLabel));
    const hltbValRow = el('div', 'sbt-store-col-value');
    if (loading) {
      hltbValRow.appendChild(el('span', 'sbt-store-na', '…'));
    } else if (hltbValue) {
      const url = hltb && hltb.url;
      hltbValRow.appendChild(createExternalLink(url ? 'sbt-hltb-link' : 'sbt-hltb-val', hltbValue, url));
    } else {
      hltbValRow.appendChild(el('span', 'sbt-store-na', 'N/A'));
    }
    colHltb.appendChild(hltbValRow);
  }

  function renderOpenCriticColumn(colOpenCritic, oc, loading) {
    colOpenCritic.textContent = '';

    const ocLabelRow = el('div', 'sbt-store-meta-row');
    ocLabelRow.appendChild(el('span', 'sbt-oc-brand-tag', 'OPENCRITIC'));
    colOpenCritic.appendChild(ocLabelRow);

    const ocValRow = el('div', 'sbt-store-col-value sbt-oc-val-row');
    if (loading) {
      colOpenCritic.title = 'Loading OpenCritic…';
      ocValRow.appendChild(el('span', 'sbt-store-na', '…'));
    } else if (oc && typeof oc.score === 'number') {
      const tierCls = getOpenCriticTierClass(oc.verdict);
      colOpenCritic.title = oc.verdict ? `OpenCritic: ${oc.score} (${oc.verdict})` : `OpenCritic: ${oc.score}`;
      ocValRow.appendChild(createExternalLink(`sbt-oc-score ${tierCls}`, String(oc.score), oc.url));
    } else {
      colOpenCritic.title = 'OpenCritic score not available';
      ocValRow.appendChild(el('span', 'sbt-store-na', 'N/A'));
    }
    colOpenCritic.appendChild(ocValRow);
  }

  function createStorePanelShell(purchaseArea, rawTitle, hasTradingCardsInDom) {
    const existing = document.getElementById('sbt-store-panel');
    if (existing) existing.remove();

    const panel = el('div', 'sbt-store-panel');
    panel.id = 'sbt-store-panel';

    const colOds = el('div', 'sbt-store-col sbt-store-col-ods');
    const colCards = el('div', 'sbt-store-col sbt-store-col-cards');
    const colBest = el('div', 'sbt-store-col sbt-store-col-best');
    const colFanatical = el('div', 'sbt-store-col sbt-store-col-fanatical');
    const colBundles = el('div', 'sbt-store-col sbt-store-col-bundles');
    const colHltb = el('div', 'sbt-store-col sbt-store-col-hltb');
    const colOpenCritic = el('div', 'sbt-store-col sbt-store-col-opencritic');

    const updateOds = (ods) => renderOdsColumn(colOds, ods, rawTitle, updateOds);
    updateOds(null);
    renderCardsColumn(colCards, null, hasTradingCardsInDom);
    renderBestColumn(colBest, null, true);
    renderFanaticalColumn(colFanatical, null, true);
    renderBundlesColumn(colBundles, null, true);
    renderHltbColumn(colHltb, null, true);
    renderOpenCriticColumn(colOpenCritic, null, true);

    panel.appendChild(colOds);
    panel.appendChild(el('div', 'sbt-store-divider'));
    panel.appendChild(colCards);
    panel.appendChild(el('div', 'sbt-store-divider'));
    panel.appendChild(colBest);
    panel.appendChild(el('div', 'sbt-store-divider'));
    panel.appendChild(colFanatical);
    panel.appendChild(el('div', 'sbt-store-divider'));
    panel.appendChild(colBundles);
    panel.appendChild(el('div', 'sbt-store-divider'));
    panel.appendChild(colHltb);
    panel.appendChild(el('div', 'sbt-store-divider'));
    panel.appendChild(colOpenCritic);

    if (purchaseArea.id === 'game_area_purchase') {
      purchaseArea.insertBefore(panel, purchaseArea.firstChild);
    } else {
      purchaseArea.parentNode.insertBefore(panel, purchaseArea);
    }

    return {
      updateOds,
      updateCards: (market) => renderCardsColumn(colCards, market, hasTradingCardsInDom),
      updateDeals: (deal, bundles, bestPrices) => {
        renderBestColumn(colBest, bestPrices, false);
        renderFanaticalColumn(colFanatical, deal, false);
        renderBundlesColumn(colBundles, bundles, false);
      },
      updateAppMeta: (appMeta) => {
        renderHltbColumn(colHltb, appMeta && appMeta.hltb, false);
        renderOpenCriticColumn(colOpenCritic, appMeta && appMeta.opencritic, false);
      }
    };
  }

  function init() {
    const purchaseArea = getPurchaseArea();
    if (!purchaseArea) return;

    const pathMatch = window.location.pathname.match(/\/app\/(\d+)/);
    const appId = pathMatch ? pathMatch[1] : null;

    const titleEl = document.querySelector('#appHubAppName, .apphub_AppName');
    const rawTitle = titleEl ? titleEl.textContent.trim() : '';
    if (!appId && !rawTitle) return;

    const cleanTitle = rawTitle
      .replace(/[®™©]/g, '')
      .replace(/(?:\s*[-–—:]\s*(?:Standard|Deluxe|Collector's|Digital Deluxe|GOTY|Game of the Year|Enhanced|Definitive|Complete|Ultimate|Special|Premium|Legacy|Gold|Anniversary|Director's Cut|Remastered)(?:\s+(?:Edition|Collection|Cut))?|\s+(?:(?:Standard|Deluxe|Collector's|Digital Deluxe|GOTY|Game of the Year|Enhanced|Definitive|Complete|Ultimate|Special|Premium|Legacy|Gold|Anniversary|Director's Cut|Remastered)\s+(?:Edition|Collection|Cut)|Game of the Year|Director's Cut|Remastered|GOTY))\s*$/gi, '')
      .replace(/\s+/g, ' ')
      .trim();

    const pageConfig = SBT_Utils.parseApplicationConfig();
    let storePriceCurrency = 0;
    const priceCandidates = document.querySelectorAll('#game_area_purchase .game_purchase_price, #game_area_purchase .discount_final_price, .game_purchase_price, .discount_final_price');
    for (const candidate of priceCandidates) {
      const inferred = SBT_Utils.inferCurrencyFromText(candidate.textContent || '');
      if (inferred > 0) {
        storePriceCurrency = inferred;
        break;
      }
    }
    const currency = storePriceCurrency || pageConfig.expectedCurrency || 3;
    const country = pageConfig.country || 'ES';

    const hasTradingCardsInDom = Boolean(
      document.querySelector(
        'a[href*="category2=29"], a[href*="category2%3D29"], #category_block img[src*="ico_cards"], .game_area_details_specs_ctn img[src*="ico_cards"]'
      )
    );
    const isDlcPage = Boolean(document.querySelector('.game_area_dlc_bubble'));

    const view = createStorePanelShell(purchaseArea, rawTitle, hasTradingCardsInDom);

    browser.runtime.sendMessage({ action: 'SBT_CHECK_ODS_GAME', rawTitle })
      .then((res) => view.updateOds(res || { loaded: false, owned: false }))
      .catch(() => view.updateOds({ loaded: false, owned: false }));

    browser.runtime.sendMessage({
      action: 'SBT_GET_FANATICAL_PRICE',
      payload: { appId, cleanTitle, country, currency }
    })
      .then((resp) => {
        const payload = (resp && resp.success && resp.data) ? resp.data : null;
        const deal = payload ? (payload.deal || null) : null;
        const bundles = (payload && payload.bundles) ? payload.bundles : null;
        const bestPrices = (payload && payload.bestPrices) ? payload.bestPrices : null;
        view.updateDeals(deal, bundles, bestPrices);
      })
      .catch(() => view.updateDeals(null, null, null));

    if (appId && (hasTradingCardsInDom || !isDlcPage)) {
      browser.runtime.sendMessage({
        action: 'SBT_GET_CARDS_AND_BOOSTER',
        appId,
        hasTradingCardsInDom,
        country,
        currency
      })
        .then((resp) => {
          const marketData = (resp && resp.success && resp.data)
            ? { ...resp.data, hasCards: Boolean(resp.data.hasCards || hasTradingCardsInDom) }
            : { hasCards: hasTradingCardsInDom, totalCards: 0, boosterPrice: null };
          view.updateCards(marketData);
        })
        .catch(() => view.updateCards({ hasCards: hasTradingCardsInDom, totalCards: 0, boosterPrice: null }));
    } else {
      view.updateCards({ hasCards: hasTradingCardsInDom, totalCards: 0, boosterPrice: null });
    }

    if (appId) {
      browser.runtime.sendMessage({ action: 'SBT_GET_APP_METADATA', appId })
        .then((resp) => {
          const meta = (resp && resp.success && resp.data) ? resp.data : { hltb: null, opencritic: null };
          view.updateAppMeta(meta);
        })
        .catch(() => view.updateAppMeta({ hltb: null, opencritic: null }));
    } else {
      view.updateAppMeta({ hltb: null, opencritic: null });
    }
  }

  init();
})();
