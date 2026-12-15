# কোচিং সেন্টার ম্যানেজমেন্ট ও ডেটাবেজ ওয়েব অ্যাপ

GitHub Pages-এ চালানোর উপযোগী একটি সম্পূর্ণ কোচিং সেন্টার ম্যানেজমেন্ট ওয়েব অ্যাপ, যেখানে **Firebase (Auth + Firestore)**, **Google Sheets (হিসাব সিঙ্ক)**, **Google Drive (PDF রিসিট ব্যাকআপ)**, **QR কোড হাজিরা**, **আংশিক পেমেন্টসহ বেতন লেজার**, **অটো PDF রিসিট**, এবং **BulkSMSBD (Google Apps Script-এর মাধ্যমে নিরাপদ API কল)** যুক্ত করা হয়েছে।

---

## ১. ফাইল কাঠামো (Project Structure)

```text
coaching-center-app/
├── index.html              # মূল অ্যাপ ইন্টারফেস (GitHub Pages রেডি)
├── css/styles.css          # রেসপনসিভ বাংলা + ইংরেজি UI, ID Card ও Receipt স্টাইল
├── js/
│   ├── fees.js             # শ্রেণি ও বিভাগ অনুযায়ী বেতনের হার, আংশিক পেমেন্ট ও ফোন নম্বর নরমালাইজেশন
│   ├── firebase-config.js  # Firebase v10 SDK কনফিগ ও Auth
│   ├── db.js               # Firestore (atomic transactions) ও Demo LocalStorage অ্যাডাপ্টার
│   ├── gas-client.js       # Google Apps Script Web App-এর সাথে নিরাপদ যোগাযোগ
│   ├── qr-attendance.js    # QR ID Card জেনারেটর + html5-qrcode ক্যামেরা স্ক্যানার
│   ├── pdf-receipt.js      # বাংলা+ইংরেজি অটো PDF রিসিট জেনারেটর (html2canvas + jsPDF)
│   └── app.js              # সব ট্যাব ও ফর্মের মূল কন্ট্রোলার
├── gas/
│   └── Code.gs             # Google Apps Script ব্যাকএন্ড (BulkSMSBD + Sheets + Drive + Month-end Trigger)
├── firestore.rules         # Firestore নিরাপত্তা রুলস
└── tests/
    └── verify-logic.mjs    # কোর লজিক ও ফি ম্যাট্রিক্স যাচাইয়ের টেস্ট স্ক্রিপ্ট
```

---

## ২. মাসিক বেতনের হার (Implemented Fee Matrix)

| শ্রেণি / ব্যাচ | সাধারণ | বিজ্ঞান | মানবিক |
|---|---:|---:|---:|
| ৬ষ্ঠ শ্রেণি | ৩৫০ ৳ | — | — |
| ৭ম শ্রেণি | ৪০০ ৳ | — | — |
| ৮ম শ্রেণি | ৪০০ ৳ | — | — |
| ৯ম শ্রেণি | — | ৫০০ ৳ | ৪৫০ ৳ |
| ১০ম শ্রেণি | — | ৫৫০ ৳ | ৫০০ ৳ |
| পরীক্ষার্থী ব্যাচ | — | ৬০০ ৳ | ৫৫০ ৳ |

---

## ৩. Firestore ডেটাবেজ কাঠামো (Collections)

1. **`students/{studentId}`** (যেমন: `STD-2026-0601`):
   - `studentId`, `qrToken`, `name`, `guardianName`, `guardianPhone` (`8801XXXXXXXXX`), `classCode`, `groupCode`, `classGroupLabel`, `monthlyFee`, `batchName`, `admissionDate`, `status`, `createdAt`
2. **`attendance/{YYYY-MM-DD}_{studentId}`**:
   - `attendanceId`, `studentId`, `studentName`, `classGroupLabel`, `date`, `month` (`YYYY-MM`), `timeFormatted`, `timestamp`, `status`
   - ডকুমেন্ট আইডি `YYYY-MM-DD_studentId` হওয়ায় একই দিনে একই শিক্ষার্থীর ডুপ্লিকেট হাজিরা হয় না।
3. **`fee_ledgers/{studentId}_{YYYY-MM}`**:
   - `ledgerId`, `studentId`, `monthKey`, `monthlyFee`, `paidAmount`, `dueAmount`, `status` (`unpaid` | `partial` | `paid`), `lastReceiptNo`
4. **`payments/{receiptNo}`** (যেমন: `RCP-202612-0001`):
   - `receiptNo`, `studentId`, `studentName`, `monthKey`, `monthlyFee`, `previousPaid`, `paidNow`, `totalPaidAfter`, `dueAmount`, `paymentMethod`, `paidDate`, `driveFileId`, `driveFileUrl`
5. **`counters/{students | receipts_YYYYMM}`**:
   - ক্রমিক আইডি ও রিসিট নম্বর জেনারেট করতে Firestore `runTransaction` ব্যবহার করে।
