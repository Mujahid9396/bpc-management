/**
 * Main Application Controller (GitHub Pages compatible ES Module).
 */

import {
  classRequiresGroup,
  getMonthlyFee,
  getFlatFeeItems,
  setFeeMatrix,
  normalizeGroupForClass,
  normalizeClassValue,
  formatClassGroupBn,
  resolveStudentSession,
  getCurrentMonthKey,
  getTodayDateKey,
  formatMonthBn,
} from './fees.js';

import {
  formatShortExamDate,
  normalizeIsoDate,
  computeClassExamMatrix,
  buildClassExamExcelHtml,
} from './exams.js';

import {
  getRuntimeConfig,
  saveRuntimeConfig,
  initFirebaseServices,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
} from './firebase-config.js';

import { CoachingDatabase } from './db.js';
import {
  testGasConnection,
  sendAdmissionSmsViaGas,
  sendPaymentSmsViaGas,
  sendMonthlyAttendanceSmsViaGas,
  syncStudentToSheet,
  deleteStudentFromSheet,
  updateStudentStatusInSheet,
  pullStudentsFromSheet,
  syncAttendanceToSheet,
  pullAttendanceFromSheet,
  pullMonthAttendanceFromSheet,
  syncPaymentToSheet,
  deletePaymentFromSheet,
  updateLedgerInSheet,
  syncExamMatrixToSheet,
  syncFeeRatesToSheet,
  uploadReceiptPdfToDrive,
} from './gas-client.js';

import { renderStudentIdCard, downloadIdCardPng, playBeep, QrAttendanceScanner } from './qr-attendance.js';
import { generateReceiptPdf, generateAnnualStatementPdf } from './pdf-receipt.js';

let dbService = new CoachingDatabase(null);
let firebaseCtx = { mode: 'demo', auth: null, db: null };
let currentUserEmail = 'demo-admin';
let cachedStudents = [];
let currentIdCardStudent = null;
let lastGeneratedReceipt = null;
let scanner = null;
let initialSheetMonthSynced = false;

// ---------- TOAST HELPER ----------

function showToast(message, type = 'info') {
  const box = document.getElementById('toast-box');
  if (!box) return;
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  box.appendChild(el);
  setTimeout(() => el.remove(), 4500);
}

// ---------- TAB NAVIGATION ----------

function setupTabs() {
  const buttons = document.querySelectorAll('.tab-btn');
  buttons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      buttons.forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(`tab-${target}`)?.classList.add('active');
    });
  });
}

// ---------- AUTH & BOOTSTRAP ----------

async function bootApp() {
  const cfg = getRuntimeConfig();
  document.getElementById('header-coaching-name').textContent = cfg.coachingNameBn;

  firebaseCtx = initFirebaseServices();
  const modePill = document.getElementById('connection-mode-pill');
  const authGate = document.getElementById('auth-gate-section');
  const mainShell = document.getElementById('main-app-shell');
  const userPill = document.getElementById('auth-user-pill');
  const logoutBtn = document.getElementById('btn-logout');

  if (firebaseCtx.mode === 'demo') {
    modePill.textContent = 'মোড: ডেমো (LocalStorage)';
    dbService = new CoachingDatabase(null);
    currentUserEmail = 'demo-admin';
    authGate.classList.add('hidden');
    mainShell.classList.remove('hidden');
    await refreshAllViews();
    return;
  }

  modePill.textContent = 'মোড: Firebase Cloud';
  onAuthStateChanged(firebaseCtx.auth, async (user) => {
    if (!user) {
      authGate.classList.remove('hidden');
      mainShell.classList.add('hidden');
      userPill.classList.add('hidden');
      logoutBtn.classList.add('hidden');
      return;
    }

    currentUserEmail = user.email || user.uid;
    userPill.textContent = currentUserEmail;
    userPill.classList.remove('hidden');
    logoutBtn.classList.remove('hidden');
    authGate.classList.add('hidden');
    mainShell.classList.remove('hidden');
    dbService = new CoachingDatabase(firebaseCtx.db);
    await refreshAllViews();
  });
}

function setupAuthHandlers() {
  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('login-email').value.trim();
    const password = document.getElementById('login-password').value;
    try {
      await signInWithEmailAndPassword(firebaseCtx.auth, email, password);
      showToast('লগইন সফল হয়েছে!', 'success');
    } catch (err) {
      showToast(`লগইন ব্যর্থ: ${err.message}`, 'error');
    }
  });

  document.getElementById('btn-switch-demo').addEventListener('click', () => {
    saveRuntimeConfig({ demoMode: true });
    location.reload();
  });

  document.getElementById('btn-logout').addEventListener('click', async () => {
    if (firebaseCtx.auth) {
      await signOut(firebaseCtx.auth);
    }
  });
}

// ---------- ADMISSION & STUDENTS ----------

function syncAdmissionFeePreview() {
  const cls = document.getElementById('adm-class').value;
  const grpSelect = document.getElementById('adm-group');
  const needsGroup = classRequiresGroup(cls);

  if (!needsGroup) {
    grpSelect.value = 'সাধারণ';
    grpSelect.disabled = true;
  } else {
    if (grpSelect.value === 'সাধারণ') grpSelect.value = 'বিজ্ঞান';
    grpSelect.disabled = false;
  }

  const normalizedGroup = normalizeGroupForClass(cls, grpSelect.value);
  const fee = getMonthlyFee(cls, normalizedGroup);
  document.getElementById('adm-monthly-fee').value = `${fee} ৳`;
}

function showIdCard(student) {
  currentIdCardStudent = student;
  const host = document.getElementById('latest-id-card-host');
  renderStudentIdCard(host, student);
  document.getElementById('id-card-actions').classList.remove('hidden');
}

