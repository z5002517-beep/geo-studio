// ② 경계·메모·그리기 — 점·선·다각형, Turf 측정, GeoJSON 경량화, localStorage 자동 저장
import {
  appState, ensureSource, ensureLayer, onStyleReady, escapeHtml, flyTo
} from './mapcore.js';

const LS_KEY = 'geoStudio.workspace.v1';
const SRC = 'ws-src';
const SRC_SEL = 'ws-sel';
const SRC_VERT = 'ws-vert';
const SRC_DRAFT = 'ws-draft';
const SRC_MEASURE = 'ws-measure';
const SRC_GJ = 'gj-preview';

let features = [];
let selectedId = null;
let tool = null;            // null | 'point' | 'line' | 'polygon' | 'measure'
let draft = [];             // [[lng,lat], ...]
let measure = null;         // {a:[lng,lat], b:[lng,lat]|null}
let dragging = null;        // {id, idx}
let measureLabel = null;    // DOM marker
let gj = null;              // GeoJSON 단순화 상태
let idCounter = 1;

const $ = (id) => document.getElementById(id);

function T() { return window.TurfLib; }

// ── 저장/불러오기 ────────────────────────────────────────────
function save() {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify({ version: 1, features, savedAt: new Date().toISOString() }));
    const el = $('wsSaved');
    if (el) el.textContent = '자동 저장됨 · ' + new Date().toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch (e) { console.warn('저장 실패', e); }
}

function load() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (data && Array.isArray(data.features)) {
      features = data.features.filter((f) => f && f.kind && Array.isArray(f.coords));
      const maxId = features.reduce((m, f) => {
        const n = parseInt(String(f.id).replace(/\D/g, ''), 10);
        return Number.isFinite(n) ? Math.max(m, n) : m;
      }, 0);
      idCounter = maxId + 1;
    }
  } catch (e) { console.warn('불러오기 실패', e); }
}

function newId() { return 'ws-' + (idCounter++); }

// ── GeoJSON 변환 ─────────────────────────────────────────────
function closedRing(coords) {
  const ring = coords.map((c) => [c[0], c[1]]);
  const a = ring[0], b = ring[ring.length - 1];
  if (!a || !b || a[0] !== b[0] || a[1] !== b[1]) ring.push([a[0], a[1]]);
  return ring;
}

function featToGeoJSON(f) {
  let geometry;
  if (f.kind === 'point') geometry = { type: 'Point', coordinates: f.coords[0] };
  else if (f.kind === 'line') geometry = { type: 'LineString', coordinates: f.coords };
  else geometry = { type: 'Polygon', coordinates: [closedRing(f.coords)] };
  return {
    type: 'Feature',
    properties: { id: f.id, kind: f.kind, name: f.name || '', memo: f.memo || '', source: f.source || '', date: f.date || '' },
    geometry
  };
}

function allFC() {
  return { type: 'FeatureCollection', features: features.map(featToGeoJSON) };
}

function selectedFC() {
  const f = features.find((x) => x.id === selectedId);
  if (!f) return { type: 'FeatureCollection', features: [] };
  const gjf = featToGeoJSON(f);
  if (gjf.geometry.type === 'Polygon') {
    // 선택 강조는 테두리만 필요하므로 외곽선 LineString도 함께 그린다
    const line = {
      type: 'Feature', properties: gjf.properties,
      geometry: { type: 'LineString', coordinates: closedRing(f.coords) }
    };
    return { type: 'FeatureCollection', features: [gjf, line] };
  }
  return { type: 'FeatureCollection', features: [gjf] };
}

function verticesFC() {
  const f = features.find((x) => x.id === selectedId);
  if (!f || tool) return { type: 'FeatureCollection', features: [] };
  const pts = f.coords.map((c, i) => ({
    type: 'Feature',
    properties: { fid: f.id, idx: i, kind: f.kind },
    geometry: { type: 'Point', coordinates: [c[0], c[1]] }
  }));
  return { type: 'FeatureCollection', features: pts };
}

function draftFC() {
  const feats = [];
  const cs = draft;
  if (cs.length >= 2) {
    const coords = tool === 'polygon' && cs.length >= 3 ? cs.concat([cs[0]]) : cs;
    feats.push({
      type: 'Feature', properties: { kind: 'draft' },
      geometry: { type: tool === 'polygon' && cs.length >= 3 ? 'Polygon' : 'LineString',
        coordinates: tool === 'polygon' && cs.length >= 3 ? [coords] : coords }
    });
  }
  cs.forEach((c) => feats.push({
    type: 'Feature', properties: { kind: 'draft-pt' },
    geometry: { type: 'Point', coordinates: [c[0], c[1]] }
  }));
  return { type: 'FeatureCollection', features: feats };
}

