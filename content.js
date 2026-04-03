(() => {
  const ROOT_ID = '__v2ex_reply_tree_root__';
  const TOGGLE_ID = '__v2ex_reply_tree_toggle__';
  const SETTINGS_KEY = '__v2ex_reply_tree_settings__';
  const PENDING_LOCATE_KEY = '__v2ex_reply_tree_pending_locate__';

  const state = {
    panelVisible: true,
    lastRepliesHash: '',
    renderToken: 0,
    isRendering: false,
    expansionOverrides: new Map(),
    textExpansionOverrides: new Map(),
    cachedReplies: [],
    firstNodePathByReplyId: new Map(),
    hintTimer: null
  };

  const settings = loadSettings();

  function loadSettings() {
    const defaults = {
      loadMode: 'all',
      defaultCollapsed: false,
      textMode: 'collapse_long',
      panelWidth: 360,
      fontSize: 12
    };

    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) {
        return defaults;
      }
      const parsed = JSON.parse(raw);
      return {
        loadMode: parsed.loadMode === 'single' ? 'single' : 'all',
        defaultCollapsed: Boolean(parsed.defaultCollapsed),
        textMode: parsed.textMode === 'full' ? 'full' : 'collapse_long',
        panelWidth: clampNumber(parsed.panelWidth, 260, 760, defaults.panelWidth),
        fontSize: clampNumber(parsed.fontSize, 11, 18, defaults.fontSize)
      };
    } catch (_) {
      return defaults;
    }
  }

  function saveSettings() {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  }

  function savePendingLocate(payload) {
    try {
      sessionStorage.setItem(PENDING_LOCATE_KEY, JSON.stringify(payload));
    } catch (_) {
      // ignore
    }
  }

  function readPendingLocate() {
    try {
      const raw = sessionStorage.getItem(PENDING_LOCATE_KEY);
      if (!raw) {
        return null;
      }
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  function clearPendingLocate() {
    try {
      sessionStorage.removeItem(PENDING_LOCATE_KEY);
    } catch (_) {
      // ignore
    }
  }

  function showHint(message, type = 'info') {
    const bar = document.getElementById(`${ROOT_ID}_hint`);
    if (!bar) {
      return;
    }
    bar.textContent = message || '';
    bar.className = `v2ex-tree-hint is-${type}`;
    bar.classList.add('show');

    if (state.hintTimer) {
      clearTimeout(state.hintTimer);
    }
    state.hintTimer = setTimeout(() => {
      bar.classList.remove('show');
    }, 1800);
  }

  function sanitizeDigits(value) {
    return String(value || '').replace(/\D+/g, '');
  }

  function clampNumber(value, min, max, fallback) {
    const num = Number(value);
    if (!Number.isFinite(num)) {
      return fallback;
    }
    return Math.max(min, Math.min(max, num));
  }

  function getReplyElementsFromDoc(doc) {
    return Array.from(doc.querySelectorAll("div.cell[id^='r_']"));
  }

  function normalizeText(text) {
    return (text || '').replace(/\s+/g, ' ').trim();
  }

  function parseReply(el, context = {}) {
    const rawId = el.id || '';
    const idMatch = rawId.match(/^r_(\d+)$/);
    if (!idMatch) {
      return null;
    }

    const id = Number(idMatch[1]);
    const authorEl = el.querySelector("strong a.dark, a.dark[href^='/member/']");
    const floorEl = el.querySelector('.fr .no, .no');
    const contentEl = el.querySelector('.reply_content');
    const avatarEl = el.querySelector('img.avatar');
    const imageUrls = contentEl
      ? Array.from(contentEl.querySelectorAll('img'))
          .map((img) => img.getAttribute('src') || '')
          .filter(Boolean)
          .map((src) => new URL(src, window.location.origin).toString())
      : [];

    const author = normalizeText(authorEl?.textContent || 'unknown');
    const floor = Number((floorEl?.textContent || '').replace(/[^\d]/g, '')) || 0;
    const content = normalizeText(contentEl?.textContent || '');
    const avatarSrc = avatarEl?.getAttribute('src') || '';

    return {
      id,
      floor,
      author,
      content,
      imageUrls,
      avatarUrl: avatarSrc ? new URL(avatarSrc, window.location.origin).toString() : '',
      element: context.element || null,
      page: context.page || 1,
      pageUrl: context.pageUrl || window.location.href,
      parentIds: []
    };
  }

  function extractMentionedUsers(content) {
    const names = new Set();
    const regex = /@([a-zA-Z0-9_.-]+)/g;
    let match = null;

    while ((match = regex.exec(content)) !== null) {
      const name = (match[1] || '').trim();
      if (name) {
        names.add(name);
      }
    }

    return Array.from(names);
  }

  function buildTree(replies) {
    const byId = new Map();
    const byAuthor = new Map();
    const childrenByParent = new Map();
    const rootIds = [];
    const rootSet = new Set();

    replies.forEach((reply) => {
      reply.parentIds = [];
      byId.set(reply.id, reply);
      if (!byAuthor.has(reply.author)) {
        byAuthor.set(reply.author, []);
      }
      byAuthor.get(reply.author).push(reply);
    });

    replies.sort((a, b) => {
      if (a.floor && b.floor) {
        return a.floor - b.floor;
      }
      return a.id - b.id;
    });

    for (const reply of replies) {
      const mentionedUsers = extractMentionedUsers(reply.content);
      const parentIds = [];

      mentionedUsers.forEach((username) => {
        const pool = byAuthor.get(username);
        if (!pool) {
          return;
        }
        const candidates = pool.filter((candidate) => candidate.id < reply.id);
        if (candidates.length) {
          parentIds.push(candidates[candidates.length - 1].id);
        }
      });

      const uniqueParentIds = Array.from(new Set(parentIds));
      reply.parentIds = uniqueParentIds;

      if (!uniqueParentIds.length) {
        if (!rootSet.has(reply.id)) {
          rootSet.add(reply.id);
          rootIds.push(reply.id);
        }
        continue;
      }

      uniqueParentIds.forEach((parentId) => {
        if (!childrenByParent.has(parentId)) {
          childrenByParent.set(parentId, []);
        }
        childrenByParent.get(parentId).push(reply.id);
      });
    }

    childrenByParent.forEach((children, parentId) => {
      children.sort((a, b) => {
        const ra = byId.get(a);
        const rb = byId.get(b);
        if (ra?.floor && rb?.floor) {
          return ra.floor - rb.floor;
        }
        return a - b;
      });

      const seen = new Set();
      const deduped = [];
      for (const id of children) {
        if (seen.has(id)) {
          continue;
        }
        seen.add(id);
        deduped.push(id);
      }
      childrenByParent.set(parentId, deduped);
    });

    rootIds.sort((a, b) => {
      const ra = byId.get(a);
      const rb = byId.get(b);
      if (ra?.floor && rb?.floor) {
        return ra.floor - rb.floor;
      }
      return a - b;
    });

    return { rootIds, byId, childrenByParent };
  }

  function isNodeExpanded(nodeKey) {
    if (state.expansionOverrides.has(nodeKey)) {
      return state.expansionOverrides.get(nodeKey);
    }
    return !settings.defaultCollapsed;
  }

  function toggleNodeExpanded(nodeKey) {
    state.expansionOverrides.set(nodeKey, !isNodeExpanded(nodeKey));
    drawTree(state.cachedReplies);
  }

  function isTextExpanded(nodeKey) {
    if (settings.textMode === 'full') {
      return true;
    }
    if (state.textExpansionOverrides.has(nodeKey)) {
      return state.textExpansionOverrides.get(nodeKey);
    }
    return false;
  }

  function toggleTextExpanded(nodeKey) {
    state.textExpansionOverrides.set(nodeKey, !isTextExpanded(nodeKey));
    drawTree(state.cachedReplies);
  }

  function jumpToReply(reply) {
    if (reply.element) {
      focusReplyInPost(reply);
      return;
    }

    savePendingLocate({
      replyId: reply.id,
      floor: reply.floor || 0,
      page: reply.page || 1,
      ts: Date.now()
    });

    const target = new URL(reply.pageUrl, window.location.origin);
    target.hash = `reply${reply.id}`;
    window.location.href = target.toString();
  }

  function focusReplyInPost(reply, options = {}) {
    const silentHint = Boolean(options.silentHint);
    if (!reply?.element) {
      return;
    }
    reply.element.scrollIntoView({ behavior: 'smooth', block: 'center' });
    reply.element.classList.add('v2ex-tree-highlight');
    setTimeout(() => reply.element.classList.remove('v2ex-tree-highlight'), 1300);
    history.replaceState(null, '', `#reply${reply.id}`);
    if (reply.floor && !silentHint) {
      showHint(`已定位到 #${reply.floor} 楼`, 'success');
    }
  }

  function makeNode(replyId, depth, tree, path = '') {
    const reply = tree.byId.get(replyId);
    if (!reply) {
      return document.createElement('li');
    }

    const li = document.createElement('li');
    li.className = 'v2ex-tree-node';
    li.style.setProperty('--depth', String(depth));
    const nodeKey = `${path}/${reply.id}`;
    if (!state.firstNodePathByReplyId.has(reply.id)) {
      state.firstNodePathByReplyId.set(reply.id, nodeKey);
    }

    const row = document.createElement('div');
    row.className = 'v2ex-tree-row';

    const children = tree.childrenByParent.get(reply.id) || [];
    const expanded = isNodeExpanded(nodeKey);

    if (children.length) {
      const foldBtn = document.createElement('button');
      foldBtn.type = 'button';
      foldBtn.className = 'v2ex-tree-fold';
      foldBtn.textContent = expanded ? '▾' : '▸';
      foldBtn.title = expanded ? '折叠' : '展开';
      foldBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        toggleNodeExpanded(nodeKey);
      });
      row.appendChild(foldBtn);
    } else {
      const spacer = document.createElement('span');
      spacer.className = 'v2ex-tree-fold-spacer';
      spacer.textContent = '·';
      row.appendChild(spacer);
    }

    const avatar = document.createElement('img');
    avatar.className = 'v2ex-tree-avatar';
    avatar.src = reply.avatarUrl || 'https://static.v2ex.com/gravatar/default.png';
    avatar.alt = `${reply.author} avatar`;
    avatar.loading = 'lazy';
    row.appendChild(avatar);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'v2ex-tree-link';
    btn.dataset.replyId = String(reply.id);
    if (reply.floor) {
      btn.dataset.floor = String(reply.floor);
    }

    const meta = reply.floor ? `#${reply.floor}` : `ID:${reply.id}`;
    const pageTag = reply.page > 1 ? ` [P${reply.page}]` : '';
    const rawContent = reply.content || '(无文字内容)';
    const MAX_PREVIEW = 120;
    const isLongText = rawContent.length > MAX_PREVIEW;
    const expandedText = isTextExpanded(nodeKey);
    const preview =
      settings.textMode === 'full' || expandedText || !isLongText
        ? rawContent
        : `${rawContent.slice(0, MAX_PREVIEW)}...`;
    btn.textContent = `${meta}${pageTag} ${reply.author}: ${preview}`;

    btn.addEventListener('click', () => jumpToReply(reply));
    row.appendChild(btn);

    if (settings.textMode !== 'full' && isLongText) {
      const textToggleBtn = document.createElement('button');
      textToggleBtn.type = 'button';
      textToggleBtn.className = 'v2ex-tree-text-toggle';
      textToggleBtn.textContent = expandedText ? '收起' : '展开';
      textToggleBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        toggleTextExpanded(nodeKey);
      });
      row.appendChild(textToggleBtn);
    }

    li.appendChild(row);

    if (reply.imageUrls?.length) {
      const media = document.createElement('div');
      media.className = 'v2ex-tree-media';
      media.style.marginLeft = `calc(var(--depth) * 14px + 44px)`;

      const maxThumbs = 3;
      reply.imageUrls.slice(0, maxThumbs).forEach((url) => {
        const thumb = document.createElement('img');
        thumb.className = 'v2ex-tree-thumb';
        thumb.src = url;
        thumb.loading = 'lazy';
        thumb.alt = 'reply image';
        thumb.addEventListener('click', () => jumpToReply(reply));
        media.appendChild(thumb);
      });

      if (reply.imageUrls.length > maxThumbs) {
        const more = document.createElement('span');
        more.className = 'v2ex-tree-thumb-more';
        more.textContent = `+${reply.imageUrls.length - maxThumbs}`;
        media.appendChild(more);
      }

      li.appendChild(media);
    }

    if (children.length && expanded) {
      const ul = document.createElement('ul');
      ul.className = 'v2ex-tree-list';
      children.forEach((childId) => {
        ul.appendChild(makeNode(childId, depth + 1, tree, nodeKey));
      });
      li.appendChild(ul);
    }

    return li;
  }

  function ensureUI() {
    let root = document.getElementById(ROOT_ID);
    if (!root) {
      root = document.createElement('aside');
      root.id = ROOT_ID;

      const header = document.createElement('div');
      header.className = 'v2ex-tree-header';

      const toolbar = document.createElement('div');
      toolbar.className = 'v2ex-tree-toolbar';

      const title = document.createElement('span');
      title.className = 'v2ex-tree-title';
      title.textContent = '树';

      const modeSelect = document.createElement('select');
      modeSelect.className = 'v2ex-tree-select';
      modeSelect.title = '加载范围';
      modeSelect.innerHTML = [
        '<option value="single">单页</option>',
        '<option value="all">全页</option>'
      ].join('');
      modeSelect.value = settings.loadMode;
      modeSelect.addEventListener('change', () => {
        settings.loadMode = modeSelect.value === 'single' ? 'single' : 'all';
        saveSettings();
        state.lastRepliesHash = '';
        renderTree(true);
      });

      const collapseSelect = document.createElement('select');
      collapseSelect.className = 'v2ex-tree-select';
      collapseSelect.title = '默认展开状态';
      collapseSelect.innerHTML = [
        '<option value="expanded">展开</option>',
        '<option value="collapsed">折叠</option>'
      ].join('');
      collapseSelect.value = settings.defaultCollapsed ? 'collapsed' : 'expanded';
      collapseSelect.addEventListener('change', () => {
        settings.defaultCollapsed = collapseSelect.value === 'collapsed';
        state.expansionOverrides.clear();
        saveSettings();
        renderTree(true);
      });

      const textModeSelect = document.createElement('select');
      textModeSelect.className = 'v2ex-tree-select';
      textModeSelect.title = '长文本展示';
      textModeSelect.innerHTML = [
        '<option value="collapse_long">简略</option>',
        '<option value="full">全文</option>'
      ].join('');
      textModeSelect.value = settings.textMode;
      textModeSelect.addEventListener('change', () => {
        settings.textMode = textModeSelect.value === 'full' ? 'full' : 'collapse_long';
        state.textExpansionOverrides.clear();
        saveSettings();
        drawTree(state.cachedReplies);
      });

      const fontInput = document.createElement('input');
      fontInput.type = 'range';
      fontInput.className = 'v2ex-tree-font-range';
      fontInput.min = '11';
      fontInput.max = '18';
      fontInput.step = '1';
      fontInput.value = String(settings.fontSize);
      fontInput.title = '字体大小';
      fontInput.addEventListener('change', () => {
        saveSettings();
      });

      const refreshBtn = document.createElement('button');
      refreshBtn.type = 'button';
      refreshBtn.className = 'v2ex-tree-refresh';
      refreshBtn.textContent = '刷新';
      refreshBtn.addEventListener('click', () => {
        state.lastRepliesHash = '';
        renderTree(true);
      });

      const searchInput = document.createElement('input');
      searchInput.type = 'text';
      searchInput.className = 'v2ex-tree-search-input';
      searchInput.placeholder = '#楼层';
      searchInput.inputMode = 'numeric';
      searchInput.autocomplete = 'off';
      searchInput.addEventListener('input', () => {
        const next = sanitizeDigits(searchInput.value);
        if (searchInput.value !== next) {
          searchInput.value = next;
        }
      });

      const searchBtn = document.createElement('button');
      searchBtn.type = 'button';
      searchBtn.className = 'v2ex-tree-search-btn';
      searchBtn.textContent = '定位';
      searchBtn.addEventListener('click', () => {
        const ok = searchFloorAndJump(searchInput.value);
        searchInput.classList.toggle('is-invalid', !ok);
        if (!ok) {
          showHint('未找到该楼层，请确认楼层号', 'error');
        }
      });

      searchInput.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') {
          return;
        }
        const ok = searchFloorAndJump(searchInput.value);
        searchInput.classList.toggle('is-invalid', !ok);
        if (!ok) {
          showHint('未找到该楼层，请确认楼层号', 'error');
        }
      });

      fontInput.addEventListener('input', () => {
        settings.fontSize = clampNumber(fontInput.value, 11, 18, 12);
        root.style.setProperty('--v2ex-tree-font-size', `${settings.fontSize}px`);
      });

      toolbar.appendChild(title);
      toolbar.appendChild(searchInput);
      toolbar.appendChild(searchBtn);
      toolbar.appendChild(modeSelect);
      toolbar.appendChild(collapseSelect);
      toolbar.appendChild(textModeSelect);
      toolbar.appendChild(fontInput);
      toolbar.appendChild(refreshBtn);

      header.appendChild(toolbar);

      const hintBar = document.createElement('div');
      hintBar.className = 'v2ex-tree-hint';
      hintBar.id = `${ROOT_ID}_hint`;

      const body = document.createElement('div');
      body.className = 'v2ex-tree-body';
      body.id = `${ROOT_ID}_body`;

      const resizeHandle = document.createElement('div');
      resizeHandle.className = 'v2ex-tree-resize-handle';
      resizeHandle.title = '拖拽调整宽度';
      bindResize(root, resizeHandle);

      root.appendChild(header);
      root.appendChild(hintBar);
      root.appendChild(body);
      root.appendChild(resizeHandle);
      document.body.appendChild(root);
    }

    let toggle = document.getElementById(TOGGLE_ID);
    if (!toggle) {
      toggle = document.createElement('button');
      toggle.id = TOGGLE_ID;
      toggle.type = 'button';
      toggle.className = 'v2ex-tree-fab';
      toggle.title = '显示/隐藏回复树';
      toggle.innerHTML = [
        '<svg viewBox="0 0 24 24" aria-hidden="true">',
        '<path d="M12 4v6m0 0-3-3m3 3 3-3M6 20h12M7 15h10" />',
        '</svg>'
      ].join('');
      toggle.addEventListener('click', () => {
        state.panelVisible = !state.panelVisible;
        root.classList.toggle('hidden', !state.panelVisible);
      });
      document.body.appendChild(toggle);
    }

    root.style.width = `${settings.panelWidth}px`;
    root.style.setProperty('--v2ex-tree-font-size', `${settings.fontSize}px`);
    root.classList.toggle('hidden', !state.panelVisible);
  }

  function bindResize(root, handle) {
    let dragging = false;
    let startX = 0;
    let startWidth = settings.panelWidth;

    const onMove = (event) => {
      if (!dragging) {
        return;
      }
      const delta = startX - event.clientX;
      const next = clampNumber(startWidth + delta, 260, 760, startWidth);
      settings.panelWidth = next;
      root.style.width = `${next}px`;
    };

    const onUp = () => {
      if (!dragging) {
        return;
      }
      dragging = false;
      document.body.classList.remove('v2ex-tree-resizing');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      saveSettings();
    };

    handle.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      dragging = true;
      startX = event.clientX;
      startWidth = settings.panelWidth;
      document.body.classList.add('v2ex-tree-resizing');
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  }

  function calcRepliesHash(replies) {
    return replies.map((r) => `${r.id}:${r.author}`).join('|');
  }

  function getPageNumberFromUrl(inputUrl) {
    const url = new URL(inputUrl, window.location.origin);
    const pageValue = Number(url.searchParams.get('p'));
    return Number.isFinite(pageValue) && pageValue > 0 ? pageValue : 1;
  }

  function buildPageUrl(page) {
    const url = new URL(window.location.href);
    url.hash = '';
    if (page <= 1) {
      url.searchParams.delete('p');
    } else {
      url.searchParams.set('p', String(page));
    }
    return url.toString();
  }

  function collectTopicPageNumbers() {
    const pages = new Set([1, getPageNumberFromUrl(window.location.href)]);

    document.querySelectorAll('a.page_normal, a.page_current').forEach((link) => {
      const href = link.getAttribute('href');
      if (!href) {
        return;
      }
      try {
        const url = new URL(href, window.location.origin);
        const page = Number(url.searchParams.get('p'));
        if (Number.isFinite(page) && page > 0) {
          pages.add(page);
        }
      } catch (_) {
        // ignore malformed URL
      }
    });

    return Array.from(pages).sort((a, b) => a - b);
  }

  async function fetchPageDocument(pageUrl) {
    const response = await fetch(pageUrl, {
      credentials: 'same-origin',
      cache: 'no-cache'
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} while fetching ${pageUrl}`);
    }

    const html = await response.text();
    return new DOMParser().parseFromString(html, 'text/html');
  }

  function collectRepliesFromDoc(doc, page, pageUrl, bindElement) {
    return getReplyElementsFromDoc(doc)
      .map((el) => parseReply(el, { element: bindElement ? el : null, page, pageUrl }))
      .filter(Boolean);
  }

  async function collectAllReplies() {
    const pageNumbers = collectTopicPageNumbers();
    const currentPage = getPageNumberFromUrl(window.location.href);
    const currentPageUrl = buildPageUrl(currentPage);

    const allReplies = [];

    for (const page of pageNumbers) {
      const pageUrl = buildPageUrl(page);
      if (page === currentPage) {
        allReplies.push(...collectRepliesFromDoc(document, page, currentPageUrl, true));
        continue;
      }

      try {
        const doc = await fetchPageDocument(pageUrl);
        allReplies.push(...collectRepliesFromDoc(doc, page, pageUrl, false));
      } catch (error) {
        console.error('[v2ex-tree] Failed to fetch page', page, error);
      }
    }

    const byId = new Map();
    for (const reply of allReplies) {
      const existing = byId.get(reply.id);
      if (!existing) {
        byId.set(reply.id, reply);
        continue;
      }

      if (!existing.element && reply.element) {
        byId.set(reply.id, reply);
      }
    }

    return Array.from(byId.values());
  }

  function collectCurrentPageReplies() {
    const page = getPageNumberFromUrl(window.location.href);
    return collectRepliesFromDoc(document, page, buildPageUrl(page), true);
  }

  function setBodyMessage(text) {
    const body = document.getElementById(`${ROOT_ID}_body`);
    if (!body) {
      return;
    }
    body.textContent = '';

    const message = document.createElement('div');
    message.className = 'v2ex-tree-empty';
    message.textContent = text;
    body.appendChild(message);
  }

  function drawTree(replies) {
    ensureUI();
    state.firstNodePathByReplyId.clear();
    const tree = buildTree(replies);
    const body = document.getElementById(`${ROOT_ID}_body`);
    if (!body) {
      return;
    }

    body.textContent = '';
    if (!tree.rootIds.length) {
      setBodyMessage('未检测到回复');
      return;
    }

    const list = document.createElement('ul');
    list.className = 'v2ex-tree-list';
    tree.rootIds.forEach((rootId) => {
      list.appendChild(makeNode(rootId, 0, tree, 'root'));
    });

    body.appendChild(list);
  }

  function findPathIdsInTree(tree, targetReplyId) {
    const targetId = Number(targetReplyId);
    if (!Number.isFinite(targetId) || targetId <= 0) {
      return null;
    }

    const dfs = (nodeId, path, guard) => {
      if (nodeId === targetId) {
        return [...path, nodeId];
      }
      if (guard.has(nodeId)) {
        return null;
      }
      guard.add(nodeId);
      const children = tree.childrenByParent.get(nodeId) || [];
      for (const childId of children) {
        const result = dfs(childId, [...path, nodeId], guard);
        if (result) {
          return result;
        }
      }
      guard.delete(nodeId);
      return null;
    };

    for (const rootId of tree.rootIds) {
      const result = dfs(rootId, [], new Set());
      if (result) {
        return result;
      }
    }
    return null;
  }

  function expandPathToReply(replyId, replies = state.cachedReplies) {
    const tree = buildTree(replies || []);
    const pathIds = findPathIdsInTree(tree, replyId);
    if (pathIds && pathIds.length > 1) {
      let prefix = 'root';
      for (const id of pathIds.slice(0, -1)) {
        prefix = `${prefix}/${id}`;
        state.expansionOverrides.set(prefix, true);
      }
      return;
    }

    // fallback: use rendered path cache if available
    const nodePath = state.firstNodePathByReplyId.get(replyId);
    if (!nodePath) {
      return;
    }
    const parts = nodePath.split('/');
    let prefix = parts[0];
    for (let i = 1; i < parts.length - 1; i += 1) {
      prefix = `${prefix}/${parts[i]}`;
      state.expansionOverrides.set(prefix, true);
    }
  }

  function focusReplyInTree(replyId) {
    const selector = `#${ROOT_ID} .v2ex-tree-link[data-reply-id="${replyId}"]`;
    const treeBtn = document.querySelector(selector);
    if (!treeBtn) {
      return;
    }

    treeBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
    treeBtn.classList.add('v2ex-tree-link-focus');
    setTimeout(() => treeBtn.classList.remove('v2ex-tree-link-focus'), 1400);
  }

  function searchFloorAndJump(rawValue) {
    const floorText = sanitizeDigits(rawValue);
    if (!floorText) {
      return false;
    }
    const floor = Number(floorText);
    if (!Number.isFinite(floor) || floor <= 0) {
      return false;
    }

    const reply = state.cachedReplies.find((item) => item.floor === floor);
    if (!reply) {
      return false;
    }

    expandPathToReply(reply.id);
    drawTree(state.cachedReplies);
    focusReplyInTree(reply.id);
    jumpToReply(reply);
    return true;
  }

  function applyPendingLocateIfAny() {
    const pending = readPendingLocate();
    if (!pending) {
      return;
    }

    const isExpired = Date.now() - Number(pending.ts || 0) > 2 * 60 * 1000;
    if (isExpired) {
      clearPendingLocate();
      return;
    }

    const pendingReplyId = Number(pending.replyId || 0);
    const pendingFloor = Number(pending.floor || 0);
    const reply =
      state.cachedReplies.find((item) => item.id === pendingReplyId) ||
      state.cachedReplies.find((item) => pendingFloor > 0 && item.floor === pendingFloor);

    if (!reply || !reply.element) {
      return;
    }

    clearPendingLocate();
    expandPathToReply(reply.id);
    drawTree(state.cachedReplies);
    focusReplyInTree(reply.id);
    focusReplyInPost(reply, { silentHint: true });
    if (reply.floor) {
      showHint(`跨页恢复成功，已定位到 #${reply.floor} 楼`, 'success');
    }
  }

  async function renderTree(force = false) {
    ensureUI();

    const currentReplies = collectCurrentPageReplies();
    const hash = `${settings.loadMode}|${settings.defaultCollapsed ? 'c' : 'e'}|${settings.textMode}|${calcRepliesHash(currentReplies)}`;
    if (!force && hash === state.lastRepliesHash) {
      return;
    }

    const token = ++state.renderToken;
    state.isRendering = true;
    setBodyMessage(settings.loadMode === 'all' ? '正在读取所有分页回复...' : '正在读取当前页回复...');

    try {
      const replies = settings.loadMode === 'all' ? await collectAllReplies() : collectCurrentPageReplies();
      if (token !== state.renderToken) {
        return;
      }

      state.lastRepliesHash = hash;
      state.cachedReplies = replies;
      drawTree(replies);
      applyPendingLocateIfAny();
    } catch (error) {
      console.error('[v2ex-tree] render failed', error);
      setBodyMessage('读取回复失败，请重试');
    } finally {
      if (token === state.renderToken) {
        state.isRendering = false;
      }
    }
  }

  function boot() {
    renderTree(true);

    const observer = new MutationObserver(() => {
      if (state.isRendering) {
        return;
      }
      renderTree(false);
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
