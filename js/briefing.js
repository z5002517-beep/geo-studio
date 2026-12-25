// 지역 공식 브리핑 패널 — 내장 거점 정보 + 한국어 위키피디아 실시간 요약
import { HUBS, OFFICIAL_LINKS, hubById } from './data.js';
import { appState, escapeHtml, flyTo, setHubSelected } from './mapcore.js';

const wikiCache = new Map();
let currentRequest = 0;

const panel = () => document.getElementById('briefing');

export function initBriefing() {
  panel().addEventListener('click', (e) => {
    if (e.target.closest('[data-brief-close]')) closeBriefing();
    if (e.target.closest('[data-brief-fly]')) {
      const el = e.target.closest('[data-brief-fly]');
      flyTo(parseFloat(el.dataset.lng), parseFloat(el.dataset.lat), 6.5);
    }
  });
}

export function closeBriefing() {
  panel().classList.add('hidden');
  appState.briefingOpen = false;
  document.getElementById('app').classList.remove('briefing-open');
  setHubSelected(null);
}

export function openHub(hubId) {
  const hub = hubById(hubId);
  if (!hub) return;
  appState.briefingOpen = true;
  setHubSelected(hub.id);
  renderBriefing({
    name: hub.name,
    en: hub.en,
    region: hub.region,
    lat: hub.lat,
    lng: hub.lng,
    tags: hub.tags,
    brief: hub.brief,
    portal: hub.portal,
    wikiTitle: hub.wiki
  });
  loadWikiInto(hub.wiki);
}

export function openGeneric({ title, description, lat, lng, extract, thumb, pageUrl }) {
  appState.briefingOpen = true;
  setHubSelected(null);
  renderBriefing({
    name: title,
    en: '',
    region: '위키피디아 검색 결과',
    lat,
    lng,
    tags: [],
    brief: '',
    portal: title,
    wikiTitle: title,
    preloaded: extract ? { extract, thumb, pageUrl, description } : null
  });
  if (!extract) loadWikiInto(title);
  else fillLive({ ok: true, extract, image: thumb || null, url: pageUrl || null, title, description }, title);
}

function renderBriefing(info) {
  const el = panel();
  el.classList.remove('hidden');
  document.getElementById('app').classList.add('briefing-open');

  const coordText = (info.lat != null && info.lng != null)
    ? `${Math.abs(info.lat).toFixed(4)}°${info.lat >= 0 ? 'N' : 'S'}, ${Math.abs(info.lng).toFixed(4)}°${info.lng >= 0 ? 'E' : 'W'}`
    : '좌표 없음';

  const tagsHtml = (info.tags && info.tags.length)
    ? `<div class="brief-tags">${info.tags.map((t) => `<span class="chip">${escapeHtml(t)}</span>`).join('')}</div>` : '';

  const briefHtml = info.brief
    ? `<section class="brief-block">
        <h3>내장 브리핑</h3>
        <p class="brief-text">${escapeHtml(info.brief)}</p>
        ${tagsHtml}
      </section>` : (tagsHtml ? `<section class="brief-block">${tagsHtml}</section>` : '');

  const officialHtml = `
    <section class="brief-block">
      <h3>공식 자료실 바로가기</h3>
      <div class="official-links">
        ${OFFICIAL_LINKS.map((l) => `
          <a class="official-link" href="${l.url}" target="_blank" rel="noopener">
            <span class="ol-title">${escapeHtml(l.name)} <span class="ol-arrow">↗</span></span>
            <span class="ol-note">${escapeHtml(l.note)}</span>
          </a>`).join('')}
      </div>
      <p class="brief-hint">북한정보포털 검색어 예시: <b>${escapeHtml(info.portal || info.name)}</b></p>
    </section>`;

  el.innerHTML = `
    <div class="brief-head">
      <div>
        <h2>${escapeHtml(info.name)}</h2>
        <p class="brief-sub">${escapeHtml(info.en || '')}${info.en && info.region ? ' · ' : ''}${escapeHtml(info.region || '')}</p>
      </div>
      <button type="button" class="icon-btn close-btn" data-brief-close aria-label="브리핑 닫기">✕</button>
    </div>
    <div class="brief-coord">
      <span class="pin-ico">◎</span>
      <span>${coordText}</span>
      ${info.lat != null ? `<button type="button" class="link-btn" data-brief-fly data-lat="${info.lat}" data-lng="${info.lng}">지도에서 보기</button>` : ''}
    </div>
    <figure class="brief-photo hidden" id="briefPhoto"><img alt="" id="briefPhotoImg"><figcaption id="briefPhotoCap"></figcaption></figure>
    <section class="brief-block live-block">
      <h3><span class="live-dot"></span>위키피디아 실시간 요약</h3>
      <div id="briefLive" class="brief-live">한국어 위키피디아에서 요약을 불러오는 중…</div>
    </section>
    ${briefHtml}
    ${officialHtml}
    <p class="brief-foot">요약은 한국어 위키피디아 공개 REST API로 실시간 조회하며, 연결되지 않으면 내장 설명을 표시합니다. 공식 자료실 링크는 새 창에서 열립니다.</p>
  `;
  el.scrollTop = 0;

  if (info.preloaded) {
    const d = info.preloaded;
    if (d.extract) {
      fillLive({ ok: true, extract: d.extract, image: d.thumb || null, url: d.pageUrl || null, title: info.wikiTitle, description: d.description }, info.wikiTitle);
    }
  }
}

