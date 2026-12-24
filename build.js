// Generates static letter-template pages for search traffic: node build.js
const fs = require('fs');
const path = require('path');
const { LETTERS } = require('./app.js');

const PAGES = {
  itemized: ['itemized-bill-request-letter', 'Itemized medical bill request letter', 'A free template for asking a hospital or clinic for an itemized bill with billing codes before you pay.'],
  dispute: ['medical-bill-dispute-letter', 'Medical bill dispute letter', 'A free template for questioning duplicate charges, wrong quantities, or services you did not receive.'],
  appeal: ['insurance-denial-appeal-letter', 'Health insurance denial appeal letter', 'A free template for an internal appeal of a denied claim. The tool also covers surprise bills, prior authorization, and coding errors.'],
  negotiate: ['medical-bill-negotiation-letter', 'Medical bill negotiation letter', 'A free template for asking a hospital or clinic to lower a bill, using a reference price such as the Medicare rate.'],
  assistance: ['financial-assistance-request-letter', 'Hospital financial assistance request letter', 'A free template for asking about charity care, discounts, and an interest-free payment plan.']
};
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

fs.mkdirSync(path.join(__dirname, 'guides'), { recursive: true });
for (const [key, [slug, title, desc]] of Object.entries(PAGES)) {
  const letter = LETTERS[key].build({ today: '[Date]', reason: 'necessity' });
  const others = Object.entries(PAGES).filter(([k]) => k !== key)
    .map(([, [s, t]]) => `<li><a href="${s}.html">${esc(t)}</a></li>`).join('\n      ');
  fs.writeFileSync(path.join(__dirname, 'guides', slug + '.html'), `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'none'; form-action 'none'; base-uri 'none'">
<title>${esc(title)} — free template | Bill Decoder</title>
<meta name="description" content="${esc(desc)}">
<link rel="stylesheet" href="../styles.css">
</head>
<body>
<header class="site"><div class="wrap">
  <p class="hint"><a href="../index.html">Bill Decoder</a> › Letter templates</p>
  <h1>${esc(title)}</h1>
  <p class="tag">${esc(desc)}</p>
</div></header>
<main class="wrap guide">
  <h2>When to use it</h2>
  <p>${esc(LETTERS[key].help)}</p>
  <h2>Template</h2>
  <p class="hint">Replace the text in [brackets]. Keep a copy, and send it by a method that gives you proof of delivery.</p>
  <pre>${esc(letter)}</pre>
  <p><a class="cta" href="../index.html">Fill this in automatically with Bill Decoder</a> — paste your bill, and the charges worth questioning are added to the letter for you. Nothing is uploaded.</p>
  <h2>Other templates</h2>
  <ul>
      ${others}
  </ul>
</main>
<footer class="wrap">
  <p><strong>Important:</strong> This template is general information, not legal, medical, insurance, or financial advice. Deadlines and rights vary by plan and state — confirm them with your insurer, your plan documents, or your state insurance regulator.</p>
</footer>
</body>
</html>
`);
}
console.log('built', Object.keys(PAGES).length, 'guide pages');
