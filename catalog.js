/* ==========================================================================
   FIELDHOUSE — Shared Catalog, Sport Gatekeeper & Real-Time Pricing Rules
   Usable in both Browser (window.FieldhouseCatalog) and Node.js (module.exports)
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.FieldhouseCatalog = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CATEGORIES = [
    { id: 'all', label: 'All Gear' },
    { id: 'apparel', label: 'Apparel & Clothing' },
    { id: 'footwear', label: 'Footwear' },
    { id: 'team-sports', label: 'Team Sports' },
    { id: 'racket-court', label: 'Racket & Court' },
    { id: 'fitness', label: 'Fitness & Strength' }
  ];

  const CONDITIONS = [
    { id: 'New with Tags', label: 'New with Tags', retention: 0.78 },
    { id: 'Like New', label: 'Like New', retention: 0.68 },
    { id: 'Gently Used', label: 'Gently Used', retention: 0.58 },
    { id: 'Game-Ready', label: 'Game-Ready', retention: 0.46 }
  ];

  const SPORTS_LIST = [
    'Running',
    'Basketball',
    'Soccer',
    'Tennis',
    'Strength Training',
    'Baseball',
    'Golf',
    'Cycling',
    'Pickleball',
    'Volleyball',
    'Football',
    'Hockey',
    'Swimming',
    'Trail & Hiking',
    'Track & Field',
    'Yoga & Mobility',
    'Boxing & MMA',
    'Skiing & Snowboarding',
    'Lacrosse',
    'Badminton'
  ];

  // Realistic typical resale price bands by category (USD)
  const CATEGORY_BENCHMARKS = {
    apparel: { label: 'Apparel & Clothing', low: 24, typical: 64, high: 140, defaultMsrp: 98 },
    footwear: { label: 'Footwear', low: 45, typical: 96, high: 190, defaultMsrp: 145 },
    'team-sports': { label: 'Team Sports', low: 28, typical: 68, high: 220, defaultMsrp: 110 },
    'racket-court': { label: 'Racket & Court', low: 45, typical: 155, high: 260, defaultMsrp: 235 },
    fitness: { label: 'Fitness & Strength', low: 35, typical: 145, high: 360, defaultMsrp: 240 }
  };

  // Curated studio sample photos sellers can choose if they don't upload one
  const STUDIO_SAMPLES = [
    { id: 'windbreaker', label: 'Running Jacket', category: 'apparel', url: 'assets/windbreaker.jpg' },
    { id: 'tracksuit-set', label: 'Training Tracksuit', category: 'apparel', url: 'assets/tracksuit-set.jpg' },
    { id: 'running-shorts', label: 'Running Shorts', category: 'apparel', url: 'assets/running-shorts.jpg' },
    { id: 'running-shoes', label: 'Running Shoes', category: 'footwear', url: 'assets/running-shoes.jpg' },
    { id: 'basketball', label: 'Basketball', category: 'team-sports', url: 'assets/basketball.jpg' },
    { id: 'tennis-racket', label: 'Tennis Racket', category: 'racket-court', url: 'assets/tennis-racket.jpg' },
    { id: 'dumbbells', label: 'Dumbbells', category: 'fitness', url: 'assets/dumbbells.jpg' }
  ];

  function roundMarketPrice(val) {
    // Realistic retail rounding to .00, .25, .50, or .75
    return Math.round(val * 4) / 4;
  }

  function seedPriceHistory(basePrice, volatility, points = 24, seedOffset = 1) {
    const history = [];
    const now = Date.now();
    const minFloor = roundMarketPrice(basePrice * 0.90);
    const maxCap = roundMarketPrice(basePrice * 1.10);
    let price = basePrice * (1 + Math.sin(seedOffset * 1.7) * 0.035);

    for (let i = points - 1; i >= 0; i--) {
      const wave = Math.sin((i + seedOffset * 3) * 0.65) * volatility * 0.8;
      const pull = (basePrice - price) * 0.22;
      const jitter = (Math.cos((i * 2.13) + seedOffset * 4.7) * 0.55) * volatility;
      price = Math.max(minFloor, Math.min(maxCap, price + wave * 0.3 + pull + jitter));
      history.push({
        t: now - i * 60000,
        p: roundMarketPrice(price)
      });
    }
    // Anchor the final point cleanly near basePrice
    const last = history[history.length - 1];
    last.p = roundMarketPrice(basePrice);
    return history;
  }

  function createSeedItems() {
    const specs = [
      {
        id: 'fh-windbreaker-01',
        title: 'Ridge Ripstop Running Windbreaker',
        brand: 'Northline Athletics',
        category: 'apparel',
        sport: 'Running',
        condition: 'Gently Used',
        size: "Men's M",
        colorway: 'Forest Green',
        material: '100% Recycled 20D Nylon Ripstop (DWR)',
        msrp: 119.00,
        basePrice: 74.00,
        volatility: 0.95,
        demand: 'High',
        seller: 'Marcus Chen',
        location: 'Portland, OR',
        image: 'assets/windbreaker.jpg',
        dynamicPricing: true,
        isUserListing: false,
        sold: false,
        description:
          'Featherweight hooded windbreaker engineered for breezy morning runs and trail warm-ups. Packs neatly into its own zippered chest pocket, features elastic cuffs, subtle DWR water-resistance, and clean articulated raglan sleeves. Worn approximately 10 times with zero snags, stains, or zipper wear.',
        listedAt: '2026-12-18T14:20:00Z'
      },
      {
        id: 'fh-shoes-02',
        title: 'Apex Stride Road Running Shoes',
        brand: 'StrideLab',
        category: 'footwear',
        sport: 'Running',
        condition: 'Like New',
        size: 'US Men 10 / EU 44',
        colorway: 'Alabaster / Slate / Pine',
        material: 'Engineered Mesh & Dual-Density Foam',
        msrp: 145.00,
        basePrice: 96.00,
        volatility: 1.25,
        demand: 'Very High',
        seller: 'Elena Morales',
        location: 'Austin, TX',
        image: 'assets/running-shoes.jpg',
        dynamicPricing: true,
        isUserListing: false,
        sold: false,
        description:
          'Responsive neutral daily trainer built for tempo work, half-marathon prep, and everyday mileage. Breathable engineered mesh upper keeps airflow steady while the sculpted midsole absorbs impact cleanly. Logged just 18 dry-pavement miles—outsole tread and heel collar remain virtually untouched.',
        listedAt: '2026-12-19T09:15:00Z'
      },
      {
        id: 'fh-basketball-03',
        title: 'Evolution Composite Indoor Basketball',
        brand: 'CourtCraft',
        category: 'team-sports',
        sport: 'Basketball',
        condition: 'Like New',
        size: 'Official Size 7 (29.5")',
        colorway: 'Burnt Tan / Charcoal',
        material: 'Microfiber Composite Leather',
        msrp: 80.00,
        basePrice: 56.00,
        volatility: 0.70,
        demand: 'High',
        seller: 'Devon Brooks',
        location: 'Chicago, IL',
        image: 'assets/basketball.jpg',
        dynamicPricing: true,
        isUserListing: false,
        sold: false,
        description:
          'Official regulation 29.5-inch indoor game ball with deep laid-in composite channels for reliable catch-and-shoot control. Soft microfiber feel breaks in quickly and holds air consistently across hardwood sessions. Strictly used indoors for two pickup evenings—clean pebble texture throughout.',
        listedAt: '2026-12-20T16:40:00Z'
      },
      {
        id: 'fh-racket-04',
        title: 'Tour Graphite 100 Tennis Racket',
        brand: 'Baseline Pro',
        category: 'racket-court',
        sport: 'Tennis',
        condition: 'Gently Used',
        size: 'Grip 4 3/8" (L3) · 300g',
        colorway: 'Slate Blue / Obsidian',
        material: 'High-Modulus Braided Graphite',
        msrp: 259.00,
        basePrice: 168.00,
        volatility: 1.85,
        demand: 'High',
        seller: 'Priya Nair',
        location: 'San Diego, CA',
        image: 'assets/tennis-racket.jpg',
        dynamicPricing: true,
        isUserListing: false,
        sold: false,
        description:
          'Balanced 100 sq. in. all-court frame delivering crisp topspin access and confident baseline stability. Freshly wrapped matte white overgrip and strung with 17g multifilament at 53 lbs. Light cosmetic bumper scuffing from normal hardcourt play; graphite throat and beam are completely clean.',
        listedAt: '2026-12-21T11:05:00Z'
      },
      {
        id: 'fh-tracksuit-05',
        title: 'Tiro Knit Training Tracksuit Set',
        brand: 'Kestrel Sport',
        category: 'apparel',
        sport: 'Soccer',
        condition: 'New with Tags',
        size: 'Unisex L',
        colorway: 'Charcoal Slate / Chalk Piping',
        material: 'Moisture-Wicking Doubleknit Poly',
        msrp: 125.00,
        basePrice: 88.00,
        volatility: 1.05,
        demand: 'Moderate',
        seller: 'Jonas Lindholm',
        location: 'Seattle, WA',
        image: 'assets/tracksuit-set.jpg',
        dynamicPricing: true,
        isUserListing: false,
        sold: false,
        description:
          'Complete two-piece warmup tracksuit pairing a stand-collar full-zip jacket with tapered soccer joggers and ankle zips. Designed for pitch-side drills, travel days, and cool-weather conditioning with zippered hand pockets to keep keys secure. Unworn with original retail hangtags attached.',
        listedAt: '2026-12-22T08:50:00Z'
      },
      {
        id: 'fh-dumbbells-06',
        title: 'Quick-Dial Adjustable Dumbbell Pair',
        brand: 'IronWorks',
        category: 'fitness',
        sport: 'Strength Training',
        condition: 'Gently Used',
        size: '5–52.5 lb Each (Pair)',
        colorway: 'Matte Black / Brushed Steel',
        material: 'Steel Plates & Knurled Chrome Grip',
        msrp: 429.00,
        basePrice: 298.00,
        volatility: 2.75,
        demand: 'Very High',
        seller: 'Hannah Kowalski',
        location: 'Denver, CO',
        image: 'assets/dumbbells.jpg',
        dynamicPricing: true,
        isUserListing: false,
        sold: false,
        description:
          'Space-saving selectorized dumbbell pair replacing 15 sets of free weights in one compact footprint. Smooth side dials click confidently from 5 to 52.5 lbs per handle in balanced increments, complete with molded floor docking trays. Mechanisms inspected, wiped down, and functioning smoothly.',
        listedAt: '2026-12-23T18:10:00Z'
      },
      {
        id: 'fh-shorts-07',
        title: 'Pace 7" Perforated Training Shorts',
        brand: 'Meridian Run',
        category: 'apparel',
        sport: 'Running',
        condition: 'Like New',
        size: "Men's M · 7\" Inseam",
        colorway: 'Slate Navy',
        material: '4-Way Stretch Woven (Quick-Dry)',
        msrp: 68.00,
        basePrice: 42.00,
        volatility: 0.65,
        demand: 'High',
        seller: 'Trevor Diaz',
        location: 'Boston, MA',
        image: 'assets/running-shorts.jpg',
        dynamicPricing: true,
        isUserListing: false,
        sold: false,
        description:
          'Versatile 7-inch athletic shorts tailored for gym circuits, road runs, and court sessions. Laser-cut side perforations dump heat fast, paired with a low-profile elastic drawstring waistband, anti-chafe liner, and concealed rear zip phone pocket. Freshly laundered and worn only twice.',
        listedAt: '2026-12-24T12:30:00Z'
      }
    ];

    return specs.map((item, idx) => {
      const history = seedPriceHistory(item.basePrice, item.volatility, 24, idx + 1);
      const openingPrice = history[0].p;
      return {
        ...item,
        price: roundMarketPrice(item.basePrice),
        openPrice: openingPrice,
        minPrice: roundMarketPrice(item.basePrice * 0.88),
        maxPrice: roundMarketPrice(item.basePrice * 1.12),
        prevPrice: history[history.length - 2].p,
        priceHistory: history,
        lastUpdated: Date.now()
      };
    });
  }

  /* --------------------------------------------------------------------------
     Sport-Related Item Gatekeeper (strictly rejects non-sports items)
     -------------------------------------------------------------------------- */
  const NON_SPORT_BLOCKLIST = [
    { word: 'iphone', reason: 'Consumer electronics (smartphones) are not allowed on Fieldhouse.' },
    { word: 'android phone', reason: 'Consumer electronics (smartphones) are not allowed on Fieldhouse.' },
    { word: 'samsung galaxy', reason: 'Consumer electronics (smartphones) are not allowed on Fieldhouse.' },
    { word: 'macbook', reason: 'Laptops and computers are not permitted—sports gear and athletic apparel only.' },
    { word: 'laptop', reason: 'Laptops and computers are not permitted—sports gear and athletic apparel only.' },
    { word: 'ipad', reason: 'Tablets are not permitted—only sports gear and athletic apparel may be listed.' },
    { word: 'playstation', reason: 'Video game consoles are not permitted on Fieldhouse.' },
    { word: 'xbox', reason: 'Video game consoles are not permitted on Fieldhouse.' },
    { word: 'nintendo', reason: 'Video game consoles are not permitted on Fieldhouse.' },
    { word: 'graphics card', reason: 'PC hardware is not sports equipment.' },
    { word: 'sofa', reason: 'Home furniture is not allowed—list athletic gear or sportswear instead.' },
    { word: 'couch', reason: 'Home furniture is not allowed—list athletic gear or sportswear instead.' },
    { word: 'dining table', reason: 'Home furniture is not allowed on Fieldhouse.' },
    { word: 'mattress', reason: 'Bedroom furniture is not sports-related.' },
    { word: 'dresser', reason: 'Home furniture is not sports-related.' },
    { word: 'toaster', reason: 'Kitchen appliances are not sports-related.' },
    { word: 'microwave', reason: 'Kitchen appliances are not sports-related.' },
    { word: 'blender', reason: 'Kitchen appliances are not sports-related.' },
    { word: 'coffee maker', reason: 'Kitchen appliances are not sports-related.' },
    { word: 'espresso', reason: 'Kitchen appliances are not sports-related.' },
    { word: 'refrigerator', reason: 'Home appliances are not sports-related.' },
    { word: 'vacuum', reason: 'Household appliances are not sports-related.' },
    { word: 'textbook', reason: 'Books and school supplies are not sports-related.' },
    { word: 'perfume', reason: 'Cosmetics and fragrances are not sports-related.' },
    { word: 'makeup', reason: 'Cosmetics are not sports-related.' },
    { word: 'lipstick', reason: 'Cosmetics are not sports-related.' },
    { word: 'necklace', reason: 'Fine jewelry is not sports equipment.' },
    { word: 'diamond ring', reason: 'Fine jewelry is not sports equipment.' },
    { word: 'handbag', reason: 'Fashion handbags are not sports apparel or gear.' },
    { word: 'stroller', reason: 'Baby gear (unless a jogging stroller) is not sports equipment.' },
    { word: 'television', reason: 'Televisions and home media are not sports-related.' },
    { word: 'smart tv', reason: 'Televisions are not sports-related.' },
    { word: 'printer', reason: 'Office electronics are not sports-related.' },
    { word: 'lawn mower', reason: 'Yard tools are not sports equipment.' },
    { word: 'power drill', reason: 'Power tools are not sports equipment.' },
    { word: 'guitar', reason: 'Musical instruments are not sports equipment.' },
    { word: 'piano', reason: 'Musical instruments are not sports equipment.' },
    { word: 'cat food', reason: 'Pet supplies are not sports-related.' },
    { word: 'dog food', reason: 'Pet supplies are not sports-related.' },
    { word: 'sedan', reason: 'Motor vehicles are not allowed on Fieldhouse.' },
    { word: 'air fryer', reason: 'Kitchen appliances are not sports-related.' },
    { word: 'lamp', reason: 'Home lighting is not sports-related.' }
  ];

  const SPORT_KEYWORDS = [
    // Sports & disciplines
    'sport', 'sports', 'athletic', 'athletics', 'running', 'runner', 'marathon', 'jogging', 'sprint',
    'track', 'trail', 'basketball', 'hoops', 'soccer', 'football', 'baseball', 'softball', 'tennis',
    'pickleball', 'badminton', 'squash', 'racquet', 'racket', 'golf', 'cycling', 'bike', 'bicycle',
    'biking', 'mtb', 'gravel', 'volleyball', 'hockey', 'lacrosse', 'rugby', 'cricket', 'swim',
    'swimming', 'triathlon', 'surfing', 'surfboard', 'skate', 'skateboard', 'snowboard', 'ski',
    'skiing', 'climbing', 'bouldering', 'hiking', 'camping', 'rowing', 'kayak', 'paddle', 'yoga',
    'pilates', 'crossfit', 'fitness', 'workout', 'gym', 'training', 'strength', 'lifting',
    'weightlifting', 'powerlifting', 'boxing', 'mma', 'jiu-jitsu', 'bjj', 'wrestling', 'karate',
    'fencing', 'archery', 'bowling', 'cheerleading', 'gymnastics', 'dance', 'pickle', 'turf',
    // Gear & equipment
    'ball', 'jersey', 'cleats', 'sneakers', 'running shoe', 'trainer', 'spikes', 'shin guard',
    'helmet', 'pad', 'pads', 'glove', 'mitt', 'bat', 'club', 'driver', 'putter', 'iron set',
    'dumbbell', 'kettlebell', 'barbell', 'plate', 'bench', 'squat rack', 'pull-up', 'resistance band',
    'yoga mat', 'foam roller', 'jump rope', 'goggles', 'fins', 'wetsuit', 'rash guard', 'harness',
    'carabiner', 'chalk bag', 'puck', 'stick', 'net', 'hoop', 'tee', 'bag', 'duffel', 'gym bag',
    'golf bag', 'ball pump', 'stopwatch', 'heart rate', 'gps watch', 'garmin', 'hydration vest',
    'water bottle', 'wristband', 'headband', 'mouthguard', 'ankle brace', 'knee sleeve', 'belt',
    // Apparel / Sportswear
    'windbreaker', 'tracksuit', 'jogger', 'joggers', 'leggings', 'tights', 'compression',
    'singlet', 'shorts', 'hoodie', 'pullover', 'quarter-zip', 'half-zip', 'tank', 'polo',
    'dri-fit', 'moisture-wicking', 'breathable', 'insulated', 'shell jacket', 'sportswear',
    'activewear', 'teamwear', 'warm-up', 'warmup', 'sports bra', 'rashguard', 'fleece', 'sock',
    // Well-known athletic brands
    'nike', 'adidas', 'puma', 'under armour', 'new balance', 'asics', 'brooks', 'hoka', 'saucony',
    'on running', 'salomon', 'patagonia', 'arc\'teryx', 'lululemon', 'vuori', 'gymshark', 'wilson',
    'spalding', 'rawlings', 'easton', 'babolat', 'head', 'yonex', 'selkirk', 'titleist', 'callaway',
    'taylormade', 'ping', 'giro', 'specialized', 'trek', 'cannondale', 'shimano', 'rogue', 'bowflex',
    'manduka', 'yeti', 'speedo', 'arena', 'northline', 'stridelab', 'courtcraft', 'ironworks',
    'meridian run', 'kestrel sport', 'baseline pro', 'oakley', 'mizuno', 'bauer', 'ccm', 'rip curl'
  ];

  function validateSportRelevance({ title = '', description = '', brand = '', sport = '', category = '' }) {
    const combined = `${title} ${brand} ${description}`.toLowerCase();

    // 1. Check hard non-sport blocklist first
    for (const entry of NON_SPORT_BLOCKLIST) {
      // Allow legitimate sporting exceptions (e.g., "jogging stroller")
      if (entry.word === 'stroller' && combined.includes('jogging stroller')) continue;
      if (combined.includes(entry.word)) {
        return {
          status: 'blocked',
          valid: false,
          confidence: 0.96,
          matchedTerm: entry.word,
          message: `Blocked: "${entry.word}" is not a sports item. ${entry.reason}`
        };
      }
    }

    // 2. If user hasn't typed a title yet, keep neutral/pending state
    if (title.trim().length < 3 && description.trim().length < 8) {
      return {
        status: 'pending',
        valid: false,
        confidence: 0,
        matchedTerms: [],
        message: 'Enter an athletic item title and description. All listings must be sport-related gear, footwear, or activewear.'
      };
    }

    // 3. Score against sports & apparel lexicon
    const matched = [];
    for (const kw of SPORT_KEYWORDS) {
      if (kw.includes(' ')) {
        if (combined.includes(kw)) matched.push(kw);
      } else {
        const re = new RegExp(`\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        if (re.test(combined)) matched.push(kw);
      }
    }

    const sportSelected = SPORTS_LIST.includes(sport);
    const strongMatch = matched.length >= 1;

    if (strongMatch) {
      const uniqueTerms = [...new Set(matched)].slice(0, 4);
      return {
        status: 'verified',
        valid: true,
        confidence: Math.min(0.99, 0.72 + matched.length * 0.08),
        matchedTerms: uniqueTerms,
        message: `Verified sports item${sportSelected ? ` (${sport})` : ''} — matched: ${uniqueTerms.join(', ')}.`
      };
    }

    // 4. Not blocked, but also lacks clear sports evidence
    return {
      status: 'pending',
      valid: false,
      confidence: 0.25,
      matchedTerms: [],
      message: 'Please mention the sport, athletic purpose, or sport gear details (e.g., running, basketball, tennis, moisture-wicking, cleats) so we can verify this listing.'
    };
  }

  function estimateRealisticPrice({ category = 'apparel', condition = 'Like New', msrp = 0 }) {
    const bench = CATEGORY_BENCHMARKS[category] || CATEGORY_BENCHMARKS.apparel;
    const condObj = CONDITIONS.find((c) => c.id === condition) || CONDITIONS[1];
    const basisMsrp = Number(msrp) > 5 ? Number(msrp) : bench.defaultMsrp;
    const mid = roundMarketPrice(Math.max(10, basisMsrp * condObj.retention));
    const low = roundMarketPrice(Math.max(8, mid * 0.82));
    const high = roundMarketPrice(Math.max(low + 6, mid * 1.18));
    return { low, mid, high, basisMsrp };
  }

  /**
   * Computes a single realistic mean-reverting price tick for an item.
   * Returns { changed, item } without drifting into unrealistic numbers.
   */
  function stepItemPrice(item, rng = Math.random) {
    if (item.sold || item.dynamicPricing === false) {
      return { changed: false, delta: 0, item };
    }
    const now = Date.now();
    const vol = Number(item.volatility) || Math.max(0.45, item.basePrice * 0.012);
    const minP = item.minPrice || roundMarketPrice(item.basePrice * 0.88);
    const maxP = item.maxPrice || roundMarketPrice(item.basePrice * 1.12);

    // Ornstein-Uhlenbeck style mean reversion toward fair basePrice
    const pull = (item.basePrice - item.price) * 0.16;
    const shock = (rng() - 0.5) * 2 * vol;
    let next = roundMarketPrice(item.price + pull + shock);
    next = Math.max(minP, Math.min(maxP, next));

    // Avoid flat zero if a move was attempted
    if (next === item.price) {
      const nudge = item.price <= item.basePrice ? 0.25 : -0.25;
      next = Math.max(minP, Math.min(maxP, roundMarketPrice(item.price + nudge)));
    }

    const delta = roundMarketPrice(next - item.price);
    if (Math.abs(delta) < 0.01) {
      return { changed: false, delta: 0, item };
    }

    const history = Array.isArray(item.priceHistory) ? item.priceHistory.slice(-29) : [];
    history.push({ t: now, p: next });

    const updated = {
      ...item,
      prevPrice: item.price,
      price: next,
      priceHistory: history,
      lastUpdated: now
    };
    return { changed: true, delta, item: updated };
  }

  return {
    CATEGORIES,
    CONDITIONS,
    SPORTS_LIST,
    CATEGORY_BENCHMARKS,
    STUDIO_SAMPLES,
    roundMarketPrice,
    createSeedItems,
    validateSportRelevance,
    estimateRealisticPrice,
    stepItemPrice
  };
});
