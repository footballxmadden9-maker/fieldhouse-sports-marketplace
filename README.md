# Fieldhouse — Sports Gear & Athletic Apparel Marketplace

A sports-only marketplace featuring realistic condition-indexed USD pricing, real-time live price updates (2.5s feed), interactive SVG price charts, and a strict sport-related listing validator.

## Features
- **Marketplace, Apparel & Equipment Views**: Filter by category, sport, condition, search query, or live price move.
- **Real-Time Price Engine**: Prices update every 2.5 seconds inside realistic mean-reverting bands around fair resale value (with pause/resume and manual tick controls). Works seamlessly via **GitHub Pages** (static client engine + `localStorage`) or locally with Node.js Server-Sent Events (`node server.js`).
- **Sport-Only Listing Gatekeeper**: Rejects non-sports items in real time (smartphones, laptops, furniture, appliances, etc.) and provides realistic pricing guidance by category, condition, and MSRP.
- **Live Market Watch & Item Details**: Real-time SVG session price charts, sparklines, realistic offer negotiation, saved watchlist, and a live-synced Shopping Bag drawer.

## Running Locally with Real-Time SSE Backend
```bash
node server.js
```
Then open `http://localhost:3456`.
