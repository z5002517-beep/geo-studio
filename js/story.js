// ③ 스토리 발표 (StoryMapJS 스타일) — 거점 카드·지도 flyTo·발표 재생
import { defaultStory } from './data.js';
import { appState, ensureSource, ensureLayer, onStyleReady, escapeHtml, flyTo } from './mapcore.js';

const LS_KEY = 'geoStudio.story.v1';
const SRC_ROUTE = 'story-route';
const SRC_STOPS = 'story-stops';

let story = { title: '', stops: [] };
let activeIdx = -1;
let playing = false;
let playTimer = null;
let activeMarker = null;
let initialized = false;

const $ = (id) => document.getElementById(id);

function loadStory() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) {
      const d = JSON.parse(raw);
      if (d && Array.isArray(d.stops)) { story = { title: d.title || '', stops: d.stops }; return; }
    }
  } catch (e) { console.warn('스토리 불러오기 실패', e); }
  story = defaultStory();
  saveStory();
}

function saveStory() {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify({ version: 1, title: story.title, stops: story.stops }));
    return true;
  } catch (e) {
    console.warn('스토리 저장 실패', e);
    const msg = $('storySaveMsg');
    if (msg) { msg.textContent = '저장 공간이 부족해 사진을 저장하지 못했습니다. 사진을 지우거나 URL로 입력해 주세요.'; msg.classList.remove('hidden'); }
    return false;
  }
}

function newStopId() { return 'st-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

// ── 지도 레이어 ──────────────────────────────────────────────
function routeFC() {
  const coords = story.stops.filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lng)).map((s) => [s.lng, s.lat]);
  const feats = [];
  if (coords.length >= 2) {
    feats.push({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } });
  }
  return { type: 'FeatureCollection', features: feats };
}
function stopsFC() {
  return {
    type: 'FeatureCollection',
    features: story.stops.filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lng)).map((s) => ({
      type: 'Feature', properties: { id: s.id, idx: story.stops.indexOf(s) },
      geometry: { type: 'Point', coordinates: [s.lng, s.lat] }
    }))
  };
}

function addStoryLayers() {
  ensureSource(SRC_ROUTE, routeFC());
  ensureSource(SRC_STOPS, stopsFC());
  ensureLayer({
    id: 'story-route', type: 'line', source: SRC_ROUTE,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': '#f59e0b', 'line-width': 2.2, 'line-dasharray': [2, 1.6], 'line-opacity': 0.85 }
  });
  ensureLayer({
    id: 'story-stops', type: 'circle', source: SRC_STOPS,
    paint: {
      'circle-radius': 6, 'circle-color': '#f59e0b',
      'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2
    }
  });
  applyStoryVisibility();
  refreshStoryLayers();
}

function applyStoryVisibility() {
  const map = appState.map;
  if (!map) return;
  const vis = appState.tab === 'story' ? 'visible' : 'none';
  ['story-route', 'story-stops'].forEach((id) => {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', vis);
  });
}

function refreshStoryLayers() {
  const map = appState.map;
  if (!map) return;
  if (map.getSource(SRC_ROUTE)) map.getSource(SRC_ROUTE).setData(routeFC());
  if (map.getSource(SRC_STOPS)) map.getSource(SRC_STOPS).setData(stopsFC());
  applyStoryVisibility();
  updateActiveMarker();
}

function updateActiveMarker() {
  const map = appState.map;
  if (!map) return;
  if (activeMarker) { activeMarker.remove(); activeMarker = null; }
  if (appState.tab !== 'story') return;
  const s = story.stops[activeIdx];
  if (!s || !Number.isFinite(s.lat) || !Number.isFinite(s.lng)) return;
  const el = document.createElement('div');
  el.className = 'story-active-marker';
  el.innerHTML = '<span class="sam-pulse"></span><span class="sam-dot"></span>';
  activeMarker = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([s.lng, s.lat]).addTo(map);
}

