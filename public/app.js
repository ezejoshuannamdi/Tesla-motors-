// Tesla App (Render package) frontend. Data comes from data.js (window.TESLA_DATA),
// prices and market data from the server API. No live card payment, no live trading.
const D = window.TESLA_DATA;
const $ = (id) => document.getElementById(id);
const money = (n) => '$' + Number(n).toLocaleString('en-US');
const money2 = (n) => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
let token = localStorage.getItem('tesla_token') || '';
let currentUser = null;
const ADMIN_EMAIL = 'robertschmitt587@gmail.com'; // Robert — the only admin.
const isAdmin = () => !!(currentUser && currentUser.email === ADMIN_EMAIL);
let marketItems = [];
function downPayment(price) { return Math.round(price * 0.3); }
function breakdown(price, strategy) {
  const dp = downPayment(price); const bal = price - dp; let due = dp, inst = null;
  if (strategy === 'split_instalments') { const base = Math.floor(dp / 3); const rem = dp - base * 3; inst = [0, 1, 2].map((i) => base + (i < rem ? 1 : 0)); due = inst[0]; }
  else if (strategy === 'smaller_initial') { due = Math.round(price * 0.1); }
  return { downPayment: dp, dueNow: due, remaining: dp - due, balance: bal, inst };
}
async function api(path, opts) {
  const r = await fetch(path, Object.assign({ headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) } }, opts || {}));
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ('Request failed (' + r.status + ')'));
  return j;
}
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function copyText(t, btn) { (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => { if (btn) btn.textContent = 'Copied'; }).catch(() => { prompt('Copy this:', t); }); }

// ---- 100-item product catalogue ----
function renderProductCatalog() {
  const products = D.ACCESSORY_PRODUCTS || [];
  const categories = ['All', ...Array.from(new Set(products.map((p) => p.category)))];
  let activeCategory = 'All';
  const filters = $('catalogFilters');
  const grid = $('catalogGrid');
  const search = $('catalogSearch');
  if (!filters || !grid || !search) return;
  filters.innerHTML = categories.map((c) => '<button type="button" class="btn-ghost catalog-filter' + (c === activeCategory ? ' active' : '') + '" data-category="' + esc(c) + '">' + esc(c) + '</button>').join('');
  function draw() {
    const q = search.value.trim().toLowerCase();
    const shown = products.filter((p) => (activeCategory === 'All' || p.category === activeCategory)
      && (!q || (p.name + ' ' + p.category + ' ' + p.description).toLowerCase().includes(q)));
    $('catalogCount').textContent = 'Showing ' + shown.length + ' of ' + products.length + ' products';
    grid.innerHTML = shown.map((p) => {
      const n = (p.name || '').toLowerCase();
      const model = (D.MODELS || []).find((m) => n.includes(m.name.toLowerCase()));
      const photo = model ? model.image
        : p.category === 'Charging' ? '/assets/charging.jpg'
        : p.category === 'Home energy' ? '/assets/powerwall.jpg'
        : p.category === 'Vehicles & mobility' ? ((D.MODELS.find((m) => m.id === 'model-y') || D.MODELS[0]).image)
        : p.category === 'Apparel & lifestyle' ? ((D.MODELS.find((m) => m.id === 'roadster') || D.MODELS[0]).image)
        : ((D.MODELS.find((m) => m.id === 'model-3') || D.MODELS[0]).image);
      const fallback = p.category === 'Home energy' ? '/assets/powerwall.jpg' : '/assets/charging.jpg';
      return '<article class="card catalog-card"><img class="catalog-photo" src="' + esc(photo) + '" alt="' + esc(p.name) + '" loading="lazy" onerror="this.onerror=null;this.src=\'' + fallback + '\'"><div class="body"><span class="tag">' + esc(p.category) + '</span><h3>' + esc(p.name) + '</h3><p class="catalog-price">' + money(p.price) + ' <span class="small">illustrative price</span></p><p class="muted">' + esc(p.description) + '</p><a class="btn-dark catalog-enquire" href="mailto:' + encodeURIComponent(D.SUPPORT_EMAIL) + '?subject=' + encodeURIComponent('Product enquiry: ' + p.name) + '&body=' + encodeURIComponent('Hello, I would like to enquire about ' + p.name + ' at the displayed promotional price of ' + money(p.price) + '. Please confirm current availability, specifications, compatibility and delivery details.\\n\\nThank you.') + '">Request a quote</a></div></article>';
    }).join('');
    if (!shown.length) grid.innerHTML = '<p class="muted">No products match that search. Try another term or category.</p>';
  }
  filters.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-category]');
    if (!button) return;
    activeCategory = button.dataset.category;
    filters.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === button));
    draw();
  });
  search.addEventListener('input', draw);
  draw();
}

