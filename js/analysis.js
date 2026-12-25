// ① 데이터 분석 (Kepler 스타일) — 아크·버블·히트맵 + 타임라인 + 차트
import { SAMPLE_DATASETS, lookupPlace } from './data.js';
import {
  appState, ensureSource, ensureLayer, onStyleReady, onThemeChange, tc, escapeHtml
} from './mapcore.js';

const RAMP_HEX = ['#60a5fa', '#22d3ee', '#2dd4bf', '#facc15', '#fb923c', '#ef4444'];
const HEAT_COLOR = ['interpolate', ['linear'], ['heatmap-density'],
  0, 'rgba(96,165,250,0)',
  0.18, 'rgba(96,165,250,0.55)',
  0.4, 'rgba(34,211,238,0.72)',
  0.6, 'rgba(45,212,191,0.82)',
  0.78, 'rgba(250,204,21,0.9)',
  0.92, 'rgba(251,146,60,0.95)',
  1, 'rgba(239,68,68,1)'];

const SRC_ARCS = 'an-arcs';
const SRC_PTS = 'an-points';
const LAYERS = {
  arcs: ['flows-glow', 'flows-line'],
  bubbles: ['an-bubbles'],
  heatmap: ['an-heatmap']
};

let ds = null;             // 현재 정규화 데이터셋
let periodIdx = 0;
let layerType = 'arcs';
let playing = false;
let playTimer = null;
let chart = null;
let popup = null;

// ── 유틸 ────────────────────────────────────────────────────
function hexToRgb(h) {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rampColor(t) {
  const x = Math.max(0, Math.min(1, t));
  const seg = x * (RAMP_HEX.length - 1);
  const i = Math.min(RAMP_HEX.length - 2, Math.floor(seg));
  const f = seg - i;
  const a = hexToRgb(RAMP_HEX[i]);
  const b = hexToRgb(RAMP_HEX[i + 1]);
  const c = a.map((v, k) => Math.round(v + (b[k] - v) * f));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}
function fmtNum(v) {
  if (v == null || Number.isNaN(v)) return '-';
  const abs = Math.abs(v);
  if (abs >= 10000) return v.toLocaleString('ko-KR', { maximumFractionDigits: 0 });
  if (abs >= 100) return v.toLocaleString('ko-KR', { maximumFractionDigits: 0 });
  return v.toLocaleString('ko-KR', { maximumFractionDigits: 2 });
}
function toRad(d) { return d * Math.PI / 180; }
function toDeg(r) { return r * 180 / Math.PI; }

// 대권(대원) 호 보간
function greatCircle(a, b, n = 48) {
  const [lng1, lat1] = a;
  const [lng2, lat2] = b;
  const p1 = toRad(lat1), l1 = toRad(lng1), p2 = toRad(lat2), l2 = toRad(lng2);
  const dp = p2 - p1, dl = l2 - l1;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  const d = 2 * Math.asin(Math.min(1, Math.sqrt(h)));
  if (!d) return [[lng1, lat1], [lng2, lat2]];
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    const A = Math.sin((1 - f) * d) / Math.sin(d);
    const B = Math.sin(f * d) / Math.sin(d);
    const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
    const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
    const z = A * Math.sin(p1) + B * Math.sin(p2);
    pts.push([toDeg(Math.atan2(y, x)), toDeg(Math.atan2(z, Math.sqrt(x * x + y * y)))]);
  }
  return pts;
}

// 대권 호 + 좌우로 휘어진 아크(짧은 구간도 눈에 보이도록 최소 휨을 준다)
function arcCoords(a, b, n = 48) {
  const pts = greatCircle(a, b, n);
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 0.0001;
  const px = -dy / len, py = dx / len;
  const bulge = Math.max(len * 0.18, 0.35);
  return pts.map((p, i) => {
    const f = i / n;
    const off = Math.sin(Math.PI * f) * bulge;
    return [p[0] + px * off, p[1] + py * off];
  });
}