// ── 목록·편집기 ──────────────────────────────────────────────
function renderList() {
  const list = $('storyList');
  $('storyCount').textContent = `(${story.stops.length}곳)`;
  if (!story.stops.length) {
    list.innerHTML = '<p class="empty-note">거점이 없습니다. ‘＋ 거점 추가’로 첫 장소를 넣어 보세요.</p>';
    return;
  }
  list.innerHTML = story.stops.map((s, i) => `
    <div class="story-item ${i === activeIdx ? 'active' : ''}" data-i="${i}">
      <span class="si-num">${i + 1}</span>
      <span class="si-main">
        <span class="si-name">${escapeHtml(s.name || '(이름 없음)')}</span>
        <span class="si-coord">${Number.isFinite(s.lat) ? `${s.lat.toFixed(4)}, ${s.lng.toFixed(4)}` : '좌표 없음'}</span>
      </span>
      <span class="si-actions">
        <button type="button" class="mini-btn" data-act="up" title="위로" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button type="button" class="mini-btn" data-act="down" title="아래로" ${i === story.stops.length - 1 ? 'disabled' : ''}>↓</button>
        <button type="button" class="mini-btn danger" data-act="del" title="삭제">✕</button>
      </span>
    </div>`).join('');
}

function renderEditor() {
  const ed = $('storyEditor');
  const s = story.stops[activeIdx];
  if (!s) { ed.classList.add('hidden'); return; }
  ed.classList.remove('hidden');
  $('stName').value = s.name || '';
  $('stLat').value = Number.isFinite(s.lat) ? s.lat : '';
  $('stLng').value = Number.isFinite(s.lng) ? s.lng : '';
  $('stDesc').value = s.desc || '';
  $('stFeature').value = s.feature || '';
  $('stSourceName').value = s.sourceName || '';
  $('stSourceUrl').value = s.sourceUrl || '';
  $('stImageUrl').value = (s.imageUrl && !s.imageUrl.startsWith('data:')) ? s.imageUrl : '';
  const img = $('stImgPreview');
  const noimg = $('stImgNone');
  if (s.imageUrl) { img.src = s.imageUrl; img.classList.remove('hidden'); noimg.classList.add('hidden'); }
  else { img.classList.add('hidden'); img.removeAttribute('src'); noimg.classList.remove('hidden'); }
}

function renderCard() {
  const card = $('storyCard');
  if (appState.tab !== 'story' || activeIdx < 0 || !story.stops[activeIdx]) {
    card.classList.add('hidden');
    return;
  }
  const s = story.stops[activeIdx];
  card.classList.remove('hidden');
  $('scCounter').textContent = `거점 ${activeIdx + 1} / ${story.stops.length}`;
  $('scName').textContent = s.name || '(이름 없음)';
  $('scDesc').textContent = s.desc || '설명을 입력하지 않았습니다. 왼쪽 편집기에서 스토리를 채워 보세요.';
  const feat = $('scFeature');
  if (s.feature) { feat.textContent = s.feature; feat.classList.remove('hidden'); } else feat.classList.add('hidden');

  const src = $('scSource');
  if (s.sourceUrl) {
    src.textContent = (s.sourceName || '출처') + ' ↗';
    src.href = s.sourceUrl;
    src.classList.remove('hidden');
  } else if (s.sourceName) {
    src.textContent = s.sourceName;
    src.removeAttribute('href');
    src.classList.remove('hidden');
  } else src.classList.add('hidden');

  const credit = $('scImgCredit');
  if (credit) {
    if (s.imageUrl && s.imageCredit) { credit.textContent = s.imageCredit; credit.classList.remove('hidden'); }
    else { credit.textContent = ''; credit.classList.add('hidden'); }
  }

  const img = $('scImg');
  const empty = $('scImgEmpty');
  if (s.imageUrl) {
    img.src = s.imageUrl;
    img.alt = (s.name || '거점') + ' 사진';
    img.classList.remove('hidden');
    empty.classList.add('hidden');
    img.onerror = () => { img.classList.add('hidden'); empty.classList.remove('hidden'); empty.textContent = '사진을 불러오지 못했습니다'; };
  } else {
    img.classList.add('hidden');
    img.removeAttribute('src');
    empty.classList.remove('hidden');
    empty.textContent = (s.name || '거점') + ' — 사진 없음';
  }

  $('scPrev').disabled = activeIdx <= 0;
  $('scNext').disabled = activeIdx >= story.stops.length - 1;
  $('scPlay').textContent = playing ? '⏸ 일시정지' : '▶ 발표 재생';
}

