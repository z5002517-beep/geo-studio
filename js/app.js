// 앱 부트스트랩 — 탭 전환 · 테마 · 검색 · 공공데이터 설정 모달
import { HUBS, KEY_LINKS, hubById } from './data.js';
import {
  appState, createMap, setTheme, onThemeChange, escapeHtml, flyTo, resetView,
  updateHubVisibility
} from './mapcore.js';
import {
  initBriefing, openHub, openGeneric, closeBriefing, fetchWikiCoordinates
} from './briefing.js';
import { initAnalysis, onAnalysisTabShown, analysisPasteData, syncAnalysisVisibility } from './analysis.js';
import {
  initWorkspace, onWorkspaceTabShown, leaveWorkspace, syncWorkspaceVisibility
} from './draw.js';
import { initStory, onStoryTabShown, leaveStory } from './story.js';

const $ = (id) => document.getElementById(id);

// ── 탭 전환 ─────────────────────────────────────────────────
function switchTab(tab) {
  if (appState.tab === tab) return;
  if (appState.tab === 'workspace') leaveWorkspace();
  if (appState.tab === 'story') leaveStory();

  appState.tab = tab;
  closeBriefing();
  clearSearchMarker();

  document.querySelectorAll('#tabs .tab').forEach((b) => {
    const on = b.dataset.tab === tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.add('hidden'));
  const panel = $('panel-' + tab);
  if (panel) panel.classList.remove('hidden');
  $('app').dataset.tab = tab;
  $('timelinePanel').classList.toggle('hidden', tab !== 'analysis');
  syncAnalysisVisibility();
  syncWorkspaceVisibility();

  if (tab === 'analysis') onAnalysisTabShown();
  if (tab === 'workspace') onWorkspaceTabShown();
  if (tab === 'story') onStoryTabShown();

  setTimeout(() => { if (appState.map) appState.map.resize(); }, 60);
}

// ── 검색 ────────────────────────────────────────────────────
let searchTimer = null;
let searchResults = [];
let searchMarker = null;

function clearSearchMarker() {
  if (searchMarker) { searchMarker.remove(); searchMarker = null; }
}

function setSearchMarker(lng, lat, label) {
  clearSearchMarker();
  const el = document.createElement('div');
  el.className = 'search-marker';
  el.innerHTML = '<span class="sm-dot"></span><span class="sm-label">' + escapeHtml(label) + '</span>';
  searchMarker = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([lng, lat]).addTo(appState.map);
}

function hideSearchResults() {
  $('searchResults').classList.add('hidden');
}

function showSearchResults(list) {
  searchResults = list;
  const box = $('searchResults');
  if (!list.length) { hideSearchResults(); return; }
  box.innerHTML = list.map((r, i) => {
    if (r.kind === 'hub') {
      return `<div class="sr-item" role="option" data-i="${i}"><span class="sr-tag hub">거점</span><span class="sr-title">${escapeHtml(r.name)}</span><span class="sr-sub">${escapeHtml(r.region || '')}</span></div>`;
    }
    return `<div class="sr-item" role="option" data-i="${i}"><span class="sr-tag wiki">위키</span><span class="sr-title">${escapeHtml(r.title)}</span>${r.desc ? `<span class="sr-sub">${escapeHtml(r.desc)}</span>` : ''}</div>`;
  }).join('');
  box.classList.remove('hidden');
}

function onSearchInput() {
  const q = $('placeSearch').value.trim();
  clearTimeout(searchTimer);
  if (!q) { hideSearchResults(); return; }
  searchTimer = setTimeout(() => runSearch(q), 280);
}

async function runSearch(q) {
  const hubHits = HUBS.filter((h) =>
    h.name.includes(q) || h.en.toLowerCase().includes(q.toLowerCase()) || (h.tags || []).some((t) => t.includes(q))
  ).slice(0, 4).map((h) => ({ kind: 'hub', id: h.id, name: h.name, region: h.region }));

  let wikiHits = [];
  try {
    const url = 'https://ko.wikipedia.org/w/api.php?action=opensearch&search=' + encodeURIComponent(q) +
      '&limit=6&namespace=0&format=json&origin=*';
    const res = await fetch(url);
    if (res.ok) {
      const d = await res.json();
      const titles = d[1] || [], descs = d[2] || [];
      wikiHits = titles
        .filter((t) => !HUBS.some((h) => h.name === t || h.wiki === t))
        .map((t, i) => ({ kind: 'wiki', title: t, desc: descs[i] || '' }));
    }
  } catch (e) { /* 위키 검색 실패 시 거점 결과만 표시 */ }

  if ($('placeSearch').value.trim() !== q) return;
  showSearchResults(hubHits.concat(wikiHits));
}

async function chooseSearchResult(r) {
  hideSearchResults();
  if (!r) return;
  if (r.kind === 'hub') {
    const hub = hubById(r.id);
    if (hub) { openHub(hub.id); flyTo(hub.lng, hub.lat, 6.4); }
    return;
  }
  // 위키 검색 결과 → 요약·좌표 조회 후 브리핑 패널 열기
  const title = r.title;
  const [coords] = await Promise.all([fetchWikiCoordinates(title)]).catch(() => [null]);
  if (coords) {
    setSearchMarker(coords.lng, coords.lat, title);
    openGeneric({ title, description: r.desc, lat: coords.lat, lng: coords.lng });
    flyTo(coords.lng, coords.lat, 6.2);
  } else {
    openGeneric({ title, description: r.desc, lat: null, lng: null });
  }
}

function bindSearch() {
  const input = $('placeSearch');
  input.addEventListener('input', onSearchInput);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (searchResults.length) chooseSearchResult(searchResults[0]);
      else {
        const q = input.value.trim();
        if (q) {
          const hub = HUBS.find((h) => h.name === q);
          if (hub) chooseSearchResult({ kind: 'hub', id: hub.id });
          else chooseSearchResult({ kind: 'wiki', title: q, desc: '' });
        }
      }
    }
    if (e.key === 'Escape') { hideSearchResults(); input.blur(); }
  });
  $('searchResults').addEventListener('click', (e) => {
    const it = e.target.closest('.sr-item');
    if (it) chooseSearchResult(searchResults[Number(it.dataset.i)]);
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-wrap')) hideSearchResults();
  });
}

