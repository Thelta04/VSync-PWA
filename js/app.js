import {
  VSyncFirebaseClient,
  loadFirebaseConfig,
  saveFirebaseConfig
} from './firebase-client.js';
import {
  ZonesMapView,
  getCurrentPosition,
  matchZone,
  reverseGeocode
} from './geo-zones.js';
import { playKissChime } from './audio-chime.js';

const STORAGE_ACTIVITIES = 'vsync-hugo-activities';
const STORAGE_SCHEDULES = 'vsync-hugo-schedules';
const STORAGE_THEME = 'vsync-color-scheme';
const STORAGE_SOUND = 'vsync-hugo-kiss-sound';
const STORAGE_LAST_LOC = 'vsync-hugo-last-loc';
const STORAGE_ACTIVE_SCHED = 'vsync-hugo-active-sched';

const DEFAULT_ACTIVITIES = [
  { emoji: '🛋️', nome: 'Relaxar', cor: '#F57C00' },
  { emoji: '📚', nome: 'Estudar', cor: '#388E3C' },
  { emoji: '🍳', nome: 'Cozinhar', cor: '#1976D2' }
];

const FAMILY_ORDER = [
  { key: 'MAE', name: 'Mãe', accent: 'var(--accent-mae)' },
  { key: 'DAVID', name: 'David', accent: 'var(--accent-david)' },
  { key: 'RAQUEL', name: 'Raquel', accent: 'var(--accent-raquel)' },
  { key: 'RAFAEL', name: 'Rafael', accent: 'var(--accent-rafael)' },
  { key: 'SALOME', name: 'Salomé', accent: 'var(--accent-salome)' }
];

const DAY_NAMES = { 1: 'Seg', 2: 'Ter', 3: 'Qua', 4: 'Qui', 5: 'Sex', 6: 'Sáb', 7: 'Dom' };

const fb = new VSyncFirebaseClient();
let mapView = null;

const state = {
  connected: false,
  members: {},
  zonesByMember: {},
  zonesRaw: {},
  activities: loadJson(STORAGE_ACTIVITIES, DEFAULT_ACTIVITIES),
  schedules: loadJson(STORAGE_SCHEDULES, []),
  editActivities: false,
  kissSound: localStorage.getItem(STORAGE_SOUND) !== 'false',
  lastCoords: null,
  lastLocName: localStorage.getItem(STORAGE_LAST_LOC) || 'Desconhecido',
  pendingTimerActivity: null,
  seenCommandIds: new Set(),
  lastExpiredHandledAt: 0
};

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return structuredClone(fallback);
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : structuredClone(fallback);
  } catch (_) {
    return structuredClone(fallback);
  }
}

function saveActivities() {
  localStorage.setItem(STORAGE_ACTIVITIES, JSON.stringify(state.activities));
}

function saveSchedules() {
  localStorage.setItem(STORAGE_SCHEDULES, JSON.stringify(state.schedules));
}

let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}

function formatRelative(ts) {
  if (!ts || ts <= 0) return 'Sem registo';
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 60) return 'Agora';
  if (diffSec < 3600) return `Há ${Math.floor(diffSec / 60)}m`;
  if (diffSec < 86400) return `Há ${Math.floor(diffSec / 3600)}h`;
  return `Há ${Math.floor(diffSec / 86400)}d`;
}

function formatCountdown(msRemaining) {
  const totalSec = Math.max(0, Math.floor(msRemaining / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

function isMemberActive(m, now = Date.now()) {
  if (!m) return false;
  const txt = (m.state || '').trim();
  if (!txt || txt === '...') return false;
  if (m.expiresAt && m.expiresAt > 0 && now >= m.expiresAt) return false;
  return true;
}

// ── Dialog Light-Dismiss Fallback (Safari) ──
function setupDialogs() {
  document.querySelectorAll('dialog').forEach((dlg) => {
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      dlg.addEventListener('click', (event) => {
        if (event.target !== dlg) return;
        const rect = dlg.getBoundingClientRect();
        const inside =
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width;
        if (!inside) dlg.close();
      });
    }
  });

  document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-close-dialog');
      document.getElementById(id)?.close();
    });
  });
}

