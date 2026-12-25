// 지도 엔진(MapLibre GL JS) 초기화 · 테마 · 거점 마커
import { HUBS } from './data.js';

const STYLE_URLS = {
  light: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
  dark: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json'
};

export const HOME_VIEW = { center: [124.8, 37.6], zoom: 4.15 };
export const THEME_COLORS = {
  light: {
    line: '#0f766e', lineHalo: '#ffffff', text: '#0f172a', panel: '#ffffff',
    accent: '#b45309', hi: '#f59e0b', grid: 'rgba(15,23,42,0.08)', chartText: '#334155'
  },
  dark: {
    line: '#5eead4', lineHalo: '#020617', text: '#e2e8f0', panel: '#0f172a',
    accent: '#fbbf24', hi: '#fbbf24', grid: 'rgba(226,232,240,0.10)', chartText: '#cbd5e1'
  }
};

export const appState = {
  map: null,
  theme: 'light',
  tab: 'analysis',
  hubVisible: true,
  selectedHubId: null,
  briefingOpen: false
};

const styleHooks = [];
const themeListeners = [];
const hubMarkers = new Map();

export function onStyleReady(fn) { styleHooks.push(fn); }
export function onThemeChange(fn) { themeListeners.push(fn); }

export function tc() { return THEME_COLORS[appState.theme]; }

export function createMap() {
  const savedTheme = localStorage.getItem('geoStudio.theme');
  appState.theme = savedTheme === 'dark' ? 'dark' : 'light';
  applyThemeAttr();

  const map = new maplibregl.Map({
    container: 'map',
    style: STYLE_URLS[appState.theme],
    center: HOME_VIEW.center,
    zoom: HOME_VIEW.zoom,
    minZoom: 1.2,
    maxZoom: 16,
    dragRotate: false,
    pitchWithRotate: false,
    attributionControl: false,
    touchPitch: false
  });
  appState.map = map;

  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.addControl(new maplibregl.ScaleControl({ maxWidth: 120, unit: 'metric' }), 'bottom-right');
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');

  map.on('style.load', () => {
    hubMarkers.forEach((m) => m.remove());
    hubMarkers.clear();
    styleHooks.forEach((fn) => { try { fn(); } catch (e) { console.error('[style hook]', e); } });
    buildHubMarkers();
    updateHubVisibility();
  });

  map.on('zoom', updateLabelDensity);
  map.on('load', () => { updateLabelDensity(); });

  return map;
}

function applyThemeAttr() {
  document.documentElement.dataset.theme = appState.theme;
}

export function setTheme(theme) {
  appState.theme = theme;
  localStorage.setItem('geoStudio.theme', theme);
  applyThemeAttr();
  if (appState.map) {
    appState.map.setStyle(STYLE_URLS[theme]);
  }
  themeListeners.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } });
}

// ── 레이어 도우미 ─────────────────────────────────────────
function styleReady(map) {
  // 주의: MapLibre는 'style.load' 이벤트가 발생하는 순간 isStyleLoaded()가 아직 false일 수 있다.
  // 맵과 스타일 객체 존재 여부만 확인하고, 실제 호출은 try/catch로 감싼다.
  try { return !!(map && map.style); } catch (e) { return false; }
}

export function ensureSource(id, data) {
  const map = appState.map;
  if (!styleReady(map)) return;
  try {
    if (map.getSource(id)) {
      map.getSource(id).setData(data);
    } else {
      map.addSource(id, { type: 'geojson', data });
    }
  } catch (e) { console.warn('ensureSource', id, e); }
}

export function setSourceData(id, data) {
  const map = appState.map;
  if (!styleReady(map)) return;
  try {
    const s = map.getSource(id);
    if (s) s.setData(data);
  } catch (e) { console.warn('setSourceData', id, e); }
}

export function ensureLayer(layer, beforeId) {
  const map = appState.map;
  if (!styleReady(map)) return;
  try {
    if (!map.getLayer(layer.id)) {
      map.addLayer(layer, beforeId);
    }
  } catch (e) { console.warn('ensureLayer', layer.id, e); }
}

export function removeLayerIfAny(id) {
  const map = appState.map;
  if (!styleReady(map)) return;
  try {
    if (map.getLayer(id)) map.removeLayer(id);
    if (map.getSource(id)) map.removeSource(id);
  } catch (e) { /* 무시 */ }
}

// ── 핵심 거점 마커 (DOM 마커 — 한글 라벨) ────────────────────
const LABEL_POS = {
  seoul: 'right', gyodong: 'left', kaesong: 'bottom', pyongyang: 'left',
  sinuiju: 'bottom', dandong: 'right', rason: 'left', beijing: 'right',
  shanghai: 'right', shenyang: 'right', tokyo: 'right', vladivostok: 'right',
  ulaanbaatar: 'right', newdelhi: 'left', islamabad: 'right'
};
const PRIMARY_HUBS = new Set(['seoul', 'beijing', 'tokyo', 'pyongyang', 'newdelhi', 'islamabad']);

export function buildHubMarkers() {
  const map = appState.map;
  if (!map) return;
  HUBS.forEach((hub) => {
    const wrap = document.createElement('div');
    wrap.className = 'hub-wrap';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'hub-marker lp-' + (LABEL_POS[hub.id] || 'right');
    if (PRIMARY_HUBS.has(hub.id)) btn.classList.add('primary');
    btn.dataset.hubId = hub.id;
    btn.setAttribute('aria-label', hub.name + ' 지역 브리핑 열기');
    btn.innerHTML = '<span class="hub-dot"></span><span class="hub-name">' + escapeHtml(hub.name) + '</span>';
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (window.__openHub) window.__openHub(hub.id);
    });
    wrap.appendChild(btn);
    const marker = new maplibregl.Marker({ element: wrap, anchor: 'center' })
      .setLngLat([hub.lng, hub.lat])
      .addTo(map);
    hubMarkers.set(hub.id, marker);
  });
}

function updateLabelDensity() {
  const map = appState.map;
  if (!map || !map.getContainer) return;
  const z = map.getZoom();
  map.getContainer().classList.toggle('labels-tight', z < 5.0);
  map.getContainer().classList.toggle('labels-min', z < 3.2);
}

export function updateHubVisibility() {
  const map = appState.map;
  if (!map) return;
  map.getContainer().classList.toggle('hubs-hidden', !appState.hubVisible);
}

export function setHubSelected(id) {
  appState.selectedHubId = id;
  document.querySelectorAll('.hub-marker').forEach((el) => {
    el.classList.toggle('selected', el.dataset.hubId === id);
  });
}

export function flyTo(lng, lat, zoom = 6.2, padding = null) {
  if (!appState.map) return;
  const opts = { center: [lng, lat], zoom, speed: 0.9, curve: 1.35, essential: true };
  if (padding) opts.padding = padding;
  appState.map.flyTo(opts);
}

export function resetView() {
  if (!appState.map) return;
  appState.map.flyTo({ center: HOME_VIEW.center, zoom: HOME_VIEW.zoom, speed: 0.9, essential: true });
}

export function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
