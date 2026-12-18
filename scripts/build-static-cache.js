// 인기 지역·항목 정적 가격 JSON 사전 빌드 (3단계 속도 개선)
//   node scripts/build-static-cache.js              전체 목록 확인·갱신 (바뀐 파일만 교체)
//   node scripts/build-static-cache.js --only 11/1032A   특정 조합만
//
// - 대상: 기존 SEO 30개 조합(5개 시도 × 6개 항목) + 서울·경기 고수요 추가 항목 14개 = 44개 조합
// - 원천(심평원) 데이터를 lib/collect.js(1·2단계 로직)로 받아 화면·정렬·요약에 필요한 필드만
//   경량 배열 행으로 public/data/static/{시도코드}/{항목코드}.json 에 저장한다.
// - 반복되는 공통 필드(항목명·시도명·기준일 pubYm·갱신일 updatedAt·요약)는 파일 상단에 한 번만 둔다.
// - 내용이 이전 파일과 같으면 파일을 다시 쓰지 않는다. 조회에 실패하면 기존 파일을 지우지 않고 유지한다.
// - 하나라도 실패하면 종료 코드 1 (GitHub Actions 는 이때 커밋하지 않는다).
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { collectPrices, lightRowToArray, LIGHT_COLUMNS } = require('../lib/collect');