// ── Theme Control (System / Light / Dark) ──
function applyThemePreference(mode) {
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (mode === 'light' || mode === 'dark') {
    localStorage.setItem(STORAGE_THEME, mode);
    if (meta) meta.content = mode;
  } else {
    localStorage.removeItem(STORAGE_THEME);
    if (meta) meta.content = 'light dark';
  }
  updateThemeButtons();
}

function updateThemeButtons() {
  const stored = localStorage.getItem(STORAGE_THEME);
  const current = stored === 'light' || stored === 'dark' ? stored : 'system';
  document.querySelectorAll('[data-theme]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-theme') === current);
  });
}

// ── Geolocation & Zone Resolution ──
async function resolveLocation({ forceRefresh = false } = {}) {
  if (forceRefresh || !state.lastCoords) {
    try {
      const coords = await getCurrentPosition(8000);
      state.lastCoords = coords;
    } catch (_) {
      // Keep previous coords if GPS unavailable/denied
    }
  }

  let locName = state.lastLocName || 'Desconhecido';
  if (state.lastCoords) {
    const matched = matchZone(state.lastCoords.lat, state.lastCoords.lng, state.zonesByMember, 'HUGO');
    if (matched) {
      locName = matched.nome;
    } else if (forceRefresh || !state.lastLocName || state.lastLocName === 'Desconhecido') {
      locName = await reverseGeocode(state.lastCoords.lat, state.lastCoords.lng);
    }
    state.lastLocName = locName;
    localStorage.setItem(STORAGE_LAST_LOC, locName);
  }

  document.getElementById('currentLocLabel').textContent = locName;
  return { locName, coords: state.lastCoords };
}

async function publishStatus({ emoji, text, color, auto = false, durationMins = 0, refreshGps = true }) {
  const { locName, coords } = await resolveLocation({ forceRefresh: refreshGps });
  const expiresAt = durationMins > 0 ? Date.now() + durationMins * 60_000 : 0;
  try {
    await fb.publishHugoStatus({
      emoji,
      state: text,
      color,
      loc: locName,
      auto,
      expiresAt,
      lat: coords?.lat,
      lng: coords?.lng
    });
    showToast(auto ? 'Estado limpo' : `Enviado: ${emoji} ${text}`);
  } catch (err) {
    showToast('Erro ao publicar estado');
    console.error(err);
  }
}

// ── Rendering ──
function renderMyStatus() {
  const m = state.members.HUGO || {};
  const now = Date.now();
  const active = isMemberActive(m, now);

  document.getElementById('myEmoji').textContent = active ? m.emoji || '📌' : '•••';
  document.getElementById('myStateText').textContent = active ? m.state : 'Sem estado ativo';

  const locStr = m.loc || state.lastLocName || 'Desconhecido';
  const timeStr = m.updatedAt ? formatRelative(m.updatedAt) : 'Ainda não publicado';
  document.getElementById('myMetaText').textContent = `📍 ${locStr} · ${timeStr}`;

  const checkEl = document.getElementById('myDeliveryCheck');
  if (m.updatedAt > 0 && !m.auto) {
    if (m.hubAckAt && m.hubAckAt >= m.updatedAt) {
      checkEl.textContent = '✓✓ Visto na moldura';
    } else {
      checkEl.textContent = '✓ Enviado';
    }
  } else {
    checkEl.textContent = '';
  }

  const timerBanner = document.getElementById('myTimerBanner');
  if (active && m.expiresAt > now) {
    timerBanner.textContent = `⏱️ Termina em ${formatCountdown(m.expiresAt - now)}`;
    timerBanner.classList.remove('hidden');
  } else {
    timerBanner.classList.add('hidden');
  }

  // Auto-clear expired timed status once when app is open
  if (m.expiresAt > 0 && now >= m.expiresAt && m.state && m.expiresAt !== state.lastExpiredHandledAt) {
    state.lastExpiredHandledAt = m.expiresAt;
    publishStatus({ emoji: '', text: '', color: '#888888', auto: true, refreshGps: false });
  }
}