// 모바일에서는 하단 컴팩트 카드·독을 피해 거점 마커가 위쪽 지도 영역 가운데에 오도록 패딩을 준다
function mobileFlyPadding() {
  if (window.innerWidth >= 960) return null;
  return { top: 26, bottom: Math.round(window.innerHeight * 0.45), left: 24, right: 24 };
}

function selectStop(i, fly = true) {
  if (!story.stops.length) { activeIdx = -1; renderList(); renderEditor(); renderCard(); return; }
  const idx = Math.max(0, Math.min(story.stops.length - 1, i));
  activeIdx = idx;
  const s = story.stops[idx];
  if (fly && Number.isFinite(s.lat) && Number.isFinite(s.lng)) {
    flyTo(s.lng, s.lat, 11.2, mobileFlyPadding());
  }
  renderList();
  renderEditor();
  renderCard();
  updateActiveMarker();
}

function stopPlay() {
  playing = false;
  if (playTimer) { clearInterval(playTimer); playTimer = null; }
  const b = $('scPlay');
  if (b) b.textContent = '▶ 발표 재생';
}

function togglePlay() {
  if (playing) { stopPlay(); return; }
  if (story.stops.length < 1) return;
  if (activeIdx < 0 || activeIdx >= story.stops.length - 1) selectStop(0);
  playing = true;
  $('scPlay').textContent = '⏸ 일시정지';
  playTimer = setInterval(() => {
    if (activeIdx >= story.stops.length - 1) { stopPlay(); return; }
    selectStop(activeIdx + 1);
  }, 6500);
}

