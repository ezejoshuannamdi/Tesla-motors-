/* Additive customer-experience upgrades. Existing checkout, catalog, auth and pricing are untouched. */
(function () {
  'use strict';
  const email = 'teslamotorofficial@gmail.com';
  const products = [
    { name: 'Wall Connector', type: 'Home charging', detail: 'A fixed home charging unit. Ask for installation and compatibility guidance.' },
    { name: 'Mobile Connector', type: 'Portable charging', detail: 'A portable charging option for compatible outlets and vehicles. Confirm local adapter availability.' },
    { name: 'Universal Wall Connector', type: 'Home charging', detail: 'A home charging option designed for broad EV compatibility. Confirm regional availability.' },
    { name: 'Charging installation', type: 'Service', detail: 'Request a site assessment for wiring, electrical capacity and installation.' },
    { name: 'Powerwall expansion', type: 'Home energy', detail: 'Ask about adding storage capacity to an existing home energy system.' },
    { name: 'Solar + storage consultation', type: 'Home energy', detail: 'Request a tailored solar and battery sizing consultation.' }
  ];
  const faq = [
    ['How do I place a vehicle order?', 'Open Models, choose a vehicle and trim, then use the existing checkout. You must sign in. The site saves an order request; it does not collect live card payments.'],
    ['Are the displayed discounts official Tesla offers?', 'This is a showcase website. Confirm availability, pricing, discounts, delivery and any offer terms directly with the seller before paying.'],
    ['How do I pay?', 'The current checkout displays bank transfer, Bitcoin, Solana and gift-card reference options. Payments are manually verified. Never send funds until you have independently verified the recipient and order details.'],
    ['How do I upload proof of payment?', 'After submitting an order, use the receipt upload control in the checkout. Images and PDFs up to 8 MB are accepted.'],
    ['Are investments or crypto trades executed here?', 'No. Investment and stock/token forms save requests only. No brokerage trade, investment allocation or money movement is executed by this site. Returns are not guaranteed.'],
    ['How can I track my request?', 'Sign in and open Dashboard. Your saved orders and requests appear there. For help, email teslamotorofficial@gmail.com with your reference number.'],
    ['I cannot sign in or verify my email. What should I do?', 'Check your spam folder and confirm the email address. If the verification email is not delivered, contact teslamotorofficial@gmail.com. Email delivery requires a configured sender on the server.'],
    ['How do I get a product or installation quote?', 'Use the product enquiry cards below or email teslamotorofficial@gmail.com. Product availability, installation, taxes and final pricing must be confirmed for your location.']
  ];
  const style = document.createElement('style');
  style.textContent = `
    #sales-upgrades .upgrade-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px}
    #sales-upgrades .upgrade-card{background:#17191d;border:1px solid #343840;border-radius:12px;padding:16px}
    #sales-upgrades .upgrade-card h3{margin-top:0}
    #sales-upgrades .upgrade-muted{color:#aeb4bd;font-size:.9rem}
    #sales-upgrades input,#sales-upgrades select{max-width:100%}
    #sales-upgrades .faq-item{border-bottom:1px solid #343840;padding:12px 0}
    #sales-upgrades .faq-item summary{cursor:pointer;font-weight:700}
    #sales-upgrades .faq-item p{color:#c4c9d1}
    #sales-upgrades .metric{font-size:1.4rem;font-weight:800}
    #sales-upgrades .upgrade-honeypot{position:absolute!important;left:-10000px!important;width:1px!important;height:1px!important;overflow:hidden!important}
  `;
  document.head.appendChild(style);
  const host = document.getElementById('sales-upgrades');
  if (!host) return;
  host.innerHTML = `
    <section id="new-products"><h2>More products &amp; services</h2>
      <p class="upgrade-muted">Additional enquiry categories. These are not added to checkout and have no invented prices or promised stock. Availability, regional compatibility and final quotes must be confirmed.</p>
      <div class="upgrade-grid" id="upgradeProducts"></div>
    </section>
    <section id="investment-tools"><h2>Investment scenario calculator</h2>
      <div class="panel">
        <p class="upgrade-muted">Illustrative compound-growth maths only — not a forecast, offer, recommendation or promise of returns. Actual investments can lose value.</p>
        <label for="scenarioAmount">Hypothetical starting amount (USD)</label><input id="scenarioAmount" type="number" min="1" max="10000000" step="1" value="1000">
        <label for="scenarioRate">Hypothetical annual rate</label><select id="scenarioRate"><option value="-20">-20% (loss scenario)</option><option value="0">0% (no growth)</option><option value="5" selected>5% (illustration)</option><option value="10">10% (illustration)</option><option value="20">20% (highly optimistic illustration)</option></select>
        <label for="scenarioYears">Time period (years)</label><input id="scenarioYears" type="number" min="1" max="40" value="5">
        <p>Illustrative ending value: <span class="metric" id="scenarioResult">$1,276.28</span></p>
        <p class="upgrade-muted" id="scenarioDisclaimer">Assumes a constant annual rate compounded yearly, before fees, taxes and inflation. Real returns vary and may be negative.</p>
      </div>
    </section>
    <section id="help-centre"><h2>Customer Help Centre</h2>
      <div class="panel">
        <label for="helpSearch">Search help topics</label><input id="helpSearch" type="search" placeholder="Try: payment, receipt, order, sign-in…">
        <div id="helpFaq"></div>
        <p><a class="btn-red" href="mailto:${email}?subject=TESLA%20INT%27L%20Customer%20Support">Email customer support</a></p>
      </div>
      <div class="panel">
        <h3>Ask the sales &amp; support assistant</h3>
        <p class="upgrade-muted">Instant answers from the published site information. For account-specific or payment issues, contact the support team.</p>
        <label for="salesQuestion">Your question</label><input id="salesQuestion" placeholder="e.g. How do I upload my receipt?">
        <button class="btn-dark" id="salesAsk" type="button">Get an answer</button>
        <div id="salesAnswer" aria-live="polite"></div>
      </div>
    </section>
    <section id="contact-lead"><h2>Request a sales callback</h2>
      <div class="panel">
        <p class="upgrade-muted">Submit your requirements securely. The website sends your enquiry directly to our support team; no email app is needed.</p>
        <label for="leadName">Name</label><input id="leadName" autocomplete="name">
        <label for="leadEmail">Email</label><input id="leadEmail" type="email" autocomplete="email">
        <label for="leadInterest">Interested in</label><select id="leadInterest"><option>Vehicle purchase</option><option>Solar and Powerwall</option><option>Charging equipment</option><option>Product availability</option><option>Existing order support</option></select>
        <label for="leadMessage">What would you like help with?</label><textarea id="leadMessage" rows="3"></textarea>
        <label for="leadWebsite" class="upgrade-honeypot" aria-hidden="true">Leave this field empty</label><input id="leadWebsite" name="website" class="upgrade-honeypot" tabindex="-1" autocomplete="off">
        <button class="btn-red" id="leadEmailBtn" type="button">Send enquiry</button>
        <p id="leadStatus" role="status" aria-live="polite"></p>
      </div>
    </section>`;
  const productHost = document.getElementById('upgradeProducts');
  productHost.innerHTML = products.map((p) => `<article class="upgrade-card"><span class="tag">${p.type}</span><h3>${p.name}</h3><p>${p.detail}</p><a href="mailto:${email}?subject=${encodeURIComponent('Product enquiry: ' + p.name)}">Request availability &amp; quote</a></article>`).join('');
  const faqHost = document.getElementById('helpFaq');
  function renderFaq(query) {
    const q = String(query || '').toLowerCase().trim();
    const rows = faq.filter((x) => !q || (x[0] + ' ' + x[1]).toLowerCase().includes(q));
    faqHost.innerHTML = rows.length ? rows.map((x) => `<details class="faq-item"><summary>${x[0]}</summary><p>${x[1]}</p></details>`).join('') : '<p>No matching topic. Email teslamotorofficial@gmail.com for help.</p>';
  }
  renderFaq('');
  document.getElementById('helpSearch').addEventListener('input', (e) => renderFaq(e.target.value));
  function answerQuestion(question) {
    const q = question.toLowerCase();
    const match = faq.find((x) => x[0].toLowerCase().split(' ').some((w) => w.length > 4 && q.includes(w)) || q.split(' ').some((w) => w.length > 4 && x[1].toLowerCase().includes(w)));
    return match ? match[1] : 'I could not match that to the published help information. Please email teslamotorofficial@gmail.com and include your order or request reference if you have one.';
  }
  document.getElementById('salesAsk').addEventListener('click', () => {
    const q = document.getElementById('salesQuestion').value.trim();
    document.getElementById('salesAnswer').textContent = q ? answerQuestion(q) : 'Type a question first.';
  });
  function updateScenario() {
    const amount = Math.max(0, Number(document.getElementById('scenarioAmount').value) || 0);
    const rate = Number(document.getElementById('scenarioRate').value) / 100;
    const years = Math.min(40, Math.max(1, Number(document.getElementById('scenarioYears').value) || 1));
    const result = amount * Math.pow(1 + rate, years);
    document.getElementById('scenarioResult').textContent = result.toLocaleString('en-US', { style:'currency', currency:'USD' });
  }
  ['scenarioAmount','scenarioRate','scenarioYears'].forEach((id) => document.getElementById(id).addEventListener('input', updateScenario));
  updateScenario();
  document.getElementById('leadEmailBtn').addEventListener('click', async () => {
    const button = document.getElementById('leadEmailBtn');
    const status = document.getElementById('leadStatus');
    const name = document.getElementById('leadName').value.trim();
    const from = document.getElementById('leadEmail').value.trim();
    const interest = document.getElementById('leadInterest').value;
    const message = document.getElementById('leadMessage').value.trim();
    const website = document.getElementById('leadWebsite').value;
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(from) || !message) { status.textContent = 'Enter your name, a valid email address and a short message.'; return; }
    button.disabled = true; status.textContent = 'Sending your enquiry…';
    try {
      const response = await fetch('/api/support-enquiries', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, email: from, interest, message, website }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) throw new Error(result.error || 'The enquiry could not be sent.');
      status.textContent = result.message || 'Your enquiry has been sent.';
      document.getElementById('leadName').value = ''; document.getElementById('leadEmail').value = ''; document.getElementById('leadMessage').value = ''; document.getElementById('leadWebsite').value = '';
    } catch (error) { status.textContent = error.message || 'Unable to send. Please try again later.'; }
    finally { button.disabled = false; }
  });
})();
