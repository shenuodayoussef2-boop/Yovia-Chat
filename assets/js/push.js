/* Yovia Chat - install + push notifications.
   Registers the service worker always (so the app installs and works offline),
   and only subscribes to push when the app is connected to a server. */

(function () {
  'use strict';

  function b64ToBytes(value) {
    var padded = (value + '='.repeat((4 - value.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/');
    var raw = atob(padded);
    var bytes = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }

  function storeSession(session) {
    if (!('indexedDB' in window)) return Promise.resolve();
    return new Promise(function (resolve) {
      var open = indexedDB.open('yovia-chat', 1);
      open.onupgradeneeded = function () { open.result.createObjectStore('auth'); };
      open.onsuccess = function () {
        try {
          var tx = open.result.transaction('auth', 'readwrite');
          tx.objectStore('auth').put(session, 'session');
          tx.oncomplete = function () { resolve(); };
          tx.onerror = function () { resolve(); };
        } catch (err) { resolve(); }
      };
      open.onerror = function () { resolve(); };
    });
  }

  var hadController = !!(navigator.serviceWorker && navigator.serviceWorker.controller);
  var reloadingForUpdate = false;

  // A new build took over: reload once so the page runs the new files, not the cached ones.
  if (navigator.serviceWorker && navigator.serviceWorker.addEventListener) {
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController) { hadController = true; return; }
      if (reloadingForUpdate) return;
      reloadingForUpdate = true;
      window.location.reload();
    });
  }

  function register() {
    if (!('serviceWorker' in navigator) || location.protocol === 'file:') return Promise.resolve(null);
    return navigator.serviceWorker.register('sw.js').then(function (reg) {
      // Ask for a new sw.js on every load, so a plain reload is enough to pick up a deploy.
      try { reg.update(); } catch (err) {}
      return reg;
    }).catch(function () { return null; });
  }

  function enable(options) {
    var opts = options || {};
    var base = String(opts.base || '').replace(/\/+$/, '');

    if (opts.token) storeSession({ token: opts.token, base: base });
    if (!base || !opts.token) return register();

    return register().then(function (reg) {
      if (!reg || !('PushManager' in window) || !('Notification' in window)) return null;

      var permission = Notification.permission;
      var asked = (permission === 'default' && !opts.quiet)
        ? Notification.requestPermission()
        : Promise.resolve(permission);

      return asked.then(function (state) {
        if (state !== 'granted') return null;
        return fetch(base + '/api/push/key')
          .then(function (res) { return res.ok ? res.json() : null; })
          .then(function (data) {
            if (!data || !data.publicKey) return null;
            return reg.pushManager.getSubscription().then(function (existing) {
              if (existing) return existing;
              return reg.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: b64ToBytes(data.publicKey)
              });
            });
          })
          .then(function (sub) {
            if (!sub) return null;
            var json = sub.toJSON ? sub.toJSON() : { endpoint: sub.endpoint, keys: {} };
            return fetch(base + '/api/push/subscribe', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + opts.token },
              body: JSON.stringify({ endpoint: sub.endpoint, keys: json.keys || {} })
            }).then(function () { return sub; });
          });
      });
    }).catch(function () { return null; });
  }

  function disable(options) {
    var opts = options || {};
    var base = String(opts.base || '').replace(/\/+$/, '');
    if (!('serviceWorker' in navigator)) return Promise.resolve();
    return navigator.serviceWorker.ready.then(function (reg) {
      return reg.pushManager.getSubscription();
    }).then(function (sub) {
      if (!sub) return null;
      var endpoint = sub.endpoint;
      return sub.unsubscribe().then(function () {
        if (!base || !opts.token) return null;
        return fetch(base + '/api/push/subscribe', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + opts.token },
          body: JSON.stringify({ endpoint: endpoint })
        });
      });
    }).catch(function () { return null; });
  }

  window.YoviaPush = { enable: enable, disable: disable, register: register, storeSession: storeSession };

  register();
})();
