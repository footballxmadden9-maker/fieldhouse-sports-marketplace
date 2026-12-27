/* ==========================================================================
   FIELDHOUSE — Client Application, Live Real-Time Price Engine & Router
   ========================================================================== */
(function () {
  'use strict';

  const Catalog = window.FieldhouseCatalog;
  const STORAGE_KEY_ITEMS = 'fieldhouse_items_v1';
  const STORAGE_KEY_SAVED = 'fieldhouse_saved_v1';
  const STORAGE_KEY_BAG = 'fieldhouse_bag_v1';
  const LIVE_INTERVAL_MS = 2500;

  // Embedded image override hook (used by self-contained HTML artifact)
  const INLINE_ASSETS = window.FIELDHOUSE_INLINE_ASSETS || null;

  function resolveImage(url) {
    if (!url) return '';
    if (url.startsWith('data:') || url.startsWith('http')) return url;
    if (INLINE_ASSETS && INLINE_ASSETS[url]) return INLINE_ASSETS[url];
    return url;
  }

  // Application State
  const state = {
    items: [],
    savedIds: new Set(),
    bagIds: [],
    route: 'marketplace',
    routeParam: null,
    filters: {
      search: '',
      category: 'all',
      condition: 'all',
      sport: 'all',
      sort: 'featured'
    },
    marketSelectedId: null,
    liveEnabled: true,
    feedMode: 'local', // 'sse' | 'local'
    lastTickAt: Date.now(),
    flashes: new Map(), // id -> { dir: 'up'|'down', timer }
    eventSource: null,
    localTimer: null,
    ageTimer: null,
    offerFeedback: new Map(), // id -> { type, text }
    sellDraft: {
      title: '',
      brand: '',
      category: 'apparel',
      sport: 'Running',
      condition: 'Like New',
      size: "Men's M",
      colorway: '',
      material: '',
      msrp: '',
      price: '',
      description: '',
      seller: '',
      location: '',
      dynamicPricing: true,
      image: 'assets/windbreaker.jpg',
      uploadedDataUrl: ''
    }
  };

  /* --------------------------------------------------------------------------
     Formatting & Helpers
     -------------------------------------------------------------------------- */
  function fmtUSD(n) {
    const val = Number(n);
    if (!Number.isFinite(val)) return '$0.00';
    return val.toLocaleString('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getItem(id) {
    return state.items.find((it) => it.id === id) || null;
  }

  function getDeltaInfo(item) {
    const open = Number(item.openPrice) || Number(item.basePrice) || Number(item.price);
    const diff = Catalog.roundMarketPrice(item.price - open);
    const pct = open > 0 ? (diff / open) * 100 : 0;
    const dir = diff < -0.01 ? 'down' : diff > 0.01 ? 'up' : 'flat';
    const arrow = dir === 'down' ? '▼' : dir === 'up' ? '▲' : '•';
    const sign = diff > 0 ? '+' : '';
    return {
      diff,
      pct,
      dir,
      arrow,
      label: dir === 'flat' ? '0.0%' : `${arrow} ${sign}${pct.toFixed(1)}%`,
      dollarLabel: dir === 'flat' ? '$0.00' : `${sign}${fmtUSD(diff)}`
    };
  }

  function getMsrpDiscountPct(item) {
    if (!item.msrp || item.msrp <= item.price) return 0;
    return Math.round(((item.msrp - item.price) / item.msrp) * 100);
  }

  function timeAgoText(ts) {
    const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (s < 3) return 'Updated just now';
    if (s < 60) return `Updated ${s}s ago`;
    const m = Math.floor(s / 60);
    return `Updated ${m}m ago`;
  }

  function categoryLabel(catId) {
    const found = Catalog.CATEGORIES.find((c) => c.id === catId);
    return found ? found.label : 'Sports Gear';
  }

  function showToast(message, type = 'default') {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
      el.style.transition = 'opacity 200ms, transform 200ms';
      setTimeout(() => el.remove(), 220);
    }, 3400);
  }

  /* --------------------------------------------------------------------------
     Persistence (localStorage)
     -------------------------------------------------------------------------- */
  function loadLocalState() {
    try {
      const savedRaw = localStorage.getItem(STORAGE_KEY_SAVED);
      if (savedRaw) state.savedIds = new Set(JSON.parse(savedRaw));
      const bagRaw = localStorage.getItem(STORAGE_KEY_BAG);
      if (bagRaw) state.bagIds = JSON.parse(bagRaw).filter(Boolean);
    } catch (_) {
      // ignore storage errors
    }

    try {
      const itemsRaw = localStorage.getItem(STORAGE_KEY_ITEMS);
      if (itemsRaw) {
        const parsed = JSON.parse(itemsRaw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          state.items = parsed;
          return;
        }
      }
    } catch (_) {
      // ignore storage errors
    }
    state.items = Catalog.createSeedItems();
  }

  function saveLocalItems() {
    if (state.feedMode === 'sse') return; // server is source of truth
    try {
      localStorage.setItem(STORAGE_KEY_ITEMS, JSON.stringify(state.items));
    } catch (_) {
      // storage quota fallback
    }
  }

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_KEY_SAVED, JSON.stringify([...state.savedIds]));
      localStorage.setItem(STORAGE_KEY_BAG, JSON.stringify(state.bagIds));
    } catch (_) {
      // ignore
    }
  }

  /* --------------------------------------------------------------------------
     SVG Sparkline & Interactive Live Price Chart Generators
     -------------------------------------------------------------------------- */
  function renderSparklineSVG(item) {
    const history = item.priceHistory || [];
    if (history.length < 2) return '';
    const prices = history.map((h) => h.p);
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    const range = max - min || 1;
    const w = 66;
    const h = 24;
    const pad = 2;

    const pts = prices.map((p, i) => {
      const x = (i / (prices.length - 1)) * (w - pad * 2) + pad;
      const y = h - pad - ((p - min) / range) * (h - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });

    const delta = getDeltaInfo(item);
    const stroke = delta.dir === 'down' ? '#146C43' : delta.dir === 'up' ? '#B42318' : '#767C85';

    return `
      <svg class="sparkline-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
        <polyline fill="none" stroke="${stroke}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" points="${pts.join(' ')}" />
      </svg>
    `;
  }

  function renderMainChartSVG(item, height = 250) {
    const history = item.priceHistory || [];
    if (history.length < 2) {
      return '<div style="display:grid;place-items:center;height:100%;color:var(--ink-muted);font-size:13px;">Collecting live price ticks…</div>';
    }
    const prices = history.map((pt) => pt.p);
    const minRaw = Math.min(...prices, item.basePrice * 0.96);
    const maxRaw = Math.max(...prices, item.basePrice * 1.04);
    const padRange = Math.max(1, (maxRaw - minRaw) * 0.14);
    const min = minRaw - padRange;
    const max = maxRaw + padRange;
    const range = max - min || 1;

    const W = 760;
    const H = height;
    const padL = 62;
    const padR = 20;
    const padT = 18;
    const padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const coords = history.map((pt, i) => {
      const x = padL + (i / (history.length - 1)) * plotW;
      const y = padT + (1 - (pt.p - min) / range) * plotH;
      return { x, y, t: pt.t, p: pt.p };
    });

    const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
    const areaPath = `${linePath} L${coords[coords.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${coords[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`;

    const delta = getDeltaInfo(item);
    const stroke = delta.dir === 'up' ? '#B42318' : '#184E3A';
    const fill = delta.dir === 'up' ? 'rgba(180,35,24,0.08)' : 'rgba(24,78,58,0.09)';

    const gridLines = [];
    for (let i = 0; i <= 4; i++) {
      const val = min + (range * i) / 4;
      const y = padT + (1 - i / 4) * plotH;
      gridLines.push(`
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="#E4E1D9" stroke-dasharray="3 4" />
        <text x="${padL - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#767C85" font-size="11" font-family="JetBrains Mono, monospace">${fmtUSD(val)}</text>
      `);
    }

    const baseY = padT + (1 - (item.basePrice - min) / range) * plotH;
    const lastPt = coords[coords.length - 1];
    const startLabel = new Date(history[0].t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const midLabel = new Date(history[Math.floor(history.length / 2)].t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const endLabel = new Date(history[history.length - 1].t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

    return `
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Real-time price history for ${escapeHtml(item.title)}">
        <g transform="translate(${W - padR - 206}, 10)">
          <line x1="0" y1="0" x2="18" y2="0" stroke="#9CA3AF" stroke-width="1.5" stroke-dasharray="4 3" />
          <text x="24" y="4" fill="#525860" font-size="11" font-weight="500" font-family="Inter, sans-serif">Fair market avg (${fmtUSD(item.basePrice)})</text>
        </g>
        ${gridLines.join('')}
        <line x1="${padL}" y1="${baseY.toFixed(1)}" x2="${W - padR}" y2="${baseY.toFixed(1)}" stroke="#9CA3AF" stroke-width="1" stroke-dasharray="5 5" />
        <path d="${areaPath}" fill="${fill}" />
        <path d="${linePath}" fill="none" stroke="${stroke}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
        <circle cx="${lastPt.x.toFixed(1)}" cy="${lastPt.y.toFixed(1)}" r="5" fill="${stroke}" stroke="#FFFFFF" stroke-width="2" />
        <text x="${padL}" y="${H - 10}" fill="#767C85" font-size="11" font-family="JetBrains Mono, monospace">${startLabel}</text>
        <text x="${padL + plotW / 2}" y="${H - 10}" text-anchor="middle" fill="#767C85" font-size="11" font-family="JetBrains Mono, monospace">${midLabel}</text>
        <text x="${W - padR}" y="${H - 10}" text-anchor="end" fill="#767C85" font-size="11" font-family="JetBrains Mono, monospace">${endLabel}</text>
      </svg>
    `;
  }

  /* --------------------------------------------------------------------------
     Real-Time Price Engine (SSE with seamless local fallback)
     -------------------------------------------------------------------------- */
  function triggerFlash(id, dir) {
    const prev = state.flashes.get(id);
    if (prev && prev.timer) clearTimeout(prev.timer);
    const timer = setTimeout(() => {
      state.flashes.delete(id);
      document.querySelectorAll(`[data-price-flash="${id}"]`).forEach((el) => {
        el.classList.remove('flash-up', 'flash-down');
      });
    }, 900);
    state.flashes.set(id, { dir, timer });
  }

  function applyLiveUpdates(updates, timestamp) {
    if (!Array.isArray(updates) || updates.length === 0) return;
    let bagChanged = false;
    const updatedIds = [];

    updates.forEach((nextItem) => {
      const idx = state.items.findIndex((x) => x.id === nextItem.id);
      if (idx === -1) return;
      const oldPrice = state.items[idx].price;
      const dir = nextItem.price < oldPrice ? 'down' : nextItem.price > oldPrice ? 'up' : null;
      state.items[idx] = nextItem;
      updatedIds.push(nextItem.id);
      if (dir) triggerFlash(nextItem.id, dir);
      if (state.bagIds.includes(nextItem.id)) bagChanged = true;
    });

    state.lastTickAt = timestamp || Date.now();
    saveLocalItems();

    // Update ticker & targeted DOM nodes without resetting scroll or forms
    renderTicker();
    updateAgeLabel();

    updatedIds.forEach((id) => {
      const item = getItem(id);
      if (!item) return;
      patchLiveItemDOM(item);
    });

    if (state.route === 'market') {
      patchMarketSummaryDOM();
      const sel = state.marketSelectedId || (state.items[0] && state.items[0].id);
      if (sel && updatedIds.includes(sel)) {
        const chartEl = document.getElementById('market-live-chart');
        const chartPriceEl = document.getElementById('market-chart-price');
        const item = getItem(sel);
        if (chartEl && item) chartEl.innerHTML = renderMainChartSVG(item, 250);
        if (chartPriceEl && item) chartPriceEl.textContent = fmtUSD(item.price);
      }
    }

    if (state.route === 'item' && state.routeParam && updatedIds.includes(state.routeParam)) {
      const chartEl = document.getElementById('detail-live-chart');
      const item = getItem(state.routeParam);
      if (chartEl && item) chartEl.innerHTML = renderMainChartSVG(item, 210);
    }

    if (bagChanged && document.getElementById('bag-drawer').classList.contains('open')) {
      renderBag();
    }
  }

  function patchLiveItemDOM(item) {
    const delta = getDeltaInfo(item);
    const disc = getMsrpDiscountPct(item);
    const flash = state.flashes.get(item.id);
    const flashClass = flash ? (flash.dir === 'down' ? 'flash-down' : 'flash-up') : '';

    document.querySelectorAll(`[data-price-value="${item.id}"]`).forEach((el) => {
      el.textContent = fmtUSD(item.price);
    });

    document.querySelectorAll(`[data-price-flash="${item.id}"]`).forEach((el) => {
      el.classList.remove('flash-up', 'flash-down');
      if (flashClass) {
        // force reflow for crisp repeat flash
        void el.offsetWidth;
        el.classList.add(flashClass);
      }
    });

    document.querySelectorAll(`[data-delta-pill="${item.id}"]`).forEach((el) => {
      el.className = `delta-pill ${delta.dir}`;
      el.textContent = delta.label;
    });

    document.querySelectorAll(`[data-delta-dollar="${item.id}"]`).forEach((el) => {
      el.textContent = delta.dollarLabel;
      el.style.color = delta.dir === 'down' ? 'var(--down)' : delta.dir === 'up' ? 'var(--up)' : 'var(--ink-muted)';
    });

    document.querySelectorAll(`[data-msrp-off="${item.id}"]`).forEach((el) => {
      el.textContent = disc > 0 ? `${disc}% off retail` : 'Live market price';
    });

    document.querySelectorAll(`[data-sparkline="${item.id}"]`).forEach((el) => {
      el.innerHTML = renderSparklineSVG(item);
    });
  }

  function runLocalMarketTick(forceAll = false) {
    const eligible = state.items.filter((it) => !it.sold && it.dynamicPricing !== false);
    if (eligible.length === 0) return;

    const picked = forceAll
      ? eligible
      : [...eligible].sort(() => Math.random() - 0.5).slice(0, Math.min(3, eligible.length));

    const updates = [];
    picked.forEach((it) => {
      const res = Catalog.stepItemPrice(it);
      if (res.changed) updates.push(res.item);
    });

    if (updates.length > 0) {
      applyLiveUpdates(updates, Date.now());
    }
  }

  function startLocalEngine() {
    stopLocalEngine();
    state.feedMode = 'local';
    updateFeedModeLabel();
    state.localTimer = setInterval(() => {
      if (state.liveEnabled) runLocalMarketTick(false);
    }, LIVE_INTERVAL_MS);
  }

  function stopLocalEngine() {
    if (state.localTimer) {
      clearInterval(state.localTimer);
      state.localTimer = null;
    }
  }

  async function tryConnectBackendSSE() {
    // Skip API probe on static hosts (file://, srcdoc, or GitHub Pages)
    if (
      !window.location.protocol.startsWith('http') ||
      window.location.hostname.endsWith('.github.io')
    ) {
      startLocalEngine();
      return;
    }

    try {
      const res = await fetch('/api/items', { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error('No backend API');
      const data = await res.json();
      if (Array.isArray(data.items) && data.items.length > 0) {
        state.items = data.items;
        state.feedMode = 'sse';
        updateFeedModeLabel();
        renderTicker();
        renderCurrentRoute();
      } else {
        throw new Error('Empty API items');
      }

      const es = new EventSource('/api/stream');
      state.eventSource = es;

      es.addEventListener('price-tick', (ev) => {
        if (!state.liveEnabled) return;
        try {
          const payload = JSON.parse(ev.data);
          applyLiveUpdates(payload.updates, payload.ts);
        } catch (_) {
          // ignore malformed tick
        }
      });

      es.addEventListener('catalog-sync', (ev) => {
        try {
          const payload = JSON.parse(ev.data);
          if (Array.isArray(payload.items)) {
            state.items = payload.items;
            renderTicker();
            renderCurrentRoute();
          }
        } catch (_) {
          // ignore
        }
      });

      es.onerror = () => {
        // Keep local fallback alive seamlessly if SSE drops
        if (state.feedMode === 'sse') {
          es.close();
          state.eventSource = null;
          startLocalEngine();
        }
      };
    } catch (_) {
      startLocalEngine();
    }
  }

  function updateFeedModeLabel() {
    const footerEl = document.getElementById('footer-feed-mode');
    if (footerEl) {
      footerEl.textContent =
        state.feedMode === 'sse'
          ? 'Live server-pushed SSE price feed'
          : 'Real-time live price feed (2.5s ticks)';
    }
  }

  function updateAgeLabel() {
    const el = document.getElementById('ticker-age');
    if (el) el.textContent = state.liveEnabled ? timeAgoText(state.lastTickAt) : 'Feed paused';
  }

  /* --------------------------------------------------------------------------
     Persistent Top Ticker Bar
     -------------------------------------------------------------------------- */
  function renderTicker() {
    const container = document.getElementById('ticker-items');
    if (!container) return;

    const liveItems = state.items.filter((it) => !it.sold);
    const sig = liveItems.map((it) => it.id).join('|');
    if (container.dataset.sig !== sig) {
      const buildRow = (item) => {
        const delta = getDeltaInfo(item);
        const shortName = item.title.split(' ').slice(0, 3).join(' ');
        return `
          <button type="button" class="ticker-item" data-open-item="${escapeHtml(item.id)}" title="${escapeHtml(item.title)} — ${fmtUSD(item.price)}">
            <span class="ticker-item-name">${escapeHtml(shortName)}</span>
            <span class="ticker-item-price" data-price-value="${escapeHtml(item.id)}">${fmtUSD(item.price)}</span>
            <span class="ticker-delta ${delta.dir}" data-ticker-delta="${escapeHtml(item.id)}">${delta.label}</span>
          </button>
        `;
      };
      const rowHtml = liveItems.map(buildRow).join('');
      // Duplicate once for a seamless -50% infinite marquee loop
      container.innerHTML = rowHtml + rowHtml;
      container.dataset.sig = sig;
      container.querySelectorAll('[data-open-item]').forEach((btn) => {
        btn.addEventListener('click', () => navigate(`item/${btn.dataset.openItem}`));
      });
    } else {
      liveItems.forEach((item) => {
        const delta = getDeltaInfo(item);
        container.querySelectorAll(`[data-price-value="${item.id}"]`).forEach((el) => {
          el.textContent = fmtUSD(item.price);
        });
        container.querySelectorAll(`[data-ticker-delta="${item.id}"]`).forEach((el) => {
          el.className = `ticker-delta ${delta.dir}`;
          el.textContent = delta.label;
        });
      });
    }

    const dot = document.getElementById('live-dot');
    const statusText = document.getElementById('live-status-text');
    const toggleBtn = document.getElementById('btn-toggle-live');
    if (dot) dot.classList.toggle('paused', !state.liveEnabled);
    if (statusText) statusText.textContent = state.liveEnabled ? 'Live Prices' : 'Paused';
    if (toggleBtn) {
      toggleBtn.textContent = state.liveEnabled ? 'Pause' : 'Resume';
      toggleBtn.setAttribute('aria-pressed', String(state.liveEnabled));
    }
  }

  /* --------------------------------------------------------------------------
     Header Badges & Bag Drawer
     -------------------------------------------------------------------------- */
  function updateHeaderCounts() {
    const savedEl = document.getElementById('saved-count');
    const bagEl = document.getElementById('bag-count');
    const bagHeaderEl = document.getElementById('bag-header-count');
    if (savedEl) savedEl.textContent = String(state.savedIds.size);
    if (bagEl) bagEl.textContent = String(state.bagIds.length);
    if (bagHeaderEl) bagHeaderEl.textContent = `(${state.bagIds.length})`;
  }

  function openBag() {
    renderBag();
    document.body.classList.add('drawer-open');
    document.getElementById('drawer-backdrop').classList.add('open');
    const drawer = document.getElementById('bag-drawer');
    drawer.classList.add('open');
    drawer.setAttribute('aria-hidden', 'false');
  }

  function closeBag() {
    document.body.classList.remove('drawer-open');
    document.getElementById('drawer-backdrop').classList.remove('open');
    const drawer = document.getElementById('bag-drawer');
    drawer.classList.remove('open');
    drawer.setAttribute('aria-hidden', 'true');
  }

  function renderBag() {
    const body = document.getElementById('bag-body');
    const footer = document.getElementById('bag-footer');
    if (!body || !footer) return;

    const bagItems = state.bagIds.map((id) => getItem(id)).filter((it) => it && !it.sold);
    state.bagIds = bagItems.map((it) => it.id);
    updateHeaderCounts();

    if (bagItems.length === 0) {
      body.innerHTML = `
        <div class="empty-state" style="border:none; padding: 48px 12px;">
          <h3>Your bag is empty</h3>
          <p>Browse verified sports gear and athletic apparel with live market pricing.</p>
          <button type="button" class="btn btn-primary btn-sm" id="bag-browse-btn">Browse Marketplace</button>
        </div>
      `;
      footer.innerHTML = '';
      const browseBtn = document.getElementById('bag-browse-btn');
      if (browseBtn) browseBtn.addEventListener('click', () => { closeBag(); navigate('marketplace'); });
      return;
    }

    const subtotal = bagItems.reduce((sum, it) => sum + Number(it.price), 0);
    const shipping = subtotal >= 120 ? 0 : 9.95;
    const total = subtotal + shipping;

    body.innerHTML = bagItems
      .map((item) => {
        const delta = getDeltaInfo(item);
        return `
          <div class="bag-item">
            <img src="${escapeHtml(resolveImage(item.image))}" alt="${escapeHtml(item.title)}" />
            <div style="display:flex; flex-direction:column; gap:4px;">
              <div style="display:flex; justify-content:space-between; gap:8px;">
                <a href="#item/${escapeHtml(item.id)}" class="table-item-title" data-bag-link>${escapeHtml(item.title)}</a>
                <span class="mono" style="font-weight:600; font-size:14px;" data-price-value="${escapeHtml(item.id)}">${fmtUSD(item.price)}</span>
              </div>
              <div class="table-item-meta">${escapeHtml(item.brand)} &middot; ${escapeHtml(item.size)} &middot; ${escapeHtml(item.condition)}</div>
              <div style="display:flex; align-items:center; justify-content:space-between; margin-top:4px;">
                <span class="delta-pill ${delta.dir}" data-delta-pill="${escapeHtml(item.id)}">${delta.label}</span>
                <button type="button" style="font-size:12.5px; color:var(--danger); font-weight:500;" data-remove-bag="${escapeHtml(item.id)}">Remove</button>
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    footer.innerHTML = `
      <div class="summary-line"><span>Subtotal (live prices)</span><span class="mono">${fmtUSD(subtotal)}</span></div>
      <div class="summary-line"><span>Shipping ${shipping === 0 ? '(Free over $120)' : ''}</span><span class="mono">${shipping === 0 ? 'Free' : fmtUSD(shipping)}</span></div>
      <div class="summary-line total"><span>Estimated Total</span><span class="mono">${fmtUSD(total)}</span></div>
      <p style="font-size:11.5px; color:var(--ink-muted);">Prices inside your bag sync live until checkout is locked in.</p>
      <button type="button" class="btn btn-primary btn-lg btn-block" id="bag-checkout-btn">Lock In Live Price &amp; Checkout</button>
    `;

    body.querySelectorAll('[data-remove-bag]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.bagIds = state.bagIds.filter((id) => id !== btn.dataset.removeBag);
        savePrefs();
        renderBag();
        showToast('Removed item from bag.');
      });
    });

    body.querySelectorAll('[data-bag-link]').forEach((a) => {
      a.addEventListener('click', () => closeBag());
    });

    document.getElementById('bag-checkout-btn').addEventListener('click', async () => {
      const count = bagItems.length;
      const lockedTotal = fmtUSD(total);
      for (const it of bagItems) {
        await updateItemRemoteOrLocal(it.id, { sold: true, dynamicPricing: false });
      }
      state.bagIds = [];
      savePrefs();
      closeBag();
      renderTicker();
      renderCurrentRoute();
      showToast(`Order confirmed for ${count} item${count > 1 ? 's' : ''} at ${lockedTotal}!`, 'success');
    });
  }

  /* --------------------------------------------------------------------------
     Data Mutations (API-aware with local fallback)
     -------------------------------------------------------------------------- */
  async function createItemRemoteOrLocal(newItemPayload) {
    if (state.feedMode === 'sse') {
      try {
        const res = await fetch('/api/items', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(newItemPayload)
        });
        if (res.ok) {
          const data = await res.json();
          state.items.unshift(data.item);
          return data.item;
        }
        if (res.status === 400) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || 'Listing rejected');
        }
        // If blocked by read-only proxy (403/405), fall back to local store seamlessly
      } catch (err) {
        if (err && err.message && !String(err).includes('TypeError') && err.message !== 'Failed to fetch') {
          throw err;
        }
      }
    }

    const base = Catalog.roundMarketPrice(Number(newItemPayload.price));
    const now = Date.now();
    const item = {
      ...newItemPayload,
      id: `fh-user-${now}`,
      basePrice: base,
      price: base,
      openPrice: base,
      prevPrice: base,
      minPrice: Catalog.roundMarketPrice(Math.max(5, base * 0.88)),
      maxPrice: Catalog.roundMarketPrice(base * 1.12),
      volatility: Math.max(0.45, Number((base * 0.012).toFixed(2))),
      demand: 'High',
      isUserListing: true,
      sold: false,
      priceHistory: Array.from({ length: 12 }, (_, idx) => ({
        t: now - (11 - idx) * 60000,
        p: Catalog.roundMarketPrice(base * (1 + Math.sin(idx * 0.8) * 0.012))
      })),
      listedAt: new Date(now).toISOString(),
      lastUpdated: now
    };
    item.priceHistory[item.priceHistory.length - 1].p = base;
    state.items.unshift(item);
    try { localStorage.setItem(STORAGE_KEY_ITEMS, JSON.stringify(state.items)); } catch (_) {}
    return item;
  }

  async function updateItemRemoteOrLocal(id, patch) {
    if (state.feedMode === 'sse') {
      try {
        const res = await fetch(`/api/items/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch)
        });
        if (res.ok) {
          const data = await res.json();
          const idx = state.items.findIndex((it) => it.id === id);
          if (idx !== -1) state.items[idx] = data.item;
          return data.item;
        }
      } catch (_) {
        // fall through to local update
      }
    }
    const idx = state.items.findIndex((it) => it.id === id);
    if (idx === -1) return null;
    const current = state.items[idx];
    const next = { ...current, ...patch };
    if (patch.price !== undefined) {
      const p = Catalog.roundMarketPrice(Number(patch.price));
      next.price = p;
      next.basePrice = p;
      next.minPrice = Catalog.roundMarketPrice(Math.max(5, p * 0.88));
      next.maxPrice = Catalog.roundMarketPrice(p * 1.12);
      next.priceHistory = [...(current.priceHistory || []).slice(-29), { t: Date.now(), p }];
    }
    state.items[idx] = next;
    try { localStorage.setItem(STORAGE_KEY_ITEMS, JSON.stringify(state.items)); } catch (_) {}
    return next;
  }

  async function deleteItemRemoteOrLocal(id) {
    if (state.feedMode === 'sse') {
      try {
        await fetch(`/api/items/${encodeURIComponent(id)}`, { method: 'DELETE' });
      } catch (_) {
        // fall through to local delete
      }
    }
    state.items = state.items.filter((it) => it.id !== id);
    state.bagIds = state.bagIds.filter((x) => x !== id);
    state.savedIds.delete(id);
    try { localStorage.setItem(STORAGE_KEY_ITEMS, JSON.stringify(state.items)); } catch (_) {}
    savePrefs();
  }

  /* --------------------------------------------------------------------------
     Shared Reusable Product Card Component
     -------------------------------------------------------------------------- */
  function renderProductCard(item) {
    const isSaved = state.savedIds.has(item.id);
    const inBag = state.bagIds.includes(item.id);
    const delta = getDeltaInfo(item);
    const disc = getMsrpDiscountPct(item);

    return `
      <article class="product-card" data-card-id="${escapeHtml(item.id)}">
        <div class="card-media" data-open-item="${escapeHtml(item.id)}">
          <img src="${escapeHtml(resolveImage(item.image))}" alt="${escapeHtml(item.title)}" loading="lazy" />
          <div class="card-badges">
            <span class="badge badge-condition">${escapeHtml(item.condition)}</span>
            ${item.isUserListing ? '<span class="badge badge-user">Community Listing</span>' : ''}
            ${item.sold ? '<span class="badge badge-sold">Sold</span>' : ''}
          </div>
          <button type="button" class="save-btn ${isSaved ? 'saved' : ''}" data-toggle-save="${escapeHtml(item.id)}" aria-label="${isSaved ? 'Remove from saved' : 'Save item'}" aria-pressed="${isSaved}">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="${isSaved ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" />
            </svg>
          </button>
        </div>

        <div class="card-body">
          <div class="card-meta-row">
            <span>${escapeHtml(item.brand)}</span>
            <span>${escapeHtml(item.sport)}</span>
          </div>
          <h3 class="card-title" data-open-item="${escapeHtml(item.id)}">${escapeHtml(item.title)}</h3>
          <p class="card-desc">${escapeHtml(item.description)}</p>

          <div class="card-footer">
            <div class="price-row">
              <div class="price-block">
                <div class="price-main-wrap" data-price-flash="${escapeHtml(item.id)}">
                  <span class="price-current" data-price-value="${escapeHtml(item.id)}">${fmtUSD(item.price)}</span>
                  ${item.msrp > item.price ? `<span class="price-msrp">${fmtUSD(item.msrp)}</span>` : ''}
                </div>
                <div class="price-subline">
                  <span class="delta-pill ${delta.dir}" data-delta-pill="${escapeHtml(item.id)}">${delta.label}</span>
                  <span data-msrp-off="${escapeHtml(item.id)}">${disc > 0 ? `${disc}% off retail` : 'Fixed price'}</span>
                </div>
              </div>
              <div data-sparkline="${escapeHtml(item.id)}">${renderSparklineSVG(item)}</div>
            </div>

            <div class="card-actions">
              <button type="button" class="btn btn-primary btn-sm" style="flex:1;" data-add-bag="${escapeHtml(item.id)}" ${item.sold ? 'disabled' : ''}>
                ${item.sold ? 'Sold' : inBag ? 'In Bag' : 'Add to Bag'}
              </button>
              <button type="button" class="btn btn-secondary btn-sm" data-open-item="${escapeHtml(item.id)}">View</button>
            </div>
          </div>
        </div>
      </article>
    `;
  }

  function bindCardEvents(root) {
    root.querySelectorAll('[data-open-item]').forEach((el) => {
      el.addEventListener('click', () => navigate(`item/${el.dataset.openItem}`));
    });

    root.querySelectorAll('[data-toggle-save]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const id = btn.dataset.toggleSave;
        if (state.savedIds.has(id)) {
          state.savedIds.delete(id);
          btn.classList.remove('saved');
          btn.setAttribute('aria-pressed', 'false');
          btn.querySelector('svg').setAttribute('fill', 'none');
          showToast('Removed from saved gear.');
        } else {
          state.savedIds.add(id);
          btn.classList.add('saved');
          btn.setAttribute('aria-pressed', 'true');
          btn.querySelector('svg').setAttribute('fill', 'currentColor');
          showToast('Saved to your gear list.', 'success');
        }
        savePrefs();
        updateHeaderCounts();
        if (state.route === 'saved') renderCurrentRoute();
      });
    });

    root.querySelectorAll('[data-add-bag]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const id = btn.dataset.addBag;
        const item = getItem(id);
        if (!item || item.sold) return;
        if (!state.bagIds.includes(id)) {
          state.bagIds.push(id);
          savePrefs();
          updateHeaderCounts();
          btn.textContent = 'In Bag';
          showToast(`Added ${item.title} (${fmtUSD(item.price)}) to bag.`, 'success');
        }
        openBag();
      });
    });
  }

  /* --------------------------------------------------------------------------
     Filtering & Sorting Logic
     -------------------------------------------------------------------------- */
  function getFilteredItems(scope = 'all') {
    const q = state.filters.search.trim().toLowerCase();
    return state.items
      .filter((item) => {
        if (scope === 'apparel' && item.category !== 'apparel' && item.category !== 'footwear') return false;
        if (scope === 'equipment' && (item.category === 'apparel' || item.category === 'footwear')) return false;
        if (state.filters.category !== 'all' && item.category !== state.filters.category) return false;
        if (state.filters.condition !== 'all' && item.condition !== state.filters.condition) return false;
        if (state.filters.sport !== 'all' && item.sport !== state.filters.sport) return false;
        if (q) {
          const hay = `${item.title} ${item.brand} ${item.sport} ${item.description} ${item.category} ${item.size}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        switch (state.filters.sort) {
          case 'price-asc': return a.price - b.price;
          case 'price-desc': return b.price - a.price;
          case 'biggest-drop': return getDeltaInfo(a).pct - getDeltaInfo(b).pct;
          case 'biggest-gain': return getDeltaInfo(b).pct - getDeltaInfo(a).pct;
          case 'newest': return new Date(b.listedAt) - new Date(a.listedAt);
          default: return Number(b.isUserListing) - Number(a.isUserListing);
        }
      });
  }

  function renderFilterToolbar(scope = 'all') {
    const categories =
      scope === 'apparel'
        ? Catalog.CATEGORIES.filter((c) => ['all', 'apparel', 'footwear'].includes(c.id))
        : scope === 'equipment'
        ? Catalog.CATEGORIES.filter((c) => ['all', 'team-sports', 'racket-court', 'fitness'].includes(c.id))
        : Catalog.CATEGORIES;

    const availableSports = [...new Set(state.items.map((it) => it.sport))].sort();

    return `
      <div class="toolbar">
        <div class="toolbar-top">
          <div class="search-box">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <input type="search" id="filter-search" class="search-input" placeholder="Search gear, clothing, brands, or sports…" value="${escapeHtml(state.filters.search)}" aria-label="Search sports items" />
          </div>

          <div class="filter-selects">
            <select id="filter-sport" class="select-control" aria-label="Filter by sport">
              <option value="all">All Sports</option>
              ${availableSports.map((sp) => `<option value="${escapeHtml(sp)}" ${state.filters.sport === sp ? 'selected' : ''}>${escapeHtml(sp)}</option>`).join('')}
            </select>

            <select id="filter-condition" class="select-control" aria-label="Filter by condition">
              <option value="all">Any Condition</option>
              ${Catalog.CONDITIONS.map((c) => `<option value="${escapeHtml(c.id)}" ${state.filters.condition === c.id ? 'selected' : ''}>${escapeHtml(c.label)}</option>`).join('')}
            </select>

            <select id="filter-sort" class="select-control" aria-label="Sort items">
              <option value="featured" ${state.filters.sort === 'featured' ? 'selected' : ''}>Sort: Featured</option>
              <option value="price-asc" ${state.filters.sort === 'price-asc' ? 'selected' : ''}>Price: Low to High</option>
              <option value="price-desc" ${state.filters.sort === 'price-desc' ? 'selected' : ''}>Price: High to Low</option>
              <option value="biggest-drop" ${state.filters.sort === 'biggest-drop' ? 'selected' : ''}>Biggest Live Drop</option>
              <option value="biggest-gain" ${state.filters.sort === 'biggest-gain' ? 'selected' : ''}>Highest Live Gain</option>
              <option value="newest" ${state.filters.sort === 'newest' ? 'selected' : ''}>Newest Listed</option>
            </select>
          </div>
        </div>

        <div class="pill-row" role="tablist" aria-label="Category filter">
          ${categories
            .map(
              (cat) => `
              <button type="button" class="filter-pill ${state.filters.category === cat.id ? 'active' : ''}" data-category-pill="${escapeHtml(cat.id)}">
                ${escapeHtml(cat.label)}
              </button>`
            )
            .join('')}
        </div>
      </div>
    `;
  }

  function bindToolbarEvents(scope) {
    const searchEl = document.getElementById('filter-search');
    const sportEl = document.getElementById('filter-sport');
    const condEl = document.getElementById('filter-condition');
    const sortEl = document.getElementById('filter-sort');

    const rerenderGrid = () => {
      const gridWrap = document.getElementById('catalog-grid-wrap');
      const countEl = document.getElementById('catalog-count');
      if (!gridWrap) return;
      const items = getFilteredItems(scope);
      if (countEl) countEl.textContent = `${items.length} item${items.length === 1 ? '' : 's'} shown`;
      if (items.length === 0) {
        gridWrap.innerHTML = `
          <div class="empty-state">
            <h3>No matching sports gear found</h3>
            <p>Try clearing your filters or list your own sports equipment or athletic clothing.</p>
            <div style="display:flex; gap:10px; flex-wrap:wrap; justify-content:center;">
              <button type="button" class="btn btn-secondary btn-sm" id="reset-filters-btn">Clear Filters</button>
              <a href="#sell" class="btn btn-primary btn-sm">List an Item</a>
            </div>
          </div>
        `;
        const resetBtn = document.getElementById('reset-filters-btn');
        if (resetBtn) {
          resetBtn.addEventListener('click', () => {
            state.filters = { search: '', category: 'all', condition: 'all', sport: 'all', sort: 'featured' };
            renderCurrentRoute();
          });
        }
      } else {
        gridWrap.innerHTML = `<div class="product-grid">${items.map(renderProductCard).join('')}</div>`;
        bindCardEvents(gridWrap);
      }
    };

    if (searchEl) searchEl.addEventListener('input', (e) => { state.filters.search = e.target.value; rerenderGrid(); });
    if (sportEl) sportEl.addEventListener('change', (e) => { state.filters.sport = e.target.value; rerenderGrid(); });
    if (condEl) condEl.addEventListener('change', (e) => { state.filters.condition = e.target.value; rerenderGrid(); });
    if (sortEl) sortEl.addEventListener('change', (e) => { state.filters.sort = e.target.value; rerenderGrid(); });

    document.querySelectorAll('[data-category-pill]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filters.category = btn.dataset.categoryPill;
        document.querySelectorAll('[data-category-pill]').forEach((b) => b.classList.toggle('active', b === btn));
        rerenderGrid();
      });
    });
  }

  /* --------------------------------------------------------------------------
     Views
     -------------------------------------------------------------------------- */
  function renderMarketplaceView(scope = 'all') {
    const main = document.getElementById('app-main');
    const items = getFilteredItems(scope);
    const activeListings = state.items.filter((it) => !it.sold).length;
    const avgSavings = Math.round(
      state.items.reduce((acc, it) => acc + getMsrpDiscountPct(it), 0) / Math.max(1, state.items.length)
    );

    const headerHtml =
      scope === 'all'
        ? `
          <section class="hero">
            <div class="hero-copy">
              <div class="hero-eyebrow">Verified Sports Exchange</div>
              <h1>Authentic sports gear &amp; apparel, priced in real time.</h1>
              <p class="hero-desc">
                Shop game-ready equipment, running shoes, and technical clothing—or list your own sports items in seconds with live condition-indexed pricing that adjusts with market demand.
              </p>
              <div class="hero-actions">
                <a href="#sell" class="btn btn-primary btn-lg">List a Sports Item</a>
                <a href="#market" class="btn btn-secondary btn-lg">View Live Market</a>
              </div>
              <div class="hero-meta">
                <div>
                  <div class="hero-stat-label">Active Listings</div>
                  <div class="hero-stat-value tabular">${activeListings}</div>
                </div>
                <div>
                  <div class="hero-stat-label">Avg. Below Retail</div>
                  <div class="hero-stat-value tabular">${avgSavings}% off MSRP</div>
                </div>
                <div>
                  <div class="hero-stat-label">Price Feed</div>
                  <div class="hero-stat-value">Every 2.5s</div>
                </div>
              </div>
            </div>
            <div class="hero-media">
              <img src="${escapeHtml(resolveImage('assets/hero.jpg'))}" alt="Curated studio arrangement of athletic running jacket, road running shoes, basketball, and graphite tennis racket" />
            </div>
          </section>
        `
        : scope === 'apparel'
        ? `
          <div class="page-header">
            <div>
              <div class="page-header-eyebrow">Clothing &amp; Footwear</div>
              <h1>Athletic Apparel</h1>
              <p class="page-header-desc">Performance windbreakers, training tracksuits, technical running shorts, and road footwear—inspected for fabric integrity and priced realistically below retail.</p>
            </div>
            <a href="#sell" class="btn btn-primary">Sell Athletic Apparel</a>
          </div>
        `
        : `
          <div class="page-header">
            <div>
              <div class="page-header-eyebrow">Sports Hardware</div>
              <h1>Equipment &amp; Gear</h1>
              <p class="page-header-desc">Game-ready basketballs, braided graphite tennis rackets, and adjustable strength equipment with transparent condition grading and real-time market updates.</p>
            </div>
            <a href="#sell" class="btn btn-primary">Sell Sports Equipment</a>
          </div>
        `;

    main.innerHTML = `
      <div class="container view-enter">
        ${headerHtml}

        <div class="section-header">
          <div>
            <h2 class="section-title">${scope === 'all' ? 'Marketplace Listings' : scope === 'apparel' ? 'Curated Sportswear' : 'Performance Equipment'}</h2>
            <p class="section-subtitle" id="catalog-count">${items.length} item${items.length === 1 ? '' : 's'} shown &middot; Prices update live every 2.5s</p>
          </div>
        </div>

        ${renderFilterToolbar(scope)}

        <div id="catalog-grid-wrap">
          ${
            items.length === 0
              ? `<div class="empty-state"><h3>No matching sports gear</h3><p>Adjust your search filters or list a new sports item.</p></div>`
              : `<div class="product-grid">${items.map(renderProductCard).join('')}</div>`
          }
        </div>
      </div>
    `;

    bindToolbarEvents(scope);
    const wrap = document.getElementById('catalog-grid-wrap');
    if (wrap) bindCardEvents(wrap);
  }

  function computeMarketStats() {
    const active = state.items.filter((it) => !it.sold);
    const list = active.length ? active : state.items;
    const avgPct = list.reduce((s, it) => s + getDeltaInfo(it).pct, 0) / Math.max(1, list.length);
    const sortedByPct = [...list].sort((a, b) => getDeltaInfo(a).pct - getDeltaInfo(b).pct);
    const biggestDrop = sortedByPct[0];
    const biggestGain = sortedByPct[sortedByPct.length - 1];
    const totalValue = list.reduce((s, it) => s + it.price, 0);
    return { activeCount: active.length, avgPct, biggestDrop, biggestGain, totalValue };
  }

  function patchMarketSummaryDOM() {
    const stats = computeMarketStats();
    const avgEl = document.getElementById('mkt-avg-change');
    const dropEl = document.getElementById('mkt-biggest-drop');
    const gainEl = document.getElementById('mkt-biggest-gain');
    const valEl = document.getElementById('mkt-total-val');
    if (avgEl) avgEl.textContent = `${stats.avgPct >= 0 ? '+' : ''}${stats.avgPct.toFixed(2)}%`;
    if (dropEl && stats.biggestDrop) dropEl.textContent = `${getDeltaInfo(stats.biggestDrop).label}`;
    if (gainEl && stats.biggestGain) gainEl.textContent = `${getDeltaInfo(stats.biggestGain).label}`;
    if (valEl) valEl.textContent = fmtUSD(stats.totalValue);
  }

  function renderMarketView() {
    const main = document.getElementById('app-main');
    const stats = computeMarketStats();
    const selected = getItem(state.marketSelectedId) || state.items[0];
    if (selected) state.marketSelectedId = selected.id;

    main.innerHTML = `
      <div class="container view-enter">
        <div class="page-header">
          <div>
            <div class="page-header-eyebrow">Real-Time Exchange</div>
            <h1>Live Market Watch</h1>
            <p class="page-header-desc">Track realistic condition-adjusted resale prices updating live across all sports categories. Select any item below to inspect its live session trend.</p>
          </div>
          <div style="display:flex; gap:10px; flex-wrap:wrap;">
            <button type="button" class="btn btn-secondary" id="mkt-force-tick">Trigger Price Tick</button>
            <a href="#sell" class="btn btn-primary">List a Sports Item</a>
          </div>
        </div>

        <div class="summary-strip">
          <div class="summary-card">
            <div class="summary-label">Session Index Move</div>
            <div class="summary-value mono" id="mkt-avg-change">${stats.avgPct >= 0 ? '+' : ''}${stats.avgPct.toFixed(2)}%</div>
            <div class="summary-sub">Across ${stats.activeCount} active sports listings</div>
          </div>
          <div class="summary-card">
            <div class="summary-label">Best Live Drop</div>
            <div class="summary-value mono" style="color:var(--down);" id="mkt-biggest-drop">${stats.biggestDrop ? getDeltaInfo(stats.biggestDrop).label : '—'}</div>
            <div class="summary-sub">${stats.biggestDrop ? escapeHtml(stats.biggestDrop.title) : '—'}</div>
          </div>
          <div class="summary-card">
            <div class="summary-label">Strongest Surge</div>
            <div class="summary-value mono" style="color:var(--up);" id="mkt-biggest-gain">${stats.biggestGain ? getDeltaInfo(stats.biggestGain).label : '—'}</div>
            <div class="summary-sub">${stats.biggestGain ? escapeHtml(stats.biggestGain.title) : '—'}</div>
          </div>
          <div class="summary-card">
            <div class="summary-label">Total Catalog Value</div>
            <div class="summary-value mono" id="mkt-total-val">${fmtUSD(stats.totalValue)}</div>
            <div class="summary-sub">Live sum of active inventory</div>
          </div>
        </div>

        ${
          selected
            ? `
          <div class="chart-panel">
            <div class="chart-panel-header">
              <div>
                <div style="font-size:12px; font-weight:600; text-transform:uppercase; letter-spacing:0.06em; color:var(--accent);">${escapeHtml(selected.brand)} &middot; ${escapeHtml(selected.sport)}</div>
                <h2 style="font-size:21px; margin-top:4px;">${escapeHtml(selected.title)}</h2>
                <div style="display:flex; align-items:center; gap:10px; margin-top:6px;">
                  <span class="mono" style="font-size:22px; font-weight:600;" id="market-chart-price">${fmtUSD(selected.price)}</span>
                  <span class="delta-pill ${getDeltaInfo(selected).dir}" data-delta-pill="${escapeHtml(selected.id)}">${getDeltaInfo(selected).label}</span>
                  <span style="font-size:12.5px; color:var(--ink-muted);">MSRP ${fmtUSD(selected.msrp)}</span>
                </div>
              </div>
              <div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
                <select id="market-item-select" class="select-control" aria-label="Select item chart">
                  ${state.items.map((it) => `<option value="${escapeHtml(it.id)}" ${it.id === selected.id ? 'selected' : ''}>${escapeHtml(it.title)}</option>`).join('')}
                </select>
                <a href="#item/${escapeHtml(selected.id)}" class="btn btn-secondary btn-sm">Open Listing</a>
              </div>
            </div>
            <div class="chart-container" id="market-live-chart">${renderMainChartSVG(selected, 250)}</div>
          </div>
        `
            : ''
        }

        <div class="market-table-wrap">
          <table class="market-table">
            <thead>
              <tr>
                <th>Sports Item</th>
                <th>Condition</th>
                <th>Retail MSRP</th>
                <th>Live Price</th>
                <th>Session Change</th>
                <th>Trend</th>
                <th>Demand</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              ${state.items
                .map((item) => {
                  const delta = getDeltaInfo(item);
                  return `
                  <tr>
                    <td>
                      <div class="table-item-cell" data-open-item="${escapeHtml(item.id)}">
                        <img class="table-thumb" src="${escapeHtml(resolveImage(item.image))}" alt="${escapeHtml(item.title)}" />
                        <div>
                          <div class="table-item-title">${escapeHtml(item.title)}</div>
                          <div class="table-item-meta">${escapeHtml(item.brand)} &middot; ${escapeHtml(item.sport)}</div>
                        </div>
                      </div>
                    </td>
                    <td><span class="badge badge-condition">${escapeHtml(item.condition)}</span></td>
                    <td class="mono" style="color:var(--ink-muted);">${fmtUSD(item.msrp)}</td>
                    <td>
                      <span class="price-main-wrap" data-price-flash="${escapeHtml(item.id)}">
                        <strong class="mono" data-price-value="${escapeHtml(item.id)}">${fmtUSD(item.price)}</strong>
                      </span>
                    </td>
                    <td>
                      <span class="delta-pill ${delta.dir}" data-delta-pill="${escapeHtml(item.id)}">${delta.label}</span>
                      <div class="mono" style="font-size:11px; margin-top:3px; color:${delta.dir === 'down' ? 'var(--down)' : delta.dir === 'up' ? 'var(--up)' : 'var(--ink-muted)'};" data-delta-dollar="${escapeHtml(item.id)}">${delta.dollarLabel}</div>
                    </td>
                    <td data-sparkline="${escapeHtml(item.id)}">${renderSparklineSVG(item)}</td>
                    <td><span class="badge badge-soft">${escapeHtml(item.demand || 'Steady')}</span></td>
                    <td>
                      <button type="button" class="btn btn-secondary btn-sm" data-select-chart="${escapeHtml(item.id)}">Chart</button>
                    </td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById('mkt-force-tick').addEventListener('click', () => forceMarketTick());
    const selEl = document.getElementById('market-item-select');
    if (selEl) {
      selEl.addEventListener('change', (e) => {
        state.marketSelectedId = e.target.value;
        renderMarketView();
      });
    }
    main.querySelectorAll('[data-open-item]').forEach((el) => {
      el.addEventListener('click', () => navigate(`item/${el.dataset.openItem}`));
    });
    main.querySelectorAll('[data-select-chart]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.marketSelectedId = btn.dataset.selectChart;
        renderMarketView();
        window.scrollTo({ top: 120, behavior: 'smooth' });
      });
    });
  }

  function renderItemDetailView(id) {
    const main = document.getElementById('app-main');
    const item = getItem(id);
    if (!item) {
      main.innerHTML = `
        <div class="container view-enter">
          <div class="empty-state">
            <h3>Listing not found</h3>
            <p>This sports item may have been removed or the link is outdated.</p>
            <a href="#marketplace" class="btn btn-primary">Return to Marketplace</a>
          </div>
        </div>
      `;
      return;
    }

    const delta = getDeltaInfo(item);
    const disc = getMsrpDiscountPct(item);
    const isSaved = state.savedIds.has(item.id);
    const inBag = state.bagIds.includes(item.id);
    const offerFb = state.offerFeedback.get(item.id);
    const related = state.items.filter((x) => x.id !== item.id).slice(0, 4);

    main.innerHTML = `
      <div class="container view-enter">
        <nav class="breadcrumb" aria-label="Breadcrumb">
          <a href="#marketplace">Marketplace</a>
          <span>/</span>
          <a href="#${item.category === 'apparel' || item.category === 'footwear' ? 'apparel' : 'equipment'}">${escapeHtml(categoryLabel(item.category))}</a>
          <span>/</span>
          <span style="color:var(--ink); font-weight:500;">${escapeHtml(item.title)}</span>
        </nav>

        <div class="detail-layout">
          <div class="detail-gallery">
            <img src="${escapeHtml(resolveImage(item.image))}" alt="${escapeHtml(item.title)}" />
          </div>

          <div class="detail-info">
            <div>
              <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                <span class="badge badge-condition">${escapeHtml(item.condition)}</span>
                <span class="badge badge-soft">${escapeHtml(item.sport)}</span>
                ${item.isUserListing ? '<span class="badge badge-user">Community Listing</span>' : ''}
                ${item.sold ? '<span class="badge badge-sold">Sold</span>' : ''}
              </div>
              <h1 class="detail-title">${escapeHtml(item.title)}</h1>
              <p style="font-size:14px; color:var(--ink-muted); margin-top:4px;">${escapeHtml(item.brand)} &middot; Sold by <strong>${escapeHtml(item.seller)}</strong> (${escapeHtml(item.location)})</p>
            </div>

            <div class="detail-price-box">
              <div class="detail-price-row">
                <span class="detail-price-flash" data-price-flash="${escapeHtml(item.id)}">
                  <span class="detail-price" data-price-value="${escapeHtml(item.id)}">${fmtUSD(item.price)}</span>
                </span>
                ${item.msrp > item.price ? `<span class="price-msrp" style="font-size:15px;">${fmtUSD(item.msrp)}</span>` : ''}
                <span class="delta-pill ${delta.dir}" data-delta-pill="${escapeHtml(item.id)}">${delta.label}</span>
              </div>
              <div class="detail-compare">
                <span data-msrp-off="${escapeHtml(item.id)}">${disc > 0 ? `${disc}% off retail MSRP` : 'Fair market pricing'}</span>
                <span>&middot;</span>
                <span>Mode: <strong>${item.dynamicPricing !== false ? 'Live real-time pricing' : 'Fixed price'}</strong></span>
                <span>&middot;</span>
                <span>Demand: <strong>${escapeHtml(item.demand || 'High')}</strong></span>
              </div>
            </div>

            <p class="detail-description">${escapeHtml(item.description)}</p>

            <div class="specs-grid">
              <div class="spec-item"><div class="spec-label">Category</div><div class="spec-value">${escapeHtml(categoryLabel(item.category))}</div></div>
              <div class="spec-item"><div class="spec-label">Sport</div><div class="spec-value">${escapeHtml(item.sport)}</div></div>
              <div class="spec-item"><div class="spec-label">Size / Spec</div><div class="spec-value">${escapeHtml(item.size)}</div></div>
              <div class="spec-item"><div class="spec-label">Material / Build</div><div class="spec-value">${escapeHtml(item.material || 'Performance Grade')}</div></div>
            </div>

            <div style="display:flex; gap:10px; flex-wrap:wrap;">
              <button type="button" class="btn btn-primary btn-lg" style="flex:1;" id="detail-add-bag" ${item.sold ? 'disabled' : ''}>
                ${item.sold ? 'Item Sold' : inBag ? 'View in Bag' : 'Add to Bag — Live Price'}
              </button>
              <button type="button" class="btn btn-secondary btn-lg" id="detail-save-btn">
                ${isSaved ? 'Saved' : 'Save Item'}
              </button>
            </div>

            ${
              !item.sold
                ? `
              <div class="offer-box">
                <label for="offer-input" style="font-size:13px; font-weight:700;">Make a Realistic Offer</label>
                <p style="font-size:12.5px; color:var(--ink-secondary);">Sellers typically accept offers within 10% of the live market price (${fmtUSD(item.price * 0.9)}–${fmtUSD(item.price)}).</p>
                <div class="offer-row">
                  <div class="input-prefix-wrap" style="flex:1;">
                    <span class="input-prefix">$</span>
                    <input id="offer-input" type="number" step="0.50" min="1" class="input-control" placeholder="${(item.price * 0.92).toFixed(2)}" />
                  </div>
                  <button type="button" class="btn btn-secondary" id="submit-offer-btn">Submit Offer</button>
                </div>
                ${offerFb ? `<div class="offer-feedback ${offerFb.type}">${escapeHtml(offerFb.text)}</div>` : ''}
              </div>
            `
                : ''
            }
          </div>
        </div>

        <div class="chart-panel">
          <div class="chart-panel-header">
            <div>
              <h2 class="section-title">Live Session Price History</h2>
              <p class="section-subtitle">Updates automatically as realistic market demand shifts.</p>
            </div>
            <span class="badge badge-soft">Live 2.5s feed</span>
          </div>
          <div class="chart-container" style="height:220px;" id="detail-live-chart">${renderMainChartSVG(item, 210)}</div>
        </div>

        <section style="margin-top:36px;">
          <div class="section-header">
            <h2 class="section-title">More Sports Gear</h2>
            <a href="#marketplace" class="btn btn-ghost btn-sm">Browse all &rarr;</a>
          </div>
          <div class="product-grid" id="detail-related-grid">
            ${related.map(renderProductCard).join('')}
          </div>
        </section>
      </div>
    `;

    const addBtn = document.getElementById('detail-add-bag');
    if (addBtn) {
      addBtn.addEventListener('click', () => {
        if (item.sold) return;
        if (!state.bagIds.includes(item.id)) {
          state.bagIds.push(item.id);
          savePrefs();
          updateHeaderCounts();
          addBtn.textContent = 'View in Bag';
          showToast(`Added ${item.title} to bag.`, 'success');
        }
        openBag();
      });
    }

    const saveBtn = document.getElementById('detail-save-btn');
    if (saveBtn) {
      saveBtn.addEventListener('click', () => {
        if (state.savedIds.has(item.id)) {
          state.savedIds.delete(item.id);
          saveBtn.textContent = 'Save Item';
        } else {
          state.savedIds.add(item.id);
          saveBtn.textContent = 'Saved';
        }
        savePrefs();
        updateHeaderCounts();
      });
    }

    const offerBtn = document.getElementById('submit-offer-btn');
    if (offerBtn) {
      offerBtn.addEventListener('click', async () => {
        const val = Number(document.getElementById('offer-input').value);
        if (!Number.isFinite(val) || val <= 0) {
          state.offerFeedback.set(item.id, { type: 'rejected', text: 'Please enter a valid dollar offer.' });
          renderItemDetailView(item.id);
          return;
        }
        const ratio = val / item.price;
        if (ratio >= 0.90) {
          const acceptedPrice = Catalog.roundMarketPrice(Math.min(val, item.price));
          await updateItemRemoteOrLocal(item.id, { price: acceptedPrice, dynamicPricing: false });
          state.offerFeedback.set(item.id, {
            type: 'accepted',
            text: `Offer accepted at ${fmtUSD(acceptedPrice)}! Price locked for this listing—you can add it to your bag now.`
          });
          showToast(`Offer accepted at ${fmtUSD(acceptedPrice)}!`, 'success');
        } else if (ratio >= 0.78) {
          const counter = Catalog.roundMarketPrice(item.price * 0.94);
          state.offerFeedback.set(item.id, {
            type: 'counter',
            text: `Seller countered at ${fmtUSD(counter)}. Your offer was a bit below recent sales for ${item.condition} condition.`
          });
        } else {
          state.offerFeedback.set(item.id, {
            type: 'rejected',
            text: `Declined — ${fmtUSD(val)} is too far below realistic market value (${fmtUSD(item.price * 0.85)}–${fmtUSD(item.price)}).`
          });
        }
        renderItemDetailView(item.id);
      });
    }

    const relGrid = document.getElementById('detail-related-grid');
    if (relGrid) bindCardEvents(relGrid);
  }

  /* --------------------------------------------------------------------------
     Sell / List Your Sports Item View (with strict Sport Gatekeeper)
     -------------------------------------------------------------------------- */
  function renderSellView() {
    const main = document.getElementById('app-main');
    const d = state.sellDraft;
    const validation = Catalog.validateSportRelevance(d);
    const est = Catalog.estimateRealisticPrice({ category: d.category, condition: d.condition, msrp: d.msrp });
    const previewImg = d.uploadedDataUrl || d.image;

    main.innerHTML = `
      <div class="container view-enter">
        <div class="page-header">
          <div>
            <div class="page-header-eyebrow">Seller Studio</div>
            <h1>List Your Sports Item</h1>
            <p class="page-header-desc">Only sport-related equipment, footwear, and athletic clothing are accepted. Every new listing receives realistic pricing guidance and optional real-time market updates.</p>
          </div>
          <a href="#my-listings" class="btn btn-secondary">View My Listings</a>
        </div>

        <div class="sell-layout">
          <form class="form-card" id="sell-form" novalidate>
            <div class="gatekeeper-banner ${validation.status}" id="gatekeeper-banner" style="margin-bottom:20px;">
              <div style="font-size:16px; line-height:1.2;" id="gatekeeper-icon">${validation.status === 'verified' ? '✓' : validation.status === 'blocked' ? '✕' : '•'}</div>
              <div>
                <div class="gatekeeper-title" id="gatekeeper-title">
                  ${validation.status === 'verified' ? 'Verified Sport-Related Listing' : validation.status === 'blocked' ? 'Non-Sports Item Blocked' : 'Sport Relevance Check'}
                </div>
                <div id="gatekeeper-msg">${escapeHtml(validation.message)}</div>
              </div>
            </div>

            <div class="form-grid">
              <div class="field full">
                <label for="sell-title">Item Title *</label>
                <input id="sell-title" type="text" class="input-control" placeholder="e.g., Brooks Ghost 16 Running Shoes or Wilson Tennis Racket" value="${escapeHtml(d.title)}" required />
              </div>

              <div class="field">
                <label for="sell-category">Category *</label>
                <select id="sell-category" class="input-control">
                  ${Catalog.CATEGORIES.filter((c) => c.id !== 'all')
                    .map((c) => `<option value="${escapeHtml(c.id)}" ${d.category === c.id ? 'selected' : ''}>${escapeHtml(c.label)}</option>`)
                    .join('')}
                </select>
              </div>

              <div class="field">
                <label for="sell-sport">Sport / Activity *</label>
                <select id="sell-sport" class="input-control">
                  ${Catalog.SPORTS_LIST.map((sp) => `<option value="${escapeHtml(sp)}" ${d.sport === sp ? 'selected' : ''}>${escapeHtml(sp)}</option>`).join('')}
                </select>
              </div>

              <div class="field">
                <label for="sell-brand">Brand *</label>
                <input id="sell-brand" type="text" class="input-control" placeholder="e.g., Nike, Wilson, Patagonia" value="${escapeHtml(d.brand)}" required />
              </div>

              <div class="field">
                <label for="sell-condition">Condition *</label>
                <select id="sell-condition" class="input-control">
                  ${Catalog.CONDITIONS.map((c) => `<option value="${escapeHtml(c.id)}" ${d.condition === c.id ? 'selected' : ''}>${escapeHtml(c.label)}</option>`).join('')}
                </select>
              </div>

              <div class="field">
                <label for="sell-size">Size / Spec *</label>
                <input id="sell-size" type="text" class="input-control" placeholder="e.g., Men's M, US 10, Grip 4 3/8&quot;, Pair" value="${escapeHtml(d.size)}" required />
              </div>

              <div class="field">
                <label for="sell-material">Material / Key Feature</label>
                <input id="sell-material" type="text" class="input-control" placeholder="e.g., Ripstop nylon, Graphite frame" value="${escapeHtml(d.material)}" />
              </div>

              <div class="field">
                <label for="sell-msrp">Original Retail MSRP (USD)</label>
                <div class="input-prefix-wrap">
                  <span class="input-prefix">$</span>
                  <input id="sell-msrp" type="number" step="1" min="5" class="input-control" placeholder="${est.basisMsrp}" value="${escapeHtml(d.msrp)}" />
                </div>
                <span class="field-hint">Optional — used to show realistic savings.</span>
              </div>

              <div class="field">
                <label for="sell-price">Asking Price (USD) *</label>
                <div class="input-prefix-wrap">
                  <span class="input-prefix">$</span>
                  <input id="sell-price" type="number" step="0.25" min="5" class="input-control" placeholder="${est.mid.toFixed(2)}" value="${escapeHtml(d.price)}" required />
                </div>
                <div class="price-estimator" id="price-estimator">
                  <span>Realistic range: <strong class="mono">${fmtUSD(est.low)} – ${fmtUSD(est.high)}</strong></span>
                  <button type="button" style="text-decoration:underline; font-weight:600; font-size:12px;" id="apply-est-price">Use ${fmtUSD(est.mid)}</button>
                </div>
              </div>

              <div class="field full">
                <label for="sell-description">Detailed Description *</label>
                <textarea id="sell-description" class="textarea-control" placeholder="Describe fit, athletic use, wear level, sizing, and any notable details clearly (minimum 25 characters)…" required>${escapeHtml(d.description)}</textarea>
                <span class="field-hint" id="desc-count">${d.description.trim().length} / 25 min characters</span>
              </div>

              <div class="field full">
                <label>Product Photo *</label>
                <div class="dropzone" id="photo-dropzone" tabindex="0" role="button" aria-label="Upload product photo">
                  <p style="font-weight:600; font-size:14px;">Click to upload a photo or drag &amp; drop</p>
                  <p style="font-size:12.5px; color:var(--ink-muted); margin-top:4px;">JPG, PNG, or WebP &middot; Clear natural lighting recommended</p>
                  <input type="file" id="sell-photo-input" accept="image/*" hidden />
                </div>
                <p style="font-size:12px; color:var(--ink-muted); margin-top:8px;">Or pick a clean studio sample image:</p>
                <div class="studio-picker">
                  ${Catalog.STUDIO_SAMPLES.map(
                    (s) => `
                    <button type="button" class="studio-thumb-btn ${!d.uploadedDataUrl && d.image === s.url ? 'selected' : ''}" data-studio-sample="${escapeHtml(s.url)}" title="${escapeHtml(s.label)}">
                      <img src="${escapeHtml(resolveImage(s.url))}" alt="${escapeHtml(s.label)}" />
                    </button>`
                  ).join('')}
                </div>
              </div>

              <div class="field">
                <label for="sell-seller">Your Name *</label>
                <input id="sell-seller" type="text" class="input-control" placeholder="e.g., Jordan Rivera" value="${escapeHtml(d.seller)}" required />
              </div>

              <div class="field">
                <label for="sell-location">City, State *</label>
                <input id="sell-location" type="text" class="input-control" placeholder="e.g., Denver, CO" value="${escapeHtml(d.location)}" required />
              </div>

              <div class="field full">
                <div class="toggle-row">
                  <div>
                    <div style="font-weight:600; font-size:14px;">Enable Real-Time Market Pricing</div>
                    <p style="font-size:12.5px; color:var(--ink-secondary); margin-top:2px;">Automatically adjusts your price slightly within realistic bounds (±12%) based on live demand. Turn off for a fixed price.</p>
                  </div>
                  <label class="switch">
                    <input type="checkbox" id="sell-dynamic" ${d.dynamicPricing ? 'checked' : ''} />
                    <span class="switch-slider"></span>
                  </label>
                </div>
              </div>
            </div>

            <div style="display:flex; align-items:center; justify-content:space-between; gap:12px; margin-top:24px; flex-wrap:wrap;">
              <button type="button" class="btn btn-ghost" id="try-non-sport-btn" style="font-size:13px;">Test filter with non-sport item</button>
              <button type="submit" class="btn btn-primary btn-lg" id="publish-listing-btn">Publish Sports Listing</button>
            </div>
          </form>

          <aside class="preview-sticky">
            <div style="font-size:12px; font-weight:700; text-transform:uppercase; letter-spacing:0.06em; color:var(--ink-muted);">Live Card Preview</div>
            <div id="sell-live-preview">
              <article class="product-card" style="pointer-events:none;">
                <div class="card-media">
                  <img id="prev-img" src="${escapeHtml(resolveImage(previewImg))}" alt="Listing preview" />
                  <div class="card-badges">
                    <span class="badge badge-condition" id="prev-cond">${escapeHtml(d.condition)}</span>
                    <span class="badge badge-user">Community Listing</span>
                  </div>
                </div>
                <div class="card-body">
                  <div class="card-meta-row">
                    <span id="prev-brand">${escapeHtml(d.brand || 'Brand')}</span>
                    <span id="prev-sport">${escapeHtml(d.sport)}</span>
                  </div>
                  <h3 class="card-title" id="prev-title">${escapeHtml(d.title || 'Your Sports Item Title')}</h3>
                  <p class="card-desc" id="prev-desc">${escapeHtml(d.description || 'Clear, honest description of fit, athletic use, and condition.')}</p>
                  <div class="card-footer">
                    <div class="price-row">
                      <div class="price-block">
                        <div class="price-main-wrap">
                          <span class="price-current" id="prev-price">${fmtUSD(Number(d.price) || est.mid)}</span>
                          <span class="price-msrp" id="prev-msrp" style="${Number(d.msrp) > (Number(d.price) || est.mid) ? '' : 'display:none;'}">${fmtUSD(Number(d.msrp) || 0)}</span>
                        </div>
                        <div class="price-subline">
                          <span class="delta-pill flat" id="prev-mode">${d.dynamicPricing ? 'Live updates' : 'Fixed price'}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </article>
            </div>

            <div class="guideline-card">
              <h3>Listing Quality Standards</h3>
              <ul class="guideline-list">
                <li><strong>Sports only:</strong> Athletic clothing, footwear, team gear, racket sports, fitness, and outdoor gear. Non-sports goods are automatically blocked.</li>
                <li><strong>Realistic pricing:</strong> Typically 22–50% off retail MSRP depending on condition.</li>
                <li><strong>High-clarity photos:</strong> Bright, uncluttered shots earn faster offers.</li>
              </ul>
            </div>
          </aside>
        </div>
      </div>
    `;

    const syncDraftUI = () => {
      const v = Catalog.validateSportRelevance(state.sellDraft);
      const banner = document.getElementById('gatekeeper-banner');
      const icon = document.getElementById('gatekeeper-icon');
      const titleEl = document.getElementById('gatekeeper-title');
      const msgEl = document.getElementById('gatekeeper-msg');
      banner.className = `gatekeeper-banner ${v.status}`;
      icon.textContent = v.status === 'verified' ? '✓' : v.status === 'blocked' ? '✕' : '•';
      titleEl.textContent =
        v.status === 'verified'
          ? 'Verified Sport-Related Listing'
          : v.status === 'blocked'
          ? 'Non-Sports Item Blocked'
          : 'Sport Relevance Check';
      msgEl.textContent = v.message;

      const priceEst = Catalog.estimateRealisticPrice({
        category: state.sellDraft.category,
        condition: state.sellDraft.condition,
        msrp: state.sellDraft.msrp
      });
      document.getElementById('price-estimator').innerHTML = `
        <span>Realistic range: <strong class="mono">${fmtUSD(priceEst.low)} – ${fmtUSD(priceEst.high)}</strong></span>
        <button type="button" style="text-decoration:underline; font-weight:600; font-size:12px;" id="apply-est-price">Use ${fmtUSD(priceEst.mid)}</button>
      `;
      document.getElementById('apply-est-price').addEventListener('click', () => {
        state.sellDraft.price = priceEst.mid.toFixed(2);
        document.getElementById('sell-price').value = state.sellDraft.price;
        syncPreview();
      });

      const dc = document.getElementById('desc-count');
      if (dc) dc.textContent = `${state.sellDraft.description.trim().length} / 25 min characters`;
      syncPreview();
    };

    const syncPreview = () => {
      const dd = state.sellDraft;
      const priceEst = Catalog.estimateRealisticPrice({ category: dd.category, condition: dd.condition, msrp: dd.msrp });
      const activePrice = Number(dd.price) || priceEst.mid;
      document.getElementById('prev-img').src = resolveImage(dd.uploadedDataUrl || dd.image);
      document.getElementById('prev-cond').textContent = dd.condition;
      document.getElementById('prev-brand').textContent = dd.brand || 'Brand';
      document.getElementById('prev-sport').textContent = dd.sport;
      document.getElementById('prev-title').textContent = dd.title || 'Your Sports Item Title';
      document.getElementById('prev-desc').textContent = dd.description || 'Clear, honest description of fit, athletic use, and condition.';
      document.getElementById('prev-price').textContent = fmtUSD(activePrice);
      const msrpEl = document.getElementById('prev-msrp');
      if (Number(dd.msrp) > activePrice) {
        msrpEl.style.display = '';
        msrpEl.textContent = fmtUSD(Number(dd.msrp));
      } else {
        msrpEl.style.display = 'none';
      }
      document.getElementById('prev-mode').textContent = dd.dynamicPricing ? 'Live updates' : 'Fixed price';
    };

    // Bind input listeners
    const bindField = (id, key, transform = (v) => v) => {
      const el = document.getElementById(id);
      if (!el) return;
      const ev = el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'input';
      el.addEventListener(ev, () => {
        state.sellDraft[key] = el.type === 'checkbox' ? el.checked : transform(el.value);
        syncDraftUI();
      });
    };

    bindField('sell-title', 'title');
    bindField('sell-category', 'category');
    bindField('sell-sport', 'sport');
    bindField('sell-brand', 'brand');
    bindField('sell-condition', 'condition');
    bindField('sell-size', 'size');
    bindField('sell-material', 'material');
    bindField('sell-msrp', 'msrp');
    bindField('sell-price', 'price');
    bindField('sell-description', 'description');
    bindField('sell-seller', 'seller');
    bindField('sell-location', 'location');
    bindField('sell-dynamic', 'dynamicPricing');

    document.getElementById('apply-est-price').addEventListener('click', () => {
      const p = Catalog.estimateRealisticPrice({
        category: state.sellDraft.category,
        condition: state.sellDraft.condition,
        msrp: state.sellDraft.msrp
      }).mid;
      state.sellDraft.price = p.toFixed(2);
      document.getElementById('sell-price').value = state.sellDraft.price;
      syncPreview();
    });

    // Studio photo picker
    document.querySelectorAll('[data-studio-sample]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.sellDraft.uploadedDataUrl = '';
        state.sellDraft.image = btn.dataset.studioSample;
        document.querySelectorAll('[data-studio-sample]').forEach((b) => b.classList.toggle('selected', b === btn));
        syncPreview();
      });
    });

    // File upload / drag-drop
    const dropzone = document.getElementById('photo-dropzone');
    const fileInput = document.getElementById('sell-photo-input');
    const handleFile = (file) => {
      if (!file || !file.type.startsWith('image/')) {
        showToast('Please select a valid image file.', 'error');
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        state.sellDraft.uploadedDataUrl = String(reader.result);
        document.querySelectorAll('[data-studio-sample]').forEach((b) => b.classList.remove('selected'));
        syncPreview();
        showToast('Photo loaded into preview.', 'success');
      };
      reader.readAsDataURL(file);
    };

    dropzone.addEventListener('click', () => fileInput.click());
    dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('dragover'); });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
      handleFile(e.dataTransfer.files[0]);
    });
    fileInput.addEventListener('change', (e) => handleFile(e.target.files[0]));

    // Demo test button for non-sport rejection
    document.getElementById('try-non-sport-btn').addEventListener('click', () => {
      state.sellDraft.title = 'iPhone 15 Pro Smartphone';
      state.sellDraft.brand = 'Apple';
      state.sellDraft.description = 'Lightly used unlocked smartphone with charging cable.';
      document.getElementById('sell-title').value = state.sellDraft.title;
      document.getElementById('sell-brand').value = state.sellDraft.brand;
      document.getElementById('sell-description').value = state.sellDraft.description;
      syncDraftUI();
    });

    // Submit form
    document.getElementById('sell-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const dd = state.sellDraft;
      const check = Catalog.validateSportRelevance(dd);
      if (!check.valid) {
        showToast(check.message, 'error');
        document.getElementById('gatekeeper-banner').scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      if (dd.title.trim().length < 4 || dd.brand.trim().length < 2 || dd.size.trim().length < 1) {
        showToast('Please complete Title, Brand, and Size / Spec.', 'error');
        return;
      }
      if (dd.description.trim().length < 25) {
        showToast('Please write a clear description (at least 25 characters).', 'error');
        return;
      }
      const priceVal = Number(dd.price);
      if (!Number.isFinite(priceVal) || priceVal < 5 || priceVal > 5000) {
        showToast('Enter a realistic sports gear price between $5 and $5,000.', 'error');
        return;
      }
      const msrpVal = Number(dd.msrp) > priceVal ? Number(dd.msrp) : Catalog.roundMarketPrice(priceVal * 1.38);

      try {
        const created = await createItemRemoteOrLocal({
          title: dd.title.trim(),
          brand: dd.brand.trim(),
          category: dd.category,
          sport: dd.sport,
          condition: dd.condition,
          size: dd.size.trim(),
          material: dd.material.trim() || 'Performance Grade',
          msrp: Catalog.roundMarketPrice(msrpVal),
          price: Catalog.roundMarketPrice(priceVal),
          description: dd.description.trim(),
          seller: dd.seller.trim() || 'Community Seller',
          location: dd.location.trim() || 'United States',
          image: dd.uploadedDataUrl || dd.image,
          dynamicPricing: dd.dynamicPricing
        });

        // Reset draft cleanly
        state.sellDraft = {
          ...state.sellDraft,
          title: '',
          brand: '',
          colorway: '',
          material: '',
          msrp: '',
          price: '',
          description: '',
          uploadedDataUrl: ''
        };
        renderTicker();
        showToast(`Published "${created.title}" to Fieldhouse!`, 'success');
        navigate(`item/${created.id}`);
      } catch (err) {
        showToast(err.message || 'Could not publish listing.', 'error');
      }
    });
  }

  function renderMyListingsView() {
    const main = document.getElementById('app-main');
    const mine = state.items.filter((it) => it.isUserListing);

    main.innerHTML = `
      <div class="container view-enter">
        <div class="page-header">
          <div>
            <div class="page-header-eyebrow">Seller Dashboard</div>
            <h1>My Listings</h1>
            <p class="page-header-desc">Edit asking prices, toggle live dynamic pricing on or off, mark items as sold, or remove listings anytime.</p>
          </div>
          <a href="#sell" class="btn btn-primary">List New Sports Item</a>
        </div>

        ${
          mine.length === 0
            ? `
          <div class="empty-state">
            <h3>You haven't listed any sports gear yet</h3>
            <p>Turn unused running shoes, athletic jackets, rackets, or weights into cash with realistic pricing suggestions.</p>
            <a href="#sell" class="btn btn-primary">Create Your First Listing</a>
          </div>
        `
            : `
          <div class="manage-list">
            ${mine
              .map(
                (item) => `
              <div class="manage-row">
                <img class="manage-thumb" src="${escapeHtml(resolveImage(item.image))}" alt="${escapeHtml(item.title)}" />
                <div>
                  <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                    <a href="#item/${escapeHtml(item.id)}" style="font-weight:700; font-size:16px;">${escapeHtml(item.title)}</a>
                    <span class="badge badge-condition">${escapeHtml(item.condition)}</span>
                    ${item.sold ? '<span class="badge badge-sold">Sold</span>' : ''}
                  </div>
                  <p style="font-size:13px; color:var(--ink-secondary); margin-top:4px;">${escapeHtml(item.brand)} &middot; ${escapeHtml(item.sport)} &middot; ${escapeHtml(item.size)}</p>
                  <div style="display:flex; align-items:center; gap:10px; margin-top:8px; flex-wrap:wrap;">
                    <strong class="mono" style="font-size:16px;" data-price-value="${escapeHtml(item.id)}">${fmtUSD(item.price)}</strong>
                    <span class="delta-pill ${getDeltaInfo(item).dir}" data-delta-pill="${escapeHtml(item.id)}">${getDeltaInfo(item).label}</span>
                    <span style="font-size:12px; color:var(--ink-muted);">${item.dynamicPricing !== false ? 'Live dynamic pricing ON' : 'Fixed price'}</span>
                  </div>
                </div>
                <div class="manage-actions">
                  <button type="button" class="btn btn-secondary btn-sm" data-toggle-dyn="${escapeHtml(item.id)}">${item.dynamicPricing !== false ? 'Switch to Fixed' : 'Enable Live Price'}</button>
                  <button type="button" class="btn btn-secondary btn-sm" data-toggle-sold="${escapeHtml(item.id)}">${item.sold ? 'Relist' : 'Mark Sold'}</button>
                  <button type="button" class="btn btn-danger-outline btn-sm" data-delete-item="${escapeHtml(item.id)}">Delete</button>
                </div>
              </div>
            `
              )
              .join('')}
          </div>
        `
        }
      </div>
    `;

    main.querySelectorAll('[data-toggle-dyn]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const it = getItem(btn.dataset.toggleDyn);
        if (!it) return;
        await updateItemRemoteOrLocal(it.id, { dynamicPricing: it.dynamicPricing === false });
        renderMyListingsView();
        showToast('Updated pricing mode.');
      });
    });

    main.querySelectorAll('[data-toggle-sold]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const it = getItem(btn.dataset.toggleSold);
        if (!it) return;
        await updateItemRemoteOrLocal(it.id, { sold: !it.sold });
        renderTicker();
        renderMyListingsView();
      });
    });

    main.querySelectorAll('[data-delete-item]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await deleteItemRemoteOrLocal(btn.dataset.deleteItem);
        renderTicker();
        updateHeaderCounts();
        renderMyListingsView();
        showToast('Listing removed.');
      });
    });
  }

  function renderSavedView() {
    const main = document.getElementById('app-main');
    const saved = state.items.filter((it) => state.savedIds.has(it.id));

    main.innerHTML = `
      <div class="container view-enter">
        <div class="page-header">
          <div>
            <div class="page-header-eyebrow">Watchlist</div>
            <h1>Saved Gear</h1>
            <p class="page-header-desc">Track price drops on your favorite sports items in real time.</p>
          </div>
          <a href="#marketplace" class="btn btn-secondary">Browse More Gear</a>
        </div>

        ${
          saved.length === 0
            ? `
          <div class="empty-state">
            <h3>No saved items yet</h3>
            <p>Tap the heart icon on any sports listing to watch its live price here.</p>
            <a href="#marketplace" class="btn btn-primary">Explore Marketplace</a>
          </div>
        `
            : `<div class="product-grid" id="saved-grid">${saved.map(renderProductCard).join('')}</div>`
        }
      </div>
    `;

    const grid = document.getElementById('saved-grid');
    if (grid) bindCardEvents(grid);
  }

  /* --------------------------------------------------------------------------
     Router
     -------------------------------------------------------------------------- */
  function parseHash() {
    const raw = (window.location.hash || '#marketplace').replace(/^#\/?/, '');
    if (!raw || raw === 'home') return { route: 'marketplace', param: null };
    if (raw.startsWith('item/')) return { route: 'item', param: decodeURIComponent(raw.slice(5)) };
    const allowed = ['marketplace', 'apparel', 'equipment', 'market', 'sell', 'my-listings', 'saved'];
    return allowed.includes(raw) ? { route: raw, param: null } : { route: 'marketplace', param: null };
  }

  function navigate(target) {
    const nextHash = `#${target}`;
    if (window.location.hash === nextHash) {
      renderCurrentRoute();
    } else {
      window.location.hash = nextHash;
    }
    const mobileDrawer = document.getElementById('mobile-drawer');
    if (mobileDrawer) mobileDrawer.classList.remove('open');
  }

  function renderCurrentRoute() {
    const { route, param } = parseHash();
    const routeChanged = route !== state.route;
    state.route = route;
    state.routeParam = param;

    // Reset category filter when switching between broad marketplace tabs
    if (routeChanged && ['marketplace', 'apparel', 'equipment'].includes(route)) {
      state.filters.category = 'all';
    }

    document.querySelectorAll('[data-nav]').forEach((link) => {
      link.classList.toggle('active', link.dataset.nav === route);
    });

    switch (route) {
      case 'apparel': renderMarketplaceView('apparel'); break;
      case 'equipment': renderMarketplaceView('equipment'); break;
      case 'market': renderMarketView(); break;
      case 'sell': renderSellView(); break;
      case 'my-listings': renderMyListingsView(); break;
      case 'saved': renderSavedView(); break;
      case 'item': renderItemDetailView(param); break;
      default: renderMarketplaceView('all'); break;
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  async function forceMarketTick() {
    if (state.feedMode === 'sse') {
      try {
        const res = await fetch('/api/market/refresh', { method: 'POST' });
        if (res.ok) {
          const data = await res.json();
          if (data.updates) applyLiveUpdates(data.updates, data.ts);
          return;
        }
      } catch (_) {
        // fallback local
      }
    }
    runLocalMarketTick(true);
    showToast('Live market prices refreshed.');
  }

  /* --------------------------------------------------------------------------
     Bootstrap
     -------------------------------------------------------------------------- */
  function init() {
    loadLocalState();
    updateHeaderCounts();
    renderTicker();
    renderCurrentRoute();

    window.addEventListener('hashchange', renderCurrentRoute);

    // Live feed controls
    document.getElementById('btn-toggle-live').addEventListener('click', () => {
      state.liveEnabled = !state.liveEnabled;
      renderTicker();
      updateAgeLabel();
      showToast(state.liveEnabled ? 'Live price feed resumed.' : 'Live price feed paused.');
    });

    document.getElementById('btn-refresh-market').addEventListener('click', () => forceMarketTick());

    // Bag Drawer
    document.getElementById('open-bag-btn').addEventListener('click', openBag);
    document.getElementById('close-bag-btn').addEventListener('click', closeBag);
    document.getElementById('drawer-backdrop').addEventListener('click', closeBag);

    // Mobile Nav
    const mobileBtn = document.getElementById('mobile-menu-btn');
    const mobileDrawer = document.getElementById('mobile-drawer');
    mobileBtn.addEventListener('click', () => {
      const open = mobileDrawer.classList.toggle('open');
      mobileBtn.setAttribute('aria-expanded', String(open));
    });

    // Update "Updated Xs ago" label smoothly every second
    state.ageTimer = setInterval(updateAgeLabel, 1000);

    // Connect to SSE backend if available, else local real-time engine
    tryConnectBackendSSE();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
