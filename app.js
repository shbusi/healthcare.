/* Bill Decoder — everything runs locally. No network calls, no storage. */
(function (root) {
  'use strict';

  // ---------- Parsing ----------

  var AMOUNT_RE = /-?\$?\s?(\d{1,3}(?:,\d{3})+|\d+)\.\d{2}\b/g;
  var DATE_RE = /\b(\d{1,2}[\/-]\d{1,2}[\/-]\d{2,4}|\d{4}-\d{2}-\d{2})\b/;
  var CODE_RE = /\b([A-V]\d{4}|\d{5}|\d{4}[FTU])\b/i;
  var UNITS_RE = /(?:\bqty|\bunits?|\bx)\s*[:=]?\s*(\d{1,3})\b|\b(\d{1,3})\s*(?:units?\b|x\b)/i;
  var TOTAL_RE = /\b(total|balance|amount due|you owe|patient responsibility)\b/i;
  var CREDIT_RE = /\b(payment|paid|adjustment|discount|write[- ]?off|credit)\b/i;

  // Public CMS reference data (see tools/build-data.js). Optional: the tool still works without it.
  var DATA = (typeof module !== 'undefined' && module.exports)
    ? (function () { try { return require('./data.js'); } catch (e) { return null; } })()
    : root.BILL_DATA;
  var refMap = null;
  function lookup(code) {
    if (!DATA || !code) return null;
    if (!refMap) { refMap = {}; DATA.rows.split('\n').forEach(function (l) { var p = l.split(','); refMap[p[0]] = p; }); }
    var p = refMap[code];
    if (!p) return null;
    // rate: Medicare physician fee schedule national amount (office setting if available, else facility setting).
    // limit: the higher of Medicare's practitioner and outpatient-hospital daily unit limits.
    return { rate: +p[1] || +p[2] || 0, limit: Math.max(+p[3] || 0, +p[4] || 0) };
  }

  // Official HCPCS Level II descriptions and the national hospital list (see tools/fetch-api-data.js).
  function load(globalName, file) {
    if (typeof module !== 'undefined' && module.exports) { try { return require(file); } catch (e) { return null; } }
    return root[globalName] || null;
  }
  var HCPCS = load('BILL_HCPCS', './data-hcpcs.js'), HOSPITALS = load('BILL_HOSPITALS', './data-hospitals.js');
  var hcpcsMap = null, hospitalList = null;
  function describe(code) {
    if (!HCPCS || !/^[A-V]\d{4}$/.test(code)) return '';
    if (!hcpcsMap) { hcpcsMap = {}; HCPCS.rows.split('\n').forEach(function (l) { var i = l.indexOf('\t'); hcpcsMap[l.slice(0, i)] = l.slice(i + 1); }); }
    return hcpcsMap[code] || '';
  }
  function searchHospitals(query, limit) {
    var words = String(query || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
    if (!HOSPITALS || !words.length) return [];
    if (!hospitalList) hospitalList = HOSPITALS.rows.split('\n').map(function (l) {
      var p = l.split('\t');
      return { name: p[0], city: p[1], state: p[2], own: p[3], key: (p[0] + ' ' + p[1] + ' ' + p[2]).toLowerCase() };
    });
    var out = [];
    for (var i = 0; i < hospitalList.length && out.length < (limit || 8); i++) {
      var h = hospitalList[i];
      if (words.every(function (w) { return h.key.indexOf(w) >= 0; })) out.push(h);
    }
    return out;
  }
  // Insurer claim denial and appeal counts (see tools/build-insurers.py).
  var INSURERS = load('BILL_INSURERS', './data-insurers.js'), insurerList = null;
  function insurers() {
    if (!insurerList) insurerList = !INSURERS ? [] : INSURERS.rows.split('\n').map(function (l) {
      var p = l.split('\t');
      return { state: p[0], name: p[1], received: +p[2], denied: +p[3], filed: p[4] === '' ? null : +p[4], won: p[5] === '' ? null : +p[5],
        key: (p[1] + ' ' + p[0]).toLowerCase() };
    });
    return insurerList;
  }
  function searchInsurers(query, limit) {
    var words = String(query || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
    if (!words.length) return [];
    return insurers().filter(function (i) { return words.every(function (w) { return i.key.indexOf(w) >= 0; }); }).slice(0, limit || 8);
  }
  function pct(a, b) { var v = a / b * 100; return (v < 1 ? v.toFixed(1) : Math.round(v)) + '%'; }
  function insurerNote(i) {
    var all = insurers().filter(function (x) { return x.filed != null && x.won != null && x.filed > 0; });
    var sum = function (k) { return all.reduce(function (a, x) { return a + x[k]; }, 0); };
    var text = i.name + ' (' + i.state + ') denied ' + pct(i.denied, i.received) + ' of in-network claims in its HealthCare.gov marketplace plans (' +
      i.denied.toLocaleString('en-US') + ' of ' + i.received.toLocaleString('en-US') + ').';
    if (i.filed != null) text += ' Members appealed ' + i.filed.toLocaleString('en-US') + ' of those denials' +
      (i.won != null && i.filed > 0 ? ', and ' + pct(i.won, i.filed) + ' of the appeals were overturned.' : '.');
    if (all.length) text += ' Across all reporting insurers, only ' + pct(sum('filed'), sum('denied')) + ' of denials were appealed, and ' +
      pct(sum('won'), sum('filed')) + ' of appeals were overturned.';
    return text + ' Figures are reported by insurers to the federal government and count denials for any reason.';
  }

  var OWNERSHIP_NOTES = {
    N: ['a nonprofit hospital', 'Federal tax rules (Internal Revenue Code section 501(r)) require it to have a written financial assistance policy, to publicize it, and to make reasonable efforts to check whether you qualify before taking aggressive collection actions. Ask for the financial assistance application before you pay.'],
    G: ['a government-owned hospital', 'It is not covered by the federal rule for nonprofit hospitals, but public hospitals usually run their own financial assistance or sliding-scale programs. Ask the billing office.'],
    P: ['a for-profit hospital', 'Federal tax law does not require it to offer financial assistance, though many for-profit hospitals have discount programs and some states require them. Ask the billing office.']
  };

  function toNumber(s) { return parseFloat(s.replace(/[$,\s]/g, '')); }

  function parseBill(text) {
    var lines = [], statedTotal = null, credits = 0;
    String(text || '').split(/\r?\n/).forEach(function (raw) {
      var line = raw.trim();
      if (!line) return;
      var amounts = (line.match(AMOUNT_RE) || []).map(toNumber);
      if (!amounts.length) return;
      var dateMatch = line.match(DATE_RE);
      // Remove dates and amounts so they are not mistaken for codes.
      var rest = line.replace(AMOUNT_RE, ' ').replace(DATE_RE, ' ');
      var codeMatch = rest.match(CODE_RE);
      if (!codeMatch && TOTAL_RE.test(line)) { statedTotal = Math.max.apply(null, amounts); return; }
      if (!codeMatch && CREDIT_RE.test(line)) { credits += Math.abs(amounts[amounts.length - 1]); return; }
      var unitsMatch = rest.match(UNITS_RE);
      var soloUnits = !unitsMatch && rest.match(/\s(\d{1,2})\s*$/);
      var units = unitsMatch ? parseInt(unitsMatch[1] || unitsMatch[2], 10) : soloUnits ? parseInt(soloUnits[1], 10) : 1;
      var code = codeMatch ? codeMatch[1].toUpperCase() : '';
      var desc = rest.replace(codeMatch ? codeMatch[0] : '', ' ').replace(UNITS_RE, ' ')
        .replace(/\s\d{1,2}\s*$/, ' ').replace(/[|\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
      lines.push({
        date: dateMatch ? dateMatch[1] : '',
        code: code,
        description: desc,
        units: units || 1,
        charge: Math.max.apply(null, amounts.map(Math.abs)),
        category: categorize(code),
        ref: lookup(code),
        official: describe(code),
        flags: []
      });
    });
    return { lines: lines, statedTotal: statedTotal, credits: credits };
  }

  // General categories by code range. These are plain-language groupings,
  // not official code descriptors.
  function categorize(code) {
    if (!code) return 'No billing code found on this line';
    if (/^[A-V]\d{4}$/.test(code)) {
      var letter = code[0], n = parseInt(code.slice(1), 10);
      if (letter === 'A') return n < 1000 ? 'Ambulance or medical transport' : 'Medical or surgical supplies';
      if (letter === 'B') return 'Nutrition (tube or IV feeding) supplies';
      if (letter === 'E') return 'Durable medical equipment (e.g. crutches, wheelchair, oxygen)';
      if (letter === 'G') return 'Professional service or procedure (often Medicare-specific)';
      if (letter === 'J') return 'Drug given by injection or infusion (billed per dose unit)';
      if (letter === 'K') return 'Durable medical equipment or supplies';
      if (letter === 'L') return 'Brace, orthotic, or prosthetic';
      if (letter === 'Q') return 'Drug, supply, or temporary service code';
      if (letter === 'S') return 'Service or supply code used by private insurers';
      if (letter === 'V') return 'Vision or hearing service';
      return 'Supply or service (HCPCS code)';
    }
    if (/^\d{4}[FTU]$/.test(code)) return 'Tracking, emerging-technology, or lab-analysis code';
    var c = parseInt(code, 10);
    if (c >= 100 && c <= 1999) return 'Anesthesia';
    if (c >= 99281 && c <= 99285) return 'Emergency department visit (level ' + (c - 99280) + ' of 5; higher = more complex)';
    if (c >= 99202 && c <= 99215) return 'Office or outpatient visit';
    if (c >= 99221 && c <= 99239) return 'Hospital inpatient or observation care';
    if (c >= 99291 && c <= 99292) return 'Critical care (billed by time)';
    if (c >= 99381 && c <= 99397) return 'Preventive / annual wellness visit';
    if (c >= 99202 && c <= 99499) return 'Visit, consultation, or care management service';
    if (c >= 10004 && c <= 69990) return 'Surgery or procedure';
    if (c >= 70010 && c <= 79999) return 'Imaging (X-ray, CT, MRI, ultrasound) or radiation service';
    if (c >= 80047 && c <= 89398) return 'Lab test or pathology';
    if (c >= 90281 && c <= 90399) return 'Immune globulin product';
    if (c >= 90460 && c <= 90474) return 'Vaccine administration';
    if (c >= 90476 && c <= 90759) return 'Vaccine product';
    if (c >= 90785 && c <= 90899) return 'Mental / behavioral health service';
    if (c >= 96360 && c <= 96549) return 'IV fluid, infusion, or injection administration';
    if (c >= 97010 && c <= 97799) return 'Physical or occupational therapy';
    if (c >= 90281 && c <= 99199) return 'Other medical service or test';
    return 'Unrecognized code — ask the billing office what it is';
  }

  // ---------- Checks ----------

  function money(n) { return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

  function analyze(parsed) {
    var lines = parsed.lines, findings = [];
    var sum = lines.reduce(function (a, l) { return a + l.charge; }, 0);
    function add(level, title, detail) { findings.push({ level: level, title: title, detail: detail }); }

    // Possible duplicates: same code, same date.
    var seen = {};
    lines.forEach(function (l) {
      if (!l.code) return;
      var k = l.code + '|' + l.date;
      (seen[k] = seen[k] || []).push(l);
    });
    Object.keys(seen).forEach(function (k) {
      var g = seen[k];
      if (g.length > 1) {
        g.forEach(function (l) { l.flags.push('Possible duplicate'); });
        add('check', 'Code ' + g[0].code + ' appears ' + g.length + ' times' + (g[0].date ? ' on ' + g[0].date : ''),
          'This can be legitimate (for example, a repeated test), but duplicate charges are a common billing error. Ask the billing office to confirm each one was actually provided.');
      }
    });

    var highLevel = lines.filter(function (l) { return /^(99284|99285|99205|99215)$/.test(l.code); });
    highLevel.forEach(function (l) { l.flags.push('High complexity level'); });
    if (highLevel.length) add('check', 'A visit was billed at a high complexity level',
      'Visit codes come in levels, and higher levels cost more. You can ask the provider what in your record supports the level billed (' +
      highLevel.map(function (l) { return l.code; }).join(', ') + ').');

    // Units per code per day against Medicare's daily unit limit.
    Object.keys(seen).forEach(function (k) {
      var g = seen[k], ref = g[0].ref;
      var total = g.reduce(function (a, l) { return a + l.units; }, 0);
      if (ref && ref.limit && total > ref.limit) {
        g.forEach(function (l) { l.flags.push('Above usual daily limit'); });
        add('check', 'Code ' + g[0].code + ' is billed ' + total + ' units' + (g[0].date ? ' on ' + g[0].date : '') +
          '; Medicare normally allows at most ' + ref.limit + ' per day',
          'Medicare publishes a maximum number of units it expects for each code on one day. Billing above it is sometimes justified, but it is a strong reason to ask the billing office to confirm the quantity.');
      }
    });

    var manyUnits = lines.filter(function (l) { return l.units >= 4 && !(l.ref && l.ref.limit); });
    manyUnits.forEach(function (l) { l.flags.push('Check quantity'); });
    if (manyUnits.length) add('check', 'Some lines bill 4 or more units',
      'Drugs and timed services are often billed in multiple units, but quantity typos happen. Confirm the units match what you received.');

    var uncoded = lines.filter(function (l) { return !l.code; });
    uncoded.forEach(function (l) { l.flags.push('No code'); });
    if (uncoded.length) add('check', uncoded.length + ' line' + (uncoded.length > 1 ? 's have' : ' has') + ' no billing code',
      'You are entitled to ask for an itemized bill listing every charge with its CPT/HCPCS code. Summary bills make errors hard to spot.');

    if (parsed.statedTotal != null && lines.length) {
      var expected = sum - parsed.credits;
      if (Math.abs(parsed.statedTotal - sum) > 0.01 && Math.abs(parsed.statedTotal - expected) > 0.01) {
        add(parsed.statedTotal > sum ? 'check' : 'info', 'The lines add up to ' + money(sum) + ' but the bill states ' + money(parsed.statedTotal),
          parsed.statedTotal > sum
            ? 'The stated total is higher than the listed charges. Ask what the difference is — there may be charges not shown.'
            : 'The difference may be insurance payments or adjustments that are not listed. Ask for them to be shown.');
      }
    }

    var emergency = lines.some(function (l) { var c = parseInt(l.code, 10); return c >= 99281 && c <= 99285; });
    if (emergency) add('info', 'This looks like emergency care',
      'Under the federal No Surprises Act, most health plans must cover emergency care at in-network cost-sharing even at an out-of-network facility, and out-of-network providers generally may not bill you for the difference. If you were balance-billed, mention this in your letter.');
    if (lines.some(function (l) { return /^A0\d{3}$/.test(l.code); })) add('info', 'An ambulance charge is listed',
      'Air ambulance bills are covered by the No Surprises Act; ground ambulance bills are not covered federally, though some states have their own protections.');

    var bench = lines.filter(function (l) { return l.ref && l.ref.rate; });
    var benchCharge = bench.reduce(function (a, l) { return a + l.charge; }, 0);
    var benchRate = bench.reduce(function (a, l) { return a + l.ref.rate * l.units; }, 0);
    if (bench.length) add('info', 'Medicare would pay clinicians about ' + money(benchRate) + ' for ' + bench.length + ' of these lines; you were charged ' + money(benchCharge),
      'These are national Medicare physician fee schedule amounts. Hospitals also bill a separate facility fee that this figure does not include, and private insurers usually pay more than Medicare. Even so, the Medicare rate is a widely used reference point when asking for a lower price.');

    if (lines.length) {
      add('info', 'Compare this bill with your Explanation of Benefits (EOB)',
        'If you have insurance, the amount you owe should match the "patient responsibility" on the EOB from your insurer. Do not pay more than that without asking why.');
      add('info', 'Ask about financial assistance before paying',
        'Nonprofit hospitals are required to have a financial assistance (charity care) policy. If you are uninsured or paying yourself, you can also ask for the self-pay rate, and you may dispute a bill that is $400 or more above your Good Faith Estimate.');
    }
    return { findings: findings, sum: sum, benchCount: bench.length, benchCharge: benchCharge, benchRate: benchRate, flagged: lines.filter(function (l) { return l.flags.length; }) };
  }

  // ---------- Letters ----------

  var COMMON = [
    ['yourName', 'Your name'], ['yourAddress', 'Your address (optional)'], ['patientName', 'Patient name (if not you)'],
    ['recipient', 'Provider or insurer name'], ['account', 'Account or claim number'], ['dos', 'Date(s) of service']
  ];

  function v(d, k, fallback) { return (d[k] || '').trim() || '[' + fallback + ']'; }

  function head(d, subject) {
    var patient = (d.patientName || '').trim();
    return [
      v(d, 'yourName', 'Your name'), (d.yourAddress || '').trim(), d.today || new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }), '',
      v(d, 'recipient', 'Recipient name'), '',
      'Re: ' + subject,
      'Account / claim number: ' + v(d, 'account', 'account or claim number'),
      patient ? 'Patient: ' + patient : null,
      'Date(s) of service: ' + v(d, 'dos', 'date of service'), '',
      'To whom it may concern:', ''
    ].filter(function (x, i) { return x !== null && !(i === 1 && x === ''); });
  }

  function sign(d) { return ['', 'Sincerely,', '', v(d, 'yourName', 'Your name')]; }

  function itemList(d) {
    var t = (d.items || '').trim();
    return t ? t.split(/\r?\n/).filter(Boolean).map(function (x) { return '  - ' + x.replace(/^[-•\s]+/, ''); }) : ['  - [List each charge you are questioning and why]'];
  }

  var LETTERS = {
    itemized: {
      label: 'Request an itemized bill',
      help: 'Start here if your bill only shows totals. Send it to the provider\'s billing office.',
      fields: [],
      build: function (d) {
        return head(d, 'Request for itemized bill').concat([
          'I received a bill for the services referenced above. Before I make any payment, please send me a complete itemized statement that includes:', '',
          '  - Each service, supply, and medication charged, with the date it was provided',
          '  - The CPT/HCPCS billing code and, for hospital charges, the revenue code for each line',
          '  - The quantity and the charge for each line',
          '  - All insurance payments and adjustments applied to this account', '',
          'Please place this account on hold and do not send it to collections while my request is pending.', '',
          'Thank you for your prompt attention.'
        ], sign(d)).join('\n');
      }
    },
    dispute: {
      label: 'Dispute billing errors with a provider',
      help: 'Use when specific charges look wrong (duplicates, services not received, wrong quantity).',
      fields: [['items', 'Charges you are questioning (one per line)', 'textarea']],
      build: function (d) {
        return head(d, 'Dispute of charges').concat([
          'I am writing to dispute charges on the account referenced above. After reviewing my bill, I have questions about the following items:', ''
        ], itemList(d), ['',
          'Please review these charges against my records and send me a written response with a corrected statement, or an explanation of why each charge is accurate, including the documentation that supports it.', '',
          'I ask that this account be placed on hold and not be referred to collections or reported to credit bureaus while this dispute is under review.'
        ], sign(d)).join('\n');
      }
    },
    appeal: {
      label: 'Appeal an insurance denial',
      help: 'Send to your health plan. Most plans give you 180 days from the denial notice to file an internal appeal — check your denial letter for the exact deadline.',
      fields: [
        ['reason', 'Why the claim was denied', 'select', [
          ['necessity', 'Not medically necessary'], ['oon', 'Out-of-network / surprise bill'],
          ['auth', 'No prior authorization'], ['coding', 'Coding or information error'], ['other', 'Other / not sure']]],
        ['service', 'Service that was denied'], ['denialDate', 'Date on the denial letter'],
        ['memberId', 'Member ID (you can add this by hand later)']
      ],
      build: function (d) {
        var reasons = {
          necessity: [
            'The denial states that the service was not medically necessary. I disagree. My treating clinician ordered this service based on an examination of my condition, and I am enclosing (or will send) a letter from my clinician and the relevant medical records explaining why it was needed.',
            'Please identify the specific clinical criteria or plan provision relied on for the denial, and provide the name and credentials of the reviewer who made the determination.'],
          oon: [
            'The claim was processed as out-of-network. I did not have a meaningful choice of provider for this care. Under the federal No Surprises Act, emergency services, and services by out-of-network providers at an in-network facility, must generally be covered at in-network cost-sharing, and I may not be balance-billed.',
            'Please reprocess this claim at the in-network benefit level and confirm my correct cost-sharing amount in writing.'],
          auth: [
            'The claim was denied for lack of prior authorization. [Explain what happened — for example: the care was urgent, the provider requested authorization, or I was not told authorization was required.]',
            'Please review this claim retrospectively for coverage. I am enclosing (or will send) supporting records from my provider.'],
          coding: [
            'The denial appears to result from a coding or information error rather than a coverage decision. [Describe the error if known — for example: wrong billing code, wrong date, missing information, or claim flagged as a duplicate.]',
            'I have asked my provider to submit a corrected claim. Please reprocess the claim once it is received, or tell me exactly what information is missing.'],
          other: [
            '[Explain in your own words why you believe the service should be covered.]',
            'Please send me the specific plan provision relied on for the denial.']
        };
        var r = reasons[d.reason] || reasons.other;
        return head(d, 'Appeal of claim denial').concat([
          'Member ID: ' + v(d, 'memberId', 'member ID'), '',
          'I am requesting an internal appeal of the denial dated ' + v(d, 'denialDate', 'date of denial letter') + ' for ' + v(d, 'service', 'service that was denied') + '.', '',
          r[0], '', r[1], '',
          'Please also send me a copy of my complete claim file, including all documents, guidelines, and records considered in making this decision, as I am entitled to request free of charge.', '',
          'If this appeal is denied, please provide the reasons in writing along with instructions for requesting an independent external review.'
        ], sign(d), ['', 'Enclosures: [denial letter, medical records, letter from clinician]']).join('\n');
      }
    },
    negotiate: {
      label: 'Ask for a lower price',
      help: 'Use when you are paying yourself or have a large balance. Providers often accept less than the billed charge, especially with a reference price.',
      fields: [['amount', 'Amount billed'], ['benchmark', 'Reference price (optional)', 'textarea']],
      build: function (d) {
        var b = (d.benchmark || '').trim();
        return head(d, 'Request for price adjustment').concat([
          'I received a bill of ' + v(d, 'amount', 'amount') + ' for the services referenced above. I am asking you to reduce this balance to a fair and reasonable amount.', '',
          b || '[Add a reference price if you have one - for example, the Medicare rate for the same services, or the price in your Good Faith Estimate.]', '',
          'I understand that billed charges are often well above what insurers and Medicare pay for the same services. I am prepared to pay a fair amount promptly once we agree on it.', '',
          'Please send me a revised statement or contact me to discuss. I ask that this account be placed on hold and not be referred to collections while this request is under review.'
        ], sign(d)).join('\n');
      }
    },
    assistance: {
      label: 'Ask for financial assistance or a payment plan',
      help: 'Send to the hospital or provider billing office. Nonprofit hospitals must have a written financial assistance policy.',
      fields: [['amount', 'Amount billed'], ['offer', 'Monthly amount you could pay (optional)']],
      build: function (d) {
        var offer = (d.offer || '').trim();
        return head(d, 'Request for financial assistance').concat([
          'I received a bill of ' + v(d, 'amount', 'amount') + ' for the services referenced above. I am not able to pay this amount in full, and I am requesting the following:', '',
          '  - A copy of your financial assistance (charity care) policy and application',
          '  - A review of my account for any discounts available, including self-pay or prompt-pay rates',
          offer ? '  - If a balance remains, an interest-free payment plan of ' + offer + ' per month'
                : '  - If a balance remains, an interest-free payment plan I can afford', '',
          'Please place this account on hold and do not refer it to collections while my request is being reviewed. I am happy to provide proof of income or other documents you need.'
        ], sign(d)).join('\n');
      }
    }
  };

  // ---------- Glossary ----------

  var GLOSSARY = [
    ['Itemized bill', 'A statement listing every individual charge with its billing code. You can ask for one at any time.'],
    ['EOB (Explanation of Benefits)', 'A statement from your insurer showing what was billed, what the plan allowed and paid, and what you may owe. It is not a bill.'],
    ['Billed amount / charge', 'The provider\'s list price. Insured patients rarely owe this full amount.'],
    ['Allowed amount', 'The price your insurer has agreed is payable for a service. In-network providers accept it as payment in full.'],
    ['Deductible', 'What you pay each plan year before your plan starts sharing costs.'],
    ['Copay', 'A fixed fee you pay for a visit or prescription.'],
    ['Coinsurance', 'Your percentage share of the allowed amount after the deductible (for example, 20%).'],
    ['Out-of-pocket maximum', 'The most you pay for covered in-network care in a plan year. After that the plan pays 100%.'],
    ['In-network / out-of-network', 'Whether the provider has a contract with your plan. Out-of-network care usually costs you more.'],
    ['Balance billing', 'When an out-of-network provider bills you for the gap between its charge and what your plan paid. The No Surprises Act bans this for most emergency care and for out-of-network providers at in-network facilities.'],
    ['No Surprises Act', 'A US federal law (effective 2022) protecting patients from most surprise out-of-network bills and giving uninsured or self-pay patients a right to a Good Faith Estimate.'],
    ['Good Faith Estimate', 'A written cost estimate that providers must give uninsured or self-pay patients before scheduled care. If the bill is $400 or more above it, you can dispute the bill.'],
    ['Prior authorization', 'Approval your plan requires before certain services. Missing it is a common reason for denial and can often be appealed.'],
    ['Internal appeal', 'Asking your insurer to reconsider a denial. Most plans allow 180 days from the denial notice to file.'],
    ['External review', 'An independent review of a denial by a third party after the internal appeal. The reviewer\'s decision is binding on the insurer.'],
    ['Financial assistance / charity care', 'Free or discounted care for patients who qualify by income. Nonprofit hospitals must have a written policy.'],
    ['CPT code', 'A five-digit code identifying a medical service or procedure.'],
    ['HCPCS code', 'A letter followed by four digits, used for supplies, equipment, drugs, and ambulance services.'],
    ['ICD-10 code', 'A code describing the health condition the service relates to. A mismatch between this and the service can cause denials.'],
    ['Revenue code', 'A four-digit hospital code showing which department or type of charge a line belongs to (for example, emergency room or pharmacy).'],
    ['Facility fee', 'A charge from a hospital-owned location for use of the facility, separate from the clinician\'s fee.'],
    ['Upcoding', 'Billing a higher-level code than the service provided supports.'],
    ['Unbundling', 'Billing separately for items that should be covered by one combined code.'],
    ['CO-45', 'Denial/adjustment code: the charge exceeds the contracted rate. This is the provider\'s write-off — you should not be billed for it by an in-network provider.'],
    ['CO-16', 'The claim is missing information or has an error. The provider usually needs to correct and resubmit.'],
    ['CO-18', 'The insurer considers this an exact duplicate of a claim already processed.'],
    ['CO-29', 'The provider filed the claim after the plan\'s deadline. In-network providers generally cannot bill you for this.'],
    ['CO-50', 'The plan decided the service was not medically necessary. This can be appealed.'],
    ['CO-96', 'The plan says this is a non-covered charge. Check your plan documents and the remark codes for the reason.'],
    ['CO-97', 'The plan considers this service included in the payment for another service already processed.'],
    ['CO-197', 'Prior authorization or precertification was missing.'],
    ['PR-1', 'Patient responsibility: deductible amount.'],
    ['PR-2', 'Patient responsibility: coinsurance amount.'],
    ['PR-3', 'Patient responsibility: copay amount.']
  ];

  var api = { parseBill: parseBill, lookup: lookup, describe: describe, searchHospitals: searchHospitals, searchInsurers: searchInsurers, insurerNote: insurerNote, categorize: categorize, analyze: analyze, LETTERS: LETTERS, GLOSSARY: GLOSSARY, money: money };
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }
  root.BillDecoder = api;

  // ---------- UI ----------

  var $ = function (id) { return document.getElementById(id); };
  function el(tag, props, children) {
    var n = document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) { n[k] = props[k]; });
    (children || []).forEach(function (c) { n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }

  var SAMPLE = [
    '03/14/2026  99285  Emergency dept visit         1   $2,450.00',
    '03/14/2026  71046  Chest X-ray 2 views          1     $412.00',
    '03/14/2026  80053  Comprehensive metabolic panel 1    $189.00',
    '03/14/2026  80053  Comprehensive metabolic panel 1    $189.00',
    '03/14/2026  96360  IV hydration                 3     $365.00',
    '03/14/2026  J7030  Normal saline 1000cc         6     $342.00',
    '03/14/2026  Pharmacy                                   $96.50',
    'Total charges                                       $4,143.50'
  ].join('\n');

  var tabs = ['decode', 'letter', 'glossary'];
  function showTab(name) {
    tabs.forEach(function (t) {
      var on = t === name;
      $('tab-' + t).setAttribute('aria-selected', on);
      $('tab-' + t).tabIndex = on ? 0 : -1;
      $('panel-' + t).hidden = !on;
    });
  }
  tabs.forEach(function (t, i) {
    $('tab-' + t).addEventListener('click', function () { showTab(t); });
    $('tab-' + t).addEventListener('keydown', function (e) {
      var d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!d) return;
      var next = tabs[(i + d + tabs.length) % tabs.length];
      showTab(next); $('tab-' + next).focus();
    });
  });

  var lastResult = null;
  function runAnalysis() {
    var parsed = parseBill($('bill-input').value);
    var result = analyze(parsed);
    lastResult = result;
    $('results').hidden = false;

    var summary = $('summary'); summary.textContent = '';
    [[String(parsed.lines.length), 'charges found'], [money(result.sum), 'sum of listed charges'],
     [String(result.flagged.length), 'lines worth a question']]
      .concat(result.benchCount ? [[money(result.benchRate), 'Medicare clinician rate for ' + result.benchCount + ' lines']] : []).forEach(function (s) {
      summary.appendChild(el('div', { className: 'stat' }, [el('b', {}, [s[0]]), el('span', {}, [s[1]])]));
    });

    var list = $('findings'); list.textContent = '';
    if (!parsed.lines.length) {
      list.appendChild(el('li', { className: 'check' }, [el('strong', {}, ['No charges found']),
        'Each line needs a dollar amount with cents, like $125.00. Try the sample bill to see the expected format.']));
    }
    result.findings.forEach(function (f) {
      list.appendChild(el('li', { className: f.level }, [el('strong', {}, [f.title]), f.detail]));
    });

    var body = $('lines'); body.textContent = '';
    parsed.lines.forEach(function (l) {
      body.appendChild(el('tr', {}, [
        el('td', {}, [l.date || '—']), el('td', {}, [l.code || '—']),
        el('td', {}, [l.category, l.official ? el('div', { className: 'hint' }, ['Official description: ' + l.official]) : '', l.description ? el('div', { className: 'hint' }, ['Bill says: ' + l.description]) : '']),
        el('td', { className: 'num' }, [String(l.units)]), el('td', { className: 'num' }, [money(l.charge)]),
        el('td', { className: 'num' }, [l.ref && l.ref.rate ? money(l.ref.rate * l.units) : '—']),
        el('td', {}, l.flags.map(function (f) { return el('span', { className: 'badge' }, [f]); }))
      ]));
    });
    $('to-letter').hidden = !result.flagged.length;
  }

  $('analyze').addEventListener('click', runAnalysis);
  $('sample').addEventListener('click', function () { $('bill-input').value = SAMPLE; runAnalysis(); });
  $('clear').addEventListener('click', function () { $('bill-input').value = ''; $('results').hidden = true; });

  // Letter builder
  var typeSel = $('letter-type'), data = {};
  Object.keys(LETTERS).forEach(function (k) { typeSel.appendChild(el('option', { value: k }, [LETTERS[k].label])); });

  function renderFields() {
    var def = LETTERS[typeSel.value], box = $('letter-fields');
    $('letter-help').textContent = def.help;
    box.textContent = '';
    if (typeSel.value === 'appeal' && insurers().length) box.appendChild(insurerLookup());
    COMMON.concat(def.fields).forEach(function (f) {
      var input;
      if (f[2] === 'textarea') input = el('textarea', { rows: 5 });
      else if (f[2] === 'select') {
        input = el('select', {}, f[3].map(function (o) { return el('option', { value: o[0] }, [o[1]]); }));
        if (!data[f[0]]) data[f[0]] = f[3][0][0];
      } else input = el('input', { type: 'text' });
      input.value = data[f[0]] || '';
      input.addEventListener('input', function () { data[f[0]] = input.value; renderLetter(); });
      box.appendChild(el('label', {}, [f[1], input]));
    });
    renderLetter();
  }
  function insurerLookup() {
    var input = el('input', { type: 'search', placeholder: 'Insurer name, plus state (e.g. "blue TX")', autocomplete: 'off' });
    var list = el('ul', { className: 'hospital-results' });
    var wrap = el('div', { className: 'lookup' }, [el('label', {}, ['How often does your insurer deny claims? (marketplace plans, optional)', input]), list]);
    if (data.insurerNote) wrap.appendChild(el('p', { className: 'note' }, [data.insurerNote]));
    input.addEventListener('input', function () {
      list.textContent = '';
      if (input.value.trim().length < 2) return;
      var hits = searchInsurers(input.value, 8);
      if (!hits.length) list.appendChild(el('li', { className: 'hint' }, ['Not found. Only insurers selling on HealthCare.gov are listed.']));
      hits.forEach(function (i) {
        var b = el('button', { type: 'button' }, [i.name + ' — ' + i.state]);
        b.addEventListener('click', function () { data.recipient = i.name; data.insurerNote = insurerNote(i); renderFields(); });
        list.appendChild(el('li', {}, [b]));
      });
    });
    return wrap;
  }
  function renderLetter() { $('letter-output').value = LETTERS[typeSel.value].build(data); }
  typeSel.addEventListener('change', renderFields);
  renderFields();

  $('to-letter').addEventListener('click', function () {
    data.items = lastResult.flagged.map(function (l) {
      return [l.date, l.code ? 'code ' + l.code : l.description || 'uncoded charge', money(l.charge), '— ' + l.flags.join(', ').toLowerCase()]
        .filter(Boolean).join(' ');
    }).join('\n');
    var dates = lastResult.flagged.map(function (l) { return l.date; }).filter(function (d, i, a) { return d && a.indexOf(d) === i; });
    if (!data.dos && dates.length) data.dos = dates.join(', ');
    if (lastResult.benchCount) {
      data.benchmark = 'For reference, the national Medicare physician fee schedule amount for ' + lastResult.benchCount +
        ' of the billed services totals about ' + money(lastResult.benchRate) + ', compared with ' + money(lastResult.benchCharge) + ' charged for them.';
      if (!data.amount) data.amount = money(lastResult.sum);
    }
    typeSel.value = 'dispute';
    renderFields(); showTab('letter'); window.scrollTo(0, 0);
  });

  $('copy').addEventListener('click', function () {
    var ta = $('letter-output'), done = function () { $('copied').textContent = 'Copied'; setTimeout(function () { $('copied').textContent = ''; }, 2000); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(ta.value).then(done, function () { ta.select(); document.execCommand('copy'); done(); });
    else { ta.select(); document.execCommand('copy'); done(); }
  });
  $('download').addEventListener('click', function () {
    var a = el('a', { href: 'data:text/plain;charset=utf-8,' + encodeURIComponent($('letter-output').value), download: 'letter.txt' });
    document.body.appendChild(a); a.click(); a.remove();
  });
  $('print').addEventListener('click', function () { window.print(); });

  // Glossary
  function renderGlossary() {
    var q = $('glossary-search').value.trim().toLowerCase(), list = $('glossary-list');
    list.textContent = '';
    GLOSSARY.filter(function (g) { return !q || (g[0] + ' ' + g[1]).toLowerCase().indexOf(q) >= 0; })
      .forEach(function (g) { list.appendChild(el('dt', {}, [g[0]])); list.appendChild(el('dd', {}, [g[1]])); });
    if (!list.children.length) list.appendChild(el('dd', {}, ['No matching term.']));
  }
  $('glossary-search').addEventListener('input', renderGlossary);
  renderGlossary();
  $('data-source').textContent = [DATA, HCPCS, HOSPITALS, INSURERS].filter(Boolean).length
    ? 'Reference data from US government sources: ' + [DATA, HCPCS, HOSPITALS, INSURERS].filter(Boolean).map(function (d) { return d.label; }).join('; ') + '.' : '';

  // Hospital lookup
  $('hospital-search').addEventListener('input', function () {
    var q = $('hospital-search').value.trim(), list = $('hospital-results');
    list.textContent = ''; $('hospital-note').hidden = true;
    if (q.length < 3) return;
    var hits = searchHospitals(q, 8);
    if (!hits.length) { list.appendChild(el('li', { className: 'hint' }, ['No hospital found. Try the name plus the state, like "general MA".'])); return; }
    hits.forEach(function (h) {
      var b = el('button', { type: 'button' }, [h.name + ' — ' + h.city + ', ' + h.state]);
      b.addEventListener('click', function () {
        var n = OWNERSHIP_NOTES[h.own];
        list.textContent = '';
        $('hospital-search').value = h.name;
        $('hospital-note').textContent = '';
        $('hospital-note').appendChild(el('strong', {}, [h.name + ' is ' + n[0] + '.']));
        $('hospital-note').appendChild(document.createTextNode(' ' + n[1]));
        $('hospital-note').hidden = false;
        data.recipient = h.name;
        renderFields();
      });
      list.appendChild(el('li', {}, [b]));
    });
  });
})(typeof window !== 'undefined' ? window : globalThis);