function renderActivities() {
  const grid = document.getElementById('activitiesGrid');
  grid.replaceChildren();

  state.activities.forEach((act, idx) => {
    const card = document.createElement('div');
    card.className = 'activity-btn';
    card.style.setProperty('--act-color', act.cor || '#9333EA');
    card.setAttribute('role', 'button');
    card.tabIndex = 0;

    const emojiSpan = document.createElement('span');
    emojiSpan.className = 'activity-emoji';
    emojiSpan.textContent = act.emoji || '📌';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'activity-name';
    nameSpan.textContent = act.nome;

    card.append(emojiSpan, nameSpan);

    if (state.editActivities) {
      const actions = document.createElement('div');
      actions.className = 'activity-mini-actions';

      if (idx > 0) {
        const upBtn = document.createElement('button');
        upBtn.type = 'button';
        upBtn.className = 'mini-btn';
        upBtn.textContent = '↑';
        upBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          [state.activities[idx - 1], state.activities[idx]] = [state.activities[idx], state.activities[idx - 1]];
          saveActivities();
          renderActivities();
        });
        actions.appendChild(upBtn);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'mini-btn danger';
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        state.activities.splice(idx, 1);
        saveActivities();
        renderActivities();
      });
      actions.appendChild(delBtn);
      card.appendChild(actions);
    } else {
      const timerBtn = document.createElement('button');
      timerBtn.type = 'button';
      timerBtn.className = 'mini-btn';
      timerBtn.textContent = '⏱️';
      timerBtn.title = 'Definir duração';
      timerBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openTimerDialog(act);
      });
      card.appendChild(timerBtn);

      let pressTimer = null;
      let longPressed = false;
      card.addEventListener('pointerdown', () => {
        longPressed = false;
        pressTimer = setTimeout(() => {
          longPressed = true;
          openTimerDialog(act);
        }, 500);
      });
      const cancelPress = () => clearTimeout(pressTimer);
      card.addEventListener('pointerup', cancelPress);
      card.addEventListener('pointercancel', cancelPress);
      card.addEventListener('pointerleave', cancelPress);

      card.addEventListener('click', () => {
        if (longPressed) return;
        publishStatus({ emoji: act.emoji, text: act.nome, color: act.cor, auto: false });
      });
    }

    grid.appendChild(card);
  });
}

function renderFamilyBoard() {
  const container = document.getElementById('familyBoard');
  container.replaceChildren();
  const now = Date.now();

  for (const person of FAMILY_ORDER) {
    const m = state.members[person.key];
    const card = document.createElement('article');
    card.className = 'member-card';
    card.style.setProperty('--member-color', person.accent);

    const top = document.createElement('div');
    top.className = 'member-top';

    const nameEl = document.createElement('span');
    nameEl.className = 'member-name';
    nameEl.textContent = person.name;

    const timeEl = document.createElement('span');
    const rel = m?.updatedAt ? formatRelative(m.updatedAt) : 'Sem registo';
    timeEl.className = 'member-time' + (rel === 'Agora' ? ' recent' : '');
    timeEl.textContent = rel;
    top.append(nameEl, timeEl);

    const body = document.createElement('div');
    body.className = 'member-body';

    const textCol = document.createElement('div');
    const statusEl = document.createElement('div');
    statusEl.className = 'member-status';
    if (isMemberActive(m, now)) {
      statusEl.textContent = `${m.emoji || ''} ${m.state}`.trim();
    } else {
      statusEl.textContent = '•••';
    }

    const locEl = document.createElement('div');
    locEl.className = 'member-loc';
    locEl.textContent = `📍 ${m?.loc || 'Desconhecido'}`;
    textCol.append(statusEl, locEl);
    body.appendChild(textCol);

    if (person.key === 'MAE') {
      const kissBtn = document.createElement('button');
      kissBtn.type = 'button';
      kissBtn.className = 'kiss-btn';
      kissBtn.textContent = '😘 Beijinho';
      kissBtn.addEventListener('click', async () => {
        kissBtn.disabled = true;
        try {
          await fb.sendCommand('MAE', 'KISS');
          kissBtn.textContent = '😘 Enviado ✓';
          showToast('Beijinho enviado à Mãe!');
          setTimeout(() => {
            kissBtn.textContent = '😘 Beijinho';
            kissBtn.disabled = false;
          }, 2500);
        } catch (_) {
          kissBtn.disabled = false;
          showToast('Erro ao enviar beijinho');
        }
      });
      body.appendChild(kissBtn);
    }

    card.append(top, body);
    container.appendChild(card);
  }
}