// ---- Models ----
function renderModels() {
  const vehicleCards = (D.MODELS || []).map((m) => {
    const t0 = m.trims[0];
    const dp = downPayment(t0.price);
    return '<article class="card model-photo-card"><img class="model-photo" src="' + esc(m.image) + '" alt="' + esc(m.imageAlt || (m.name + ' vehicle photo')) + '" loading="lazy" onerror="this.onerror=null;this.alt=' + "'" + 'Photo unavailable for ' + esc(m.name) + "'" + ';this.src=\'/assets/hero.jpg\'">'
      + '<div class="body"><span class="tag">' + esc(m.category) + ' · ' + esc(m.seats) + '</span>'
      + '<h3>' + esc(m.name) + '</h3><p class="muted">' + esc(m.tagline) + '</p>'
      + '<p>' + esc(m.description) + '</p>'
      + '<p><span class="price">from ' + money(t0.price) + '</span> <span class="small">illustrative price</span></p>'
      + '<p class="small">Range: ' + esc(t0.rangeMi) + ' · 0–60: ' + esc(t0.zeroToSixty) + ' · Top speed: ' + esc(t0.topSpeed) + '</p>'
      + '<p class="small"><strong>30% down payment:</strong> ' + money(dp) + '</p>'
      + '<p class="small">Colours: ' + esc((m.colors || []).join(', ')) + '</p>'
      + '<button class="btn-dark" type="button" onclick="openModel(\'' + m.id + '\')">View details &amp; checkout</button>'
      + (m.id === 'roadster' ? '<button class="btn-red" type="button" onclick="openModel(\'roadster\', true)">Pre-order Roadster</button><button class="btn-ghost" type="button" onclick="investPlan(\'roadster-invest\')">Explore Roadster project</button>' : '')
      + '<button class="btn-ghost" type="button" onclick="saveCar(\'' + m.id + '\')">Save this car</button>'
      + '</div></article>';
  }).join('');
  const productCards = (D.ENERGY_PRODUCTS || []).map((p) =>
    '<article class="card model-photo-card product-photo-card"><img class="model-photo" src="' + esc(p.image) + '" alt="' + esc(p.imageAlt || p.name) + '" loading="lazy">'
    + '<div class="body"><span class="tag">Tesla energy</span><h3>' + esc(p.name) + '</h3><p class="muted">' + esc(p.tagline || '') + '</p>'
    + '<p>' + esc(p.detail || '') + '</p><p class="price">from ' + money(p.price) + '</p>'
    + '<button class="btn-ghost" type="button" onclick="openEnergyCheckout(\'' + esc(p.id) + '\')">Explore product</button></div></article>'
  ).join('');
  $('modelGrid').innerHTML = vehicleCards + '<div class="models-subheading"><h2>Energy and charging products</h2><p class="muted">Explore available energy products and charging solutions.</p></div>' + productCards;
  $('compareTable').innerHTML = '<table><tr><th>Model</th><th>Promotional price</th><th>30% down</th><th>Range</th><th>0–60</th><th>Top speed</th><th>Seats</th></tr>'
    + D.MODELS.map((m) => { const t = m.trims[0]; return '<tr><td><strong>' + esc(m.name) + '</strong></td><td>' + money(t.price) + '</td><td>' + money(downPayment(t.price)) + '</td><td>' + esc(t.rangeMi) + '</td><td>' + esc(t.zeroToSixty) + '</td><td>' + esc(t.topSpeed) + '</td><td>' + esc(m.seats) + '</td></tr>'; }).join('') + '</table>'
    + '<p class="small muted">All trims are shown on each model page. Roadster pricing and specifications are estimates; verify current seller quote.</p>';
}
function openModel(id, preorder) {
  const m = D.MODELS.find((x) => x.id === id); if (!m) return;
  const body = $('coBody');
  $('coTitle').textContent = m.name + (preorder ? ' — Pre-order' : '') + ' — details & checkout';
  body.innerHTML = '<img src="' + esc(m.image) + '" alt="' + esc(m.imageAlt) + '" style="width:100%;max-height:240px;object-fit:cover;border-radius:10px">'
    + '<p>' + esc(m.description) + '</p>'
    + '<p><strong>Interior:</strong> ' + esc(m.interior) + '</p><p><strong>Safety:</strong> ' + esc(m.safety) + '</p><p><strong>Charging:</strong> ' + esc(m.chargingDetail) + '</p>'
    + '<h3>Trims</h3>' + m.trims.map((t) => '<div class="panel"><strong>' + esc(t.name) + '</strong> — <span class="price">' + money(t.price) + '</span> <span class="small">illustrative price</span><br>Range ' + esc(t.rangeMi) + ' · 0–60 ' + esc(t.zeroToSixty) + ' · Top ' + esc(t.topSpeed) + ' · ' + esc(t.power) + '<br><strong>30% down payment: ' + money(downPayment(t.price)) + '</strong></div>').join('')
    + '<h3>Checkout</h3><div id="coForm"></div>';
  $('checkoutModal').classList.add('open');
  renderCheckoutForm(m, preorder);
}
// ---- Payment method panels (shared by car, Energy and Super Plus checkout) ----
// Debit states plainly that no live card payment is processed on the page.
// Bank shows holder + last-4 only. Bitcoin and Solana are separate panels
// with their own addresses and wrong-coin warnings. Gift cards: Apple,
// Razer, Steam. Receipt/proof upload is image or PDF up to 8 MB.
function payPanelHTML(pay) {
  if (pay === 'debit') return '<div class="panel"><strong>Debit card</strong><p class="muted">No live card payment is processed on this page. Enter the card details as your payment reference only if you wish; your order is saved and payment is verified manually.</p></div>';
  if (pay === 'bank') return '<div class="panel"><strong>Bank transfer — ' + esc(D.BANK_NAME) + '</strong><p><strong>Account holder: ' + esc(D.BANK_HOLDER) + '</strong></p><p>Account: •••• ending ' + esc(D.BANK_ACCOUNT_LAST4) + '<br>Routing: •••• ending ' + esc(D.BANK_ROUTING_LAST4) + '</p><p class="small muted">Only the last 4 digits are shown. Full bank details are sent privately after your order is confirmed.</p></div>';
  if (pay === 'bitcoin') return '<div class="panel btc"><strong>Bitcoin (BTC) ONLY</strong><div class="mono">' + esc(D.BTC_ADDRESS) + '</div><button class="btn-ghost" type="button" onclick="copyText(\'' + D.BTC_ADDRESS + '\', this)">Copy BTC address</button><p><strong>⚠ Send ONLY Bitcoin (BTC) to that address — do not send Solana (SOL) there, it would be lost.</strong></p></div>';
  if (pay === 'ethereum') return '<div class="panel sol"><strong>Ethereum (ETH) ONLY</strong><div class="mono">' + esc(D.ETH_ADDRESS) + '</div><button class="btn-ghost" type="button" onclick="copyText(\'' + D.ETH_ADDRESS + '\', this)">Copy ETH address</button><p><strong>⚠ Send ONLY Ethereum (ETH) to that address, on the Ethereum network — do not send Bitcoin (BTC) there, it would be lost.</strong></p></div>';
  if (pay === 'solana') return '<div class="panel sol"><strong>Solana (SOL) ONLY</strong><div class="mono">' + esc(D.SOL_ADDRESS) + '</div><button class="btn-ghost" type="button" onclick="copyText(\'' + D.SOL_ADDRESS + '\', this)">Copy SOL address</button><p><strong>⚠ Send ONLY Solana (SOL) to that address, on the Solana network — do not send Bitcoin (BTC) there, it would be lost.</strong></p></div>';
  if (pay === 'giftcard') return '<div class="panel"><strong>Gift card</strong><p>We accept Apple, Razer and Steam gift cards. Enter the card code as the payment reference and upload a photo or PDF of the card/receipt as proof (up to 8 MB).</p></div>';
  return '';
}
function renderCheckoutForm(m, preorder) {
  const f = $('coForm'); if (!f) return;
  const trim = m.trims[0];
  f.innerHTML = '<label>Trim</label><select id="coTrim">' + m.trims.map((t) => '<option value="' + esc(t.name) + '">' + esc(t.name) + ' — ' + money(t.price) + '</option>').join('') + '</select>'
    + '<label>Your name (billing)</label><input id="coName">'
    + '<label>Delivery address</label><input id="coAddr">'
    + '<label>Phone</label><input id="coPhone">'
    + '<label>Down payment strategy (30% of price)</label><select id="coStrategy">'
    + D.DOWN_PAYMENT_STRATEGIES.map((s) => '<option value="' + s.id + '">' + esc(s.name) + '</option>').join('') + '</select>'
    + '<div id="coStrategyText" class="small muted"></div><div id="coAmounts" class="panel"></div>'
    + '<label>Payment method</label><select id="coPay"><option value="bitcoin">Bitcoin (BTC)</option><option value="solana">Solana (SOL)</option><option value="ethereum">Ethereum (ETH)</option></select>'
    + '<div id="coPayPanels"></div>'
    + '<label>Transaction ID / payment reference (verify invoice and seller before transferring)</label><input id="coRef">'
    + '<button class="btn-red btn-big" type="button" id="coSubmit">' + (preorder ? 'Place pre-order' : 'Place order') + '</button>'
    + '<p id="coMsg" class="small"></p>';
  const update = () => {
    const t = m.trims.find((x) => x.name === $('coTrim').value) || trim;
    const s = D.DOWN_PAYMENT_STRATEGIES.find((x) => x.id === $('coStrategy').value);
    const b = breakdown(t.price, s.id);
    $('coStrategyText').textContent = s.explanation;
    $('coAmounts').innerHTML = '<strong>Price:</strong> ' + money(t.price) + ' · <strong>30% down payment:</strong> ' + money(b.downPayment)
      + '<br><strong>Due now:</strong> ' + money(b.dueNow) + ' · <strong>Down payment left after today:</strong> ' + money(b.remaining)
      + ' · <strong>70% balance before delivery:</strong> ' + money(b.balance)
      + (b.inst ? '<br>Instalments: ' + b.inst.map(money).join(' + ') : '');
    const pay = $('coPay').value;
    $('coPayPanels').innerHTML = payPanelHTML(pay);
  };
  $('coTrim').onchange = update; $('coStrategy').onchange = update; $('coPay').onchange = update; update();
  $('coSubmit').onclick = async () => {
    if (!currentUser) { $('coMsg').textContent = 'Sign in first (top right), then place your order.'; openAuth(); return; }
    try {
      const isEnergy = !!m.energyProductId;
      const path = isEnergy ? '/api/energy-orders' : '/api/orders';
      const body = isEnergy
        ? { productId: m.energyProductId, paymentMethod: $('coPay').value, paymentReference: $('coRef').value, billingName: $('coName').value, deliveryAddress: $('coAddr').value, phone: $('coPhone').value, downPaymentStrategy: $('coStrategy').value }
        : { modelId: m.id, trim: $('coTrim').value, paymentMethod: $('coPay').value, paymentReference: $('coRef').value, billingName: $('coName').value, deliveryAddress: $('coAddr').value, phone: $('coPhone').value, downPaymentStrategy: $('coStrategy').value, preorder: !!preorder };
      const r = await api(path, { method: 'POST', body: JSON.stringify(body) });
      $('coMsg').innerHTML = '<strong>Order request saved.</strong><br>Order number: <strong>' + esc(r.orderNumber) + '</strong><br>Down payment due now: ' + money(r.order.downPaymentDueNow) + ' · Balance before delivery: ' + money(r.order.balanceAfterDownPayment) + '<br><span class="muted">This is an enquiry request only. No live payment was taken and no vehicle is reserved. Verify the seller and invoice before any crypto transfer.</span>'
        + '<br><br><label>Upload receipt / proof (image or PDF, up to 8 MB) — bank transfer, crypto or gift card</label><input type="file" id="coReceipt" accept="image/*,application/pdf"><button class="btn-dark" type="button" id="coUpload">Upload receipt</button> <span id="coUpMsg" class="small muted"></span>';
      $('coUpload').onclick = () => uploadReceipt('/api/orders/' + r.orderNumber + '/receipt', $('coReceipt'), $('coUpMsg'));
      loadDashboard();
    } catch (e) { $('coMsg').textContent = e.message; }
  };
}
async function uploadReceipt(path, input, msgEl) {
  const file = input && input.files && input.files[0];
  if (!file) { msgEl.textContent = 'Choose a file first.'; return; }
  if (file.size > 8 * 1024 * 1024) { msgEl.textContent = 'File is over 8 MB.'; return; }
  const b64 = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(file); });
  try { await api(path, { method: 'POST', body: JSON.stringify({ filename: file.name, mimeType: file.type || 'application/octet-stream', dataBase64: b64 }) }); msgEl.textContent = 'Receipt uploaded — payment being verified.'; loadDashboard(); }
  catch (e) { msgEl.textContent = e.message; }
}
async function saveCar(id) {
  if (!currentUser) { openAuth(); return; }
  try { await api('/api/saved-cars', { method: 'POST', body: JSON.stringify({ modelId: id }) }); alert('Saved to your dashboard.'); loadDashboard(); } catch (e) { alert(e.message); }
}

