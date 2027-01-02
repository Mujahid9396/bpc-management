/**
 * Fee schedule, class codes (STD-YYYY-CCSS), and payment calculation utilities.
 * Aligned with user's Google Sheets & Apps Script structure:
 *   Classes: ৬ষ্ঠ (06), ৭ম (07), ৮ম (08), ৯ম (09), ১০ম (10), পরীক্ষার্থী (11)
 *   Groups: সাধারণ, বিজ্ঞান, মানবিক
 */

export const CLASS_OPTIONS = [
  { value: '৬ষ্ঠ', code: '06', labelBn: '৬ষ্ঠ শ্রেণি', hasGroup: false },
  { value: '৭ম', code: '07', labelBn: '৭ম শ্রেণি', hasGroup: false },
  { value: '৮ম', code: '08', labelBn: '৮ম শ্রেণি', hasGroup: false },
  { value: '৯ম', code: '09', labelBn: '৯ম শ্রেণি', hasGroup: true },
  { value: '১০ম', code: '10', labelBn: '১০ম শ্রেণি', hasGroup: true },
  { value: 'পরীক্ষার্থী', code: '11', labelBn: 'পরীক্ষার্থী ব্যাচ', hasGroup: true },
];

export const GROUP_OPTIONS = [
  { value: 'সাধারণ', labelBn: 'সাধারণ' },
  { value: 'বিজ্ঞান', labelBn: 'বিজ্ঞান' },
  { value: 'মানবিক', labelBn: 'মানবিক' },
];

/**
 * Monthly fee matrix (BDT):
 * - ৬ষ্ঠ: 400
 * - ৭ম: 400
 * - ৮ম: 450
 * - ৯ম: বিজ্ঞান 500, মানবিক 450
 * - ১০ম: বিজ্ঞান 550, মানবিক 500
 * - পরীক্ষার্থী: বিজ্ঞান 600, মানবিক 550
 */
export const DEFAULT_FEE_MATRIX = {
  '৬ষ্ঠ': { 'সাধারণ': 400 },
  '৭ম': { 'সাধারণ': 400 },
  '৮ম': { 'সাধারণ': 450 },
  '৯ম': { 'বিজ্ঞান': 500, 'মানবিক': 450 },
  '১০ম': { 'বিজ্ঞান': 550, 'মানবিক': 500 },
  'পরীক্ষার্থী': { 'বিজ্ঞান': 600, 'মানবিক': 550 },
};

export const FEE_MATRIX_STORAGE_KEY = 'cc_custom_fee_matrix_v1';

function cloneFeeMatrix(src) {
  const out = {};
  for (const cls of Object.keys(DEFAULT_FEE_MATRIX)) {
    out[cls] = {};
    for (const grp of Object.keys(DEFAULT_FEE_MATRIX[cls])) {
      const val = src && src[cls] && Number(src[cls][grp]);
      out[cls][grp] = Number.isFinite(val) && val >= 0 ? val : DEFAULT_FEE_MATRIX[cls][grp];
    }
  }
  return out;
}

export let FEE_MATRIX = cloneFeeMatrix(DEFAULT_FEE_MATRIX);

// Auto-restore custom fee rates from localStorage when running in the browser
try {
  if (typeof localStorage !== 'undefined') {
    const saved = localStorage.getItem(FEE_MATRIX_STORAGE_KEY);
    if (saved) {
      FEE_MATRIX = cloneFeeMatrix(JSON.parse(saved));
    }
  }
} catch {
  // ignore storage errors
}

export function getFeeMatrix() {
  return cloneFeeMatrix(FEE_MATRIX);
}

export function setFeeMatrix(customMatrix, { persist = true } = {}) {
  FEE_MATRIX = cloneFeeMatrix(customMatrix);
  if (persist) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(FEE_MATRIX_STORAGE_KEY, JSON.stringify(FEE_MATRIX));
      }
    } catch {
      // ignore storage errors
    }
  }
  return getFeeMatrix();
}

