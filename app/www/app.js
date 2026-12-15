'use strict';

// 앱에서는 공개 서버를 직접 호출한다 (웹에서는 같은 출처)
const API_BASE = window.Capacitor ? 'https://hira-npay.onrender.com' : '';

// 선택한 항목 코드: Map<code, name>
const selected = new Map();
let treeRows = [];
let resultRows = [];
let resultPubYm = null;

const $ = (id) => document.getElementById(id);

function fmtWon(n) {
  if (n == null || n === '') return '-';
  return Number(n).toLocaleString('ko-KR') + '원';
}

function fmtPubYm(pubYm) {
  if (!pubYm || pubYm.length !== 6) return pubYm || '-';
  return pubYm.slice(0, 4) + '년 ' + Number(pubYm.slice(4)) + '월';
}

function naverMapUrl(text) {
  return 'https://map.naver.com/v5/search/' + encodeURIComponent(text);
}

// ---------- 지역 ----------
async function loadSido() {
  const res = await fetch(API_BASE + '/api/sido');
  const data = await res.json();
  const sel = $('sido-select');
  sel.innerHTML = '';
  for (const s of data.list || []) {
    const opt = document.createElement('option');
    opt.value = s.commCd;
    opt.textContent = s.commCdNm;
    sel.appendChild(opt);
  }
  sel.value = '11'; // 서울 기본 선택
  await loadSggu();
}

async function loadSggu() {
  const sidoCd = $('sido-select').value;
  const sel = $('sggu-select');
  sel.innerHTML = '<option value="">전체</option>';
  if (!sidoCd) return;
  const res = await fetch(API_BASE + '/api/sggu?sidoCd=' + encodeURIComponent(sidoCd));
  const data = await res.json();
  for (const s of data.list || []) {
    const opt = document.createElement('option');
    opt.value = s.commCd;
    opt.textContent = s.commCdNm;
    sel.appendChild(opt);
  }
}

// ---------- 항목 트리 ----------
// leafYn 표기가 부정확하므로(자식 있는 1180Z010이 leafYn=Y, 실제 가격 있는
// BC0300QT가 leafYn=N) 자식 존재 여부로만 부모/잎을 판정한다.
function buildTree(rows) {
  const byCode = new Map(rows.map((r) => [r.npayCd, r]));
  const children = new Map();
  for (const r of rows) {
    if (r.hiNpayCd && byCode.has(r.hiNpayCd)) {
      if (!children.has(r.hiNpayCd)) children.set(r.hiNpayCd, []);
      children.get(r.hiNpayCd).push(r);
    }
  }
  const roots = rows.filter((r) => !r.hiNpayCd || !byCode.has(r.hiNpayCd));
  return { children, roots };
}

// 해당 노드 아래 실제 가격 항목 코드(자식이 없는 노드) 전부 수집
function leafCodes(node, children) {
  const kids = children.get(node.npayCd);
  if (!kids || kids.length === 0) return [node];
  return kids.flatMap((k) => leafCodes(k, children));
}

// 검색 결과를 납작한 목록으로 만든다: 그룹 행(전체)과 세부 항목 행이 각각
// 체크박스를 가져서, 폰에서도 세부 항목을 하나씩 직접 고를 수 있다.
function flatItems() {
  const { children, roots } = buildTree(treeRows);
  const list = [];
  function walk(node, category) {
    const kids = children.get(node.npayCd) || [];
    const codes = leafCodes(node, children).map((c) => c.npayCd);
    list.push({
      code: node.npayCd,
      name: node.npayKorNm,
      isGroup: kids.length > 0,
      priceCodes: codes,
      category: category || '',
    });
    for (const k of kids) walk(k, node.npayKorNm);
  }
  for (const r of roots) walk(r, '');
  return list;
}

