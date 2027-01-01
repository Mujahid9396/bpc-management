/**
 * Secure Client for Google Apps Script Web App.
 *
 * Security design:
 * - BulkSMSBD API Key & Sender ID live ONLY inside Google Apps Script PropertiesService.
 * - Frontend never holds or sends BulkSMSBD API credentials.
 * - Uses `Content-Type: text/plain;charset=utf-8` so browser POST requests to GAS
 *   do not fail CORS preflight (OPTIONS) checks on GitHub Pages.
 */

import { getRuntimeConfig } from './firebase-config.js';

async function postToGas(action, payload = {}) {
  const cfg = getRuntimeConfig();
  const url = (cfg.gasWebAppUrl || '').trim();

  if (!url) {
    return {
      ok: false,
      skipped: true,
      message: 'Google Apps Script Web App URL সেট করা হয়নি (Settings ট্যাবে যুক্ত করুন)।',
    };
  }

  const body = JSON.stringify({
    action,
    clientToken: (cfg.gasClientToken || '').trim(),
    coachingNameBn: cfg.coachingNameBn,
    coachingNameEn: cfg.coachingNameEn,
    coachingPhone: cfg.coachingPhone,
    ...payload,
  });

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/plain;charset=utf-8',
    },
    body,
  });

  if (!response.ok) {
    throw new Error(`GAS HTTP ত্রুটি: ${response.status} ${response.statusText}`);
  }

  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`GAS থেকে অবৈধ JSON রেসপন্স: ${text.slice(0, 180)}`);
  }
}

export async function testGasConnection() {
  return postToGas('ping', { timestamp: new Date().toISOString() });
}

export async function sendAdmissionSmsViaGas(student) {
  return postToGas('sendAdmissionSms', { student });
}

export async function sendPaymentSmsViaGas(payment) {
  return postToGas('sendPaymentSms', { payment });
}

export async function sendMonthlyAttendanceSmsViaGas({ monthKey, totalClassDays, studentsSummary, dryRun = false }) {
  return postToGas('sendMonthlyAttendanceSms', {
    monthKey,
    totalClassDays,
    studentsSummary,
    dryRun,
  });
}

export async function syncStudentToSheet(student) {
  const cfg = getRuntimeConfig();
  if (!cfg.autoSheetSync) return { ok: true, skipped: true };
  return postToGas('syncStudent', { student });
}

export async function deleteStudentFromSheet(studentId) {
  const cfg = getRuntimeConfig();
  if (!cfg.autoSheetSync) return { ok: true, skipped: true };
  return postToGas('deleteStudent', { studentId });
}

export async function updateStudentStatusInSheet(studentId, status) {
  const cfg = getRuntimeConfig();
  if (!cfg.autoSheetSync) return { ok: true, skipped: true };
  return postToGas('updateStudentStatus', { studentId, status });
}

export async function pullStudentsFromSheet() {
  return postToGas('pullStudents', {});
}

export async function syncAttendanceToSheet(attendance) {
  const cfg = getRuntimeConfig();
  if (!cfg.autoSheetSync) return { ok: true, skipped: true };
  return postToGas('syncAttendance', { attendance });
}

export async function pullAttendanceFromSheet(dateKey) {
  return postToGas('pullAttendance', { dateKey });
}

export async function pullMonthAttendanceFromSheet(monthKey) {
  return postToGas('pullMonthAttendance', { monthKey });
}

export async function syncPaymentToSheet(payment) {
  const cfg = getRuntimeConfig();
  if (!cfg.autoSheetSync) return { ok: true, skipped: true };
  return postToGas('syncPayment', { payment });
}

export async function deletePaymentFromSheet(receiptNo, ledger = null) {
  const cfg = getRuntimeConfig();
  if (!cfg.autoSheetSync) return { ok: true, skipped: true };
  return postToGas('deletePayment', { receiptNo, ledger });
}

export async function updateLedgerInSheet(ledger, student = null) {
  const cfg = getRuntimeConfig();
  if (!cfg.autoSheetSync) return { ok: true, skipped: true };
  return postToGas('updateLedger', { ledger, student });
}

export async function syncExamMatrixToSheet({ tabLabel, exams, rows, classTotalFull, classAvgFull }) {
  const cfg = getRuntimeConfig();
  if (!cfg.autoSheetSync) return { ok: true, skipped: true };
  return postToGas('syncExamMatrix', {
    tabLabel,
    exams,
    rows,
    classTotalFull,
    classAvgFull,
  });
}

export async function syncFeeRatesToSheet(feeItems) {
  const cfg = getRuntimeConfig();
  if (!cfg.autoSheetSync) return { ok: true, skipped: true };
  return postToGas('updateFeeRates', { feeItems });
}

export async function uploadReceiptPdfToDrive({
  receiptNo,
  monthKey,
  studentId,
  studentName,
  pdfBase64,
  fileName,
}) {
  const cfg = getRuntimeConfig();
  if (!cfg.autoDriveBackupReceipt) return { ok: true, skipped: true };
  return postToGas('uploadReceiptPdf', {
    receiptNo,
    monthKey,
    studentId,
    studentName,
    pdfBase64,
    fileName,
  });
}
