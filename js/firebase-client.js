import { initializeApp, getApps } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  getDatabase,
  ref,
  onValue,
  set,
  push,
  update,
  remove,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js';

const CFG_STORAGE_KEY = 'vsync-firebase-config';

export function loadFirebaseConfig() {
  const globalCfg = window.VSYNC_FIREBASE_CONFIG || {};
  if (globalCfg.apiKey && globalCfg.databaseURL && globalCfg.projectId) {
    return globalCfg;
  }
  try {
    const raw = localStorage.getItem(CFG_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.apiKey && parsed.databaseURL && parsed.projectId) return parsed;
    }
  } catch (_) {}
  return null;
}

export function saveFirebaseConfig(cfg) {
  localStorage.setItem(CFG_STORAGE_KEY, JSON.stringify(cfg));
}

export class VSyncFirebaseClient {
  constructor() {
    this.app = null;
    this.auth = null;
    this.db = null;
    this.unsubs = [];
  }

  init(config) {
    if (getApps().length > 0) {
      this.app = getApps()[0];
    } else {
      this.app = initializeApp(config);
    }
    this.auth = getAuth(this.app);
    this.db = getDatabase(this.app);
  }

  onAuthChange(cb) {
    return onAuthStateChanged(this.auth, cb);
  }

  async signIn(email, password) {
    return signInWithEmailAndPassword(this.auth, email, password);
  }

  async signOut() {
    this.clearListeners();
    return signOut(this.auth);
  }

  clearListeners() {
    while (this.unsubs.length > 0) {
      const u = this.unsubs.pop();
      try {
        u();
      } catch (_) {}
    }
  }

  subscribeAll({ onConnected, onMembers, onZones, onCommands }) {
    this.clearListeners();

    this.unsubs.push(
      onValue(ref(this.db, '.info/connected'), (snap) => {
        onConnected(Boolean(snap.val()));
      })
    );

    this.unsubs.push(
      onValue(ref(this.db, 'members'), (snap) => {
        onMembers(snap.val() || {});
      })
    );

    this.unsubs.push(
      onValue(ref(this.db, 'zones'), (snap) => {
        onZones(snap.val() || {});
      })
    );

    this.unsubs.push(
      onValue(ref(this.db, 'commands/HUGO'), (snap) => {
        onCommands(snap.val() || {});
      })
    );
  }

  async publishHugoStatus(payload) {
    const data = {
      emoji: payload.emoji ?? '',
      state: payload.state ?? '',
      color: payload.color ?? '#888888',
      loc: payload.loc ?? 'Desconhecido',
      auto: Boolean(payload.auto),
      updatedAt: serverTimestamp(),
      hubAckAt: 0,
      expiresAt: payload.expiresAt ?? 0,
      fromRefresh: false
    };
    if (Number.isFinite(payload.lat) && Number.isFinite(payload.lng)) {
      data.lat = payload.lat;
      data.lng = payload.lng;
    }
    await set(ref(this.db, 'members/HUGO'), data);
  }

  async sendCommand(targetMember, type) {
    const cmdRef = push(ref(this.db, `commands/${targetMember}`));
    await set(cmdRef, {
      type,
      from: 'HUGO',
      ackAt: 0,
      createdAt: serverTimestamp()
    });
    return cmdRef.key;
  }

  async ackHugoCommand(cmdId) {
    await update(ref(this.db, `commands/HUGO/${cmdId}`), {
      ackAt: serverTimestamp()
    });
  }

  async addHugoZone(zone) {
    const zRef = push(ref(this.db, 'zones/HUGO'));
    await set(zRef, {
      nome: zone.nome,
      lat: zone.lat,
      lng: zone.lng,
      raio: zone.raio,
      icon: zone.icon || 'pin'
    });
    return zRef.key;
  }

  async deleteHugoZone(zoneId) {
    await remove(ref(this.db, `zones/HUGO/${zoneId}`));
  }
}
