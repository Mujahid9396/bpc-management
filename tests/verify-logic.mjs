import assert from 'node:assert/strict';
import {
  getMonthlyFee,
  extractClassCode,
  normalizeGroupForClass,
  formatClassGroupBn,
  extractStudentIdFromScan,
  normalizeBdPhone,
  applyPaymentToLedger,
} from '../js/fees.js';

// 1. Verify exact monthly fee schedule from user requirements
assert.equal(getMonthlyFee('৬ষ্ঠ', 'সাধারণ'), 350);
assert.equal(getMonthlyFee('৭ম', 'সাধারণ'), 400);
assert.equal(getMonthlyFee('৮ম', 'সাধারণ'), 400);
assert.equal(getMonthlyFee('৯ম', 'বিজ্ঞান'), 500);
assert.equal(getMonthlyFee('৯ম', 'মানবিক'), 450);
assert.equal(getMonthlyFee('১০ম', 'বিজ্ঞান'), 550);
assert.equal(getMonthlyFee('১০ম', 'মানবিক'), 500);
assert.equal(getMonthlyFee('পরীক্ষার্থী', 'বিজ্ঞান'), 600);
assert.equal(getMonthlyFee('পরীক্ষার্থী', 'মানবিক'), 550);

// Also check English/numeric aliases
assert.equal(getMonthlyFee('candidate', 'humanities'), 550);
assert.equal(extractClassCode('৬ষ্ঠ'), '06');
assert.equal(extractClassCode('পরীক্ষার্থী'), '11');

// 2. Verify group normalization & Bengali labels
assert.equal(normalizeGroupForClass('৬ষ্ঠ', 'বিজ্ঞান'), 'সাধারণ');
assert.equal(normalizeGroupForClass('৯ম', 'মানবিক'), 'মানবিক');
assert.equal(formatClassGroupBn('৬ষ্ঠ', 'সাধারণ'), '৬ষ্ঠ শ্রেণি');
assert.equal(formatClassGroupBn('১০ম', 'বিজ্ঞান'), '১০ম শ্রেণি (বিজ্ঞান)');

// 3. Verify QR scan ID extraction (compatible with user's existing JSON QR & plain ID)
assert.equal(
  extractStudentIdFromScan('{"id":"STD-2027-0601","name":"Rafi","class":"৬ষ্ঠ"}'),
  'STD-2027-0601'
);
assert.equal(extractStudentIdFromScan('std-2026-0902'), 'STD-2026-0902');

// 4. Verify Bangladeshi phone normalization for BulkSMSBD
assert.equal(normalizeBdPhone('01712345678'), '8801712345678');
assert.equal(normalizeBdPhone('+8801812345678'), '8801812345678');
assert.equal(normalizeBdPhone('8801912345678'), '8801912345678');
assert.equal(normalizeBdPhone('1612345678'), '8801612345678');
assert.equal(normalizeBdPhone('01112345678'), null);
assert.equal(normalizeBdPhone('12345'), null);

// 5. Verify partial payment and due tracking
const firstInstallment = applyPaymentToLedger({
  monthlyFee: 550,
  previousPaid: 0,
  payNow: 300,
});
assert.equal(firstInstallment.paidAmount, 300);
assert.equal(firstInstallment.dueAmount, 250);
assert.equal(firstInstallment.status, 'partial');

const secondInstallment = applyPaymentToLedger({
  monthlyFee: 550,
  previousPaid: firstInstallment.paidAmount,
  payNow: 250,
});
assert.equal(secondInstallment.paidAmount, 550);
assert.equal(secondInstallment.dueAmount, 0);
assert.equal(secondInstallment.status, 'paid');

assert.throws(() => {
  applyPaymentToLedger({ monthlyFee: 550, previousPaid: 300, payNow: 300 });
}, /বকেয়ার চেয়ে বেশি/);

assert.throws(() => {
  applyPaymentToLedger({ monthlyFee: 550, previousPaid: 550, payNow: 50 });
}, /সম্পূর্ণ বেতন ইতোমধ্যে পরিশোধ/);

console.log('ALL_LOGIC_TESTS_PASSED');
