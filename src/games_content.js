/**
 * Steam Toolkit — Followed Games Bulk Unfollow
 *
 * Adds an "Unfollow all" button next to the search bar on your own Steam Games
 * Followed tab (/id/<user>/games/?tab=followed, /profiles/<id>/games/?tab=followed, /my/games/?tab=followed).
 * Iterates through Steam's virtualized list safely with confirmation, progress, and Stop support.
 */

(function SBT_GamesMain() {
  'use strict';

  const el = SBT_Utils.el;
  const WRAP_ID = 'sbt-games-unfollow-wrap';
  const SKIP_CONFIRM_KEY = 'sbt_skip_confirm_games_unfollow';
  const UNFOLLOW_LABEL_RE = /^(?:dejar de seguir|unfollow|ne plus suivre|nicht mehr folgen|non seguire pi\u00F9|deixar de seguir|przesta\u0144 obserwowa\u0107|\u043F\u0435\u0440\u0435\u0441\u0442\u0430\u0442\u044C \u043E\u0442\u0441\u043B\u0435\u0436\u0438\u0432\u0430\u0442\u044C)$/i;
  const STEP_DELAY_MS = 400;
  const POPOVER_FALLBACK_AFTER_MS = 1400;
  const ROW_REMOVAL_TIMEOUT_MS = 4000;
  const POLL_INTERVAL_MS = 80;
  const MAX_CONSECUTIVE_FAILURES = 3;

  let _isRunning = false;
  let _isCheckingConfirm = false;
  let _aborted = false;
  let _removedCount = 0;
  let _targetTotal = 0;
  let _statusNote = '';
  let _debounceTimer = null;

  function isOwnGamesPage() {
    const path = window.location.pathname || '';
    if (!/\/(?:games|followedgames)\/?$/i.test(path)) return false;

    const appConfigEl = document.getElementById('application_config');
    const rawUserInfo = appConfigEl ? SBT_Utils.parseJsonAttribute(appConfigEl, 'data-userinfo') : null;
    if (rawUserInfo && !Array.isArray(rawUserInfo) && rawUserInfo.logged_in === false) {
      return false;
    }

    if (/^\/my\//i.test(path)) return true;

    const cfg = SBT_Utils.parseApplicationConfig();
    const profileMatch = path.match(/\/profiles\/(\d+)\/(?:games|followedgames)/i);
    if (profileMatch && cfg && cfg.steamId) {
      return profileMatch[1] === String(cfg.steamId);
    }

    const vanityMatch = path.match(/\/id\/([^/?#]+)\/(?:games|followedgames)/i);
    const settingsLink = document.querySelector('a[href*="/edit/settings"]');
    if (vanityMatch) {
      const avatarLink = document.querySelector(
        '#global_actions a.user_avatar[href], #account_dropdown a[href*="/id/"], .responsive_menu_user_area a[href*="/id/"]'
      );
      const ownHref = avatarLink ? (avatarLink.getAttribute('href') || avatarLink.href || '') : '';
      const ownVanity = ownHref.match(/\/id\/([^/?#]+)/i);
      if (ownVanity) {
        return ownVanity[1].toLowerCase() === vanityMatch[1].toLowerCase();
      }
      if (settingsLink) {
        const sHref = settingsLink.getAttribute('href') || settingsLink.href || '';
        const sVanity = sHref.match(/\/id\/([^/?#]+)/i);
        if (sVanity) {
          return sVanity[1].toLowerCase() === vanityMatch[1].toLowerCase();
        }
      }
    }

    if (profileMatch && settingsLink) {
      const sHref = settingsLink.getAttribute('href') || settingsLink.href || '';
      const sProf = sHref.match(/\/profiles\/(\d+)/i);
      if (sProf) return sProf[1] === profileMatch[1];
    }

    return Boolean(settingsLink && !vanityMatch && !profileMatch);
  }

  function isFollowedTab() {
    if (/\/followedgames\/?$/i.test(window.location.pathname || '')) {
      return true;
    }

    const params = new URLSearchParams(window.location.search || '');
    const tabParam = (params.get('tab') || '').toLowerCase();
    if (tabParam) {
      return tabParam === 'followed';
    }

    const followedOpt = document.querySelector('select option[value="followed"]');
    if (followedOpt && (followedOpt.selected || followedOpt.parentElement?.value === 'followed')) {
      return true;
    }

    return false;
  }

  function getFollowedCount() {
    const candidates = [
      document.querySelector('a[href*="tab=followed"]'),
      document.querySelector('select option[value="followed"]')
    ];

    for (const node of candidates) {
      if (!node) continue;
      const text = node.textContent || '';
      const match = text.match(/\((\d[\d.,\s]*)\)/);
      if (match && match[1]) {
        const num = parseInt(match[1].replace(/\D/g, ''), 10);
        if (Number.isFinite(num)) return num;
      }
    }
    return null;
  }

  function findSearchAnchor() {
    const inputs = document.querySelectorAll('input');
    for (const input of inputs) {
      let wrapper = input.parentElement;
      for (let depth = 0; depth < 3 && wrapper && wrapper.parentElement; depth++) {
        const barPanel = wrapper.parentElement;
        const hasSettingsOrSort = Boolean(
          barPanel.querySelector('a[href*="/edit/settings"], ul li button')
        );
        if (hasSettingsOrSort) {
          return { input, wrapper, barPanel };
        }
        wrapper = barPanel;
      }
    }

    const settingsLink = document.querySelector('a[href*="/edit/settings"]');
    const settingsBox = settingsLink ? settingsLink.parentElement : null;
    const barPanel = settingsBox ? settingsBox.parentElement : null;
    if (barPanel) {
      return { input: null, wrapper: settingsBox, barPanel };
    }

    const tabsBaseline = document.getElementById('tabs_baseline');
    if (tabsBaseline && tabsBaseline.parentElement) {
      return { input: null, wrapper: tabsBaseline, barPanel: tabsBaseline.parentElement };
    }
    return null;
  }

  function extractAppIdFromRow(row) {
    const link = row.querySelector('a[href*="store.steampowered.com/app/"], a[href*="/app/"]');
    if (!link) return null;
    const href = link.getAttribute('href') || link.href || '';
    const match = href.match(/\/app\/(\d+)/);
    return match && match[1] ? match[1] : null;
  }

  function findActionPopoverAndButton(row) {
    const popovers = row.querySelectorAll('[popover="manual"]');
    for (const pop of popovers) {
      const buttons = Array.from(pop.querySelectorAll('button'));
      if (buttons.length === 0) continue;

      const byLabel = buttons.find((btn) => UNFOLLOW_LABEL_RE.test((btn.textContent || '').trim()));
      if (byLabel) {
        return { popover: pop, unfollowBtn: byLabel };
      }

      // Language-independent fallback inside the row's "..." action menu
      const isActionMenu = Boolean(pop.querySelector('a[href*="store.steampowered.com/news/"], a[href*="/forum/"]'));
      if (isActionMenu) {
        return { popover: pop, unfollowBtn: buttons[0] };
      }
    }
    return null;
  }

  function findFollowedRows() {
    const rows = [];
    const seenRows = new Set();
    const appLinks = document.querySelectorAll('a[href*="store.steampowered.com/app/"]');

    for (const link of appLinks) {
      if (link.closest('[hidden]')) continue;
      let cur = link.parentElement;
      let rowEl = null;

      for (let depth = 0; cur && depth < 5; depth++) {
        if (cur.querySelector('[popover="manual"]')) {
          rowEl = cur;
          break;
        }
        cur = cur.parentElement;
      }

      if (!rowEl || seenRows.has(rowEl)) continue;
      seenRows.add(rowEl);

      const actionInfo = findActionPopoverAndButton(rowEl);
      if (!actionInfo) continue;

      const appId = extractAppIdFromRow(rowEl);
      if (!appId) continue;

      const titleLink = rowEl.querySelector('span a[href*="/app/"]') || link;
      const triggerBtn = actionInfo.popover.parentElement
        ? actionInfo.popover.parentElement.querySelector('button[aria-expanded], button')
        : null;

      rows.push({
        row: rowEl,
        appId,
        title: (titleLink.textContent || '').trim() || ('App ' + appId),
        popover: actionInfo.popover,
        triggerBtn,
        unfollowBtn: actionInfo.unfollowBtn
      });
    }

    return rows;
  }

  function removeControl() {
    const existing = document.getElementById(WRAP_ID);
    if (existing) existing.remove();
    const host = document.querySelector('.sbt-games-bar-host');
    if (host) host.classList.remove('sbt-games-bar-host');
    const searchBox = document.querySelector('.sbt-games-search-box');
    if (searchBox) searchBox.classList.remove('sbt-games-search-box');
  }

  function renderControl() {
    if (!isOwnGamesPage() || !isFollowedTab()) {
      removeControl();
      return;
    }

    const anchor = findSearchAnchor();
    if (!anchor) return;

    const isInlineControlsBar = Boolean(anchor.input && anchor.wrapper && anchor.wrapper.id !== 'tabs_baseline');
    if (isInlineControlsBar) {
      anchor.barPanel.classList.add('sbt-games-bar-host');
      anchor.wrapper.classList.add('sbt-games-search-box');
    }

    let wrap = document.getElementById(WRAP_ID);
    if (!wrap || wrap.parentElement !== anchor.barPanel) {
      if (wrap) wrap.remove();
      wrap = el('div', 'sbt-games-unfollow-wrap');
      wrap.id = WRAP_ID;

      const mainBtn = el('button', 'sbt-btn sbt-btn-danger sbt-games-unfollow-btn');
      mainBtn.type = 'button';
      mainBtn.addEventListener('click', async () => {
        if (_isRunning || _isCheckingConfirm) return;
        _statusNote = '';
        const followedCount = getFollowedCount();
        const visibleRows = findFollowedRows();
        const effectiveCount = followedCount !== null ? followedCount : visibleRows.length;
        if (effectiveCount <= 0 && visibleRows.length === 0) return;

        const hasFilter = Boolean(anchor.input && String(anchor.input.value || '').trim());
        _isCheckingConfirm = true;
        let skipConfirm = false;
        try {
          skipConfirm = await SBT_Utils.shouldSkipConfirm(SKIP_CONFIRM_KEY);
        } finally {
          _isCheckingConfirm = false;
        }
        if (_isRunning) return;

        const latestCount = getFollowedCount();
        const latestRows = findFollowedRows();
        const latestEffective = latestCount !== null ? latestCount : latestRows.length;
        if (latestEffective <= 0 && latestRows.length === 0) return;

        if (skipConfirm) {
          runUnfollowAll();
          return;
        }

        const countLabel = latestEffective !== null ? latestEffective.toLocaleString() : 'all rendered';
        const warnings = [];
        if (hasFilter) {
          warnings.push('A search filter is active: only games matching the current search text are shown and will be unfollowed.');
        }

        SBT_Utils.showTrackedConfirmModal({
          title: 'Unfollow All Followed Games',
          summaryText: 'Are you sure you want to unfollow ' + countLabel + ' followed game(s)?',
          warnings,
          confirmLabel: 'Unfollow All',
          skipStorageKey: SKIP_CONFIRM_KEY,
          onConfirm: () => runUnfollowAll()
        });
      });

      const stopBtn = el('button', 'sbt-btn sbt-btn-secondary sbt-btn-sm sbt-games-stop-btn', 'Stop');
      stopBtn.type = 'button';
      stopBtn.addEventListener('click', () => {
        _aborted = true;
        stopBtn.disabled = true;
      });

      const statusSpan = el('span', 'sbt-games-unfollow-status');

      wrap.appendChild(mainBtn);
      wrap.appendChild(stopBtn);
      wrap.appendChild(statusSpan);

      const sortList = isInlineControlsBar ? anchor.barPanel.querySelector('ul') : null;
      if (anchor.wrapper && anchor.wrapper.id === 'tabs_baseline' && anchor.wrapper.parentElement === anchor.barPanel) {
        anchor.barPanel.insertBefore(wrap, anchor.wrapper.nextSibling);
      } else if (sortList && sortList.parentElement === anchor.barPanel) {
        anchor.barPanel.insertBefore(wrap, sortList);
      } else {
        anchor.barPanel.appendChild(wrap);
      }
    }

    const mainBtn = wrap.querySelector('.sbt-games-unfollow-btn');
    const stopBtn = wrap.querySelector('.sbt-games-stop-btn');
    const statusSpan = wrap.querySelector('.sbt-games-unfollow-status');

    const tabCount = getFollowedCount();
    const visibleCount = findFollowedRows().length;
    const displayCount = tabCount !== null ? tabCount : visibleCount;

    if (_isRunning) {
      const denom = Math.max(_targetTotal, _removedCount + displayCount);
      mainBtn.textContent = 'Unfollowing ' + _removedCount + '/' + (denom || '?') + '...';
      mainBtn.disabled = true;
      stopBtn.style.display = 'inline-flex';
      stopBtn.disabled = _aborted;
      statusSpan.textContent = '';
    } else {
      mainBtn.textContent = displayCount !== null ? ('Unfollow all (' + displayCount + ')') : 'Unfollow all';
      mainBtn.disabled = displayCount <= 0 && visibleCount === 0;
      stopBtn.style.display = 'none';
      stopBtn.disabled = false;
      statusSpan.textContent = _statusNote;
    }
  }

  async function waitForRowRemoval(appId, prevTabCount, rowEntry) {
    const start = Date.now();
    let triedPopoverOpen = false;

    while (!_aborted && (Date.now() - start) < ROW_REMOVAL_TIMEOUT_MS) {
      const currentRows = findFollowedRows();
      const stillPresent = currentRows.some((r) => r.appId === appId);
      const currentCount = getFollowedCount();

      if (!stillPresent || (prevTabCount !== null && currentCount !== null && currentCount < prevTabCount)) {
        return true;
      }

      if (!triedPopoverOpen && (Date.now() - start) >= POPOVER_FALLBACK_AFTER_MS) {
        triedPopoverOpen = true;
        if (rowEntry.triggerBtn && rowEntry.triggerBtn.getAttribute('aria-expanded') !== 'true') {
          try { rowEntry.triggerBtn.click(); } catch (e) {}
          await SBT_Utils.delay(80);
          try { rowEntry.unfollowBtn.click(); } catch (e) {}
        }
      }

      await SBT_Utils.delay(POLL_INTERVAL_MS);
    }

    return !findFollowedRows().some((r) => r.appId === appId);
  }

  async function runUnfollowAll() {
    if (_isRunning) return;
    _isRunning = true;
    _aborted = false;
    _removedCount = 0;

    const initialTabCount = getFollowedCount();
    const initialRows = findFollowedRows();
    _targetTotal = initialTabCount !== null ? initialTabCount : initialRows.length;
    renderControl();

    const skippedAppIds = new Set();
    let consecutiveFailures = 0;
    let emptyWaitRetried = false;

    try {
      while (!_aborted) {
        const candidates = findFollowedRows().filter((r) => !skippedAppIds.has(r.appId));

        if (candidates.length === 0) {
          const countLeft = getFollowedCount();
          if (countLeft && countLeft > 0 && skippedAppIds.size === 0 && !emptyWaitRetried) {
            emptyWaitRetried = true;
            await SBT_Utils.delay(350);
            continue;
          }
          break;
        }

        emptyWaitRetried = false;
        const target = candidates[0];
        const prevCount = getFollowedCount();

        try {
          target.unfollowBtn.click();
        } catch (err) {
          skippedAppIds.add(target.appId);
          consecutiveFailures++;
          if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) break;
          continue;
        }

        const removed = await waitForRowRemoval(target.appId, prevCount, target);
        if (removed) {
          _removedCount++;
          consecutiveFailures = 0;
        } else {
          skippedAppIds.add(target.appId);
          consecutiveFailures++;
        }

        renderControl();

        if (_aborted || consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          break;
        }

        await SBT_Utils.delay(STEP_DELAY_MS);
      }
    } finally {
      _isRunning = false;
      if (_aborted) {
        _statusNote = 'Stopped (' + _removedCount + ' unfollowed)';
      } else if (skippedAppIds.size > 0) {
        _statusNote = 'Unfollowed ' + _removedCount + ' (' + skippedAppIds.size + ' skipped)';
      } else if (_removedCount > 0) {
        _statusNote = 'Unfollowed ' + _removedCount;
      } else {
        _statusNote = '';
      }
      renderControl();
    }
  }

  function scheduleRender() {
    if (_debounceTimer !== null) clearTimeout(_debounceTimer);
    _debounceTimer = setTimeout(() => {
      _debounceTimer = null;
      renderControl();
    }, 150);
  }

  function init() {
    renderControl();

    const observer = new MutationObserver((mutations) => {
      const onlyOwn = mutations.every((m) => {
        const node = m.target && (m.target.nodeType === 1 ? m.target : m.target.parentElement);
        return node && (
          node.id === WRAP_ID ||
          Boolean(node.closest('#' + WRAP_ID)) ||
          (m.type === 'attributes' && (node.classList.contains('sbt-games-bar-host') || node.classList.contains('sbt-games-search-box')))
        );
      });
      if (onlyOwn) return;
      scheduleRender();
    });

    if (document.body) {
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true
      });
    }

    window.addEventListener('popstate', scheduleRender);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