function measureFC() {
  const feats = [];
  if (measure && measure.a) {
    feats.push({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: measure.a } });
    if (measure.b) {
      feats.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [measure.a, measure.b] } });
      feats.push({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: measure.b } });
    }
  }
  return { type: 'FeatureCollection', features: feats };
}

// ── 레이어 ───────────────────────────────────────────────────
function addDrawLayers() {
  const map = appState.map;
  if (!map) return;
  ensureSource(SRC, allFC());
  ensureSource(SRC_SEL, selectedFC());
  ensureSource(SRC_VERT, verticesFC());
  ensureSource(SRC_DRAFT, draftFC());
  ensureSource(SRC_MEASURE, measureFC());
  ensureSource(SRC_GJ, gj && gj.show ? gj.current : { type: 'FeatureCollection', features: [] });

  // GeoJSON 경량화 미리보기
  ensureLayer({
    id: 'gj-fill', type: 'fill', source: SRC_GJ,
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'fill-color': '#0ea5e9', 'fill-opacity': 0.10 }
  });
  ensureLayer({
    id: 'gj-line', type: 'line', source: SRC_GJ,
    paint: { 'line-color': '#0ea5e9', 'line-width': 1.8, 'line-opacity': 0.9, 'line-dasharray': [3, 1] }
  });
  ensureLayer({
    id: 'gj-point', type: 'circle', source: SRC_GJ,
    filter: ['==', ['geometry-type'], 'Point'],
    paint: { 'circle-radius': 4, 'circle-color': '#0ea5e9', 'circle-stroke-color': '#fff', 'circle-stroke-width': 1 }
  });

  ensureLayer({
    id: 'ws-fill', type: 'fill', source: SRC,
    filter: ['==', ['get', 'kind'], 'polygon'],
    paint: { 'fill-color': '#0f766e', 'fill-opacity': 0.16 }
  });
  ensureLayer({
    id: 'ws-line', type: 'line', source: SRC,
    filter: ['in', ['get', 'kind'], ['literal', ['line', 'polygon']]],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#0f766e', 'line-width': 2.4 }
  });
  ensureLayer({
    id: 'ws-points', type: 'circle', source: SRC,
    filter: ['==', ['get', 'kind'], 'point'],
    paint: {
      'circle-radius': 7, 'circle-color': '#b45309',
      'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2
    }
  });

  ensureLayer({
    id: 'ws-sel-fill', type: 'fill', source: SRC_SEL,
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'fill-color': '#f59e0b', 'fill-opacity': 0.10 }
  });
  ensureLayer({
    id: 'ws-sel-line', type: 'line', source: SRC_SEL,
    filter: ['==', ['geometry-type'], 'LineString'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#f59e0b', 'line-width': 3.4 }
  });
  ensureLayer({
    id: 'ws-sel-point', type: 'circle', source: SRC_SEL,
    filter: ['==', ['geometry-type'], 'Point'],
    paint: { 'circle-radius': 10, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#f59e0b', 'circle-stroke-width': 3 }
  });

  ensureLayer({
    id: 'ws-vert-circle', type: 'circle', source: SRC_VERT,
    paint: {
      'circle-radius': 5.5, 'circle-color': '#f59e0b',
      'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2
    }
  });

  ensureLayer({
    id: 'ws-draft-fill', type: 'fill', source: SRC_DRAFT,
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'fill-color': '#f59e0b', 'fill-opacity': 0.14 }
  });
  ensureLayer({
    id: 'ws-draft-line', type: 'line', source: SRC_DRAFT,
    filter: ['in', ['geometry-type'], ['literal', ['LineString', 'Polygon']]],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#f59e0b', 'line-width': 2.6, 'line-dasharray': [2, 1.5] }
  });
  ensureLayer({
    id: 'ws-draft-pt', type: 'circle', source: SRC_DRAFT,
    filter: ['==', ['geometry-type'], 'Point'],
    paint: { 'circle-radius': 5, 'circle-color': '#f59e0b', 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.6 }
  });

  ensureLayer({
    id: 'ws-measure-line', type: 'line', source: SRC_MEASURE,
    filter: ['==', ['geometry-type'], 'LineString'],
    paint: { 'line-color': '#dc2626', 'line-width': 2.2, 'line-dasharray': [2, 2] }
  });
  ensureLayer({
    id: 'ws-measure-pt', type: 'circle', source: SRC_MEASURE,
    filter: ['==', ['geometry-type'], 'Point'],
    paint: { 'circle-radius': 5, 'circle-color': '#dc2626', 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.6 }
  });

  refreshSources();
  syncWorkspaceVisibility();
  bindMapEvents();
}