function renderZones() {
  const list = document.getElementById('zonesList');
  list.replaceChildren();

  const ownRaw = state.zonesRaw.HUGO || {};
  const entries = Object.entries(ownRaw);

  if (entries.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'muted small-text';
    empty.textContent = 'Ainda não tens zonas guardadas. Toca no mapa ou em "+ Nova Zona".';
    list.appendChild(empty);
  } else {
    for (const [id, z] of entries) {
      const card = document.createElement('div');
      card.className = 'item-card';

      const info = document.createElement('div');
      info.className = 'item-card-info';
      const title = document.createElement('div');
      title.className = 'item-card-title';
      title.textContent = `📍 ${z.nome}`;
      const sub = document.createElement('div');
      sub.className = 'item-card-sub';
      sub.textContent = `Raio ${Math.round(z.raio || 150)} m · (${Number(z.lat).toFixed(4)}, ${Number(z.lng).toFixed(4)})`;
      info.append(title, sub);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'mini-btn danger';
      del.textContent = 'Apagar';
      del.addEventListener('click', async () => {
        await fb.deleteHugoZone(id);
        showToast(`Zona "${z.nome}" removida`);
      });

      card.append(info, del);
      list.appendChild(card);
    }
  }

  if (mapView) {
    mapView.render(state.zonesByMember, state.lastCoords);
  }
}

function renderSchedules() {
  const list = document.getElementById('schedulesList');
  list.replaceChildren();

  if (state.schedules.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'muted small-text';
    empty.textContent = 'Sem horários configurados.';
    list.appendChild(empty);
    return;
  }

  state.schedules.forEach((s, idx) => {
    const card = document.createElement('div');
    card.className = 'item-card';

    const info = document.createElement('div');
    info.className = 'item-card-info';
    const title = document.createElement('div');
    title.className = 'item-card-title';
    title.textContent = s.status;
    const daysTxt = (s.days || []).map((d) => DAY_NAMES[d] || d).join(', ');
    const sub = document.createElement('div');
    sub.className = 'item-card-sub';
    sub.textContent = `${s.start} – ${s.end} · ${daysTxt}`;
    info.append(title, sub);

    const right = document.createElement('div');
    right.className = 'section-actions';

    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = s.enabled !== false;
    toggle.addEventListener('change', () => {
      s.enabled = toggle.checked;
      saveSchedules();
    });

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'mini-btn danger';
    del.textContent = '✕';
    del.addEventListener('click', () => {
      state.schedules.splice(idx, 1);
      saveSchedules();
      renderSchedules();
    });

    right.append(toggle, del);
    card.append(info, right);
    list.appendChild(card);
  });
}

// ── Schedule Evaluation (while app is open) ──
function parseMins(hm) {
  const [h, m] = String(hm || '').split(':').map(Number);
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : -1;
}

