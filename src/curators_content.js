/**
 * Steam Toolkit — Followed Steam Curators Sorter, Pin Manager & Bulk Unfollower
 *
 * Enhances the Steam Store Followed Curators page (store.steampowered.com/curators/mycurators*):
 * - Fetches /dynamicstore/userdata/ once per visit to snapshot all followed curator IDs locally
 *   (preventing false "New" badges when Steam lazy-loads further batches on scroll).
 * - Sorts loaded curators globally across carousel chunks by ID ↓, ID ↑, Pinned first, or Unpinned first.
 * - Lets users pin permanent curators, load all lazy-loaded curators on scroll, and unfollow unpinned curators
 *   sequentially via POST /curators/ajaxfollow.
 */

(function SBT_CuratorsMain() {
  'use strict';

  const el = SBT_Utils.el;
  const BAR_ID = 'sbt-curators-bar';
  const SORT_SELECT_ID = 'sbt-curators-sort';
  const STORAGE_BASE_KEY = 'sbt_curators_state';
  const SKIP_CONFIRM_KEY = 'sbt_skip_confirm_curators_unfollow';
  const LEGACY_PREFIX = 'sbt_curators_state_';
  const STORAGE_MAP_KEY = 'knownCurators';
  const STEP_DELAY_MS = 450;
  const RATE_LIMIT_DELAY_MS = 2500;
  const LOAD_SCROLL_STEP_MS = 500;
  const LOAD_IDLE_LIMIT = 4;
  const LOAD_MAX_STEPS = 40;
  const MAX_CONSECUTIVE_FAILURES = 3;
  const DEBOUNCE_MS = 160;

  let _storageKey = null;
  let _state = null;
  let _userdata = null;
  let _initialBaselineSession = false;
  let _unfollowedThisSession = new Set();
  let _isRunning = false;
  let _isCheckingConfirm = false;
  let _runningMode = ''; // 'unfollow' | 'load'
  let _aborted = false;
  let _batchAbortController = null;
  let _unfollowedCount = 0;
  let _targetTotal = 0;
  let _statusNote = '';
  let _applyingDom = false;

  function getCuratorsStorageKey() {
    if (!_storageKey) {
      _storageKey = LEGACY_PREFIX + SBT_Utils.getAccountStorageScope();
    }
    return _storageKey;
  }

  function isFollowedCuratorsPage() {
    const path = window.location.pathname || '';
    const hasContainer = Boolean(
      document.getElementById('CuratorsRows') || document.getElementById('CuratorsTable')
    );
    if (!hasContainer) return false;

    if (/\/curators\/mycurators\/?$/i.test(path)) return true;

    const filterInput = document.querySelector('#FilterForm input[name="filter"]');
    if (filterInput && String(filterInput.value || '').toLowerCase() === 'mycurators') {
      return true;
    }

    const selectedTab = document.querySelector('.navigation_bar a.selected[href*="mycurators"]');
    return Boolean(selectedTab);
  }

  function hasLoggedInContext() {
    if (SBT_Utils.parseSteamSessionId()) return true;
    if (document.querySelector('#CuratorsRows .curator_page.followed')) return true;
    const accountMatch = SBT_Utils.getScriptTextMatch(/\bg_AccountID\s*=\s*(\d+)\b/);
    if (accountMatch && Number(accountMatch[1]) > 0) return true;
    return Boolean(document.querySelector('#global_actions a.user_avatar[href], #account_dropdown a[href*="/profiles/"], #account_dropdown a[href*="/id/"]'));
  }

  function parseUserdataCuratorsPayload(data) {
    const ids = new Set();
    if (!data || !Object.prototype.hasOwnProperty.call(data, 'rgCurators')) {
      return { loaded: false, ids };
    }

    const raw = data.rgCurators;
    if (Array.isArray(raw)) {
      for (const item of raw) {
        const id = item && typeof item === 'object' ? (item.clanid || item.clanId || item.id) : item;
        if (id && /^\d+$/.test(String(id))) {
          ids.add(String(id));
        }
      }
      return { loaded: true, ids };
    }

    if (raw && typeof raw === 'object') {
      for (const key of Object.keys(raw)) {
        const val = raw[key];
        const id = (val && typeof val === 'object' && (val.clanid || val.clanId)) || key;
        if (id && /^\d+$/.test(String(id))) {
          ids.add(String(id));
        }
      }
      return { loaded: true, ids };
    }

    return { loaded: false, ids };
  }

  async function ensureUserdataCurators() {
    if (_userdata !== null) return _userdata;

    try {
      const url = window.location.origin + '/dynamicstore/userdata/';
      const res = await fetch(url, {
        method: 'GET',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' }
      });
      if (!res.ok) {
        _userdata = { loaded: false, ids: new Set() };
        return _userdata;
      }
      const data = await res.json();
      _userdata = parseUserdataCuratorsPayload(data);
    } catch (e) {
      _userdata = { loaded: false, ids: new Set() };
    }
    return _userdata;
  }

  function extractCuratorCardData(card) {
    if (!card || !card.classList || !card.classList.contains('curator_page')) return null;

    let clanId = '';
    const avatarLink = card.querySelector('.profile a.profile_avatar[href], a.profile_avatar[href], a[href*="/curator/"]');
    if (avatarLink) {
      const href = avatarLink.getAttribute('href') || avatarLink.href || '';
      const match = href.match(/\/curator\/(\d+)(?:-|\/|\?|$)/i);
      if (match && match[1]) clanId = match[1];
    }

    if (!clanId) {
      const capsule = card.querySelector('[curator_clanid]');
      const attrId = capsule ? capsule.getAttribute('curator_clanid') : '';
      if (attrId && /^\d+$/.test(attrId)) clanId = attrId;
    }

    if (!clanId) return null;

    const nameSpan = card.querySelector('.profile .info .name span, .info .name span');
    const nameContainer = card.querySelector('.profile .info .name, .info .name');
    const name = (
      (nameSpan && nameSpan.textContent) ||
      (nameContainer && nameContainer.textContent) ||
      ('Curator #' + clanId)
    ).trim();

    const followingBtn = card.querySelector('.following_button');
    const followBtn = card.querySelector('.follow_button');
    const nativeUnfollowed = Boolean(
      followingBtn &&
      followingBtn.style &&
      followingBtn.style.display === 'none' &&
      !card.classList.contains('followed')
    );

    const isUnfollowed = card.dataset.sbtUnfollowed === '1' || _unfollowedThisSession.has(clanId) || nativeUnfollowed;
    const isHidden = isUnfollowed || Boolean(card.style && card.style.display === 'none');

    if (nativeUnfollowed && !_unfollowedThisSession.has(clanId)) {
      _unfollowedThisSession.add(clanId);
      if (_state && _state.knownItems && _state.knownItems[clanId]) {
        delete _state.knownItems[clanId];
      }
    }

    return {
      card,
      numericId: clanId,
      numericVal: parseInt(clanId, 10) || 0,
      clanId,
      name,
      followingBtn,
      followBtn,
      isUnfollowed,
      isHidden
    };
  }

  function collectCurators() {
    const rowsRoot = document.getElementById('CuratorsRows');
    if (!rowsRoot) return { rowsRoot: null, slots: [], curators: [] };

    const slots = Array.from(rowsRoot.querySelectorAll('.carousel_items'));
    const curators = [];
    const seenIds = new Set();

    const cards = Array.from(rowsRoot.querySelectorAll('.curator_page'));
    for (const card of cards) {
      const data = extractCuratorCardData(card);
      if (!data || seenIds.has(data.clanId)) continue;
      seenIds.add(data.clanId);
      curators.push(data);
    }

    return { rowsRoot, slots, curators };
  }

  function isCuratorProtected(curator, state) {
    return Boolean(curator && state && state.pinnedSet && state.pinnedSet.has(curator.numericId));
  }

  function updateCapsuleVisibility(rowsRoot) {
    if (!rowsRoot) return;
    const capsules = Array.from(rowsRoot.querySelectorAll('.curator_recommendation_capsule'));
    for (const cap of capsules) {
      const cards = Array.from(cap.querySelectorAll('.curator_page'));
      if (cards.length === 0) continue;
      const anyVisible = cards.some(
        (c) => c.dataset.sbtUnfollowed !== '1' && !(c.style && c.style.display === 'none')
      );
      cap.style.display = anyVisible ? '' : 'none';
    }

    const noResults = document.getElementById('Curators_no_results');
    if (noResults) {
      const anyCardVisible = Array.from(rowsRoot.querySelectorAll('.curator_page')).some(
        (c) => c.dataset.sbtUnfollowed !== '1' && !(c.style && c.style.display === 'none')
      );
      noResults.style.display = anyCardVisible ? 'none' : '';
    }
  }

  function applySortToDom(rowsRoot, slots, curators, sortMode, state) {
    if (!rowsRoot || slots.length === 0 || curators.length <= 1) return;

    const slotSet = new Set(slots);
    const inSlot = curators.filter((c) => c.card.parentElement && slotSet.has(c.card.parentElement));
    if (inSlot.length <= 1) return;

    const validCardSet = new Set(inSlot.map((c) => c.card));
    const currentOrder = [];
    const slotCaps = [];
    for (const slot of slots) {
      const direct = Array.from(slot.children).filter(
        (ch) => ch.classList && ch.classList.contains('curator_page') && validCardSet.has(ch)
      );
      slotCaps.push(direct.length);
      for (const node of direct) currentOrder.push(node);
    }

    const sorted = inSlot.slice().sort(
      (a, b) => SBT_Utils.compareTrackedItems(a, b, sortMode, state, isCuratorProtected)
    );

    if (sorted.length !== currentOrder.length) return;

    let needsReorder = false;
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i].card !== currentOrder[i]) {
        needsReorder = true;
        break;
      }
    }
    if (!needsReorder) return;

    let cursor = 0;
    for (let s = 0; s < slots.length; s++) {
      const cap = s === slots.length - 1 ? (sorted.length - cursor) : slotCaps[s];
      for (let k = 0; k < cap && cursor < sorted.length; k++) {
        slots[s].appendChild(sorted[cursor++].card);
      }
    }
  }

  function renderCardMeta(curator, state) {
    const info = curator.card.querySelector('.profile .info, .info');
    if (!info) return;

    const entry = state && state.knownItems ? state.knownItems[curator.numericId] : null;
    const isNew = Boolean(entry && entry.isBaseline === false);
    const isPinned = isCuratorProtected(curator, state);

    curator.card.classList.toggle('sbt-curator-row-pinned', isPinned);

    let meta = info.querySelector('.sbt-curator-meta');
    const seenDate = isNew ? SBT_Utils.formatShortDate(entry.firstSeenAt) : '';
    if (!seenDate) {
      if (meta) meta.remove();
      return;
    }

    if (!meta) {
      meta = el('div', 'sbt-group-meta sbt-curator-meta');
      const actions = info.querySelector('.actions');
      if (actions) {
        info.insertBefore(meta, actions);
      } else {
        info.appendChild(meta);
      }
    }
    meta.textContent = '';

    const dateBadge = el('span', 'sbt-group-tag sbt-group-tag-new', seenDate);
    dateBadge.title = 'First seen on ' + seenDate;
    meta.appendChild(dateBadge);
  }

  function renderCardPinButton(curator, state) {
    const actions = curator.card.querySelector('.profile .actions, .actions');
    if (!actions) return;

    const isPinned = isCuratorProtected(curator, state);
    const followersDiv = actions.querySelector('.followers');
    SBT_Utils.renderTrackedPinButton(actions, {
      btnClass: 'sbt-curator-pin-btn',
      insertBeforeEl: followersDiv,
      isPinned,
      pinnedTitle: 'Pinned (protected from "Unfollow unpinned") — click to unpin',
      unpinnedTitle: 'Pin this curator so "Unfollow unpinned" skips it',
      disabled: _isRunning,
      onToggle: async () => {
        if (_isRunning || !_state) return;
        if (_state.pinnedSet.has(curator.numericId)) {
          _state.pinnedSet.delete(curator.numericId);
        } else {
          _state.pinnedSet.add(curator.numericId);
        }
        await SBT_Utils.saveTrackedCollectionState(getCuratorsStorageKey(), _state, STORAGE_MAP_KEY);
        renderAll();
      }
    });
  }

  function hasActiveSearchFilter() {
    const urlKw = new URLSearchParams(window.location.search || '').get('keywords');
    if (urlKw && urlKw.trim()) return true;

    const input = document.getElementById('keywords');
    if (!input) return false;
    const val = String(input.value || '').trim();
    if (!val) return false;
    if (input.classList && input.classList.contains('defaultText') && /^(?:buscar|search)/i.test(val)) {
      return false;
    }
    return true;
  }

  function getUnfollowTargets(curators, state) {
    return curators.filter(
      (c) => !c.isHidden && !c.isUnfollowed && !isCuratorProtected(c, state)
    );
  }

  function getActiveUserdataTotal(curators) {
    if (!_userdata || !_userdata.loaded) return null;
    let total = 0;
    for (const id of _userdata.ids) {
      if (!_unfollowedThisSession.has(id)) total++;
    }
    for (const c of curators) {
      if (!c.isUnfollowed && !_userdata.ids.has(c.clanId)) total++;
    }
    return total;
  }

  function findBarAnchor() {
    const table = document.getElementById('CuratorsTable');
    const rows = document.getElementById('CuratorsRows');
    if (table && rows && rows.parentElement === table) {
      return { parent: table, insertBeforeNode: rows };
    }
    const nav = document.querySelector('.navigation_bar');
    if (nav && nav.parentElement) {
      return { parent: nav.parentElement, insertBeforeNode: nav.nextSibling };
    }
    if (table) {
      return { parent: table, insertBeforeNode: table.firstChild };
    }
    return null;
  }

  function renderToolbar(curators, state) {
    const anchor = findBarAnchor();
    if (!anchor) return;

    let bar = document.getElementById(BAR_ID);
    if (!bar || bar.parentElement !== anchor.parent) {
      if (bar) bar.remove();
      bar = el('div', 'sbt-groups-bar sbt-curators-bar');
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
        await SBT_Utils.saveTrackedCollectionState(getCuratorsStorageKey(), _state, STORAGE_MAP_KEY);
        renderAll();
      });

      const statsSpan = el('span', 'sbt-groups-stats sbt-curators-stats');
      left.appendChild(label);
      left.appendChild(select);
      left.appendChild(statsSpan);

      const right = el('div', 'sbt-groups-bar-right');
      const statusSpan = el('span', 'sbt-games-unfollow-status sbt-curators-status');

      const loadBtn = el('button', 'sbt-btn sbt-btn-secondary sbt-btn-sm sbt-curators-load-btn', 'Load all');
      loadBtn.type = 'button';
      loadBtn.addEventListener('click', () => {
        if (_isRunning) return;
        _statusNote = '';
        runLoadAllCurators();
      });

      const stopBtn = el('button', 'sbt-btn sbt-btn-secondary sbt-btn-sm sbt-curators-stop-btn', 'Stop');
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

      const unfollowBtn = el('button', 'sbt-btn sbt-btn-danger sbt-btn-sm sbt-curators-leave-btn');
      unfollowBtn.type = 'button';
      unfollowBtn.addEventListener('click', async () => {
        if (_isRunning || _isCheckingConfirm || !_state) return;
        _statusNote = '';
        const latest = collectCurators();
        const targets = getUnfollowTargets(latest.curators, _state);
        if (targets.length === 0) return;

        _isCheckingConfirm = true;
        let skipConfirm = false;
        try {
          skipConfirm = await SBT_Utils.shouldSkipConfirm(SKIP_CONFIRM_KEY);
        } finally {
          _isCheckingConfirm = false;
        }
        if (_isRunning || !_state) return;

        const latestAfter = collectCurators();
        const latestTargets = getUnfollowTargets(latestAfter.curators, _state);
        if (latestTargets.length === 0) return;
        if (skipConfirm) {
          runUnfollowUnpinned(latestTargets);
          return;
        }

        const activeLoaded = latestAfter.curators.filter((c) => !c.isUnfollowed && !c.isHidden);
        const pinnedCount = activeLoaded.filter((c) => isCuratorProtected(c, _state)).length;
        const totalFollowed = getActiveUserdataTotal(latestAfter.curators);
        const unloadedCount = totalFollowed !== null && totalFollowed > activeLoaded.length
          ? (totalFollowed - activeLoaded.length)
          : 0;

        const warnings = [];
        if (pinnedCount === 0) {
          warnings.push('Tip: No loaded curators are pinned yet. Click "Pin" on permanent curators you want to keep before confirming.');
        }
        if (unloadedCount > 0) {
          warnings.push(
            unloadedCount + ' more followed curator(s) are not loaded in the page yet and will NOT be touched. ' +
            'Use "Load all" first if you want to review or unfollow them too.'
          );
        }
        if (hasActiveSearchFilter()) {
          warnings.push('A search filter is active: only the ' + latestTargets.length + ' visible matching unpinned curator(s) will be unfollowed.');
        }

        SBT_Utils.showTrackedConfirmModal({
          title: 'Unfollow Unpinned Steam Curators',
          summaryText:
            'Are you sure you want to unfollow ' + latestTargets.length + ' loaded unpinned curator(s)? ' +
            pinnedCount + ' pinned curator(s) will be kept.',
          warnings,
          items: latestTargets.map((t) => t.name + ' (#' + t.clanId + ')'),
          confirmLabel: 'Unfollow ' + latestTargets.length + ' Curator(s)',
          skipStorageKey: SKIP_CONFIRM_KEY,
          onConfirm: () => {
            SBT_Utils.refreshResetWarningButton(resetWarnBtn, SKIP_CONFIRM_KEY);
            runUnfollowUnpinned(latestTargets);
          }
        });
      });

      right.appendChild(statusSpan);
      right.appendChild(resetWarnBtn);
      right.appendChild(loadBtn);
      right.appendChild(stopBtn);
      right.appendChild(unfollowBtn);

      bar.appendChild(left);
      bar.appendChild(right);

      if (anchor.insertBeforeNode) {
        anchor.parent.insertBefore(bar, anchor.insertBeforeNode);
      } else {
        anchor.parent.appendChild(bar);
      }
    }

    const selectEl = bar.querySelector('#' + SORT_SELECT_ID);
    const statsEl = bar.querySelector('.sbt-curators-stats');
    const resetWarnBtn = bar.querySelector('.sbt-reset-warn-btn');
    const loadBtn = bar.querySelector('.sbt-curators-load-btn');
    const stopBtn = bar.querySelector('.sbt-curators-stop-btn');
    const unfollowBtn = bar.querySelector('.sbt-curators-leave-btn');
    const statusEl = bar.querySelector('.sbt-curators-status');

    if (selectEl && state) {
      selectEl.value = state.sortMode;
      selectEl.disabled = _isRunning;
    }

    const visibleActive = curators.filter((c) => !c.isUnfollowed && !c.isHidden);
    const pinnedCount = visibleActive.filter((c) => isCuratorProtected(c, state)).length;
    const targets = getUnfollowTargets(curators, state);
    const totalFollowed = getActiveUserdataTotal(curators);
    const hasMoreToLoad = Boolean(
      document.getElementById('Curators_loading') &&
      totalFollowed !== null &&
      totalFollowed > visibleActive.length &&
      !hasActiveSearchFilter()
    );

    const countLabel = (totalFollowed !== null && totalFollowed > visibleActive.length && !hasActiveSearchFilter())
      ? (visibleActive.length + ' loaded / ' + totalFollowed + ' followed')
      : (visibleActive.length + ' curators');

    let statsText = countLabel + ' \u00B7 ' + pinnedCount + ' pinned \u00B7 ' + targets.length + ' unpinned';
    if (hasActiveSearchFilter()) {
      statsText += ' (filtered)';
    }
    statsEl.textContent = statsText;

    if (_isRunning && _runningMode === 'load') {
      loadBtn.textContent = 'Loading (' + visibleActive.length + (totalFollowed ? '/' + totalFollowed : '') + ')...';
      loadBtn.style.display = 'inline-flex';
      loadBtn.disabled = true;
      unfollowBtn.textContent = 'Unfollow unpinned (' + targets.length + ')';
      unfollowBtn.disabled = true;
      stopBtn.style.display = 'inline-flex';
      stopBtn.disabled = _aborted;
      if (resetWarnBtn) resetWarnBtn.style.display = 'none';
      statusEl.textContent = '';
    } else if (_isRunning && _runningMode === 'unfollow') {
      loadBtn.style.display = 'none';
      unfollowBtn.textContent = 'Unfollowing ' + _unfollowedCount + '/' + _targetTotal + '...';
      unfollowBtn.disabled = true;
      stopBtn.style.display = 'inline-flex';
      stopBtn.disabled = _aborted;
      if (resetWarnBtn) resetWarnBtn.style.display = 'none';
      statusEl.textContent = '';
    } else {
      loadBtn.textContent = hasMoreToLoad
        ? ('Load all (' + visibleActive.length + '/' + totalFollowed + ')')
        : 'Load all';
      loadBtn.style.display = hasMoreToLoad ? 'inline-flex' : 'none';
      loadBtn.disabled = false;
      unfollowBtn.textContent = 'Unfollow unpinned (' + targets.length + ')';
      unfollowBtn.disabled = targets.length === 0;
      stopBtn.style.display = 'none';
      stopBtn.disabled = false;
      if (resetWarnBtn) SBT_Utils.refreshResetWarningButton(resetWarnBtn, SKIP_CONFIRM_KEY);
      statusEl.textContent = _statusNote;
    }
  }

  async function runLoadAllCurators() {
    if (_isRunning) return;
    _isRunning = true;
    _runningMode = 'load';
    _aborted = false;
    _statusNote = '';
    await renderAll();

    const getLoadedActiveCount = () => collectCurators().curators.filter((c) => !c.isUnfollowed).length;
    let prevCount = getLoadedActiveCount();
    let idleTicks = 0;
    let hitStepLimit = false;

    try {
      for (let step = 0; step < LOAD_MAX_STEPS && !_aborted; step++) {
        const total = getActiveUserdataTotal(collectCurators().curators);
        if (total !== null && prevCount >= total) break;

        if (typeof window.scrollTo === 'function') {
          const h = (document.body && document.body.scrollHeight)
            || (document.documentElement && document.documentElement.scrollHeight)
            || 999999;
          window.scrollTo(0, h);
        }
        if (typeof window.dispatchEvent === 'function' && typeof Event === 'function') {
          try { window.dispatchEvent(new Event('scroll')); } catch (e) {}
        }

        await SBT_Utils.delay(LOAD_SCROLL_STEP_MS);

        const curCount = getLoadedActiveCount();
        const loadingEl = document.getElementById('Curators_loading');
        const isStillLoading = Boolean(loadingEl && loadingEl.style && loadingEl.style.display !== 'none');

        if (curCount > prevCount) {
          prevCount = curCount;
          idleTicks = 0;
        } else if (!isStillLoading) {
          idleTicks++;
          if (idleTicks >= LOAD_IDLE_LIMIT) break;
        }

        if (step === LOAD_MAX_STEPS - 1) {
          const latestTotal = getActiveUserdataTotal(collectCurators().curators);
          if (latestTotal === null || curCount < latestTotal) {
            hitStepLimit = true;
          }
        }
      }

      if (typeof window.scrollTo === 'function') {
        window.scrollTo(0, 0);
      }
    } finally {
      _isRunning = false;
      _runningMode = '';
      const loadedCount = getLoadedActiveCount();
      if (_aborted) {
        _statusNote = 'Stopped loading (' + loadedCount + ' loaded)';
      } else if (hitStepLimit) {
        _statusNote = 'Reached load limit (' + loadedCount + ' loaded)';
      }
      await renderAll();
    }
  }

  function parseAjaxFollowResponse(bodyText) {
    const trimmed = String(bodyText || '').trim();
    if (!trimmed) return { ok: true };
    if (/^(?:success|true)$/i.test(trimmed)) return { ok: true };

    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        const flag = parsed && typeof parsed.success === 'object' ? parsed.success.success : parsed.success;
        if (flag === 1 || flag === true) return { ok: true };
        if (flag !== undefined) return { ok: false, reason: parsed.error || ('Code ' + flag) };
      } catch (e) {
        // Fallback check below
      }
    }

    if (/login_btn_signin|g_strRedirectURL/i.test(trimmed)) {
      return { ok: false, reason: 'Session expired' };
    }
    return { ok: false, reason: 'Unexpected response' };
  }

  async function unfollowSingleCurator(curator, sessionId, signal) {
    if (!curator || !curator.clanId || !sessionId) {
      return { ok: false, reason: 'Missing sessionid or clanid' };
    }

    const params = new URLSearchParams();
    params.append('clanid', curator.clanId);
    params.append('sessionid', sessionId);
    params.append('follow', '0');

    return SBT_Utils.postFormWithRateLimitRetry(
      window.location.origin + '/curators/ajaxfollow',
      params.toString(),
      parseAjaxFollowResponse,
      { rateLimitDelayMs: RATE_LIMIT_DELAY_MS, isAbortedFn: () => _aborted, signal }
    );
  }

  async function runUnfollowUnpinned(targets) {
    if (_isRunning || !targets || targets.length === 0) return;

    const sessionId = SBT_Utils.parseSteamSessionId();
    if (!sessionId) {
      _statusNote = 'Missing Steam sessionid (reload page)';
      await renderAll();
      return;
    }

    _isRunning = true;
    _runningMode = 'unfollow';
    _aborted = false;
    _batchAbortController = new AbortController();
    const signal = _batchAbortController.signal;
    _unfollowedCount = 0;
    _targetTotal = targets.length;
    _statusNote = '';
    await renderAll();

    let failedCount = 0;
    let lastError = '';

    try {
      const outcome = await SBT_Utils.runTrackedBatchLoop(
        targets,
        (target) => unfollowSingleCurator(target, sessionId, signal),
        {
          stepDelayMs: STEP_DELAY_MS,
          maxConsecutiveFailures: MAX_CONSECUTIVE_FAILURES,
          isAbortedFn: () => _aborted,
          signal,
          shouldSkipItemFn: (target) => target.card.dataset.sbtUnfollowed === '1',
          onItemOutcome: (target, res) => {
            if (res && res.ok) {
              _unfollowedCount++;
              _unfollowedThisSession.add(target.clanId);
              _applyingDom = true;
              try {
                target.card.dataset.sbtUnfollowed = '1';
                target.card.classList.remove('followed');
                target.card.style.display = 'none';
                if (target.followingBtn) target.followingBtn.style.display = 'none';
                if (target.followBtn) target.followBtn.style.display = '';
                target.isUnfollowed = true;
                target.isHidden = true;
                updateCapsuleVisibility(document.getElementById('CuratorsRows'));
              } finally {
                _applyingDom = false;
              }
              if (_state && _state.knownItems && _state.knownItems[target.numericId]) {
                delete _state.knownItems[target.numericId];
              }
            }
          },
          onStepTick: () => {
            _applyingDom = true;
            try {
              renderToolbar(collectCurators().curators, _state);
            } finally {
              _applyingDom = false;
            }
          }
        }
      );
      failedCount = outcome.failed;
      lastError = outcome.lastError;
    } finally {
      _batchAbortController = null;
      if (_state) {
        await SBT_Utils.saveTrackedCollectionState(getCuratorsStorageKey(), _state, STORAGE_MAP_KEY);
      }
      _isRunning = false;
      _runningMode = '';
      if (_aborted) {
        _statusNote = 'Stopped (' + _unfollowedCount + ' unfollowed)';
      } else if (failedCount > 0) {
        _statusNote = 'Unfollowed ' + _unfollowedCount + ' (' + failedCount + ' failed' + (lastError ? ': ' + lastError : '') + ')';
      } else if (_unfollowedCount > 0) {
        _statusNote = 'Unfollowed ' + _unfollowedCount + ' curator(s)';
      }
      await renderAll();
    }
  }

  const scheduler = SBT_Utils.createRenderScheduler(
    async () => {
      if (!isFollowedCuratorsPage() || !hasLoggedInContext()) return;

      const { rowsRoot, slots, curators } = collectCurators();
      if (!rowsRoot) return;

      const storageKey = getCuratorsStorageKey();
      if (!_state) {
        const candidates = SBT_Utils.getTrackedAccountCandidateKeys(STORAGE_BASE_KEY, LEGACY_PREFIX);
        _state = await SBT_Utils.loadTrackedCollectionState(
          storageKey,
          STORAGE_MAP_KEY,
          LEGACY_PREFIX,
          candidates,
          STORAGE_BASE_KEY
        );
        _initialBaselineSession = !_state.hadStoredData;
      }

      const ud = await ensureUserdataCurators();
      const observedIds = new Set();
      for (const id of ud.ids) {
        if (!_unfollowedThisSession.has(id)) observedIds.add(id);
      }
      for (const c of curators) {
        if (!c.isUnfollowed) observedIds.add(c.clanId);
      }

      const activeDomCount = curators.filter((c) => !c.isUnfollowed).length;
      const noResultsEl = document.getElementById('Curators_no_results');
      const isExplicitlyEmpty = Boolean(noResultsEl && noResultsEl.style && noResultsEl.style.display !== 'none');
      const canPrune = ud.loaded
        && !hasActiveSearchFilter()
        && (ud.ids.size > 0 || (activeDomCount === 0 && isExplicitlyEmpty));

      await SBT_Utils.syncTrackedCollectionState(storageKey, _state, observedIds, {
        allowPrune: canPrune,
        prunePinned: canPrune,
        forceBaseline: _initialBaselineSession,
        ignoreIds: _unfollowedThisSession,
        mapKey: STORAGE_MAP_KEY
      });

      _applyingDom = true;
      try {
        applySortToDom(rowsRoot, slots, curators, _state.sortMode, _state);
        for (const curator of curators) {
          if (curator.isUnfollowed) continue;
          renderCardMeta(curator, _state);
          renderCardPinButton(curator, _state);
        }
        updateCapsuleVisibility(rowsRoot);
        renderToolbar(curators, _state);
      } finally {
        _applyingDom = false;
      }
    },
    () => _applyingDom || (_isRunning && _runningMode !== 'load'),
    DEBOUNCE_MS
  );

  function renderAll() {
    return scheduler.run();
  }

  function scheduleRender() {
    scheduler.schedule();
  }

  function init() {
    if (!isFollowedCuratorsPage() || !hasLoggedInContext()) return;
    renderAll();

    const keywordsInput = document.getElementById('keywords');
    if (keywordsInput) {
      keywordsInput.addEventListener('input', scheduleRender);
      keywordsInput.addEventListener('keyup', scheduleRender);
    }

    const rowsRoot = document.getElementById('CuratorsRows');
    if (rowsRoot && typeof MutationObserver !== 'undefined') {
      const observer = new MutationObserver(() => {
        if (_applyingDom) return;
        scheduleRender();
      });
      observer.observe(rowsRoot, {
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