function setupAdmissionHandlers() {
  const defaultSession = String(new Date().getFullYear());
  document.getElementById('adm-date').value = getTodayDateKey();
  const admSessionEl = document.getElementById('adm-session');
  if (admSessionEl && [...admSessionEl.options].some((o) => o.value === defaultSession)) {
    admSessionEl.value = defaultSession;
  }
  document.getElementById('adm-class').addEventListener('change', syncAdmissionFeePreview);
  document.getElementById('adm-group').addEventListener('change', syncAdmissionFeePreview);
  syncAdmissionFeePreview();

  document.getElementById('admission-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const sendSms = document.getElementById('adm-send-sms').checked;
    const chosenSession = document.getElementById('adm-session').value;

    try {
      const student = await dbService.createStudent(
        {
          name: document.getElementById('adm-name').value,
          guardianName: document.getElementById('adm-guardian').value,
          guardianPhone: document.getElementById('adm-phone').value,
          classCode: document.getElementById('adm-class').value,
          groupCode: document.getElementById('adm-group').value,
          session: chosenSession,
          admissionDate: document.getElementById('adm-date').value,
          admissionFee: document.getElementById('adm-fee').value,
          notes: document.getElementById('adm-notes').value,
        },
        currentUserEmail
      );

      showToast(`ভর্তি সম্পন্ন: ${student.name} (${student.studentId})`, 'success');
      try {
        showIdCard(student);
      } catch (qrErr) {
        showToast(`QR কার্ড প্রদর্শনে ত্রুটি: ${qrErr.message}`, 'warning');
      }
      e.target.reset();
      document.getElementById('adm-date').value = getTodayDateKey();
      document.getElementById('adm-session').value = chosenSession;
      document.getElementById('adm-send-sms').checked = true;
      syncAdmissionFeePreview();

      // Sync student to Google Sheet before global refresh so Sheet auto-sync stays consistent
      try {
        const sheetRes = await syncStudentToSheet(student);
        if (sheetRes && !sheetRes.ok && !sheetRes.skipped) {
          showToast(`Sheets সিঙ্ক সতর্কতা: ${sheetRes.message || 'অজানা'}`, 'warning');
        }
      } catch (err) {
        showToast(`Sheets সিঙ্ক সতর্কতা: ${err.message}`, 'warning');
      }

      if (sendSms) {
        try {
          const smsRes = await sendAdmissionSmsViaGas(student);
          await dbService.logSms({
            type: 'admission',
            studentId: student.studentId,
            phone: student.guardianPhone,
            status: smsRes.ok ? 'sent' : smsRes.skipped ? 'skipped' : 'failed',
            message: smsRes.smsText || `ভর্তি কনফার্মেশন (${student.studentId})`,
            response: smsRes.message || '',
          });
          if (smsRes.ok) {
            showToast('অভিভাবককে ভর্তির কনফার্মেশন SMS পাঠানো হয়েছে!', 'success');
          } else if (smsRes.skipped) {
            showToast('GAS URL না থাকায় SMS পাঠানো স্কিপ হয়েছে।', 'warning');
          } else {
            showToast(`SMS ত্রুটি: ${smsRes.message || 'অজানা'}`, 'warning');
          }
        } catch (smsErr) {
          showToast(`SMS পাঠাতে সমস্যা: ${smsErr.message}`, 'warning');
        }
      }

      await refreshAllViews();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btn-download-id-card').addEventListener('click', async () => {
    if (!currentIdCardStudent) return;
    try {
      const cardEl = document.getElementById('printable-id-card');
      await downloadIdCardPng(cardEl, currentIdCardStudent.studentId);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btn-print-id-card').addEventListener('click', () => {
    const cardEl = document.getElementById('printable-id-card');
    if (!cardEl) return;
    const win = window.open('', '_blank', 'width=480,height=360');
    win.document.write(`
      <html><head><title>Student ID Card</title>
      <link rel="stylesheet" href="./css/styles.css" /></head>
      <body style="padding:20px;background:#fff;">${cardEl.outerHTML}
      <script>window.onload=function(){window.print();}</script></body></html>
    `);
    win.document.close();
  });

  document.getElementById('student-search-input').addEventListener('input', renderStudentsTable);
  document.getElementById('student-status-filter').addEventListener('change', renderStudentsTable);
  document.getElementById('btn-sync-students-sheet').addEventListener('click', async () => {
    await syncStudentsFromGoogleSheet({ deleteMissing: true, silent: false });
  });
}

async function syncStudentsFromGoogleSheet({ deleteMissing = true, silent = false } = {}) {
  try {
    const res = await pullStudentsFromSheet();
    if (!res || !res.ok) {
      if (!silent && res && !res.skipped) {
        showToast((res && res.message) || 'Google Sheet থেকে শিক্ষার্থী আনা যায়নি।', 'warning');
      }
      return;
    }

    const sheetStudents = res.students || [];
    const summary = await dbService.syncStudentsFromSheet(sheetStudents, {
      deleteMissing: Boolean(deleteMissing && res.sheetExists),
    });

    if (summary.added > 0 || summary.updated > 0 || summary.deleted > 0) {
      await refreshAllViews({ skipInitialSync: true });
    }
    if (!silent) {
      showToast(
        `Sheet সিঙ্ক সম্পন্ন: নতুন ${summary.added} জন, আপডেট ${summary.updated} জন, মুছে ফেলা ${summary.deleted} জন।`,
        'success'
      );
    }
  } catch (err) {
    if (!silent) showToast(`শিক্ষার্থী সিঙ্ক ত্রুটি: ${err.message}`, 'error');
  }
}

function renderStudentsTable() {
  const tbody = document.getElementById('students-tbody');
  const q = (document.getElementById('student-search-input').value || '').trim().toLowerCase();
  const statusFilter = document.getElementById('student-status-filter').value || 'Active';

  const filtered = cachedStudents.filter((s) => {
    const stStatus = String(s.status || 'Active').toLowerCase() === 'inactive' ? 'Inactive' : 'Active';
    if (statusFilter !== 'all' && stStatus !== statusFilter) return false;
    if (!q) return true;
    return (
      String(s.studentId).toLowerCase().includes(q) ||
      String(s.name).toLowerCase().includes(q) ||
      String(s.guardianPhone).toLowerCase().includes(q) ||
      String(s.classGroupLabel).toLowerCase().includes(q)
    );
  });

  if (!filtered.length) {
    tbody.innerHTML = '<tr><td colspan="7">কোনো শিক্ষার্থী পাওয়া যায়নি।</td></tr>';
    return;
  }

  tbody.innerHTML = filtered
    .map((s) => {
      const displayPhone = String(s.guardianPhoneLocal || s.guardianPhone || '')
        .replace(/^880/, '0')
        .replace(/^00/, '0');
      const isInactive = String(s.status || 'Active').toLowerCase() === 'inactive';
      const statusBadge = isInactive
        ? '<span class="badge badge-unpaid">Inactive</span>'
        : '<span class="badge badge-paid">Active</span>';
      const toggleLabel = isInactive ? 'Active করুন' : 'Inactive করুন';
      const nextStatus = isInactive ? 'Active' : 'Inactive';
      return `
      <tr>
        <td><strong>${escapeHtml(s.studentId)}</strong></td>
        <td>${escapeHtml(s.name)}</td>
        <td>${escapeHtml(s.classGroupLabel)}<br><small style="color:var(--muted);">সেশন: ${escapeHtml(resolveStudentSession(s))}</small></td>
        <td>${escapeHtml(s.guardianName)}<br><small>${escapeHtml(displayPhone)}</small></td>
        <td><strong>${Number(s.monthlyFee)} ৳</strong></td>
        <td>${statusBadge}</td>
        <td style="white-space:nowrap;">
          <button class="btn btn-outline btn-sm" data-action="qr" data-id="${escapeHtml(s.studentId)}">QR কার্ড</button>
          <button class="btn btn-primary btn-sm" data-action="pay" data-id="${escapeHtml(s.studentId)}">বেতন</button>
          <button class="btn btn-outline btn-sm" data-action="annual-report" data-id="${escapeHtml(s.studentId)}">রিপোর্ট PDF</button>
          <button class="btn btn-outline btn-sm" data-action="toggle-status" data-next="${nextStatus}" data-id="${escapeHtml(s.studentId)}">${toggleLabel}</button>
          <button class="btn btn-danger btn-sm" data-action="delete" data-id="${escapeHtml(s.studentId)}">মুছুন</button>
        </td>
      </tr>`;
    })
    .join('');

  tbody.querySelectorAll('button[data-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const st = cachedStudents.find((x) => x.studentId === btn.dataset.id);
      if (!st) return;
      if (btn.dataset.action === 'qr') {
        showIdCard(st);
        document.getElementById('latest-id-card-host').scrollIntoView({ behavior: 'smooth' });
      } else if (btn.dataset.action === 'pay') {
        document.querySelector('.tab-btn[data-tab="fees"]').click();
        document.getElementById('fee-student-select').value = st.studentId;
        refreshFeeStudentSummary();
      } else if (btn.dataset.action === 'annual-report') {
        const curYear = new Date().getFullYear();
        await openStudentAnnualReport(st, curYear, { autoDownload: true });
      } else if (btn.dataset.action === 'toggle-status') {
        const nextStatus = btn.dataset.next;
        try {
          await dbService.updateStudentStatus(st.studentId, nextStatus);
          showToast(
            `${st.name} (${st.studentId}) এখন ${nextStatus} করা হয়েছে।`,
            'success'
          );
          updateStudentStatusInSheet(st.studentId, nextStatus).catch(() => {});
          await refreshAllViews({ skipInitialSync: true });
        } catch (err) {
          showToast(`স্ট্যাটাস পরিবর্তনে ত্রুটি: ${err.message}`, 'error');
        }
      } else if (btn.dataset.action === 'delete') {
        const confirmed = window.confirm(
          `${st.name} (${st.studentId}) শিক্ষার্থীকে স্থায়ীভাবে মুছে ফেলতে চান?\n(তাঁর মাসিক বেতন লেজার ও হাজিরা রেকর্ডও মুছে যাবে। চিরতরে না মুছে Inactive করতে চাইলে বাতিল করে "Inactive করুন" চাপুন।)`
        );
        if (!confirmed) return;
        try {
          await dbService.deleteStudent(st.studentId);
          if (currentIdCardStudent && currentIdCardStudent.studentId === st.studentId) {
            currentIdCardStudent = null;
            document.getElementById('latest-id-card-host').innerHTML =
              '<p style="color:var(--muted);">ভর্তি ফরম সাবমিট করলে অথবা তালিকা থেকে "QR কার্ড" ক্লিক করলে এখানে আইডি কার্ড দেখা যাবে।</p>';
            document.getElementById('id-card-actions').classList.add('hidden');
          }
          showToast(`শিক্ষার্থী মুছে ফেলা হয়েছে: ${st.name} (${st.studentId})`, 'success');
          deleteStudentFromSheet(st.studentId).catch(() => {});
          await refreshAllViews({ skipInitialSync: true });
        } catch (err) {
          showToast(`ডিলিট করতে ত্রুটি: ${err.message}`, 'error');
        }
      }
    });
  });
}

// ---------- QR ATTENDANCE ----------

async function handleAttendanceInput(rawCode) {
  const banner = document.getElementById('scan-feedback-banner');
  banner.classList.remove('hidden');

  try {
    const student = await dbService.findStudentByScanOrId(rawCode);
    if (!student) {
      playBeep(false);
      banner.style.background = 'var(--danger-bg)';
      banner.style.color = 'var(--danger)';
      banner.textContent = `অজানা QR/আইডি: ${rawCode}`;
      return;
    }

    const res = await dbService.recordAttendance(student, currentUserEmail);
    if (res.duplicate) {
      playBeep(false);
      banner.style.background = 'var(--warning-bg)';
      banner.style.color = 'var(--warning)';
      banner.textContent = `${student.name} (${student.studentId})-এর আজকের উপস্থিতি (P) ইতোমধ্যে (${res.record.timeFormatted}) রেকর্ড করা আছে।`;
    } else {
      playBeep(true);
      banner.style.background = 'var(--success-bg)';
      banner.style.color = 'var(--success)';
      banner.textContent = res.updatedFrom
        ? `হাজিরা আপডেট সফল (${res.updatedFrom} → P): ${student.name} (${student.studentId}) — সময়: ${res.record.timeFormatted}`
        : `উপস্থিতি রেকর্ড সফল: ${student.name} (${student.studentId}) — সময়: ${res.record.timeFormatted}`;

      syncAttendanceToSheet(res.record)
        .then((syncRes) => {
          if (syncRes && !syncRes.ok && !syncRes.skipped) {
            showToast(`Sheets সিঙ্ক ব্যর্থ: ${syncRes.message || 'অজানা'}`, 'warning');
          }
        })
        .catch((err) =>
          showToast(`Attendance Sheets সিঙ্ক সতর্কতা: ${err.message}`, 'warning')
        );
    }

    await refreshAttendanceTable();
    await refreshDashboard();
  } catch (err) {
    playBeep(false);
    banner.style.background = 'var(--danger-bg)';
    banner.style.color = 'var(--danger)';
    banner.textContent = `ত্রুটি: ${err.message}`;
  }
}

