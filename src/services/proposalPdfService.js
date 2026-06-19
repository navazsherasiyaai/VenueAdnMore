const puppeteer = require('puppeteer');

const escapeHtml = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');

const formatMoney = (amount, currency = 'AED') => {
    const value = Number(amount || 0);
    return `${currency} ${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
};

const renderProposalHtml = (proposal, partner = {}) => {
    const sections = Array.isArray(proposal.sections) ? proposal.sections : [];
    const lineItems = Array.isArray(proposal.lineItems) ? proposal.lineItems : [];
    const totals = proposal.totals || {};
    const currency = totals.currency || 'AED';

    return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(proposal.title || 'Proposal')}</title>
  <style>
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #111; background: #f5f1e8; }
    .page { max-width: 980px; margin: 0 auto; background: #fff; min-height: 100vh; }
    .hero { padding: 46px 54px; color: #fff; background: linear-gradient(135deg, #111 0%, #343027 58%, #b88a22 100%); }
    .brand { text-transform: uppercase; letter-spacing: 3px; font-size: 11px; font-weight: 700; opacity: .86; }
    h1 { margin: 18px 0 12px; font-size: 42px; line-height: 1.06; max-width: 760px; }
    .hero p { margin: 0; font-size: 15px; line-height: 1.6; opacity: .92; max-width: 700px; }
    .meta { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; padding: 22px 54px; background: #161616; color: #fff; }
    .meta div { border-left: 1px solid rgba(255,255,255,.18); padding-left: 12px; min-width: 0; }
    .meta span { display: block; font-size: 10px; letter-spacing: 2px; text-transform: uppercase; opacity: .58; margin-bottom: 5px; }
    .meta strong { display: block; font-size: 13px; line-height: 1.35; }
    .content { padding: 38px 54px 50px; }
    section { margin-bottom: 30px; break-inside: avoid; }
    h2 { margin: 0 0 12px; font-size: 19px; letter-spacing: .2px; }
    .rule { width: 42px; height: 3px; background: #b88a22; margin-bottom: 14px; }
    p { font-size: 13.5px; line-height: 1.72; margin: 0 0 10px; color: #242424; }
    ul { margin: 10px 0 0 18px; padding: 0; }
    li { font-size: 13px; line-height: 1.65; margin-bottom: 4px; }
    table { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 12.5px; }
    th { text-align: left; background: #111; color: #fff; padding: 10px; font-size: 11px; text-transform: uppercase; letter-spacing: 1px; }
    td { padding: 11px 10px; border-bottom: 1px solid #eee4d1; vertical-align: top; }
    td:last-child, th:last-child { text-align: right; }
    .totals { margin-left: auto; width: 310px; margin-top: 14px; }
    .totals div { display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #eee4d1; font-size: 13px; }
    .totals .grand { font-size: 17px; font-weight: 800; color: #111; border-bottom: 0; }
    .footer { padding: 24px 54px; background: #111; color: rgba(255,255,255,.82); font-size: 12px; line-height: 1.6; }
    .pill { display: inline-block; border: 1px solid #d7b766; border-radius: 999px; padding: 6px 10px; margin: 8px 8px 0 0; font-size: 11px; color: #5a4210; background: #fff9ea; }
    @media print {
      body { background: #fff; }
      .page { max-width: none; }
    }
  </style>
</head>
<body>
  <main class="page">
    <div class="hero">
      <div class="brand">${escapeHtml(partner.venueName || 'Venues & More')}</div>
      <h1>${escapeHtml(proposal.title || 'Event Proposal')}</h1>
      <p>${escapeHtml(proposal.eventName || proposal.eventType || 'A tailored proposal prepared for your upcoming event.')}</p>
    </div>
    <div class="meta">
      <div><span>Client</span><strong>${escapeHtml(proposal.clientName || proposal.clientCompany || 'Client')}</strong></div>
      <div><span>Event</span><strong>${escapeHtml(proposal.eventType || proposal.eventName || 'Event')}</strong></div>
      <div><span>Date</span><strong>${escapeHtml(proposal.eventDate || 'To be confirmed')}</strong></div>
      <div><span>Venue</span><strong>${escapeHtml(proposal.venueName || partner.venueName || 'Venue')}</strong></div>
    </div>
    <div class="content">
      ${sections.map(section => `
        <section>
          <h2>${escapeHtml(section.title)}</h2>
          <div class="rule"></div>
          ${section.body ? `<p>${escapeHtml(section.body)}</p>` : ''}
          ${section.items?.length ? `<ul>${section.items.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>` : ''}
        </section>
      `).join('')}
      ${lineItems.length ? `
        <section>
          <h2>Commercial Summary</h2>
          <div class="rule"></div>
          <table>
            <thead><tr><th>Description</th><th>Qty</th><th>Unit</th><th>Total</th></tr></thead>
            <tbody>
              ${lineItems.map(item => `
                <tr>
                  <td>${escapeHtml(item.description)}</td>
                  <td>${escapeHtml(item.quantity)}</td>
                  <td>${escapeHtml(formatMoney(item.unitPrice, currency))}</td>
                  <td>${escapeHtml(formatMoney(item.total, currency))}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
          <div class="totals">
            <div><span>Subtotal</span><strong>${escapeHtml(formatMoney(totals.subtotal, currency))}</strong></div>
            ${Number(totals.discount || 0) ? `<div><span>Discount</span><strong>${escapeHtml(formatMoney(totals.discount, currency))}</strong></div>` : ''}
            ${Number(totals.tax || 0) ? `<div><span>Tax</span><strong>${escapeHtml(formatMoney(totals.tax, currency))}</strong></div>` : ''}
            <div class="grand"><span>Total</span><strong>${escapeHtml(formatMoney(totals.total, currency))}</strong></div>
          </div>
        </section>
      ` : ''}
      ${proposal.nextSteps?.length ? `
        <section>
          <h2>Next Steps</h2>
          <div class="rule"></div>
          ${proposal.nextSteps.map(step => `<span class="pill">${escapeHtml(step)}</span>`).join('')}
        </section>
      ` : ''}
      ${proposal.assumptions?.length ? `
        <section>
          <h2>Assumptions</h2>
          <div class="rule"></div>
          <ul>${proposal.assumptions.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>
        </section>
      ` : ''}
    </div>
    <div class="footer">
      Prepared by ${escapeHtml(partner.name || 'Venues & More')} ${partner.email ? ` | ${escapeHtml(partner.email)}` : ''}
    </div>
  </main>
</body>
</html>`;
};

const proposalToPlainText = (proposal) => [
    proposal.title,
    proposal.clientName || proposal.clientCompany,
    proposal.eventName || proposal.eventType,
    ...(proposal.sections || []).flatMap(section => [section.title, section.body, ...(section.items || [])]),
    ...(proposal.nextSteps || [])
].filter(Boolean).join('\n');

const generatePdfBuffer = async (html) => {
    let browser;
    try {
        browser = await puppeteer.launch({
            headless: 'new',
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
        });

        const page = await browser.newPage();
        
        // Use 'load' instead of 'networkidle0' to avoid timeouts on slow/failed external resources
        // Increased timeout to 60s for stability
        await page.setContent(html, { 
            waitUntil: 'load',
            timeout: 60000 
        });

        const pdf = await page.pdf({
            format: 'A4',
            printBackground: true,
            margin: {
                top: '0',
                right: '0',
                bottom: '0',
                left: '0'
            }
        });

        return Buffer.from(pdf);
    } catch (error) {
        console.error('PDF Generation Error:', error);
        throw error;
    } finally {
        if (browser) await browser.close();
    }
};

module.exports = {
    generatePdfBuffer,
    proposalToPlainText,
    renderProposalHtml
};
