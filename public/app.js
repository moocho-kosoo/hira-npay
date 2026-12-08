'use strict';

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
  const res = await fetch('/api/sido');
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
  const res = await fetch('/api/sggu?sidoCd=' + encodeURIComponent(sidoCd));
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

function renderTree() {
  const box = $('item-tree');
  box.innerHTML = '';
  if (treeRows.length === 0) {
    box.innerHTML = '<p class="hint">검색 결과가 없습니다. 다른 항목명을 입력해 보세요.</p>';
    return;
  }
  const { children, roots } = buildTree(treeRows);
  const frag = document.createDocumentFragment();

  function renderNode(node, depth, children) {
    const kids = children.get(node.npayCd) || [];
    const isParent = kids.length > 0;
    const div = document.createElement('div');
    div.className = 'tree-node';
    div.style.paddingLeft = depth * 18 + 'px';

    if (isParent) {
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'tree-toggle';
      toggle.textContent = '▸';
      toggle.addEventListener('click', () => {
        const body = div.querySelector('.tree-children');
        const open = body.classList.toggle('open');
        toggle.textContent = open ? '▾' : '▸';
      });
      div.appendChild(toggle);
    } else {
      const spacer = document.createElement('span');
      spacer.className = 'tree-spacer';
      div.appendChild(spacer);
    }

    const label = document.createElement('button');
    label.type = 'button';
    label.className = 'tree-label';
    label.textContent = node.npayKorNm;
    label.title = node.npayCd;
    const codes = leafCodes(node, children);
    if (codes.every((c) => selected.has(c.npayCd))) label.classList.add('selected');
    label.addEventListener('click', () => {
      const nowAll = codes.every((c) => selected.has(c.npayCd));
      if (nowAll) {
        for (const c of codes) selected.delete(c.npayCd);
      } else {
        for (const c of codes) selected.set(c.npayCd, c.npayKorNm);
      }
      renderSelected();
      renderTree();
    });
    div.appendChild(label);

    if (isParent) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = '전체 ' + codes.length + '개';
      div.appendChild(badge);
      const childBox = document.createElement('div');
      childBox.className = 'tree-children';
      for (const k of kids) childBox.appendChild(renderNode(k, depth + 1, children));
      div.appendChild(childBox);
    }
    return div;
  }

  for (const r of roots) frag.appendChild(renderNode(r, 0, children));
  box.appendChild(frag);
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
    const res = await fetch('/api/items?q=' + encodeURIComponent(q));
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
    const res = await fetch('/api/prices?' + params.toString());
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '조회 실패');
    resultRows = data.rows || [];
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