function setupAttendanceHandlers() {
  const dateInput = document.getElementById('attendance-date-filter');
  dateInput.value = getTodayDateKey();
  dateInput.addEventListener('change', refreshAttendanceTable);

  scanner = new QrAttendanceScanner('qr-reader', handleAttendanceInput);
  const startBtn = document.getElementById('btn-start-scanner');
  const stopBtn = document.getElementById('btn-stop-scanner');

  startBtn.addEventListener('click', async () => {
    try {
      await scanner.start();
      startBtn.classList.add('hidden');
      stopBtn.classList.remove('hidden');
      showToast('QR স্ক্যানার চালু হয়েছে।', 'info');
    } catch (err) {
      showToast(`ক্যামেরা চালু করা যায়নি: ${err.message}`, 'error');
    }
  });

  stopBtn.addEventListener('click', async () => {
    await scanner.stop();
    stopBtn.classList.add('hidden');
    startBtn.classList.remove('hidden');
  });

  document.getElementById('manual-attendance-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('manual-student-id');
    const val = input.value.trim();
    if (!val) return;
    await handleAttendanceInput(val);
    input.value = '';
  });

  document.getElementById('btn-pull-month-sheet-attendance').addEventListener('click', async () => {
    const dateKey = document.getElementById('attendance-date-filter').value || getTodayDateKey();
    const monthKey = dateKey.slice(0, 7) || getCurrentMonthKey();
    await syncMonthAttendanceFromGoogleSheet(monthKey, { silent: false });
  });

  document.getElementById('btn-pull-sheet-attendance').addEventListener('click', async () => {
    const dateKey = document.getElementById('attendance-date-filter').value || getTodayDateKey();
    try {
      const res = await pullAttendanceFromSheet(dateKey);
      if (!res.ok) {
        showToast(res.message || 'Sheet থেকে হাজিরা আনা যায়নি।', 'warning');
        return;
      }
      const list = res.presentStudents || [];
      const records = list.map((item) => ({
        studentId: item.studentId,
        studentName: item.studentName,
        classCode: item.classCode,
        date: dateKey,
        month: dateKey.slice(0, 7),
        status: item.status || 'P',
      }));
      const summary = await dbService.importAttendanceRecordsFromSheet(records, cachedStudents);

      await refreshAttendanceTable();
      await refreshMonthlySummaryView();
      await refreshDashboard();
      showToast(
        `Sheet থেকে ${list.length}টি উপস্থিতির মধ্যে ${summary.imported}টি নতুন ও ${summary.updated}টি আপডেট সিঙ্ক হয়েছে!`,
        'success'
      );
    } catch (err) {
      showToast(`সিঙ্ক ত্রুটি: ${err.message}`, 'error');
    }
  });
}

async function syncMonthAttendanceFromGoogleSheet(monthKey = getCurrentMonthKey(), { silent = false } = {}) {
  try {
    const res = await pullMonthAttendanceFromSheet(monthKey);
    if (!res.ok) {
      if (!silent) showToast(res.message || 'Sheet থেকে মাসের হাজিরা আনা যায়নি।', 'warning');
      return;
    }
    const sheetRecords = res.records || [];
    const summary = await dbService.importAttendanceRecordsFromSheet(sheetRecords, cachedStudents);

    // 2-way sync: push any website-only attendance records for this month that aren't in Sheet yet
    const sheetKeys = new Set(sheetRecords.map((r) => `${r.date}_${r.studentId}`));
    const webMonthRecords = await dbService.getAttendanceByMonth(monthKey);
    let pushed = 0;
    for (const w of webMonthRecords) {
      const k = `${w.date}_${w.studentId}`;
      if (!sheetKeys.has(k)) {
        try {
          const pushRes = await syncAttendanceToSheet(w);
          if (pushRes && pushRes.ok && !pushRes.skipped) pushed++;
        } catch {
          // ignore individual push errors
        }
      }
    }

    await Promise.all([
      refreshAttendanceTable(),
      refreshMonthlySummaryView(),
      refreshDashboard(),
    ]);
    if (!silent) {
      showToast(
        `${res.tabName || monthKey} ২-ওয়ে সিঙ্ক সম্পন্ন: Sheet→ওয়েব নতুন ${summary.imported}টি (আপডেট ${summary.updated}টি), ওয়েব→Sheet ${pushed}টি।`,
        'success'
      );
    }
  } catch (err) {
    if (!silent) showToast(`মাসিক হাজিরা সিঙ্ক ত্রুটি: ${err.message}`, 'error');
  }
}

async function refreshAttendanceTable() {
  const dateKey = document.getElementById('attendance-date-filter').value || getTodayDateKey();
  const rows = await dbService.getAttendanceByDate(dateKey);
  const tbody = document.getElementById('attendance-tbody');

  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="5">এই তারিখে কোনো হাজিরা নেই।</td></tr>';
    return;
  }

  tbody.innerHTML = rows
    .map((r) => {
      const st = String(r.status || 'P').toUpperCase();
      const badgeClass =
        st === 'A' ? 'badge-unpaid' : st === 'L' ? 'badge-partial' : 'badge-paid';
      const badgeLabel =
        st === 'A' ? 'অনুপস্থিত (A)' : st === 'L' ? 'ছুটি (L)' : 'উপস্থিত (P)';
      return `
      <tr>
        <td><strong>${escapeHtml(r.studentId)}</strong></td>
        <td>${escapeHtml(r.studentName)}</td>
        <td>${escapeHtml(r.classGroupLabel)}</td>
        <td><span class="badge ${badgeClass}">${badgeLabel}</span></td>
        <td>${escapeHtml(r.timeFormatted)}</td>
      </tr>`;
    })
    .join('');
}

// ---------- FEES, PARTIAL PAYMENT & AUTO PDF RECEIPT ----------

async function refreshFeeStudentSummary() {
  const studentId = document.getElementById('fee-student-select').value;
  const monthKey = document.getElementById('fee-month-input').value || getCurrentMonthKey();
  const student = cachedStudents.find((s) => s.studentId === studentId);
  const dueEl = document.getElementById('fee-current-due-display');
  const discountInput = document.getElementById('fee-discount');
  const payInput = document.getElementById('fee-pay-now');

  if (!student) {
    document.getElementById('fee-monthly-display').value = '0 ৳';
    document.getElementById('fee-prev-paid-display').value = '0 ৳';
    dueEl.value = '0 ৳';
    dueEl.dataset.due = '0';
    discountInput.value = '0';
    discountInput.max = '0';
    payInput.max = '0';
    payInput.value = '';
    return;
  }

  const ledger = await dbService.getFeeLedger(student, monthKey);
  const prevDisc = Number(ledger.discountAmount || 0);
  document.getElementById('fee-monthly-display').value = `${ledger.monthlyFee} ৳`;
  document.getElementById('fee-prev-paid-display').value =
    prevDisc > 0
      ? `${ledger.paidAmount} ৳ (ছাড়: ${prevDisc} ৳)`
      : `${ledger.paidAmount} ৳`;
  dueEl.value = `${ledger.dueAmount} ৳`;
  dueEl.dataset.due = String(ledger.dueAmount);
  discountInput.value = '0';
  discountInput.max = String(ledger.dueAmount);
  payInput.max = String(ledger.dueAmount);
  payInput.value = ledger.dueAmount > 0 ? String(ledger.dueAmount) : '';
}

async function renderReceiptPreviewAndBackup(payment, { autoDownload = true, uploadDrive = true } = {}) {
  lastGeneratedReceipt = payment;
  const host = document.getElementById('receipt-preview-host');
  const actions = document.getElementById('receipt-actions');
  const driveLink = document.getElementById('btn-open-drive-receipt');

  actions.classList.remove('hidden');
  if (payment.driveFileUrl) {
    driveLink.href = payment.driveFileUrl;
    driveLink.classList.remove('hidden');
  } else {
    driveLink.classList.add('hidden');
  }

  const { fileName, pdfBase64 } = await generateReceiptPdf(payment, host, { autoDownload });

  if (uploadDrive && pdfBase64) {
    try {
      const res = await uploadReceiptPdfToDrive({
        receiptNo: payment.receiptNo,
        monthKey: payment.monthKey,
        studentId: payment.studentId,
        studentName: payment.studentName,
        pdfBase64,
        fileName,
      });

      if (res.ok && res.fileUrl) {
        await dbService.updatePaymentDriveInfo(payment.receiptNo, {
          driveFileId: res.fileId || '',
          driveFileUrl: res.fileUrl,
        });
        payment.driveFileUrl = res.fileUrl;
        driveLink.href = res.fileUrl;
        driveLink.classList.remove('hidden');
        showToast('PDF রিসিট Google Drive-এ ব্যাকআপ হয়েছে!', 'success');
      }
    } catch (err) {
      showToast(`Google Drive ব্যাকআপ সতর্কতা: ${err.message}`, 'warning');
    }
  }
}

