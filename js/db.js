/**
 * Unified Data Access Layer:
 * - Uses Cloud Firestore (with atomic transactions) when Firebase is configured & signed in.
 * - Uses LocalStorage Demo Store when in Demo Mode so the app can be tested immediately.
 * - Generates IDs in user's exact format: STD-YYYY-CCSS (e.g. STD-2026-0601).
 */

import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  query,
  where,
  orderBy,
  runTransaction,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

import {
  normalizeClassValue,
  extractClassCode,
  getMonthlyFee,
  normalizeGroupForClass,
  formatClassGroupBn,
  extractStudentIdFromScan,
  normalizeBdPhone,
  applyPaymentToLedger,
  getCurrentMonthKey,
  getTodayDateKey,
} from './fees.js';

const DEMO_DB_KEY = 'cc_demo_firestore_v1';

function emptyDemoStore() {
  return {
    students: {},
    attendance: {},
    fee_ledgers: {},
    payments: {},
    counters: { studentsByPrefix: {}, receipts: {} },
    sms_logs: {},
  };
}

function loadDemoStore() {
  try {
    const raw = localStorage.getItem(DEMO_DB_KEY);
    if (!raw) return emptyDemoStore();
    const parsed = JSON.parse(raw);
    return {
      ...emptyDemoStore(),
      ...parsed,
      counters: {
        ...emptyDemoStore().counters,
        ...(parsed.counters || {}),
      },
    };
  } catch {
    return emptyDemoStore();
  }
}

function saveDemoStore(store) {
  localStorage.setItem(DEMO_DB_KEY, JSON.stringify(store));
}