// ── 데이터 정규화 ────────────────────────────────────────────
function buildFromSample(sample) {
  const periods = sample.years.map((year, yi) => {
    const flows = [];
    for (const f of sample.flows) {
      const a = lookupPlace(f.from);
      const b = lookupPlace(f.to);
      if (!a || !b) continue;
      flows.push({
        from: f.from, to: f.to, value: f.values[yi],
        fromCoord: [a.lng, a.lat], toCoord: [b.lng, b.lat]
      });
    }
    return { label: String(year), flows, points: [] };
  });
  return finalizeDataset({
    title: sample.title, badge: sample.badge, isSample: true, unit: sample.unit,
    note: sample.note, periods, sourceNote: '예시 데이터'
  });
}

function finalizeDataset(d) {
  // 시기 정렬
  const numeric = d.periods.every((p) => /^\d{4}/.test(p.label));
  if (numeric) d.periods.sort((a, b) => parseInt(a.label, 10) - parseInt(b.label, 10));

  let globalMax = 0, flowMax = 0, placeMax = 0;
  d.periods.forEach((p) => {
    const agg = new Map();
    p.flows.forEach((f) => {
      globalMax = Math.max(globalMax, f.value);
      flowMax = Math.max(flowMax, f.value);
      [ [f.from, f.fromCoord], [f.to, f.toCoord] ].forEach(([name, c]) => {
        if (!agg.has(name)) agg.set(name, { name, lat: c[1], lng: c[0], value: 0 });
        agg.get(name).value += f.value;
      });
    });
    p.points.forEach((pt) => {
      globalMax = Math.max(globalMax, pt.value);
      placeMax = Math.max(placeMax, pt.value);
      if (!agg.has(pt.name)) agg.set(pt.name, { name: pt.name, lat: pt.lat, lng: pt.lng, value: 0 });
      agg.get(pt.name).value += pt.value;
    });
    p.places = Array.from(agg.values());
    p.places.forEach((pl) => {
      globalMax = Math.max(globalMax, pl.value);
      placeMax = Math.max(placeMax, pl.value);
    });
    p.total = p.flows.reduce((s, f) => s + f.value, 0) + p.points.reduce((s, pt) => s + pt.value, 0);
  });

  d.globalMax = globalMax || 1;
  d.flowMax = flowMax || globalMax || 1;
  d.placeMax = placeMax || globalMax || 1;
  d.hasFlows = d.periods.some((p) => p.flows.length > 0);
  d.hasPoints = d.periods.some((p) => p.points.length > 0);

  // 데이터 전체 좌표 범위
  let minLng = Infinity, minLat = Infinity, maxLng = -Infinity, maxLat = -Infinity;
  d.periods.forEach((p) => {
    p.flows.forEach((f) => {
      [f.fromCoord, f.toCoord].forEach((c) => {
        minLng = Math.min(minLng, c[0]); maxLng = Math.max(maxLng, c[0]);
        minLat = Math.min(minLat, c[1]); maxLat = Math.max(maxLat, c[1]);
      });
    });
    p.points.forEach((pt) => {
      minLng = Math.min(minLng, pt.lng); maxLng = Math.max(maxLng, pt.lng);
      minLat = Math.min(minLat, pt.lat); maxLat = Math.max(maxLat, pt.lat);
    });
  });
  if (Number.isFinite(minLng)) {
    const padLng = Math.max(0.6, (maxLng - minLng) * 0.25);
    const padLat = Math.max(0.5, (maxLat - minLat) * 0.25);
    d.bounds = [minLng - padLng, minLat - padLat, maxLng + padLng, maxLat + padLat];
  } else {
    d.bounds = null;
  }
  return d;
}

function normHeader(h) {
  return String(h == null ? '' : h).trim().toLowerCase().replace(/[\s_]+/g, '');
}

