/**
 * Firebase configuration & initialization (Modular v10 CDN for GitHub Pages).
 *
 * Replace PLACEHOLDER values below with your Firebase Web App config,
 * OR configure them dynamically from the "সেটিংস (Settings)" tab in the UI.
 */

import { initializeApp, getApps } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  getFirestore,
  enableIndexedDbPersistence,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

export const DEFAULT_FIREBASE_CONFIG = {
  apiKey: 'AIzaSyAh1sx1piXsTKZkGdfndRND8xsmlTw9uyM',
  authDomain: 'bpc-2027.firebaseapp.com',
  projectId: 'bpc-2027',
  storageBucket: 'bpc-2027.firebasestorage.app',
  messagingSenderId: '839397286894',
  appId: '1:839397286894:web:a89fed99e46bd5717d64ff',
  measurementId: 'G-MH8L3GXJ5C',
};

const CONFIG_STORAGE_KEY = 'cc_app_runtime_config_v1';

export function getRuntimeConfig() {
  const defaults = {
    coachingNameBn: 'ব্রিলিয়ান্ট প্রাইভেট সেন্টার',
    coachingNameEn: 'Brilliant Academic Private & Coaching Center',
    coachingAddress: 'বাংলাদেশ',
    coachingPhone: '01700000000',
    gasWebAppUrl: 'https://script.google.com/macros/s/AKfycbz5WTT4M4EiSYlczKDUnoVCj9EH6uM-xT9nEijVm-LxdiQi1FA8gre-7Aij4ix0kHwB/exec',
    gasClientToken: '',
    autoSmsOnAdmission: true,
    autoSmsOnPayment: false,
    autoDriveBackupReceipt: true,
    autoSheetSync: true,
    demoMode: false,
    firebaseConfig: { ...DEFAULT_FIREBASE_CONFIG },
  };

  try {
    const saved = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!saved) return defaults;
    const parsed = JSON.parse(saved);
    const retiredUrl = 'https://script.google.com/macros/s/AKfycbx4M3ERVCNbF9ynrDg32X9VlLpVt7GXgOVE9-EWpveUyBwjyRDU2_VEO6KS6_Ssmbw9/exec';
    if (parsed && parsed.gasWebAppUrl === retiredUrl) {
      parsed.gasWebAppUrl = defaults.gasWebAppUrl;
    }
    return {
      ...defaults,
      ...parsed,
      firebaseConfig: {
        ...defaults.firebaseConfig,
        ...(parsed.firebaseConfig || {}),
      },
    };
  } catch {
    return defaults;
  }
}

export function saveRuntimeConfig(partial) {
  const current = getRuntimeConfig();
  const next = {
    ...current,
    ...partial,
    firebaseConfig: {
      ...current.firebaseConfig,
      ...(partial.firebaseConfig || {}),
    },
  };
  localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(next));
  return next;
}

export function isFirebaseConfigured(cfg = getRuntimeConfig().firebaseConfig) {
  return Boolean(
    cfg &&
      cfg.apiKey &&
      cfg.projectId &&
      !String(cfg.apiKey).startsWith('YOUR_') &&
      !String(cfg.projectId).startsWith('YOUR_')
  );
}

let firebaseApp = null;
let firebaseAuth = null;
let firestoreDb = null;

export function initFirebaseServices() {
  const runtime = getRuntimeConfig();
  if (runtime.demoMode || !isFirebaseConfigured(runtime.firebaseConfig)) {
    return { mode: 'demo', app: null, auth: null, db: null };
  }

  try {
    firebaseApp = getApps().length
      ? getApps()[0]
      : initializeApp(runtime.firebaseConfig);
    firebaseAuth = getAuth(firebaseApp);
    firestoreDb = getFirestore(firebaseApp);

    enableIndexedDbPersistence(firestoreDb).catch(() => {
      // Ignore multi-tab or unsupported persistence warnings
    });

    return {
      mode: 'firebase',
      app: firebaseApp,
      auth: firebaseAuth,
      db: firestoreDb,
    };
  } catch (err) {
    console.error('Firebase initialization failed, falling back to demo mode:', err);
    return { mode: 'demo', app: null, auth: null, db: null, error: err };
  }
}

export { onAuthStateChanged, signInWithEmailAndPassword, signOut };
