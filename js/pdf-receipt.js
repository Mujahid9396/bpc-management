/**
 * Automatic Bangla + English PDF Receipt Generator.
 * Renders crisp Unicode Bengali text via HTML/CSS + html2canvas -> jsPDF.
 * Returns { fileName, pdfBase64, blobUrl } so the receipt can be:
 *  1) Previewed immediately in UI
 *  2) Downloaded to user's computer
 *  3) Uploaded to Google Drive via Google Apps Script
 */

import { getRuntimeConfig } from './firebase-config.js';
import { formatMonthBn } from './fees.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildReceiptHtml(payment) {
  const cfg = getRuntimeConfig();
  const statusLabel =
    payment.dueAmount === 0 ? 'পরিশোধিত (PAID)' : 'আংশিক পরিশোধিত (PARTIAL)';
  const statusClass = payment.dueAmount === 0 ? 'badge-paid' : 'badge-partial';
  const paidDateTime = new Date(payment.paidAtIso || Date.now()).toLocaleString('en-GB', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });

  return `
    <div class="receipt-sheet" id="receipt-printable-area">
      <div class="receipt-header">
        <div>
          <h2 class="receipt-org-bn">${escapeHtml(cfg.coachingNameBn)}</h2>
          <div class="receipt-org-en">${escapeHtml(cfg.coachingNameEn)}</div>
          <div class="receipt-org-meta">${escapeHtml(cfg.coachingAddress)} • ফোন: ${escapeHtml(cfg.coachingPhone)}</div>
        </div>
        <div class="receipt-meta-right">
          <div class="receipt-title">বেতন পরিশোধের রিসিট</div>
          <div class="receipt-no">রিসিট নং: <strong>${escapeHtml(payment.receiptNo)}</strong></div>
          <div class="receipt-date">তারিখ: ${escapeHtml(paidDateTime)}</div>
        </div>
      </div>

      <div class="receipt-student-grid">
        <div><span>শিক্ষার্থীর নাম:</span> <strong>${escapeHtml(payment.studentName)}</strong></div>
        <div><span>শিক্ষার্থী আইডি:</span> <strong>${escapeHtml(payment.studentId)}</strong></div>
        <div><span>শ্রেণি ও বিভাগ:</span> <strong>${escapeHtml(payment.classGroupLabel)}</strong></div>
        <div><span>বেতনের মাস:</span> <strong>${escapeHtml(formatMonthBn(payment.monthKey))}</strong></div>
        <div><span>অভিভাবকের ফোন:</span> <strong>${escapeHtml(payment.guardianPhone)}</strong></div>
        <div><span>পেমেন্ট মাধ্যম:</span> <strong>${escapeHtml(payment.paymentMethod || 'Cash')}</strong></div>
      </div>

      <table class="receipt-table">
        <thead>
          <tr>
            <th>বিবরণ</th>
            <th style="text-align:right;">পরিমাণ (৳)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>নির্ধারিত মাসিক বেতন (${escapeHtml(formatMonthBn(payment.monthKey))})</td>
            <td style="text-align:right;">${Number(payment.monthlyFee).toFixed(2)} ৳</td>
          </tr>
          <tr>
            <td>পূর্বে পরিশোধিত</td>
            <td style="text-align:right;">${Number(payment.previousPaid).toFixed(2)} ৳</td>
          </tr>
          <tr class="highlight-row">
            <td><strong>বর্তমান পরিশোধ (Paid Now)</strong></td>
            <td style="text-align:right;"><strong>${Number(payment.paidNow).toFixed(2)} ৳</strong></td>
          </tr>
          <tr>
            <td>মোট পরিশোধিত</td>
            <td style="text-align:right;">${Number(payment.totalPaidAfter).toFixed(2)} ৳</td>
          </tr>
          <tr class="due-row">
            <td><strong>অবশিষ্ট বকেয়া (Remaining Due)</strong></td>
            <td style="text-align:right;"><strong>${Number(payment.dueAmount).toFixed(2)} ৳</strong></td>
          </tr>
        </tbody>
      </table>

      <div class="receipt-footer">
        <div class="receipt-status-wrap">
          <span class="receipt-badge ${statusClass}">${statusLabel}</span>
          ${payment.note ? `<div class="receipt-note">নোট: ${escapeHtml(payment.note)}</div>` : ''}
        </div>
        <div id="receipt-verify-qr" class="receipt-qr"></div>
        <div class="receipt-sign">
          <div class="sign-line"></div>
          <div>আদায়কারীর স্বাক্ষর</div>
        </div>
      </div>
    </div>
  `;
}

export async function generateReceiptPdf(payment, previewHostEl, { autoDownload = true } = {}) {
  if (typeof window.html2canvas === 'undefined' || typeof window.jspdf === 'undefined') {
    throw new Error('PDF লাইব্রেরি (html2canvas / jsPDF) লোড হয়নি।');
  }

  previewHostEl.innerHTML = buildReceiptHtml(payment);

  const qrEl = previewHostEl.querySelector('#receipt-verify-qr');
  if (qrEl && typeof window.QRCode !== 'undefined') {
    new window.QRCode(qrEl, {
      text: `RCP|${payment.receiptNo}|${payment.studentId}|${payment.paidNow}|${payment.dueAmount}`,
      width: 68,
      height: 68,
      colorDark: '#0f172a',
      colorLight: '#ffffff',
      correctLevel: window.QRCode.CorrectLevel.M,
    });
  }

  // Allow browser one animation frame to paint fonts + QR canvas
  await new Promise((r) => setTimeout(r, 150));

  const target = previewHostEl.querySelector('#receipt-printable-area');
  const canvas = await window.html2canvas(target, {
    scale: 2,
    useCORS: true,
    backgroundColor: '#ffffff',
  });

  const imgData = canvas.toDataURL('image/png');
  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a5' });

  const pageWidth = pdf.internal.pageSize.getWidth();
  const margin = 8;
  const imgWidth = pageWidth - margin * 2;
  const imgHeight = (canvas.height * imgWidth) / canvas.width;

  pdf.addImage(imgData, 'PNG', margin, 8, imgWidth, imgHeight);

  const fileName = `${payment.receiptNo}_${payment.studentId}.pdf`;
  if (autoDownload) {
    pdf.save(fileName);
  }

  // Extract pure base64 payload (strip "data:application/pdf;filename=...;base64,")
  const dataUri = pdf.output('datauristring');
  const pdfBase64 = dataUri.split(',')[1] || '';

  return { fileName, pdfBase64 };
}