function detectColumns(rows) {
  const header = rows[0].map((h) => String(h == null ? '' : h).trim());
  const H = header.map(normHeader);
  const find = (test) => H.findIndex((h) => h && test(h));
  const col = {};
  col.year = find((h) => /연도|년도|시기|^year$|^연$/.test(h));
  col.date = find((h) => /날짜|일자|date/.test(h));
  col.origin = find((h) => /출발|기점|^from$|^origin|origin$|보내는/.test(h));
  col.dest = find((h) => /도착|종점|^to$|^dest|dest$|destination|받는|목적/.test(h));
  col.value = find((h) => /값|수치|물동량|규모|건수|금액|통계|량|^value$|^amount$|^count$/.test(h));
  col.lat = find((h) => /위도|^lat/.test(h));
  col.lng = find((h) => /경도|^lon|^lng|longitude/.test(h));
  col.place = find((h) => /장소|지명|도시|지역|국가|국명|^name$|^place$|^city$|^country$/.test(h));
  if (col.origin !== -1 && col.origin === col.dest) col.dest = -1;

  // 값 열이 없으면 숫자로만 이뤄진 열 하나를 자동 선택
  if (col.value === -1) {
    const sample = rows.slice(1, Math.min(rows.length, 40));
    for (let c = 0; c < header.length; c++) {
      if (c === col.year || c === col.lat || c === col.lng || c === col.date) continue;
      const vals = sample.map((r) => r[c]).filter((v) => v !== '' && v != null);
      if (vals.length >= Math.max(1, sample.length * 0.6) && vals.every((v) => !Number.isNaN(Number(String(v).replace(/,/g, ''))))) {
        col.value = c; break;
      }
    }
  }
  return { header, col };
}

function buildFromRows(rows, meta) {
  // 빈 행 정리
  rows = rows.map((r) => (Array.isArray(r) ? r.map((c) => (c == null ? '' : c)) : [r]))
    .filter((r) => r.some((c) => String(c).trim() !== ''));
  if (rows.length < 2) throw new Error('머리글 아래에 데이터 행이 없습니다.');

  const { header, col } = detectColumns(rows);
  const periodMap = new Map();
  let skipped = 0, used = 0, flowsN = 0, pointsN = 0, noValueCol = false;

  if (col.value === -1) { noValueCol = true; col.value = -2; }
  if (col.year === -1 && col.date === -1 && col.origin === -1 && col.place === -1 && col.lat === -1) {
    throw new Error('열 이름에서 연도·장소(또는 출발·도착)·위도·경도 열을 찾지 못했습니다. 머리글을 확인해 주세요.');
  }

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const cell = (c) => (c >= 0 ? String(row[c] == null ? '' : row[c]).trim() : '');

    // 시기 라벨
    let label = '전체';
    if (col.year !== -1 && cell(col.year) !== '') {
      label = cell(col.year).replace(/\.0$/, '');
    } else if (col.date !== -1 && cell(col.date) !== '') {
      const raw = cell(col.date);
      const m = raw.match(/(\d{4})/);
      label = m ? m[1] : raw;
    }

    // 값
    let value = 1;
    if (col.value !== -2) {
      const raw = cell(col.value).replace(/,/g, '');
      value = raw === '' ? NaN : Number(raw);
      if (Number.isNaN(value)) { skipped++; continue; }
    }

    if (!periodMap.has(label)) periodMap.set(label, { label, flows: [], points: [] });
    const period = periodMap.get(label);

    const origin = col.origin !== -1 ? cell(col.origin) : '';
    const dest = col.dest !== -1 ? cell(col.dest) : '';

    if (origin && dest) {
      const a = lookupPlace(origin);
      const b = lookupPlace(dest);
      if (!a || !b) { skipped++; continue; }
      period.flows.push({
        from: origin, to: dest, value,
        fromCoord: [a.lng, a.lat], toCoord: [b.lng, b.lat]
      });
      flowsN++; used++;
      continue;
    }

    // 지점 데이터
    let name = '', lat = null, lng = null;
    if (col.lat !== -1 && col.lng !== -1 && cell(col.lat) !== '' && cell(col.lng) !== '') {
      lat = Number(cell(col.lat)); lng = Number(cell(col.lng));
      name = (col.place !== -1 && cell(col.place)) || `${lat.toFixed(3)}, ${lng.toFixed(3)}`;
    } else if (col.place !== -1 && cell(col.place) !== '') {
      const p = lookupPlace(cell(col.place));
      if (!p) { skipped++; continue; }
      name = cell(col.place); lat = p.lat; lng = p.lng;
    }
    if (name && lat != null && lng != null && !Number.isNaN(lat) && !Number.isNaN(lng)) {
      period.points.push({ name, lat, lng, value });
      pointsN++; used++;
    } else {
      skipped++;
    }
  }

  if (used === 0) {
    throw new Error('해석할 수 있는 행이 없습니다. 지명이 내장 좌표 사전(도시·국가)에 있거나 위도·경도 열이 있어야 합니다.');
  }

  const periods = Array.from(periodMap.values());
  const isSample = false;
  const d = finalizeDataset({
    title: meta.name || '업로드 데이터',
    badge: '업로드 데이터',
    isSample,
    unit: meta.unit || (noValueCol ? '건수 (값 열 없음)' : '값'),
    note: `${header.length}개 열 · ${used}행 사용${skipped ? ` · ${skipped}행 제외(지명 미매칭·값 오류)` : ''}` +
      (noValueCol ? ' · 숫자 값 열이 없어 행 수를 값으로 셌습니다.' : ''),
    periods,
    sourceNote: '업로드 데이터'
  });
  d.skipped = skipped;
  d.counts = { flows: flowsN, points: pointsN };
  return d;
}