function renderTree() {
  const box = $('item-tree');
  box.innerHTML = '';
  if (treeRows.length === 0) {
    box.innerHTML = '<p class="hint">검색 결과가 없습니다. 다른 항목명을 입력해 보세요.</p>';
    return;
  }
  const list = flatItems();
  const ul = document.createElement('ul');
  ul.className = 'item-list';
  for (const item of list) {
    const li = document.createElement('li');
    const label = document.createElement('label');
    label.className = 'item-row';
    const checked = item.priceCodes.every((c) => selected.has(c));
    if (checked) label.classList.add('checked');
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.className = 'item-check';
    check.checked = checked;
    check.setAttribute('aria-label', item.name + ' 선택');
    check.addEventListener('change', () => {
      const nowAll = item.priceCodes.every((c) => selected.has(c));
      if (nowAll) {
        for (const c of item.priceCodes) selected.delete(c);
      } else {
        for (const c of item.priceCodes) {
          const leaf = treeRows.find((r) => r.npayCd === c);
          selected.set(c, leaf ? leaf.npayKorNm : c);
        }
      }
      renderSelected();
      renderTree();
    });
    label.appendChild(check);
    const text = document.createElement('span');
    text.className = 'item-text';
    const name = document.createElement('span');
    name.className = 'item-name';
    name.textContent = item.name;
    text.appendChild(name);
    if (item.isGroup) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = '전체';
      name.appendChild(badge);
      const sub = document.createElement('span');
      sub.className = 'item-sub';
      sub.textContent = '세부 항목 ' + item.priceCodes.length + '개를 한 번에 조회합니다';
      text.appendChild(sub);
    } else if (item.category) {
      const sub = document.createElement('span');
      sub.className = 'item-sub';
      sub.textContent = item.category;
      text.appendChild(sub);
    }
    label.appendChild(text);
    li.appendChild(label);
    ul.appendChild(li);
  }
  box.appendChild(ul);
}

function renderSelected() {
  const box = $('selected-items');
  box.innerHTML = '';
  if (selected.size === 0) {
    box.innerHTML = '<p class="hint">선택한 항목이 없습니다. 위 목록에서 항목을 골라주세요.</p>';
    return;
  }
  for (const [code, name] of selected) {
    const chip = document.createElement('span');
    chip.className = 'chip';
    chip.textContent = name + ' ';
    const x = document.createElement('button');
    x.type = 'button';
    x.textContent = '×';
    x.setAttribute('aria-label', name + ' 선택 해제');
    x.addEventListener('click', () => {
      selected.delete(code);
      renderSelected();
      renderTree();
    });
    chip.appendChild(x);
    box.appendChild(chip);
  }
}