const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.join(PUBLIC_DIR, 'data');
const STATIC_DIR = path.join(DATA_DIR, 'static');
const MANIFEST_FILE = path.join(STATIC_DIR, 'manifest.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 시도 코드 → 이름 (표시용)
const SIDO_LABEL = {
  '11': '서울', '21': '부산', '22': '인천', '23': '대구', '25': '대전', '26': '울산',
  '31': '경기', '32': '강원', '33': '충북', '34': '충남', '35': '전북', '36': '광주·전남',
  '37': '경북', '38': '경남', '39': '제주', '41': '세종',
};

// 기존 SEO 30개 조합 (scripts/build-data.js 의 SEO_REGIONS/SEO_ITEMS 와 동일)
const SEO_REGIONS = ['11', '31', '22', '21', '23'];
const SEO_ITEMS = [
  { code: '1180Z010', slug: 'dental-implant' }, // 치과임플란트(1치당)
  { code: 'MX1220000', slug: 'manual-therapy' }, // 도수치료
  { code: '1032A', slug: 'mri' }, // MRI(기본검사)
  { code: '2Z9610001', slug: 'lasik' }, // 레이저각막절삭성형술(라식)
  { code: 'SZ0840000', slug: 'shockwave' }, // 체외충격파치료
  { code: '1991A', slug: 'hair-transplant' }, // 모발이식술료
];

// 서울·경기 고수요 추가 항목 (자주 찾는 비급여 항목)
const EXTRA_REGIONS = ['11', '31'];
const EXTRA_ITEMS = [
  { code: '1140Z020', slug: 'chuna' }, // 추나요법
  { code: '1025B500', slug: 'abdomen-ultrasound' }, // 복부 초음파
  { code: '1032B', slug: 'mri-special' }, // MRI-특수검사
  { code: '1991B', slug: 'vision-correction', name: '시력교정술료' }, // 라식·라섹 등
  { code: '1991C050', slug: 'hpv-vaccine', name: 'HPV 백신' }, // 사람유두종바이러스 감염증
  { code: '1070Z060', slug: 'prolotherapy' }, // 증식치료
  { code: '1010A', slug: 'inpatient-room' }, // 상급병실료
];

function buildTargets() {
  const targets = [];
  const seen = new Set();
  const add = (sidoCd, item) => {
    const id = sidoCd + '/' + item.code;
    if (seen.has(id)) return;
    seen.add(id);
    targets.push({
      id,
      sidoCd,
      sidoNm: SIDO_LABEL[sidoCd] || sidoCd,
      itemCode: item.code,
      slug: item.slug || item.code,
      nameOverride: item.name || null,
    });
  };
  for (const sidoCd of SEO_REGIONS) for (const item of SEO_ITEMS) add(sidoCd, item);
  for (const sidoCd of EXTRA_REGIONS) for (const item of EXTRA_ITEMS) add(sidoCd, item);
  return targets;
}

function buildItemIndex(items) {
  const byCode = new Map(items.map((i) => [i.c, i]));
  const children = new Map();
  for (const it of items) {
    if (it.p && byCode.has(it.p)) {
      if (!children.has(it.p)) children.set(it.p, []);
      children.get(it.p).push(it.c);
    }
  }
  return { byCode, children };
}

function priceCodesFor(code, index) {
  const kids = index.children.get(code);
  if (!kids || kids.length === 0) return [code];
  const out = [];
  for (const k of kids) out.push(...priceCodesFor(k, index));
  return out;
}

function staticCodesHash(codes) {
  const sorted = [...codes].sort().join(',');
  return crypto.createHash('sha1').update(sorted).digest('hex').slice(0, 16);
}

function requestKey(sidoCd, sgguCd, codes) {
  return sidoCd + '|' + (sgguCd || '') + '|' + staticCodesHash(codes);
}

function kstDateString(d = new Date()) {
  return new Date(d.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return null;
  }
}

function writeFileAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function rowsFingerprint(pubYm, total, rows) {
  const h = crypto.createHash('sha1');
  h.update(String(pubYm || ''));
  h.update('|' + String(total));
  h.update('|' + JSON.stringify(rows));
  return h.digest('hex').slice(0, 24);
}

async function main() {
  const onlyArg = process.argv.find((a) => a.startsWith('--only'));
  let onlyIds = null;
  if (onlyArg) {
    const raw = onlyArg.includes('=') ? onlyArg.split('=')[1] : process.argv[process.argv.indexOf(onlyArg) + 1];
    onlyIds = new Set(String(raw || '').split(',').map((s) => s.trim()).filter(Boolean));
  }

  const itemsFile = path.join(DATA_DIR, 'items.json');
  const itemsData = readJsonSafe(itemsFile);
  if (!itemsData || !Array.isArray(itemsData.items)) {
    console.error('public/data/items.json 이 없습니다. 먼저 node scripts/build-data.js 를 실행하세요.');
    process.exit(1);
  }
  const itemIndex = buildItemIndex(itemsData.items);

  const oldManifest = readJsonSafe(MANIFEST_FILE) || { entries: [] };
  const oldEntries = new Map((oldManifest.entries || []).map((e) => [e.key, e]));

  let targets = buildTargets();
  if (onlyIds) targets = targets.filter((t) => onlyIds.has(t.id));
  if (targets.length === 0) {
    console.error('대상 조합이 없습니다:', onlyIds ? [...onlyIds].join(',') : '(목록 비어 있음)');
    process.exit(1);
  }

  console.log('정적 가격 캐시 빌드:', targets.length, '개 조합 (pageRowCount 2000, 그룹 분할 병렬)');
  const started = Date.now();
  const nextEntries = [];
  const prevKeys = new Set();
  let built = 0;
  let changed = 0;
  let unchanged = 0;
  let failed = 0;
  let failedTargets = [];

  for (const t of targets) {
    const item = itemIndex.byCode.get(t.itemCode);
    if (!item) {
      console.warn('  ! 항목 코드 없음, 건너뜀:', t.itemCode);
      failed++;
      failedTargets.push(t.id + ' (항목 코드 없음)');
      continue;
    }
    const itemName = t.nameOverride || item.n || item.t;
    const codes = priceCodesFor(t.itemCode, itemIndex);
    const fileRel = 'static/' + t.sidoCd + '/' + t.itemCode + '.json';
    const fileAbs = path.join(DATA_DIR, fileRel);
    const key = requestKey(t.sidoCd, '', codes);
    prevKeys.add(key);

    const t0 = Date.now();
    try {
      const data = await collectPrices({
        sidoCd: t.sidoCd,
        sgguCd: '',
        npayCds: codes.join(','),
        sortOrd: 'minPrcUp',
      });
      const rows = data.rows.map(lightRowToArray);
      const fingerprint = rowsFingerprint(data.pubYm, data.total, rows);
      const existing = readJsonSafe(fileAbs);
      const oldById = oldEntries.get(key);
      const unchangedNow = existing && existing.fingerprint === fingerprint && existing.total === data.total;

      let updatedAt;
      if (unchangedNow) {
        // 원천 데이터가 그대로면 파일을 다시 쓰지 않는다 (기존 갱신일 유지).
        updatedAt = existing.updatedAt || (oldById && oldById.updatedAt) || kstDateString();
        unchanged++;
        console.log(
          '  =', t.sidoNm, itemName, '(' + t.id + ')', data.total + '건 · 변경 없음 · ' +
            (data.meta.groups > 1 ? data.meta.groups + '그룹 ' : '') + (Date.now() - t0) + 'ms'
        );
      } else {
        updatedAt = kstDateString();
        const out = {
          v: 1,
          updatedAt,
          builtAt: new Date().toISOString(),
          pubYm: data.pubYm,
          sidoCd: t.sidoCd,
          sidoNm: t.sidoNm,
          sgguCd: '',
          sgguNm: '',
          itemCode: t.itemCode,
          itemName,
          slug: t.slug,
          priceCodeCount: codes.length,
          total: data.total,
          count: rows.length,
          summary: data.summary,
          columns: LIGHT_COLUMNS,
          fingerprint,
          rows,
        };
        writeFileAtomic(fileAbs, JSON.stringify(out));
        changed++;
        built++;
        console.log(
          '  +', t.sidoNm, itemName, '(' + t.id + ')', data.total + '건 · ' +
            (rows.length !== data.total ? '행 ' + rows.length + ' ' : '') +
            (data.meta.groups > 1 ? data.meta.groups + '그룹 ' : '') +
            (Date.now() - t0) + 'ms · ' + (fs.statSync(fileAbs).size / 1024).toFixed(0) + 'KB'
        );
      }

      nextEntries.push({
        key,
        sidoCd: t.sidoCd,
        sidoNm: t.sidoNm,
        sgguCd: '',
        itemCode: t.itemCode,
        itemName,
        slug: t.slug,
        file: fileRel,
        total: data.total,
        count: rows.length,
        pubYm: data.pubYm,
        updatedAt,
      });
    } catch (e) {
      failed++;
      failedTargets.push(t.id + ' (' + String(e.message || e) + ')');
      console.warn('  ! 조회 실패, 기존 파일 유지:', t.sidoNm, itemName, '(' + t.id + ')', String(e.message || e));
      // 실패한 조합은 기존 파일·기존 manifest 항목을 그대로 유지한다 (파일 삭제 금지).
      if (oldById && fs.existsSync(fileAbs)) nextEntries.push(oldById);
    }
    await sleep(200);
  }

  // 일부만 돌렸으면 기존 manifest 의 다른 항목도 유지한다 (지금 목록에 있는 대상만).
  if (onlyIds) {
    const allIds = new Set(buildTargets().map((t) => t.sidoCd + '/' + t.itemCode));
    for (const [key, e] of oldEntries) {
      if (prevKeys.has(key)) continue;
      if (!allIds.has(e.sidoCd + '/' + e.itemCode)) continue;
      if (fs.existsSync(path.join(DATA_DIR, e.file || ''))) nextEntries.push(e);
    }
  }

  nextEntries.sort((a, b) => (a.sidoCd + '/' + a.itemCode).localeCompare(b.sidoCd + '/' + b.itemCode));

  // 목록에서 빠진 옛 정적 파일은 정리한다 (실패한 대상의 파일은 nextEntries 에 남아 있어 지우지 않는다).
  const kept = new Set(nextEntries.map((e) => e.file));
  let removedObsolete = 0;
  for (const dir of fs.existsSync(STATIC_DIR) ? fs.readdirSync(STATIC_DIR) : []) {
    const dirAbs = path.join(STATIC_DIR, dir);
    if (!fs.statSync(dirAbs).isDirectory()) continue;
    for (const f of fs.readdirSync(dirAbs)) {
      if (!f.endsWith('.json')) continue;
      const rel = 'static/' + dir + '/' + f;
      if (!kept.has(rel)) {
        fs.unlinkSync(path.join(dirAbs, f));
        removedObsolete++;
      }
    }
  }
  if (removedObsolete) console.log('  목록에서 빠진 정적 파일 ' + removedObsolete + '개 정리');
  const manifest = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    updatedAt: kstDateString(),
    targetCount: buildTargets().length,
    entryCount: nextEntries.length,
    entries: nextEntries,
  };
  writeFileAtomic(MANIFEST_FILE, JSON.stringify(manifest));

  const files = nextEntries.filter((e) => fs.existsSync(path.join(DATA_DIR, e.file || '')));
  let totalBytes = 0;
  for (const e of files) totalBytes += fs.statSync(path.join(DATA_DIR, e.file)).size;

  console.log('---');
  console.log(
    '완료: 대상 ' + targets.length + ' · 새로 씀 ' + changed + ' · 변경 없음 ' + unchanged +
      ' · 실패 ' + failed + ' · manifest ' + nextEntries.length + '개 · 정적 파일 ' +
      (totalBytes / 1024 / 1024).toFixed(2) + 'MB · ' + ((Date.now() - started) / 1000).toFixed(1) + '초'
  );
  if (failed > 0) {
    console.warn('실패 목록:', failedTargets.join(', '));
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error('빌드 실패:', e && (e.stack || e.message || e));
  process.exit(1);
});