// ── 지도 레이어 ──────────────────────────────────────────────
// 레이어 유형에 맞는 스케일 최댓값 (아크=흐름 최대, 버블·히트맵=장소 합계 최대)
function scaleMax() {
  if (!ds) return 1;
  return layerType === 'arcs' ? ds.flowMax : ds.placeMax;
}

function buildArcFeatures(period) {
  const feats = [];
  for (const f of period.flows) {
    if (!(f.value > 0)) continue;
    const norm = Math.min(1, f.value / scaleMax());
    feats.push({
      type: 'Feature',
      properties: {
        value: f.value, norm,
        width: 1.4 + 5.2 * Math.sqrt(norm),
        color: rampColor(norm),
        from: f.from, to: f.to
      },
      geometry: { type: 'LineString', coordinates: arcCoords(f.fromCoord, f.toCoord, 48) }
    });
  }
  return { type: 'FeatureCollection', features: feats };
}

function buildPointFeatures(period) {
  const feats = [];
  for (const p of period.places) {
    if (!(p.value > 0)) continue;
    const norm = Math.min(1, p.value / scaleMax());
    feats.push({
      type: 'Feature',
      properties: {
        name: p.name, value: p.value, norm,
        r: 5 + 26 * Math.sqrt(norm),
        color: rampColor(norm)
      },
      geometry: { type: 'Point', coordinates: [p.lng, p.lat] }
    });
  }
  return { type: 'FeatureCollection', features: feats };
}

function addAnalysisLayers() {
  const map = appState.map;
  if (!map) return;
  ensureSource(SRC_ARCS, { type: 'FeatureCollection', features: [] });
  ensureSource(SRC_PTS, { type: 'FeatureCollection', features: [] });

  ensureLayer({
    id: 'an-heatmap', type: 'heatmap', source: SRC_PTS,
    paint: {
      'heatmap-weight': ['get', 'norm'],
      'heatmap-intensity': 1.1,
      'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 2, 26, 6, 52, 10, 78],
      'heatmap-opacity': 0.78,
      'heatmap-color': HEAT_COLOR
    }
  });
  ensureLayer({
    id: 'flows-glow', type: 'line', source: SRC_ARCS,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: {
      'line-color': '#38bdf8', 'line-opacity': 0.20,
      'line-width': ['*', ['get', 'width'], 2.6],
      'line-blur': 2
    }
  });
  ensureLayer({
    id: 'flows-line', type: 'line', source: SRC_ARCS,
    layout: { 'line-cap': 'round', 'line-join': 'round', 'line-sort-key': ['get', 'value'] },
    paint: {
      'line-color': ['get', 'color'],
      'line-width': ['get', 'width'],
      'line-opacity': 0.9
    }
  });
  ensureLayer({
    id: 'an-bubbles', type: 'circle', source: SRC_PTS,
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'],
        2, ['*', ['get', 'r'], 0.8], 8, ['*', ['get', 'r'], 1.7]],
      'circle-color': ['get', 'color'],
      'circle-opacity': 0.72,
      'circle-stroke-color': '#ffffff',
      'circle-stroke-width': 1.3,
      'circle-stroke-opacity': 0.9
    }
  });
  applyVisibility();
  bindHover();
  refreshMap();
  fitToDataset(true);
}

