/* Yovia Chat service worker: offline shell + Web Push notifications. */

var VERSION = 'yovia-chat-v48';
var SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/css/yovia.css',
  './assets/js/api.js',
  './assets/js/push.js',
  './assets/js/app.js',
  './assets/img/logo.svg',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(VERSION)
      .then(function (cache) { return cache.addAll(SHELL); })
      .then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (key) { return key !== VERSION; })
        .map(function (key) { return caches.delete(key); }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;
  var url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Never cache the API: it now lives on this origin under /api.
  if (url.pathname === '/api' || url.pathname.indexOf('/api/') === 0) return;

  if (request.mode === 'navigate') {
    // Never answer a page load from the HTTP cache: a normal reload must get the current build.
    event.respondWith(
      fetch(request.url, { cache: 'no-store', credentials: 'same-origin' })
        .catch(function () { return caches.match('./index.html'); })
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(function (hit) {
      var network = fetch(request).then(function (response) {
        if (response && response.ok) {
          var copy = response.clone();
          caches.open(VERSION).then(function (cache) { cache.put(request, copy); }).catch(function () {});
        }
        return response;
      }).catch(function () { return hit || new Response('', { status: 504 }); });
      return hit || network;
    })
  );
});

/* ---------------- push ---------------- */

function openDb() {
  return new Promise(function (resolve, reject) {
    var request = indexedDB.open('yovia-chat', 1);
    request.onupgradeneeded = function () { request.result.createObjectStore('auth'); };
    request.onsuccess = function () { resolve(request.result); };
    request.onerror = function () { reject(request.error); };
  });
}

function readSession() {
  return openDb().then(function (db) {
    return new Promise(function (resolve) {
      try {
        var get = db.transaction('auth', 'readonly').objectStore('auth').get('session');
        get.onsuccess = function () { resolve(get.result || null); };
        get.onerror = function () { resolve(null); };
      } catch (err) { resolve(null); }
    });
  }).catch(function () { return null; });
}

/* The push itself carries no text (see api/src/Push.php), so ask the API who wrote. */
function latestUnread() {
  return readSession().then(function (session) {
    if (!session || !session.base || !session.token) return null;
    return fetch(String(session.base).replace(/\/+$/, '') + '/api/chats', {
      headers: { Authorization: 'Bearer ' + session.token }
    }).then(function (response) {
      return response.ok ? response.json() : null;
    }).then(function (data) {
      var chats = (data && data.chats) || [];
      var hit = null;
      for (var i = 0; i < chats.length; i++) {
        if (Number(chats[i].unread) > 0) { hit = chats[i]; break; }
      }
      if (!hit) return null;
      return {
        conversationId: hit.id,
        title: hit.display_name || hit.title || 'يوفيا شات',
        body: hit.last_body || (hit.last_image_path ? 'صورة' : 'رسالة جديدة')
      };
    }).catch(function () { return null; });
  });
}

self.addEventListener('push', function (event) {
  event.waitUntil((function () {
    var payload = null;
    try { payload = event.data ? event.data.json() : null; } catch (err) { payload = null; }

    var ready = (payload && payload.title)
      ? Promise.resolve({
          title: payload.title,
          body: payload.body || 'رسالة جديدة',
          conversationId: payload.conversationId || null
        })
      : latestUnread().then(function (info) {
          return info || { title: 'يوفيا شات', body: 'عندك رسالة جديدة', conversationId: null };
        });

    return ready.then(function (info) {
      return self.registration.showNotification(info.title, {
        body: info.body,
        icon: './assets/icons/icon-192.png',
        badge: './assets/icons/icon-192.png',
        dir: 'rtl',
        lang: 'ar',
        tag: info.conversationId || 'yovia',
        renotify: true,
        data: { conversationId: info.conversationId }
      });
    });
  })());
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var data = event.notification.data || {};
  var target = self.registration.scope + (data.conversationId ? '#/chat/' + data.conversationId : '#/chats');

  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (all) {
    for (var i = 0; i < all.length; i++) {
      if (all[i].url.indexOf(self.registration.scope) === 0) {
        var client = all[i];
        return client.focus().then(function () {
          return ('navigate' in client) ? client.navigate(target) : null;
        });
      }
    }
    return self.clients.openWindow(target);
  }));
});