const WS_LAYERS = ['gj-fill', 'gj-line', 'gj-point', 'ws-fill', 'ws-line', 'ws-points',
  'ws-sel-fill', 'ws-sel-line', 'ws-sel-point', 'ws-vert-circle', 'ws-draft-fill', 'ws-draft-line',
  'ws-draft-pt', 'ws-measure-line', 'ws-measure-pt'];

// 작업 레이어는 ② 경계·메모·그리기 탭에서만 보이게 한다
export function syncWorkspaceVisibility() {
  const map = appState.map;
  if (!map) return;
  const vis = appState.tab === 'workspace' ? 'visible' : 'none';
  WS_LAYERS.forEach((id) => {
    if (map.getLayer(id)) {
      try { map.setLayoutProperty(id, 'visibility', vis); } catch (e) { /* 무시 */ }
    }
  });
}

function refreshSources() {
  const map = appState.map;
  if (!map) return;
  if (map.getSource(SRC)) map.getSource(SRC).setData(allFC());
  if (map.getSource(SRC_SEL)) map.getSource(SRC_SEL).setData(selectedFC());
  if (map.getSource(SRC_VERT)) map.getSource(SRC_VERT).setData(verticesFC());
  if (map.getSource(SRC_DRAFT)) map.getSource(SRC_DRAFT).setData(draftFC());
  if (map.getSource(SRC_MEASURE)) map.getSource(SRC_MEASURE).setData(measureFC());
  if (map.getSource(SRC_GJ)) map.getSource(SRC_GJ).setData(gj && gj.show ? gj.current : { type: 'FeatureCollection', features: [] });
}

