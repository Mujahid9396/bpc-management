/**
 * ব্রিলিয়ান্ট প্রাইভেট সেন্টার — Unified Google Apps Script Backend
 * -------------------------------------------------------------------
 * একসাথে দুটি কাজ করে:
 *  1) আপনার বিদ্যমান Google Sheets মেনু, মাসিক ম্যাট্রিক্স (MMM-yyyy), Fees, Due_List, Cash_Receipt
 *  2) GitHub Pages + Firebase ওয়েব অ্যাপের জন্য নিরাপদ Web App API (doPost)
 *
 * নিরাপত্তা:
 *  - BulkSMSBD API Key ও Sender ID কোডে হার্ডকোড করা নেই;
 *    Project Settings -> Script Properties-এ সংরক্ষণ করুন।
 */

var CONFIG = {
  STUDENT_SHEET: 'Students',
  QR_FOLDER_NAME: 'Brilliant_Student_QRs',
  RECEIPT_FOLDER_NAME: 'Brilliant_Fee_Receipts',
  SMS_ENABLED: true,
  INSTITUTE_NAME: 'ব্রিলিয়ান্ট প্রাইভেট সেন্টার',
  RECEIPT_HEADER_NAME: 'ব্রিলিয়ান্ট একাডেমিক প্রাইভেট অ্যান্ড কোচিং সেন্টার',
  CUTOFF_HOUR: null, // সময়সীমা বন্ধ করা আছে — যখন খুশি QR স্ক্যান করা যাবে
  CUTOFF_MINUTE: 0,
  AUTO_ABSENT_SMS: false
};

var BULKSMS_SINGLE_URL = 'https://bulksmsbd.net/api/smsapi';
var BULKSMS_MANY_URL = 'https://bulksmsbd.net/api/smsapimany';

/**
 * প্রথমবার Apps Script এডিটর থেকে একবার রান করুন:
 * 1) Script Properties-এর টেমপ্লেট কী তৈরি করবে
 * 2) শিট ও ড্রাইভ ফোল্ডার প্রস্তুত করবে
 * 3) মাসের শেষ দিন চেক করার দৈনিক ট্রিগার সেট করবে
 */
function setupProjectOnce() {
  var props = PropertiesService.getScriptProperties();
  var defaults = {
    BULKSMSBD_API_KEY: props.getProperty('BULKSMSBD_API_KEY') || 'PASTE_NEW_BULKSMSBD_API_KEY',
    BULKSMSBD_SENDER_ID: props.getProperty('BULKSMSBD_SENDER_ID') || 'PASTE_YOUR_SENDER_ID',
    APP_CLIENT_TOKEN: props.getProperty('APP_CLIENT_TOKEN') || 'CHANGE_THIS_SHARED_SECRET',
    COACHING_NAME_BN: props.getProperty('COACHING_NAME_BN') || CONFIG.INSTITUTE_NAME
  };
  props.setProperties(defaults, false);

  setupStudentsSheetAndRules();
  setupFeeModuleSheets();
  createMonthSheet();
  getOrCreateReceiptsMonthFolder_(Utilities.formatDate(new Date(), 'Asia/Dhaka', 'yyyy-MM'));

  // প্রতিদিন রাত ৮টায় মাস শেষের SMS চেক ট্রিগার
  var triggers = ScriptApp.getProjectTriggers();
  var hasMonthEnd = triggers.some(function(t) {
    return t.getHandlerFunction() === 'sendCurrentMonthSummarySms';
  });
  if (!hasMonthEnd) {
    ScriptApp.newTrigger('sendCurrentMonthSummarySms')
      .timeBased()
      .everyDays(1)
      .atHour(20)
      .create();
  }
}

// ==================== MENU & SHEET SETUP ====================

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('🎓 কোচিং ম্যানেজমেন্ট')
    .addItem('➕ নতুন শিক্ষার্থী ভর্তি ফর্ম', 'openAdmissionModal')
    .addItem('📅 মাসিক হাজিরা শিট তৈরি/সিঙ্ক করুন', 'buildMonthlyAttendanceSheet')
    .addItem('📲 QR / ID দিয়ে হাজিরা দিন', 'openQrAttendanceModal')
    .addItem('📷 ক্যামেরা QR স্ক্যানার', 'openCameraScannerModal')
    .addItem('⏰ অনুপস্থিত (A) মার্ক (SMS ছাড়া)', 'markAbsentInCurrentMonthNoSms')
    .addItem('📨 মাসিক হাজিরা SMS টেস্ট', 'testSendCurrentMonthSummarySms')
    .addSeparator()
    .addItem('💰 বেতন ও রিসিট শিট সেটআপ', 'setupFeeModuleSheets')
    .addItem('⚙️ শিট রুল ও ফোল্ডার সেটআপ', 'setupStudentsSheetAndRules')
    .addToUi();
}

function openAdmissionModal() {
  var html = HtmlService.createHtmlOutputFromFile('AdmissionForm')
    .setWidth(460)
    .setHeight(560);
  SpreadsheetApp.getUi().showModalDialog(html, 'নতুন শিক্ষার্থী ভর্তি - ' + CONFIG.INSTITUTE_NAME);
}

function openQrAttendanceModal() {
  var html = HtmlService.createHtmlOutputFromFile('QrAttendanceModal')
    .setWidth(500)
    .setHeight(430);
  SpreadsheetApp.getUi().showModalDialog(html, 'QR স্ক্যান / হাজিরা ও ছুটি (L)');
}

function openCameraScannerModal() {
  var html = HtmlService.createHtmlOutputFromFile('Scanner')
    .setWidth(440)
    .setHeight(520);
  SpreadsheetApp.getUi().showModalDialog(html, 'ক্যামেরা QR স্ক্যানার (P)');
}

function getTargetSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(CONFIG.STUDENT_SHEET);
  if (!sh) {
    sh = ss.insertSheet(CONFIG.STUDENT_SHEET);
  }
  if (sh.getLastRow() === 0) {
    sh.appendRow([
      'Student_ID', 'Student_Name', 'Class', 'Guardian_Name', 'Guardian_Phone',
      'Admission_Date', 'Status', 'Notes', 'QR_URL', 'Group'
    ]);
    sh.getRange(1, 1, 1, 10).setFontWeight('bold').setBackground('#f1f5f9');
  }
  return sh;
}

function setupStudentsSheetAndRules() {
  var sheet = getTargetSheet_();
  var maxRows = Math.max(sheet.getMaxRows(), 200);
  if (sheet.getMaxRows() < maxRows) {
    sheet.insertRowsAfter(sheet.getMaxRows(), maxRows - sheet.getMaxRows());
  }

  var statusRange = sheet.getRange('G2:G' + maxRows);
  var rule = SpreadsheetApp.newDataValidation()
    .requireValueInList(['Active', 'Inactive'], true)
    .setAllowInvalid(false)
    .build();
  statusRange.setDataValidation(rule);

  var cfRange = sheet.getRange('A2:J' + maxRows);
  var filteredRules = sheet.getConditionalFormatRules().filter(function(r) {
    var cond = r.getBooleanCondition();
    if (!cond) return true;
    var vals = cond.getCriteriaValues() || [];
    return !vals.some(function(v) {
      return String(v).indexOf('$G2="Inactive"') !== -1;
    });
  });

  var inactiveRule = SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=$G2="Inactive"')
    .setBackground('#C62828')
    .setFontColor('#FFFFFF')
    .setRanges([cfRange])
    .build();

  filteredRules.unshift(inactiveRule);
  sheet.setConditionalFormatRules(filteredRules);

  getOrCreateQrFolder_();
  return sheet;
}

// ==================== WEB APP API (GitHub Pages Frontend) ====================