function evaluateSchedules() {
  if (!fb.auth?.currentUser) return;
  const now = new Date();
  const jsDay = now.getDay(); // 0=Sun..6=Sat
  const day = jsDay === 0 ? 7 : jsDay; // 1=Mon..7=Sun
  const prevDay = day === 1 ? 7 : day - 1;
  const curMin = now.getHours() * 60 + now.getMinutes();

  let matched = null;
  for (const s of state.schedules) {
    if (s.enabled === false) continue;
    const start = parseMins(s.start);
    const end = parseMins(s.end);
    if (start < 0 || end < 0 || start === end) continue;
    const days = s.days || [];
    if (start < end) {
      if (days.includes(day) && curMin >= start && curMin < end) {
        matched = s;
        break;
      }
    } else {
      if ((days.includes(day) && curMin >= start) || (days.includes(prevDay) && curMin < end)) {
        matched = s;
        break;
      }
    }
  }

  const prevActiveId = localStorage.getItem(STORAGE_ACTIVE_SCHED) || '';
  if (matched && matched.id !== prevActiveId) {
    localStorage.setItem(STORAGE_ACTIVE_SCHED, matched.id);
    publishStatus({ emoji: '⏰', text: matched.status, color: '#3A64DA', auto: true, refreshGps: false });
  } else if (!matched && prevActiveId) {
    const prevSched = state.schedules.find((x) => x.id === prevActiveId);
    localStorage.removeItem(STORAGE_ACTIVE_SCHED);
    if (prevSched?.clearAtEnd) {
      publishStatus({ emoji: '', text: '', color: '#888888', auto: true, refreshGps: false });
    }
  }
}

// ── Commands from /commands/HUGO ──
async function handleIncomingCommands(commandsMap) {
  const now = Date.now();
  const maxAgeMs = 6 * 3600 * 1000;

  for (const [id, cmd] of Object.entries(commandsMap || {})) {
    if (!cmd || cmd.ackAt > 0 || state.seenCommandIds.has(id)) continue;
    if (cmd.createdAt && now - cmd.createdAt > maxAgeMs) continue;
    state.seenCommandIds.add(id);

    if (cmd.type === 'KISS') {
      const fromName = cmd.from === 'MAE' ? 'Mãe' : cmd.from || 'Família';
      document.getElementById('kissBannerText').textContent = `😘 Beijinho de ${fromName}!`;
      document.getElementById('kissBanner').classList.remove('hidden');
      if (state.kissSound) playKissChime();
      await fb.ackHugoCommand(id).catch(() => {});
    } else if (cmd.type === 'UPDATE') {
      const current = state.members.HUGO || {};
      const active = isMemberActive(current, now);
      await publishStatus({
        emoji: active ? current.emoji : '',
        text: active ? current.state : '',
        color: active ? current.color : '#888888',
        auto: !active,
        refreshGps: true
      });
      await fb.ackHugoCommand(id).catch(() => {});
    }
  }
}

// ── Dialog Openers ──
function openTimerDialog(act) {
  state.pendingTimerActivity = act;
  document.getElementById('timerActivityPreview').textContent = `${act.emoji} ${act.nome}`;
  document.getElementById('timerDialog').showModal();
}

function openZoneDialog(lat, lng) {
  const latVal = Number.isFinite(lat) ? lat : state.lastCoords?.lat ?? 38.7223;
  const lngVal = Number.isFinite(lng) ? lng : state.lastCoords?.lng ?? -9.1393;
  document.getElementById('zoneName').value = '';
  document.getElementById('zoneRadius').value = '150';
  document.getElementById('zoneRadiusValue').textContent = '150 m';
  document.getElementById('zoneLat').value = Number(latVal).toFixed(6);
  document.getElementById('zoneLng').value = Number(lngVal).toFixed(6);
  document.getElementById('zoneDialog').showModal();
}

