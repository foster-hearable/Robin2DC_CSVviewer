/*
 * Copyright (c) 2026 foster-hearable
 * Licensed under the MIT License. See LICENSE for details.
 */
'use strict';
// アプリ本体(ファイル)を更新したら、index.html の表示バージョンと合わせて CACHE の名前も更新する
const CACHE = 'robin2dc-viewer-v1.1';
const ASSETS = [
  './',
  './index.html',
  './app.js',
  './style.css',
  './manifest.webmanifest',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// キャッシュ優先(オフライン対応)。キャッシュにないものはネットワークから取得する。
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.match(e.request).then(hit => hit || fetch(e.request))
  );
});