function setupFeeHandlers() {
  const curMonth = getCurrentMonthKey();
  document.getElementById('fee-month-input').value = curMonth;
  document.getElementById('ledger-month-filter').value = curMonth;

  document.getElementById('fee-student-select').addEventListener('change', refreshFeeStudentSummary);
  document.getElementById('fee-month-input').addEventListener('change', refreshFeeStudentSummary);
  document.getElementById('ledger-month-filter').addEventListener('change', refreshLedgersTable);

  document.getElementById('fee-discount').addEventListener('input', () => {
    const dueEl = document.getElementById('fee-current-due-display');
    const currentDue = Math.max(0, Number(dueEl.dataset.due || 0));
    const discountInput = document.getElementById('fee-discount');
    const payInput = document.getElementById('fee-pay-now');
    let discountVal = Number(discountInput.value || 0);
    if (isNaN(discountVal) || discountVal < 0) discountVal = 0;
    const maxPayable = Math.max(0, currentDue - discountVal);
    payInput.max = String(maxPayable);
    payInput.value = String(maxPayable);
  });

  document.getElementById('fee-payment-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const studentId = document.getElementById('fee-student-select').value;
    const student = cachedStudents.find((s) => s.studentId === studentId);
    if (!student) {
      showToast('অনুগ্রহ করে একজন শিক্ষার্থী নির্বাচন করুন।', 'error');
      return;
    }

    const monthKey = document.getElementById('fee-month-input').value || curMonth;
    const discountNow = Number(document.getElementById('fee-discount').value || 0);
    const payNow = Number(document.getElementById('fee-pay-now').value || 0);
    const note = document.getElementById('fee-note').value.trim();
    const sendSms = document.getElementById('fee-send-sms').checked;

    try {
      const { payment } = await dbService.collectFeePayment({
        student,
        monthKey,
        payNow,
        discountNow,
        note,
        collectedBy: currentUserEmail,
      });

      showToast(`বেতন জমা ও রিসিট তৈরি সফল: ${payment.receiptNo}`, 'success');
      document.getElementById('fee-note').value = '';
      document.getElementById('fee-discount').value = '0';

      await renderReceiptPreviewAndBackup(payment, {
        autoDownload: true,
        uploadDrive: true,
      });

      syncPaymentToSheet(payment).catch((err) =>
        showToast(`Payment Sheets সিঙ্ক সতর্কতা: ${err.message}`, 'warning')
      );

      if (sendSms) {
        try {
          const smsRes = await sendPaymentSmsViaGas(payment);
          await dbService.logSms({
            type: 'payment',
            studentId: payment.studentId,
            phone: payment.guardianPhone,
            status: smsRes.ok ? 'sent' : smsRes.skipped ? 'skipped' : 'failed',
            message: smsRes.smsText || `বেতন রিসিট ${payment.receiptNo}`,
            response: smsRes.message || '',
          });
        } catch (smsErr) {
          showToast(`Payment SMS সতর্কতা: ${smsErr.message}`, 'warning');
        }
      }

      await refreshAllViews();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btn-redownload-receipt').addEventListener('click', async () => {
    if (!lastGeneratedReceipt) return;
    await renderReceiptPreviewAndBackup(lastGeneratedReceipt, {
      autoDownload: true,
      uploadDrive: false,
    });
  });

  // Annual Payment History Report handlers
  const reportYearEl = document.getElementById('report-year-input');
  reportYearEl.value = String(new Date().getFullYear());

  document.getElementById('btn-annual-pdf-download').addEventListener('click', async () => {
    const sid = document.getElementById('report-student-select').value;
    const yr = Number(reportYearEl.value) || new Date().getFullYear();
    const st = cachedStudents.find((s) => s.studentId === sid);
    if (!st) {
      showToast('অনুগ্রহ করে একজন শিক্ষার্থী নির্বাচন করুন।', 'error');
      return;
    }
    await openStudentAnnualReport(st, yr, { autoDownload: true });
  });

  document.getElementById('btn-annual-pdf-preview').addEventListener('click', async () => {
    const sid = document.getElementById('report-student-select').value;
    const yr = Number(reportYearEl.value) || new Date().getFullYear();
    const st = cachedStudents.find((s) => s.studentId === sid);
    if (!st) {
      showToast('অনুগ্রহ করে একজন শিক্ষার্থী নির্বাচন করুন।', 'error');
      return;
    }
    await openStudentAnnualReport(st, yr, { autoDownload: false });
  });

  document.getElementById('btn-close-annual-modal').addEventListener('click', () => {
    document.getElementById('annual-report-modal').classList.remove('open');
  });

  document.getElementById('modal-report-year').addEventListener('change', async (e) => {
    const modal = document.getElementById('annual-report-modal');
    const sid = modal.dataset.studentId;
    const st = cachedStudents.find((s) => s.studentId === sid);
    if (st) {
      await openStudentAnnualReport(st, Number(e.target.value) || new Date().getFullYear(), {
        autoDownload: false,
      });
    }
  });

  document.getElementById('btn-modal-download-annual-pdf').addEventListener('click', async () => {
    const modal = document.getElementById('annual-report-modal');
    const sid = modal.dataset.studentId;
    const yr = Number(document.getElementById('modal-report-year').value) || new Date().getFullYear();
    const st = cachedStudents.find((s) => s.studentId === sid);
    if (st) {
      await openStudentAnnualReport(st, yr, { autoDownload: true });
    }
  });

  // Ledger Edit Modal handlers
  const updateEditPreview = () => {
    const fee = Number(document.getElementById('edit-ledger-monthly-fee').value || 0);
    const disc = Number(document.getElementById('edit-ledger-discount-amount').value || 0);
    const paid = Number(document.getElementById('edit-ledger-paid-amount').value || 0);
    const due = Math.max(0, fee - disc - paid);
    const status =
      paid + disc > fee
        ? 'ভুল (ডিসকাউন্ট + পরিশোধ বেতনের চেয়ে বেশি)'
        : due === 0 && fee > 0
        ? 'পরিশোধিত'
        : paid > 0 || disc > 0
        ? 'আংশিক'
        : 'বকেয়া';
    document.getElementById('edit-ledger-preview').value = `বকেয়া: ${due} ৳ (${status})`;
  };

  document.getElementById('edit-ledger-monthly-fee').addEventListener('input', updateEditPreview);
  document.getElementById('edit-ledger-discount-amount').addEventListener('input', updateEditPreview);
  document.getElementById('edit-ledger-paid-amount').addEventListener('input', updateEditPreview);

  document.getElementById('btn-close-ledger-modal').addEventListener('click', () => {
    document.getElementById('ledger-edit-modal').classList.remove('open');
  });

  document.getElementById('ledger-edit-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const studentId = document.getElementById('edit-ledger-student-id').value;
    const monthKey = document.getElementById('edit-ledger-month-key').value;
    const monthlyFee = Number(document.getElementById('edit-ledger-monthly-fee').value);
    const discountAmount = Number(document.getElementById('edit-ledger-discount-amount').value || 0);
    const paidAmount = Number(document.getElementById('edit-ledger-paid-amount').value);
    const student = cachedStudents.find((s) => s.studentId === studentId);
    if (!student) return;

    try {
      const updated = await dbService.updateFeeLedger({
        student,
        monthKey,
        monthlyFee,
        discountAmount,
        paidAmount,
      });
      document.getElementById('ledger-edit-modal').classList.remove('open');
      showToast(`লেজার আপডেট হয়েছে: ${student.name} (বকেয়া: ${updated.dueAmount} ৳)`, 'success');
      updateLedgerInSheet(updated, student).catch(() => {});
      await refreshAllViews();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

function openLedgerEditModal(ledger) {
  const mFee = Number(ledger.monthlyFee || 0);
  const disc = Number(ledger.discountAmount || 0);
  const paid = Number(ledger.paidAmount || 0);
  document.getElementById('edit-ledger-student-id').value = ledger.studentId;
  document.getElementById('edit-ledger-month-key').value = ledger.monthKey;
  document.getElementById('edit-ledger-student-label').value =
    `${ledger.studentName} (${ledger.studentId}) — ${formatMonthBn(ledger.monthKey)}`;
  document.getElementById('edit-ledger-monthly-fee').value = mFee;
  document.getElementById('edit-ledger-discount-amount').value = disc;
  document.getElementById('edit-ledger-paid-amount').value = paid;
  const due = Math.max(0, mFee - disc - paid);
  const status =
    due === 0 && mFee > 0
      ? 'পরিশোধিত'
      : paid > 0 || disc > 0
      ? 'আংশিক'
      : 'বকেয়া';
  document.getElementById('edit-ledger-preview').value = `বকেয়া: ${due} ৳ (${status})`;
  document.getElementById('ledger-edit-modal').classList.add('open');
}

async function openStudentAnnualReport(student, year, { autoDownload = true } = {}) {
  const modal = document.getElementById('annual-report-modal');
  const host = document.getElementById('annual-report-host');
  const yrInput = document.getElementById('modal-report-year');
  modal.dataset.studentId = student.studentId;
  yrInput.value = String(year);
  modal.classList.add('open');

  try {
    host.innerHTML = '<p style="color:var(--muted);">রিপোর্ট তৈরি হচ্ছে...</p>';
    const report = await dbService.getStudentAnnualPaymentReport(student, year);
    const res = await generateAnnualStatementPdf(report, host, { autoDownload });
    if (autoDownload && res && res.fileName) {
      showToast(`বার্ষিক পেমেন্ট PDF ডাউনলোড হয়েছে: ${res.fileName}`, 'success');
    }
  } catch (err) {
    showToast(`রিপোর্ট তৈরি ত্রুটি: ${err.message}`, 'error');
  }
}

async function refreshLedgersTable() {
  const monthKey = document.getElementById('ledger-month-filter').value || getCurrentMonthKey();
  const ledgers = await dbService.getAllLedgersForMonth(monthKey);
  const tbody = document.getElementById('ledger-tbody');

  if (!ledgers.length) {
    tbody.innerHTML = '<tr><td colspan="8">কোনো লেজার পাওয়া যায়নি।</td></tr>';
    return;
  }

  tbody.innerHTML = ledgers
    .map((l) => {
      const badgeClass =
        l.status === 'paid'
          ? 'badge-paid'
          : l.status === 'partial'
          ? 'badge-partial'
          : 'badge-unpaid';
      const badgeText =
        l.status === 'paid' ? 'পরিশোধিত' : l.status === 'partial' ? 'আংশিক' : 'বকেয়া';
      return `
      <tr>
        <td><strong>${escapeHtml(l.studentId)}</strong></td>
        <td>${escapeHtml(l.studentName)}</td>
        <td>${escapeHtml(l.student?.classGroupLabel || l.classCode)}</td>
        <td>${Number(l.monthlyFee)} ৳</td>
        <td>${Number(l.paidAmount)} ৳${
          Number(l.discountAmount || 0) > 0
            ? `<br><small style="color:var(--muted);">ছাড়: ${Number(l.discountAmount)} ৳</small>`
            : ''
        }</td>
        <td><strong>${Number(l.dueAmount)} ৳</strong></td>
        <td><span class="badge ${badgeClass}">${badgeText}</span></td>
        <td>
          ${
            l.dueAmount > 0
              ? `<button class="btn btn-primary btn-sm" data-pay-student="${escapeHtml(l.studentId)}">আদায়</button>`
              : ''
          }
          <button class="btn btn-outline btn-sm" data-edit-ledger="${escapeHtml(l.studentId)}">ইডিট</button>
          <button class="btn btn-outline btn-sm" data-annual-student="${escapeHtml(l.studentId)}">বার্ষিক PDF</button>
        </td>
      </tr>`;
    })
    .join('');

  tbody.querySelectorAll('button[data-pay-student]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById('fee-student-select').value = btn.dataset.payStudent;
      document.getElementById('fee-month-input').value = monthKey;
      refreshFeeStudentSummary();
      document.getElementById('fee-payment-form').scrollIntoView({ behavior: 'smooth' });
    });
  });

  tbody.querySelectorAll('button[data-edit-ledger]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = ledgers.find((x) => x.studentId === btn.dataset.editLedger);
      if (target) openLedgerEditModal(target);
    });
  });

  tbody.querySelectorAll('button[data-annual-student]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const st = cachedStudents.find((x) => x.studentId === btn.dataset.annualStudent);
      const yr = Number(String(monthKey).slice(0, 4)) || new Date().getFullYear();
      if (st) await openStudentAnnualReport(st, yr, { autoDownload: true });
    });
  });
}