6. **`sms_logs/{logId}`**:
   - প্রতিটি পাঠানো SMS-এর ধরন, প্রাপক, স্ট্যাটাস ও সময় সংরক্ষণ করে।

---

## ৪. ধাপে ধাপে সেটআপ নির্দেশিকা

### ধাপ ক: Firebase সেটআপ
1. [Firebase Console](https://console.firebase.google.com/)-এ একটি প্রজেক্ট তৈরি করুন।
2. **Authentication → Sign-in method → Email/Password** চালু করুন এবং অ্যাডমিন ইউজার তৈরি করুন।
3. **Firestore Database** তৈরি করুন এবং `firestore.rules` ফাইলের রুলসগুলো **Rules** ট্যাবে বসিয়ে Publish করুন।
4. Project Settings → Web App থেকে `firebaseConfig` কপি করে `js/firebase-config.js`-এ বসান (অথবা অ্যাপের **সেটিংস** ট্যাবে পেস্ট করে সংরক্ষণ করুন)।

### ধাপ খ: Google Apps Script (BulkSMSBD + Google Sheets + Google Drive) সেটআপ
1. [Google Sheets](https://sheets.google.com/)-এ একটি নতুন স্প্রেডশিট খুলুন (অথবা সরাসরি `script.google.com`-এ যান)।
2. **Extensions → Apps Script**-এ গিয়ে `gas/Code.gs` ফাইলের সম্পূর্ণ কোড পেস্ট করুন এবং সেভ করুন।
3. এডিটরের উপরের ড্রপডাউন থেকে `setupProjectOnce` ফাংশন সিলেক্ট করে **Run** চাপুন (Google Sheets, Drive এবং Trigger পারমিশন Allow করুন)।
4. বাম পাশের **Project Settings (⚙️) → Script Properties → Edit script properties**-এ গিয়ে নিচের মানগুলো বসান:
   - `BULKSMSBD_API_KEY`: আপনার BulkSMSBD অ্যাকাউন্টের API Key
   - `BULKSMSBD_SENDER_ID`: আপনার অনুমোদিত Sender ID (Masking/Non-masking)
   - `APP_CLIENT_TOKEN`: একটি গোপন পাসফ্রেজ (যেমন: `my-secret-coaching-token-2026`)
   - `COACHING_NAME_BN`: আপনার কোচিং সেন্টারের বাংলা নাম
5. উপরে ডানে **Deploy → New deployment → Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone**
   - Deploy করে প্রাপ্ত `https://script.google.com/macros/s/.../exec` URL-টি কপি করুন।
6. ওয়েব অ্যাপের **সেটিংস** ট্যাবে গিয়ে `GAS Web App URL` এবং `APP_CLIENT_TOKEN` বসিয়ে **GAS সংযোগ পরীক্ষা করুন** ক্লিক করুন।

> **নিরাপত্তা নোট:** BulkSMSBD-এর API Key কখনোই ফ্রন্টএন্ড (`js/` ফাইল) বা GitHub রিপোজিটরিতে রাখা যাবে না; এটি শুধুমাত্র Apps Script-এর `ScriptProperties`-এ থাকবে।
> **মাস শেষের অটো SMS:** `setupProjectOnce()` রান করলেই প্রতিদিন রাত ৮টায় `dailyMonthEndAttendanceSms` ট্রিগার চালু হয়, যা মাসের শেষ দিনে স্বয়ংক্রিয়ভাবে প্রতিটি অভিভাবককে উপস্থিতির SMS পাঠায়।

### ধাপ গ: GitHub Pages-এ হোস্টিং
1. এই ফোল্ডারের ফাইলগুলো একটি GitHub রিপোজিটরিতে পুশ করুন (`gas/` এবং `tests/` না দিলেও চলবে, বা রাখলেও সমস্যা নেই কারণ ফ্রন্টএন্ডে কোনো API Key নেই)।
2. GitHub Repository → **Settings → Pages → Source: Deploy from a branch (`main` / `/root`)** সিলেক্ট করুন।
3. কয়েক সেকেন্ডের মধ্যেই আপনার সাইট `https://<username>.github.io/<repo>/` ঠিকানায় লাইভ হয়ে যাবে।

---

## ৫. বিদ্যমান প্রজেক্টে সরাসরি বসানোর নিয়ম
যদি আপনার ইতোমধ্যে তৈরি HTML/JS প্রজেক্ট থাকে, তবে আলাদাভাবে এই মডিউলগুলো ড্রপ-ইন করতে পারেন:
- **বেতনের হিসাব:** `js/fees.js`
- **BulkSMSBD + Sheets + Drive কল:** `js/gas-client.js` + `gas/Code.gs`
- **QR আইডি ও স্ক্যানার:** `js/qr-attendance.js`
- **PDF রিসিট জেনারেটর:** `js/pdf-receipt.js`
- **Firestore ট্রানজ্যাকশন:** `js/db.js`