// ---- Tesla Energy checkout (price + full checkout, same payment methods as cars) ----
function openEnergyCheckout(productId) {
  const p = (D.ENERGY_PRODUCTS || []).find((x) => x.id === productId); if (!p) return;
  const m = {
    id: 'energy-' + p.id, energyProductId: p.id, name: 'Tesla Energy — ' + p.name,
    image: p.image, imageAlt: p.imageAlt, description: p.detail + ' Price shown is an estimate.',
    trims: [{ name: 'Standard', originalPrice: p.price, price: p.price, rangeMi: '—', zeroToSixty: '—', topSpeed: '—', power: p.tagline }],
  };
  $('coTitle').textContent = m.name + ' — details & checkout';
  $('coBody').innerHTML = '<img src="' + esc(m.image) + '" alt="' + esc(m.imageAlt) + '" style="width:100%;max-height:240px;object-fit:cover;border-radius:10px">'
    + '<p>' + esc(p.detail) + '</p>'
    + '<p><strong>Price (estimate):</strong> <span class="price">from ' + money(p.price) + '</span> <span class="small">estimate — final price is confirmed before installation</span></p>'
    + '<p><strong>30% down payment:</strong> ' + money(downPayment(p.price)) + ' (from ' + money(p.price) + ')</p>'
    + '<h3>Checkout</h3><div id="coForm"></div>';
  $('checkoutModal').classList.add('open');
  renderCheckoutForm(m, false);
}

// ---- Market ----
// ---- Market (Yahoo Finance live TSLA signal) ----
function signalBadge(signal) {
  if (!signal) return '';
  const cls = signal === 'Uptrend' ? 'badge' : signal === 'Downtrend' ? 'small' : 'pill';
  const icon = signal === 'Uptrend' ? '▲ ' : signal === 'Downtrend' ? '▼ ' : '● ';
  return '<span class="' + cls + '" title="Price-trend signal from the last 5 trading days only — not investment advice">Signal: ' + icon + esc(signal) + '</span>';
}
async function loadMarket() {
  try {
    const j = await api('/api/market');
    marketItems = j.items || [];
    $('marketAsOf').textContent = (j.live ? 'Live prices — as of ' : 'Last known snapshot (not live) — ') + new Date(j.asOf).toLocaleString() + (j.note ? ' · ' + j.note : '');
    $('marketGrid').innerHTML = marketItems.map((it) => {
      let extra = '';
      if (it.symbol === 'TSLA') {
        extra = (it.signal ? '<p>' + signalBadge(it.signal) + '</p>' : '')
          + (it.change != null ? '<p class="small">Change today: ' + (it.change >= 0 ? '+' : '') + money2(it.change) + '</p>' : '')
          + (it.previousClose != null ? '<p class="small">Previous close: ' + money2(it.previousClose) + '</p>' : '')
          + ((it.dayHigh != null && it.dayLow != null) ? '<p class="small">Day range: ' + money2(it.dayLow) + ' – ' + money2(it.dayHigh) + '</p>' : '')
          + (it.changePct5d != null ? '<p class="small">5-day trend: ' + (it.changePct5d >= 0 ? '+' : '') + Number(it.changePct5d).toFixed(2) + '% over the last 5 trading days</p>' : '')
          + (it.marketState ? '<p class="small muted">Market: ' + esc(it.marketState) + '</p>' : '')
          + (it.signalNote ? '<p class="small muted">' + esc(it.signalNote) + '</p>' : '');
      }
      return '<div class="card"><div class="body"><h3>' + esc(it.name) + '</h3><p><span class="price">' + money2(it.price) + '</span> <span class="' + (it.changePct >= 0 ? 'badge' : 'small') + '">' + (it.changePct >= 0 ? '+' : '') + Number(it.changePct).toFixed(2) + '%</span></p>'
        + extra
        + '<label>Amount (USD) — request only</label><input id="mk-' + it.symbol + '" type="number" min="1" value="100">'
        + '<button class="btn-dark" type="button" onclick="stockRequest(\'' + it.symbol + '\',' + it.price + ')">Request to buy ' + it.symbol + '</button>'
        + '<p class="small muted">Request only — no live trading, no money taken.</p></div></div>';
    }).join('');
  } catch (e) { $('marketAsOf').textContent = 'Prices unavailable: ' + e.message; }
}
// ---- Connected brokers (Kraken & Robinhood) ----
// Connection support only: shows each broker's status and live
// public prices, plus the admin-only balance check. No trading.
async function loadBrokers() {
  try {
    const s = await api('/api/brokers/status');
    const b = s.brokers || {};
    const card = (key) => {
      const x = b[key] || {};
      return '<div class="panel"><strong>' + esc(x.name || key) + '</strong> — '
        + (x.connected ? '<span class="badge">Connected</span>' : '<span class="small">Not connected</span>')
        + '<br><span class="small muted">' + esc(x.note || '') + '</span>'
        + '<br><span class="small">' + (x.capabilities || []).map(esc).join('<br>') + '</span></div>';
    };
    $('brokerStatus').innerHTML = card('kraken') + card('robinhood')
      + '<p class="small muted">' + esc(b.trading || '') + '</p>';
  } catch (e) { $('brokerStatus').innerHTML = '<p class="muted">Broker status unavailable: ' + esc(e.message) + '</p>'; }
  try {
    const j = await api('/api/brokers/prices');
    $('brokerPrices').innerHTML = '<p class="small muted">' + (j.live ? 'Live prices — as of ' : 'Last known snapshot (not live) — ')
      + new Date(j.asOf).toLocaleString() + (j.note ? ' · ' + esc(j.note) : '') + '</p>'
      + (j.items || []).map((it) => {
        if (it.symbol === 'TSLA') {
          return '<div class="panel"><strong>' + esc(it.name) + '</strong> — <span class="price">' + money2(it.price) + '</span>'
            + (it.changePct != null ? ' <span class="small">' + (it.changePct >= 0 ? '+' : '') + Number(it.changePct).toFixed(2) + '%</span>' : '')
            + '<br><span class="small muted">TSLA is not listed on Kraken or Robinhood — ' + (it.source === 'yahoo' ? 'live from Yahoo Finance.' : 'last known snapshot, not live.') + '</span></div>';
        }
        const side = (label, v) => v
          ? '<br>' + label + ': <span class="price">' + money2(v.price) + '</span>' + (v.changePct != null ? ' <span class="small">' + (v.changePct >= 0 ? '+' : '') + Number(v.changePct).toFixed(2) + '%</span>' : '')
          : '<br>' + label + ': <span class="small muted">unavailable</span>';
        return '<div class="panel"><strong>' + esc(it.name) + '</strong>' + side('Kraken', it.kraken) + side('Robinhood', it.robinhood) + '</div>';
      }).join('');
    $('brokerMsg').textContent = '';
  } catch (e) { $('brokerPrices').innerHTML = '<p class="muted">Broker prices unavailable: ' + esc(e.message) + '</p>'; }
}
$('refreshBrokers').onclick = () => { $('brokerMsg').textContent = 'Refreshing…'; loadBrokers(); };
async function stockRequest(symbol, price) {
  if (!currentUser) { openAuth(); return; }
  const amt = Number(($('mk-' + symbol) || {}).value || 0);
  try { await api('/api/stock-requests', { method: 'POST', body: JSON.stringify({ symbol, amount: amt, priceAtRequest: price }) }); alert(symbol + ' request saved in your dashboard.'); loadDashboard(); } catch (e) { alert(e.message); }
}

// ---- Investments ----
function renderPlans() {
  $('planGrid').innerHTML = D.INVESTMENT_PLANS.map((p) => '<div class="card"><div class="body"><h3>' + esc(p.name) + '</h3><p>' + esc(p.what) + '</p><p class="small">' + esc(p.target) + '</p><p class="small">Duration: ' + esc(p.duration) + ' · Risk: ' + esc(p.risk) + ' · Minimum: ' + money(p.minAmount) + '</p>'
    + '<label>Amount (USD)</label><input id="inv-' + p.id + '" type="number" min="' + p.minAmount + '" value="' + p.minAmount + '">'
    + '<label>Duration</label><input id="invd-' + p.id + '" value="12 months">'
    + '<button class="btn-red" type="button" onclick="investPlan(\'' + p.id + '\')">Submit investment request</button></div></div>').join('');
}
async function investPlan(id) {
  if (!currentUser) { openAuth(); document.getElementById('invest').scrollIntoView(); return; }
  const amt = Number(($('inv-' + id) || {}).value || 0);
  const dur = ($('invd-' + id) || {}).value || '12 months';
  try { await api('/api/investments', { method: 'POST', body: JSON.stringify({ planId: id, amount: amt, duration: dur }) }); alert('Investment request saved in your dashboard. No money taken, returns never guaranteed.'); loadDashboard(); } catch (e) { alert(e.message); }
}