export function getFlatFeeItems(matrix = FEE_MATRIX) {
  const items = [
    { classCode: '৬ষ্ঠ', groupCode: 'সাধারণ', labelBn: '৬ষ্ঠ শ্রেণি' },
    { classCode: '৭ম', groupCode: 'সাধারণ', labelBn: '৭ম শ্রেণি' },
    { classCode: '৮ম', groupCode: 'সাধারণ', labelBn: '৮ম শ্রেণি' },
    { classCode: '৯ম', groupCode: 'বিজ্ঞান', labelBn: '৯ম শ্রেণি (বিজ্ঞান)' },
    { classCode: '৯ম', groupCode: 'মানবিক', labelBn: '৯ম শ্রেণি (মানবিক)' },
    { classCode: '১০ম', groupCode: 'বিজ্ঞান', labelBn: '১০ম শ্রেণি (বিজ্ঞান)' },
    { classCode: '১০ম', groupCode: 'মানবিক', labelBn: '১০ম শ্রেণি (মানবিক)' },
    { classCode: 'পরীক্ষার্থী', groupCode: 'বিজ্ঞান', labelBn: 'পরীক্ষার্থী (বিজ্ঞান)' },
    { classCode: 'পরীক্ষার্থী', groupCode: 'মানবিক', labelBn: 'পরীক্ষার্থী (মানবিক)' },
  ];
  return items.map((it) => ({
    ...it,
    amount: Number((matrix[it.classCode] && matrix[it.classCode][it.groupCode]) ?? DEFAULT_FEE_MATRIX[it.classCode][it.groupCode]),
  }));
}

export function normalizeClassValue(rawClass) {
  const text = String(rawClass || '').trim();
  const lower = text.toLowerCase();
  if (text.includes('৬') || text.includes('ষষ্ঠ') || lower === '6' || lower === '06') return '৬ষ্ঠ';
  if (text.includes('৭') || text.includes('সপ্তম') || lower === '7' || lower === '07') return '৭ম';
  if (text.includes('৮') || text.includes('অষ্টম') || lower === '8' || lower === '08') return '৮ম';
  if (text.includes('৯') || text.includes('নবম') || lower === '9' || lower === '09') return '৯ম';
  if (text.includes('১০') || text.includes('দশম') || lower === '10') return '১০ম';
  if (text.includes('পরীক্ষার্থী') || lower === 'candidate' || lower === '11') return 'পরীক্ষার্থী';
  return text;
}

export function extractClassCode(rawClass) {
  const cls = normalizeClassValue(rawClass);
  const found = CLASS_OPTIONS.find((c) => c.value === cls);
  if (found) return found.code;
  const digits = String(rawClass || '').replace(/\D/g, '');
  return digits ? digits.padStart(2, '0').slice(-2) : '00';
}

export function classRequiresGroup(rawClass) {
  const cls = normalizeClassValue(rawClass);
  return cls === '৯ম' || cls === '১০ম' || cls === 'পরীক্ষার্থী';
}

export function normalizeGroupForClass(rawClass, rawGroup) {
  if (!classRequiresGroup(rawClass)) return 'সাধারণ';
  const g = String(rawGroup || '').trim().toLowerCase();
  if (g.includes('মানবিক') || g.includes('humanities') || g.includes('arts')) return 'মানবিক';
  return 'বিজ্ঞান';
}

export function getMonthlyFee(rawClass, rawGroup = 'সাধারণ') {
  const cls = normalizeClassValue(rawClass);
  const entry = FEE_MATRIX[cls];
  if (!entry) {
    throw new Error(`অবৈধ শ্রেণি: ${rawClass}`);
  }
  if (entry['সাধারণ'] !== undefined) {
    return entry['সাধারণ'];
  }
  const grp = normalizeGroupForClass(cls, rawGroup);
  if (entry[grp] === undefined) {
    throw new Error(`${cls} শ্রেণির জন্য বিভাগ (${rawGroup}) সঠিক নয়`);
  }
  return entry[grp];
}

export function formatClassGroupBn(rawClass, rawGroup) {
  const cls = normalizeClassValue(rawClass);
  const clsObj = CLASS_OPTIONS.find((c) => c.value === cls);
  const clsLabel = clsObj ? clsObj.labelBn : cls;
  if (!classRequiresGroup(cls)) return clsLabel;
  return `${clsLabel} (${normalizeGroupForClass(cls, rawGroup)})`;
}

/**
 * Extract Student ID from QR JSON payload (`{"id":"STD-2027-0601",...}`),
 * `CCQR|STD-...`, or plain ID string.
 */
export function extractStudentIdFromScan(rawInput) {
  const s = String(rawInput || '').trim();
  if (!s) return '';
  if (s.startsWith('{')) {
    try {
      const obj = JSON.parse(s);
      if (obj && (obj.id || obj.studentId)) {
        return String(obj.id || obj.studentId).trim().toUpperCase();
      }
    } catch {
      // ignore invalid JSON
    }
  }
  if (s.startsWith('CCQR|')) {
    return String(s.split('|')[1] || s).trim().toUpperCase();
  }
  const match = s.match(/(?:STD|CC)-\d{4}-\d+/i);
  return match ? match[0].toUpperCase() : s;
}