// 데이터 좌표 범위에 맞게 지도 시점을 맞춘다
function fitToDataset(silent) {
  const map = appState.map;
  if (!map || !ds || !ds.bounds) return;
  const b = ds.bounds;
  try {
    const narrow = window.innerWidth < 960;
    map.fitBounds([[b[0], b[1]], [b[2], b[3]]], {
      // 모바일: 상단(작은 예시 배지) · 하단(하단 독 + Netlify 배지 자리)만 비우고 지도 대부분을 데이터에 쓴다
      padding: narrow
        ? { top: 26, bottom: 112, left: 14, right: 14 }
        : { top: 70, bottom: 230, left: 380, right: 60 },
      maxZoom: narrow ? 5.0 : 5.6,
      duration: silent ? 0 : 900
    });
  } catch (e) { /* 무시 */ }
}

function applyVisibility() {
  const map = appState.map;
  if (!map) return;
  const tabOn = appState.tab === 'analysis';
  Object.entries(LAYERS).forEach(([type, ids]) => {
    ids.forEach((id) => {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', (tabOn && type === layerType) ? 'visible' : 'none');
      }
    });
  });
}

// 탭 전환 시 분석 레이어 표시를 동기화한다
export function syncAnalysisVisibility() {
  applyVisibility();
}

function bindHover() {
  const map = appState.map;
  if (!map || map.__anHoverBound) return;
  map.__anHoverBound = true;
  if (!popup) popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 12, className: 'geo-popup' });

  const unitText = () => (ds ? ds.unit : '');
  const showFlow = (e) => {
    if (!e.features || !e.features.length || layerType !== 'arcs') return;
    const p = e.features[0].properties;
    popup.setLngLat(e.lngLat).setHTML(
      `<div class="popup-title">${escapeHtml(p.from)} → ${escapeHtml(p.to)}</div>` +
      `<div class="popup-val">${fmtNum(Number(p.value))} <span>${escapeHtml(unitText())}</span></div>`
    ).addTo(map);
  };
  const showPoint = (e) => {
    if (!e.features || !e.features.length || layerType === 'arcs') return;
    const p = e.features[0].properties;
    popup.setLngLat(e.lngLat).setHTML(
      `<div class="popup-title">${escapeHtml(p.name)}</div>` +
      `<div class="popup-val">${fmtNum(Number(p.value))} <span>${escapeHtml(unitText())}</span></div>`
    ).addTo(map);
  };
  ['flows-line'].forEach((id) => {
    map.on('mousemove', id, showFlow);
    map.on('mouseleave', id, () => popup.remove());
  });
  ['an-bubbles'].forEach((id) => {
    map.on('mousemove', id, showPoint);
    map.on('mouseleave', id, () => popup.remove());
  });
  // 히트맵은 밀집도 표시용 — 클릭/호버 시 가장 가까운 지점을 보여 준다
  map.on('mousemove', 'an-heatmap', (e) => {
    if (layerType !== 'heatmap' || !e.features || !e.features.length) return;
    const p = e.features[0].properties;
    popup.setLngLat(e.lngLat).setHTML(
      `<div class="popup-title">${escapeHtml(p.name)}</div>` +
      `<div class="popup-val">${fmtNum(Number(p.value))} <span>${escapeHtml(unitText())}</span></div>`
    ).addTo(map);
  });
  map.on('mouseleave', 'an-heatmap', () => popup.remove());
}

// ── 렌더링 ───────────────────────────────────────────────────
function currentPeriod() {
  return ds && ds.periods[periodIdx] ? ds.periods[periodIdx] : null;
}

function refreshMap() {
  const map = appState.map;
  if (!map || !ds) return;
  const period = currentPeriod();
  if (!period) return;
  ensureSource(SRC_ARCS, buildArcFeatures(period));
  ensureSource(SRC_PTS, buildPointFeatures(period));
  applyVisibility();
}

