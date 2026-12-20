// 서비스 워커: 앱 껍데기·지역/항목 데이터·최근 가격 조회를 캐시해
// 두 번째 방문부터는 서버가 잠들어 있어도 바로 뜨게 한다.
'use strict';

const VERSION = 'v9-2026-12-20';
const SHELL_CACHE = 'hira-shell-' + VERSION;
const DATA_CACHE = 'hira-data-' + VERSION;
const API_CACHE = 'hira-api-' + VERSION;

const SHELL_FILES = [
  '/',
  '/index.html',
  '/app.js',
  '/style.css',
  '/privacy.html',
  '/about.html',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/data/regions.json',
  '/data/items.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_FILES).catch(() => {})).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((k) => !k.endsWith(VERSION)).map((k) => caches.delete(k))
    )).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 페이지 이동: 네트워크 우선, 실패하면 캐시된 껍데기
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((c) => c.put(req, copy));
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match('/index.html')))
    );
    return;
  }

  // 가격 조회 API: 네트워크 우선, 실패하면 마지막 결과
  if (url.pathname === '/api/prices') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(API_CACHE).then((c) => c.put(req, copy));
          return res;
        })
        .catch(() => caches.match(req).then((hit) => {
          if (!hit) {
            return new Response(JSON.stringify({ error: '오프라인입니다. 저장된 조회 결과가 없습니다.' }), {
              status: 503,
              headers: { 'Content-Type': 'application/json; charset=utf-8' },
            });
          }
          return hit;
        }))
    );
    return;
  }

  // 지역·항목 데이터: 캐시 우선 + 뒤에서 갱신
  if (url.pathname.startsWith('/data/')) {
    event.respondWith(
      caches.open(DATA_CACHE).then((cache) =>
        cache.match(req).then((hit) => {
          const network = fetch(req).then((res) => {
            cache.put(req, res.clone());
            return res;
          }).catch(() => hit);
          return hit || network;
        })
      )
    );
    return;
  }

  // 그 밖의 정적 파일: 캐시를 먼저 주고, 뒤에서 새 판을 받아 둔다 (stale-while-revalidate)
  event.respondWith(
    caches.match(req).then((hit) => {
      const network = fetch(req).then((res) => {
        if (res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((c) => c.put(req, copy));
        }
        return res;
      }).catch(() => hit);
      return hit || network;
    })
  );
});
