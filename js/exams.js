/**
 * Excel-style Exam Matrix & Auto-Ranking Logic.
 * - Dynamic unlimited exam columns (Subject, Date, Full Marks)
 * - No Pass/Fail threshold
 * - Admission-date aware: exams before a student's admissionDate do not count against them
 * - Absent on exam date -> auto 0 (styled red background + white text)
 * - Active students ranked by Total Marks (tie-break by percentage); Inactive students disabled & moved to bottom
 */

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function normalizeIsoDate(rawDate) {
  const s = String(rawDate || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const parts = s.split(/[\/\-]/).map((p) => p.trim());
  if (parts.length === 3 && parts[2].length === 4) {
    const first = Number(parts[0]);
    const second = Number(parts[1]);
    const year = parts[2];
    const month = first > 12 ? second : first;
    const day = first > 12 ? first : second;
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  return '';
}

export function formatShortExamDate(isoDate) {
  const iso = normalizeIsoDate(isoDate);
  const parts = iso.split('-');
  if (parts.length !== 3) return isoDate || '';
  const mIdx = Number(parts[1]) - 1;
  return `${Number(parts[2])}-${SHORT_MONTHS[mIdx] || parts[1]}`;
}

export function toBanglaOrdinal(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return '—';
  if (num === 1) return '১ম';
  if (num === 2) return '২য়';
  if (num === 3) return '৩য়';
  if (num === 4) return '৪র্থ';
  if (num === 5) return '৫ম';
  const en = '0123456789';
  const bn = '০১২৩৪৫৬৭৮৯';
  const bnNum = String(num).replace(/\d/g, (d) => bn[en.indexOf(d)]);
  return `${bnNum}তম`;
}

/**
 * Compute an individual student's exam totals, average, and percentage
 * starting strictly from their admission date (`joinedDate`).
 */
export function computeStudentExamRowStats({ student, exams = [], studentMarks = {} }) {
  const joinedDate = normalizeIsoDate(student.admissionDate);
  let totalObtained = 0;
  let applicableCount = 0;
  let applicableFull = 0;

  for (const ex of exams) {
    const exDate = normalizeIsoDate(ex.date);
    const raw = studentMarks[ex.examId];
    const hasExplicitMark = raw !== undefined && raw !== '' && raw !== null;
    const beforeJoin = Boolean(joinedDate && exDate && exDate < joinedDate);

    if (beforeJoin && !hasExplicitMark) {
      continue;
    }

    applicableFull += Number(ex.fullMarks || 0);
    if (hasExplicitMark) {
      totalObtained += Number(raw);
      applicableCount++;
    }
  }

  const avg = applicableCount > 0 ? totalObtained / applicableCount : 0;
  const pct = applicableFull > 0 ? (totalObtained / applicableFull) * 100 : 0;

  return {
    joinedDate,
    totalObtained: Number(totalObtained.toFixed(2)),
    applicableCount,
    applicableFull,
    avg,
    pct,
  };
}

/**
 * Build full Excel-style matrix rows, attendance-absent lookup, and Active rankings.
 */
export function computeClassExamMatrix({
  students = [],
  exams = [],
  marksByStudent = {},
  absentLookup = {}, // { [date_studentId]: true }
  sortByRank = false,
  hideInactive = false,
}) {
  const sortedExams = exams
    .slice()
    .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')));

  const classTotalFull = sortedExams.reduce((s, e) => s + Number(e.fullMarks || 0), 0);
  const classAvgFull = sortedExams.length ? classTotalFull / sortedExams.length : 0;

  const computed = students.map((st) => {
    const isInactive = String(st.status || 'Active').toLowerCase() === 'inactive';
    const studentMarks = marksByStudent[st.studentId] || {};
    const stats = computeStudentExamRowStats({
      student: st,
      exams: sortedExams,
      studentMarks,
    });

    const cells = sortedExams.map((ex) => {
      const exDate = normalizeIsoDate(ex.date);
      const raw = studentMarks[ex.examId];
      const hasExplicitMark = raw !== undefined && raw !== '' && raw !== null;
      const beforeJoin = Boolean(stats.joinedDate && exDate && exDate < stats.joinedDate);
      const isAbsent = Boolean(absentLookup[`${exDate}_${st.studentId}`]);

      if (beforeJoin && !hasExplicitMark) {
        return {
          examId: ex.examId,
          beforeJoin: true,
          value: '',
          isZeroRed: false,
          isAbsent: false,
        };
      }

      const numVal = hasExplicitMark ? Number(raw) : isAbsent && !isInactive ? 0 : '';
      const isZeroRed = !isInactive && numVal !== '' && Number(numVal) === 0;

      return {
        examId: ex.examId,
        beforeJoin: false,
        value: numVal,
        isZeroRed,
        isAbsent,
      };
    });

    return {
      student: st,
      isInactive,
      stats,
      cells,
      rank: null,
      rankLabel: '—',
    };
  });

  // Rank only Active students (highest totalObtained first; ties broken by pct, exact ties share rank)
  const activeRows = computed
    .filter((r) => !r.isInactive)
    .slice()
    .sort((a, b) => {
      if (b.stats.totalObtained !== a.stats.totalObtained) {
        return b.stats.totalObtained - a.stats.totalObtained;
      }
      return b.stats.pct - a.stats.pct;
    });

  let currentRank = 0;
  let prevTotal = null;
  let prevPct = null;
  activeRows.forEach((row, idx) => {
    if (
      prevTotal === null ||
      row.stats.totalObtained !== prevTotal ||
      Math.abs(row.stats.pct - prevPct) > 1e-6
    ) {
      currentRank = idx + 1;
      prevTotal = row.stats.totalObtained;
      prevPct = row.stats.pct;
    }
    row.rank = currentRank;
    row.rankLabel = toBanglaOrdinal(currentRank);
  });

  let orderedRows = computed.slice().sort((a, b) => {
    if (a.isInactive !== b.isInactive) return a.isInactive ? 1 : -1;
    if (sortByRank && !a.isInactive) {
      return (a.rank || 9999) - (b.rank || 9999);
    }
    return String(a.student.studentId).localeCompare(String(b.student.studentId));
  });

  if (hideInactive) {
    orderedRows = orderedRows.filter((r) => !r.isInactive);
  }

  return {
    exams: sortedExams,
    classTotalFull,
    classAvgFull,
    rows: orderedRows,
  };
}

/**
 * Generate an Excel-compatible HTML spreadsheet (.xls) preserving red/white 0 cells & Bangla headers.
 */
export function buildClassExamExcelHtml({ classLabel, matrix }) {
  const esc = (s) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const bodyRows = matrix.rows
    .filter((r) => !r.isInactive)
    .map((r) => {
      const cellsHtml = r.cells
        .map((c) => {
          if (c.beforeJoin) return '<td>—</td>';
          const style = c.isZeroRed
            ? 'style="background-color:#dc2626;color:#ffffff;font-weight:bold;"'
            : '';
          return `<td ${style}>${c.value === '' ? '' : c.value}</td>`;
        })
        .join('');

      return `<tr>
        <td>${esc(r.student.studentId)}</td>
        <td style="text-align:center;">${esc(r.student.name)}</td>
        ${cellsHtml}
        <td><b>${r.stats.totalObtained}</b></td>
        <td>${r.stats.avg.toFixed(2)}</td>
        <td><b>${r.stats.pct.toFixed(2)}%</b></td>
        <td><b>${esc(r.rankLabel)}</b></td>
      </tr>`;
    })
    .join('');

  return `
    <html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">
    <head><meta charset="UTF-8" /></head>
    <body>
      <h3>${esc(classLabel)} — পরীক্ষা ও ফলাফল বিবরণী</h3>
      <table border="1" style="border-collapse:collapse;text-align:center;">
        <tr style="background-color:#e0f2fe;font-weight:bold;">
          <th rowspan="3">ID</th>
          <th rowspan="3">নাম</th>
          ${matrix.exams.map((ex) => `<th>${esc(ex.subject)}</th>`).join('')}
          <th rowspan="2">মোট</th>
          <th rowspan="2">গড়</th>
          <th rowspan="3">শতকরা (%)</th>
          <th rowspan="3">মেধাক্রম</th>
        </tr>
        <tr style="background-color:#f1f5f9;">
          ${matrix.exams.map((ex) => `<th>${esc(formatShortExamDate(ex.date))}</th>`).join('')}
        </tr>
        <tr style="background-color:#dcfce7;font-weight:bold;">
          ${matrix.exams.map((ex) => `<th>${Number(ex.fullMarks)}</th>`).join('')}
          <th>${Number(matrix.classTotalFull)}</th>
          <th>${matrix.classAvgFull.toFixed(2)}</th>
        </tr>
        ${bodyRows}
      </table>
    </body>
    </html>
  `;
}