function doGet(e) {
  var params = (e && e.parameter) ? e.parameter : {};
  if (params.view === 'scanner') {
    return HtmlService.createHtmlOutputFromFile('Scanner')
      .setTitle('QR হাজিরা স্ক্যানার - ' + CONFIG.INSTITUTE_NAME)
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }
  var qrParam = params.qr || params.id || '';
  if (!qrParam) {
    return jsonOut_({
      ok: true,
      service: 'Brilliant Coaching GAS Backend',
      time: new Date().toISOString()
    });
  }
  var res = markPresentInCurrentMonth(qrParam);
  if (params.format === 'json') {
    return jsonOut_(res);
  }
  return ContentService.createTextOutput((res && res.msg) ? res.msg : String(res));
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonOut_({ ok: false, message: 'Empty POST body' });
    }

    var req = JSON.parse(e.postData.contents);
    var expectedToken = getProp_('APP_CLIENT_TOKEN', '');
    if (
      expectedToken &&
      expectedToken !== 'CHANGE_THIS_SHARED_SECRET' &&
      req.clientToken !== expectedToken
    ) {
      return jsonOut_({ ok: false, message: 'Unauthorized clientToken' });
    }

    var action = req.action || '';
    switch (action) {
      case 'ping':
        return jsonOut_({
          ok: true,
          message: 'Connected to Google Apps Script',
          sheetId: SpreadsheetApp.getActiveSpreadsheet().getId()
        });

      case 'sendAdmissionSms':
        return jsonOut_(handleAdmissionSmsApi_(req.student, req.coachingNameBn));

      case 'sendPaymentSms':
        return jsonOut_(handlePaymentSmsApi_(req.payment, req.coachingNameBn, req.coachingPhone));

      case 'sendMonthlyAttendanceSms':
        return jsonOut_(
          handleMonthlyAttendanceSmsApi_(
            req.monthKey,
            req.totalClassDays,
            req.studentsSummary,
            Boolean(req.dryRun),
            req.coachingNameBn
          )
        );

      case 'syncStudent':
        return jsonOut_(syncStudentFromWeb_(req.student));

      case 'pullStudents':
        return jsonOut_(pullAllStudentsFromSheet_());

      case 'updateStudentStatus':
        return jsonOut_(updateStudentStatusFromWeb_(req.studentId, req.status));

      case 'deleteStudent':
        return jsonOut_(deleteStudentFromWeb_(req.studentId));

      case 'syncAttendance':
        return jsonOut_(syncAttendanceFromWeb_(req.attendance));

      case 'pullAttendance':
        return jsonOut_(pullAttendanceForDateFromSheet_(req.dateKey));

      case 'pullMonthAttendance':
        return jsonOut_(pullMonthAttendanceForMonthFromSheet_(req.monthKey));

      case 'syncPayment':
        return jsonOut_(syncPaymentFromWeb_(req.payment));

      case 'deletePayment':
        return jsonOut_(deletePaymentFromWeb_(req.receiptNo, req.ledger));

      case 'updateLedger':
        return jsonOut_(updateLedgerInSheet_(req.ledger, req.student));

      case 'updateFeeRates':
        return jsonOut_(updateFeeRatesFromWeb_(req.feeItems));

      case 'syncExamMatrix':
        return jsonOut_(syncExamMatrixFromWeb_(req));

      case 'uploadReceiptPdf':
        return jsonOut_(uploadReceiptPdf_(req));

      default:
        return jsonOut_({ ok: false, message: 'Unknown action: ' + action });
    }
  } catch (err) {
    return jsonOut_({ ok: false, message: err && err.message ? err.message : String(err) });
  }
}

// ==================== ADMISSION & QR ====================

function addStudentWithConfirmation(data) {
  var sheet = setupStudentsSheetAndRules();
  var studentName = String(data.studentName || '').trim();
  var studentClass = String(data.studentClass || '').trim();

  if (!studentName || !studentClass) {
    return { success: false, message: 'শিক্ষার্থীর নাম এবং শ্রেণি আবশ্যক।' };
  }

  var year = data.year || new Date().getFullYear();
  var studentId = generateClassStudentId_(sheet, studentClass, year);
  var guardianName = String(data.guardianName || '').trim();
  var guardianPhone = normalizePhone_(data.guardianPhone || '');
  var admissionDate = data.admissionDate ? new Date(data.admissionDate) : new Date();
  var status = 'Active';
  var notes = String(data.notes || '').trim();
  var groupName = String(data.studentGroup || data.group || 'সাধারণ').trim();
  if (['৬ষ্ঠ', '৭ম', '৮ম'].indexOf(studentClass) !== -1) {
    groupName = 'সাধারণ';
  }
  var monthlyFee = getStandardMonthlyFee_(studentClass, groupName);
  var qrUrl = generateAndSaveStudentQr_(studentId, studentName, studentClass);

  var rowNumber = sheet.getLastRow() + 1;
  var rowValues = [
    studentId, studentName, studentClass, guardianName, guardianPhone,
    admissionDate, status, notes, qrUrl, groupName
  ];
  sheet.getRange(rowNumber, 1, 1, rowValues.length).setValues([rowValues]);

  var classLabel = groupName && groupName !== 'সাধারণ'
    ? (studentClass + ' - ' + groupName)
    : studentClass;

  var smsStatus = 'SMS পাঠানো হয়নি';
  if (CONFIG.SMS_ENABLED && guardianPhone) {
    var msg =
      getProp_('COACHING_NAME_BN', CONFIG.INSTITUTE_NAME) + ' এ স্বাগতম! ' +
      studentName + ' (' + classLabel + ') এর ভর্তি সম্পন্ন হয়েছে। ' +
      'ID: ' + studentId + '। মাসিক বেতন: ' + monthlyFee + ' টাকা।';
    var res = sendBulkSmsBd_(guardianPhone, msg);
    smsStatus = res.success ? 'SMS সফলভাবে পাঠানো হয়েছে' : ('SMS ত্রুটি: ' + res.responseText);
  }

  return {
    success: true,
    message: 'ভর্তি সম্পন্ন! ID: ' + studentId + ' | বেতন: ' + monthlyFee + ' ৳ | ' + smsStatus,
    studentId: studentId,
    monthlyFee: monthlyFee,
    qrUrl: qrUrl
  };
}

function syncStudentFromWeb_(student) {
  if (!student || !student.studentId) return { ok: false, message: 'Invalid student' };
  var sheet = setupStudentsSheetAndRules();

  // ডুপ্লিকেট চেক
  var lastRow = sheet.getLastRow();
  if (lastRow >= 2) {
    var ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues().flat();
    if (ids.indexOf(student.studentId) !== -1) {
      return { ok: true, duplicate: true };
    }
  }

  var qrUrl = '';
  try {
    qrUrl = generateAndSaveStudentQr_(student.studentId, student.name, student.classCode);
  } catch (e) {
    qrUrl = '';
  }

  sheet.appendRow([
    student.studentId,
    student.name,
    student.classCode,
    student.guardianName,
    normalizePhone_(student.guardianPhone),
    student.admissionDate || new Date(),
    student.status || 'Active',
    student.notes || '',
    qrUrl,
    student.groupCode || 'সাধারণ'
  ]);

  return { ok: true, qrUrl: qrUrl };
}

function deleteStudentFromWeb_(studentId) {
  var id = String(studentId || '').trim();
  if (!id) return { ok: false, message: 'Invalid studentId' };
  var sheet = getTargetSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return { ok: true, deleted: false };

  var ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues().flat();
  var deleted = false;
  for (var i = ids.length - 1; i >= 0; i--) {
    if (String(ids[i] || '').trim().toUpperCase() === id.toUpperCase()) {
      sheet.deleteRow(i + 2);
      deleted = true;
    }
  }
  return { ok: true, deleted: deleted };
}

function updateStudentStatusFromWeb_(studentId, status) {
  var id = String(studentId || '').trim().toUpperCase();
  if (!id) return { ok: false, message: 'Invalid studentId' };
  var nextStatus = String(status || '').toLowerCase() === 'inactive' ? 'Inactive' : 'Active';
  var sheet = setupStudentsSheetAndRules();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return { ok: false, message: 'Students sheet is empty' };

  var ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues().flat();
  var idx = ids.findIndex(function(v) { return String(v || '').trim().toUpperCase() === id; });
  if (idx === -1) return { ok: false, message: id + ' not found in Students sheet' };

  sheet.getRange(idx + 2, 7).setValue(nextStatus);
  return { ok: true, studentId: id, status: nextStatus };
}

function pullAllStudentsFromSheet_() {
  var sheet = getTargetSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) {
    return { ok: true, sheetExists: true, students: [] };
  }

  var numCols = Math.max(sheet.getLastColumn(), 10);
  var rows = sheet.getRange(2, 1, lastRow - 1, numCols).getValues();
  var students = [];

  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var sid = String(r[0] || '').trim();
    var name = String(r[1] || '').trim();
    if (!sid || !name) continue;

    var cls = String(r[2] || '').trim();
    var grp = String(r[9] || 'সাধারণ').trim();
    if (['৬ষ্ঠ', '৭ম', '৮ম'].indexOf(cls) !== -1) grp = 'সাধারণ';

    var admVal = r[5];
    var admDate = '';
    if (admVal instanceof Date && !isNaN(admVal.getTime())) {
      admDate = Utilities.formatDate(admVal, 'Asia/Dhaka', 'yyyy-MM-dd');
    } else if (admVal) {
      admDate = String(admVal).trim();
    }

    students.push({
      studentId: sid,
      name: name,
      classCode: cls,
      groupCode: grp,
      monthlyFee: getStandardMonthlyFee_(cls, grp),
      guardianName: String(r[3] || '').trim(),
      guardianPhone: normalizePhone_(r[4] || ''),
      admissionDate: admDate,
      status: String(r[6] || 'Active').trim() === 'Inactive' ? 'Inactive' : 'Active',
      notes: String(r[7] || '').trim(),
      qrUrl: String(r[8] || '').trim()
    });
  }

  return { ok: true, sheetExists: true, students: students };
}

function generateClassStudentId_(sheet, studentClass, year) {
  var classCode = extractClassCode_(studentClass);
  var prefix = 'STD-' + year + '-' + classCode;

  var maxSerial = 0;
  var lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    var ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues().flat();
    ids.forEach(function(id) {
      var strId = String(id || '').trim();
      if (strId.indexOf(prefix) === 0) {
        var suffix = strId.slice(prefix.length);
        var num = parseInt(suffix, 10);
        if (!isNaN(num) && num > maxSerial) {
          maxSerial = num;
        }
      }
    });
  }

  return prefix + String(maxSerial + 1).padStart(2, '0');
}