async function refreshPaymentsTable() {
  const payments = await dbService.getPayments(40);
  const tbody = document.getElementById('payments-tbody');

  if (!payments.length) {
    tbody.innerHTML = '<tr><td colspan="8">কোনো পেমেন্ট রিসিট নেই।</td></tr>';
    return;
  }

  tbody.innerHTML = payments
    .map(
      (p) => `
      <tr>
        <td><strong>${escapeHtml(p.receiptNo)}</strong></td>
        <td>${escapeHtml(p.paidDate)}</td>
        <td>${escapeHtml(p.studentName)}<br><small>${escapeHtml(p.studentId)}</small></td>
        <td>${escapeHtml(formatMonthBn(p.monthKey))}</td>
        <td><strong>${Number(p.paidNow)} ৳</strong></td>
        <td>${Number(p.dueAmount)} ৳</td>
        <td>${
          p.driveFileUrl
            ? `<a href="${escapeHtml(p.driveFileUrl)}" target="_blank" rel="noopener">Drive লিংক</a>`
            : 'লোকাল'
        }</td>
        <td>
          <button class="btn btn-outline btn-sm" data-receipt="${escapeHtml(p.receiptNo)}">PDF</button>
          <button class="btn btn-danger btn-sm" data-void-receipt="${escapeHtml(p.receiptNo)}">বাতিল</button>
        </td>
      </tr>`
    )
    .join('');

  tbody.querySelectorAll('button[data-receipt]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const p = payments.find((x) => x.receiptNo === btn.dataset.receipt);
      if (!p) return;
      await renderReceiptPreviewAndBackup(p, { autoDownload: true, uploadDrive: false });
      document.getElementById('receipt-preview-host').scrollIntoView({ behavior: 'smooth' });
    });
  });

  tbody.querySelectorAll('button[data-void-receipt]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const rcp = btn.dataset.voidReceipt;
      if (
        !window.confirm(
          `রিসিট ${rcp} বাতিল/মুছে ফেলতে চান? এতে শিক্ষার্থীর পরিশোধিত টাকা থেকে এই পরিমাণ বাদ যাবে এবং বকেয়া ফিরে আসবে।`
        )
      ) {
        return;
      }
      try {
        const res = await dbService.deletePaymentAndRevertLedger(rcp);
        showToast(`রিসিট ${rcp} বাতিল করা হয়েছে এবং বকেয়া আপডেট হয়েছে।`, 'success');
        deletePaymentFromSheet(rcp, res.updatedLedger).catch(() => {});
        await refreshAllViews();
      } catch (err) {
        showToast(`রিসিট বাতিল ত্রুটি: ${err.message}`, 'error');
      }
    });
  });
}

// ---------- MONTH-END ATTENDANCE SMS ----------

async function refreshMonthlySummaryView() {
  const monthKey = document.getElementById('sms-month-input').value || getCurrentMonthKey();
  const overrideDays = document.getElementById('sms-total-days').value;
  const summary = await dbService.getMonthlyAttendanceSummary(monthKey, overrideDays);

  const tbody = document.getElementById('monthly-summary-tbody');
  if (!summary.rows.length) {
    tbody.innerHTML = '<tr><td colspan="8">কোনো শিক্ষার্থী নেই।</td></tr>';
    return summary;
  }

  tbody.innerHTML = summary.rows
    .map(
      (r) => `
      <tr>
        <td><strong>${escapeHtml(r.studentId)}</strong></td>
        <td>${escapeHtml(r.studentName)}</td>
        <td>${escapeHtml(r.guardianPhone)}</td>
        <td>${escapeHtml(r.classGroupLabel)}</td>
        <td><strong>${r.presentDays}</strong></td>
        <td>${r.totalClassDays}</td>
        <td>${r.absentDays}</td>
        <td>${r.percentage}%</td>
      </tr>`
    )
    .join('');

  return summary;
}

function setupMonthlySmsHandlers() {
  document.getElementById('sms-month-input').value = getCurrentMonthKey();

  document.getElementById('btn-preview-monthly-sms').addEventListener('click', refreshMonthlySummaryView);

  document.getElementById('btn-send-monthly-sms').addEventListener('click', async () => {
    const summary = await refreshMonthlySummaryView();
    if (!summary.rows.length) {
      showToast('পাঠানোর মতো কোনো শিক্ষার্থী নেই।', 'warning');
      return;
    }

    const ok = window.confirm(
      `${formatMonthBn(summary.monthKey)} মাসের উপস্থিতি SMS মোট ${summary.rows.length} জন অভিভাবককে পাঠানো হবে। নিশ্চিত?`
    );
    if (!ok) return;

    try {
      const res = await sendMonthlyAttendanceSmsViaGas({
        monthKey: summary.monthKey,
        totalClassDays: summary.totalClassDays,
        studentsSummary: summary.rows,
      });

      await dbService.logSms({
        type: 'monthly_attendance',
        studentId: 'BATCH',
        phone: `${summary.rows.length} guardians`,
        status: res.ok ? 'sent' : res.skipped ? 'skipped' : 'failed',
        message: `${formatMonthBn(summary.monthKey)} মাসিক হাজিরা SMS`,
        response: res.message || '',
      });

      if (res.ok) {
        showToast(res.message || 'সকল অভিভাবককে মাসিক হাজিরা SMS পাঠানো হয়েছে!', 'success');
      } else {
        showToast(res.message || 'SMS পাঠাতে সমস্যা হয়েছে।', 'warning');
      }
      await refreshSmsLogsTable();
    } catch (err) {
      showToast(`ত্রুটি: ${err.message}`, 'error');
    }
  });
}

// ---------- DASHBOARD & SETTINGS ----------