/**
 * Normalize Bangladeshi mobile numbers to 8801XXXXXXXXX for BulkSMSBD.
 */
export function normalizeBdPhone(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (/^8801[3-9]\d{8}$/.test(digits)) return digits;
  if (/^01[3-9]\d{8}$/.test(digits)) return `88${digits}`;
  if (/^1[3-9]\d{8}$/.test(digits)) return `880${digits}`;
  return null;
}

/**
 * Compute updated ledger state after applying a new payment (supports partial payments and discounts).
 */
export function applyPaymentToLedger({
  monthlyFee,
  previousPaid = 0,
  previousDiscount = 0,
  discountNow = 0,
  payNow = 0,
}) {
  const fee = Number(monthlyFee);
  const prevPaid = Number(previousPaid);
  const prevDiscount = Number(previousDiscount);
  const discNow = Number(discountNow);
  const now = Number(payNow);

  if (!Number.isFinite(fee) || fee <= 0) {
    throw new Error('মাসিক বেতন সঠিক নয়।');
  }
  if (!Number.isFinite(prevPaid) || prevPaid < 0) {
    throw new Error('পূর্বের পরিশোধিত টাকা সঠিক নয়।');
  }
  if (!Number.isFinite(prevDiscount) || prevDiscount < 0) {
    throw new Error('পূর্বের ডিসকাউন্ট সঠিক নয়।');
  }
  if (!Number.isFinite(discNow) || discNow < 0) {
    throw new Error('ডিসকাউন্ট ০ বা তার বেশি হতে হবে।');
  }
  if (!Number.isFinite(now) || now < 0) {
    throw new Error('পরিশোধের পরিমাণ ০ বা তার বেশি হতে হবে।');
  }
  if (now === 0 && discNow === 0) {
    throw new Error('পরিশোধ বা ডিসকাউন্টের পরিমাণ ০-এর বেশি হতে হবে।');
  }

  const remainingBefore = Math.max(0, fee - prevPaid - prevDiscount);
  if (remainingBefore <= 0) {
    throw new Error('এই মাসের সম্পূর্ণ বেতন ইতোমধ্যে পরিশোধ করা হয়েছে।');
  }
  if (now + discNow > remainingBefore) {
    throw new Error(
      `বকেয়ার চেয়ে বেশি (জমা ${now} + ডিসকাউন্ট ${discNow} = ${now + discNow} ৳) নেওয়া যাবে না। বর্তমান বকেয়া: ${remainingBefore} ৳`
    );
  }

  const newPaidAmount = prevPaid + now;
  const newDiscountAmount = prevDiscount + discNow;
  const netPayable = Math.max(0, fee - newDiscountAmount);
  const newDueAmount = Math.max(0, fee - newDiscountAmount - newPaidAmount);
  const status = newDueAmount === 0 ? 'paid' : 'partial';

  return {
    monthlyFee: fee,
    previousPaid: prevPaid,
    previousDiscount: prevDiscount,
    discountNow: discNow,
    discountAmount: newDiscountAmount,
    netPayable,
    paidNow: now,
    paidAmount: newPaidAmount,
    dueAmount: newDueAmount,
    status,
  };
}

export function getCurrentMonthKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function getTodayDateKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const BANGLA_MONTHS = [
  'জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন',
  'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর',
];

export function formatMonthBn(monthKey) {
  const [y, m] = String(monthKey || '').split('-');
  const idx = Number(m) - 1;
  if (!y || idx < 0 || idx > 11) return monthKey;
  return `${BANGLA_MONTHS[idx]} ${y}`;
}

export function resolveStudentSession(student) {
  if (!student) return String(new Date().getFullYear());
  const raw = String(student.session || '').trim();
  if (/^\d{4}(?:-\d{2,4})?$/.test(raw)) return raw;
  const adm = String(student.admissionDate || '').trim();
  const isoMatch = adm.match(/^(\d{4})-\d{2}-\d{2}/);
  if (isoMatch) return isoMatch[1];
  const slashMatch = adm.match(/\b(20\d{2})\b/);
  if (slashMatch) return slashMatch[1];
  const idMatch = String(student.studentId || '').match(/(?:STD|CC)-(\d{4})-/i);
  if (idMatch) return idMatch[1];
  return String(new Date().getFullYear());
}

export function resolveExamSession(exam) {
  if (!exam) return String(new Date().getFullYear());
  const raw = String(exam.session || '').trim();
  if (/^\d{4}(?:-\d{2,4})?$/.test(raw)) return raw;
  const dt = String(exam.date || '').trim();
  const isoMatch = dt.match(/^(\d{4})-\d{2}-\d{2}/);
  if (isoMatch) return isoMatch[1];
  const yearMatch = dt.match(/\b(20\d{2})\b/);
  if (yearMatch) return yearMatch[1];
  return String(new Date().getFullYear());
}