// ── 지도 상호작용 ────────────────────────────────────────────
let eventsBound = false;
function bindMapEvents() {
  const map = appState.map;
  if (!map || eventsBound) return;
  eventsBound = true;

  map.on('click', (e) => {
    if (appState.tab !== 'workspace' || appState.storyPicking) return;
    onMapClick(e);
  });

  map.on('dblclick', (e) => {
    if (appState.tab !== 'workspace') return;
    if (tool === 'line' || tool === 'polygon') {
      e.preventDefault();
      // 더블클릭의 두 번째 클릭으로 같은 자리가 중복 입력될 수 있어 제거
      if (draft.length >= 2) {
        const a = draft[draft.length - 1], b = draft[draft.length - 2];
        if (Math.abs(a[0] - b[0]) < 1e-5 && Math.abs(a[1] - b[1]) < 1e-5) draft.pop();
      }
      finishDrawing();
    }
  });

  // 호버 커서
  const hoverLayers = ['ws-points', 'ws-line', 'ws-fill'];
  hoverLayers.forEach((id) => {
    map.on('mouseenter', id, () => { if (!tool && appState.tab === 'workspace') map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', id, () => { if (!tool) map.getCanvas().style.cursor = ''; });
  });
  map.on('mouseenter', 'ws-vert-circle', () => { if (!tool) map.getCanvas().style.cursor = 'grab'; });
  map.on('mouseleave', 'ws-vert-circle', () => { if (!tool) map.getCanvas().style.cursor = ''; });

  // 꼭짓점 드래그
  map.on('mousedown', 'ws-vert-circle', (e) => {
    if (appState.tab !== 'workspace' || tool) return;
    const p = e.features && e.features[0] && e.features[0].properties;
    if (!p) return;
    dragging = { id: p.fid, idx: Number(p.idx) };
    map.dragPan.disable();
    map.getCanvas().style.cursor = 'grabbing';
    if (e.preventDefault) e.preventDefault();
  });
  map.on('mousemove', (e) => {
    if (!dragging) return;
    const f = features.find((x) => x.id === dragging.id);
    if (!f) { dragging = null; return; }
    f.coords[dragging.idx] = [e.lngLat.lng, e.lngLat.lat];
    refreshSources();
  });
  map.on('mouseup', () => {
    if (!dragging) return;
    dragging = null;
    map.dragPan.enable();
    map.getCanvas().style.cursor = '';
    save();
    renderList();
    updateEditor();
  });
}

function onMapClick(e) {
  const map = appState.map;
  const lngLat = [e.lngLat.lng, e.lngLat.lat];

  if (tool === 'point') {
    const n = features.filter((f) => f.kind === 'point').length + 1;
    const f = {
      id: newId(), kind: 'point', name: `메모 ${n}`, memo: '', source: '', date: today(),
      coords: [lngLat]
    };
    features.push(f);
    selectedId = f.id;
    setTool(null);
    save();
    refreshSources();
    renderList();
    updateEditor();
    return;
  }

  if (tool === 'line' || tool === 'polygon') {
    // 다각형: 첫 점 근처를 클릭하면 닫기
    if (tool === 'polygon' && draft.length >= 3) {
      const p0 = map.project(draft[0]);
      const dist = Math.hypot(p0.x - e.point.x, p0.y - e.point.y);
      if (dist < 12) { finishDrawing(); return; }
    }
    draft.push(lngLat);
    if (map.getSource(SRC_DRAFT)) map.getSource(SRC_DRAFT).setData(draftFC());
    updateDrawHint();
    return;
  }

  if (tool === 'measure') {
    if (!measure || (measure.a && measure.b)) {
      measure = { a: lngLat, b: null };
    } else if (!measure.b) {
      measure.b = lngLat;
    }
    if (map.getSource(SRC_MEASURE)) map.getSource(SRC_MEASURE).setData(measureFC());
    updateMeasureLabel();
    updateMeasureInfo();
    return;
  }

  // 선택
  const layers = ['ws-points', 'ws-line', 'ws-fill'].filter((id) => map.getLayer(id));
  const hits = layers.length ? map.queryRenderedFeatures(e.point, { layers }) : [];
  if (hits.length) {
    const id = hits[0].properties && hits[0].properties.id;
    if (id) { selectFeature(id); return; }
  }
  selectFeature(null);
}

// ── 도구 상태 ────────────────────────────────────────────────
function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function setTool(t) {
  if (t === tool) return;
  if (t === 'measure' && tool !== 'measure') {
    // 측정 모드 진입 시 측정값 초기화
    measure = null;
    updateMeasureLabel();
    updateMeasureInfo();
    if (appState.map && appState.map.getSource(SRC_MEASURE)) appState.map.getSource(SRC_MEASURE).setData(measureFC());
  }
  if (tool === 'line' || tool === 'polygon') {
    if (t !== tool) { draft = []; if (appState.map && appState.map.getSource(SRC_DRAFT)) appState.map.getSource(SRC_DRAFT).setData(draftFC()); }
  }
  tool = t;
  const map = appState.map;
  if (map) {
    if (tool) { map.doubleClickZoom.disable(); map.getCanvas().style.cursor = tool === 'point' ? 'copy' : 'crosshair'; }
    else { map.doubleClickZoom.enable(); map.getCanvas().style.cursor = ''; }
  }
  document.querySelectorAll('#wsTools .tool-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tool === (tool || 'select'));
  });
  const drawing = tool === 'line' || tool === 'polygon';
  $('wsDrawActions').classList.toggle('hidden', !drawing);
  updateDrawHint();
  refreshSources();
}

function updateDrawHint() {
  const el = $('wsHint');
  if (!el) return;
  if (tool === 'point') el.textContent = '지도를 클릭해 메모 핀(점)을 추가하세요. 추가한 뒤 이름·메모·출처를 적을 수 있습니다.';
  else if (tool === 'line') el.textContent = `경로/국경선: 지도를 클릭해 점을 이어 가고, 더블클릭 또는 ‘완료’로 만듭니다. (현재 점 ${draft.length}개)`;
  else if (tool === 'polygon') el.textContent = `관측 구역: 점을 찍어 경계를 만들고, 첫 점을 다시 클릭하거나 더블클릭·‘완료’로 닫습니다. (현재 점 ${draft.length}개)`;
  else if (tool === 'measure') el.textContent = '두 지점을 차례로 클릭하면 직선 거리(km)를 계산합니다. 다시 클릭하면 새로 측정합니다.';
  else el.textContent = '지도 위 점·선·구역을 클릭해 선택하면 이름·메모·출처를 고치고 꼭짓점을 끌어 옮길 수 있습니다. 도구를 골라 새로 그릴 수도 있습니다.';
}

function finishDrawing() {
  if (tool !== 'line' && tool !== 'polygon') return;
  const min = tool === 'line' ? 2 : 3;
  if (draft.length < min) {
    $('wsHint').textContent = tool === 'line' ? '선은 점이 2개 이상 필요합니다.' : '다각형은 점이 3개 이상 필요합니다.';
    return;
  }
  const kind = tool;
  const n = features.filter((f) => f.kind === kind).length + 1;
  const f = {
    id: newId(), kind,
    name: kind === 'line' ? `경로 ${n}` : `구역 ${n}`,
    memo: '', source: '', date: today(),
    coords: draft.map((c) => [c[0], c[1]])
  };
  features.push(f);
  draft = [];
  selectedId = f.id;
  setTool(null);
  save();
  refreshSources();
  renderList();
  updateEditor();
}

export function cancelDrawing() {
  draft = [];
  if (tool === 'line' || tool === 'polygon') setTool(null);
  if (appState.map && appState.map.getSource(SRC_DRAFT)) appState.map.getSource(SRC_DRAFT).setData(draftFC());
}

// ── 선택·편집 ────────────────────────────────────────────────
export function selectFeature(id) {
  selectedId = id || null;
  refreshSources();
  renderList();
  updateEditor();
}

function fmtKm(v) {
  if (v >= 100) return v.toLocaleString('ko-KR', { maximumFractionDigits: 0 }) + ' km';
  return v.toLocaleString('ko-KR', { maximumFractionDigits: 1 }) + ' km';
}
function fmtArea(km2) {
  if (km2 >= 100) return km2.toLocaleString('ko-KR', { maximumFractionDigits: 0 }) + ' km²';
  return km2.toLocaleString('ko-KR', { maximumFractionDigits: 2 }) + ' km²';
}

function measureOf(f) {
  if (!f) return null;
  try {
    if (f.kind === 'line') {
      const km = T().length({ type: 'LineString', coordinates: f.coords }, { units: 'kilometers' });
      return { label: '선 길이', value: fmtKm(km), raw: km };
    }
    if (f.kind === 'polygon') {
      const km2 = T().area({ type: 'Polygon', coordinates: [closedRing(f.coords)] }) / 1e6;
      return { label: '구역 면적', value: fmtArea(km2), raw: km2 };
    }
    if (f.kind === 'point') {
      return { label: '좌표', value: `${f.coords[0][1].toFixed(4)}, ${f.coords[0][0].toFixed(4)}` };
    }
  } catch (e) { console.warn('측정 오류', e); }
  return null;
}

function updateEditor() {
  const f = features.find((x) => x.id === selectedId);
  const ed = $('wsEditor');
  const empty = $('wsEmpty');
  if (!f) {
    ed.classList.add('hidden');
    empty.classList.remove('hidden');
    return;
  }
  ed.classList.remove('hidden');
  empty.classList.add('hidden');
  $('wsKindBadge').textContent = f.kind === 'point' ? '점 · 메모 핀' : f.kind === 'line' ? '선 · 경로/국경' : '다각형 · 관측 구역';
  $('wsName').value = f.name || '';
  $('wsMemo').value = f.memo || '';
  $('wsSource').value = f.source || '';
  $('wsDate').value = f.date || '';
  const m = measureOf(f);
  $('wsMeasure').innerHTML = m ? `<span class="ms-label">${m.label}</span><b>${escapeHtml(m.value)}</b>` : '';
  const c = f.coords[0];
  $('wsCoord').textContent = f.kind === 'point'
    ? `위도 ${c[1].toFixed(4)} · 경도 ${c[0].toFixed(4)}`
    : `꼭짓점 ${f.coords.length}개 · 첫 점 ${c[1].toFixed(4)}, ${c[0].toFixed(4)}`;
  updateMeasureInfo();
}

// 직선 거리 측정 결과 (편집기와 별개로 항상 표시)
function updateMeasureInfo() {
  const mi = $('wsMeasureInfo');
  if (!mi) return;
  if (measure && measure.a && measure.b) {
    const km = T().distance(measure.a, measure.b, { units: 'kilometers' });
    mi.classList.remove('hidden');
    mi.innerHTML = `<span class="ms-label">직선 거리</span><b>${fmtKm(km)}</b>`;
  } else if (measure && measure.a) {
    mi.classList.remove('hidden');
    mi.innerHTML = '<span class="ms-label">직선 거리</span><span class="muted">두 번째 지점을 클릭하세요…</span>';
  } else {
    mi.classList.add('hidden');
    mi.innerHTML = '';
  }
}

function updateMeasureLabel() {
  const map = appState.map;
  if (!map) return;
  if (measureLabel) { measureLabel.remove(); measureLabel = null; }
  if (!measure || !measure.a || !measure.b) return;
  const km = T().distance(measure.a, measure.b, { units: 'kilometers' });
  const el = document.createElement('div');
  el.className = 'measure-label';
  el.textContent = fmtKm(km);
  const mid = [(measure.a[0] + measure.b[0]) / 2, (measure.a[1] + measure.b[1]) / 2];
  measureLabel = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat(mid).addTo(map);
}

function renderList() {
  const list = $('wsList');
  $('wsCount').textContent = String(features.length);
  if (!features.length) {
    list.innerHTML = '<p class="empty-note">아직 그린 작업이 없습니다. 위 도구로 점·선·구역을 추가해 보세요.</p>';
    return;
  }
  list.innerHTML = features.map((f) => {
    const m = measureOf(f);
    const icon = f.kind === 'point' ? '●' : f.kind === 'line' ? '╱' : '▰';
    const sub = m ? `${m.label} ${m.value}` : '';
    return `<div class="ws-item ${f.id === selectedId ? 'active' : ''}" data-id="${escapeHtml(f.id)}">
      <span class="ws-ico ws-ico-${f.kind}">${icon}</span>
      <span class="ws-item-main"><span class="ws-item-name">${escapeHtml(f.name || '(이름 없음)')}</span>
      <span class="ws-item-sub">${escapeHtml(sub)}</span></span>
    </div>`;
  }).join('');
}

function deleteSelected() {
  if (!selectedId) return;
  features = features.filter((f) => f.id !== selectedId);
  selectedId = null;
  save();
  refreshSources();
  renderList();
  updateEditor();
}

// ── GeoJSON 가져오기/내보내기 (내 작업) ─────────────────────
function exportWorkspace() {
  const payload = {
    type: 'FeatureCollection',
    name: 'geo-studio-workspace',
    features: features.map(featToGeoJSON)
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/geo+json' });
  downloadBlob(blob, `geo-studio_작업_${today()}.geojson`);
}

function importWorkspaceFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const obj = JSON.parse(String(reader.result));
      const list = obj.type === 'FeatureCollection' ? (obj.features || []) : obj.type === 'Feature' ? [obj] : [];
      const added = [];
      list.forEach((gjf) => {
        const g = gjf && gjf.geometry;
        if (!g) return;
        const props = gjf.properties || {};
        const name = props.name || props.title || '';
        if (g.type === 'Point') {
          added.push({ id: newId(), kind: 'point', name: name || `메모 ${features.length + added.length + 1}`, memo: props.memo || props.description || '', source: props.source || '', date: props.date || today(), coords: [[g.coordinates[0], g.coordinates[1]]] });
        } else if (g.type === 'LineString') {
          added.push({ id: newId(), kind: 'line', name: name || `경로 ${features.length + added.length + 1}`, memo: props.memo || '', source: props.source || '', date: props.date || today(), coords: g.coordinates.map((c) => [c[0], c[1]]) });
        } else if (g.type === 'Polygon' || g.type === 'MultiPolygon') {
          const rings = g.type === 'Polygon' ? [g.coordinates[0]] : g.coordinates.map((p) => p[0]);
          rings.forEach((ring) => {
            const coords = ring.map((c) => [c[0], c[1]]);
            if (coords.length > 1 && coords[0][0] === coords[coords.length - 1][0] && coords[0][1] === coords[coords.length - 1][1]) coords.pop();
            added.push({ id: newId(), kind: 'polygon', name: name || `구역 ${features.length + added.length + 1}`, memo: props.memo || '', source: props.source || '', date: props.date || today(), coords });
          });
        }
      });
      features = features.concat(added);
      save();
      refreshSources();
      renderList();
      $('wsImportMsg').textContent = added.length ? `${added.length}개 요소를 불러왔습니다.` : '가져올 점·선·다각형 요소가 없습니다.';
    } catch (e) {
      $('wsImportMsg').textContent = 'JSON을 읽지 못했습니다: ' + (e && e.message ? e.message : e);
    }
  };
  reader.readAsText(file, 'utf-8');
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 500);
}