function refreshPanel() {
  if (!ds) return;
  const period = currentPeriod();
  if (!period) return;

  // 배지·안내
  const badgeRow = document.getElementById('dataBadgeRow');
  badgeRow.innerHTML = ds.isSample
    ? '<span class="badge badge-sample">[예시 데이터]</span><span class="badge badge-warn">가상 수치 · 실제 통계 아님</span>'
    : `<span class="badge badge-upload">업로드 데이터</span>${ds.isSample ? '' : `<span class="badge badge-file">${escapeHtml(ds.title)}</span>`}`;
  document.getElementById('dataNote').textContent = ds.note || '';
  const ribbon = document.getElementById('dataRibbon');
  ribbon.classList.toggle('hidden', !ds.isSample);
  ribbon.textContent = ds.isSample ? '[예시 데이터] 가상의 예시 수치입니다 — 실제 통계와 무관' : '';

  // 레이어 버튼
  document.querySelectorAll('#layerSeg .seg-btn').forEach((b) => {
    const lt = b.dataset.layer;
    const available = lt === 'arcs' ? ds.hasFlows : true;
    b.disabled = !available;
    b.classList.toggle('active', lt === layerType);
    b.title = available ? '' : '이 데이터에는 출발·도착(흐름) 열이 없습니다';
  });
  const hint = document.getElementById('layerHint');
  if (layerType === 'arcs') hint.textContent = '출발지 → 도착지 흐름을 대권 호로 그리고 값의 크기를 굵기·색으로 표시합니다. 선 위에 마우스를 올리면 값을 보여 줍니다.';
  else if (layerType === 'bubbles') hint.textContent = '장소별 합계 값을 원의 크기·색으로 표시합니다. 원 위에 마우스를 올리면 값을 보여 줍니다.';
  else hint.textContent = '장소별 밀집도(가중치)를 히트맵으로 표시합니다.';

  // 범례
  document.getElementById('legendUnit').textContent = '· ' + ds.unit;
  document.getElementById('legendMin').textContent = '0';
  document.getElementById('legendMax').textContent = fmtNum(scaleMax());

  // 범례 항목 (상위 5개)
  let items = [];
  if (layerType === 'arcs' && period.flows.length) {
    items = period.flows.slice().sort((a, b) => b.value - a.value).slice(0, 5)
      .map((f) => ({ name: `${f.from} → ${f.to}`, value: f.value }));
  } else if (period.places.length) {
    items = period.places.slice().sort((a, b) => b.value - a.value).slice(0, 5)
      .map((p) => ({ name: p.name, value: p.value }));
  }
  document.getElementById('legendItems').innerHTML = items.map((it) => {
    const n = Math.min(1, it.value / scaleMax());
    return `<div class="legend-item"><span class="legend-dot" style="background:${rampColor(n)}"></span>` +
      `<span class="li-name">${escapeHtml(it.name)}</span><span class="li-val">${fmtNum(it.value)}</span></div>`;
  }).join('');

  // 시기 요약
  const sum = document.getElementById('periodSummary');
  if (period.total > 0) {
    const topVal = Math.max(...items.map((i) => i.value), 0);
    sum.innerHTML =
      `<div class="ps-row"><span>${escapeHtml(period.label)}년 총계</span><b>${fmtNum(period.total)}</b></div>` +
      `<div class="ps-row"><span>단위</span><span class="muted">${escapeHtml(ds.unit)}</span></div>` +
      `<div class="ps-row"><span>항목 수</span><span class="muted">${period.flows.length ? `흐름 ${period.flows.length}개 노선` : `지점 ${period.points.length}곳`}</span></div>` +
      `<div class="ps-row"><span>최댓값</span><span class="muted">${fmtNum(topVal)}</span></div>`;
  } else {
    sum.innerHTML = '<div class="ps-row"><span class="muted">이 시기의 값이 0이거나 데이터가 없습니다.</span></div>';
  }
}

function refreshTimeline() {
  if (!ds) return;
  const slider = document.getElementById('yearSlider');
  slider.max = String(Math.max(0, ds.periods.length - 1));
  slider.value = String(periodIdx);
  document.getElementById('yearLabel').textContent = currentPeriod() ? currentPeriod().label : '-';
  const meta = document.getElementById('yearMeta');
  meta.textContent = `${periodIdx + 1} / ${ds.periods.length} · ${ds.unit}`;
  document.getElementById('yearTicks').innerHTML = ds.periods.map((p, i) =>
    `<span class="tick ${i === periodIdx ? 'on' : ''}" data-i="${i}">${escapeHtml(p.label)}</span>`).join('');
  document.getElementById('btnPlay').textContent = playing ? '⏸ 일시정지' : '▶ 재생';
}

