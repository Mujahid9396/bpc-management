import assert from 'node:assert/strict';
import {
  getMonthlyFee,
  setFeeMatrix,
  getFlatFeeItems,
  DEFAULT_FEE_MATRIX,
  extractClassCode,
  normalizeGroupForClass,
  formatClassGroupBn,
  extractStudentIdFromScan,
  normalizeBdPhone,
  applyPaymentToLedger,
  buildAnnualPaymentSummary,
  resolveStudentSession,
  resolveExamSession,
} from '../js/fees.js';
import {
  computeClassExamMatrix,
  buildClassExamExcelHtml,
  toBanglaOrdinal,
} from '../js/exams.js';

// 1. Verify exact monthly fee schedule from user requirements
assert.equal(getMonthlyFee('৬ষ্ঠ', 'সাধারণ'), 400);
assert.equal(getMonthlyFee('৭ম', 'সাধারণ'), 400);
assert.equal(getMonthlyFee('৮ম', 'সাধারণ'), 450);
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

// 6. Verify 12-month Annual Payment History builder
const annual = buildAnnualPaymentSummary({
  student: {
    studentId: 'STD-2026-1101',
    name: 'মুজাহিদ',
    classCode: 'পরীক্ষার্থী',
    groupCode: 'বিজ্ঞান',
    monthlyFee: 600,
    admissionDate: '2026-10-01',
    status: 'Active',
  },
  year: '2026',
  currentMonthKey: '2026-12',
  ledgers: [
    { monthKey: '2026-10', monthlyFee: 600, paidAmount: 600, dueAmount: 0, status: 'paid' },
    { monthKey: '2026-11', monthlyFee: 600, paidAmount: 400, dueAmount: 200, status: 'partial' },
  ],
  payments: [
    { monthKey: '2026-10', paidDate: '2026-10-05', paidNow: 600, receiptNo: 'RCP-202610-0001' },
    { monthKey: '2026-11', paidDate: '2026-11-08', paidNow: 250, receiptNo: 'RCP-202611-0001' },
    { monthKey: '2026-11', paidDate: '2026-11-20', paidNow: 150, receiptNo: 'RCP-202611-0002' },
  ],
});
assert.equal(annual.months.length, 12);
assert.equal(annual.months[8].applicable, false); // Sept (before Oct admission)
assert.equal(annual.months[9].status, 'paid'); // Oct
assert.equal(annual.months[10].payments.length, 2); // Nov partial payments
assert.equal(annual.months[11].dueAmount, 600); // Dec unbilled default due
assert.equal(annual.totals.totalBilled, 1800);
assert.equal(annual.totals.totalPaid, 1000);
assert.equal(annual.totals.totalDue, 800);
assert.equal(annual.totals.totalReceipts, 3);
assert.equal(annual.allPayments.length, 3);

// 7. Verify Excel-style Exam Matrix, admission-date-aware percentage, absent red 0, Active/Inactive & ranking
const matrix = computeClassExamMatrix({
  students: [
    { studentId: 'STD-2026-0901', name: 'সানিয়া', admissionDate: '2026-04-01', status: 'Active' },
    { studentId: 'STD-2026-0902', name: 'আফসানা', admissionDate: '2026-04-01', status: 'Inactive' },
    { studentId: 'STD-2026-0903', name: 'আলিফ', admissionDate: '2026-09-01', status: 'Active' },
  ],
  exams: [
    { examId: 'ex1', subject: 'গণিত', date: '2026-04-17', fullMarks: 35 },
    { examId: 'ex2', subject: 'বিজ্ঞান', date: '2026-09-25', fullMarks: 40 },
  ],
  marksByStudent: {
    'STD-2026-0901': { ex1: 35, ex2: 30 }, // 65 / 75 = 86.67%
    'STD-2026-0902': { ex1: 10 },
    'STD-2026-0903': { ex2: 36 }, // joined 2026-09-01 -> ex1 ignored, 36 / 40 = 90%
  },
  absentLookup: {},
  sortByRank: true,
  hideInactive: false,
});

assert.equal(matrix.rows.length, 3);
// Active rows come first sorted by rank, Inactive at bottom
assert.equal(matrix.rows[0].student.studentId, 'STD-2026-0901');
assert.equal(matrix.rows[0].rankLabel, '১ম');
assert.equal(matrix.rows[1].student.studentId, 'STD-2026-0903');
assert.equal(matrix.rows[1].rankLabel, '২য়');
assert.equal(matrix.rows[1].cells[0].beforeJoin, true);
assert.equal(Math.round(matrix.rows[1].stats.pct), 90); // 36 / 40 = 90% since admission date!
assert.equal(matrix.rows[2].isInactive, true);
assert.equal(matrix.rows[2].rankLabel, '—');