function normalizeAdmissionMonthKey(rawDate) {
  const s = String(rawDate || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}/.test(s)) return s.slice(0, 7);
  const parts = s.split(/[\/\-]/);
  if (parts.length === 3 && parts[2].length === 4) {
    const m = String(Number(parts[0])).padStart(2, '0');
    return `${parts[2]}-${m}`;
  }
  return '';
}

/**
 * Build a 12-month (Jan–Dec) payment statement for a student in a given year.
 */
export function buildAnnualPaymentSummary({
  student,
  year,
  ledgers = [],
  payments = [],
  currentMonthKey = getCurrentMonthKey(),
}) {
  const targetYear = String(year || new Date().getFullYear());
  const defaultFee = Number(
    student.monthlyFee || getMonthlyFee(student.classCode, student.groupCode)
  );
  const admissionMonth = normalizeAdmissionMonthKey(student.admissionDate);
  const isInactive = String(student.status || 'Active').toLowerCase() === 'inactive';

  const ledgerByMonth = new Map();
  for (const l of ledgers) {
    if (String(l.monthKey || '').startsWith(`${targetYear}-`)) {
      ledgerByMonth.set(l.monthKey, l);
    }
  }

  const paymentsByMonth = new Map();
  for (const p of payments) {
    const mk = String(p.monthKey || '');
    if (!mk.startsWith(`${targetYear}-`)) continue;
    if (!paymentsByMonth.has(mk)) paymentsByMonth.set(mk, []);
    paymentsByMonth.get(mk).push(p);
  }

  for (const arr of paymentsByMonth.values()) {
    arr.sort((a, b) => String(a.paidAtIso || a.paidDate || '').localeCompare(String(b.paidAtIso || b.paidDate || '')));
  }

  let totalBilled = 0;
  let totalPaid = 0;
  let totalDue = 0;
  let totalReceipts = 0;

  const months = BANGLA_MONTHS.map((monthNameBn, idx) => {
    const monthNum = String(idx + 1).padStart(2, '0');
    const monthKey = `${targetYear}-${monthNum}`;
    const ledger = ledgerByMonth.get(monthKey) || null;
    const monthPayments = paymentsByMonth.get(monthKey) || [];
    totalReceipts += monthPayments.length;

    const beforeAdmission = Boolean(admissionMonth && monthKey < admissionMonth);
    const isFuture = Boolean(currentMonthKey && monthKey > currentMonthKey);

    let applicable = true;
    if (!ledger && monthPayments.length === 0) {
      if (beforeAdmission || isFuture || isInactive) {
        applicable = false;
      }
    }

    if (!applicable) {
      return {
        monthKey,
        monthNameBn,
        applicable: false,
        noteBn: beforeAdmission ? 'ভর্তির পূর্বে' : isInactive ? 'Inactive' : 'আসন্ন মাস',
        monthlyFee: 0,
        paidAmount: 0,
        dueAmount: 0,
        status: 'na',
        payments: [],
      };
    }

    const paidFromReceipts = monthPayments.reduce((s, p) => s + Number(p.paidNow || 0), 0);
    const monthlyFee = ledger ? Number(ledger.monthlyFee || 0) : defaultFee;
    const paidAmount = ledger ? Number(ledger.paidAmount || 0) : paidFromReceipts;
    const dueAmount = ledger ? Number(ledger.dueAmount ?? Math.max(0, monthlyFee - paidAmount)) : Math.max(0, monthlyFee - paidAmount);
    const status = dueAmount === 0 ? 'paid' : paidAmount > 0 ? 'partial' : 'unpaid';

    totalBilled += monthlyFee;
    totalPaid += paidAmount;
    totalDue += dueAmount;

    return {
      monthKey,
      monthNameBn,
      applicable: true,
      noteBn: '',
      monthlyFee,
      paidAmount,
      dueAmount,
      status,
      payments: monthPayments,
    };
  });

  const allPayments = payments
    .filter(
      (p) =>
        String(p.paidDate || '').startsWith(`${targetYear}-`) ||
        String(p.monthKey || '').startsWith(`${targetYear}-`)
    )
    .slice()
    .sort((a, b) =>
      String(a.paidDate || a.paidAtIso || '').localeCompare(String(b.paidDate || b.paidAtIso || ''))
    );

  return {
    student,
    year: targetYear,
    months,
    allPayments,
    totals: {
      totalBilled,
      totalPaid,
      totalDue,
      totalReceipts,
    },
  };
}