function extractClassCode_(classInput) {
  var banglaMap = {
    '৬': '06', 'ষষ্ঠ': '06',
    '৭': '07', 'সপ্তম': '07',
    '৮': '08', 'অষ্টম': '08',
    '৯': '09', 'নবম': '09',
    '১০': '10', 'দশম': '10',
    'পরীক্ষার্থী': '11'
  };

  var text = String(classInput || '').trim();
  for (var key in banglaMap) {
    if (text.indexOf(key) !== -1) return banglaMap[key];
  }
  var digits = text.replace(/\D/g, '');
  if (!digits) return '00';
  return digits.padStart(2, '0').slice(-2);
}

function generateAndSaveStudentQr_(studentId, studentName, studentClass) {
  var folder = getOrCreateQrFolder_();
  var payload = encodeURIComponent(
    JSON.stringify({ id: studentId, name: studentName, class: studentClass })
  );
  var qrApiUrl = 'https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=' + payload;
  var response = UrlFetchApp.fetch(qrApiUrl, { muteHttpExceptions: true });
  if (response.getResponseCode() !== 200) {
    throw new Error('QR কোড তৈরি করা যায়নি।');
  }

  var fileName = studentId + '.png';
  var blob = response.getBlob().setName(fileName);
  var existingFiles = folder.getFilesByName(fileName);
  while (existingFiles.hasNext()) {
    existingFiles.next().setTrashed(true);
  }
  var file = folder.createFile(blob);
  return file.getUrl();
}

function getOrCreateQrFolder_() {
  var folders = DriveApp.getFoldersByName(CONFIG.QR_FOLDER_NAME);
  if (folders.hasNext()) return folders.next();
  return DriveApp.createFolder(CONFIG.QR_FOLDER_NAME);
}

// ==================== MONTHLY MATRIX ATTENDANCE ====================

function getCurrentYearMonth_() {
  var tz = 'Asia/Dhaka';
  var now = new Date();
  return {
    year: Number(Utilities.formatDate(now, tz, 'yyyy')),
    month: Number(Utilities.formatDate(now, tz, 'M')),
    day: Number(Utilities.formatDate(now, tz, 'd')),
    hour: Number(Utilities.formatDate(now, tz, 'H')),
    minute: Number(Utilities.formatDate(now, tz, 'm'))
  };
}

function getMonthTabName_(year, month) {
  var shortMonths = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
  ];
  var idx = Number(month) - 1;
  return (shortMonths[idx] || 'Jan') + '-' + Number(year);
}

function createMonthSheet(year, month) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var cur = getCurrentYearMonth_();
  var y = Number(year) || cur.year;
  var m = Number(month) || cur.month;
  var tabName = getMonthTabName_(y, m);
  var days = new Date(y, m, 0).getDate();

  var sh = ss.getSheetByName(tabName) || ss.insertSheet(tabName);
  sh.clear();

  var header = ['Student_ID', 'Student_Name', 'Class'];
  for (var d = 1; d <= days; d++) header.push(String(d).padStart(2, '0'));
  header.push('Present', 'Absent', 'Leave');
  sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');

  var activeList = getActiveStudentsForSheet_();
  if (activeList.length > 0) {
    var lastDayCol = colNumToLetter_(3 + days);
    var pStart = colNumToLetter_(4 + days);
    var lEnd = colNumToLetter_(6 + days);

    var rows = activeList.map(function(st, i) {
      var r = i + 2;
      var range = 'D' + r + ':' + lastDayCol + r;
      return [st.id, st.name, st.cls].concat(
        new Array(days).fill(''),
        [
          '=COUNTIF(' + range + ',"P")',
          '=COUNTIF(' + range + ',"A")',
          '=COUNTIF(' + range + ',"L")'
        ]
      );
    });
    sh.getRange(2, 1, rows.length, 6 + days).setValues(rows);

    var grid = sh.getRange('D2:' + lastDayCol + (1 + rows.length));
    sh.setConditionalFormatRules([
      SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo('P').setBackground('#00B050').setFontColor('#ffffff').setRanges([grid]).build(),
      SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo('A').setBackground('#FF0000').setFontColor('#ffffff').setRanges([grid]).build(),
      SpreadsheetApp.newConditionalFormatRule().whenTextEqualTo('L').setBackground('#00B0F0').setFontColor('#ffffff').setRanges([grid]).build()
    ]);
    sh.getRange(pStart + '1:' + lEnd + '1').setBackground('#e2e8f0');
  }

  sh.setFrozenColumns(3);
  return tabName + ' তৈরি হয়েছে (' + activeList.length + ' জন Active শিক্ষার্থী)।';
}

function buildMonthlyAttendanceSheet() {
  var cur = getCurrentYearMonth_();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tabName = getMonthTabName_(cur.year, cur.month);
  var sh = ss.getSheetByName(tabName);
  if (!sh) {
    return createMonthSheet(cur.year, cur.month);
  }
  syncStudentsToMonthSheet_(ss, sh, cur.year, cur.month);
  applyAttendanceColors_(sh);
  return tabName + ' শিট আপডেট সম্পন্ন হয়েছে।';
}

function syncStudentsToMonthSheet_(ss, sh, year, month) {
  var stuSheet = getTargetSheet_();
  if (!stuSheet || stuSheet.getLastRow() < 2) return;

  var daysInMonth = new Date(year, month, 0).getDate();
  var totalCols = 3 + daysInMonth;
  var activeStudents = getActiveStudentsForSheet_();

  var existingLastRow = sh.getLastRow();
  var existingMap = {};
  if (existingLastRow >= 2) {
    var existingData = sh.getRange(2, 1, existingLastRow - 1, totalCols).getValues();
    for (var r = 0; r < existingData.length; r++) {
      var eid = String(existingData[r][0] || '').trim().toUpperCase();
      if (eid) existingMap[eid] = existingData[r];
    }
  }

  var finalRows = [];
  for (var i = 0; i < activeStudents.length; i++) {
    var st = activeStudents[i];
    var prev = existingMap[String(st.id).trim().toUpperCase()];
    if (prev) {
      prev[0] = st.id;
      prev[1] = st.name;
      prev[2] = st.cls;
      finalRows.push(prev.slice(0, totalCols));
    } else {
      var newRow = new Array(totalCols).fill('');
      newRow[0] = st.id;
      newRow[1] = st.name;
      newRow[2] = st.cls;
      finalRows.push(newRow);
    }
  }

  if (existingLastRow >= 2) {
    sh.getRange(2, 1, existingLastRow - 1, totalCols).clearContent();
  }
  if (finalRows.length > 0) {
    sh.getRange(2, 1, finalRows.length, totalCols).setValues(finalRows);

    // Ensure Present/Absent/Leave COUNTIF formulas exist when summary columns are present
    var headers = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), totalCols)).getValues()[0];
    if (headers.indexOf('Present') !== -1) {
      var lastDayCol = colNumToLetter_(totalCols);
      var formulaRows = [];
      for (var f = 0; f < finalRows.length; f++) {
        var rNum = f + 2;
        var rng = 'D' + rNum + ':' + lastDayCol + rNum;
        formulaRows.push([
          '=COUNTIF(' + rng + ',"P")',
          '=COUNTIF(' + rng + ',"A")',
          '=COUNTIF(' + rng + ',"L")'
        ]);
      }
      sh.getRange(2, totalCols + 1, finalRows.length, 3).setFormulas(formulaRows);
    }
  }
}

function syncAttendanceFromWeb_(att) {
  if (!att || !att.studentId || !att.date) return { ok: false, message: 'Invalid attendance' };
  var parts = String(att.date).split('-');
  var year = Number(parts[0]);
  var month = Number(parts[1]);
  var day = Number(parts[2]);
  var tabName = getMonthTabName_(year, month);
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  // Ensure student exists in Students tab so syncStudentsToMonthSheet_ includes them
  var stuSheet = getTargetSheet_();
  var stuLastRow = stuSheet.getLastRow();
  var stuIds = stuLastRow >= 2
    ? stuSheet.getRange(2, 1, stuLastRow - 1, 1).getValues().flat().map(function(v) { return String(v || '').trim().toUpperCase(); })
    : [];
  if (stuIds.indexOf(String(att.studentId).trim().toUpperCase()) === -1) {
    stuSheet.appendRow([
      att.studentId,
      att.studentName || att.studentId,
      att.classCode || '',
      '',
      normalizePhone_(att.guardianPhone || ''),
      att.date,
      'Active',
      '',
      '',
      att.groupCode || 'সাধারণ'
    ]);
  }

  var sh = ss.getSheetByName(tabName);
  if (!sh) {
    createMonthSheet(year, month);
    sh = ss.getSheetByName(tabName);
  } else {
    syncStudentsToMonthSheet_(ss, sh, year, month);
  }

  var lastRow = sh.getLastRow();
  if (lastRow < 2) return { ok: false, message: 'No students in ' + tabName };

  var ids = sh.getRange(2, 1, lastRow - 1, 1).getValues().flat();
  var rowIdx = ids.findIndex(function(v) {
    return String(v || '').trim().toUpperCase() === String(att.studentId).trim().toUpperCase();
  });
  if (rowIdx === -1) return { ok: false, message: att.studentId + ' not found in ' + tabName };

  var mark = String(att.status || 'P').toUpperCase();
  if (mark === 'PRESENT') mark = 'P';
  var cell = sh.getRange(rowIdx + 2, 3 + day);
  cell.setValue(mark);
  styleAttendanceCell_(cell, mark);
  return { ok: true, tabName: tabName };
}

