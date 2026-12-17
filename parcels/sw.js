/* الكيانات — service worker: التطبيق يشتغل أوفلاين بعد أول فتحة.
   نسخة الكاش بتتغير مع كل بناء، فالتحديث بيوصل من غير ما تمسح التطبيق. */

var VERSION = '1.2.13-web.3';
var CACHE = 'parcels-' + VERSION;
var TILES = 'parcels-tiles-v1';

var SHELL = [
  './',
  './index.html',
  './native-web.js',
  './manifest.webmanifest',
  './fonts/cairo-400.ttf',
  './fonts/cairo-600.ttf',
  './fonts/cairo-700.ttf',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      return c.addAll(SHELL);
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (k === CACHE || k === TILES) return null;
        if (k.indexOf('parcels-') !== 0) return null;
        return caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

function isTile(url) {
  return /(^|\.)tile\.openstreetmap\.org$/.test(url.hostname);
}

function isSameOrigin(url) {
  return url.origin === self.location.origin;
}

/* الصفحة: من الشبكة الأول عشان التحديثات توصل، ومن الكاش لو مفيش نت */
function networkFirst(req) {
  return fetch(req).then(function (res) {
    if (res && res.ok) {
      var copy = res.clone();
      caches.open(CACHE).then(function (c) { c.put('./index.html', copy); });
    }
    return res;
  }).catch(function () {
    return caches.match('./index.html').then(function (hit) {
      return hit || caches.match('./') || Response.error();
    });
  });
}

/* ملفات التطبيق اللي بتتحمّل لوحدها (السكريبت والـmanifest): من الشبكة الأول
   عشان النسخة الجديدة تبان من أول فتحة، ومن الكاش لو مفيش نت.
   من غير كده ممكن تفتح صفحة جديدة بسكريبت قديم من الكاش. */
function isShellFile(url) {
  return /\/(native-web\.js|sw\.js|manifest\.webmanifest)$/.test(url.pathname);
}

function networkFirstFile(req) {
  return fetch(req).then(function (res) {
    if (res && res.ok) {
      var copy = res.clone();
      caches.open(CACHE).then(function (c) { c.put(req, copy); });
    }
    return res;
  }).catch(function () {
    return caches.match(req).then(function (hit) {
      return hit || Response.error();
    });
  });
}

/* ملفات التطبيق: من الكاش فورًا وبنحدّثها في الخلفية */
function cacheFirst(req) {
  return caches.match(req).then(function (hit) {
    if (hit) {
      fetch(req).then(function (res) {
        if (res && res.ok) caches.open(CACHE).then(function (c) { c.put(req, res.clone()); });
      }).catch(function () {});
      return hit;
    }
    return fetch(req).then(function (res) {
      if (res && res.ok) {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(req, copy); });
      }
      return res;
    });
  });
}

/* بلاطات الخريطة: اللي اتشاف قبل كده بيفضل شغال أوفلاين */
function tilesFirst(req) {
  return caches.open(TILES).then(function (c) {
    return c.match(req).then(function (hit) {
      if (hit) return hit;
      return fetch(req).then(function (res) {
        if (res && (res.ok || res.type === 'opaque')) c.put(req, res.clone());
        return res;
      });
    });
  });
}

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url;
  try { url = new URL(req.url); } catch (err) { return; }

  if (req.mode === 'navigate') {
    e.respondWith(networkFirst(req));
    return;
  }
  if (isTile(url)) {
    e.respondWith(tilesFirst(req));
    return;
  }
  if (isSameOrigin(url) && isShellFile(url)) {
    e.respondWith(networkFirstFile(req));
    return;
  }
  if (isSameOrigin(url)) {
    e.respondWith(cacheFirst(req));
  }
});