// ── GeoJSON 경계 경량화 (Mapshaper 역할) ────────────────────
function countVertices(obj) {
  let n = 0;
  const walk = (x) => {
    if (!x) return;
    if (Array.isArray(x)) {
      if (x.length >= 2 && typeof x[0] === 'number' && typeof x[1] === 'number') { n++; return; }
      x.forEach(walk);
    } else if (typeof x === 'object') {
      if (x.type === 'FeatureCollection') (x.features || []).forEach(walk);
      else if (x.type === 'Feature') walk(x.geometry);
      else if (x.type === 'GeometryCollection') (x.geometries || []).forEach(walk);
      else if (x.coordinates) walk(x.coordinates);
    }
  };
  walk(obj);
  return n;
}

function normalizeGeoJSON(obj) {
  if (!obj || typeof obj !== 'object') throw new Error('JSON 객체가 아닙니다.');
  if (obj.type === 'FeatureCollection') return obj;
  if (obj.type === 'Feature') return { type: 'FeatureCollection', features: [obj] };
  if (obj.type && obj.coordinates) return { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: obj }] };
  if (obj.type === 'GeometryCollection') return { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: obj }] };
  throw new Error('GeoJSON(FeatureCollection·Feature·Geometry) 형식이 아닙니다.');
}

function bytesOf(str) { return new Blob([str]).size; }
function fmtBytes(b) {
  if (b >= 1024 * 1024) return (b / 1024 / 1024).toFixed(2) + ' MB';
  if (b >= 1024) return (b / 1024).toFixed(1) + ' KB';
  return b + ' B';
}

function handleGeoJSONFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const text = String(reader.result);
      const fc = normalizeGeoJSON(JSON.parse(text));
      const bb = T().bbox(fc);
      if (!bb || bb.some((v) => !Number.isFinite(v))) throw new Error('좌표 범위를 읽지 못했습니다.');
      const maxTol = Math.max(bb[2] - bb[0], bb[3] - bb[1]) / 18 || 0.001;
      gj = {
        fileName: file.name,
        origText: text,
        origFC: fc,
        origVertices: countVertices(fc),
        origBytes: bytesOf(text),
        maxTol,
        slider: 35,
        show: true,
        simplifiedFC: fc,
        simplifiedText: text
      };
      $('gjSlider').value = String(gj.slider);
      applySimplify(false);
      if (appState.map) flyTo((bb[0] + bb[2]) / 2, (bb[1] + bb[3]) / 2, 6);
    } catch (e) {
      $('gjInfo').innerHTML = `<span class="err">GeoJSON을 읽지 못했습니다: ${escapeHtml(e.message)}</span>`;
      gj = null;
      refreshSources();
    }
  };
  reader.readAsText(file, 'utf-8');
}

function applySimplify(redraw = true) {
  if (!gj) return;
  const s = Math.max(0, Math.min(100, Number($('gjSlider').value)));
  gj.slider = s;
  const tolerance = Math.pow(s / 100, 2) * gj.maxTol;
  let simp;
  try {
    simp = tolerance > 0
      ? T().simplify(gj.origFC, { tolerance, highQuality: false, mutate: false })
      : gj.origFC;
  } catch (e) {
    $('gjInfo').innerHTML = `<span class="err">단순화 오류: ${escapeHtml(e.message)}</span>`;
    return;
  }
  gj.simplifiedFC = simp;
  gj.simplifiedText = JSON.stringify(simp);
  gj.current = gj.show ? simp : { type: 'FeatureCollection', features: [] };

  const v2 = countVertices(simp);
  const b2 = bytesOf(gj.simplifiedText);
  const vRed = gj.origVertices ? Math.round((1 - v2 / gj.origVertices) * 100) : 0;
  const bRed = gj.origBytes ? Math.round((1 - b2 / gj.origBytes) * 100) : 0;
  const feats = simp.features ? simp.features.length : 0;

  $('gjInfo').innerHTML = `
    <div class="gj-name">${escapeHtml(gj.fileName)}</div>
    <div class="gj-stats">
      <div><span>요소</span><b>${feats}개</b></div>
      <div><span>꼭짓점</span><b>${gj.origVertices.toLocaleString()} → ${v2.toLocaleString()} <i class="${vRed >= 0 ? 'good' : 'bad'}">(${vRed >= 0 ? '−' : '+'}${Math.abs(vRed)}%)</i></b></div>
      <div><span>용량</span><b>${fmtBytes(gj.origBytes)} → ${fmtBytes(b2)} <i class="${bRed >= 0 ? 'good' : 'bad'}">(${bRed >= 0 ? '−' : '+'}${Math.abs(bRed)}%)</i></b></div>
      <div><span>허용 오차</span><b>≈ ${tolerance.toFixed(4)}°</b></div>
    </div>`;
  const dl = $('gjDownload');
  dl.disabled = false;
  if (redraw) refreshSources();
}