function pullMonthAttendanceForMonthFromSheet_(monthKey) {
  var parts = String(monthKey || '').split('-');
  var cur = getCurrentYearMonth_();
  var year = parts.length === 2 ? Number(parts[0]) : cur.year;
  var month = parts.length === 2 ? Number(parts[1]) : cur.month;
  var paddedMonth = String(month).padStart(2, '0');
  var normalizedMonthKey = year + '-' + paddedMonth;
  var tabName = getMonthTabName_(year, month);
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tabName);

  if (!sh || sh.getLastRow() < 2) {
    return { ok: true, tabName: tabName, monthKey: normalizedMonthKey, records: [] };
  }

  var daysInMonth = new Date(year, month, 0).getDate();
  var lastRow = sh.getLastRow();
  var data = sh.getRange(2, 1, lastRow - 1, 3 + daysInMonth).getValues();
  var records = [];

  for (var r = 0; r < data.length; r++) {
    var sid = String(data[r][0] || '').trim();
    var sName = String(data[r][1] || '').trim();
    var sClass = String(data[r][2] || '').trim();
    if (!sid) continue;

    for (var d = 1; d <= daysInMonth; d++) {
      var val = String(data[r][2 + d] || '').trim().toUpperCase();
      if (val === 'P' || val === 'A' || val === 'L') {
        records.push({
          studentId: sid,
          studentName: sName,
          classCode: sClass,
          date: normalizedMonthKey + '-' + String(d).padStart(2, '0'),
          month: normalizedMonthKey,
          status: val
        });
      }
    }
  }

  return {
    ok: true,
    tabName: tabName,
    monthKey: normalizedMonthKey,
    records: records
  };
}

function pullAttendanceForDateFromSheet_(dateKey) {
  var parts = String(dateKey || '').split('-');
  if (parts.length !== 3) {
    var cur = getCurrentYearMonth_();
    parts = [String(cur.year), String(cur.month).padStart(2, '0'), String(cur.day).padStart(2, '0')];
  }
  var year = Number(parts[0]);
  var month = Number(parts[1]);
  var day = Number(parts[2]);
  var tabName = getMonthTabName_(year, month);
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(tabName);
  if (!sh || sh.getLastRow() < 2) {
    return { ok: true, tabName: tabName, presentStudents: [] };
  }

  var lastRow = sh.getLastRow();
  var dayCol = 3 + day;
  var infoRows = sh.getRange(2, 1, lastRow - 1, 3).getValues();
  var dayVals = sh.getRange(2, dayCol, lastRow - 1, 1).getValues();
  var presentStudents = [];

  for (var i = 0; i < infoRows.length; i++) {
    var sid = String(infoRows[i][0] || '').trim();
    var mark = String(dayVals[i][0] || '').trim().toUpperCase();
    if (sid && mark === 'P') {
      presentStudents.push({
        studentId: sid,
        studentName: String(infoRows[i][1] || '').trim(),
        classCode: String(infoRows[i][2] || '').trim(),
        status: 'P'
      });
    }
  }

  return { ok: true, tabName: tabName, dateKey: parts.join('-'), presentStudents: presentStudents };
}

function markPresentInCurrentMonth(rawIdOrQr) {
  var studentId = extractStudentId_(rawIdOrQr);
  if (!studentId) return { ok: false, msg: 'অবৈধ QR কোড।' };

  var cur = getCurrentYearMonth_();
  // QR স্ক্যানের সময়সীমা আপাতত বন্ধ রাখা হয়েছে — যেকোনো সময় স্ক্যান করা যাবে।

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tabName = getMonthTabName_(cur.year, cur.month);
  var sh = ss.getSheetByName(tabName);
  if (!sh) {
    createMonthSheet(cur.year, cur.month);
    sh = ss.getSheetByName(tabName);
  } else {
    syncStudentsToMonthSheet_(ss, sh, cur.year, cur.month);
  }

  var lastRow = sh.getLastRow();
  if (lastRow < 2) return { ok: false, msg: tabName + ' শিট খালি।' };

  var ids = sh.getRange(2, 1, lastRow - 1, 1).getValues().flat();
  var rowIdx = ids.findIndex(function(v) {
    return String(v || '').trim().toUpperCase() === studentId;
  });
  if (rowIdx === -1) return { ok: false, msg: studentId + ' (' + tabName + '-এ সক্রিয় নয়)।' };

  var cell = sh.getRange(rowIdx + 2, 3 + cur.day);
  var currentVal = String(cell.getValue() || '').trim().toUpperCase();
  if (currentVal === 'P') return { ok: false, msg: studentId + ' — আজ ইতিমধ্যে স্ক্যান হয়েছে!' };
  if (currentVal === 'L') return { ok: false, msg: studentId + ' — আজ ছুটি (L) মার্ক করা আছে।' };

  cell.setValue('P');
  styleAttendanceCell_(cell, 'P');
  return { ok: true, msg: studentId + ' — ' + cur.day + ' তারিখে P সেট হয়েছে।' };
}

function recordQrPresent(rawIdOrQr) {
  var res = markPresentInCurrentMonth(rawIdOrQr);
  return {
    success: Boolean(res && res.ok),
    message: (res && res.msg) ? res.msg : 'অজানা ত্রুটি।'
  };
}