// ---- Tesla Energy quote requests ----
$('enSubmit').onclick = async () => {
  if (!currentUser) { $('enMsg').textContent = 'Sign in first (top right), then request your Energy quote.'; openAuth(); return; }
  try {
    const j = await api('/api/energy-requests', { method: 'POST', body: JSON.stringify({ product: $('enProduct').value, name: $('enName').value.trim(), phone: $('enPhone').value.trim(), address: $('enAddress').value.trim(), systemSize: $('enSize').value.trim(), notes: $('enNotes').value.trim() }) });
    $('enMsg').innerHTML = '<strong>Energy request saved.</strong><br>Request: <strong>' + esc(j.request.id) + '</strong> — ' + esc(j.request.product) + '<br><span class="muted">Request only — no payment taken, no live ordering. It is saved in your dashboard and we will get back to you with a quote.</span>';
    loadDashboard();
  } catch (e) { $('enMsg').textContent = e.message; }
};

// ---- Family Support (request only — no fee, no promised payment) ----
$('famSubmit').onclick = async () => {
  if (!currentUser) { $('famMsg').textContent = 'Sign in first (top right), then send your Family Support request.'; openAuth(); return; }
  try {
    const j = await api('/api/family-support', { method: 'POST', body: JSON.stringify({
      parentName: $('famName').value.trim(), email: $('famEmail').value.trim(), phone: $('famPhone').value.trim(),
      childrenCount: $('famChildren').value, childrenAges: $('famAges').value.trim(),
      city: $('famCity').value.trim(), state: $('famState').value.trim(),
      idType: $('famIdType').value.trim(), notes: $('famNotes').value.trim(),
    }) });
    $('famMsg').innerHTML = '<strong>Family Support request sent.</strong><br>Reference: <strong>' + esc(j.reference) + '</strong> · Status: Received<br><span class="muted">Request only — no payment is promised and no fee is charged. Follow the status in your dashboard. Questions: teslamotoroffical@gmail.com.</span>';
    localStorage.setItem('tesla_family_popup_seen', '1');
    loadDashboard();
  } catch (e) { $('famMsg').textContent = e.message; }
};
// One-time pop-up after sign-up: invite the new user to the Family
// Support form. Dismissible ("Not now"), and never shown again after
// dismissing or submitting a request.
function showFamilyPopup() {
  if (localStorage.getItem('tesla_family_popup_seen')) return;
  $('familyPopup').classList.add('open');
}
$('famPopupDismiss').onclick = () => { localStorage.setItem('tesla_family_popup_seen', '1'); $('familyPopup').classList.remove('open'); };
$('famPopupOpen').onclick = () => { localStorage.setItem('tesla_family_popup_seen', '1'); $('familyPopup').classList.remove('open'); document.getElementById('family').scrollIntoView(); };