function getSelectedDashboardMonthKey() {
  const y = document.getElementById('dashboard-year-select')?.value || String(new Date().getFullYear());
  const m = document.getElementById('dashboard-month-select')?.value || String(new Date().getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function renderDashboardFeeRatesEditor() {
  const host = document.getElementById('dashboard-fee-grid');
  if (!host) return;
  const items = getFlatFeeItems();
  host.innerHTML = items
    .map(
      (it) => `
      <div class="fee-chip">
        <span>${escapeHtml(it.labelBn)}</span>
        <span class="fee-chip-input-wrap">
          <input type="number" min="0" step="1" class="fee-rate-input"
            data-fee-class="${escapeHtml(it.classCode)}"
            data-fee-group="${escapeHtml(it.groupCode)}"
            value="${Number(it.amount)}" />
          <strong>৳</strong>
        </span>
      </div>`
    )
    .join('');
}

function setupDashboardHandlers() {
  const now = new Date();
  const ySel = document.getElementById('dashboard-year-select');
  const mSel = document.getElementById('dashboard-month-select');
  const curY = String(now.getFullYear());
  const curM = String(now.getMonth() + 1).padStart(2, '0');
  if (ySel && [...ySel.options].some((o) => o.value === curY)) ySel.value = curY;
  if (mSel) mSel.value = curM;

  ySel?.addEventListener('change', refreshDashboard);
  mSel?.addEventListener('change', refreshDashboard);

  renderDashboardFeeRatesEditor();

  document.getElementById('btn-save-fee-rates')?.addEventListener('click', async () => {
    const inputs = document.querySelectorAll('.fee-rate-input');
    const matrix = {};
    const flatItems = [];

    for (const inp of inputs) {
      const cls = inp.dataset.feeClass;
      const grp = inp.dataset.feeGroup;
      const amt = Number(inp.value);
      if (!Number.isFinite(amt) || amt < 0) {
        showToast('বেতনের পরিমাণ ০ বা তার বেশি হতে হবে।', 'error');
        return;
      }
      if (!matrix[cls]) matrix[cls] = {};
      matrix[cls][grp] = amt;
      flatItems.push({ classCode: cls, groupCode: grp, amount: amt });
    }

    try {
      setFeeMatrix(matrix, { persist: true });
      await dbService.saveFeeMatrixSettings(matrix);
      syncFeeRatesToSheet(flatItems).catch(() => {});
      syncAdmissionFeePreview();
      renderDashboardFeeRatesEditor();
      showToast('মাসিক বেতনের হার সফলভাবে সংরক্ষণ হয়েছে!', 'success');
    } catch (err) {
      showToast(`বেতনের হার সংরক্ষণে ত্রুটি: ${err.message}`, 'error');
    }
  });
}

async function refreshDashboard() {
  const monthKey = getSelectedDashboardMonthKey();
  const stats = await dbService.getDashboardStats(monthKey, getTodayDateKey());
  const monthLabel = formatMonthBn(monthKey);
  const collectedLabel = document.getElementById('stat-collected-label');
  const dueLabel = document.getElementById('stat-due-label');
  if (collectedLabel) collectedLabel.textContent = `${monthLabel}-এর আয় / আদায়`;
  if (dueLabel) dueLabel.textContent = `${monthLabel}-এর বকেয়া`;

  document.getElementById('stat-total-students').textContent = String(stats.activeStudents);
  document.getElementById('stat-today-present').textContent = String(stats.todayPresent);
  document.getElementById('stat-month-collected').textContent = `${stats.monthCollected} ৳`;
  document.getElementById('stat-month-due').textContent = `${stats.monthDue} ৳`;
}

async function refreshSmsLogsTable() {
  const logs = await dbService.getSmsLogs(25);
  const tbody = document.getElementById('sms-log-tbody');
  if (!logs.length) {
    tbody.innerHTML = '<tr><td colspan="5">কোনো SMS লগ নেই।</td></tr>';
    return;
  }

  tbody.innerHTML = logs
    .map(
      (l) => `
      <tr>
        <td>${escapeHtml(new Date(l.createdAtIso).toLocaleString('en-GB'))}</td>
        <td>${escapeHtml(l.type)}</td>
        <td>${escapeHtml(l.phone)}</td>
        <td><span class="badge ${l.status === 'sent' ? 'badge-paid' : 'badge-partial'}">${escapeHtml(l.status)}</span></td>
        <td>${escapeHtml(l.message)}</td>
      </tr>`
    )
    .join('');
}

function populateSettingsForm() {
  const cfg = getRuntimeConfig();
  document.getElementById('set-name-bn').value = cfg.coachingNameBn;
  document.getElementById('set-name-en').value = cfg.coachingNameEn;
  document.getElementById('set-address').value = cfg.coachingAddress;
  document.getElementById('set-phone').value = cfg.coachingPhone;
  document.getElementById('set-gas-url').value = cfg.gasWebAppUrl;
  document.getElementById('set-gas-token').value = cfg.gasClientToken;
  document.getElementById('set-demo-mode').checked = Boolean(cfg.demoMode);
  document.getElementById('set-auto-sheet').checked = Boolean(cfg.autoSheetSync);
  document.getElementById('set-auto-drive').checked = Boolean(cfg.autoDriveBackupReceipt);
  document.getElementById('set-fb-json').value = JSON.stringify(cfg.firebaseConfig, null, 2);
}

function parseFirebaseConfigInput(raw) {
  let text = String(raw || '').trim();
  try {
    return JSON.parse(text);
  } catch {
    // Strip optional "const firebaseConfig =" and trailing ";" from Firebase Console snippet
    text = text.replace(/^(?:const|let|var)\s+\w+\s*=\s*/, '').replace(/;+\s*$/, '');
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start !== -1 && end !== -1) {
      text = text.slice(start, end + 1);
    }
    const normalized = text
      .replace(/([{,]\s*)([A-Za-z0-9_]+)\s*:/g, '$1"$2":')
      .replace(/'([^']*)'/g, '"$1"')
      .replace(/,\s*}/g, '}');
    return JSON.parse(normalized);
  }
}

function setupSettingsHandlers() {
  populateSettingsForm();

  document.getElementById('settings-form').addEventListener('submit', (e) => {
    e.preventDefault();
    let parsedFb;
    try {
      parsedFb = parseFirebaseConfigInput(document.getElementById('set-fb-json').value);
    } catch {
      showToast('Firebase Config JSON সঠিক নয়।', 'error');
      return;
    }

    saveRuntimeConfig({
      coachingNameBn: document.getElementById('set-name-bn').value.trim(),
      coachingNameEn: document.getElementById('set-name-en').value.trim(),
      coachingAddress: document.getElementById('set-address').value.trim(),
      coachingPhone: document.getElementById('set-phone').value.trim(),
      gasWebAppUrl: document.getElementById('set-gas-url').value.trim(),
      gasClientToken: document.getElementById('set-gas-token').value.trim(),
      demoMode: document.getElementById('set-demo-mode').checked,
      autoSheetSync: document.getElementById('set-auto-sheet').checked,
      autoDriveBackupReceipt: document.getElementById('set-auto-drive').checked,
      firebaseConfig: parsedFb,
    });

    showToast('সেটিংস সংরক্ষিত হয়েছে! পেজ রিলোড হচ্ছে...', 'success');
    setTimeout(() => location.reload(), 700);
  });

  document.getElementById('btn-test-gas').addEventListener('click', async () => {
    try {
      const res = await testGasConnection();
      if (res.ok) {
        showToast(`GAS সংযোগ সফল! (${res.message || 'Ready'})`, 'success');
      } else {
        showToast(res.message || 'GAS সংযোগ ব্যর্থ।', 'warning');
      }
    } catch (err) {
      showToast(`GAS ত্রুটি: ${err.message}`, 'error');
    }
  });

  document.getElementById('btn-reset-demo').addEventListener('click', () => {
    if (!window.confirm('ডেমো LocalStorage ডেটা মুছে ফেলতে চান?')) return;
    localStorage.removeItem('cc_demo_firestore_v1');
    location.reload();
  });
}

// ---------- EXAM MATRIX & AUTO RANKING ----------

function syncExamGroupSelector() {
  const cls = document.getElementById('exam-class-select').value;
  const grpSel = document.getElementById('exam-group-select');
  if (!classRequiresGroup(cls)) {
    grpSel.value = 'সাধারণ';
    grpSel.disabled = true;
  } else {
    if (grpSel.value === 'সাধারণ') grpSel.value = 'বিজ্ঞান';
    grpSel.disabled = false;
  }
}

function buildAbsentLookupForClass(students, allAttendance) {
  const classStudentSet = new Set(students.map((s) => s.studentId));
  const datesWithClassAtt = new Set();
  const presentOrLeaveSet = new Set();
  const explicitAbsentSet = new Set();

  for (const a of allAttendance) {
    const dt = normalizeIsoDate(a.date);
    const sid = String(a.studentId || '').trim();
    if (!dt || !sid || !classStudentSet.has(sid)) continue;
    datesWithClassAtt.add(dt);
    const st = String(a.status || 'P').toUpperCase();
    if (st === 'P' || st === 'PRESENT' || st === 'L') {
      presentOrLeaveSet.add(`${dt}_${sid}`);
    } else if (st === 'A') {
      explicitAbsentSet.add(`${dt}_${sid}`);
    }
  }

  const absentLookup = {};
  for (const dt of datesWithClassAtt) {
    for (const st of students) {
      const joined = normalizeIsoDate(st.admissionDate);
      if (joined && dt < joined) continue;
      const key = `${dt}_${st.studentId}`;
      if (explicitAbsentSet.has(key) || !presentOrLeaveSet.has(key)) {
        absentLookup[key] = true;
      }
    }
  }
  return absentLookup;
}

let lastExamMatrixState = null;