function setStudentLeaveForDay(rawIdOrQr, dayNum) {
  var studentId = extractStudentId_(rawIdOrQr);
  if (!studentId) return { success: false, message: 'সঠিক Student_ID বা QR দিন।' };

  var cur = getCurrentYearMonth_();
  var day = Number(dayNum);
  var daysInMonth = new Date(cur.year, cur.month, 0).getDate();
  if (!Number.isFinite(day) || day < 1 || day > daysInMonth) {
    return { success: false, message: 'তারিখ ১ থেকে ' + daysInMonth + '-এর মধ্যে হতে হবে।' };
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tabName = getMonthTabName_(cur.year, cur.month);
  var sh = ss.getSheetByName(tabName);
  if (!sh) {
    createMonthSheet(cur.year, cur.month);
    sh = ss.getSheetByName(tabName);
  }
  if (!sh || sh.getLastRow() < 2) return { success: false, message: 'হাজিরা শিট খালি।' };

  var ids = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().flat();
  var idx = ids.findIndex(function(v) {
    return String(v || '').trim().toUpperCase() === studentId;
  });
  if (idx === -1) return { success: false, message: studentId + ' শিক্ষার্থী পাওয়া যায়নি।' };

  var cell = sh.getRange(idx + 2, 3 + day);
  cell.setValue('L');
  styleAttendanceCell_(cell, 'L');
  return { success: true, message: studentId + ' এর ' + day + ' তারিখে ছুটি (L) সেট হয়েছে।' };
}

function markAbsentInCurrentMonthNoSms() {
  var cur = getCurrentYearMonth_();
  var tabName = getMonthTabName_(cur.year, cur.month);
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(tabName);
  var studentSh = getTargetSheet_();
  if (!sh || sh.getLastRow() < 2) return tabName + ' শিট পাওয়া যায়নি।';

  var admissionMap = {};
  if (studentSh && studentSh.getLastRow() >= 2) {
    var sData = studentSh.getRange(2, 1, studentSh.getLastRow() - 1, 6).getValues();
    sData.forEach(function(r) {
      var sid = String(r[0] || '').trim();
      var admDate = parseAdmissionDate_(r[5], cur.year, cur.month);
      if (sid && admDate) admissionMap[sid] = admDate;
    });
  }

  var lastRow = sh.getLastRow();
  var ids = sh.getRange(2, 1, lastRow - 1, 1).getValues().flat();
  var markedCount = 0;

  for (var d = 1; d <= cur.day; d++) {
    var currentCellDate = new Date(cur.year, cur.month - 1, d);
    currentCellDate.setHours(0, 0, 0, 0);
    var dayRange = sh.getRange(2, 3 + d, lastRow - 1, 1);
    var vals = dayRange.getValues();
    var changed = false;

    for (var i = 0; i < ids.length; i++) {
      var sid = String(ids[i] || '').trim();
      if (!sid) continue;
      var admDate = admissionMap[sid];
      if (admDate && currentCellDate < admDate) continue;
      if (!String(vals[i][0] || '').trim()) {
        vals[i][0] = 'A';
        markedCount++;
        changed = true;
      }
    }
    if (changed) dayRange.setValues(vals);
  }

  applyAttendanceColors_(sh);
  return tabName + ': ' + markedCount + 'টি অনুপস্থিত (A) মার্ক করা হয়েছে।';
}

// ==================== FEES, DUE LIST & CASH RECEIPT ====================

function getStandardMonthlyFee_(className, groupName) {
  var cls = String(className || '').trim();
  var grp = String(groupName || '').trim();
  var normalizedGrp = /মানবিক|arts|humanities/i.test(grp) ? 'মানবিক' : (/বিজ্ঞান|science/i.test(grp) ? 'বিজ্ঞান' : 'সাধারণ');
  var normalizedCls = cls;
  if (cls === '6' || cls.indexOf('৬') !== -1) normalizedCls = '৬ষ্ঠ';
  else if (cls === '7' || cls.indexOf('৭') !== -1) normalizedCls = '৭ম';
  else if (cls === '8' || cls.indexOf('৮') !== -1) normalizedCls = '৮ম';
  else if (cls === '9' || cls.indexOf('৯') !== -1) normalizedCls = '৯ম';
  else if (cls === '10' || cls.indexOf('১০') !== -1) normalizedCls = '১০ম';
  else if (cls.indexOf('পরীক্ষার্থী') !== -1 || /candidate/i.test(cls)) normalizedCls = 'পরীক্ষার্থী';

  // Check custom rates saved from the website dashboard
  try {
    var savedJson = getProp_('FEE_RATES_JSON', '');
    if (savedJson) {
      var saved = JSON.parse(savedJson);
      if (saved && saved[normalizedCls] && saved[normalizedCls][normalizedGrp] !== undefined) {
        return Number(saved[normalizedCls][normalizedGrp]);
      }
    }
  } catch (e) {}

  if (normalizedCls === '৬ষ্ঠ') return 400;
  if (normalizedCls === '৭ম') return 400;
  if (normalizedCls === '৮ম') return 450;

  if (normalizedCls === '৯ম') {
    if (normalizedGrp === 'মানবিক') return 450;
    if (normalizedGrp === 'বিজ্ঞান') return 500;
    return 0;
  }

  if (normalizedCls === '১০ম') {
    if (normalizedGrp === 'মানবিক') return 500;
    if (normalizedGrp === 'বিজ্ঞান') return 550;
    return 0;
  }

  if (normalizedCls === 'পরীক্ষার্থী') {
    if (normalizedGrp === 'মানবিক') return 550;
    if (normalizedGrp === 'বিজ্ঞান') return 600;
    return 0;
  }

  return 0;
}

function updateFeeRatesFromWeb_(feeItems) {
  if (!Array.isArray(feeItems) || !feeItems.length) {
    return { ok: false, message: 'No fee items provided' };
  }
  var matrix = {};
  var rows = [];
  for (var i = 0; i < feeItems.length; i++) {
    var it = feeItems[i];
    var cls = String(it.classCode || '').trim();
    var grp = String(it.groupCode || 'সাধারণ').trim();
    var amt = Number(it.amount || 0);
    if (!cls) continue;
    if (!matrix[cls]) matrix[cls] = {};
    matrix[cls][grp] = amt;
    rows.push([cls, grp, amt]);
  }
  PropertiesService.getScriptProperties().setProperty('FEE_RATES_JSON', JSON.stringify(matrix));

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var rateSh = ss.getSheetByName('Fee_Rates') || ss.insertSheet('Fee_Rates');
  rateSh.clear();
  rateSh.appendRow(['Class', 'Group', 'Monthly_Fee']);
  if (rows.length) {
    rateSh.getRange(2, 1, rows.length, 3).setValues(rows);
  }
  rateSh.getRange(1, 1, 1, 3).setFontWeight('bold').setBackground('#f1f5f9');
  return { ok: true, count: rows.length };
}

function setupFeeModuleSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  var rateSh = ss.getSheetByName('Fee_Rates') || ss.insertSheet('Fee_Rates');
  rateSh.clear();
  rateSh.appendRow(['Class', 'Group', 'Monthly_Fee']);
  var rates = [
    ['৬ষ্ঠ', 'সাধারণ', 400],
    ['৭ম', 'সাধারণ', 400],
    ['৮ম', 'সাধারণ', 450],
    ['৯ম', 'বিজ্ঞান', 500],
    ['৯ম', 'মানবিক', 450],
    ['১০ম', 'বিজ্ঞান', 550],
    ['১০ম', 'মানবিক', 500],
    ['পরীক্ষার্থী', 'বিজ্ঞান', 600],
    ['পরীক্ষার্থী', 'মানবিক', 550]
  ];
  rateSh.getRange(2, 1, rates.length, 3).setValues(rates);
  rateSh.getRange(1, 1, 1, 3).setFontWeight('bold').setBackground('#f1f5f9');

  var feeSh = ss.getSheetByName('Fees') || ss.insertSheet('Fees');
  if (feeSh.getLastRow() === 0) {
    feeSh.appendRow([
      'Receipt_No', 'Payment_Date', 'Month', 'Student_ID', 'Student_Name',
      'Class', 'Group', 'Monthly_Fee', 'Previous_Due', 'Total_Payable',
      'Paid_Amount', 'Due_Amount', 'Status', 'Drive_PDF_URL'
    ]);
  }
  feeSh.getRange(1, 1, 1, 14).setFontWeight('bold').setBackground('#f1f5f9').setHorizontalAlignment('center');

  var classRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(['৬ষ্ঠ', '৭ম', '৮ম', '৯ম', '১০ম', 'পরীক্ষার্থী'], true)
    .build();
  feeSh.getRange('F2:F200').setDataValidation(classRule);

  var groupRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(['সাধারণ', 'বিজ্ঞান', 'মানবিক'], true)
    .build();
  feeSh.getRange('G2:G200').setDataValidation(groupRule);

  var studentSh = getTargetSheet_();
  if (studentSh && studentSh.getLastRow() >= 2) {
    var idRange = studentSh.getRange(2, 1, studentSh.getLastRow() - 1, 1);
    var idRule = SpreadsheetApp.newDataValidation().requireValueInRange(idRange, true).build();
    feeSh.getRange('D2:D200').setDataValidation(idRule);
  }

  var dueSh = ss.getSheetByName('Due_List') || ss.insertSheet('Due_List');
  if (dueSh.getLastRow() === 0) {
    dueSh.appendRow([
      'Month', 'Student_ID', 'Student_Name', 'Class', 'Group', 'Guardian_Phone', 'Due_Amount'
    ]);
  }
  dueSh.getRange(1, 1, 1, 7).setFontWeight('bold').setBackground('#fee2e2').setHorizontalAlignment('center');

  buildCashReceiptLayout_(ss);
  return 'Fee_Rates, Fees, Due_List এবং Cash_Receipt শিট প্রস্তুত হয়েছে।';
}

function handleFeeSheetEdit_(e) {
  var sh = e.range.getSheet();
  var row = e.range.getRow();
  var col = e.range.getColumn();
  if (row < 2) return;

  // Student_ID (D=4), Class (F=6), Group (G=7), Previous_Due (I=9), Paid_Amount (K=11) এডিট হলে
  if ([4, 6, 7, 9, 11].indexOf(col) === -1) return;

  var rowVals = sh.getRange(row, 1, 1, 13).getValues()[0];
  var sid = String(rowVals[3] || '').trim();

  if (col === 4 && sid) {
    var stSh = getTargetSheet_();
    if (stSh.getLastRow() >= 2) {
      var stRows = stSh.getRange(2, 1, stSh.getLastRow() - 1, 10).getValues();
      var st = stRows.find(function(r) { return String(r[0] || '').trim() === sid; });
      if (st) {
        rowVals[4] = st[1];
        rowVals[5] = st[2];
        rowVals[6] = st[9] || 'সাধারণ';
        sh.getRange(row, 5, 1, 3).setValues([[rowVals[4], rowVals[5], rowVals[6]]]);
      }
    }
  }

  var monthlyFee = getStandardMonthlyFee_(rowVals[5], rowVals[6]);
  var prevDue = Number(rowVals[8] || 0);
  var totalPayable = monthlyFee + prevDue;
  var paid = Number(rowVals[10] || 0);
  var due = Math.max(0, totalPayable - paid);
  var status = due === 0 ? 'Paid' : (paid > 0 ? 'Partial' : 'Due');

  sh.getRange(row, 8).setValue(monthlyFee);
  sh.getRange(row, 10).setValue(totalPayable);
  sh.getRange(row, 12, 1, 2).setValues([[due, status]]);
}

function syncPaymentFromWeb_(payment) {
  if (!payment || !payment.receiptNo) return { ok: false, message: 'Invalid payment' };
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var feeSh = ss.getSheetByName('Fees');
  if (!feeSh) {
    setupFeeModuleSheets();
    feeSh = ss.getSheetByName('Fees');
  }

  feeSh.appendRow([
    payment.receiptNo,
    payment.paidDate,
    payment.monthKey,
    payment.studentId,
    payment.studentName,
    payment.classCode,
    payment.groupCode || 'সাধারণ',
    payment.monthlyFee,
    payment.previousPaid || 0,
    payment.monthlyFee,
    payment.paidNow,
    payment.dueAmount,
    payment.dueAmount === 0 ? 'Paid' : 'Partial',
    payment.driveFileUrl || ''
  ]);

  updateDueListRow_(ss, payment);
  renderCashReceipt(payment.receiptNo);
  return { ok: true };
}

