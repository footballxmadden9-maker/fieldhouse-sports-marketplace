/* ==========================================================================
   FIELDHOUSE — Zero-Dependency Real-Time Sports Marketplace Server
   Serves static app + REST API + true Server-Sent Events (/api/stream)
   ========================================================================== */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const Catalog = require('./catalog.js');

const PORT = Number(process.env.PORT) || 3456;
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');
const TICK_INTERVAL_MS = 2500;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function loadItems() {
  ensureDir(DATA_DIR);
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (err) {
    console.warn('Could not load store.json, reseeding:', err.message);
  }
  const seeded = Catalog.createSeedItems();
  saveItems(seeded);
  return seeded;
}

function saveItems(items) {
  ensureDir(DATA_DIR);
  try {
    fs.writeFileSync(STORE_PATH, JSON.stringify(items, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to persist store.json:', err.message);
  }
}

let items = loadItems();
const sseClients = new Set();

function broadcastSSE(event, payload) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(frame);
    } catch (_) {
      sseClients.delete(res);
    }
  }
}

function runServerMarketTick(forceAll = false) {
  const eligible = items.filter((it) => !it.sold && it.dynamicPricing !== false);
  if (eligible.length === 0) return [];

  const chosen = forceAll
    ? eligible
    : [...eligible].sort(() => Math.random() - 0.5).slice(0, Math.min(3, eligible.length));

  const updates = [];
  for (const target of chosen) {
    const idx = items.findIndex((x) => x.id === target.id);
    if (idx === -1) continue;
    const res = Catalog.stepItemPrice(items[idx]);
    if (res.changed) {
      items[idx] = res.item;
      updates.push(res.item);
    }
  }

  if (updates.length > 0) {
    saveItems(items);
    broadcastSSE('price-tick', { ts: Date.now(), updates });
  }
  return updates;
}

setInterval(() => {
  if (sseClients.size > 0) runServerMarketTick(false);
}, TICK_INTERVAL_MS);

function sendJSON(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJSONBody(req, limitBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch (_) {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function serveStatic(reqPath, res) {
  const cleanPath = reqPath === '/' ? '/index.html' : reqPath.split('?')[0];
  const resolved = path.normalize(path.join(ROOT, cleanPath));
  if (!resolved.startsWith(ROOT)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(resolved, (err, content) => {
    if (err) {
      res.writeHead(err.code === 'ENOENT' ? 404 : 500);
      res.end(err.code === 'ENOENT' ? 'Not found' : 'Server error');
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.jpg' || ext === '.png' ? 'public, max-age=86400' : 'no-cache'
    });
    res.end(content);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = url.pathname;

  // Real-Time Server-Sent Events Stream
  if (req.method === 'GET' && pathname === '/api/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ ts: Date.now() })}\n\n`);
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  // GET all items
  if (req.method === 'GET' && pathname === '/api/items') {
    return sendJSON(res, 200, { items, ts: Date.now() });
  }

  // POST new sports item (strict server-side sport validation)
  if (req.method === 'POST' && pathname === '/api/items') {
    try {
      const body = await readJSONBody(req);
      const check = Catalog.validateSportRelevance(body);
      if (!check.valid) {
        return sendJSON(res, 400, { error: check.message, validation: check });
      }
      const price = Catalog.roundMarketPrice(Number(body.price));
      if (!Number.isFinite(price) || price < 5 || price > 5000) {
        return sendJSON(res, 400, { error: 'Price must be a realistic USD value between $5 and $5,000.' });
      }
      const now = Date.now();
      const msrp = Number(body.msrp) > price ? Catalog.roundMarketPrice(Number(body.msrp)) : Catalog.roundMarketPrice(price * 1.38);
      const newItem = {
        id: `fh-user-${now}`,
        title: String(body.title || '').trim(),
        brand: String(body.brand || '').trim(),
        category: String(body.category || 'apparel'),
        sport: String(body.sport || 'Running'),
        condition: String(body.condition || 'Like New'),
        size: String(body.size || 'Standard').trim(),
        material: String(body.material || 'Performance Grade').trim(),
        description: String(body.description || '').trim(),
        seller: String(body.seller || 'Community Seller').trim(),
        location: String(body.location || 'United States').trim(),
        image: String(body.image || 'assets/windbreaker.jpg'),
        msrp,
        basePrice: price,
        price,
        openPrice: price,
        prevPrice: price,
        minPrice: Catalog.roundMarketPrice(Math.max(5, price * 0.88)),
        maxPrice: Catalog.roundMarketPrice(price * 1.12),
        volatility: Math.max(0.45, Number((price * 0.012).toFixed(2))),
        demand: 'High',
        dynamicPricing: body.dynamicPricing !== false,
        isUserListing: true,
        sold: false,
        priceHistory: Array.from({ length: 12 }, (_, idx) => ({
          t: now - (11 - idx) * 60000,
          p: Catalog.roundMarketPrice(price * (1 + Math.sin(idx * 0.8) * 0.012))
        })),
        listedAt: new Date(now).toISOString(),
        lastUpdated: now
      };
      newItem.priceHistory[newItem.priceHistory.length - 1].p = price;
      items.unshift(newItem);
      saveItems(items);
      broadcastSSE('catalog-sync', { items });
      return sendJSON(res, 201, { item: newItem });
    } catch (err) {
      return sendJSON(res, 400, { error: err.message });
    }
  }

  // POST immediate market tick
  if (req.method === 'POST' && pathname === '/api/market/refresh') {
    const updates = runServerMarketTick(true);
    return sendJSON(res, 200, { ts: Date.now(), updates });
  }

  // PATCH / DELETE item by ID
  const itemMatch = pathname.match(/^\/api\/items\/([^/]+)$/);
  if (itemMatch) {
    const id = decodeURIComponent(itemMatch[1]);
    const idx = items.findIndex((it) => it.id === id);
    if (idx === -1) return sendJSON(res, 404, { error: 'Item not found' });

    if (req.method === 'PATCH') {
      try {
        const patch = await readJSONBody(req);
        const cur = items[idx];
        const next = { ...cur };
        if (typeof patch.sold === 'boolean') next.sold = patch.sold;
        if (typeof patch.dynamicPricing === 'boolean') next.dynamicPricing = patch.dynamicPricing;
        if (patch.price !== undefined) {
          const p = Catalog.roundMarketPrice(Number(patch.price));
          if (Number.isFinite(p) && p >= 5 && p <= 5000) {
            next.price = p;
            next.basePrice = p;
            next.minPrice = Catalog.roundMarketPrice(Math.max(5, p * 0.88));
            next.maxPrice = Catalog.roundMarketPrice(p * 1.12);
            next.priceHistory = [...(cur.priceHistory || []).slice(-29), { t: Date.now(), p }];
          }
        }
        next.lastUpdated = Date.now();
        items[idx] = next;
        saveItems(items);
        broadcastSSE('price-tick', { ts: Date.now(), updates: [next] });
        return sendJSON(res, 200, { item: next });
      } catch (err) {
        return sendJSON(res, 400, { error: err.message });
      }
    }

    if (req.method === 'DELETE') {
      items = items.filter((it) => it.id !== id);
      saveItems(items);
      broadcastSSE('catalog-sync', { items });
      return sendJSON(res, 200, { ok: true });
    }
  }

  // Static files
  return serveStatic(pathname, res);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Fieldhouse running at http://localhost:${PORT} (SSE live feed every ${TICK_INTERVAL_MS}ms)`);
});