function chartColors() {
  const c = tc();
  return { text: c.chartText, grid: c.grid, accent: c.accent };
}

function makeChart() {
  const canvas = document.getElementById('yearChart');
  if (!canvas || !window.Chart) return;
  if (chart) { chart.destroy(); chart = null; }
  const c = chartColors();
  const labels = ds.periods.map((p) => p.label);
  const totals = ds.periods.map((p) => p.total);
  const bg = labels.map((_, i) => (i === periodIdx ? c.accent : 'rgba(100,116,139,0.35)'));
  chart = new Chart(canvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels,
      datasets: [{ data: totals, backgroundColor: bg, borderRadius: 4, maxBarThickness: 46 }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 250 },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: { label: (ctx) => ` ${fmtNum(ctx.parsed.y)} (${ds.unit})` }
        }
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: c.text, font: { size: 11 } } },
        y: { grid: { color: c.grid }, ticks: { color: c.text, font: { size: 10 }, maxTicksLimit: 4 } }
      },
      onClick: (evt, elements) => {
        if (elements && elements.length) setPeriod(elements[0].index);
      }
    }
  });
  applyChartDensity();
}

// 모바일에서는 차트를 30여 px 스파크라인으로 쓰므로 축 눈금을 숨긴다
function applyChartDensity() {
  if (!chart) return;
  const narrow = window.innerWidth < 960;
  chart.options.scales.x.ticks.display = !narrow;
  chart.options.scales.y.ticks.display = !narrow;
  chart.options.scales.y.grid.display = !narrow;
}

function updateChartHighlight() {
  if (!chart || !ds) return;
  const c = chartColors();
  chart.data.labels = ds.periods.map((p) => p.label);
  chart.data.datasets[0].data = ds.periods.map((p) => p.total);
  chart.data.datasets[0].backgroundColor = ds.periods.map((_, i) => (i === periodIdx ? c.accent : 'rgba(100,116,139,0.35)'));
  chart.options.scales.x.ticks.color = c.text;
  chart.options.scales.y.ticks.color = c.text;
  chart.options.scales.y.grid.color = c.grid;
  chart.update('none');
}

function setPeriod(i, fromUser) {
  if (!ds) return;
  const idx = Math.max(0, Math.min(ds.periods.length - 1, i));
  periodIdx = idx;
  if (fromUser && playing) stopPlay();
  refreshMap();
  refreshPanel();
  refreshTimeline();
  updateChartHighlight();
}

function stopPlay() {
  playing = false;
  if (playTimer) { clearInterval(playTimer); playTimer = null; }
  const btn = document.getElementById('btnPlay');
  if (btn) btn.textContent = '▶ 재생';
}

function togglePlay() {
  if (!ds) return;
  if (playing) { stopPlay(); return; }
  if (ds.periods.length < 2) return;
  if (periodIdx >= ds.periods.length - 1) setPeriod(0);
  playing = true;
  document.getElementById('btnPlay').textContent = '⏸ 일시정지';
  playTimer = setInterval(() => {
    if (periodIdx >= ds.periods.length - 1) { stopPlay(); return; }
    setPeriod(periodIdx + 1);
  }, 1300);
}

function loadDataset(newDs) {
  stopPlay();
  ds = newDs;
  periodIdx = 0;
  if (layerType === 'arcs' && !ds.hasFlows) layerType = 'bubbles';
  if (!ds.hasFlows && layerType === 'arcs') layerType = 'bubbles';
  refreshMap();
  refreshPanel();
  refreshTimeline();
  makeChart();
  fitToDataset(false);
}

// ── 파일·붙여넣기 ────────────────────────────────────────────
function showStatus(msg, isError) {
  const el = document.getElementById('uploadStatus');
  el.classList.remove('hidden');
  el.classList.toggle('error', !!isError);
  el.textContent = msg;
}