// Verify absent 0 red styling & Excel HTML output
const absentMatrix = computeClassExamMatrix({
  students: [{ studentId: 'STD-2026-0901', name: 'মিরাজ', admissionDate: '2026-04-01', status: 'Active' }],
  exams: [{ examId: 'ex1', subject: 'গণিত', date: '2026-04-17', fullMarks: 35 }],
  marksByStudent: {},
  absentLookup: { '2026-04-17_STD-2026-0901': true },
});
assert.equal(absentMatrix.rows[0].cells[0].value, 0);
assert.equal(absentMatrix.rows[0].cells[0].isZeroRed, true);
const xlsHtml = buildClassExamExcelHtml({ classLabel: '৯ম শ্রেণি (বিজ্ঞান)', matrix: absentMatrix });
assert.match(xlsHtml, /background-color:#dc2626;color:#ffffff/);
assert.equal(toBanglaOrdinal(1), '১ম');
assert.equal(toBanglaOrdinal(6), '৬তম');

// 8. Verify session resolution for students and exams
assert.equal(resolveStudentSession({ session: '2027', admissionDate: '2026-12-31' }), '2027');
assert.equal(resolveStudentSession({ admissionDate: '2026-12-31', studentId: 'STD-2026-1104' }), '2026');
assert.equal(resolveStudentSession({ studentId: 'STD-2026-1104' }), '2026');
assert.equal(resolveExamSession({ session: '2027', date: '2026-12-31' }), '2027');
assert.equal(resolveExamSession({ date: '2026-12-31' }), '2026');

// 9. Verify dynamic custom fee matrix update
assert.equal(getFlatFeeItems().length, 9);
setFeeMatrix({ ...DEFAULT_FEE_MATRIX, '৬ষ্ঠ': { 'সাধারণ': 420 } }, { persist: false });
assert.equal(getMonthlyFee('৬ষ্ঠ', 'সাধারণ'), 420);
setFeeMatrix(DEFAULT_FEE_MATRIX, { persist: false });
assert.equal(getMonthlyFee('৬ষ্ঠ', 'সাধারণ'), 400);

// 10. Verify discount math in applyPaymentToLedger
const discFull = applyPaymentToLedger({
  monthlyFee: 600,
  previousPaid: 0,
  previousDiscount: 0,
  discountNow: 100,
  payNow: 500,
});
assert.equal(discFull.discountAmount, 100);
assert.equal(discFull.paidAmount, 500);
assert.equal(discFull.dueAmount, 0);
assert.equal(discFull.status, 'paid');

const discPart1 = applyPaymentToLedger({
  monthlyFee: 600,
  previousPaid: 0,
  previousDiscount: 0,
  discountNow: 100,
  payNow: 300,
});
assert.equal(discPart1.discountAmount, 100);
assert.equal(discPart1.paidAmount, 300);
assert.equal(discPart1.dueAmount, 200);
assert.equal(discPart1.status, 'partial');

const discPart2 = applyPaymentToLedger({
  monthlyFee: 600,
  previousPaid: discPart1.paidAmount,
  previousDiscount: discPart1.discountAmount,
  discountNow: 0,
  payNow: 200,
});
assert.equal(discPart2.discountAmount, 100);
assert.equal(discPart2.paidAmount, 500);
assert.equal(discPart2.dueAmount, 0);
assert.equal(discPart2.status, 'paid');

const discWaiver = applyPaymentToLedger({
  monthlyFee: 600,
  previousPaid: 0,
  previousDiscount: 0,
  discountNow: 600,
  payNow: 0,
});
assert.equal(discWaiver.discountAmount, 600);
assert.equal(discWaiver.paidAmount, 0);
assert.equal(discWaiver.dueAmount, 0);
assert.equal(discWaiver.status, 'paid');

assert.throws(() => {
  applyPaymentToLedger({
    monthlyFee: 600,
    previousPaid: 200,
    previousDiscount: 100,
    discountNow: 150,
    payNow: 200,
  });
}, /বকেয়ার চেয়ে বেশি/);

console.log('ALL_LOGIC_TESTS_PASSED');