// ---- Auth ----
function openAuth(mode) {
  const signIn = mode === 'signin';
  $('authTitle').textContent = signIn ? 'Sign in' : 'Sign up';
  $('authSteps').style.display = signIn ? 'none' : '';
  $('signinPanel').style.display = signIn ? '' : 'none';
  $('authModal').classList.add('open');
}
function setAuthUI() {
  const signed = !!currentUser;
  $('signupBtn').style.display = signed ? 'none' : '';
  $('signinBtn').style.display = signed ? 'none' : '';
  $('dashBtn').style.display = signed ? '' : 'none';
  $('adminBtn').style.display = signed && isAdmin() ? '' : 'none';
  $('signoutBtn').style.display = signed ? '' : 'none';
  $('authState').textContent = signed ? ('Signed in as ' + currentUser.name + (currentUser.emailVerified ? ' · Email verified' : ' · Email not verified')) : '';
}
async function refreshMe() {
  if (!token) { currentUser = null; setAuthUI(); return; }
  try { const j = await api('/api/me'); currentUser = j.user; } catch (e) { token = ''; localStorage.removeItem('tesla_token'); currentUser = null; }
  setAuthUI();
}
$('signupBtn').onclick = () => { $('authTitle').textContent = 'Sign up'; openAuth(); };
$('signinBtn').onclick = () => openAuth('signin');
$('submitSignin').onclick = async () => {
  const email = $('siEmail').value.trim();
  const password = $('siPass').value;
  $('signinMsg').textContent = '';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !password) {
    $('signinMsg').textContent = 'Enter a valid email address and your password.';
    return;
  }
  const button = $('submitSignin');
  button.disabled = true; button.textContent = 'Signing in…';
  try {
    const j = await api('/api/auth/signin', { method: 'POST', body: JSON.stringify({ email, password }) });
    token = j.token; localStorage.setItem('tesla_token', token); currentUser = j.user;
    setAuthUI(); $('authModal').classList.remove('open'); $('signinMsg').textContent = '';
    loadDashboard();
  } catch (e) {
    $('signinMsg').textContent = e.message || 'Sign-in failed. Please try again.';
  } finally { button.disabled = false; button.textContent = 'Sign in'; }
};
$('switchToSignup').onclick = () => openAuth('signup');
$('closeSignin').onclick = () => $('authModal').classList.remove('open');
$('signoutBtn').onclick = () => { token = ''; localStorage.removeItem('tesla_token'); currentUser = null; setAuthUI(); $('dashboard').style.display = 'none'; $('admin').style.display = 'none'; };
$('dashBtn').onclick = () => { $('dashboard').style.display = ''; $('dashboard').scrollIntoView(); loadDashboard(); };
$('adminBtn').onclick = () => { $('admin').style.display = ''; $('admin').scrollIntoView(); loadAdmin(); };
$('closeAuth').onclick = () => $('authModal').classList.remove('open');
$('closeCheckout').onclick = () => $('checkoutModal').classList.remove('open');
$('spamDismiss').onclick = () => { $('spamNotice').style.display = 'none'; };
$('reqCode').onclick = async () => {
  const email = $('auEmail').value.trim();
  try { const j = await api('/api/auth/request-code', { method: 'POST', body: JSON.stringify({ email }) }); $('codeMsg').textContent = j.message; if (j.sendStatus === 'sent') $('spamNotice').style.display = ''; }
  catch (e) { $('codeMsg').textContent = e.message; }
};
$('resendCode').onclick = () => $('reqCode').click();
// ---- Sign-up: big, impossible-to-miss messages + auto-create after verification ----
function setAuthMsg(text, kind) {
  const m = $('authMsg');
  m.textContent = text;
  m.className = kind === 'ok' ? 'auth-msg ok' : (kind === 'err' ? 'auth-msg err' : 'small');
  m.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function signupMissingFields() {
  const missing = [];
  if (!$('auName').value.trim()) missing.push('your name');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test($('auEmail').value.trim())) missing.push('a valid email');
  if (!$('auPhone').value.trim()) missing.push('your phone number');
  if ($('auPass').value.length < 6) missing.push('a password of at least 6 characters');
  return missing;
}
function flashCreateButton() {
  const b = $('createAccount');
  b.classList.remove('btn-flash'); void b.offsetWidth; b.classList.add('btn-flash');
  const s = $('step3'); if (s) s.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function showAlreadyExists() {
  setAuthMsg('An account already exists for this email — tap Sign in instead.', 'err');
  $('switchToSignin').style.display = '';
}
async function createAccountFlow() {
  const missing = signupMissingFields();
  if (missing.length) {
    setAuthMsg('Please enter ' + missing.join(', ') + ', then tap Create my account.', 'err');
    flashCreateButton();
    return { ok: false, missing: true };
  }
  try {
    const j = await api('/api/auth/signup', { method: 'POST', body: JSON.stringify({ name: $('auName').value.trim(), email: $('auEmail').value.trim(), phone: $('auPhone').value.trim(), password: $('auPass').value }) });
    token = j.token; localStorage.setItem('tesla_token', token); currentUser = j.user; setAuthUI();
    $('switchToSignin').style.display = 'none';
    setAuthMsg('Account created — email verified. Welcome!', 'ok');
    $('authModal').classList.remove('open'); loadDashboard(); showFamilyPopup();
    return { ok: true };
  } catch (e) {
    const msg = String(e.message || '');
    if (/already exists/i.test(msg)) { showAlreadyExists(); return { ok: false, exists: true }; }
    setAuthMsg(msg, 'err');
    flashCreateButton();
    return { ok: false };
  }
}
$('switchToSignin').onclick = () => { $('switchToSignin').style.display = 'none'; openAuth('signin'); };
$('confirmCode').onclick = async () => {
  try {
    await api('/api/auth/verify-code', { method: 'POST', body: JSON.stringify({ email: $('auEmail').value.trim(), code: $('auCode').value.trim() }) });
    setAuthMsg('Email verified — creating your account…', 'ok');
    if (currentUser) loadDashboard();
    // Auto-create: no extra tap needed once everything is filled in.
    const missing = signupMissingFields();
    if (missing.length) {
      setAuthMsg('Email verified. Please enter ' + missing.join(', ') + ', then tap Create my account.', 'err');
      flashCreateButton();
      return;
    }
    await createAccountFlow();
  } catch (e) { setAuthMsg(e.message, 'err'); }
};
$('createAccount').onclick = () => createAccountFlow();

// ---- Admin Panel (admin account only) ----
async function loadAdmin() {
  if (!isAdmin()) return;
  try {
    const o = await api('/api/admin/overview');
    const t = o.totals;
    $('adminOverview').innerHTML = '<strong>Storage:</strong> ' + esc(o.storage) + ' (Postgres keeps customer data when Render restarts; JSON file is the local fallback)'
      + '<br><strong>Customers:</strong> ' + t.users
      + ' · <strong>Orders:</strong> ' + t.orders + ' (' + money(t.orderValue) + ' total)'
      + ' · <strong>Stock/token requests:</strong> ' + t.stockRequests
      + '<br><strong>Investment requests:</strong> ' + t.investments + ' (' + money(t.investmentAmount) + ')'
      + ' · <strong>Super Plus subscriptions:</strong> ' + t.subscriptions
      + ' · <strong>Donations:</strong> ' + t.donations + ' (' + money(t.donationAmount) + ')'
      + ' · <strong>Family Support requests:</strong> ' + (t.familySupportRequests || 0)
      + (o.recentOrders.length ? '<h3>Latest orders</h3>' + o.recentOrders.map((x) => '<div class="panel"><strong>' + esc(x.modelName) + ' ' + esc(x.trim) + '</strong> — ' + money(x.price) + '<br>Order: <strong>' + esc(x.id) + '</strong> · ' + esc(x.status) + '<br>Customer: ' + esc(x.userName) + ' (' + esc(x.userEmail) + ')<br>Payment: ' + esc(x.paymentMethod) + ' · Down payment due now: ' + money(x.downPaymentDueNow) + (x.receipt ? '<br>Receipt: ' + esc(x.receipt.filename) : '') + '</div>').join('') : '<p class="muted">No orders yet.</p>');
    const walletData = await api('/api/admin/wallet-payments');
    $('adminWalletPayments').innerHTML = walletData.payments.length ? walletData.payments.map((p) => '<div class="panel"><strong>' + esc(p.asset) + ' — ' + Number(p.amount).toLocaleString() + ' ' + esc(p.asset) + '</strong> · ' + esc(p.purpose) + '<br>Customer: ' + esc(p.customerName) + ' (' + esc(p.customerEmail) + ')<br>Reference: <strong>' + esc(p.id) + '</strong> · Status: <strong>' + esc(p.status) + '</strong><br>Transaction hash: <code class="hash-wrap">' + esc(p.txHash) + '</code><br>Submitted: ' + esc(new Date(p.createdAt).toLocaleString()) + (p.reviewedAt ? '<br>Reviewed: ' + esc(new Date(p.reviewedAt).toLocaleString()) : '') + '<br><label>Admin note (optional)</label><input id="wallet-note-' + esc(p.id) + '" maxlength="500" value="' + esc(p.adminNote || '') + '" placeholder="Reason / confirmation details"><div class="row wallet-actions"><button class="btn-dark" type="button" onclick="setWalletPaymentStatus(\'' + esc(p.id) + '\', \'Approved\')">Approve</button><button class="btn-ghost" type="button" onclick="setWalletPaymentStatus(\'' + esc(p.id) + '\', \'Under review\')">Under review</button><button class="btn-ghost" type="button" onclick="setWalletPaymentStatus(\'' + esc(p.id) + '\', \'Rejected\')">Reject</button><span id="wallet-admin-msg-' + esc(p.id) + '" class="small muted"></span></div></div>').join('') : '<p class="muted">No wallet payment submissions yet.</p>';
    const c = await api('/api/admin/customers');
    $('adminCustomers').innerHTML = c.customers.length ? c.customers.map((u) => '<div class="panel"><strong>' + esc(u.name) + '</strong> — ' + esc(u.email) + (u.emailVerified ? ' <span class="badge">Verified</span>' : ' <span class="small">Not verified</span>') + '<br>Phone: ' + esc(u.phone || '—') + ' · Joined: ' + esc(new Date(u.createdAt).toLocaleDateString()) + '<br>Orders: ' + u.counts.orders + ' · Stock/token: ' + u.counts.stockRequests + ' · Investments: ' + u.counts.investments + ' · Super Plus: ' + u.counts.subscriptions + ' · Donations: ' + u.counts.donations + ' · Family Support: ' + (u.counts.familySupportRequests || 0) + '<br><button class="btn-dark" type="button" onclick="loadAdminCustomer(\'' + u.id + '\')">View customer</button></div>').join('') : '<p class="muted">No customers yet.</p>';
    const f = await api('/api/admin/family-support');
    $('adminFamily').innerHTML = f.requests.length ? f.requests.map((r) => '<div class="panel"><strong>' + esc(r.parentName) + '</strong> — Ref: <strong>' + esc(r.id) + '</strong> · Status: <strong>' + esc(r.status) + '</strong>' + (r.status === 'Approved' && r.approvedAmount != null ? ' · Approved amount: <strong>' + money(r.approvedAmount) + '</strong>' : '') + '<br>' + esc(r.userName || '') + ' (' + esc(r.userEmail || r.email) + ') · Phone: ' + esc(r.phone || '—') + '<br>Children: ' + esc(String(r.childrenCount)) + ' · Ages: ' + esc(r.childrenAges) + ' · ' + esc(r.city) + ', ' + esc(r.state) + (r.idType ? ' · ID type: ' + esc(r.idType) : '') + (r.notes ? '<br>Notes: ' + esc(r.notes) : '') + '<br>Sent: ' + esc(new Date(r.createdAt).toLocaleString()) + '<br><label>Change status</label><select id="famstat-' + esc(r.id) + '">' + ['Received', 'Reviewing', 'Approved', 'Declined'].map((s) => '<option value="' + s + '"' + (s === r.status ? ' selected' : '') + '>' + s + '</option>').join('') + '</select> <label>Approved amount (USD) — set only when approving; decided per case, no default</label><input id="famamt-' + esc(r.id) + '" type="number" min="0" step="1" placeholder="e.g. 500" value="' + (r.approvedAmount != null ? esc(String(r.approvedAmount)) : '') + '"> <button class="btn-dark" type="button" onclick="setFamilyStatus(\'' + esc(r.id) + '\')">Save status</button> <span id="famstatmsg-' + esc(r.id) + '" class="small muted"></span></div>').join('') : '<p class="muted">No Family Support requests yet.</p>';
  } catch (e) { $('adminOverview').innerHTML = '<p class="muted">Admin data unavailable: ' + esc(e.message) + '</p>'; }
}
async function setFamilyStatus(id) {
  if (!isAdmin()) return;
  const sel = $('famstat-' + id); if (!sel) return;
  const msg = $('famstatmsg-' + id);
  const amtInput = $('famamt-' + id);
  const body = { status: sel.value };
  if (amtInput && amtInput.value !== '') body.approvedAmount = Number(amtInput.value);
  try { const j = await api('/api/admin/family-support/' + encodeURIComponent(id), { method: 'PATCH', body: JSON.stringify(body) }); if (msg) msg.textContent = 'Status saved: ' + sel.value + (j.request && j.request.status === 'Approved' && j.request.approvedAmount != null ? ' — approved amount ' + money(j.request.approvedAmount) + '.' : '.'); loadAdmin(); } catch (e) { if (msg) msg.textContent = e.message; }
}
async function loadAdminCustomer(id) {
  if (!isAdmin()) return;
  try {
    const j = await api('/api/admin/customers/' + encodeURIComponent(id));
    const list = (arr, fn) => arr.length ? arr.map(fn).join('') : '<p class="muted">Nothing yet.</p>';
    $('adminDetail').innerHTML = '<div class="panel"><strong>' + esc(j.user.name) + '</strong><br>Email: ' + esc(j.user.email) + ' — ' + (j.user.emailVerified ? '<span class="badge">Verified</span>' : '<span class="small">Not verified</span>') + '<br>Phone: ' + esc(j.user.phone || '—') + '<br>Joined: ' + esc(new Date(j.user.createdAt).toLocaleString()) + '</div>'
      + '<h3>Addresses</h3>' + list(j.addresses, (a) => '<div class="panel">' + esc(a.billingName) + '<br>' + esc(a.deliveryAddress) + (a.phone ? '<br>' + esc(a.phone) : '') + '</div>')
      + '<h3>Orders</h3>' + list(j.orders, (o) => '<div class="panel"><strong>' + esc(o.modelName) + ' ' + esc(o.trim) + '</strong> ' + (o.preorder ? '(Pre-order) ' : '') + '— ' + money(o.price) + '<br>Order: <strong>' + esc(o.id) + '</strong> · ' + esc(o.status) + '<br>Payment: ' + esc(o.paymentMethod) + ' · Down payment: ' + money(o.downPayment) + ' · Due now: ' + money(o.downPaymentDueNow) + ' · Balance: ' + money(o.balanceAfterDownPayment) + (o.receipt ? '<br>Receipt: ' + esc(o.receipt.filename) : '') + '</div>')
      + '<h3>Stock / token requests</h3>' + list(j.stockRequests, (s) => '<div class="panel">' + esc(s.symbol) + ' — $' + Number(s.amount).toLocaleString() + ' · request only</div>')
      + '<h3>Investment requests</h3>' + list(j.investments, (v) => '<div class="panel">' + esc(v.planName) + ' — $' + Number(v.amount).toLocaleString() + ' · ' + esc(v.duration) + ' · request only</div>')
      + '<h3>Super Plus subscriptions</h3>' + list(j.subscriptions, (s) => '<div class="panel"><span class="badge">Super Plus</span> ' + esc(s.period) + ' — ' + money(s.price) + ' · Ref: <strong>' + esc(s.id) + '</strong> · ' + esc(s.status) + '</div>')
      + '<h3>Donations</h3>' + list(j.donations, (d) => '<div class="panel">' + esc(d.cause) + ' — $' + Number(d.amount).toLocaleString() + '</div>')
      + '<h3>Family Support requests</h3>' + list(j.familySupportRequests || [], (f) => '<div class="panel"><strong>' + esc(f.parentName) + '</strong> — Ref: <strong>' + esc(f.id) + '</strong> · Status: <strong>' + esc(f.status) + '</strong>' + (f.status === 'Approved' && f.approvedAmount != null ? ' · Approved amount: <strong>' + money(f.approvedAmount) + '</strong>' : '') + '<br>Children: ' + esc(String(f.childrenCount)) + ' · Ages: ' + esc(f.childrenAges) + ' · ' + esc(f.city) + ', ' + esc(f.state) + '</div>');
    $('adminDetail').scrollIntoView();
  } catch (e) { $('adminDetail').innerHTML = '<p class="muted">Could not load customer: ' + esc(e.message) + '</p>'; }
}

// ---- Dashboard / Settings / Super Plus / Donations ----
async function loadDashboard() {
  if (!currentUser) return;
  try {
    const j = await api('/api/dashboard');
    $('dashboard').style.display = '';
    $('profileBox').innerHTML = '<strong>' + esc(j.user.name) + '</strong><br>Email: ' + esc(j.user.email) + ' — ' + (j.user.emailVerified ? '<span class="badge">Verified</span>' : '<span class="small">Not verified</span>') + '<br>Phone: ' + esc(j.user.phone || '—') + (j.user.emailVerified ? '' : '<br><span class="small">Verify your email from the sign-up panel (top right).</span>');
    const list = (arr, fn) => arr.length ? arr.map(fn).join('') : '<p class="muted">Nothing yet.</p>';
    $('ordersBox').innerHTML = list(j.orders, (o) => '<div class="panel"><strong>' + esc(o.modelName) + ' ' + esc(o.trim) + '</strong> ' + (o.preorder ? '(Pre-order) ' : '') + '— ' + money(o.price) + '<br>Order: <strong>' + esc(o.id) + '</strong> · ' + esc(o.status) + '<br>Down payment: ' + money(o.downPayment) + ' · Due now: ' + money(o.downPaymentDueNow) + ' · Balance: ' + money(o.balanceAfterDownPayment) + ' · Strategy: ' + esc(o.downPaymentStrategy) + (o.receipt ? '<br>Receipt: ' + esc(o.receipt.filename) : '') + '</div>');
    const walletOrders = (j.orders || []).filter((o) => String(o.modelId || '').startsWith('wallet-payment:'));
    $('walletPaymentsBox').innerHTML = walletOrders.length ? walletOrders.map((o) => '<div class="panel"><strong>' + esc(String(o.modelId).split(':')[1]) + '</strong> · ' + esc(o.trim) + ' · ' + Number(o.price).toLocaleString() + ' ' + esc(String(o.modelId).split(':')[1]) + '<br>Reference: <strong>' + esc(o.id) + '</strong> · <span class="payment-status">' + esc(o.status) + '</span><br>Submitted: ' + esc(new Date(o.createdAt).toLocaleString()) + '</div>').join('') : '<p class="muted">No wallet payments submitted yet.</p>';
    $('stockBox').innerHTML = list(j.stockRequests, (s) => '<div class="panel">' + esc(s.symbol) + ' — $' + Number(s.amount).toLocaleString() + ' · request only</div>');
    $('investBox').innerHTML = list(j.investments, (v) => '<div class="panel">' + esc(v.planName) + ' — $' + Number(v.amount).toLocaleString() + ' · ' + esc(v.duration) + ' · request only</div>');
    $('energyBox').innerHTML = list(j.energyRequests || [], (e) => '<div class="panel"><strong>' + esc(e.product) + '</strong> — Request: <strong>' + esc(e.id) + '</strong><br>' + esc(e.address || '') + (e.systemSize ? ' · ' + esc(e.systemSize) : '') + '<br><span class="muted">Request only — no payment taken. We will get back to you with a quote.</span></div>');
    $('familyBox').innerHTML = list(j.familySupportRequests || [], (f) => '<div class="panel"><strong>' + esc(f.parentName) + '</strong> — Reference: <strong>' + esc(f.id) + '</strong> · Status: <strong>' + esc(f.status) + '</strong>' + (f.status === 'Approved' && f.approvedAmount != null ? '<br><strong>Approved amount: ' + money(f.approvedAmount) + '</strong>' : '') + '<br>Children: ' + esc(String(f.childrenCount)) + ' · Ages: ' + esc(f.childrenAges) + ' · ' + esc(f.city) + ', ' + esc(f.state) + '<br><span class="muted">Request only — no payment is promised and no fee is charged. Questions: teslamotoroffical@gmail.com.</span></div>');
    $('subsBox').innerHTML = list(j.subscriptions, (s) => '<div class="panel"><span class="badge">Super Plus</span> ' + esc(s.period) + ' — ' + money(s.price) + ' · Ref: <strong>' + esc(s.id) + '</strong> · ' + esc(s.status) + '</div>');
    $('donationsBox').innerHTML = list(j.donations, (d) => '<div class="panel">' + esc(d.cause) + ' — $' + Number(d.amount).toLocaleString() + '</div>');
    if (isAdmin()) loadAdmin();
  } catch (e) { /* dashboard is optional until signed in */ }
}
$('saveSettings').onclick = async () => {
  if (!currentUser) { openAuth(); return; }
  try { await api('/api/settings', { method: 'PUT', body: JSON.stringify({ securityGuard: $('setGuard').checked, twoFA: $('set2fa').checked, signInMethod: $('setMethod').value }) }); $('settingsMsg').textContent = 'Settings saved.'; } catch (e) { $('settingsMsg').textContent = e.message; }
};
$('checkUpdate').onclick = () => { $('updateMsg').textContent = 'Latest version — checked ' + new Date().toLocaleString() + '. Reload the page to apply any update.'; };
function renderSettingsExtras() {
  $('superPlusBenefits').innerHTML = '<ul>' + D.SUPER_PLUS_BENEFITS.map((b) => '<li><strong>' + esc(b.title) + ':</strong> ' + esc(b.detail) + '</li>').join('') + '</ul><p class="small">Annual saves $10 vs 12 monthly payments. Priority attention never guarantees returns, trades or outcomes.</p>';
  $('donateBox').innerHTML = D.DONATION_CAUSES.map((c) => '<div class="panel"><strong>' + esc(c.label) + '</strong><p class="small">' + esc(c.detail) + '</p><label>Amount (USD)</label><input id="don-' + c.id + '" type="number" min="1" value="10"><button class="btn-dark" type="button" onclick="donate(\'' + c.id + '\')">Save donation request</button></div>').join('');
}
async function donate(cause) {
  if (!currentUser) { openAuth(); return; }
  const amt = Number(($('don-' + cause) || {}).value || 0);
  try { await api('/api/donations', { method: 'POST', body: JSON.stringify({ cause, amount: amt }) }); alert('Donation request saved. No payment is taken on this site.'); loadDashboard(); } catch (e) { alert(e.message); }
}
function updateSpPanels() { const el = $('spPayPanels'); if (el) el.innerHTML = payPanelHTML($('spPay').value); }
$('spPay').onchange = updateSpPanels;
updateSpPanels();
$('spCheckout').onclick = async () => {
  if (!currentUser) { openAuth(); return; }
  const period = $('spPeriod').value;
  const price = period === 'annual' ? 50 : 5;
  try {
    const j = await api('/api/subscriptions', { method: 'POST', body: JSON.stringify({ period, paymentMethod: $('spPay').value, paymentReference: $('spRef').value }) });
    $('spMsg').innerHTML = '<strong>Super Plus subscription saved.</strong><br>Reference: <strong>' + esc(j.reference) + '</strong> — ' + esc(period) + ', ' + money(price) + '. Pay by your chosen method and upload a receipt below. No live card payment is processed on this page.'
      + '<br><br><label>Upload receipt / proof (image or PDF, up to 8 MB)</label><input type="file" id="spReceipt" accept="image/*,application/pdf"><button class="btn-dark" type="button" id="spUpload">Upload receipt</button> <span id="spUpMsg" class="small muted"></span>';
    $('spUpload').onclick = () => uploadReceipt('/api/subscriptions/' + j.reference + '/receipt', $('spReceipt'), $('spUpMsg'));
    loadDashboard();
  } catch (e) { $('spMsg').textContent = e.message; }
};
$('refreshMarket').onclick = loadMarket;

// ---- Support bot (answers only from this site's information) ----
function botAnswer(q0) {
  const q = q0.toLowerCase();
  const has = (...w) => w.some((x) => q.includes(x));
  if (has('roadster') && has('invest')) return 'Use "Invest in new Tesla Roadster" in Investment Options — from $10, any custom amount. It is saved as a REQUEST only: no investment is made, no money is taken, returns are never guaranteed.';
  if (has('roadster') && has('pre-order', 'preorder', 'pre order')) return 'You can Pre-order the new Tesla Roadster for $400,000 exactly — open the Roadster and use the Pre-order option. Checkout is direct on the site, and your pre-order is saved in your dashboard with an order number.';
  if (has('down payment', 'downpayment', 'deposit', 'instalment', 'installment')) return 'Every car needs a 30% down payment from its discounted price (Roadster: 30% of $400,000 = $120,000; Model 3 from $23,178: $6,953). At checkout choose: (1) full 30% upfront, (2) split the 30% into 3 instalments (Model 3: $2,318 + $2,318 + $2,317), or (3) pay 10% now and the rest before delivery.';
  if (has('bitcoin', 'btc')) return 'To pay with Bitcoin, use the orange Bitcoin (BTC) ONLY panel at checkout. BTC wallet address: ' + D.BTC_ADDRESS + ' — send ONLY Bitcoin there, never Solana.';
  if (has('ethereum', 'ether', 'eth')) return 'Ethereum (ETH) payment address: ' + D.ETH_ADDRESS + '. Use only the Ethereum network and independently verify the invoice and seller before sending funds.';
  if (has('solana', 'sol')) return 'To pay with Solana, use the green Solana (SOL) ONLY panel at checkout. SOL wallet address: ' + D.SOL_ADDRESS + ' — send ONLY Solana there, on the Solana network, never Bitcoin.';
  if (has('bank', 'transfer')) return 'Bank transfer: ' + D.BANK_NAME + ', account holder ' + D.BANK_HOLDER + ', account ending ' + D.BANK_ACCOUNT_LAST4 + ', routing ending ' + D.BANK_ROUTING_LAST4 + '. Only the last 4 digits are shown; full details are sent privately after order confirmation.';
  if (has('gift card', 'apple', 'razer', 'steam')) return 'We accept Apple, Razer and Steam gift cards at checkout. Enter the card code as the payment reference and upload a photo or PDF of the card/receipt as proof (up to 8 MB).';
  if (has('debit', 'credit card', 'card payment')) return 'Checkout is direct on this site. On the debit card option, no live card payment is processed on the page — that is stated plainly on the debit panel.';
  if (has('receipt', 'proof', 'upload')) return 'Upload a payment receipt or proof (image or PDF, up to 8 MB) right after placing an order, or later from your dashboard. Once uploaded, the order status changes to "Receipt uploaded — payment being verified".';
  if (has('super plus', 'premium', 'subscription')) return 'Super Plus is $5 monthly or $50 annually in Settings. Benefits include special security administration and attention, priority support, priority Security Guard / 2FA setup help, priority receipt verification, early access, a member badge, and priority handling for requests. Checkout is in Settings.';
  if (has('solar', 'powerwall', 'energy', 'roof')) return 'Tesla Energy (prices are estimates): Solar Panels from $15,000 (about 400 W per panel, 25-year panel warranty), Solar Roof from $50,000 (solar tiles that replace your roof, 25-year tile warranty), Powerwall from $11,500 (13.5 kWh storage, 11.5 kW continuous power, backup during outages, stack multiple units), Powerwall + Solar from $26,500. Each one has a "Buy — checkout" button in the Energy section with the same payment methods as cars (debit card, bank transfer, Bitcoin, Solana or Ethereum) and receipt upload. You can also use the "Get an Energy quote" form — that saves a request only, no payment.';
  if (has('price', 'cost', 'much', 'discount', '40%')) return 'Illustrative showcase figures only (not official Tesla prices; verify a written seller quote): Model 3 from $23,178 ($38,630), Model Y from $24,978 ($41,630), Model S $57,978 ($96,630), Model X $60,978 ($101,630), Cybertruck $43,341 ($72,235), Semi $156,000 ($260,000), Roadster $400,000 with no reduction. Tesla Energy (estimates): Solar Panels from $15,000, Solar Roof from $50,000, Powerwall from $11,500, Powerwall + Solar from $26,500. Super Plus: $5 monthly / $50 annually.';
  if (has('family support', 'child support', 'family', 'children')) return 'Family Support: fill in the Family Support form (in the menu, next to Settings). It is a REQUEST only — no payment is promised and no fee is charged. You will get a reference like FAM-XXXX, and you can follow its status (Received → Reviewing → Approved / Declined) in your dashboard. If your request is approved, the amount decided at review shows in your dashboard — no amount is shown before approval. Questions: ' + D.SUPPORT_EMAIL + '.';
  if (has('kraken', 'robinhood', 'broker')) return 'Connected brokers (in Settings): Kraken and Robinhood. Both show live crypto prices from their public APIs — no key needed for prices. With an API key set in Render, the admin can also check the account balance there. Connection support only — no live trading, no automatic trades, no money movement. Requests on this site are saved for Robert to place manually.';
  if (has('official', 'affiliat', 'endorsed', 'showcase', 'real tesla')) return 'This is a showcase built for Robert. Support: ' + D.SUPPORT_EMAIL + '.';
  if (has('hello', 'hi', 'hey')) return 'Hello! I can help with model prices and specs, illustrative catalogue prices, Bitcoin, Solana and Ethereum payment-reference options, receipt uploads, stock/token requests and charging. Support email: ' + D.SUPPORT_EMAIL + '.';
  return 'I can answer questions about this site: model prices and specs, illustrative catalogue prices, the 30% down payment and its three strategies, how to submit a payment reference using Bitcoin, Solana or Ethereum after verifying a written invoice, receipt uploads, stock & token requests, Family Support requests (request only — no fee, no promised payment), Settings and Super Plus ($5 monthly / $50 annually). For anything else, email ' + D.SUPPORT_EMAIL + '.';
}
function botSay(text, me) {
  const d = document.createElement('div'); d.className = 'bubble' + (me ? ' me' : ''); d.textContent = text; $('botLog').appendChild(d); d.scrollIntoView();
}
$('botBtn').onclick = () => {
  $('botPanel').classList.toggle('open');
  if (currentUser) {
    if (!$('botName').value) $('botName').value = currentUser.name || '';
    if (!$('botEmail').value) $('botEmail').value = currentUser.email || '';
  }
  if ($('botLog').children.length === 0) botSay('Hello! I can answer common website questions. To contact a person, write your message and tap “Send message to human support”.');
};
$('botSend').onclick = () => {
  const v = $('botInput').value.trim(); if (!v) return;
  botSay(v, true); $('botInput').value = ''; botSay(botAnswer(v));
};
$('botContactBtn').onclick = async () => {
  const message = $('botInput').value.trim();
  const name = currentUser ? currentUser.name : $('botName').value.trim();
  const email = currentUser ? currentUser.email : $('botEmail').value.trim();
  if (!message) { $('botStatus').textContent = 'Write your message first.'; return; }
  if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    $('botStatus').textContent = 'Enter your name and a valid email so support can reply.';
    return;
  }
  const button = $('botContactBtn'); button.disabled = true; button.textContent = 'Sending…';
  $('botStatus').textContent = '';
  try {
    const result = await api('/api/support-enquiries', { method: 'POST', body: JSON.stringify({
      name, email, interest: 'Support chat message', message, website: ''
    }) });
    botSay(message, true); $('botInput').value = '';
    botSay('Your message has been sent to the support team. They can reply to you by email.');
    $('botStatus').textContent = result.message || 'Message sent.';
  } catch (e) {
    $('botStatus').textContent = e.message || 'Message could not be sent. Please try again.';
  } finally { button.disabled = false; button.textContent = 'Send message to human support'; }
};
$('botInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) $('botSend').click(); });

// ---- Hero carousel (auto-rotating, dots/arrows, swipe) ----
(function initCarousel() {
  const car = $('heroCarousel'); if (!car) return;
  const slides = Array.from(car.querySelectorAll('.slide'));
  const dotsBox = $('carDots');
  let idx = 0, timer = null, touchX = null;
  dotsBox.innerHTML = slides.map((_, i) => '<button type="button" aria-label="Go to slide ' + (i + 1) + '"' + (i === 0 ? ' class="active"' : '') + '></button>').join('');
  const dots = Array.from(dotsBox.querySelectorAll('button'));
  function show(i) {
    idx = (i + slides.length) % slides.length;
    slides.forEach((s, k) => s.classList.toggle('active', k === idx));
    dots.forEach((d, k) => d.classList.toggle('active', k === idx));
  }
  function start() { stop(); timer = setInterval(() => show(idx + 1), 5000); }
  function stop() { if (timer) { clearInterval(timer); timer = null; } }
  $('carPrev').onclick = () => { show(idx - 1); start(); };
  $('carNext').onclick = () => { show(idx + 1); start(); };
  dots.forEach((d, i) => { d.onclick = () => { show(i); start(); }; });
  car.addEventListener('mouseenter', stop);
  car.addEventListener('mouseleave', start);
  car.addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; stop(); }, { passive: true });
  car.addEventListener('touchend', (e) => {
    if (touchX === null) return;
    const dx = e.changedTouches[0].clientX - touchX;
    if (Math.abs(dx) > 40) show(idx + (dx < 0 ? 1 : -1));
    touchX = null; start();
  }, { passive: true });
  document.addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft') { show(idx - 1); start(); } if (e.key === 'ArrowRight') { show(idx + 1); start(); } });
  start();
})();