// ── Bootstrapping & Event Wiring ──
function wireEvents() {
  setupDialogs();
  updateThemeButtons();

  // Tabs
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-tab');
      document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === targetId));
      document.getElementById('quickMsgForm').classList.toggle('hidden', targetId !== 'tabBoard');

      if (targetId === 'tabZones') {
        if (!mapView) {
          mapView = new ZonesMapView('zonesMap', (lat, lng) => openZoneDialog(lat, lng));
        }
        mapView.ensureInit(state.lastCoords?.lat, state.lastCoords?.lng);
        mapView.invalidate();
        mapView.render(state.zonesByMember, state.lastCoords);
      }
    });
  });

  // Theme buttons + cross-tab sync
  document.querySelectorAll('[data-theme]').forEach((btn) => {
    btn.addEventListener('click', () => applyThemePreference(btn.getAttribute('data-theme')));
  });
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_THEME) {
      applyThemePreference(e.newValue || 'system');
    }
  });

  // Kiss banner close
  document.getElementById('btnCloseKissBanner').addEventListener('click', () => {
    document.getElementById('kissBanner').classList.add('hidden');
  });

  // GPS refresh
  document.getElementById('btnRefreshGps').addEventListener('click', async () => {
    showToast('A atualizar GPS...');
    const { locName } = await resolveLocation({ forceRefresh: true });
    showToast(`Localização: ${locName}`);
  });

  // Clear status
  document.getElementById('btnClearStatus').addEventListener('click', () => {
    publishStatus({ emoji: '', text: '', color: '#888888', auto: true, refreshGps: false });
  });

  // Quick message
  document.getElementById('quickMsgForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('quickMsgInput');
    const msg = input.value.trim();
    if (!msg) return;
    input.value = '';
    await publishStatus({ emoji: '💬', text: msg, color: '#9333EA', auto: false });
  });

  // Activities edit/add/timer
  document.getElementById('btnToggleEditActivities').addEventListener('click', (e) => {
    state.editActivities = !state.editActivities;
    e.currentTarget.textContent = state.editActivities ? 'Concluir' : 'Editar';
    renderActivities();
  });

  document.getElementById('btnAddActivity').addEventListener('click', () => {
    document.getElementById('actEmoji').value = '📌';
    document.getElementById('actName').value = '';
    document.getElementById('actColor').value = '#9333EA';
    document.getElementById('activityDialog').showModal();
  });

  document.getElementById('activityForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const emoji = document.getElementById('actEmoji').value.trim() || '📌';
    const nome = document.getElementById('actName').value.trim();
    const cor = document.getElementById('actColor').value || '#9333EA';
    if (!nome) return;
    state.activities.push({ emoji, nome, cor });
    saveActivities();
    renderActivities();
    document.getElementById('activityDialog').close();
  });

  document.querySelectorAll('#timerDialog [data-mins]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mins = Number(btn.getAttribute('data-mins')) || 0;
      const act = state.pendingTimerActivity;
      document.getElementById('timerDialog').close();
      if (act) {
        publishStatus({ emoji: act.emoji, text: act.nome, color: act.cor, durationMins: mins });
      }
    });
  });

  // Zones
  document.getElementById('btnAddZone').addEventListener('click', () => openZoneDialog());
  document.getElementById('zoneRadius').addEventListener('input', (e) => {
    document.getElementById('zoneRadiusValue').textContent = `${e.target.value} m`;
  });
  document.getElementById('btnZoneUseCurrentGps').addEventListener('click', async () => {
    try {
      const coords = await getCurrentPosition(8000);
      state.lastCoords = coords;
      document.getElementById('zoneLat').value = coords.lat.toFixed(6);
      document.getElementById('zoneLng').value = coords.lng.toFixed(6);
    } catch (_) {
      showToast('Não foi possível obter GPS');
    }
  });
  document.getElementById('zoneForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const nome = document.getElementById('zoneName').value.trim();
    const lat = Number(document.getElementById('zoneLat').value);
    const lng = Number(document.getElementById('zoneLng').value);
    const raio = Number(document.getElementById('zoneRadius').value) || 150;
    if (!nome || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
    await fb.addHugoZone({ nome, lat, lng, raio, icon: 'pin' });
    document.getElementById('zoneDialog').close();
    showToast(`Zona "${nome}" guardada`);
  });

  // Schedules
  document.getElementById('btnAddSchedule').addEventListener('click', () => {
    document.getElementById('schedStatus').value = '';
    document.getElementById('scheduleDialog').showModal();
  });
  document.getElementById('scheduleForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const status = document.getElementById('schedStatus').value.trim();
    const start = document.getElementById('schedStart').value;
    const end = document.getElementById('schedEnd').value;
    const clearAtEnd = document.getElementById('schedClearAtEnd').checked;
    const days = Array.from(document.querySelectorAll('#schedDays input:checked')).map((el) => Number(el.value));
    if (!status || days.length === 0) return;
    state.schedules.push({
      id: `${Date.now()}`,
      status,
      start,
      end,
      days,
      clearAtEnd,
      enabled: true
    });
    saveSchedules();
    renderSchedules();
    document.getElementById('scheduleDialog').close();
  });

  // Sound & Logout
  const toggleSound = document.getElementById('toggleKissSound');
  toggleSound.checked = state.kissSound;
  toggleSound.addEventListener('change', () => {
    state.kissSound = toggleSound.checked;
    localStorage.setItem(STORAGE_SOUND, String(state.kissSound));
  });
  document.getElementById('btnTestSound').addEventListener('click', () => playKissChime());
  document.getElementById('btnLogout').addEventListener('click', () => fb.signOut());
}

