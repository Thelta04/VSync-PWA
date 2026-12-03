export function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function matchZone(lat, lng, allZonesByMember, ownKey = 'HUGO') {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const ownList = allZonesByMember[ownKey] || [];
  for (const z of ownList) {
    if (haversineMeters(lat, lng, z.lat, z.lng) <= (z.raio || 150)) {
      return z;
    }
  }
  for (const [owner, list] of Object.entries(allZonesByMember)) {
    if (owner === ownKey) continue;
    for (const z of list || []) {
      if (haversineMeters(lat, lng, z.lat, z.lng) <= (z.raio || 150)) {
        return z;
      }
    }
  }
  return null;
}

export function getCurrentPosition(timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('Geolocalização não suportada'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      (err) => reject(err),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 60000 }
    );
  });
}

export async function reverseGeocode(lat, lng) {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&zoom=14&addressdetails=1`;
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!res.ok) return 'Desconhecido';
    const data = await res.json();
    const addr = data.address || {};
    return (
      addr.suburb ||
      addr.village ||
      addr.town ||
      addr.city ||
      addr.municipality ||
      addr.county ||
      'Desconhecido'
    );
  } catch (_) {
    return 'Desconhecido';
  }
}

export class ZonesMapView {
  constructor(containerId, onMapTap) {
    this.containerId = containerId;
    this.onMapTap = onMapTap;
    this.map = null;
    this.layerGroup = null;
  }

  ensureInit(centerLat = 38.7223, centerLng = -9.1393) {
    if (this.map || typeof window.L === 'undefined') return;
    const el = document.getElementById(this.containerId);
    if (!el) return;

    this.map = window.L.map(this.containerId).setView([centerLat, centerLng], 13);
    window.L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap'
    }).addTo(this.map);

    this.layerGroup = window.L.layerGroup().addTo(this.map);
    this.map.on('click', (ev) => {
      if (this.onMapTap) this.onMapTap(ev.latlng.lat, ev.latlng.lng);
    });
  }

  invalidate() {
    if (this.map) {
      setTimeout(() => this.map.invalidateSize(), 100);
    }
  }

  render(zonesByMember, userCoords) {
    if (!this.map || !this.layerGroup || typeof window.L === 'undefined') return;
    this.layerGroup.clearLayers();

    if (userCoords && Number.isFinite(userCoords.lat) && Number.isFinite(userCoords.lng)) {
      window.L.circleMarker([userCoords.lat, userCoords.lng], {
        radius: 8,
        color: '#FFFFFF',
        weight: 2,
        fillColor: '#9333EA',
        fillOpacity: 1
      })
        .bindPopup('Tu (Hugo)')
        .addTo(this.layerGroup);
    }

    for (const [owner, zones] of Object.entries(zonesByMember || {})) {
      const isOwn = owner === 'HUGO';
      const color = isOwn ? '#9333EA' : '#3A64DA';
      for (const z of zones || []) {
        window.L.circle([z.lat, z.lng], {
          radius: z.raio || 150,
          color,
          fillColor: color,
          fillOpacity: isOwn ? 0.22 : 0.12,
          weight: 2
        })
          .bindPopup(`${z.nome} (${owner})`)
          .addTo(this.layerGroup);
      }
    }
  }

  centerOn(lat, lng, zoom = 15) {
    if (this.map && Number.isFinite(lat) && Number.isFinite(lng)) {
      this.map.setView([lat, lng], zoom);
    }
  }
}