// ---- Test-drive enquiry (request only; no appointment is confirmed) ----
window.requestTestDrive = function (modelId) {
  const model = (D.MODELS || []).find((item) => item.id === modelId);
  if (model) $('tdModel').value = model.name;
  $('test-drive').scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('tdName').focus({ preventScroll: true });
};
$('testDriveForm')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('tdSubmit');
  const message = $('tdMsg');
  const model = $('tdModel').value.trim();
  const name = $('tdName').value.trim();
  const email = $('tdEmail').value.trim();
  const phone = $('tdPhone').value.trim();
  const location = $('tdLocation').value.trim();
  const date = $('tdDate').value;
  const time = $('tdTime').value;
  const notes = $('tdNotes').value.trim();
  const form = $('testDriveForm');
  const emailIsValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
  const phoneDigits = phone.replace(/\D/g, '');
  if (!form.checkValidity() || !model || !name || !emailIsValid || phoneDigits.length < 7 || !location || !date || !time) {
    message.textContent = 'Please enter correct details in all required fields, including a valid email address and phone number.';
    const firstInvalid = form.querySelector(':invalid');
    if (firstInvalid) firstInvalid.focus();
    else if (!emailIsValid) $('tdEmail').focus();
    else if (phoneDigits.length < 7) $('tdPhone').focus();
    return;
  }
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const selectedDate = new Date(date + 'T00:00:00');
  if (Number.isNaN(selectedDate.getTime()) || selectedDate < today) {
    message.textContent = 'Please choose today or a future date.';
    $('tdDate').focus();
    return;
  }
  button.disabled = true;
  button.textContent = 'Submitting…';
  message.textContent = '';
  try {
    const result = await api('/api/support-enquiries', {
      method: 'POST',
      body: JSON.stringify({
        name, email, website: $('tdWebsite').value,
        interest: 'Test-drive request — ' + model,
        message: [
          'Test-drive request (not a confirmed appointment)',
          'Model: ' + model,
          'Preferred date: ' + date,
          'Preferred time: ' + time,
          'Preferred location: ' + location,
          'Phone: ' + phone,
          'Additional details: ' + (notes || 'None'),
          'Customer has been informed that this is not an official Tesla booking.'
        ].join('\n')
      })
    });
    message.textContent = 'Successfully submitted.';
    button.textContent = 'Successfully submitted';
    button.disabled = true;
    alert('Your test-drive request has been successfully submitted. Our support team will get back to you soon. This is a request only, not a confirmed appointment.');
    form.reset();
  } catch (error) {
    message.textContent = error.message || 'Your request could not be submitted. Please check your details and try again.';
    button.disabled = false;
    button.textContent = 'Submit request';
  }
});