function fillLive(res, requestedTitle) {
  const box = document.getElementById('briefLive');
  if (!box) return;
  if (!res || !res.ok) {
    box.innerHTML = `<p class="brief-live-fail">위키피디아 요약을 불러오지 못했습니다(연결 지연 또는 요청 한도). 위의 내장 브리핑을 참고하세요.</p>`;
    return;
  }
  const extract = (res.extract || '').trim();
  if (!extract) {
    box.innerHTML = `<p class="brief-live-fail">‘${escapeHtml(requestedTitle)}’에 대한 위키피디아 요약이 비어 있습니다. 위의 내장 브리핑을 참고하세요.</p>`;
    return;
  }
  const short = extract.length > 620 ? extract.slice(0, 620).trimEnd() + '…' : extract;
  box.innerHTML = `
    ${res.description ? `<p class="brief-live-desc">${escapeHtml(res.description)}</p>` : ''}
    <p class="brief-live-text">${escapeHtml(short)}</p>
    ${res.url ? `<a class="link-btn" href="${res.url}" target="_blank" rel="noopener">위키피디아 문서 보기 ↗</a>` : ''}
  `;

  const photo = document.getElementById('briefPhoto');
  const img = document.getElementById('briefPhotoImg');
  const cap = document.getElementById('briefPhotoCap');
  if (photo && img && res.image) {
    img.src = res.image;
    img.alt = (res.title || requestedTitle) + ' 대표 사진';
    if (cap) cap.textContent = (res.title || requestedTitle) + ' · 사진: 위키미디어 공용';
    photo.classList.remove('hidden');
    img.onerror = () => photo.classList.add('hidden');
  }
}

async function loadWikiInto(title) {
  const box = document.getElementById('briefLive');
  if (box) box.textContent = '한국어 위키피디아에서 요약을 불러오는 중…';
  const reqId = ++currentRequest;
  const res = await fetchWikiSummary(title);
  if (reqId !== currentRequest) return; // 다른 거점을 눌렀으면 무시
  fillLive(res, title);
}

export async function fetchWikiSummary(title) {
  const key = String(title || '').trim();
  if (!key) return { ok: false };
  if (wikiCache.has(key)) return wikiCache.get(key);

  const run = async () => {
    // 1) REST 요약 API
    try {
      const url = 'https://ko.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(key) + '?redirect=true';
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (res.ok) {
        const d = await res.json();
        if (d && d.extract && d.type !== 'disambiguation') {
          return {
            ok: true,
            title: d.title,
            extract: d.extract,
            description: d.description || '',
            image: (d.thumbnail && d.thumbnail.source) || null,
            url: (d.content_urls && d.content_urls.desktop && d.content_urls.desktop.page) ||
                 ('https://ko.wikipedia.org/wiki/' + encodeURIComponent(d.title || key))
          };
        }
      }
    } catch (e) { /* 아래 대체 경로 시도 */ }

    // 2) action API 대체 (위키피디아 검색으로 문서 찾기 포함)
    try {
      const params = new URLSearchParams({
        action: 'query', format: 'json', origin: '*', redirects: '1',
        generator: 'search', gsrsearch: key, gsrlimit: '1', gsrnamespace: '0',
        prop: 'extracts|pageimages|info', exintro: '1', explaintext: '1',
        piprop: 'thumbnail', pithumbsize: '480', inprop: 'url'
      });
      const res = await fetch('https://ko.wikipedia.org/w/api.php?' + params.toString());
      if (res.ok) {
        const d = await res.json();
        const pages = d && d.query && d.query.pages ? Object.values(d.query.pages) : [];
        const p = pages[0];
        if (p && p.extract) {
          return {
            ok: true, title: p.title, extract: p.extract, description: '',
            image: (p.thumbnail && p.thumbnail.source) || null,
            url: p.fullurl || ('https://ko.wikipedia.org/wiki/' + encodeURIComponent(p.title))
          };
        }
      }
    } catch (e) { /* 실패 → 내장 설명 유지 */ }

    return { ok: false };
  };

  const promise = run();
  wikiCache.set(key, promise);
  const result = await promise;
  wikiCache.set(key, result);
  return result;
}

// 검색 결과에 좌표가 없을 때 위키피디아 좌표 조회
export async function fetchWikiCoordinates(title) {
  try {
    const params = new URLSearchParams({
      action: 'query', format: 'json', origin: '*', redirects: '1',
      titles: title, prop: 'coordinates', colimit: '1'
    });
    const res = await fetch('https://ko.wikipedia.org/w/api.php?' + params.toString());
    if (!res.ok) return null;
    const d = await res.json();
    const pages = d && d.query && d.query.pages ? Object.values(d.query.pages) : [];
    const c = pages[0] && pages[0].coordinates && pages[0].coordinates[0];
    return c ? { lat: c.lat, lng: c.lon } : null;
  } catch (e) { return null; }
}

export function hubExists(name) {
  return HUBS.find((h) => h.name === name) || null;
}
