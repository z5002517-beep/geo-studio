// 앱 부트스트랩 — 탭 전환 · 테마 · 검색 · 공공데이터 설정 모달
import { HUBS, KEY_LINKS, hubById } from './data.js';
import {
  appState, createMap, setTheme, onThemeChange, escapeHtml, flyTo, resetView,
  updateHubVisibility
} from './mapcore.js';
import {
  initBriefing, openHub, openGeneric, closeBriefing, fetchWikiCoordinates
} from './briefing.js';
import { initAnalysis, onAnalysisTabShown, analysisPasteData, syncAnalysisVisibility, refitAnalysis } from './analysis.js';
import {
  initWorkspace, onWorkspaceTabShown, leaveWorkspace, syncWorkspaceVisibility
} from './draw.js';
import { initStory, onStoryTabShown, leaveStory } from './story.js';

const $ = (id) => document.getElementById(id);

// ── 탭 전환 ─────────────────────────────────────────────────
function switchTab(tab) {
  if (appState.tab === tab) return;
  const prev = appState.tab;
  appState.tab = tab;
  if (prev === 'workspace') leaveWorkspace();
  if (prev === 'story') leaveStory();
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
  setSheetOpen(false);
  syncDock();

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
  if (isMobileLayout()) closeSearchOverlay();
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
    if (e.key === 'Escape') { hideSearchResults(); input.blur(); if (isMobileLayout()) closeSearchOverlay(); }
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

// ── 모바일 하단 시트·독 (≤960px) ──────────────────────────
const mqMobile = window.matchMedia('(max-width: 960px)');
const isMobileLayout = () => mqMobile.matches;

const DOCK_LABELS = { analysis: '데이터·그래프', workspace: '그리기 도구·메모', story: '스토리 편집·거점' };

function setSheetOpen(open) {
  const app = $('app');
  const on = !!open && isMobileLayout();
  if (on === app.classList.contains('sheet-open')) return;
  app.classList.toggle('sheet-open', on);
  $('dockHandle').setAttribute('aria-expanded', on ? 'true' : 'false');
  if (on) {
    closeSearchOverlay();
    if (appState.tab === 'analysis') {
      // 시트 하단 타임라인이 보이게 된 뒤 차트 크기 재조정
      onAnalysisTabShown();
      setTimeout(() => { if (appState.tab === 'analysis') onAnalysisTabShown(); }, 280);
    }
  }
}

function closeSearchOverlay() {
  $('topbar').classList.remove('search-open');
  $('btnSearchToggle').setAttribute('aria-expanded', 'false');
  hideSearchResults();
}

function openSearchOverlay() {
  $('topbar').classList.add('search-open');
  $('btnSearchToggle').setAttribute('aria-expanded', 'true');
  setSheetOpen(false);
  setTimeout(() => { $('placeSearch').focus(); }, 30);
}

function syncDock() {
  const tab = appState.tab;
  const label = $('dockLabel');
  if (label) label.textContent = DOCK_LABELS[tab] || '패널 열기';
  const handle = $('dockHandle');
  if (handle) handle.setAttribute('aria-controls', 'panel-' + tab);
  const year = $('dockYear');
  if (year) year.textContent = ($('yearLabel') || {}).textContent || '';
  const play = $('dockPlay');
  if (play) play.textContent = ($('btnPlay') && $('btnPlay').textContent.indexOf('⏸') === 0) ? '⏸' : '▶';
}

function enhancePanelsForMobile() {
  document.querySelectorAll('.side-panel').forEach((p) => {
    if (p.querySelector('.sheet-grab')) return;
    const grab = document.createElement('div');
    grab.className = 'sheet-grab';
    grab.setAttribute('aria-hidden', 'true');
    p.insertBefore(grab, p.firstChild);
    const head = p.querySelector('.panel-head');
    if (head) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sheet-close';
      btn.setAttribute('data-sheet-close', '');
      btn.setAttribute('aria-label', '패널 접기');
      btn.textContent = '접기 ▼';
      btn.addEventListener('click', () => setSheetOpen(false));
      head.appendChild(btn);
    }
  });
}

function initMobile() {
  enhancePanelsForMobile();
  syncDock();

  $('dockHandle').addEventListener('click', () => {
    setSheetOpen(!$('app').classList.contains('sheet-open'));
  });
  $('dockPlay').addEventListener('click', () => {
    const b = $('btnPlay');
    if (b) b.click();
    setTimeout(syncDock, 0);
  });

  $('btnSearchToggle').addEventListener('click', () => {
    if ($('topbar').classList.contains('search-open')) closeSearchOverlay();
    else openSearchOverlay();
  });

  // 스토리 목록에서 거점을 고르면 시트를 접어 하단 카드·지도가 보이게 한다
  $('storyList').addEventListener('click', (e) => {
    if (isMobileLayout() && e.target.closest('.story-item') && !e.target.closest('[data-act]')) setSheetOpen(false);
  });

  // 지도 탭 → 시트 접기 (그리기 도구 사용 중에는 유지)
  const map = appState.map;
  if (map) {
    map.on('click', () => {
      if (!isMobileLayout()) return;
      if ($('topbar').classList.contains('search-open')) closeSearchOverlay();
      if (!$('app').classList.contains('sheet-open')) return;
      if (appState.tab === 'workspace') {
        const active = document.querySelector('#wsTools .tool-btn.active');
        if (active && active.dataset.tool !== 'select') return;
      }
      setSheetOpen(false);
    });
  }

  // 타임라인 재생·연도 변화를 독에 동기화
  const syncObserver = new MutationObserver(syncDock);
  ['yearLabel', 'btnPlay'].forEach((id) => {
    const el = $(id);
    if (el) syncObserver.observe(el, { childList: true, characterData: true, subtree: true });
  });

  // 화면 회전·리사이즈 → 지도 크기와 분석 화면 맞춤 재조정
  let rzTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(rzTimer);
    rzTimer = setTimeout(() => {
      if (!appState.map) return;
      appState.map.resize();
      if (isMobileLayout() && appState.tab === 'analysis') refitAnalysis();
    }, 200);
  });
  const onMq = () => { if (!isMobileLayout()) setSheetOpen(false); else syncDock(); };
  if (mqMobile.addEventListener) mqMobile.addEventListener('change', onMq);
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
  initMobile();

  // 브리핑 패널이 열릴 때 레이아웃 클래스 맞춤
  const app = $('app');
  const obs = new MutationObserver(() => {
    const briefOpen = !$('briefing').classList.contains('hidden');
    app.classList.toggle('briefing-open', briefOpen);
    app.classList.toggle('story-card-open', !$('storyCard').classList.contains('hidden'));
    if (briefOpen && isMobileLayout()) setSheetOpen(false);
  });
  obs.observe($('briefing'), { attributes: true, attributeFilter: ['class'] });
  obs.observe($('storyCard'), { attributes: true, attributeFilter: ['class'] });

  document.documentElement.dataset.ready = 'true';
  window.__geoStudio = { appState };
}

init();