async function refreshExamMatrixView() {
  const session = document.getElementById('exam-session-select').value || 'all';
  const cls = document.getElementById('exam-class-select').value;
  const grp = normalizeGroupForClass(cls, document.getElementById('exam-group-select').value);
  const sortByRank = document.getElementById('exam-sort-rank').checked;
  const hideInactive = document.getElementById('exam-hide-inactive').checked;

  const classStudents = cachedStudents.filter((s) => {
    const matchClass =
      normalizeClassValue(s.classCode) === normalizeClassValue(cls) &&
      normalizeGroupForClass(s.classCode, s.groupCode) === grp;
    if (!matchClass) return false;
    if (session !== 'all') {
      return resolveStudentSession(s) === session;
    }
    return true;
  });

  const [exams, marksByStudent, allAtt] = await Promise.all([
    dbService.getExamColumns(cls, grp, session === 'all' ? '' : session),
    dbService.getExamMarksForClass(cls, grp),
    dbService.getAllAttendanceRecords(),
  ]);

  const absentLookup = buildAbsentLookupForClass(classStudents, allAtt);
  const matrix = computeClassExamMatrix({
    students: classStudents,
    exams,
    marksByStudent,
    absentLookup,
    sortByRank,
    hideInactive,
  });

  lastExamMatrixState = {
    session,
    cls,
    grp,
    classLabel: session === 'all'
      ? formatClassGroupBn(cls, grp)
      : `${formatClassGroupBn(cls, grp)} — সেশন ${session}`,
    classStudents,
    marksByStudent,
    absentLookup,
    matrix,
  };

  renderExamMatrixTable(lastExamMatrixState);
}

function renderExamMatrixTable({ cls, grp, matrix }) {
  const thead = document.getElementById('exam-matrix-head');
  const tbody = document.getElementById('exam-matrix-body');

  thead.innerHTML = `
    <tr>
      <th rowspan="3" class="exam-sticky-col">শিক্ষার্থীর নাম</th>
      ${matrix.exams
        .map(
          (ex) =>
            `<th>${escapeHtml(ex.subject)} <button type="button" class="exam-edit-col-btn" title="পরীক্ষা ইডিট করুন" data-edit-exam="${escapeHtml(ex.examId)}">✎</button><button type="button" class="exam-del-col-btn" title="পরীক্ষা মুছুন" data-del-exam="${escapeHtml(ex.examId)}">×</button></th>`
        )
        .join('')}
      <th rowspan="2">মোট</th>
      <th rowspan="2">গড়</th>
      <th rowspan="3">শতকরা (%)</th>
      <th rowspan="3">মেধাক্রম</th>
      <th rowspan="3">অবস্থা</th>
    </tr>
    <tr class="exam-date-row">
      ${matrix.exams.map((ex) => `<th>${escapeHtml(formatShortExamDate(ex.date))}</th>`).join('')}
    </tr>
    <tr class="exam-full-row">
      ${matrix.exams.map((ex) => `<th>${Number(ex.fullMarks)}</th>`).join('')}
      <th>${Number(matrix.classTotalFull)}</th>
      <th>${matrix.classAvgFull.toFixed(2)}</th>
    </tr>
  `;

  if (!matrix.rows.length) {
    const span = 6 + matrix.exams.length;
    tbody.innerHTML = `<tr><td colspan="${span}">এই শ্রেণি ও বিভাগে কোনো শিক্ষার্থী নেই।</td></tr>`;
  } else {
    tbody.innerHTML = matrix.rows
      .map((r) => {
        const st = r.student;
        const nextStatus = r.isInactive ? 'Active' : 'Inactive';
        const cellsHtml = r.cells
          .map((c) => {
            if (c.beforeJoin) {
              return '<td style="color:#94a3b8;background:#f8fafc;" title="ভর্তির পূর্বের পরীক্ষা">—</td>';
            }
            const ex = matrix.exams.find((e) => e.examId === c.examId);
            const maxAttr = ex ? `max="${Number(ex.fullMarks)}"` : '';
            return `
              <td class="${c.isZeroRed ? 'exam-cell-zero' : ''}">
                <input type="number" step="0.5" min="0" ${maxAttr}
                  value="${c.value === '' ? '' : c.value}"
                  ${r.isInactive ? 'disabled' : ''}
                  data-exam-id="${escapeHtml(c.examId)}"
                  data-student-id="${escapeHtml(st.studentId)}"
                  class="exam-mark-input" />
              </td>`;
          })
          .join('');

        return `
          <tr class="${r.isInactive ? 'exam-row-inactive' : ''}">
            <td class="exam-sticky-col">
              <strong>${escapeHtml(st.name)}</strong><br>
              <small style="color:var(--muted);">${escapeHtml(st.studentId)}</small>
            </td>
            ${cellsHtml}
            <td><strong>${r.stats.totalObtained}</strong></td>
            <td>${r.stats.avg.toFixed(2)}</td>
            <td><strong>${r.stats.pct.toFixed(2)}%</strong></td>
            <td><strong>${escapeHtml(r.rankLabel)}</strong></td>
            <td>
              <button type="button" class="btn btn-outline btn-sm" data-exam-toggle-status="${escapeHtml(st.studentId)}" data-next="${nextStatus}">
                ${r.isInactive ? 'Inactive ↺' : 'Active'}
              </button>
            </td>
          </tr>`;
      })
      .join('');
  }

  thead.querySelectorAll('button[data-edit-exam]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ex = matrix.exams.find((x) => x.examId === btn.dataset.editExam);
      if (!ex) return;
      document.getElementById('exam-col-edit-id').value = ex.examId;
      document.getElementById('exam-modal-title').textContent = 'পরীক্ষা ইডিট করুন';
      document.getElementById('exam-modal-submit-btn').textContent = 'পরিবর্তন সংরক্ষণ করুন';
      document.getElementById('exam-col-subject').value = ex.subject;
      document.getElementById('exam-col-date').value = normalizeIsoDate(ex.date) || getTodayDateKey();
      document.getElementById('exam-col-full').value = Number(ex.fullMarks);
      document.getElementById('exam-column-modal').classList.add('open');
    });
  });

  thead.querySelectorAll('button[data-del-exam]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!window.confirm('এই পরীক্ষা ও এর সব নম্বর মুছে ফেলতে চান?')) return;
      await dbService.deleteExamColumn(btn.dataset.delExam);
      showToast('পরীক্ষা কলাম মুছে ফেলা হয়েছে।', 'success');
      await refreshExamMatrixView();
    });
  });

  tbody.querySelectorAll('.exam-mark-input').forEach((inp) => {
    inp.addEventListener('change', async () => {
      const examId = inp.dataset.examId;
      const studentId = inp.dataset.studentId;
      const ex = matrix.exams.find((e) => e.examId === examId);
      let val = inp.value === '' ? '' : Number(inp.value);
      if (val !== '' && ex && val > Number(ex.fullMarks)) {
        showToast(`পূর্ণমান (${ex.fullMarks})-এর বেশি নম্বর দেওয়া যাবে না।`, 'warning');
        val = Number(ex.fullMarks);
      }
      try {
        await dbService.saveExamMarkCell({
          examId,
          studentId,
          classCode: cls,
          groupCode: grp,
          mark: val,
        });
        await refreshExamMatrixView();
      } catch (err) {
        showToast(`নম্বর সেভ ত্রুটি: ${err.message}`, 'error');
      }
    });
  });

  tbody.querySelectorAll('button[data-exam-toggle-status]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sid = btn.dataset.examToggleStatus;
      const nextStatus = btn.dataset.next;
      try {
        await dbService.updateStudentStatus(sid, nextStatus);
        updateStudentStatusInSheet(sid, nextStatus).catch(() => {});
        showToast(`${sid} এখন ${nextStatus} করা হয়েছে।`, 'success');
        await refreshAllViews({ skipInitialSync: true });
      } catch (err) {
        showToast(`স্ট্যাটাস পরিবর্তন ত্রুটি: ${err.message}`, 'error');
      }
    });
  });
}

async function applyAbsentZerosToExamMatrix({ silent = false } = {}) {
  if (!lastExamMatrixState) await refreshExamMatrixView();
  const { cls, grp, classStudents, marksByStudent, absentLookup, matrix } = lastExamMatrixState;
  const entries = [];

  for (const st of classStudents) {
    if (String(st.status || 'Active').toLowerCase() === 'inactive') continue;
    const joined = normalizeIsoDate(st.admissionDate);
    const stMarks = marksByStudent[st.studentId] || {};
    for (const ex of matrix.exams) {
      const exDate = normalizeIsoDate(ex.date);
      if (joined && exDate < joined) continue;
      if (absentLookup[`${exDate}_${st.studentId}`] && stMarks[ex.examId] !== 0) {
        entries.push({
          examId: ex.examId,
          studentId: st.studentId,
          classCode: cls,
          groupCode: grp,
          mark: 0,
        });
      }
    }
  }

  if (entries.length) {
    await dbService.batchSaveExamMarks(entries);
    await refreshExamMatrixView();
  }
  if (!silent) {
    showToast(
      entries.length
        ? `হাজিরা অনুযায়ী ${entries.length}টি অনুপস্থিত ঘরে 0 (লাল) সেভ হয়েছে!`
        : 'নতুন কোনো অনুপস্থিত ঘর পাওয়া যায়নি।',
      'success'
    );
  }
}