function deletePaymentFromWeb_(receiptNo, ledger) {
  var rcp = String(receiptNo || '').trim();
  if (!rcp) return { ok: false, message: 'Invalid receiptNo' };
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var feeSh = ss.getSheetByName('Fees');
  var deleted = false;
  if (feeSh && feeSh.getLastRow() >= 2) {
    var ids = feeSh.getRange(2, 1, feeSh.getLastRow() - 1, 1).getValues().flat();
    for (var i = ids.length - 1; i >= 0; i--) {
      if (String(ids[i] || '').trim() === rcp) {
        feeSh.deleteRow(i + 2);
        deleted = true;
      }
    }
  }
  if (ledger) {
    updateDueListRow_(ss, {
      monthKey: ledger.monthKey,
      studentId: ledger.studentId,
      studentName: ledger.studentName,
      classCode: ledger.classCode,
      groupCode: ledger.groupCode,
      dueAmount: ledger.dueAmount
    });
  }
  return { ok: true, deleted: deleted };
}

function updateLedgerInSheet_(ledger, student) {
  if (!ledger || !ledger.studentId || !ledger.monthKey) return { ok: false, message: 'Invalid ledger' };
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  updateDueListRow_(ss, {
    monthKey: ledger.monthKey,
    studentId: ledger.studentId,
    studentName: ledger.studentName || (student && student.name) || '',
    classCode: ledger.classCode || (student && student.classCode) || '',
    groupCode: ledger.groupCode || (student && student.groupCode) || 'সাধারণ',
    guardianPhone: (student && student.guardianPhone) || '',
    dueAmount: ledger.dueAmount
  });
  return { ok: true };
}

function updateDueListRow_(ss, payment) {
  var dueSh = ss.getSheetByName('Due_List');
  if (!dueSh) return;
  var lastRow = dueSh.getLastRow();
  var foundRow = -1;
  if (lastRow >= 2) {
    var rows = dueSh.getRange(2, 1, lastRow - 1, 2).getValues();
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i][0]) === String(payment.monthKey) && String(rows[i][1]) === String(payment.studentId)) {
        foundRow = i + 2;
        break;
      }
    }
  }

  if (Number(payment.dueAmount) <= 0) {
    if (foundRow !== -1) dueSh.deleteRow(foundRow);
    return;
  }

  var rowData = [
    payment.monthKey,
    payment.studentId,
    payment.studentName,
    payment.classCode,
    payment.groupCode || 'সাধারণ',
    payment.guardianPhone || '',
    payment.dueAmount
  ];
  if (foundRow !== -1) {
    dueSh.getRange(foundRow, 1, 1, 7).setValues([rowData]);
  } else {
    dueSh.appendRow(rowData);
  }
}

function buildCashReceiptLayout_(ss) {
  var rSh = ss.getSheetByName('Cash_Receipt') || ss.insertSheet('Cash_Receipt');
  rSh.clear();
  rSh.setShowGridLines(false);

  rSh.getRange('B2:F2').merge().setValue(CONFIG.RECEIPT_HEADER_NAME)
    .setFontSize(14).setFontWeight('bold').setHorizontalAlignment('center')
    .setBackground('#0f172a').setFontColor('#ffffff');

  rSh.getRange('B3:F3').merge().setValue('ক্যাশ রসিদ (CASH RECEIPT)')
    .setFontSize(11).setFontWeight('bold').setHorizontalAlignment('center')
    .setBackground('#e2e8f0').setFontColor('#0f172a');

  rSh.getRange('B5').setValue('রসিদ নং:').setFontWeight('bold');
  rSh.getRange('C5').setValue('').setBackground('#fef9c3').setFontWeight('bold');
  rSh.getRange('E5').setValue('তারিখ:').setFontWeight('bold');
  rSh.getRange('F5').setValue('').setNumberFormat('dd/mm/yyyy');

  var labels = [
    ['শিক্ষার্থীর নাম:', 'C7', 'মাস:', 'F7'],
    ['আইডি নং:', 'C8', 'শ্রেণি ও বিভাগ:', 'F8'],
    ['মাসিক বেতন:', 'C10', 'পূর্বে জমা:', 'F10'],
    ['মোট প্রদেয়:', 'C11', 'এখন জমা:', 'F11'],
    ['অবশিষ্ট বকেয়া:', 'C12', 'স্ট্যাটাস:', 'F12']
  ];

  labels.forEach(function(item) {
    var rNum = Number(item[1].replace(/\D/g, ''));
    rSh.getRange('B' + rNum).setValue(item[0]).setFontWeight('bold');
    rSh.getRange(item[1]).setValue('');
    rSh.getRange('E' + rNum).setValue(item[2]).setFontWeight('bold');
    rSh.getRange(item[3]).setValue('');
  });

  rSh.getRange('B5:F13').setBorder(true, true, true, true, true, true, '#cbd5e1', SpreadsheetApp.BorderStyle.SOLID);
  rSh.getRange('B15').setValue('আদায়কারীর স্বাক্ষর: ______________________').setFontWeight('bold');
  rSh.getRange('E15').setValue('অভিভাবকের স্বাক্ষর: ______________________').setFontWeight('bold');
}

function renderCashReceipt(receiptNo) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var rSh = ss.getSheetByName('Cash_Receipt');
  var feeSh = ss.getSheetByName('Fees');
  if (!rSh || !feeSh) return;

  var target = String(receiptNo || rSh.getRange('C5').getValue() || '').trim();
  rSh.getRange('C5').setValue(target);
  if (!target || feeSh.getLastRow() < 2) return;

  var rows = feeSh.getRange(2, 1, feeSh.getLastRow() - 1, 13).getValues();
  var found = rows.find(function(r) { return String(r[0] || '').trim() === target; });
  if (!found) return;

  rSh.getRange('F5').setValue(found[1] || new Date());
  rSh.getRange('C7').setValue(found[4] || '');
  rSh.getRange('F7').setValue(found[2] || '');
  rSh.getRange('C8').setValue(found[3] || '');
  rSh.getRange('F8').setValue(found[6] && found[6] !== 'সাধারণ' ? (found[5] + ' (' + found[6] + ')') : found[5]);
  rSh.getRange('C10').setValue(Number(found[7] || 0)).setNumberFormat('#,##0" ৳"');
  rSh.getRange('F10').setValue(Number(found[8] || 0)).setNumberFormat('#,##0" ৳"');
  rSh.getRange('C11').setValue(Number(found[9] || 0)).setNumberFormat('#,##0" ৳"');
  rSh.getRange('F11').setValue(Number(found[10] || 0)).setNumberFormat('#,##0" ৳"').setFontWeight('bold');
  rSh.getRange('C12').setValue(Number(found[11] || 0)).setNumberFormat('#,##0" ৳"');
  rSh.getRange('F12').setValue(found[12] || '').setFontWeight('bold');
}

// ==================== GOOGLE DRIVE PDF RECEIPT BACKUP ====================

function getOrCreateReceiptsMonthFolder_(monthKey) {
  var roots = DriveApp.getFoldersByName(CONFIG.RECEIPT_FOLDER_NAME);
  var root = roots.hasNext() ? roots.next() : DriveApp.createFolder(CONFIG.RECEIPT_FOLDER_NAME);
  var mName = monthKey || Utilities.formatDate(new Date(), 'Asia/Dhaka', 'yyyy-MM');
  var sub = root.getFoldersByName(mName);
  return sub.hasNext() ? sub.next() : root.createFolder(mName);
}

function uploadReceiptPdf_(req) {
  if (!req.pdfBase64 || !req.fileName) {
    return { ok: false, message: 'pdfBase64 বা fileName অনুপস্থিত।' };
  }
  var bytes = Utilities.base64Decode(req.pdfBase64);
  var blob = Utilities.newBlob(bytes, 'application/pdf', req.fileName);
  var folder = getOrCreateReceiptsMonthFolder_(req.monthKey);
  var file = folder.createFile(blob);
  return { ok: true, fileId: file.getId(), fileUrl: file.getUrl() };
}

// ==================== SMS HANDLERS (BulkSMSBD) ====================

function handleAdmissionSmsApi_(student, coachingNameBn) {
  if (!student || !student.guardianPhone) {
    return { ok: false, message: 'অভিভাবকের ফোন নম্বর পাওয়া যায়নি।' };
  }
  var org = coachingNameBn || getProp_('COACHING_NAME_BN', CONFIG.INSTITUTE_NAME);
  var msg =
    org + ' এ স্বাগতম! ' +
    student.name + ' (' + student.classGroupLabel + ') এর ভর্তি সম্পন্ন হয়েছে। ' +
    'ID: ' + student.studentId + '। মাসিক বেতন: ' + student.monthlyFee + ' টাকা।';
  var res = sendBulkSmsBd_(student.guardianPhone, msg);
  return { ok: res.success, message: res.responseText, smsText: msg };
}

function toBanglaDigits_(input) {
  var en = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
  var bn = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
  return String(input === undefined || input === null ? '' : input).replace(/[0-9]/g, function(d) {
    return bn[en.indexOf(d)] || d;
  });
}

