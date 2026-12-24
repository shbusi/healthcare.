// Run with: node test.js
const assert = require('assert');
const { searchInsurers, insurerNote, parseBill, analyze, categorize, lookup, describe, searchHospitals, LETTERS } = require('./app.js');

const bill = `
03/14/2026  99285  Emergency dept visit         1   $2,450.00
03/14/2026  71046  Chest X-ray 2 views          1     $412.00
03/14/2026  80053  Comprehensive metabolic panel 1    $189.00
03/14/2026  80053  Comprehensive metabolic panel 1    $189.00
03/14/2026  J7030  Normal saline 1000cc         6     $342.00
03/14/2026  Pharmacy                                   $96.50
Patient lives at 90210 Sunset Blvd
Total charges                                       $4,000.00
`;

const parsed = parseBill(bill);
assert.strictEqual(parsed.lines.length, 6);
assert.strictEqual(parsed.statedTotal, 4000);
assert.deepStrictEqual(parsed.lines.map(l => l.code), ['99285', '71046', '80053', '80053', 'J7030', '']);
assert.strictEqual(parsed.lines[0].charge, 2450);
assert.strictEqual(parsed.lines[0].date, '03/14/2026');
assert.strictEqual(parsed.lines[4].units, 6);
assert.strictEqual(parsed.lines[1].description, 'Chest X-ray 2 views');

const result = analyze(parsed);
assert.strictEqual(result.sum, 3678.5);
const titles = result.findings.map(f => f.title).join('\n');
assert.match(titles, /80053 appears 2 times/);
assert.match(titles, /high complexity level/);
assert.match(titles, /80053 is billed 2 units on 03\/14\/2026; Medicare normally allows at most 1 per day/);
assert.ok(!/4 or more units/.test(titles)); // J7030 x6 is within its published limit
assert.match(titles, /Medicare would pay clinicians about \$\d/);
assert.ok(result.benchRate > 100 && result.benchRate < result.benchCharge);
assert.match(titles, /no billing code/);
assert.match(titles, /add up to \$3,678\.50 but the bill states \$4,000\.00/);
assert.match(titles, /emergency care/);
assert.strictEqual(result.flagged.length, 4);
assert.deepStrictEqual(parsed.lines[2].flags, ['Possible duplicate', 'Above usual daily limit']);

// Reference data lookups, and the fallback when a code has no published limit.
assert.ok(lookup('99213').rate > 50 && lookup('99213').rate < 200);
assert.strictEqual(lookup('ZZZZZ'), null);
const noLimit = analyze(parseBill('01/02/2026 S9999 Unknown item 5 $50.00'));
assert.ok(noLimit.findings.some(f => /4 or more units/.test(f.title)));

// Data fetched from government APIs.
assert.match(describe('J7030'), /saline/i);
assert.strictEqual(describe('99285'), '');
assert.match(parsed.lines[4].official, /saline/i);
const hosp = searchHospitals('advocate lutheran park ridge');
assert.strictEqual(hosp[0].own, 'N');
assert.strictEqual(searchHospitals('zzzzqqq').length, 0);
assert.ok(searchHospitals('general', 8).length === 8);

const ins = searchInsurers('sanford sd');
assert.strictEqual(ins.length, 1);
assert.match(insurerNote(ins[0]), /denied 3% of in-network claims .*only 0\.\d% of denials were appealed, and \d+% of appeals were overturned/);

// Payments explain the gap, so no mismatch finding.
const paid = analyze(parseBill('01/02/2026 99213 Office visit $200.00\nInsurance payment -$150.00\nBalance due $50.00'));
assert.ok(!paid.findings.some(f => /add up to/.test(f.title)));

assert.match(categorize('99283'), /Emergency department visit \(level 3/);
assert.match(categorize('70450'), /Imaging/);
assert.match(categorize('E0114'), /equipment/);
assert.match(categorize('A0429'), /Ambulance/);
assert.strictEqual(parseBill('').lines.length, 0);

for (const key of Object.keys(LETTERS)) {
  const empty = LETTERS[key].build({});
  assert.match(empty, /\[Your name\]/, key);
  const filled = LETTERS[key].build({ yourName: 'Sam Lee', recipient: 'General Hospital', account: 'A-1', dos: '03/14/2026', items: 'code 80053 billed twice' });
  assert.match(filled, /Sam Lee/);
  assert.ok(!/undefined|null/.test(filled), key);
}
assert.match(LETTERS.dispute.build({ items: 'code 80053 billed twice' }), /- code 80053 billed twice/);
assert.match(LETTERS.appeal.build({ reason: 'oon' }), /No Surprises Act/);

console.log('all tests passed');