async function searchItems() {
  const q = $('item-query').value.trim();
  if (!q) {
    $('item-tree').innerHTML = '<p class="hint">항목명을 입력하세요.</p>';
    return;
  }
  $('item-tree').innerHTML = '<p class="hint">검색 중…</p>';
  try {
    const res = await fetch(API_BASE + '/api/items?q=' + encodeURIComponent(q));
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '검색 실패');
    treeRows = data.list || [];
    renderTree();
  } catch (e) {
    $('item-tree').innerHTML = '<p class="hint">검색에 실패했습니다. ' + escapeHtml(e.message) + '</p>';
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- 가격 조회 ----------
function sortRows(rows, sortOrd) {
  const arr = [...rows];
  const byName = (a, b) => String(a.yadmNm || '').localeCompare(String(b.yadmNm || ''), 'ko');
  switch (sortOrd) {
    case 'minPrcUp': return arr.sort((a, b) => (a.minPrc ?? Infinity) - (b.minPrc ?? Infinity));
    case 'minPrcDown': return arr.sort((a, b) => (b.minPrc ?? -Infinity) - (a.minPrc ?? -Infinity));
    case 'maxPrcUp': return arr.sort((a, b) => (a.maxPrc ?? Infinity) - (b.maxPrc ?? Infinity));
    case 'maxPrcDown': return arr.sort((a, b) => (b.maxPrc ?? -Infinity) - (a.maxPrc ?? -Infinity));
    case 'yadmNmUp': return arr.sort(byName);
    case 'yadmNmDown': return arr.sort((a, b) => byName(b, a));
    default: return arr;
  }
}

function renderResults() {
  const filter = $('hospital-filter').value.trim();
  let rows = sortRows(resultRows, $('sort-select').value);
  if (filter) rows = rows.filter((r) => (r.yadmNm || '').includes(filter));

  const body = $('result-body');
  body.innerHTML = '';
  for (const r of rows) {
    const tr = document.createElement('tr');
    const nameCell = document.createElement('td');
    const nameLink = document.createElement('a');
    nameLink.href = naverMapUrl(r.yadmNm);
    nameLink.target = '_blank';
    nameLink.rel = 'noopener';
    nameLink.textContent = r.yadmNm || '-';
    nameCell.appendChild(nameLink);
    const favBtn = document.createElement('button');
    favBtn.type = 'button';
    favBtn.className = 'fav-btn';
    favBtn.textContent = isFav(r) ? '★' : '☆';
    favBtn.setAttribute('aria-label', (r.yadmNm || '') + ' 즐겨찾기');
    favBtn.addEventListener('click', () => { toggleFav(r); favBtn.textContent = isFav(r) ? '★' : '☆'; });
    nameCell.appendChild(favBtn);
    tr.appendChild(nameCell);

    const clCell = document.createElement('td');
    clCell.textContent = r.clCdNm || '-';
    tr.appendChild(clCell);

    const itemCell = document.createElement('td');
    itemCell.textContent = r.npayCdNm || '-';
    tr.appendChild(itemCell);

    const minCell = document.createElement('td');
    minCell.className = 'num price-min';
    minCell.textContent = fmtWon(r.minPrc);
    tr.appendChild(minCell);

    const maxCell = document.createElement('td');
    maxCell.className = 'num';
    maxCell.textContent = fmtWon(r.maxPrc);
    tr.appendChild(maxCell);

    const addrCell = document.createElement('td');
    const addrLink = document.createElement('a');
    addrLink.href = naverMapUrl(r.addr || r.yadmNm);
    addrLink.target = '_blank';
    addrLink.rel = 'noopener';
    addrLink.textContent = r.addr || '-';
    addrCell.appendChild(addrLink);
    tr.appendChild(addrCell);

    const telCell = document.createElement('td');
    if (r.yadmGdTelnoTxt) {
      const telLink = document.createElement('a');
      telLink.href = 'tel:' + String(r.yadmGdTelnoTxt).replace(/[^0-9]/g, '');
      telLink.textContent = r.yadmGdTelnoTxt;
      telCell.appendChild(telLink);
    } else {
      telCell.textContent = '-';
    }
    tr.appendChild(telCell);

    body.appendChild(tr);
  }
  $('result-empty').classList.toggle('hidden', rows.length > 0);

  const mins = resultRows.map((r) => r.minPrc).filter((v) => v != null);
  const maxs = resultRows.map((r) => r.maxPrc).filter((v) => v != null);
  $('summary').innerHTML =
    '총 <strong>' + resultRows.length.toLocaleString('ko-KR') + '건</strong>' +
    (mins.length ? ' · 최저 <strong>' + fmtWon(Math.min(...mins)) + '</strong>' : '') +
    (maxs.length ? ' · 최고 <strong>' + fmtWon(Math.max(...maxs)) + '</strong>' : '') +
    ' · 공시 기준년월 <strong>' + fmtPubYm(resultPubYm) + '</strong>';
}

async function searchPrices() {
  const status = $('query-status');
  if (selected.size === 0) {
    status.textContent = '먼저 항목을 선택하세요.';
    return;
  }
  const sidoCd = $('sido-select').value;
  if (!sidoCd) {
    status.textContent = '시도를 선택하세요.';
    return;
  }
  const sgguCd = $('sggu-select').value;
  const npayCds = [...selected.keys()].join(',');
  status.textContent = '조회 중…';
  $('price-search-btn').disabled = true;
  try {
    const params = new URLSearchParams({ sidoCd, sgguCd, npayCds, sortOrd: 'minPrcUp' });
    const res = await fetch(API_BASE + '/api/prices?' + params.toString());
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '조회 실패');
    resultRows = data.rows || [];
    saveRecent();
    resultPubYm = data.pubYm;
    $('result-section').classList.remove('hidden');
    renderResults();
    const total = data.total ?? resultRows.length;
    status.textContent = '총 ' + total.toLocaleString('ko-KR') + '건' + (total > 2000 ? ' · 2,000건 초과 시 상위 2,000건만 표시됩니다' : '');
    document.getElementById('result-section').scrollIntoView({ behavior: 'smooth' });
  } catch (e) {
    status.textContent = '조회에 실패했습니다. ' + e.message;
  } finally {
    $('price-search-btn').disabled = false;
  }
}

// ---------- 이벤트 ----------
$('item-search-btn').addEventListener('click', searchItems);
$('item-query').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') searchItems();
});
$('sido-select').addEventListener('change', loadSggu);
$('price-search-btn').addEventListener('click', searchPrices);
$('sort-select').addEventListener('change', renderResults);
$('hospital-filter').addEventListener('input', renderResults);

loadSido().catch(() => {
  $('sido-select').innerHTML = '<option value="">시도 목록을 불러오지 못했습니다</option>';
});
renderSelected();

// ---------- 즐겨찾기 (기기 내 저장) ----------
const FAV_KEY = 'hira-favorites';
const RECENT_KEY = 'hira-recent';

