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
  buildAnnualPaymentSummary,
  resolveStudentSession,
  resolveExamSession,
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
    exam_columns: {},
    exam_marks: {},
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
    const session = String(input.session || year).trim();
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
        session,
        batchName: session,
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
        session,
        batchName: session,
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
      for (const k of Object.keys(store.exam_marks || {})) {
        if (store.exam_marks[k].studentId === id) {
          delete store.exam_marks[k];
        }
      }
      saveDemoStore(store);
      return true;
    }

    const [ledgerSnap, attSnap, marksSnap] = await Promise.all([
      getDocs(query(collection(this.db, 'fee_ledgers'), where('studentId', '==', id))),
      getDocs(query(collection(this.db, 'attendance'), where('studentId', '==', id))),
      getDocs(query(collection(this.db, 'exam_marks'), where('studentId', '==', id))),
    ]);

    const refsToDelete = [
      doc(this.db, 'students', id),
      ...ledgerSnap.docs.map((d) => d.ref),
      ...attSnap.docs.map((d) => d.ref),
      ...marksSnap.docs.map((d) => d.ref),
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

  async updateStudentStatus(studentId, nextStatus) {
    const id = String(studentId || '').trim();
    const status = String(nextStatus || '').toLowerCase() === 'inactive' ? 'Inactive' : 'Active';
    if (!id) throw new Error('সঠিক শিক্ষার্থী আইডি পাওয়া যায়নি।');

    if (!this.isCloud) {
      const store = loadDemoStore();
      if (!store.students[id]) throw new Error('শিক্ষার্থী পাওয়া যায়নি।');
      store.students[id].status = status;
      store.students[id].updatedAtIso = new Date().toISOString();
      saveDemoStore(store);
      return store.students[id];
    }

    await updateDoc(doc(this.db, 'students', id), {
      status,
      updatedAtIso: new Date().toISOString(),
      updatedAt: serverTimestamp(),
    });
    return { studentId: id, status };
  }

  /**
   * Synchronize Firestore/DemoStore students with Google Sheet `Students` tab:
   * - Adds any student admitted directly via Google Sheets (`AdmissionForm.html`)
   * - Updates Status (Active/Inactive), class/group, phone, etc.
   * - Deletes students removed from Google Sheet when `deleteMissing` is true
   */
  async syncStudentsFromSheet(sheetStudents, { deleteMissing = true } = {}) {
    if (!Array.isArray(sheetStudents)) return { added: 0, updated: 0, deleted: 0 };

    const existingList = await this.getStudents();
    const existingMap = new Map(existingList.map((s) => [String(s.studentId).trim(), s]));
    const sheetIds = new Set();

    let added = 0;
    let updated = 0;
    let deleted = 0;

    const normalizedRows = [];
    for (const raw of sheetStudents) {
      const studentId = String(raw.studentId || '').trim();
      if (!studentId) continue;
      sheetIds.add(studentId);

      const classCode = normalizeClassValue(raw.classCode || '৬ষ্ঠ');
      const groupCode = normalizeGroupForClass(classCode, raw.groupCode || 'সাধারণ');
      let monthlyFee = Number(raw.monthlyFee || 0);
      if (!monthlyFee) {
        try {
          monthlyFee = getMonthlyFee(classCode, groupCode);
        } catch {
          monthlyFee = 0;
        }
      }
      const normalizedPhone = normalizeBdPhone(raw.guardianPhone) || String(raw.guardianPhone || '').trim();
      const guardianPhoneLocal = normalizedPhone.startsWith('880')
        ? normalizedPhone.slice(2)
        : normalizedPhone;
      const status = String(raw.status || 'Active').toLowerCase() === 'inactive' ? 'Inactive' : 'Active';

      const prev = existingMap.get(studentId);
      const resolvedSession = resolveStudentSession({
        session: raw.session || (prev && prev.session) || '',
        admissionDate: raw.admissionDate || (prev && prev.admissionDate) || '',
        studentId,
      });
      const merged = {
        studentId,
        qrToken: (prev && prev.qrToken) || studentId,
        name: String(raw.name || (prev && prev.name) || studentId).trim(),
        guardianName: String(raw.guardianName || (prev && prev.guardianName) || '').trim(),
        guardianPhone: normalizedPhone,
        guardianPhoneLocal,
        classCode,
        groupCode,
        classGroupLabel: formatClassGroupBn(classCode, groupCode),
        monthlyFee,
        session: resolvedSession,
        batchName: (prev && prev.batchName) || resolvedSession,
        rollNo: (prev && prev.rollNo) || '',
        admissionDate: String(raw.admissionDate || (prev && prev.admissionDate) || getTodayDateKey()),
        admissionFee: Number((prev && prev.admissionFee) || 0),
        notes: String(raw.notes ?? (prev && prev.notes) ?? '').trim(),
        status,
        createdBy: (prev && prev.createdBy) || 'google-sheet',
        createdAtIso: (prev && prev.createdAtIso) || new Date().toISOString(),
        updatedAtIso: new Date().toISOString(),
      };

      if (!prev) {
        added++;
        normalizedRows.push({ type: 'add', data: merged });
      } else if (
        prev.name !== merged.name ||
        prev.status !== merged.status ||
        prev.classCode !== merged.classCode ||
        prev.groupCode !== merged.groupCode ||
        Number(prev.monthlyFee) !== Number(merged.monthlyFee) ||
        prev.guardianPhone !== merged.guardianPhone
      ) {
        updated++;
        normalizedRows.push({ type: 'update', data: merged });
      }
    }

    const toDeleteIds = deleteMissing
      ? existingList.map((s) => s.studentId).filter((id) => !sheetIds.has(id))
      : [];

    if (!this.isCloud) {
      const store = loadDemoStore();
      for (const op of normalizedRows) {
        store.students[op.data.studentId] = op.data;
      }
      for (const id of toDeleteIds) {
        delete store.students[id];
        for (const k of Object.keys(store.fee_ledgers)) {
          if (store.fee_ledgers[k].studentId === id) delete store.fee_ledgers[k];
        }
        for (const k of Object.keys(store.attendance)) {
          if (store.attendance[k].studentId === id) delete store.attendance[k];
        }
        deleted++;
      }
      saveDemoStore(store);
      return { added, updated, deleted };
    }

    for (let i = 0; i < normalizedRows.length; i += 400) {
      const batch = writeBatch(this.db);
      for (const op of normalizedRows.slice(i, i + 400)) {
        batch.set(
          doc(this.db, 'students', op.data.studentId),
          { ...op.data, updatedAt: serverTimestamp() },
          { merge: true }
        );
      }
      await batch.commit();
    }

    for (const id of toDeleteIds) {
      await this.deleteStudent(id);
      deleted++;
    }

    return { added, updated, deleted };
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
      const prev = store.attendance[attendanceId];
      if (prev) {
        const prevStatus = String(prev.status || 'P').toUpperCase();
        if (prevStatus === 'P' || prevStatus === 'PRESENT') {
          return { duplicate: true, record: prev };
        }
        store.attendance[attendanceId] = record;
        saveDemoStore(store);
        return { duplicate: false, updatedFrom: prevStatus, record };
      }
      store.attendance[attendanceId] = record;
      saveDemoStore(store);
      return { duplicate: false, record };
    }

    const attRef = doc(this.db, 'attendance', attendanceId);
    const existing = await getDoc(attRef);
    if (existing.exists()) {
      const prev = existing.data();
      const prevStatus = String(prev.status || 'P').toUpperCase();
      if (prevStatus === 'P' || prevStatus === 'PRESENT') {
        return { duplicate: true, record: prev };
      }
      await setDoc(attRef, {
        ...record,
        timestamp: serverTimestamp(),
      });
      return { duplicate: false, updatedFrom: prevStatus, record };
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
      const st = String(l.status || 'P').toUpperCase();
      if (st === 'P' || st === 'PRESENT') {
        countByStudent[l.studentId] = (countByStudent[l.studentId] || 0) + 1;
      }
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
    payNow = 0,
    discountNow = 0,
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
        discountAmount: 0,
        dueAmount: monthlyFee,
        status: 'unpaid',
      };

      const calc = applyPaymentToLedger({
        monthlyFee: existingLedger.monthlyFee,
        previousPaid: existingLedger.paidAmount || 0,
        previousDiscount: existingLedger.discountAmount || 0,
        discountNow,
        payNow,
      });

      const nextReceiptSeq = (store.counters.receipts[ymCompact] || 0) + 1;
      store.counters.receipts[ymCompact] = nextReceiptSeq;
      const receiptNo = `RCP-${ymCompact}-${String(nextReceiptSeq).padStart(4, '0')}`;

      const updatedLedger = {
        ...existingLedger,
        paidAmount: calc.paidAmount,
        discountAmount: calc.discountAmount,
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
        previousDiscount: calc.previousDiscount,
        discountNow: calc.discountNow,
        totalDiscountAfter: calc.discountAmount,
        paidNow: calc.paidNow,
        totalPaidAfter: calc.paidAmount,
        dueAmount: calc.dueAmount,
        ledgerStatus: calc.status,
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
            discountAmount: 0,
            dueAmount: monthlyFee,
            status: 'unpaid',
          };

      const calc = applyPaymentToLedger({
        monthlyFee: existingLedger.monthlyFee,
        previousPaid: existingLedger.paidAmount || 0,
        previousDiscount: existingLedger.discountAmount || 0,
        discountNow,
        payNow,
      });

      const nextSeq = (counterSnap.exists() ? Number(counterSnap.data().seq || 0) : 0) + 1;
      const receiptNo = `RCP-${ymCompact}-${String(nextSeq).padStart(4, '0')}`;

      const updatedLedger = {
        ...existingLedger,
        paidAmount: calc.paidAmount,
        discountAmount: calc.discountAmount,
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
        previousDiscount: calc.previousDiscount,
        discountNow: calc.discountNow,
        totalDiscountAfter: calc.discountAmount,
        paidNow: calc.paidNow,
        totalPaidAfter: calc.paidAmount,
        dueAmount: calc.dueAmount,
        ledgerStatus: calc.status,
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

  async getStudentAnnualPaymentReport(student, year = new Date().getFullYear()) {
    const sid = String(student.studentId || '').trim();
    const targetYear = String(year);
    let ledgers = [];
    let payments = [];

    if (!this.isCloud) {
      const store = loadDemoStore();
      ledgers = Object.values(store.fee_ledgers).filter(
        (l) => l.studentId === sid && String(l.monthKey || '').startsWith(`${targetYear}-`)
      );
      payments = Object.values(store.payments).filter(
        (p) => p.studentId === sid && String(p.monthKey || '').startsWith(`${targetYear}-`)
      );
    } else {
      const [ledgerSnap, paySnap] = await Promise.all([
        getDocs(query(collection(this.db, 'fee_ledgers'), where('studentId', '==', sid))),
        getDocs(query(collection(this.db, 'payments'), where('studentId', '==', sid))),
      ]);
      ledgers = ledgerSnap.docs
        .map((d) => d.data())
        .filter((l) => String(l.monthKey || '').startsWith(`${targetYear}-`));
      payments = paySnap.docs
        .map((d) => d.data())
        .filter((p) => String(p.monthKey || '').startsWith(`${targetYear}-`));
    }

    return buildAnnualPaymentSummary({
      student,
      year: targetYear,
      ledgers,
      payments,
      currentMonthKey: getCurrentMonthKey(),
    });
  }

  /**
   * Direct edit/reset of a student's monthly fee ledger (e.g. if marked paid by mistake).
   */
  async updateFeeLedger({ student, monthKey, monthlyFee, discountAmount = 0, paidAmount }) {
    const fee = Number(monthlyFee);
    const disc = Number(discountAmount);
    const paid = Number(paidAmount);
    if (!Number.isFinite(fee) || fee < 0) {
      throw new Error('মাসিক বেতন ০ বা তার বেশি হতে হবে।');
    }
    if (!Number.isFinite(disc) || disc < 0) {
      throw new Error('ডিসকাউন্ট ০ বা তার বেশি হতে হবে।');
    }
    if (!Number.isFinite(paid) || paid < 0) {
      throw new Error('পরিশোধিত টাকা ০ বা তার বেশি হতে হবে।');
    }
    if (paid + disc > fee) {
      throw new Error(`পরিশোধিত (${paid} ৳) + ডিসকাউন্ট (${disc} ৳) মাসিক বেতনের (${fee} ৳) চেয়ে বেশি হতে পারবে না।`);
    }

    const due = Math.max(0, fee - disc - paid);
    const status = due === 0 && fee > 0 ? 'paid' : (paid > 0 || disc > 0) ? 'partial' : fee === 0 ? 'paid' : 'unpaid';
    const ledgerId = `${student.studentId}_${monthKey}`;
    const updatedLedger = {
      ledgerId,
      studentId: student.studentId,
      studentName: student.name,
      classCode: student.classCode,
      groupCode: student.groupCode,
      monthKey,
      monthlyFee: fee,
      discountAmount: disc,
      paidAmount: paid,
      dueAmount: due,
      status,
      updatedAtIso: new Date().toISOString(),
    };

    if (!this.isCloud) {
      const store = loadDemoStore();
      store.fee_ledgers[ledgerId] = updatedLedger;
      saveDemoStore(store);
      return updatedLedger;
    }

    await setDoc(
      doc(this.db, 'fee_ledgers', ledgerId),
      { ...updatedLedger, updatedAt: serverTimestamp() },
      { merge: true }
    );
    return updatedLedger;
  }

  /**
   * Void/delete a payment receipt and subtract its paidNow from the monthly fee ledger.
   */
  async deletePaymentAndRevertLedger(receiptNo) {
    const rcp = String(receiptNo || '').trim();
    if (!rcp) throw new Error('সঠিক রিসিট নম্বর পাওয়া যায়নি।');

    if (!this.isCloud) {
      const store = loadDemoStore();
      const payment = store.payments[rcp];
      if (!payment) throw new Error('রিসিটটি পাওয়া যায়নি।');

      const ledgerId = `${payment.studentId}_${payment.monthKey}`;
      const existingLedger = store.fee_ledgers[ledgerId];
      let updatedLedger = null;
      if (existingLedger) {
        const nextPaid = Math.max(0, Number(existingLedger.paidAmount || 0) - Number(payment.paidNow || 0));
        const nextDiscount = Math.max(0, Number(existingLedger.discountAmount || 0) - Number(payment.discountNow || 0));
        const fee = Number(existingLedger.monthlyFee || payment.monthlyFee || 0);
        const nextDue = Math.max(0, fee - nextDiscount - nextPaid);
        updatedLedger = {
          ...existingLedger,
          paidAmount: nextPaid,
          discountAmount: nextDiscount,
          dueAmount: nextDue,
          status: nextDue === 0 ? 'paid' : (nextPaid > 0 || nextDiscount > 0) ? 'partial' : 'unpaid',
          updatedAtIso: new Date().toISOString(),
        };
        store.fee_ledgers[ledgerId] = updatedLedger;
      }
      delete store.payments[rcp];
      saveDemoStore(store);
      return { payment, updatedLedger };
    }

    const payRef = doc(this.db, 'payments', rcp);
    return runTransaction(this.db, async (tx) => {
      const paySnap = await tx.get(payRef);
      if (!paySnap.exists()) throw new Error('রিসিটটি পাওয়া যায়নি।');
      const payment = paySnap.data();

      const ledgerId = `${payment.studentId}_${payment.monthKey}`;
      const ledgerRef = doc(this.db, 'fee_ledgers', ledgerId);
      const ledgerSnap = await tx.get(ledgerRef);

      let updatedLedger = null;
      if (ledgerSnap.exists()) {
        const cur = ledgerSnap.data();
        const nextPaid = Math.max(0, Number(cur.paidAmount || 0) - Number(payment.paidNow || 0));
        const nextDiscount = Math.max(0, Number(cur.discountAmount || 0) - Number(payment.discountNow || 0));
        const fee = Number(cur.monthlyFee || payment.monthlyFee || 0);
        const nextDue = Math.max(0, fee - nextDiscount - nextPaid);
        updatedLedger = {
          ...cur,
          paidAmount: nextPaid,
          discountAmount: nextDiscount,
          dueAmount: nextDue,
          status: nextDue === 0 ? 'paid' : (nextPaid > 0 || nextDiscount > 0) ? 'partial' : 'unpaid',
          updatedAtIso: new Date().toISOString(),
          updatedAt: serverTimestamp(),
        };
        tx.set(ledgerRef, updatedLedger, { merge: true });
      }

      tx.delete(payRef);
      return { payment, updatedLedger };
    });
  }

  /**
   * Bulk import attendance records (P / A / L) pulled from Google Sheets (MMM-yyyy).
   */
  async importAttendanceRecordsFromSheet(records, studentsList = []) {
    if (!Array.isArray(records) || !records.length) {
      return { total: 0, imported: 0, updated: 0 };
    }

    const studentMap = new Map(studentsList.map((s) => [s.studentId, s]));
    let imported = 0;
    let updated = 0;

    if (!this.isCloud) {
      const store = loadDemoStore();
      for (const r of records) {
        const attendanceId = `${r.date}_${r.studentId}`;
        const existing = store.attendance[attendanceId];
        const st = studentMap.get(r.studentId);
        const status = String(r.status || 'P').toUpperCase();

        if (existing) {
          if (String(existing.status || '').toUpperCase() !== status) {
            store.attendance[attendanceId] = { ...existing, status };
            updated++;
          }
          continue;
        }

        store.attendance[attendanceId] = {
          attendanceId,
          studentId: r.studentId,
          studentName: (st && st.name) || r.studentName || r.studentId,
          guardianPhone: (st && st.guardianPhone) || '',
          classCode: (st && st.classCode) || r.classCode || '',
          groupCode: (st && st.groupCode) || 'সাধারণ',
          classGroupLabel: (st && st.classGroupLabel) || r.classCode || '',
          date: r.date,
          day: Number(String(r.date).split('-')[2] || 1),
          month: r.month || String(r.date).slice(0, 7),
          timeFormatted: 'Sheet সিঙ্ক',
          timestampIso: `${r.date}T12:00:00.000Z`,
          status,
          markedBy: 'google-sheet',
        };
        imported++;
      }
      saveDemoStore(store);
      return { total: records.length, imported, updated };
    }

    // Load existing month docs in one query per distinct month to minimize reads/writes
    const distinctMonths = [...new Set(records.map((r) => r.month || String(r.date).slice(0, 7)))];
    const existingMap = new Map();
    for (const m of distinctMonths) {
      const snap = await getDocs(query(collection(this.db, 'attendance'), where('month', '==', m)));
      snap.docs.forEach((d) => existingMap.set(d.id, d.data()));
    }

    const ops = [];
    for (const r of records) {
      const attendanceId = `${r.date}_${r.studentId}`;
      const existing = existingMap.get(attendanceId);
      const status = String(r.status || 'P').toUpperCase();
      const st = studentMap.get(r.studentId);

      if (existing) {
        if (String(existing.status || '').toUpperCase() !== status) {
          ops.push({
            ref: doc(this.db, 'attendance', attendanceId),
            data: { status, syncedAt: serverTimestamp() },
            merge: true,
          });
          updated++;
        }
        continue;
      }

      ops.push({
        ref: doc(this.db, 'attendance', attendanceId),
        data: {
          attendanceId,
          studentId: r.studentId,
          studentName: (st && st.name) || r.studentName || r.studentId,
          guardianPhone: (st && st.guardianPhone) || '',
          classCode: (st && st.classCode) || r.classCode || '',
          groupCode: (st && st.groupCode) || 'সাধারণ',
          classGroupLabel: (st && st.classGroupLabel) || r.classCode || '',
          date: r.date,
          day: Number(String(r.date).split('-')[2] || 1),
          month: r.month || String(r.date).slice(0, 7),
          timeFormatted: 'Sheet সিঙ্ক',
          timestampIso: `${r.date}T12:00:00.000Z`,
          status,
          markedBy: 'google-sheet',
          timestamp: serverTimestamp(),
        },
        merge: false,
      });
      imported++;
    }

    for (let i = 0; i < ops.length; i += 450) {
      const batch = writeBatch(this.db);
      for (const op of ops.slice(i, i + 450)) {
        if (op.merge) batch.set(op.ref, op.data, { merge: true });
        else batch.set(op.ref, op.data);
      }
      await batch.commit();
    }

    return { total: records.length, imported, updated };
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
    const todayPresent = todayAttendance.filter((a) => {
      const st = String(a.status || 'P').toUpperCase();
      return st === 'P' || st === 'PRESENT';
    }).length;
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

  // ---------- CUSTOM FEE MATRIX SETTINGS ----------

  async getFeeMatrixSettings() {
    if (!this.isCloud) {
      const store = loadDemoStore();
      return (store.settings && store.settings.fee_matrix) || null;
    }
    try {
      const snap = await getDoc(doc(this.db, 'settings', 'fee_matrix'));
      return snap.exists() ? (snap.data().matrix || null) : null;
    } catch {
      return null;
    }
  }

  async saveFeeMatrixSettings(matrix) {
    if (!this.isCloud) {
      const store = loadDemoStore();
      if (!store.settings) store.settings = {};
      store.settings.fee_matrix = matrix;
      saveDemoStore(store);
      return matrix;
    }
    await setDoc(
      doc(this.db, 'settings', 'fee_matrix'),
      {
        matrix,
        updatedAtIso: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
    return matrix;
  }

  // ---------- EXCEL-STYLE EXAM MATRIX ----------

  async getAllAttendanceRecords() {
    if (!this.isCloud) {
      const store = loadDemoStore();
      return Object.values(store.attendance);
    }
    const snap = await getDocs(collection(this.db, 'attendance'));
    return snap.docs.map((d) => d.data());
  }

  async getExamColumns(classCode, groupCode, session = '') {
    const cls = normalizeClassValue(classCode);
    const grp = normalizeGroupForClass(cls, groupCode);
    const classKey = `${cls}_${grp}`;
    const targetSession = String(session || '').trim();

    let list = [];
    if (!this.isCloud) {
      const store = loadDemoStore();
      list = Object.values(store.exam_columns || {}).filter((e) => e.classKey === classKey);
    } else {
      const q = query(collection(this.db, 'exam_columns'), where('classKey', '==', classKey));
      const snap = await getDocs(q);
      list = snap.docs.map((d) => d.data());
    }

    if (targetSession && targetSession !== 'all') {
      list = list.filter((e) => resolveExamSession(e) === targetSession);
    }

    return list.sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));
  }

  async createExamColumn({ classCode, groupCode, session, subject, date, fullMarks }) {
    const cls = normalizeClassValue(classCode);
    const grp = normalizeGroupForClass(cls, groupCode);
    const classKey = `${cls}_${grp}`;
    const sub = String(subject || '').trim();
    const dt = String(date || '').trim();
    const full = Number(fullMarks);
    const resolvedSession = resolveExamSession({ session, date: dt });

    if (!sub) throw new Error('বিষয়ের নাম লিখুন।');
    if (!dt) throw new Error('পরীক্ষার তারিখ নির্বাচন করুন।');
    if (!Number.isFinite(full) || full <= 0) throw new Error('পূর্ণমান ০-এর বেশি হতে হবে।');

    const examId = `EX_${Date.now()}_${randomToken(4)}`;
    const record = {
      examId,
      classKey,
      classCode: cls,
      groupCode: grp,
      session: resolvedSession,
      subject: sub,
      date: dt,
      fullMarks: full,
      createdAtIso: new Date().toISOString(),
    };

    if (!this.isCloud) {
      const store = loadDemoStore();
      if (!store.exam_columns) store.exam_columns = {};
      store.exam_columns[examId] = record;
      saveDemoStore(store);
      return record;
    }

    await setDoc(doc(this.db, 'exam_columns', examId), {
      ...record,
      createdAt: serverTimestamp(),
    });
    return record;
  }

  async updateExamColumn({ examId, subject, date, fullMarks }) {
    const id = String(examId || '').trim();
    const sub = String(subject || '').trim();
    const dt = String(date || '').trim();
    const full = Number(fullMarks);

    if (!id) throw new Error('পরীক্ষা আইডি পাওয়া যায়নি।');
    if (!sub) throw new Error('বিষয়ের নাম লিখুন।');
    if (!dt) throw new Error('পরীক্ষার তারিখ নির্বাচন করুন।');
    if (!Number.isFinite(full) || full <= 0) throw new Error('পূর্ণমান ০-এর বেশি হতে হবে।');

    if (!this.isCloud) {
      const store = loadDemoStore();
      if (!store.exam_columns || !store.exam_columns[id]) {
        throw new Error('পরীক্ষাটি পাওয়া যায়নি।');
      }
      store.exam_columns[id] = {
        ...store.exam_columns[id],
        subject: sub,
        date: dt,
        fullMarks: full,
        updatedAtIso: new Date().toISOString(),
      };
      saveDemoStore(store);
      return store.exam_columns[id];
    }

    await updateDoc(doc(this.db, 'exam_columns', id), {
      subject: sub,
      date: dt,
      fullMarks: full,
      updatedAtIso: new Date().toISOString(),
      updatedAt: serverTimestamp(),
    });
    return { examId: id, subject: sub, date: dt, fullMarks: full };
  }

  async deleteExamColumn(examId) {
    const id = String(examId || '').trim();
    if (!id) return;

    if (!this.isCloud) {
      const store = loadDemoStore();
      if (store.exam_columns) delete store.exam_columns[id];
      for (const k of Object.keys(store.exam_marks || {})) {
        if (store.exam_marks[k].examId === id) delete store.exam_marks[k];
      }
      saveDemoStore(store);
      return;
    }

    const marksSnap = await getDocs(
      query(collection(this.db, 'exam_marks'), where('examId', '==', id))
    );
    const refs = [doc(this.db, 'exam_columns', id), ...marksSnap.docs.map((d) => d.ref)];
    for (let i = 0; i < refs.length; i += 450) {
      const batch = writeBatch(this.db);
      for (const r of refs.slice(i, i + 450)) batch.delete(r);
      await batch.commit();
    }
  }

  async getExamMarksForClass(classCode, groupCode) {
    const cls = normalizeClassValue(classCode);
    const grp = normalizeGroupForClass(cls, groupCode);
    const classKey = `${cls}_${grp}`;
    const byStudent = {};

    let docsList = [];
    if (!this.isCloud) {
      const store = loadDemoStore();
      docsList = Object.values(store.exam_marks || {}).filter((m) => m.classKey === classKey);
    } else {
      const q = query(collection(this.db, 'exam_marks'), where('classKey', '==', classKey));
      const snap = await getDocs(q);
      docsList = snap.docs.map((d) => d.data());
    }

    for (const m of docsList) {
      if (!byStudent[m.studentId]) byStudent[m.studentId] = {};
      byStudent[m.studentId][m.examId] = m.mark;
    }
    return byStudent;
  }

  async saveExamMarkCell({ examId, studentId, classCode, groupCode, mark }) {
    const cls = normalizeClassValue(classCode);
    const grp = normalizeGroupForClass(cls, groupCode);
    const classKey = `${cls}_${grp}`;
    const docId = `${examId}_${studentId}`;
    const isCleared = mark === '' || mark === undefined || mark === null;

    if (!this.isCloud) {
      const store = loadDemoStore();
      if (!store.exam_marks) store.exam_marks = {};
      if (isCleared) {
        delete store.exam_marks[docId];
      } else {
        store.exam_marks[docId] = {
          docId,
          examId,
          studentId,
          classKey,
          mark: Number(mark),
          updatedAtIso: new Date().toISOString(),
        };
      }
      saveDemoStore(store);
      return;
    }

    const ref = doc(this.db, 'exam_marks', docId);
    if (isCleared) {
      await deleteDoc(ref);
    } else {
      await setDoc(
        ref,
        {
          docId,
          examId,
          studentId,
          classKey,
          mark: Number(mark),
          updatedAtIso: new Date().toISOString(),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    }
  }

  async batchSaveExamMarks(entries) {
    if (!Array.isArray(entries) || !entries.length) return;

    if (!this.isCloud) {
      const store = loadDemoStore();
      if (!store.exam_marks) store.exam_marks = {};
      for (const e of entries) {
        const cls = normalizeClassValue(e.classCode);
        const grp = normalizeGroupForClass(cls, e.groupCode);
        const classKey = `${cls}_${grp}`;
        const docId = `${e.examId}_${e.studentId}`;
        store.exam_marks[docId] = {
          docId,
          examId: e.examId,
          studentId: e.studentId,
          classKey,
          mark: Number(e.mark),
          updatedAtIso: new Date().toISOString(),
        };
      }
      saveDemoStore(store);
      return;
    }

    for (let i = 0; i < entries.length; i += 450) {
      const batch = writeBatch(this.db);
      for (const e of entries.slice(i, i + 450)) {
        const cls = normalizeClassValue(e.classCode);
        const grp = normalizeGroupForClass(cls, e.groupCode);
        const classKey = `${cls}_${grp}`;
        const docId = `${e.examId}_${e.studentId}`;
        batch.set(
          doc(this.db, 'exam_marks', docId),
          {
            docId,
            examId: e.examId,
            studentId: e.studentId,
            classKey,
            mark: Number(e.mark),
            updatedAtIso: new Date().toISOString(),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      }
      await batch.commit();
    }
  }
}