function getShortStudentName_(fullName) {
  var s = String(fullName || '').trim();
  if (!s) return '';
  var parts = s.split(/\s+/);
  // Skip common Bengali/English prefixes (মো., মোঃ, Md., etc.) when followed by another name word
  var prefixes = ['মো.', 'মোঃ', 'মোহাম্মদ', 'মুহাম্মদ', 'md.', 'md', 'muhammad', 'mohammad'];
  if (parts.length > 1 && prefixes.indexOf(parts[0].toLowerCase()) !== -1) {
    return parts[1];
  }
  return parts[0];
}

function handlePaymentSmsApi_(payment, coachingNameBn, coachingPhone) {
  if (!payment || !payment.guardianPhone) {
    return { ok: false, message: 'অভিভাবকের ফোন নম্বর পাওয়া যায়নি।' };
  }
  var org = coachingNameBn || getProp_('COACHING_NAME_BN', CONFIG.INSTITUTE_NAME);
  var signatory = getProp_('SMS_SIGNATORY_NAME', 'মুজাহিদ');
  var contactPhone = String(coachingPhone || getProp_('COACHING_CONTACT_PHONE', '01750091995')).trim();
  if (contactPhone === '01700000000') contactPhone = '01750091995';

  var now = new Date();
  var curMonth = Utilities.formatDate(now, 'Asia/Dhaka', 'MM');
  var curYear = Utilities.formatDate(now, 'Asia/Dhaka', 'yyyy');
  var dateStrBn = toBanglaDigits_('10-' + curMonth + '-' + curYear);

  var shortName = getShortStudentName_(payment.studentName);
  var totalBill = Number(payment.monthlyFee || 0);
  var totalDiscount = Number(payment.totalDiscountAfter !== undefined ? payment.totalDiscountAfter : (payment.discountNow || 0));
  var totalPaid = payment.totalPaidAfter !== undefined ? Number(payment.totalPaidAfter) : Number(payment.paidNow || 0);
  var dueAmount = Number(payment.dueAmount || 0);

  var msg =
    shortName + '\n\n' +
    dateStrBn + ' তারিখ পর্যন্ত\n' +
    'মোট বিল ' + toBanglaDigits_(totalBill) + '\n' +
    (totalDiscount > 0 ? 'ডিসকাউন্ট ' + toBanglaDigits_(totalDiscount) + '\n' : '') +
    'পরিশোধ ' + toBanglaDigits_(totalPaid) + '\n' +
    'বর্তমান বাকি ' + toBanglaDigits_(dueAmount) + '\n\n' +
    signatory + '\n' +
    org + '\n' +
    'যোগাযোগ: ' + contactPhone;

  var res = sendBulkSmsBd_(payment.guardianPhone, msg);
  return { ok: res.success, message: res.responseText, smsText: msg };
}

function handleMonthlyAttendanceSmsApi_(monthKey, totalClassDays, studentsSummary, dryRun, coachingNameBn) {
  if (!studentsSummary || !studentsSummary.length) {
    return { ok: false, message: 'কোনো শিক্ষার্থীর উপস্থিতির তথ্য নেই।' };
  }

  var banglaMonths = {
    1: 'জানুয়ারি', 2: 'ফেব্রুয়ারি', 3: 'মার্চ', 4: 'এপ্রিল',
    5: 'মে', 6: 'জুন', 7: 'জুলাই', 8: 'আগস্ট',
    9: 'সেপ্টেম্বর', 10: 'অক্টোবর', 11: 'নভেম্বর', 12: 'ডিসেম্বর'
  };
  var parts = String(monthKey || '').split('-');
  var monthNum = parts.length === 2 ? Number(parts[1]) : getCurrentYearMonth_().month;
  var banglaMonth = banglaMonths[monthNum] || '';

  var messages = [];
  for (var i = 0; i < studentsSummary.length; i++) {
    var row = studentsSummary[i];
    var phone = normalizePhone_(row.guardianPhone);
    if (!phone) continue;
    var text =
      row.studentName + ' ' + banglaMonth + ' মাসে কোচিংয়ে\n' +
      'উপস্থিত ' + (row.presentDays || 0) + ' দিন\n' +
      'অনুপস্থিত ' + (row.absentDays || 0) + ' দিন';
    messages.push({ to: phone, message: text });
  }

  if (dryRun) return { ok: true, dryRun: true, count: messages.length };
  return sendBulkSmsMany_(messages);
}

function sendMonthlySummarySmsCore_(forceSend) {
  var cur = getCurrentYearMonth_();
  var lastDay = new Date(cur.year, cur.month, 0).getDate();
  if (!forceSend && cur.day !== lastDay) {
    return 'আজ (' + cur.day + '/' + lastDay + ') মাসের শেষ দিন নয়, তাই SMS পাঠানো হয়নি।';
  }

  var banglaMonths = {
    1: 'জানুয়ারি', 2: 'ফেব্রুয়ারি', 3: 'মার্চ', 4: 'এপ্রিল',
    5: 'মে', 6: 'জুন', 7: 'জুলাই', 8: 'আগস্ট',
    9: 'সেপ্টেম্বর', 10: 'অক্টোবর', 11: 'নভেম্বর', 12: 'ডিসেম্বর'
  };
  var banglaMonth = banglaMonths[cur.month] || '';
  var tabName = getMonthTabName_(cur.year, cur.month);
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(tabName);
  if (!sh || sh.getLastRow() < 2) return tabName + ' শিট পাওয়া যায়নি বা খালি।';

  var lastCol = sh.getLastColumn();
  var headers = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  var pIdx = headers.indexOf('Present');
  var aIdx = headers.indexOf('Absent');
  if (pIdx === -1 || aIdx === -1) return 'Present এবং Absent কলাম পাওয়া যায়নি।';

  var stSheet = getTargetSheet_();
  var phoneMap = {};
  if (stSheet.getLastRow() > 1) {
    stSheet.getRange(2, 1, stSheet.getLastRow() - 1, 5).getValues().forEach(function(r) {
      var sid = String(r[0] || '').trim();
      if (sid) phoneMap[sid] = normalizePhone_(r[4] || '');
    });
  }

  var props = PropertiesService.getScriptProperties();
  var key = 'BPC_SMS_SENT_' + tabName;
  var sentSet = new Set(JSON.parse(props.getProperty(key) || '[]'));

  var rows = sh.getRange(2, 1, sh.getLastRow() - 1, lastCol).getValues();
  var sentCount = 0;
  var skippedCount = 0;

  rows.forEach(function(r) {
    var sid = String(r[0] || '').trim();
    var name = String(r[1] || '').trim();
    if (!sid || !name) return;
    if (!forceSend && sentSet.has(sid)) { skippedCount++; return; }

    var phone = phoneMap[sid];
    if (!phone) return;
    var pDays = Number(r[pIdx] || 0);
    var aDays = Number(r[aIdx] || 0);
    if (pDays === 0 && aDays === 0) return;

    var msg =
      name + ' ' + banglaMonth + ' মাসে কোচিংয়ে\n' +
      'উপস্থিত ' + pDays + ' দিন\n' +
      'অনুপস্থিত ' + aDays + ' দিন';
    var res = sendBulkSmsBd_(phone, msg);
    if (res && res.success) {
      sentCount++;
      sentSet.add(sid);
    }
  });

  props.setProperty(key, JSON.stringify(Array.from(sentSet)));
  return tabName + ' (' + banglaMonth + ') মাসিক SMS পাঠানো হয়েছে: ' + sentCount + ' জন | বাদ: ' + skippedCount + ' জন।';
}

function sendCurrentMonthSummarySms() {
  return sendMonthlySummarySmsCore_(false);
}

function testSendCurrentMonthSummarySms() {
  return sendMonthlySummarySmsCore_(true);
}

function sendBulkSmsBd_(phone, message) {
  var apiKey = getProp_('BULKSMSBD_API_KEY', '');
  var senderId = getProp_('BULKSMSBD_SENDER_ID', '');
  if (!apiKey || apiKey.indexOf('PASTE_') === 0 || !senderId || senderId.indexOf('PASTE_') === 0) {
    return { success: false, responseText: 'Script Properties-এ BULKSMSBD_API_KEY এবং BULKSMSBD_SENDER_ID সেট করুন।' };
  }

  var res = UrlFetchApp.fetch(BULKSMS_SINGLE_URL, {
    method: 'post',
    payload: {
      api_key: apiKey,
      type: 'text',
      number: normalizePhone_(phone),
      senderid: senderId,
      message: message
    },
    muteHttpExceptions: true
  });

  var text = res.getContentText();
  var parsed = {};
  try { parsed = JSON.parse(text); } catch (e) {}
  return {
    success: String(parsed.response_code) === '202' || text.indexOf('202') !== -1,
    responseText: text
  };
}