function randomToken(len = 4) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < len; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export class CoachingDatabase {
  constructor(db = null) {
    this.db = db;
  }

  get isCloud() {
    return Boolean(this.db);
  }

  // ---------- STUDENTS & ADMISSION ----------

  async createStudent(input, createdBy = 'admin') {
    const name = String(input.name || '').trim();
    const guardianName = String(input.guardianName || '').trim();
    const normalizedPhone = normalizeBdPhone(input.guardianPhone);
    if (!name) throw new Error('শিক্ষার্থীর নাম লিখুন।');
    if (!guardianName) throw new Error('অভিভাবকের নাম লিখুন।');
    if (!normalizedPhone) throw new Error('সঠিক বাংলাদেশি মোবাইল নম্বর দিন (যেমন: 017XXXXXXXX)।');

    const classCode = normalizeClassValue(input.classCode);
    const classNumCode = extractClassCode(classCode);
    const groupCode = normalizeGroupForClass(classCode, input.groupCode);
    const monthlyFee = getMonthlyFee(classCode, groupCode);
    const admissionDate = input.admissionDate || getTodayDateKey();
    const admissionMonth = admissionDate.slice(0, 7) || getCurrentMonthKey();
    const year = admissionDate.slice(0, 4) || String(new Date().getFullYear());
    const prefix = `STD-${year}-${classNumCode}`;

    if (!this.isCloud) {
      const store = loadDemoStore();
      const nextSeq = (store.counters.studentsByPrefix[prefix] || 0) + 1;
      store.counters.studentsByPrefix[prefix] = nextSeq;
      const studentId = `${prefix}${String(nextSeq).padStart(2, '0')}`;
      // Compact ASCII QR payload prevents UTF-8 length overflow and works with bpc-qr-scanner & Sheet
      const qrToken = studentId;
      const student = {
        studentId,
        qrToken,
        name,
        guardianName,
        guardianPhone: normalizedPhone,
        guardianPhoneLocal: normalizedPhone.slice(2),
        classCode,
        groupCode,
        classGroupLabel: formatClassGroupBn(classCode, groupCode),
        monthlyFee,
        batchName: String(input.batchName || 'সকাল ব্যাচ').trim(),
        rollNo: String(input.rollNo || '').trim(),
        admissionDate,
        admissionFee: Number(input.admissionFee || 0),
        notes: String(input.notes || '').trim(),
        status: 'Active',
        createdBy,
        createdAtIso: new Date().toISOString(),
      };
      store.students[studentId] = student;

      const ledgerId = `${studentId}_${admissionMonth}`;
      store.fee_ledgers[ledgerId] = {
        ledgerId,
        studentId,
        studentName: student.name,
        classCode,
        groupCode,
        monthKey: admissionMonth,
        monthlyFee,
        paidAmount: 0,
        dueAmount: monthlyFee,
        status: 'unpaid',
        updatedAtIso: new Date().toISOString(),
      };
      saveDemoStore(store);
      return student;
    }

    // Cloud Firestore atomic transaction for STD-YYYY-CCSS Student ID
    const counterRef = doc(this.db, 'counters', `students_${prefix}`);
    const student = await runTransaction(this.db, async (tx) => {
      const snap = await tx.get(counterRef);
      const nextSeq = (snap.exists() ? Number(snap.data().seq || 0) : 0) + 1;
      const studentId = `${prefix}${String(nextSeq).padStart(2, '0')}`;
      const qrToken = studentId;
      const studentObj = {
        studentId,
        qrToken,
        name,
        guardianName,
        guardianPhone: normalizedPhone,
        guardianPhoneLocal: normalizedPhone.slice(2),
        classCode,
        groupCode,
        classGroupLabel: formatClassGroupBn(classCode, groupCode),
        monthlyFee,
        batchName: String(input.batchName || 'সকাল ব্যাচ').trim(),
        rollNo: String(input.rollNo || '').trim(),
        admissionDate,
        admissionFee: Number(input.admissionFee || 0),
        notes: String(input.notes || '').trim(),
        status: 'Active',
        createdBy,
        createdAtIso: new Date().toISOString(),
        createdAt: serverTimestamp(),
      };

      tx.set(counterRef, { seq: nextSeq, updatedAt: serverTimestamp() }, { merge: true });
      tx.set(doc(this.db, 'students', studentId), studentObj);

      const ledgerId = `${studentId}_${admissionMonth}`;
      tx.set(doc(this.db, 'fee_ledgers', ledgerId), {
        ledgerId,
        studentId,
        studentName: studentObj.name,
        classCode,
        groupCode,
        monthKey: admissionMonth,
        monthlyFee,
        paidAmount: 0,
        dueAmount: monthlyFee,
        status: 'unpaid',
        updatedAtIso: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      });

      return studentObj;
    });

    return student;
  }

  async getStudents() {
    if (!this.isCloud) {
      const store = loadDemoStore();
      return Object.values(store.students).sort((a, b) =>
        String(b.studentId).localeCompare(String(a.studentId))
      );
    }

    const q = query(collection(this.db, 'students'), orderBy('studentId', 'desc'));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  async findStudentByScanOrId(rawInput) {
    const val = String(rawInput || '').trim();
    if (!val) return null;

    const candidateId = extractStudentIdFromScan(val);

    if (!this.isCloud) {
      const store = loadDemoStore();
      if (store.students[candidateId]) return store.students[candidateId];
      return (
        Object.values(store.students).find(
          (s) => s.qrToken === val || s.studentId.toUpperCase() === candidateId.toUpperCase()
        ) || null
      );
    }

    const directSnap = await getDoc(doc(this.db, 'students', candidateId));
    if (directSnap.exists()) {
      return { id: directSnap.id, ...directSnap.data() };
    }

    const q = query(collection(this.db, 'students'), where('qrToken', '==', val));
    const snap = await getDocs(q);
    if (!snap.empty) {
      const d = snap.docs[0];
      return { id: d.id, ...d.data() };
    }
    return null;
  }

  async deleteStudent(studentId) {
    const id = String(studentId || '').trim();
    if (!id) throw new Error('সঠিক শিক্ষার্থী আইডি পাওয়া যায়নি।');

    if (!this.isCloud) {
      const store = loadDemoStore();
      delete store.students[id];
      for (const k of Object.keys(store.fee_ledgers)) {
        if (store.fee_ledgers[k].studentId === id) {
          delete store.fee_ledgers[k];
        }
      }
      for (const k of Object.keys(store.attendance)) {
        if (store.attendance[k].studentId === id) {
          delete store.attendance[k];
        }
      }
      saveDemoStore(store);
      return true;
    }

    const [ledgerSnap, attSnap] = await Promise.all([
      getDocs(query(collection(this.db, 'fee_ledgers'), where('studentId', '==', id))),
      getDocs(query(collection(this.db, 'attendance'), where('studentId', '==', id))),
    ]);

    const refsToDelete = [
      doc(this.db, 'students', id),
      ...ledgerSnap.docs.map((d) => d.ref),
      ...attSnap.docs.map((d) => d.ref),
    ];

    // Firestore writeBatch supports up to 500 ops per batch
    for (let i = 0; i < refsToDelete.length; i += 450) {
      const batch = writeBatch(this.db);
      for (const ref of refsToDelete.slice(i, i + 450)) {
        batch.delete(ref);
      }
      await batch.commit();
    }
    return true;
  }

  // ---------- QR ATTENDANCE ----------

  async recordAttendance(student, markedBy = 'scanner', now = new Date()) {
    const dateKey = getTodayDateKey(now);
    const monthKey = getCurrentMonthKey(now);
    const attendanceId = `${dateKey}_${student.studentId}`;
    const timeFormatted = now.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    });

    const record = {
      attendanceId,
      studentId: student.studentId,
      studentName: student.name,
      guardianPhone: student.guardianPhone,
      classCode: student.classCode,
      groupCode: student.groupCode,
      classGroupLabel: student.classGroupLabel,
      date: dateKey,
      day: now.getDate(),
      month: monthKey,
      timeFormatted,
      timestampIso: now.toISOString(),
      status: 'P',
      markedBy,
    };

    if (!this.isCloud) {
      const store = loadDemoStore();
      if (store.attendance[attendanceId]) {
        return { duplicate: true, record: store.attendance[attendanceId] };
      }
      store.attendance[attendanceId] = record;
      saveDemoStore(store);
      return { duplicate: false, record };
    }

    const attRef = doc(this.db, 'attendance', attendanceId);
    const existing = await getDoc(attRef);
    if (existing.exists()) {
      return { duplicate: true, record: existing.data() };
    }

    await setDoc(attRef, {
      ...record,
      timestamp: serverTimestamp(),
    });
    return { duplicate: false, record };
  }

  async getAttendanceByDate(dateKey = getTodayDateKey()) {
    if (!this.isCloud) {
      const store = loadDemoStore();
      return Object.values(store.attendance)
        .filter((a) => a.date === dateKey)
        .sort((a, b) => String(b.timestampIso).localeCompare(String(a.timestampIso)));
    }

    const q = query(collection(this.db, 'attendance'), where('date', '==', dateKey));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => d.data())
      .sort((a, b) => String(b.timestampIso || '').localeCompare(String(a.timestampIso || '')));
  }

  async getAttendanceByMonth(monthKey = getCurrentMonthKey()) {
    if (!this.isCloud) {
      const store = loadDemoStore();
      return Object.values(store.attendance).filter((a) => a.month === monthKey);
    }

    const q = query(collection(this.db, 'attendance'), where('month', '==', monthKey));
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data());
  }

  async getMonthlyAttendanceSummary(monthKey = getCurrentMonthKey(), totalClassDaysOverride = null) {
    const [students, logs] = await Promise.all([
      this.getStudents(),
      this.getAttendanceByMonth(monthKey),
    ]);

    const activeStudents = students.filter(
      (s) => String(s.status || 'Active').toLowerCase() !== 'inactive'
    );
    const uniqueDates = new Set(logs.map((l) => l.date));
    const computedClassDays = uniqueDates.size;
    const totalClassDays =
      totalClassDaysOverride && Number(totalClassDaysOverride) > 0
        ? Number(totalClassDaysOverride)
        : computedClassDays;

    const countByStudent = {};
    for (const l of logs) {
      countByStudent[l.studentId] = (countByStudent[l.studentId] || 0) + 1;
    }

    return {
      monthKey,
      computedClassDays,
      totalClassDays,
      rows: activeStudents.map((s) => {
        const presentDays = countByStudent[s.studentId] || 0;
        const absentDays = Math.max(0, totalClassDays - presentDays);
        const percentage =
          totalClassDays > 0 ? Math.round((presentDays / totalClassDays) * 100) : 0;
        return {
          studentId: s.studentId,
          studentName: s.name,
          guardianName: s.guardianName,
          guardianPhone: s.guardianPhone,
          classGroupLabel: s.classGroupLabel,
          presentDays,
          totalClassDays,
          absentDays,
          percentage,
        };
      }),
    };
  }

  // ---------- MONTHLY FEES, PARTIAL PAYMENTS & RECEIPTS ----------

  async getFeeLedger(student, monthKey = getCurrentMonthKey()) {
    const ledgerId = `${student.studentId}_${monthKey}`;
    const defaultFee = Number(
      student.monthlyFee || getMonthlyFee(student.classCode, student.groupCode)
    );

    if (!this.isCloud) {
      const store = loadDemoStore();
      if (store.fee_ledgers[ledgerId]) return store.fee_ledgers[ledgerId];
      return {
        ledgerId,
        studentId: student.studentId,
        studentName: student.name,
        classCode: student.classCode,
        groupCode: student.groupCode,
        monthKey,
        monthlyFee: defaultFee,
        paidAmount: 0,
        dueAmount: defaultFee,
        status: 'unpaid',
      };
    }

    const snap = await getDoc(doc(this.db, 'fee_ledgers', ledgerId));
    if (snap.exists()) return snap.data();

    return {
      ledgerId,
      studentId: student.studentId,
      studentName: student.name,
      classCode: student.classCode,
      groupCode: student.groupCode,
      monthKey,
      monthlyFee: defaultFee,
      paidAmount: 0,
      dueAmount: defaultFee,
      status: 'unpaid',
    };
  }

  async getAllLedgersForMonth(monthKey = getCurrentMonthKey()) {
    const students = await this.getStudents();
    let existingMap = {};

    if (!this.isCloud) {
      const store = loadDemoStore();
      for (const l of Object.values(store.fee_ledgers)) {
        if (l.monthKey === monthKey) existingMap[l.studentId] = l;
      }
    } else {
      const q = query(collection(this.db, 'fee_ledgers'), where('monthKey', '==', monthKey));
      const snap = await getDocs(q);
      for (const d of snap.docs) {
        const data = d.data();
        existingMap[data.studentId] = data;
      }
    }

    return students
      .filter((s) => String(s.status || 'Active').toLowerCase() !== 'inactive')
      .map((s) => {
        const existing = existingMap[s.studentId];
        if (existing) return { ...existing, student: s };
        const fee = Number(s.monthlyFee || getMonthlyFee(s.classCode, s.groupCode));
        return {
          ledgerId: `${s.studentId}_${monthKey}`,
          studentId: s.studentId,
          studentName: s.name,
          classCode: s.classCode,
          groupCode: s.groupCode,
          monthKey,
          monthlyFee: fee,
          paidAmount: 0,
          dueAmount: fee,
          status: 'unpaid',
          student: s,
        };
      });
  }

  async collectFeePayment({
    student,
    monthKey = getCurrentMonthKey(),
    payNow,
    paymentMethod = 'Cash',
    note = '',
    collectedBy = 'admin',
  }) {
    const ledgerId = `${student.studentId}_${monthKey}`;
    const monthlyFee = Number(
      student.monthlyFee || getMonthlyFee(student.classCode, student.groupCode)
    );
    const ymCompact = monthKey.replace('-', '');
    const now = new Date();

    if (!this.isCloud) {
      const store = loadDemoStore();
      const existingLedger = store.fee_ledgers[ledgerId] || {
        ledgerId,
        studentId: student.studentId,
        studentName: student.name,
        classCode: student.classCode,
        groupCode: student.groupCode,
        monthKey,
        monthlyFee,
        paidAmount: 0,
        dueAmount: monthlyFee,
        status: 'unpaid',
      };

      const calc = applyPaymentToLedger({
        monthlyFee: existingLedger.monthlyFee,
        previousPaid: existingLedger.paidAmount,
        payNow,
      });

      const nextReceiptSeq = (store.counters.receipts[ymCompact] || 0) + 1;
      store.counters.receipts[ymCompact] = nextReceiptSeq;
      const receiptNo = `RCP-${ymCompact}-${String(nextReceiptSeq).padStart(4, '0')}`;

      const updatedLedger = {
        ...existingLedger,
        paidAmount: calc.paidAmount,
        dueAmount: calc.dueAmount,
        status: calc.status,
        lastReceiptNo: receiptNo,
        updatedAtIso: now.toISOString(),
      };

      const paymentRecord = {
        receiptNo,
        studentId: student.studentId,
        studentName: student.name,
        guardianName: student.guardianName,
        guardianPhone: student.guardianPhone,
        classCode: student.classCode,
        groupCode: student.groupCode,
        classGroupLabel: student.classGroupLabel,
        monthKey,
        monthlyFee: calc.monthlyFee,
        previousPaid: calc.previousPaid,
        paidNow: calc.paidNow,
        totalPaidAfter: calc.paidAmount,
        dueAmount: calc.dueAmount,
        ledgerStatus: calc.status,
        paymentMethod,
        note,
        collectedBy,
        paidDate: getTodayDateKey(now),
        paidAtIso: now.toISOString(),
        driveFileId: '',
        driveFileUrl: '',
      };

      store.fee_ledgers[ledgerId] = updatedLedger;
      store.payments[receiptNo] = paymentRecord;
      saveDemoStore(store);
      return { ledger: updatedLedger, payment: paymentRecord };
    }

    const ledgerRef = doc(this.db, 'fee_ledgers', ledgerId);
    const counterRef = doc(this.db, 'counters', `receipts_${ymCompact}`);

    return runTransaction(this.db, async (tx) => {
      const [ledgerSnap, counterSnap] = await Promise.all([
        tx.get(ledgerRef),
        tx.get(counterRef),
      ]);

      const existingLedger = ledgerSnap.exists()
        ? ledgerSnap.data()
        : {
            ledgerId,
            studentId: student.studentId,
            studentName: student.name,
            classCode: student.classCode,
            groupCode: student.groupCode,
            monthKey,
            monthlyFee,
            paidAmount: 0,
            dueAmount: monthlyFee,
            status: 'unpaid',
          };

      const calc = applyPaymentToLedger({
        monthlyFee: existingLedger.monthlyFee,
        previousPaid: existingLedger.paidAmount,
        payNow,
      });

      const nextSeq = (counterSnap.exists() ? Number(counterSnap.data().seq || 0) : 0) + 1;
      const receiptNo = `RCP-${ymCompact}-${String(nextSeq).padStart(4, '0')}`;

      const updatedLedger = {
        ...existingLedger,
        paidAmount: calc.paidAmount,
        dueAmount: calc.dueAmount,
        status: calc.status,
        lastReceiptNo: receiptNo,
        updatedAtIso: now.toISOString(),
        updatedAt: serverTimestamp(),
      };

      const paymentRecord = {
        receiptNo,
        studentId: student.studentId,
        studentName: student.name,
        guardianName: student.guardianName,
        guardianPhone: student.guardianPhone,
        classCode: student.classCode,
        groupCode: student.groupCode,
        classGroupLabel: student.classGroupLabel,
        monthKey,
        monthlyFee: calc.monthlyFee,
        previousPaid: calc.previousPaid,
        paidNow: calc.paidNow,
        totalPaidAfter: calc.paidAmount,
        dueAmount: calc.dueAmount,
        ledgerStatus: calc.status,
        paymentMethod,
        note,
        collectedBy,
        paidDate: getTodayDateKey(now),
        paidAtIso: now.toISOString(),
        driveFileId: '',
        driveFileUrl: '',
        createdAt: serverTimestamp(),
      };

      tx.set(counterRef, { seq: nextSeq, updatedAt: serverTimestamp() }, { merge: true });
      tx.set(ledgerRef, updatedLedger, { merge: true });
      tx.set(doc(this.db, 'payments', receiptNo), paymentRecord);

      return { ledger: updatedLedger, payment: paymentRecord };
    });
  }

  async updatePaymentDriveInfo(receiptNo, { driveFileId = '', driveFileUrl = '' }) {
    if (!this.isCloud) {
      const store = loadDemoStore();
      if (store.payments[receiptNo]) {
        store.payments[receiptNo].driveFileId = driveFileId;
        store.payments[receiptNo].driveFileUrl = driveFileUrl;
        saveDemoStore(store);
      }
      return;
    }

    await updateDoc(doc(this.db, 'payments', receiptNo), {
      driveFileId,
      driveFileUrl,
      driveUpdatedAt: serverTimestamp(),
    });
  }

  async getPayments(limitCount = 50) {
    if (!this.isCloud) {
      const store = loadDemoStore();
      return Object.values(store.payments)
        .sort((a, b) => String(b.paidAtIso).localeCompare(String(a.paidAtIso)))
        .slice(0, limitCount);
    }

    const q = query(collection(this.db, 'payments'), orderBy('paidAtIso', 'desc'));
    const snap = await getDocs(q);
    return snap.docs.slice(0, limitCount).map((d) => d.data());
  }

  // ---------- SMS LOGS ----------

  async logSms(entry) {
    const id = `SMS_${Date.now()}_${randomToken(4)}`;
    const record = {
      id,
      ...entry,
      createdAtIso: new Date().toISOString(),
    };

    if (!this.isCloud) {
      const store = loadDemoStore();
      store.sms_logs[id] = record;
      saveDemoStore(store);
      return record;
    }

    await setDoc(doc(this.db, 'sms_logs', id), {
      ...record,
      createdAt: serverTimestamp(),
    });
    return record;
  }

  async getSmsLogs(limitCount = 30) {
    if (!this.isCloud) {
      const store = loadDemoStore();
      return Object.values(store.sms_logs)
        .sort((a, b) => String(b.createdAtIso).localeCompare(String(a.createdAtIso)))
        .slice(0, limitCount);
    }

    const q = query(collection(this.db, 'sms_logs'), orderBy('createdAtIso', 'desc'));
    const snap = await getDocs(q);
    return snap.docs.slice(0, limitCount).map((d) => d.data());
  }

  async getDashboardStats(monthKey = getCurrentMonthKey(), dateKey = getTodayDateKey()) {
    const [students, todayAttendance, ledgers, payments] = await Promise.all([
      this.getStudents(),
      this.getAttendanceByDate(dateKey),
      this.getAllLedgersForMonth(monthKey),
      this.getPayments(200),
    ]);

    const activeStudents = students.filter(
      (s) => String(s.status || 'Active').toLowerCase() !== 'inactive'
    ).length;
    const todayPresent = todayAttendance.length;
    const monthExpected = ledgers.reduce((sum, l) => sum + Number(l.monthlyFee || 0), 0);
    const monthCollected = ledgers.reduce((sum, l) => sum + Number(l.paidAmount || 0), 0);
    const monthDue = ledgers.reduce((sum, l) => sum + Number(l.dueAmount || 0), 0);

    return {
      activeStudents,
      todayPresent,
      monthExpected,
      monthCollected,
      monthDue,
      recentPaymentsCount: payments.length,
    };
  }
}