function clearGeoJSON() {
  gj = null;
  $('gjInfo').innerHTML = '<p class="empty-note">GeoJSON 경계 파일(.geojson·.json)을 올리면 꼭짓점을 줄여 경량화해 미리 보고 내려받을 수 있습니다.</p>';
  $('gjDownload').disabled = true;
  if ($('gjSlider')) $('gjSlider').value = '0';
  refreshSources();
}

function downloadSimplified() {
  if (!gj) return;
  const base = gj.fileName.replace(/\.(geo)?json$/i, '');
  const blob = new Blob([gj.simplifiedText], { type: 'application/geo+json' });
  downloadBlob(blob, `${base}_simplified_${gj.slider}.geojson`);
}

// ── 초기화 ───────────────────────────────────────────────────
export function initWorkspace() {
  onStyleReady(addDrawLayers);
  load();

  // 도구 버튼
  $('wsTools').addEventListener('click', (e) => {
    const b = e.target.closest('.tool-btn');
    if (!b) return;
    const t = b.dataset.tool;
    if (t === 'select') { setTool(null); }
    else setTool(t);
    updateEditor();
  });
  $('btnDrawFinish').addEventListener('click', finishDrawing);
  $('btnDrawCancel').addEventListener('click', cancelDrawing);

  // 목록 선택
  $('wsList').addEventListener('click', (e) => {
    const it = e.target.closest('.ws-item');
    if (it) selectFeature(it.dataset.id);
  });

  // 편집 입력
  const bindField = (id, key) => {
    $(id).addEventListener('input', (e) => {
      const f = features.find((x) => x.id === selectedId);
      if (!f) return;
      f[key] = e.target.value;
      refreshSources();
      renderList();
      save();
    });
  };
  bindField('wsName', 'name');
  bindField('wsMemo', 'memo');
  bindField('wsSource', 'source');
  bindField('wsDate', 'date');

  $('wsDelete').addEventListener('click', deleteSelected);
  $('wsFly').addEventListener('click', () => {
    const f = features.find((x) => x.id === selectedId);
    if (f && f.coords[0]) flyTo(f.coords[0][0], f.coords[0][1], Math.max(appState.map.getZoom(), 9));
  });

  // 내보내기·가져오기·전체 지우기
  $('btnWsExport').addEventListener('click', exportWorkspace);
  $('wsImportInput').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) importWorkspaceFile(file);
    e.target.value = '';
  });
  $('btnWsClear').addEventListener('click', () => {
    if (!features.length) { $('wsImportMsg').textContent = '지울 작업이 없습니다.'; return; }
    if (!confirm('그린 점·선·구역을 모두 지울까요? 이 동작은 되돌릴 수 없습니다.')) return;
    features = []; selectedId = null; draft = [];
    save(); refreshSources(); renderList(); updateEditor();
    $('wsImportMsg').textContent = '작업을 모두 지웠습니다.';
  });

  // GeoJSON 경량화 UI
  $('gjFile').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) handleGeoJSONFile(file);
    e.target.value = '';
  });
  $('gjSlider').addEventListener('input', () => applySimplify(true));
  $('gjDownload').addEventListener('click', downloadSimplified);
  $('gjShow').addEventListener('change', (e) => {
    if (!gj) return;
    gj.show = e.target.checked;
    gj.current = gj.show ? gj.simplifiedFC : { type: 'FeatureCollection', features: [] };
    refreshSources();
  });
  $('gjClear').addEventListener('click', clearGeoJSON);
  $('gjDownload').disabled = true;

  // 탭 활성/비활성 시 커서 정리
  document.addEventListener('keydown', (e) => {
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === 'Escape') { cancelDrawing(); }
    if ((e.key === 'Delete' || e.key === 'Backspace') && appState.tab === 'workspace' && selectedId && !tool) {
      e.preventDefault(); deleteSelected();
    }
  });

  renderList();
  updateEditor();
}

export function onWorkspaceTabShown() {
  refreshSources();
  updateDrawHint();
}

export function leaveWorkspace() {
  if (tool) setTool(null);
  cancelDrawing();
}

export function getWorkspaceState() {
  return { features, selectedId, tool, measure, gj };
}
