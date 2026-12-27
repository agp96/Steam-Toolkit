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
  const STORAGE_KEY = 'sbt_groups_state';
  const SKIP_CONFIRM_KEY = 'sbt_skip_confirm_groups_leave';
  const LEGACY_PREFIX = 'sbt_groups_state_';
  const STORAGE_MAP_KEY = 'knownGroups';
  const STEP_DELAY_MS = 450;
  const RATE_LIMIT_DELAY_MS = 2500;
  const MAX_CONSECUTIVE_FAILURES = 3;
  const DEBOUNCE_MS = 140;

  let _state = null;
  let _isRunning = false;
  let _isCheckingConfirm = false;
  let _aborted = false;
  let _leftCount = 0;
  let _targetTotal = 0;
  let _statusNote = '';
  let _applyingDom = false;
  let _isRendering = false;
  let _pendingRender = false;
  let _debounceTimer = null;

  function isSupportedGroupsPage() {
    return /\/groups\/?$/i.test(window.location.pathname || '');
  }

  function getLoggedInSteamId() {
    const match = SBT_Utils.getScriptTextMatch(/\bg_steamID\s*=\s*(['"]?)(\d+)\1/);
    return match && match[2] && match[2] !== '0' ? match[2] : null;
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

  function getOwnAvatarHref() {
    const link = document.querySelector(
      '#global_actions a.user_avatar[href], #account_dropdown a[href*="/id/"], #account_dropdown a[href*="/profiles/"]'
    );
    return link ? (link.getAttribute('href') || link.href || '') : '';
  }

  function hasConfirmLeaveActions() {
    return Boolean(document.querySelector('#search_results .group_block a[onclick*="ConfirmLeaveGroup"]'));
  }

  function isOwnGroupsPage() {
    if (!isSupportedGroupsPage()) return false;

    const path = window.location.pathname || '';
    const groupsRoot = document.getElementById('groups_list');
    if (!groupsRoot) return false;

    const hasBlocks = Boolean(groupsRoot.querySelector('.group_block'));
    const hasLeaveLinks = hasConfirmLeaveActions();
    if (hasBlocks && !hasLeaveLinks) {
      return false;
    }

    if (/^\/my\//i.test(path)) {
      return Boolean(SBT_Utils.parseSteamSessionId() || hasLeaveLinks || getOwnAvatarHref());
    }

    if (hasLeaveLinks) return true;

    const profileMatch = path.match(/^\/profiles\/(\d+)\/groups/i);
    const loggedId = getLoggedInSteamId();
    if (profileMatch && loggedId) {
      return profileMatch[1] === loggedId;
    }

    const vanityMatch = path.match(/^\/id\/([^/?#]+)\/groups/i);
    if (vanityMatch) {
      const ownHref = getOwnAvatarHref();
      const ownVanity = ownHref.match(/\/id\/([^/?#]+)/i);
      if (ownVanity) {
        return ownVanity[1].toLowerCase() === vanityMatch[1].toLowerCase();
      }
    }

    return false;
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
        /ConfirmLeaveGroup\s*\(\s*['"]?(\d+)['"]?\s*,\s*(['"])((?:\\.|[^\\])*?)\2(?:\s*,\s*['"]#group_(\d+)['"])?/
      );
      if (leaveArgs) {
        groupId64 = leaveArgs[1] || '';
        fallbackName = leaveArgs[3] || '';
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
    if (!searchResults) return { searchResults: null, primaryBreak: null, groups: [] };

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

    return { searchResults, primaryBreak: hasPrimaryBreak ? primaryBreak : null, groups };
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

    let pinBtn = actions.querySelector('.sbt-group-pin-btn');
    if (group.isPrimary) {
      if (pinBtn) pinBtn.remove();
      return;
    }

    const isPinned = isGroupProtected(group, state);
    if (!pinBtn) {
      pinBtn = el('button', 'sbt-btn sbt-btn-sm sbt-group-pin-btn');
      pinBtn.type = 'button';
      pinBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (_isRunning || !_state) return;

        if (_state.pinnedSet.has(group.numericId)) {
          _state.pinnedSet.delete(group.numericId);
        } else {
          _state.pinnedSet.add(group.numericId);
        }
        await SBT_Utils.saveTrackedCollectionState(STORAGE_KEY, _state, STORAGE_MAP_KEY);
        renderAll();
      });
      actions.insertBefore(pinBtn, actions.firstChild);
    }

    pinBtn.textContent = isPinned ? 'Pinned' : 'Pin';
    pinBtn.setAttribute('aria-pressed', isPinned ? 'true' : 'false');
    pinBtn.title = isPinned
      ? 'Pinned (protected from "Leave unpinned") — click to unpin'
      : 'Pin this group so "Leave unpinned" skips it';
    pinBtn.classList.toggle('sbt-group-pin-active', isPinned);
    pinBtn.disabled = _isRunning;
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
        await SBT_Utils.saveTrackedCollectionState(STORAGE_KEY, _state, STORAGE_MAP_KEY);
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
          onConfirm: () => runLeaveUnpinned(latestTargets)
        });
      });

      right.appendChild(statusSpan);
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
      statusEl.textContent = '';
    } else {
      leaveBtn.textContent = 'Leave unpinned (' + targets.length + ')';
      leaveBtn.disabled = targets.length === 0;
      stopBtn.style.display = 'none';
      stopBtn.disabled = false;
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

  async function leaveSingleGroup(group, sessionId, homeProcessUrl) {
    if (!group || !group.groupId64 || !sessionId) {
      return { ok: false, reason: 'Missing sessionID or groupId' };
    }

    const params = new URLSearchParams();
    params.append('sessionID', sessionId);
    params.append('action', 'leaveGroup');
    params.append('groupId', group.groupId64);

    for (let attempt = 0; attempt < 2; attempt++) {
      let res;
      try {
        res = await fetch(homeProcessUrl, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'X-Requested-With': 'XMLHttpRequest'
          },
          body: params.toString()
        });
      } catch (err) {
        return { ok: false, reason: 'Network error' };
      }

      if (res.status === 429) {
        if (attempt === 0 && !_aborted) {
          await SBT_Utils.delay(RATE_LIMIT_DELAY_MS);
          continue;
        }
        return { ok: false, reason: 'Rate limited (429)' };
      }

      if (!res.ok) {
        return { ok: false, reason: 'HTTP ' + res.status };
      }

      let bodyText = '';
      try {
        bodyText = await res.text();
      } catch (e) {
        return { ok: true };
      }

      const trimmed = bodyText.trim();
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
    }

    return { ok: false, reason: 'Rate limited' };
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
    _leftCount = 0;
    _targetTotal = targets.length;
    _statusNote = '';
    await renderAll();

    let failedCount = 0;
    let consecutiveFailures = 0;
    let lastError = '';

    try {
      for (let i = 0; i < targets.length; i++) {
        if (_aborted) break;

        const target = targets[i];
        if (!target || target.row.dataset.sbtLeft === '1') continue;

        const res = await leaveSingleGroup(target, sessionId, homeProcessUrl);
        if (res.ok) {
          _leftCount++;
          consecutiveFailures = 0;
          _applyingDom = true;
          try {
            target.row.dataset.sbtLeft = '1';
            target.row.style.display = 'none';
            target.isLeft = true;
            target.isHidden = true;
            const searchResults = document.getElementById('search_results');
            updateEmptyNoticeVisibility(searchResults);
          } finally {
            _applyingDom = false;
          }

          if (_state && _state.knownItems && _state.knownItems[target.numericId]) {
            delete _state.knownItems[target.numericId];
          }
        } else {
          failedCount++;
          consecutiveFailures++;
          lastError = res.reason || 'Failed';
          if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
            break;
          }
        }

        const groupsRoot = document.getElementById('groups_list');
        if (groupsRoot) {
          _applyingDom = true;
          try {
            renderToolbar(groupsRoot, collectGroups().groups, _state);
          } finally {
            _applyingDom = false;
          }
        }

        if (!_aborted && i < targets.length - 1) {
          await SBT_Utils.delay(STEP_DELAY_MS);
        }
      }
    } finally {
      if (_state) {
        await SBT_Utils.saveTrackedCollectionState(STORAGE_KEY, _state, STORAGE_MAP_KEY);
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

  async function renderAll() {
    if (_isRendering) {
      _pendingRender = true;
      return;
    }
    _isRendering = true;
    try {
      do {
        _pendingRender = false;
        if (!isOwnGroupsPage()) return;

        const groupsRoot = document.getElementById('groups_list');
        const { searchResults, groups } = collectGroups();
        if (!groupsRoot || !searchResults) return;

        if (!_state) {
          _state = await SBT_Utils.loadTrackedCollectionState(STORAGE_KEY, STORAGE_MAP_KEY, LEGACY_PREFIX);
        }

        await SBT_Utils.syncTrackedCollectionState(
          STORAGE_KEY,
          _state,
          groups.filter((g) => !g.isLeft).map((g) => g.numericId),
          { allowPrune: true, mapKey: STORAGE_MAP_KEY }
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
      } while (_pendingRender);
    } finally {
      _isRendering = false;
    }
  }

  function scheduleRender() {
    if (_applyingDom) return;
    if (_debounceTimer !== null) clearTimeout(_debounceTimer);
    _debounceTimer = setTimeout(() => {
      _debounceTimer = null;
      if (!_isRunning) {
        renderAll();
      }
    }, DEBOUNCE_MS);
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
