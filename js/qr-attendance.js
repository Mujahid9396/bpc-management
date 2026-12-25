/**
 * QR Code Generation (Student ID Card) & Camera QR Scanner (Attendance).
 * Uses:
 * - davidshimjs-qrcodejs (global window.QRCode)
 * - html5-qrcode (global window.Html5Qrcode)
 */

import { getRuntimeConfig } from './firebase-config.js';

export function renderStudentIdCard(containerEl, student) {
  if (!containerEl || !student) return;
  const cfg = getRuntimeConfig();
  const displayPhone = String(student.guardianPhoneLocal || student.guardianPhone || '')
    .replace(/^880/, '0')
    .replace(/^00/, '0');

  containerEl.innerHTML = `
    <div class="id-card" id="printable-id-card">
      <div class="id-card-header">
        <div class="id-card-title">${escapeHtml(cfg.coachingNameBn)}</div>
        <div class="id-card-subtitle">${escapeHtml(cfg.coachingNameEn)} • শিক্ষার্থী আইডি কার্ড</div>
      </div>
      <div class="id-card-body">
        <div class="id-card-info">
          <div class="id-row"><span>আইডি:</span> <strong>${escapeHtml(student.studentId)}</strong></div>
          <div class="id-row"><span>নাম:</span> <strong>${escapeHtml(student.name)}</strong></div>
          <div class="id-row"><span>শ্রেণি:</span> <strong>${escapeHtml(student.classGroupLabel)}</strong></div>
          <div class="id-row"><span>ব্যাচ:</span> <strong>${escapeHtml(student.batchName || '-')}</strong></div>
          <div class="id-row"><span>অভিভাবক:</span> <strong>${escapeHtml(displayPhone)}</strong></div>
        </div>
        <div class="id-card-qr-box">
          <div id="student-qr-canvas"></div>
          <div class="qr-caption">হাজিরার জন্য স্ক্যান করুন</div>
        </div>
      </div>
    </div>
  `;

  const qrHost = containerEl.querySelector('#student-qr-canvas');
  if (qrHost && typeof window.QRCode !== 'undefined') {
    qrHost.innerHTML = '';
    // Keep QR payload pure ASCII studentId to avoid UTF-8 length overflow in qrcodejs
    const qrText = String(student.studentId || student.qrToken || '').trim();
    new window.QRCode(qrHost, {
      text: qrText,
      width: 112,
      height: 112,
      colorDark: '#0f172a',
      colorLight: '#ffffff',
      correctLevel: window.QRCode.CorrectLevel.M,
    });
  }
}

export async function downloadIdCardPng(cardEl, studentId) {
  if (!cardEl || typeof window.html2canvas === 'undefined') {
    throw new Error('ID Card রেন্ডার লাইব্রেরি লোড হয়নি।');
  }
  const canvas = await window.html2canvas(cardEl, { scale: 2, backgroundColor: '#ffffff' });
  const link = document.createElement('a');
  link.download = `ID-Card-${studentId}.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
}

export function playBeep(success = true) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = success ? 'sine' : 'sawtooth';
    osc.frequency.value = success ? 880 : 240;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (success ? 0.14 : 0.25));
  } catch {
    // Ignore audio permission errors
  }
}

export class QrAttendanceScanner {
  constructor(elementId, onScanCallback) {
    this.elementId = elementId;
    this.onScanCallback = onScanCallback;
    this.html5QrCode = null;
    this.isRunning = false;
    this.lastDecodedText = '';
    this.lastScanAt = 0;
  }

  async start() {
    if (this.isRunning) return;
    if (typeof window.Html5Qrcode === 'undefined') {
      throw new Error('html5-qrcode লাইব্রেরি লোড হয়নি।');
    }

    this.html5QrCode = new window.Html5Qrcode(this.elementId);
    const config = { fps: 10, qrbox: { width: 240, height: 240 } };

    await this.html5QrCode.start(
      { facingMode: 'environment' },
      config,
      async (decodedText) => {
        const now = Date.now();
        // Prevent rapid repeat trigger within 3 seconds for the same QR
        if (decodedText === this.lastDecodedText && now - this.lastScanAt < 3000) {
          return;
        }
        this.lastDecodedText = decodedText;
        this.lastScanAt = now;
        await this.onScanCallback(decodedText);
      },
      () => {
        // Ignore per-frame decode misses
      }
    );

    this.isRunning = true;
  }

  async stop() {
    if (!this.isRunning || !this.html5QrCode) return;
    try {
      await this.html5QrCode.stop();
      await this.html5QrCode.clear();
    } finally {
      this.isRunning = false;
      this.html5QrCode = null;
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