function startAuthenticatedSession(user) {
  document.getElementById('loginView').classList.add('hidden');
  document.getElementById('appShell').classList.remove('hidden');
  document.getElementById('settingsAccountInfo').textContent = `Sessão ativa (${user.email || 'Hugo'})`;

  renderActivities();
  renderFamilyBoard();
  renderSchedules();

  fb.subscribeAll({
    onConnected: (ok) => {
      state.connected = ok;
      document.getElementById('connSubtitle').textContent = ok ? 'Online · Tempo real' : 'Offline (cache local)';
    },
    onMembers: (members) => {
      state.members = members;
      renderMyStatus();
      renderFamilyBoard();
    },
    onZones: (zonesRaw) => {
      state.zonesRaw = zonesRaw;
      const normalized = {};
      for (const [owner, map] of Object.entries(zonesRaw)) {
        normalized[owner] = Object.values(map || {});
      }
      state.zonesByMember = normalized;
      renderZones();
    },
    onCommands: (cmds) => handleIncomingCommands(cmds)
  });

  resolveLocation({ forceRefresh: true }).then(() => renderMyStatus());
  evaluateSchedules();
}

function initAuthFlow() {
  const existingCfg = loadFirebaseConfig();
  const setupDetails = document.getElementById('firebaseSetupDetails');
  if (!existingCfg) {
    setupDetails.open = true;
    document.getElementById('loginView').classList.remove('hidden');
  } else {
    fb.init(existingCfg);
    fb.onAuthChange((user) => {
      if (user) {
        startAuthenticatedSession(user);
      } else {
        document.getElementById('appShell').classList.add('hidden');
        document.getElementById('loginView').classList.remove('hidden');
      }
    });
  }

  document.getElementById('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('loginError');
    errEl.classList.add('hidden');

    let cfg = loadFirebaseConfig();
    if (!cfg) {
      const apiKey = document.getElementById('cfgApiKey').value.trim();
      const databaseURL = document.getElementById('cfgDbUrl').value.trim();
      const projectId = document.getElementById('cfgProjectId').value.trim();
      const appId = document.getElementById('cfgAppId').value.trim();
      if (!apiKey || !databaseURL || !projectId) {
        errEl.textContent = 'Preenche os dados de Configuração Firebase (API Key, Database URL, Project ID).';
        errEl.classList.remove('hidden');
        return;
      }
      cfg = {
        apiKey,
        authDomain: `${projectId}.firebaseapp.com`,
        databaseURL,
        projectId,
        appId
      };
      saveFirebaseConfig(cfg);
      fb.init(cfg);
      fb.onAuthChange((user) => {
        if (user) startAuthenticatedSession(user);
      });
    }

    const email = document.getElementById('loginEmail').value.trim();
    const pass = document.getElementById('loginPassword').value;
    try {
      await fb.signIn(email, pass);
    } catch (err) {
      errEl.textContent = 'Credenciais inválidas ou erro de ligação.';
      errEl.classList.remove('hidden');
      console.error(err);
    }
  });
}

// Register Service Worker & start timers
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

wireEvents();
initAuthFlow();

// Periodic UI tick for relative times, countdowns, and schedules
setInterval(() => {
  if (!fb.auth?.currentUser) return;
  renderMyStatus();
  renderFamilyBoard();
}, 1000);

setInterval(() => {
  evaluateSchedules();
}, 30000);
