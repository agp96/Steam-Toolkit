/**
 * Steam Toolkit — Profile Groups Sorter, Pin Manager & Bulk Leaver
 *
 * Enhances own Steam Community Groups pages (/id/<user>/groups, /profiles/<id>/groups, /my/groups):
 * - Tracks newly detected groups locally in browser.storage.local since initial snapshot (DD/MM/YY date tag).
 * - Sorts non-primary groups by ID ↓, ID ↑, Pinned first, or Unpinned first.
 * - Lets users pin permanent groups (primary group is always protected) and bulk-leave all unpinned groups.
 */

(function SBT_GroupsMain() {
  'use strict';

  const el = SBT_Utils.el;
  const BAR_ID = 'sbt-groups-bar';
  const SORT_SELECT_ID = 'sbt-groups-sort';
  const STORAGE_BASE_KEY = 'sbt_groups_state';
  const SKIP_CONFIRM_KEY = 'sbt_skip_confirm_groups_leave';
  const LEGACY_PREFIX = 'sbt_groups_state_';
  const STORAGE_MAP_KEY = 'knownGroups';
  const STEP_DELAY_MS = 450;
  const RATE_LIMIT_DELAY_MS = 2500;
  const MAX_CONSECUTIVE_FAILURES = 3;
  const DEBOUNCE_MS = 140;

  let _storageKey = null;
  let _state = null;
  let _isRunning = false;
  let _isCheckingConfirm = false;
  let _aborted = false;
  let _batchAbortController = null;
  let _leftCount = 0;
  let _targetTotal = 0;
  let _statusNote = '';
  let _applyingDom = false;

  function getGroupsStorageKey() {
    if (!_storageKey) {
      _storageKey = LEGACY_PREFIX + SBT_Utils.getAccountStorageScope();
    }
    return _storageKey;
  }

  function getOwnAvatarHref() {
    return SBT_Utils.getOwnProfileIdsFromDom().ownAvatarHref;
  }

  function hasConfirmLeaveActions() {
    return Boolean(document.querySelector('#search_results .group_block a[onclick*="ConfirmLeaveGroup"]'));
  }

  function isOwnGroupsPage() {
    const groupsRoot = document.getElementById('groups_list');
    if (!groupsRoot) return false;

    const hasBlocks = Boolean(groupsRoot.querySelector('.group_block'));
    const hasLeaveLinks = hasConfirmLeaveActions();
    if (hasBlocks && !hasLeaveLinks) {
      return false;
    }

    return SBT_Utils.isOwnSteamPage(/\/groups\/?$/i, {
      fallbackMatch: hasLeaveLinks || undefined,
      defaultWhenUnknown: false
    });
  }

  function getProfileUrlFromScripts() {
    const match = SBT_Utils.getScriptTextMatch(/g_rgProfileData\s*=\s*\{[^}]*"url"\s*:\s*"([^"]+)"/);
    if (!match || !match[1]) return null;
    try {
      return match[1].replace(/\\\//g, '/');
    } catch (e) {
      return match[1];
    }
  }

  function getHomeProcessUrl() {
    const path = window.location.pathname || '';
    if (/^\/(?:id|profiles)\/[^/]+\/groups\/?$/i.test(path)) {
      return window.location.origin + path.replace(/\/groups\/?$/i, '/home_process');
    }

    const scriptProfileUrl = getProfileUrlFromScripts();
    if (scriptProfileUrl) {
      return scriptProfileUrl.replace(/\/+$/, '') + '/home_process';
    }

    const ownHref = getOwnAvatarHref();
    if (ownHref) {
      try {
        const parsed = new URL(ownHref, window.location.origin);
        return parsed.origin + parsed.pathname.replace(/\/+$/, '') + '/home_process';
      } catch (e) {
        // Fallback below
      }
    }

    return window.location.origin + '/my/home_process';
  }

  function extractGroupRowData(row, isPrimary) {
    if (!row || !row.classList || !row.classList.contains('group_block')) return null;

    let numericId = '';
    const idMatch = String(row.id || '').match(/^group_(\d+)$/);
    if (idMatch && idMatch[1]) {
      numericId = idMatch[1];
    }

    const leaveAnchor = row.querySelector('a[onclick*="ConfirmLeaveGroup"]');
    const leaveOnclick = leaveAnchor ? (leaveAnchor.getAttribute('onclick') || '') : '';
    let groupId64 = '';
    let fallbackName = '';

    if (leaveOnclick) {
      const leaveArgs = leaveOnclick.match(
        /ConfirmLeaveGroup\s*\(\s*['"]?(\d+)['"]?\s*,\s*(?:'([^'\\]*(?:\\.[^'\\]*)*)'|"([^"\\]*(?:\\.[^"\\]*)*)")(?:\s*,\s*['"]#group_(\d+)['"])?/
      );
      if (leaveArgs) {
        groupId64 = leaveArgs[1] || '';
        fallbackName = leaveArgs[2] || leaveArgs[3] || '';
        if (!numericId && leaveArgs[4]) {
          numericId = leaveArgs[4];
        }
      }
    }

    if (!groupId64) {
      const chatLink = row.querySelector('a[href*="OpenGroupChat"]');
      const chatHref = chatLink ? (chatLink.getAttribute('href') || '') : '';
      const chatMatch = chatHref.match(/OpenGroupChat\s*\(\s*['"](\d+)['"]/);
      if (chatMatch && chatMatch[1]) {
        groupId64 = chatMatch[1];
      }
    }

    if (!numericId) return null;

    const titleLink = row.querySelector('.groupTitle a.linkTitle, a.linkTitle');
    const name = ((titleLink && titleLink.textContent) || fallbackName || ('Group #' + numericId)).trim();
    const numericVal = parseInt(numericId, 10) || 0;
    const isLeft = row.dataset.sbtLeft === '1';
    const isHidden = isLeft || (row.style && row.style.display === 'none');

    return {
      row,
      numericId,
      numericVal,
      groupId64,
      name,
      isPrimary: Boolean(isPrimary),
      hasLeaveAction: Boolean(leaveAnchor && groupId64),
      isLeft,
      isHidden
    };
  }

  function collectGroups() {
    const searchResults = document.getElementById('search_results');
    if (!searchResults) return { searchResults: null, groups: [] };

    const primaryBreak = document.getElementById('primaryGroupBreak');
    const hasPrimaryBreak = Boolean(primaryBreak && primaryBreak.parentElement === searchResults);
    let passedBreak = false;
    const groups = [];

    for (const child of Array.from(searchResults.children)) {
      if (child === primaryBreak) {
        passedBreak = true;
        continue;
      }
      if (!child.classList || !child.classList.contains('group_block')) continue;

      const isPrimary = hasPrimaryBreak && !passedBreak;
      const data = extractGroupRowData(child, isPrimary);
      if (data) groups.push(data);
    }

    return { searchResults, groups };
  }

  function isGroupProtected(group, state) {
    if (!group) return false;
    if (group.isPrimary) return true;
    return Boolean(state && state.pinnedSet && state.pinnedSet.has(group.numericId));
  }

  function applySortToDom(searchResults, groups, sortMode, state) {
    if (!searchResults || groups.length === 0) return;

    const nonPrimary = groups.filter((g) => !g.isPrimary && g.row.parentElement === searchResults);
    if (nonPrimary.length <= 1) return;

    const sorted = nonPrimary.slice().sort(
      (a, b) => SBT_Utils.compareTrackedItems(a, b, sortMode, state, isGroupProtected)
    );

    let needsReorder = false;
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i].row !== nonPrimary[i].row) {
        needsReorder = true;
        break;
      }
    }
    if (!needsReorder) return;

    for (const g of sorted) {
      searchResults.appendChild(g.row);
    }
  }

  function renderRowMeta(group, state) {
    const details = group.row.querySelector('.group_block_details');
    if (!details) return;

    const entry = state && state.knownItems ? state.knownItems[group.numericId] : null;
    const isNew = !group.isPrimary && Boolean(entry && entry.isBaseline === false);
    const isPinned = isGroupProtected(group, state);

    group.row.classList.toggle('sbt-group-row-pinned', !group.isPrimary && isPinned);

    let meta = details.querySelector('.sbt-group-meta');
    const tags = [];

    if (group.isPrimary) {
      tags.push(el('span', 'sbt-group-tag sbt-group-tag-primary', 'Favorite Group'));
    } else if (isNew) {
      const seenDate = SBT_Utils.formatShortDate(entry.firstSeenAt);
      if (seenDate) {
        const dateBadge = el('span', 'sbt-group-tag sbt-group-tag-new', seenDate);
        dateBadge.title = 'First seen on ' + seenDate;
        tags.push(dateBadge);
      }
    }

    if (tags.length === 0) {
      if (meta) meta.remove();
      return;
    }

    if (!meta) {
      meta = el('div', 'sbt-group-meta');
      details.appendChild(meta);
    }
    meta.textContent = '';
    for (const tag of tags) {
      meta.appendChild(tag);
    }
  }

  function renderRowActions(group, state) {
    const actions = group.row.querySelector('.actions');
    if (!actions) return;

    const isPinned = isGroupProtected(group, state);
    SBT_Utils.renderTrackedPinButton(actions, {
      btnClass: 'sbt-group-pin-btn',
      hidden: group.isPrimary,
      prepend: true,
      isPinned,
      pinnedTitle: 'Pinned (protected from "Leave unpinned") — click to unpin',
      unpinnedTitle: 'Pin this group so "Leave unpinned" skips it',
      disabled: _isRunning,
      onToggle: async () => {
        if (_isRunning || !_state) return;
        if (_state.pinnedSet.has(group.numericId)) {
          _state.pinnedSet.delete(group.numericId);
        } else {
          _state.pinnedSet.add(group.numericId);
        }
        await SBT_Utils.saveTrackedCollectionState(getGroupsStorageKey(), _state, STORAGE_MAP_KEY);
        renderAll();
      }
    });
  }

  function hasActiveSearchFilter() {
    const searchBox = document.getElementById('search_text_box');
    return Boolean(searchBox && String(searchBox.value || '').trim());
  }

  function getLeaveTargets(groups, state) {
    return groups.filter(
      (g) => !g.isHidden && !g.isLeft && !isGroupProtected(g, state) && g.hasLeaveAction
    );
  }

  function renderToolbar(groupsRoot, groups, state) {
    const titleBar = groupsRoot.querySelector('.profile_groups.title_bar');
    if (!titleBar) return;

    let bar = document.getElementById(BAR_ID);
    if (!bar || bar.parentElement !== groupsRoot) {
      if (bar) bar.remove();
      bar = el('div', 'sbt-groups-bar');
      bar.id = BAR_ID;

      const left = el('div', 'sbt-groups-bar-left');
      const label = el('label', 'sbt-groups-label', 'Sort:');
      label.setAttribute('for', SORT_SELECT_ID);

      const select = el('select', 'sbt-groups-select');
      select.id = SORT_SELECT_ID;
      for (const optDef of SBT_Utils.TRACKED_SORT_MODES) {
        const opt = el('option', '', optDef.label);
        opt.value = optDef.value;
        select.appendChild(opt);
      }
      select.addEventListener('change', async () => {
        if (_isRunning || !_state) return;
        const nextMode = select.value;
        if (!SBT_Utils.VALID_TRACKED_SORT_MODES.has(nextMode)) return;
        _state.sortMode = nextMode;
        await SBT_Utils.saveTrackedCollectionState(getGroupsStorageKey(), _state, STORAGE_MAP_KEY);
        renderAll();
      });

      const statsSpan = el('span', 'sbt-groups-stats');
      left.appendChild(label);
      left.appendChild(select);
      left.appendChild(statsSpan);

      const right = el('div', 'sbt-groups-bar-right');
      const statusSpan = el('span', 'sbt-games-unfollow-status sbt-groups-status');
      const stopBtn = el('button', 'sbt-btn sbt-btn-secondary sbt-btn-sm sbt-groups-stop-btn', 'Stop');
      stopBtn.type = 'button';
      stopBtn.addEventListener('click', () => {
        _aborted = true;
        stopBtn.disabled = true;
        if (_batchAbortController) _batchAbortController.abort();
      });

      const resetWarnBtn = SBT_Utils.createResetWarningButton(SKIP_CONFIRM_KEY, () => {
        _statusNote = 'Warning re-enabled';
        renderAll();
      });

      const leaveBtn = el('button', 'sbt-btn sbt-btn-danger sbt-btn-sm sbt-groups-leave-btn');
      leaveBtn.type = 'button';
      leaveBtn.addEventListener('click', async () => {
        if (_isRunning || _isCheckingConfirm || !_state) return;
        _statusNote = '';
        const latest = collectGroups();
        const targets = getLeaveTargets(latest.groups, _state);
        if (targets.length === 0) return;

        _isCheckingConfirm = true;
        let skipConfirm = false;
        try {
          skipConfirm = await SBT_Utils.shouldSkipConfirm(SKIP_CONFIRM_KEY);
        } finally {
          _isCheckingConfirm = false;
        }
        if (_isRunning || !_state) return;

        const latestAfter = collectGroups();
        const latestTargets = getLeaveTargets(latestAfter.groups, _state);
        if (latestTargets.length === 0) return;
        if (skipConfirm) {
          runLeaveUnpinned(latestTargets);
          return;
        }

        const pinnedCount = latestAfter.groups.filter(
          (g) => !g.isLeft && !g.isPrimary && _state.pinnedSet.has(g.numericId)
        ).length;

        const warnings = [];
        if (pinnedCount === 0) {
          warnings.push('Tip: No groups are pinned yet. Click "Pin" on permanent groups you want to keep before confirming.');
        }
        if (hasActiveSearchFilter()) {
          warnings.push('A search filter is active: only the ' + latestTargets.length + ' visible matching unpinned group(s) will be left.');
        }

        SBT_Utils.showTrackedConfirmModal({
          title: 'Leave Unpinned Steam Groups',
          summaryText:
            'Are you sure you want to leave ' + latestTargets.length + ' unpinned group(s)? ' +
            'Your primary group and ' + pinnedCount + ' pinned group(s) will be kept.',
          warnings,
          items: latestTargets.map((t) => t.name + ' (#' + t.numericId + ')'),
          confirmLabel: 'Leave ' + latestTargets.length + ' Group(s)',
          skipStorageKey: SKIP_CONFIRM_KEY,
          onConfirm: () => {
            SBT_Utils.refreshResetWarningButton(resetWarnBtn, SKIP_CONFIRM_KEY);
            runLeaveUnpinned(latestTargets);
          }
        });
      });

      right.appendChild(statusSpan);
      right.appendChild(resetWarnBtn);
      right.appendChild(stopBtn);
      right.appendChild(leaveBtn);

      bar.appendChild(left);
      bar.appendChild(right);

      if (titleBar.nextSibling) {
        groupsRoot.insertBefore(bar, titleBar.nextSibling);
      } else {
        groupsRoot.appendChild(bar);
      }
    }

    const selectEl = bar.querySelector('#' + SORT_SELECT_ID);
    const statsEl = bar.querySelector('.sbt-groups-stats');
    const resetWarnBtn = bar.querySelector('.sbt-reset-warn-btn');
    const leaveBtn = bar.querySelector('.sbt-groups-leave-btn');
    const stopBtn = bar.querySelector('.sbt-groups-stop-btn');
    const statusEl = bar.querySelector('.sbt-groups-status');

    if (selectEl && state) {
      selectEl.value = state.sortMode;
      selectEl.disabled = _isRunning;
    }

    const activeAll = groups.filter((g) => !g.isLeft && (!g.isHidden || hasActiveSearchFilter()));
    const visibleActive = groups.filter((g) => !g.isLeft && !g.isHidden);
    const pinnedCount = visibleActive.filter((g) => isGroupProtected(g, state)).length;
    const targets = getLeaveTargets(groups, state);

    let statsText = visibleActive.length + ' groups \u00B7 ' + pinnedCount + ' protected \u00B7 ' + targets.length + ' unpinned';
    if (hasActiveSearchFilter() && activeAll.length > visibleActive.length) {
      statsText += ' (filtered)';
    }
    statsEl.textContent = statsText;

    if (_isRunning) {
      leaveBtn.textContent = 'Leaving ' + _leftCount + '/' + _targetTotal + '...';
      leaveBtn.disabled = true;
      stopBtn.style.display = 'inline-flex';
      stopBtn.disabled = _aborted;
      if (resetWarnBtn) resetWarnBtn.style.display = 'none';
      statusEl.textContent = '';
    } else {
      leaveBtn.textContent = 'Leave unpinned (' + targets.length + ')';
      leaveBtn.disabled = targets.length === 0;
      stopBtn.style.display = 'none';
      stopBtn.disabled = false;
      if (resetWarnBtn) SBT_Utils.refreshResetWarningButton(resetWarnBtn, SKIP_CONFIRM_KEY);
      statusEl.textContent = _statusNote;
    }
  }

  function updateEmptyNoticeVisibility(searchResults) {
    if (!searchResults) return;
    const emptyEl = document.getElementById('search_results_empty');
    if (!emptyEl) return;

    const anyVisible = Array.from(searchResults.querySelectorAll('.group_block')).some(
      (row) => row.dataset.sbtLeft !== '1' && row.style.display !== 'none'
    );
    emptyEl.style.display = anyVisible ? 'none' : '';
  }

  function checkLeaveResponseHtml(html, group) {
    if (!html) return { ok: true };
    if (/login_btn_signin|g_strRedirectURL|OpenID/i.test(html) && !/id=["']groups_list["']/i.test(html)) {
      return { ok: false, reason: 'Session expired' };
    }
    if (/id=["']groups_list["']|id=["']search_results["']/i.test(html)) {
      const idMarker = 'id="group_' + group.numericId + '"';
      const idMarkerSingle = "id='group_" + group.numericId + "'";
      if (html.includes(idMarker) || html.includes(idMarkerSingle)) {
        return { ok: false, reason: 'Steam kept membership active' };
      }
    }
    return { ok: true };
  }

  async function leaveSingleGroup(group, sessionId, homeProcessUrl, signal) {
    if (!group || !group.groupId64 || !sessionId) {
      return { ok: false, reason: 'Missing sessionID or groupId' };
    }

    const params = new URLSearchParams();
    params.append('sessionID', sessionId);
    params.append('action', 'leaveGroup');
    params.append('groupId', group.groupId64);

    return SBT_Utils.postFormWithRateLimitRetry(
      homeProcessUrl,
      params.toString(),
      (trimmed) => {
        if (trimmed.startsWith('{')) {
          try {
            const parsed = JSON.parse(trimmed);
            if (parsed && (parsed.success === false || parsed.success === 0 || parsed.error)) {
              return { ok: false, reason: parsed.error || 'Request rejected' };
            }
            return { ok: true };
          } catch (e) {
            // Fall through to HTML check
          }
        }
        return checkLeaveResponseHtml(trimmed, group);
      },
      { rateLimitDelayMs: RATE_LIMIT_DELAY_MS, isAbortedFn: () => _aborted, signal }
    );
  }

  async function runLeaveUnpinned(targets) {
    if (_isRunning || !targets || targets.length === 0) return;

    const sessionId = SBT_Utils.parseSteamSessionId();
    if (!sessionId) {
      _statusNote = 'Missing Steam sessionID (reload page)';
      await renderAll();
      return;
    }

    const homeProcessUrl = getHomeProcessUrl();
    _isRunning = true;
    _aborted = false;
    _batchAbortController = new AbortController();
    const signal = _batchAbortController.signal;
    _leftCount = 0;
    _targetTotal = targets.length;
    _statusNote = '';
    await renderAll();

    let failedCount = 0;
    let lastError = '';

    try {
      const outcome = await SBT_Utils.runTrackedBatchLoop(
        targets,
        (target) => leaveSingleGroup(target, sessionId, homeProcessUrl, signal),
        {
          stepDelayMs: STEP_DELAY_MS,
          maxConsecutiveFailures: MAX_CONSECUTIVE_FAILURES,
          isAbortedFn: () => _aborted,
          signal,
          shouldSkipItemFn: (target) => target.row.dataset.sbtLeft === '1',
          onItemOutcome: (target, res) => {
            if (res && res.ok) {
              _leftCount++;
              _applyingDom = true;
              try {
                target.row.dataset.sbtLeft = '1';
                target.row.style.display = 'none';
                target.isLeft = true;
                target.isHidden = true;
                updateEmptyNoticeVisibility(document.getElementById('search_results'));
              } finally {
                _applyingDom = false;
              }
              if (_state && _state.knownItems && _state.knownItems[target.numericId]) {
                delete _state.knownItems[target.numericId];
              }
            }
          },
          onStepTick: () => {
            const groupsRoot = document.getElementById('groups_list');
            if (groupsRoot) {
              _applyingDom = true;
              try {
                renderToolbar(groupsRoot, collectGroups().groups, _state);
              } finally {
                _applyingDom = false;
              }
            }
          }
        }
      );
      failedCount = outcome.failed;
      lastError = outcome.lastError;
    } finally {
      _batchAbortController = null;
      if (_state) {
        await SBT_Utils.saveTrackedCollectionState(getGroupsStorageKey(), _state, STORAGE_MAP_KEY);
      }
      _isRunning = false;
      if (_aborted) {
        _statusNote = 'Stopped (' + _leftCount + ' left)';
      } else if (failedCount > 0) {
        _statusNote = 'Left ' + _leftCount + ' (' + failedCount + ' failed' + (lastError ? ': ' + lastError : '') + ')';
      } else if (_leftCount > 0) {
        _statusNote = 'Left ' + _leftCount + ' group(s)';
      }
      await renderAll();
    }
  }

  const scheduler = SBT_Utils.createRenderScheduler(
    async () => {
      if (!isOwnGroupsPage()) return;

      const groupsRoot = document.getElementById('groups_list');
      const { searchResults, groups } = collectGroups();
      if (!groupsRoot || !searchResults) return;

      const storageKey = getGroupsStorageKey();
      if (!_state) {
        const candidates = SBT_Utils.getTrackedAccountCandidateKeys(STORAGE_BASE_KEY, LEGACY_PREFIX);
        _state = await SBT_Utils.loadTrackedCollectionState(
          storageKey,
          STORAGE_MAP_KEY,
          LEGACY_PREFIX,
          candidates,
          STORAGE_BASE_KEY
        );
      }

      const activeGroups = groups.filter((g) => !g.isLeft);
      const emptyEl = document.getElementById('search_results_empty');
      const isExplicitlyEmpty = Boolean(emptyEl && emptyEl.style && emptyEl.style.display !== 'none');
      const canPrune = !hasActiveSearchFilter() && (activeGroups.length > 0 || isExplicitlyEmpty);

      await SBT_Utils.syncTrackedCollectionState(
        storageKey,
        _state,
        activeGroups.map((g) => g.numericId),
        { allowPrune: canPrune, prunePinned: canPrune, mapKey: STORAGE_MAP_KEY }
      );

      _applyingDom = true;
      try {
        applySortToDom(searchResults, groups, _state.sortMode, _state);
        for (const group of groups) {
          if (group.isLeft) continue;
          renderRowMeta(group, _state);
          renderRowActions(group, _state);
        }
        renderToolbar(groupsRoot, groups, _state);
      } finally {
        _applyingDom = false;
      }
    },
    () => _applyingDom || _isRunning,
    DEBOUNCE_MS
  );

  function renderAll() {
    return scheduler.run();
  }

  function scheduleRender() {
    scheduler.schedule();
  }

  function init() {
    if (!isOwnGroupsPage()) return;
    renderAll();

    const searchBox = document.getElementById('search_text_box');
    if (searchBox) {
      searchBox.addEventListener('input', scheduleRender);
      searchBox.addEventListener('keyup', scheduleRender);
    }

    const searchResults = document.getElementById('search_results');
    if (searchResults && typeof MutationObserver !== 'undefined') {
      const observer = new MutationObserver(() => {
        if (_applyingDom) return;
        scheduleRender();
      });
      observer.observe(searchResults, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['style', 'class']
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