// ── 모달 ────────────────────────────────────────────────────
function openModal(id) { $(id).classList.remove('hidden'); }
function closeModal(id) { $(id).classList.add('hidden'); }

function bindModals() {
  document.querySelectorAll('[data-close-modal]').forEach((b) => {
    b.addEventListener('click', () => closeModal(b.dataset.closeModal));
  });
  document.querySelectorAll('.modal-backdrop').forEach((bd) => {
    bd.addEventListener('click', (e) => { if (e.target === bd) bd.classList.add('hidden'); });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      document.querySelectorAll('.modal-backdrop').forEach((m) => m.classList.add('hidden'));
    }
  });

  // 표 붙여넣기
  $('btnPaste').addEventListener('click', () => { openModal('modalPaste'); $('pasteText').focus(); });
  $('pasteApply').addEventListener('click', () => {
    const text = $('pasteText').value;
    if (!text.trim()) { $('pasteText').focus(); return; }
    if (appState.tab !== 'analysis') switchTab('analysis');
    const ok = analysisPasteData(text, '붙여넣은 표');
    if (ok) closeModal('modalPaste');
  });

  // 공공데이터포털 설정
  $('keyLinks').innerHTML = KEY_LINKS.map((l) =>
    `<a class="key-link" href="${l.url}" target="_blank" rel="noopener">${escapeHtml(l.name)} ↗</a>`).join('');

  const KEY_LS = 'geoStudio.keys.v1';
  const fields = { dataGoKr: 'keyDataGoKr', kosis: 'keyKosis', ecos: 'keyEcos', law: 'keyLaw' };

  const loadKeys = () => {
    try {
      const d = JSON.parse(localStorage.getItem(KEY_LS) || '{}');
      Object.entries(fields).forEach(([k, id]) => { $(id).value = d[k] || ''; });
      if (d.savedAt) $('keyStatus').textContent = '저장됨 · ' + new Date(d.savedAt).toLocaleString('ko-KR');
    } catch (e) { /* 무시 */ }
  };
  const saveKeys = () => {
    const d = { savedAt: new Date().toISOString() };
    Object.entries(fields).forEach(([k, id]) => { d[k] = $(id).value.trim(); });
    try {
      localStorage.setItem(KEY_LS, JSON.stringify(d));
      $('keyStatus').textContent = '이 브라우저에 저장했습니다 · ' + new Date(d.savedAt).toLocaleString('ko-KR');
    } catch (e) {
      $('keyStatus').textContent = '저장하지 못했습니다.';
    }
  };
  $('btnKeys').addEventListener('click', () => { loadKeys(); openModal('modalKeys'); });
  $('keySave').addEventListener('click', saveKeys);
  $('keyClear').addEventListener('click', () => {
    localStorage.removeItem(KEY_LS);
    Object.values(fields).forEach((id) => { $(id).value = ''; });
    $('keyStatus').textContent = '저장된 키를 지웠습니다.';
  });
  Object.values(fields).forEach((id) => $(id).addEventListener('change', saveKeys));
}

// ── 초기화 ──────────────────────────────────────────────────
function init() {
  createMap();
  window.__openHub = (id) => {
    const hub = hubById(id);
    if (!hub) return;
    hideSearchResults();
    clearSearchMarker();
    openHub(id);
    flyTo(hub.lng, hub.lat, 6.4);
  };

  initBriefing();
  initAnalysis();
  initWorkspace();
  initStory();

  // 탭
  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('.tab');
    if (b) switchTab(b.dataset.tab);
  });

  // 테마
  $('btnTheme').addEventListener('click', () => {
    setTheme(appState.theme === 'light' ? 'dark' : 'light');
  });
  onThemeChange(() => {
    const b = $('btnTheme');
    if (b) b.title = appState.theme === 'light' ? '다크 모드로 전환' : '라이트 모드로 전환';
  });

  // 지도 도구
  $('btnHubToggle').addEventListener('click', () => {
    appState.hubVisible = !appState.hubVisible;
    $('btnHubToggle').classList.toggle('active', appState.hubVisible);
    updateHubVisibility();
  });
  $('btnResetView').addEventListener('click', resetView);

  bindSearch();
  bindModals();

  // 브리핑 패널이 열릴 때 레이아웃 클래스 맞춤
  const app = $('app');
  const obs = new MutationObserver(() => {
    app.classList.toggle('briefing-open', !$('briefing').classList.contains('hidden'));
    app.classList.toggle('story-card-open', !$('storyCard').classList.contains('hidden'));
  });
  obs.observe($('briefing'), { attributes: true, attributeFilter: ['class'] });
  obs.observe($('storyCard'), { attributes: true, attributeFilter: ['class'] });

  document.documentElement.dataset.ready = 'true';
  window.__geoStudio = { appState };
}

init();