function sendBulkSmsMany_(messagesList) {
  var apiKey = getProp_('BULKSMSBD_API_KEY', '');
  var senderId = getProp_('BULKSMSBD_SENDER_ID', '');
  if (!apiKey || apiKey.indexOf('PASTE_') === 0 || !senderId || senderId.indexOf('PASTE_') === 0) {
    return { ok: false, message: 'Script Properties-এ BULKSMSBD_API_KEY এবং BULKSMSBD_SENDER_ID সেট করুন।' };
  }
  if (!messagesList.length) return { ok: false, message: 'কোনো বৈধ নম্বর নেই।' };

  var lastRaw = '';
  for (var i = 0; i < messagesList.length; i += 100) {
    var slice = messagesList.slice(i, i + 100);
    var res = UrlFetchApp.fetch(BULKSMS_MANY_URL, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify({
        api_key: apiKey,
        senderid: senderId,
        messages: slice
      }),
      muteHttpExceptions: true
    });
    lastRaw = res.getContentText();
    var parsed = {};
    try { parsed = JSON.parse(lastRaw); } catch (e) {}
    if (Number(parsed.response_code) !== 202) {
      return { ok: false, message: lastRaw };
    }
  }
  return { ok: true, message: messagesList.length + ' জন অভিভাবককে মাসিক হাজিরা SMS পাঠানো হয়েছে!' };
}

// ==================== EDIT & STYLE HELPERS ====================

function onEdit(e) {
  if (!e || !e.range) return;
  var sh = e.range.getSheet();
  var shName = sh.getName();

  if (/^[A-Za-z]{3}-\d{4}$/.test(shName)) {
    var row = e.range.getRow();
    var col = e.range.getColumn();
    if (row >= 2 && col >= 4) {
      styleAttendanceCell_(e.range, e.value);
    }
    return;
  }

  if (shName === 'Fees') {
    handleFeeSheetEdit_(e);
    return;
  }

  if (shName === 'Cash_Receipt' && e.range.getA1Notation() === 'C5') {
    renderCashReceipt(String(e.value || '').trim());
  }
}

function styleAttendanceCell_(cell, val) {
  var v = String(val || '').trim().toUpperCase();
  cell.setHorizontalAlignment('center').setVerticalAlignment('middle');
  if (v === 'P') cell.setBackground('#00B050').setFontColor('#ffffff').setFontWeight('bold');
  else if (v === 'A') cell.setBackground('#FF0000').setFontColor('#ffffff').setFontWeight('bold');
  else if (v === 'L') cell.setBackground('#00B0F0').setFontColor('#ffffff').setFontWeight('bold');
  else cell.setBackground('#ffffff').setFontColor('#0f172a').setFontWeight('normal');
}

function applyAttendanceColors_(sh) {
  if (!sh) return;
  var lastRow = sh.getLastRow();
  var lastCol = sh.getLastColumn();
  if (lastRow < 1 || lastCol < 1) return;

  sh.getRange(1, 1, lastRow, lastCol).setHorizontalAlignment('center').setVerticalAlignment('middle');
  sh.getRange(1, 1, 1, lastCol).setFontWeight('bold').setBackground('#f1f5f9').setFontColor('#0f172a');

  if (lastRow >= 2 && lastCol >= 4) {
    var numRows = lastRow - 1;
    var numCols = lastCol - 3;
    var attRange = sh.getRange(2, 4, numRows, numCols);
    var vals = attRange.getValues();
    var bgColors = [];
    var fontColors = [];
    var fontWeights = [];

    for (var r = 0; r < numRows; r++) {
      var rowBg = [], rowFg = [], rowFw = [];
      for (var c = 0; c < numCols; c++) {
        var v = String(vals[r][c] || '').trim().toUpperCase();
        if (v === 'P') { rowBg.push('#00B050'); rowFg.push('#ffffff'); rowFw.push('bold'); }
        else if (v === 'A') { rowBg.push('#FF0000'); rowFg.push('#ffffff'); rowFw.push('bold'); }
        else if (v === 'L') { rowBg.push('#00B0F0'); rowFg.push('#ffffff'); rowFw.push('bold'); }
        else { rowBg.push('#ffffff'); rowFg.push('#0f172a'); rowFw.push('normal'); }
      }
      bgColors.push(rowBg); fontColors.push(rowFg); fontWeights.push(rowFw);
    }
    attRange.setBackgrounds(bgColors).setFontColors(fontColors).setFontWeights(fontWeights);
  }
}

function getActiveStudentsForSheet_() {
  var sheet = getTargetSheet_();
  var lastRow = sheet.getLastRow();
  var list = [];
  if (lastRow < 2) return list;

  var rows = sheet.getRange(2, 1, lastRow - 1, 7).getValues();
  rows.forEach(function(r) {
    var id = String(r[0] || '').trim();
    var name = String(r[1] || '').trim();
    var cls = String(r[2] || '').trim();
    var phone = normalizePhone_(r[4] || '');
    var status = String(r[6] || 'Active').trim();
    if (id && status === 'Active') {
      list.push({ id: id, name: name, cls: cls, phone: phone });
    }
  });
  return list;
}

function extractStudentId_(raw) {
  var s = String(raw || '').trim();
  if (!s) return '';
  try {
    var obj = JSON.parse(s);
    if (obj && obj.id) return String(obj.id).trim().toUpperCase();
  } catch (e) {}
  var m = s.match(/(?:STD|CC)-\d{4}-\d+/i);
  return m ? m[0].toUpperCase() : s;
}

function parseAdmissionDate_(rawVal, fallbackYear, fallbackMonth) {
  if (!rawVal) return null;
  if (rawVal instanceof Date && !isNaN(rawVal.getTime())) {
    return new Date(rawVal.getFullYear(), rawVal.getMonth(), rawVal.getDate());
  }
  var parsed = new Date(String(rawVal).trim());
  if (!isNaN(parsed.getTime())) {
    parsed.setHours(0, 0, 0, 0);
    return parsed;
  }
  return new Date(fallbackYear, fallbackMonth - 1, 1);
}

function colNumToLetter_(col) {
  var temp = '', letter = '';
  while (col > 0) {
    temp = (col - 1) % 26;
    letter = String.fromCharCode(temp + 65) + letter;
    col = (col - temp - 1) / 26;
  }
  return letter;
}

function normalizePhone_(phone) {
  var digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.indexOf('880') === 0 && digits.length === 13) return digits;
  if (digits.indexOf('0') === 0 && digits.length === 11) return '88' + digits;
  if (digits.length === 10) return '880' + digits;
  return digits;
}

function getProp_(key, fallback) {
  return PropertiesService.getScriptProperties().getProperty(key) || fallback;
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

// ==================== EXCEL-STYLE EXAM MATRIX SYNC ====================

function syncExamMatrixFromWeb_(req) {
  var tabLabel = String(req.tabLabel || 'Exam_Results').replace(/[\\/?*\[\]:]/g, '_').slice(0, 80);
  var exams = Array.isArray(req.exams) ? req.exams : [];
  var rows = Array.isArray(req.rows) ? req.rows : [];
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(tabLabel) || ss.insertSheet(tabLabel);
  sh.clear();

  var totalCols = 2 + exams.length + 4; // ID, Name, ...exams, Total, Avg, Pct, Rank
  var row1 = ['ID', 'নাম'];
  var row2 = ['', ''];
  var row3 = ['', ''];

  for (var i = 0; i < exams.length; i++) {
    row1.push(String(exams[i].subject || ''));
    row2.push(String(exams[i].date || ''));
    row3.push(Number(exams[i].fullMarks || 0));
  }
  row1.push('মোট', 'গড়', 'শতকরা (%)', 'মেধাক্রম');
  row2.push('', '', '', '');
  row3.push(Number(req.classTotalFull || 0), Number((req.classAvgFull || 0).toFixed(2)), '', '');

  var allRows = [row1, row2, row3];
  var zeroCells = [];

  for (var r = 0; r < rows.length; r++) {
    var item = rows[r];
    var line = [String(item.studentId || ''), String(item.studentName || '')];
    var cells = Array.isArray(item.cells) ? item.cells : [];
    for (var c = 0; c < exams.length; c++) {
      var cell = cells[c] || {};
      if (cell.beforeJoin) {
        line.push('—');
      } else if (cell.value === '' || cell.value === undefined || cell.value === null) {
        line.push('');
      } else {
        var num = Number(cell.value);
        line.push(num);
        if (cell.isZeroRed || num === 0) {
          zeroCells.push({ row: 4 + r, col: 3 + c });
        }
      }
    }
    line.push(
      Number(item.totalObtained || 0),
      Number((item.avg || 0).toFixed(2)),
      Number((item.pct || 0).toFixed(2)) + '%',
      String(item.rankLabel || '—')
    );
    allRows.push(line);
  }

  sh.getRange(1, 1, allRows.length, totalCols).setValues(allRows);
  sh.getRange(1, 1, 3, totalCols).setFontWeight('bold').setBackground('#e0f2fe').setHorizontalAlignment('center');
  sh.getRange(1, 1, allRows.length, totalCols).setHorizontalAlignment('center').setVerticalAlignment('middle');
  sh.setFrozenColumns(2);
  sh.setFrozenRows(3);

  for (var z = 0; z < zeroCells.length; z++) {
    sh.getRange(zeroCells[z].row, zeroCells[z].col)
      .setBackground('#dc2626')
      .setFontColor('#ffffff')
      .setFontWeight('bold');
  }

  return { ok: true, tabLabel: tabLabel, sheetUrl: ss.getUrl() };
}