// ---- Init ----
renderModels();
renderProductCatalog();
renderPlans();
renderSettingsExtras();
refreshMe().then(() => { if (currentUser) loadDashboard(); });
loadMarket();
loadBrokers();


// Compact investment invitation: shown every three minutes while
// the page is open. Dismissal hides this instance; it never blocks forms
// or checkout and does not imply an investment offer or guaranteed return.
(function setupInvestmentInvite(){
  const panel=$('investmentInvite');
  if(!panel) return;
  const close=()=>{panel.style.display='none';};
  $('investmentInviteClose').addEventListener('click',close);
  $('investmentInviteLater').addEventListener('click',close);
  $('investmentInviteExplore').addEventListener('click',()=>{close();$('invest').scrollIntoView({behavior:'smooth'});});
  window.setInterval(()=>{
    if(document.visibilityState==='visible' && !document.getElementById('authModal')?.classList.contains('open') && !document.getElementById('checkoutModal')?.classList.contains('open')){
      panel.style.display='block';
    }
  },180000);
})();


// Wallet payments: submissions are recorded in the customer dashboard and
// require an administrator to independently verify the blockchain transfer.
(function setupWalletPayments() {
  const addresses = { BTC: D.BTC_ADDRESS, ETH: D.ETH_ADDRESS, SOL: D.SOL_ADDRESS };
  [['btcWalletAddress','BTC'],['ethWalletAddress','ETH'],['solWalletAddress','SOL']].forEach(([id,asset]) => {
    const el = $(id); if (el) el.textContent = addresses[asset] || 'Wallet address not configured';
  });
  [['copyBtcWallet','BTC'],['copyEthWallet','ETH'],['copySolWallet','SOL']].forEach(([id,asset]) => {
    const btn = $(id); if (btn) btn.onclick = () => copyText(addresses[asset] || '', btn);
  });
  const submit = $('walletSubmit');
  if (submit) submit.onclick = async () => {
    if (!currentUser) { $('walletMsg').textContent = 'Please sign in before submitting payment proof.'; openAuth('signin'); return; }
    const asset = $('walletAsset').value;
    const amount = Number($('walletAmount').value);
    const txHash = $('walletTxHash').value.trim();
    const msg = $('walletMsg');
    if (!Number.isFinite(amount) || amount <= 0 || !txHash) { msg.textContent = 'Enter a valid coin amount and transaction hash.'; return; }
    submit.disabled = true; submit.textContent = 'Submitting…'; msg.textContent = '';
    try {
      const result = await api('/api/wallet-payments', { method: 'POST', body: JSON.stringify({
        asset, purpose: $('walletPurpose').value, amount, txHash
      }) });
      msg.textContent = 'Successfully submitted! Waiting for approval. Reference: ' + result.reference;
      $('walletAmount').value = ''; $('walletTxHash').value = '';
      await loadDashboard();
    } catch (e) { msg.textContent = e.message; }
    finally { submit.disabled = false; submit.textContent = 'Submit for manual approval'; }
  };
})();
window.setWalletPaymentStatus = async function(id, status) {
  if (!isAdmin()) return;
  const msg = $('wallet-admin-msg-' + id);
  const note = $('wallet-note-' + id);
  try {
    await api('/api/admin/wallet-payments/' + encodeURIComponent(id), {
      method: 'PATCH', body: JSON.stringify({ status, adminNote: note ? note.value : '' })
    });
    if (msg) msg.textContent = 'Saved: ' + status;
    await loadAdmin();
  } catch (e) { if (msg) msg.textContent = e.message; }
};