// ── 사진 파일 → 축소 dataURL ────────────────────────────────
function imageFileToDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('파일을 읽지 못했습니다.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('이미지 형식이 아닙니다.'));
      img.onload = () => {
        const maxW = 900;
        const scale = Math.min(1, maxW / img.width);
        const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

// ── 이벤트 연결 ──────────────────────────────────────────────
function onField(id, key, numeric) {
  $(id).addEventListener('input', (e) => {
    const s = story.stops[activeIdx];
    if (!s) return;
    if (numeric) {
      const v = parseFloat(e.target.value);
      s[key] = Number.isFinite(v) ? v : NaN;
    } else {
      s[key] = e.target.value;
    }
    saveStory();
    renderList();
    if (key === 'lat' || key === 'lng') refreshStoryLayers();
    renderCard();
  });
}

export function initStory() {
  onStyleReady(addStoryLayers);
  loadStory();
  $('storyTitle').value = story.title;

  $('storyTitle').addEventListener('input', (e) => { story.title = e.target.value; saveStory(); });

  $('storyList').addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]');
    const item = e.target.closest('.story-item');
    if (!item) return;
    const i = Number(item.dataset.i);
    if (act) {
      e.stopPropagation();
      stopPlay();
      const a = act.dataset.act;
      if (a === 'del') {
        if (!confirm(`‘${story.stops[i].name || '이 거점'}’을(를) 삭제할까요?`)) return;
        story.stops.splice(i, 1);
        if (activeIdx >= story.stops.length) activeIdx = story.stops.length - 1;
        saveStory(); renderList(); renderEditor(); renderCard(); refreshStoryLayers();
      } else if (a === 'up' && i > 0) {
        [story.stops[i - 1], story.stops[i]] = [story.stops[i], story.stops[i - 1]];
        if (activeIdx === i) activeIdx = i - 1; else if (activeIdx === i - 1) activeIdx = i;
        saveStory(); renderList(); renderEditor(); refreshStoryLayers();
      } else if (a === 'down' && i < story.stops.length - 1) {
        [story.stops[i + 1], story.stops[i]] = [story.stops[i], story.stops[i + 1]];
        if (activeIdx === i) activeIdx = i + 1; else if (activeIdx === i + 1) activeIdx = i;
        saveStory(); renderList(); renderEditor(); refreshStoryLayers();
      }
      return;
    }
    stopPlay();
    selectStop(i, true);
  });

  $('btnStoryAdd').addEventListener('click', () => {
    stopPlay();
    const c = appState.map.getCenter();
    const s = {
      id: newStopId(), name: `새 거점 ${story.stops.length + 1}`,
      lat: +c.lat.toFixed(4), lng: +c.lng.toFixed(4),
      desc: '', feature: '', sourceName: '', sourceUrl: '', imageUrl: '', imageCredit: ''
    };
    story.stops.push(s);
    saveStory();
    selectStop(story.stops.length - 1, true);
  });

  $('btnStorySample').addEventListener('click', () => {
    if (!confirm('기본 샘플 스토리(교동도 현장학습 코스)로 되돌릴까요? 지금 스토리는 덮어써집니다.')) return;
    stopPlay();
    story = defaultStory();
    saveStory();
    activeIdx = -1;
    renderList(); renderEditor(); renderCard(); refreshStoryLayers();
    const t = $('storyTitle'); if (t) t.value = story.title;
    selectStop(0, true);
  });

  $('btnStoryNew').addEventListener('click', () => {
    if (!confirm('새 스토리를 시작할까요? 지금 스토리는 지워집니다.')) return;
    stopPlay();
    story = { title: '새 스토리', stops: [] };
    saveStory();
    activeIdx = -1;
    $('storyTitle').value = story.title;
    renderList(); renderEditor(); renderCard(); refreshStoryLayers();
  });

  // 편집 필드
  onField('stName', 'name');
  onField('stLat', 'lat', true);
  onField('stLng', 'lng', true);
  onField('stDesc', 'desc');
  onField('stFeature', 'feature');
  onField('stSourceName', 'sourceName');
  onField('stSourceUrl', 'sourceUrl');
  onField('stImageUrl', 'imageUrl');
  $('stImageUrl').addEventListener('input', () => {
    if (story.stops[activeIdx]) { story.stops[activeIdx].imageCredit = ''; saveStory(); }
  });

  $('stPick').addEventListener('click', () => {
    if (!story.stops[activeIdx]) return;
    appState.storyPicking = true;
    const btn = $('stPick');
    btn.textContent = '지도를 클릭하세요…';
    btn.classList.add('active');
    appState.map.getCanvas().style.cursor = 'crosshair';
    appState.map.once('click', (e) => {
      const s = story.stops[activeIdx];
      if (s) {
        s.lat = +e.lngLat.lat.toFixed(5);
        s.lng = +e.lngLat.lng.toFixed(5);
        saveStory();
        renderList(); renderEditor(); renderCard(); refreshStoryLayers();
      }
      appState.storyPicking = false;
      btn.textContent = '지도 클릭으로 위치 지정';
      btn.classList.remove('active');
      appState.map.getCanvas().style.cursor = '';
    });
  });

  $('stImageFile').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file || !story.stops[activeIdx]) return;
    try {
      const dataUrl = await imageFileToDataURL(file);
      story.stops[activeIdx].imageUrl = dataUrl;
      story.stops[activeIdx].imageCredit = '';
      saveStory(); renderEditor(); renderCard();
      $('storySaveMsg').classList.add('hidden');
    } catch (err) {
      alert(err.message || '사진을 불러오지 못했습니다.');
    }
  });
  $('stImgClear').addEventListener('click', () => {
    if (!story.stops[activeIdx]) return;
    story.stops[activeIdx].imageUrl = '';
    story.stops[activeIdx].imageCredit = '';
    saveStory(); renderEditor(); renderCard();
  });

  // 카드 내비게이션
  $('scPrev').addEventListener('click', () => { stopPlay(); selectStop(activeIdx - 1); });
  $('scNext').addEventListener('click', () => { stopPlay(); selectStop(activeIdx + 1); });
  $('scPlay').addEventListener('click', togglePlay);
  $('scClose').addEventListener('click', () => {
    stopPlay();
    $('storyCard').classList.add('hidden');
  });

  renderList();
  renderEditor();
  renderCard();
  initialized = true;
}

export function onStoryTabShown() {
  if (!initialized) return;
  if (activeIdx < 0 && story.stops.length) activeIdx = 0;
  refreshStoryLayers();
  renderList();
  renderEditor();
  renderCard();
  const s = story.stops[activeIdx];
  if (s && Number.isFinite(s.lat) && Number.isFinite(s.lng)) flyTo(s.lng, s.lat, 10.8, mobileFlyPadding());
}

export function leaveStory() {
  stopPlay();
  appState.storyPicking = false;
  $('storyCard').classList.add('hidden');
  if (activeMarker) { activeMarker.remove(); activeMarker = null; }
  applyStoryVisibility();
}

export function getStoryState() { return { story, activeIdx, playing }; }
