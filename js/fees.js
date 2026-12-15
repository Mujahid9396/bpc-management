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
 * - ৬ষ্ঠ: 350
 * - ৭ম: 400
 * - ৮ম: 400
 * - ৯ম: বিজ্ঞান 500, মানবিক 450
 * - ১০ম: বিজ্ঞান 550, মানবিক 500
 * - পরীক্ষার্থী: বিজ্ঞান 600, মানবিক 550
 */
export const FEE_MATRIX = {
  '৬ষ্ঠ': { 'সাধারণ': 350 },
  '৭ম': { 'সাধারণ': 400 },
  '৮ম': { 'সাধারণ': 400 },
  '৯ম': { 'বিজ্ঞান': 500, 'মানবিক': 450 },
  '১০ম': { 'বিজ্ঞান': 550, 'মানবিক': 500 },
  'পরীক্ষার্থী': { 'বিজ্ঞান': 600, 'মানবিক': 550 },
};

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
 * Compute updated ledger state after applying a new payment (supports partial payments).
 */
export function applyPaymentToLedger({ monthlyFee, previousPaid = 0, payNow }) {
  const fee = Number(monthlyFee);
  const prev = Number(previousPaid);
  const now = Number(payNow);

  if (!Number.isFinite(fee) || fee <= 0) {
    throw new Error('মাসিক বেতন সঠিক নয়।');
  }
  if (!Number.isFinite(prev) || prev < 0) {
    throw new Error('পূর্বের পরিশোধিত টাকা সঠিক নয়।');
  }
  if (!Number.isFinite(now) || now <= 0) {
    throw new Error('পরিশোধের পরিমাণ ০-এর বেশি হতে হবে।');
  }

  const remainingBefore = Math.max(0, fee - prev);
  if (remainingBefore <= 0) {
    throw new Error('এই মাসের সম্পূর্ণ বেতন ইতোমধ্যে পরিশোধ করা হয়েছে।');
  }
  if (now > remainingBefore) {
    throw new Error(`বকেয়ার চেয়ে বেশি টাকা (${now} ৳) নেওয়া যাবে না। বর্তমান বকেয়া: ${remainingBefore} ৳`);
  }

  const newPaidAmount = prev + now;
  const newDueAmount = Math.max(0, fee - newPaidAmount);
  const status = newDueAmount === 0 ? 'paid' : 'partial';

  return {
    monthlyFee: fee,
    previousPaid: prev,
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

export function formatMonthBn(monthKey) {
  const months = [
    'জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন',
    'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর',
  ];
  const [y, m] = String(monthKey || '').split('-');
  const idx = Number(m) - 1;
  if (!y || idx < 0 || idx > 11) return monthKey;
  return `${months[idx]} ${y}`;
}