function loadList(key) {
  try { return JSON.parse(localStorage.getItem(key) || '[]'); } catch (e) { return []; }
}
function saveList(key, list) {
  try { localStorage.setItem(key, JSON.stringify(list)); } catch (e) {}
}
function favId(r) { return [r.yadmNm, r.npayCdNm].join('|'); }
function isFav(r) { return loadList(FAV_KEY).some((f) => f.id === favId(r)); }
function toggleFav(r) {
  let list = loadList(FAV_KEY);
  if (list.some((f) => f.id === favId(r))) {
    list = list.filter((f) => f.id !== favId(r));
  } else {
    list.unshift({ id: favId(r), yadmNm: r.yadmNm, npayCdNm: r.npayCdNm, minPrc: r.minPrc, maxPrc: r.maxPrc, addr: r.addr, tel: r.yadmGdTelnoTxt || '', savedAt: Date.now() });
  }
  saveList(FAV_KEY, list.slice(0, 100));
  renderFavs();
}
function renderFavs() {
  const list = loadList(FAV_KEY);
  $('fav-section').classList.toggle('hidden', list.length === 0);
  const box = $('fav-list');
  box.innerHTML = '';
  for (const f of list) {
    const div = document.createElement('div');
    div.className = 'fav-item';
    const text = document.createElement('span');
    text.textContent = f.yadmNm + ' · ' + f.npayCdNm + ' · ' + fmtWon(f.minPrc) + ' ~ ' + fmtWon(f.maxPrc);
    const del = document.createElement('button');
    del.type = 'button';
    del.textContent = '삭제';
    del.addEventListener('click', () => {
      saveList(FAV_KEY, loadList(FAV_KEY).filter((x) => x.id !== f.id));
      renderFavs();
      renderResults();
    });
    div.appendChild(text);
    div.appendChild(del);
    box.appendChild(div);
  }
}

// ---------- 최근 조회 ----------
function saveRecent() {
  const itemNames = [...selected.values()];
  if (itemNames.length === 0) return;
  const sidoSel = $('sido-select');
  const sgguSel = $('sggu-select');
  const entry = {
    items: itemNames.join(', '),
    region: (sidoSel.options[sidoSel.selectedIndex]?.textContent || '') + ' ' + (sgguSel.value ? sgguSel.options[sgguSel.selectedIndex]?.textContent || '' : '전체'),
    at: Date.now(),
  };
  let list = loadList(RECENT_KEY).filter((x) => !(x.items === entry.items && x.region === entry.region));
  list.unshift(entry);
  saveList(RECENT_KEY, list.slice(0, 10));
  renderRecent();
}
function renderRecent() {
  const list = loadList(RECENT_KEY);
  $('recent-section').classList.toggle('hidden', list.length === 0);
  const box = $('recent-list');
  box.innerHTML = '';
  for (const r of list) {
    const div = document.createElement('div');
    div.className = 'fav-item';
    const d = new Date(r.at);
    div.textContent = r.items + ' · ' + r.region + ' · ' + (d.getMonth() + 1) + '/' + d.getDate();
    box.appendChild(div);
  }
}

// ---------- 결과 공유 ----------
$('share-btn').addEventListener('click', async () => {
  const top = sortRows(resultRows, 'minPrcUp').slice(0, 5);
  const lines = top.map((r, i) => (i + 1) + '. ' + r.yadmNm + ' ' + r.npayCdNm + ' ' + fmtWon(r.minPrc) + ' ~ ' + fmtWon(r.maxPrc));
  const text = '비급여 진료비 비교 (공시 기준 ' + fmtPubYm(resultPubYm) + ')\n' + lines.join('\n') + '\n출처: 건강보험심사평가원 비급여 진료비용 공시';
  try {
    if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Share) {
      await window.Capacitor.Plugins.Share.share({ title: '비급여 진료비 비교', text });
    } else if (navigator.share) {
      await navigator.share({ title: '비급여 진료비 비교', text });
    } else {
      await navigator.clipboard.writeText(text);
      $('query-status').textContent = '공유 문구를 복사했습니다.';
    }
  } catch (e) { /* 사용자가 공유 취소 */ }
});

// ---------- 오프라인 안내 ----------
function updateOnline() {
  $('offline-section').classList.toggle('hidden', navigator.onLine);
}
window.addEventListener('online', updateOnline);
window.addEventListener('offline', updateOnline);
updateOnline();
renderFavs();
renderRecent();

// ---------- AdMob (테스트 광고 단위 ID, 실제 ID는 발급 후 교체) ----------
async function initAds() {
  const AdMob = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.AdMob;
  if (!AdMob) return;
  try {
    await AdMob.initialize({ initializeForTesting: true });
    await AdMob.showBanner({
      adId: 'ca-app-pub-3940256099942544/6300978111', // Google 공식 테스트 배너 ID
      adSize: 'ADAPTIVE_BANNER',
      position: 'BOTTOM_CENTER',
      margin: 0,
      isTesting: true,
    });
  } catch (e) { /* 광고 실패해도 앱 동작에 영향 없음 */ }
}
initAds();