function setupExamHandlers() {
  syncExamGroupSelector();
  const examSessionEl = document.getElementById('exam-session-select');
  const curYearStr = String(new Date().getFullYear());
  if (examSessionEl && [...examSessionEl.options].some((o) => o.value === curYearStr)) {
    examSessionEl.value = curYearStr;
  }
  examSessionEl.addEventListener('change', refreshExamMatrixView);
  document.getElementById('exam-class-select').addEventListener('change', () => {
    syncExamGroupSelector();
    refreshExamMatrixView();
  });
  document.getElementById('exam-group-select').addEventListener('change', refreshExamMatrixView);
  document.getElementById('exam-sort-rank').addEventListener('change', refreshExamMatrixView);
  document.getElementById('exam-hide-inactive').addEventListener('change', refreshExamMatrixView);

  document.getElementById('btn-open-add-exam').addEventListener('click', () => {
    document.getElementById('exam-col-edit-id').value = '';
    document.getElementById('exam-modal-title').textContent = 'নতুন পরীক্ষা যোগ করুন';
    document.getElementById('exam-modal-submit-btn').textContent = 'পরীক্ষা যোগ করুন';
    document.getElementById('exam-col-subject').value = '';
    document.getElementById('exam-col-full').value = '35';
    document.getElementById('exam-col-date').value = getTodayDateKey();
    document.getElementById('exam-column-modal').classList.add('open');
  });

  document.getElementById('btn-close-exam-modal').addEventListener('click', () => {
    document.getElementById('exam-column-modal').classList.remove('open');
  });

  document.getElementById('exam-column-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const editId = document.getElementById('exam-col-edit-id').value.trim();
    const sessionSelVal = document.getElementById('exam-session-select').value;
    const cls = document.getElementById('exam-class-select').value;
    const grp = normalizeGroupForClass(cls, document.getElementById('exam-group-select').value);
    const subject = document.getElementById('exam-col-subject').value.trim();
    const date = document.getElementById('exam-col-date').value;
    const fullMarks = Number(document.getElementById('exam-col-full').value);
    const autoAbsent = document.getElementById('exam-col-auto-absent').checked;
    const examSession = sessionSelVal && sessionSelVal !== 'all' ? sessionSelVal : String(date || '').slice(0, 4);

    try {
      if (editId) {
        await dbService.updateExamColumn({
          examId: editId,
          subject,
          date,
          fullMarks,
        });
      } else {
        await dbService.createExamColumn({
          classCode: cls,
          groupCode: grp,
          session: examSession,
          subject,
          date,
          fullMarks,
        });
      }
      document.getElementById('exam-column-modal').classList.remove('open');
      document.getElementById('exam-col-edit-id').value = '';
      document.getElementById('exam-col-subject').value = '';
      await refreshExamMatrixView();
      if (autoAbsent) {
        await applyAbsentZerosToExamMatrix({ silent: true });
      }
      showToast(editId ? `${subject} পরীক্ষা আপডেট হয়েছে!` : `${subject} পরীক্ষা যোগ হয়েছে!`, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  document.getElementById('btn-exam-sync-absent').addEventListener('click', () => {
    applyAbsentZerosToExamMatrix({ silent: false });
  });

  document.getElementById('btn-exam-download-xls').addEventListener('click', () => {
    if (!lastExamMatrixState) return;
    const { session, cls, grp, classLabel, matrix } = lastExamMatrixState;
    const html = buildClassExamExcelHtml({ classLabel, matrix });
    const blob = new Blob(['\ufeff', html], { type: 'application/vnd.ms-excel;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const fileName = `Exam-Results-${session}-${cls}-${grp}.xls`;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`${fileName} ডাউনলোড হয়েছে!`, 'success');
  });

  document.getElementById('btn-exam-download-pdf').addEventListener('click', async () => {
    if (!lastExamMatrixState) return;
    if (typeof window.html2canvas === 'undefined' || typeof window.jspdf === 'undefined') {
      showToast('PDF লাইব্রেরি লোড হয়নি।', 'error');
      return;
    }
    try {
      const target = document.getElementById('exam-matrix-printable');
      const canvas = await window.html2canvas(target, { scale: 2, backgroundColor: '#ffffff' });
      const { jsPDF } = window.jspdf;
      const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
      const pw = pdf.internal.pageSize.getWidth();
      const ph = pdf.internal.pageSize.getHeight();
      const margin = 8;
      let w = pw - margin * 2;
      let h = (canvas.height * w) / canvas.width;
      if (h > ph - margin * 2) {
        h = ph - margin * 2;
        w = (canvas.width * h) / canvas.height;
      }
      pdf.addImage(canvas.toDataURL('image/png'), 'PNG', margin, margin, w, h);
      const { session, cls, grp } = lastExamMatrixState;
      const pdfName = `Exam-Results-${session}-${cls}-${grp}.pdf`;
      pdf.save(pdfName);
      showToast(`${pdfName} ডাউনলোড হয়েছে!`, 'success');
    } catch (err) {
      showToast(`PDF তৈরি ত্রুটি: ${err.message}`, 'error');
    }
  });

  document.getElementById('btn-exam-sync-sheet').addEventListener('click', async () => {
    if (!lastExamMatrixState) return;
    const { session, cls, grp, matrix } = lastExamMatrixState;
    const tabLabel = `Exam_${session}_${cls}_${grp}`;
    const payloadRows = matrix.rows
      .filter((r) => !r.isInactive)
      .map((r) => ({
        studentId: r.student.studentId,
        studentName: r.student.name,
        cells: r.cells,
        totalObtained: r.stats.totalObtained,
        avg: r.stats.avg,
        pct: r.stats.pct,
        rankLabel: r.rankLabel,
      }));
    try {
      const res = await syncExamMatrixToSheet({
        tabLabel,
        exams: matrix.exams,
        rows: payloadRows,
        classTotalFull: matrix.classTotalFull,
        classAvgFull: matrix.classAvgFull,
      });
      if (res && res.ok) {
        showToast(`Google Sheet (${res.tabLabel})-এ ফলাফল সিঙ্ক হয়েছে!`, 'success');
      } else {
        showToast((res && res.message) || 'Google Sheet সিঙ্ক করা যায়নি।', 'warning');
      }
    } catch (err) {
      showToast(`Sheet সিঙ্ক ত্রুটি: ${err.message}`, 'error');
    }
  });
}

// ---------- GLOBAL REFRESH ----------

async function refreshAllViews({ skipInitialSync = false } = {}) {
  const [studentsList, remoteFeeMatrix] = await Promise.all([
    dbService.getStudents(),
    dbService.getFeeMatrixSettings(),
  ]);
  if (remoteFeeMatrix) {
    setFeeMatrix(remoteFeeMatrix, { persist: true });
    renderDashboardFeeRatesEditor();
    syncAdmissionFeePreview();
  }
  cachedStudents = studentsList;

  // Populate Fee Student Dropdown (Active students first)
  const selectEl = document.getElementById('fee-student-select');
  const prevVal = selectEl.value;
  const activeForFees = cachedStudents.filter(
    (s) => String(s.status || 'Active').toLowerCase() !== 'inactive'
  );
  if (!activeForFees.length) {
    selectEl.innerHTML = '<option value="">সক্রিয় শিক্ষার্থী নেই</option>';
  } else {
    selectEl.innerHTML = activeForFees
      .map(
        (s) =>
          `<option value="${escapeHtml(s.studentId)}">${escapeHtml(s.studentId)} — ${escapeHtml(s.name)} (${escapeHtml(s.classGroupLabel)})</option>`
      )
      .join('');
    if (prevVal && activeForFees.some((s) => s.studentId === prevVal)) {
      selectEl.value = prevVal;
    }
  }

  // Populate Annual Report Student Dropdown (includes Inactive too so past history is always accessible)
  const reportSel = document.getElementById('report-student-select');
  const prevReportVal = reportSel.value;
  if (!cachedStudents.length) {
    reportSel.innerHTML = '<option value="">কোনো শিক্ষার্থী নেই</option>';
  } else {
    reportSel.innerHTML = cachedStudents
      .map(
        (s) =>
          `<option value="${escapeHtml(s.studentId)}">${escapeHtml(s.studentId)} — ${escapeHtml(s.name)} (${escapeHtml(s.classGroupLabel)})</option>`
      )
      .join('');
    if (prevReportVal && cachedStudents.some((s) => s.studentId === prevReportVal)) {
      reportSel.value = prevReportVal;
    }
  }

  renderStudentsTable();
  await Promise.all([
    refreshFeeStudentSummary(),
    refreshLedgersTable(),
    refreshPaymentsTable(),
    refreshAttendanceTable(),
    refreshExamMatrixView(),
    refreshMonthlySummaryView(),
    refreshDashboard(),
    refreshSmsLogsTable(),
  ]);

  if (!skipInitialSync && !initialSheetMonthSynced) {
    initialSheetMonthSynced = true;
    const cfg = getRuntimeConfig();
    if (cfg.gasWebAppUrl) {
      await syncStudentsFromGoogleSheet({ deleteMissing: true, silent: true });
      await syncMonthAttendanceFromGoogleSheet(getCurrentMonthKey(), { silent: true });
    }
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ---------- INIT ----------
setupTabs();
setupAuthHandlers();
setupDashboardHandlers();
setupAdmissionHandlers();
setupAttendanceHandlers();
setupFeeHandlers();
setupExamHandlers();
setupMonthlySmsHandlers();
setupSettingsHandlers();
bootApp();