function parseTableText(text, name) {
  const parsed = window.Papa.parse(text.trim(), { skipEmptyLines: 'greedy' });
  if (parsed.errors && parsed.errors.length && !parsed.data.length) {
    throw new Error('표를 읽지 못했습니다: ' + parsed.errors[0].message);
  }
  const rows = parsed.data;
  const d = buildFromRows(rows, { name: name || '붙여넣은 표', unit: '' });
  return d;
}

async function handleFile(file) {
  if (!file) return;
  const name = file.name;
  try {
    let rows;
    if (/\.(xlsx|xls)$/i.test(name)) {
      const buf = await file.arrayBuffer();
      const wb = window.XLSX.read(buf, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      rows = window.XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
    } else {
      const text = await file.text();
      rows = window.Papa.parse(text.trim(), { skipEmptyLines: 'greedy' }).data;
    }
    const d = buildFromRows(rows, { name, unit: '' });
    loadDataset(d);
    showStatus(`‘${name}’ 불러오기 완료 — 시기 ${d.periods.length}개 · 사용 ${d.periods.reduce((s, p) => s + p.flows.length + p.points.length, 0)}행` +
      (d.skipped ? ` (${d.skipped}행 제외)` : ''), false);
  } catch (e) {
    showStatus('파일을 해석하지 못했습니다: ' + (e && e.message ? e.message : e), true);
  }
}

// ── 초기화 ───────────────────────────────────────────────────
export function initAnalysis() {
  onStyleReady(addAnalysisLayers);
  onThemeChange(() => { if (ds) makeChart(); });

  // 샘플 선택
  const sel = document.getElementById('sampleSelect');
  sel.innerHTML = SAMPLE_DATASETS.map((s) => `<option value="${s.id}">${escapeHtml(s.title)}</option>`).join('')
    + '<option value="__uploaded__" disabled hidden>업로드 데이터</option>';
  sel.addEventListener('change', () => {
    const s = SAMPLE_DATASETS.find((x) => x.id === sel.value);
    if (s) { layerType = 'arcs'; loadDataset(buildFromSample(s)); showStatus('기본 샘플 데이터를 불러왔습니다. (예시 데이터 — 가상 수치)', false); }
  });

  // 레이어 토글
  document.getElementById('layerSeg').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn || btn.disabled) return;
    layerType = btn.dataset.layer;
    refreshMap();
    refreshPanel();
  });

  // 타임라인
  document.getElementById('yearSlider').addEventListener('input', (e) => setPeriod(Number(e.target.value), true));
  document.getElementById('btnPlay').addEventListener('click', togglePlay);
  document.getElementById('yearTicks').addEventListener('click', (e) => {
    const t = e.target.closest('.tick');
    if (t) setPeriod(Number(t.dataset.i), true);
  });

  // 파일 업로드
  document.getElementById('fileInput').addEventListener('change', (e) => {
    handleFile(e.target.files && e.target.files[0]);
    e.target.value = '';
  });

  // 첫 샘플 로드
  const first = SAMPLE_DATASETS[0];
  sel.value = first.id;
  loadDataset(buildFromSample(first));
}

export function onAnalysisTabShown() {
  applyVisibility();
  if (chart) chart.resize();
}

// 모바일: 시트를 열거나 화면 방향이 바뀔 때 지도·차트 크기를 다시 맞춘다
export function refitAnalysis() {
  const map = appState.map;
  if (!map) return;
  map.resize();
  fitToDataset(true);
  if (chart) {
    applyChartDensity();
    chart.resize();
    chart.update('none');
  }
}

export function analysisPasteData(text, label) {
  try {
    const d = parseTableText(text, label || '붙여넣은 표');
    loadDataset(d);
    showStatus(`붙여넣은 표를 불러왔습니다 — 시기 ${d.periods.length}개 · 사용 ${d.periods.reduce((s, p) => s + p.flows.length + p.points.length, 0)}행` + (d.skipped ? ` (${d.skipped}행 제외)` : ''), false);
    return true;
  } catch (e) {
    showStatus('표를 해석하지 못했습니다: ' + (e && e.message ? e.message : e), true);
    return false;
  }
}

export function getAnalysisState() {
  return { ds, periodIdx, layerType, playing };
}
