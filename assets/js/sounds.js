/* Yovia Chat - sounds and vibration.
   The built-in tones are generated in the browser with the Web Audio API, so
   there is no audio file to download and no outside service involved. A tone
   the person adds from their own device is kept on this device in IndexedDB
   and played from there. */

(function () {
  'use strict';

  var KEY = 'yovia-chat:sounds';
  var DB_NAME = 'yovia-chat-sounds';

  var TONES = {
    ring: [
      { id: 'classic', name: 'كلاسيك', pattern: [[660, 0.28], [0, 0.12], [660, 0.28], [0, 0.9]] },
      { id: 'bell', name: 'جرس', pattern: [[880, 0.35], [1320, 0.35], [0, 0.9]] },
      { id: 'pulse', name: 'نبض', pattern: [[520, 0.12], [0, 0.08], [520, 0.12], [0, 0.08], [520, 0.12], [0, 0.7]] },
      { id: 'soft', name: 'هادي', pattern: [[440, 0.5], [554, 0.5], [0, 1.0]] }
    ],
    notify: [
      { id: 'pop', name: 'بوب', pattern: [[880, 0.09], [1174, 0.1]] },
      { id: 'blip', name: 'بليب', pattern: [[1046, 0.07], [0, 0.03], [1318, 0.07]] },
      { id: 'drop', name: 'قطرة', pattern: [[784, 0.08], [659, 0.12]] },
      { id: 'chime', name: 'رنة', pattern: [[659, 0.12], [988, 0.18]] }
    ]
  };

  var DEFAULTS = {
    ring: { tone: 'classic', vibration: true, silent: false, custom: false },
    notify: { tone: 'pop', vibration: true, silent: false, custom: false }
  };

  function readAll() {
    var raw = null;
    try { raw = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { raw = null; }
    var out = {};
    ['ring', 'notify'].forEach(function (kind) {
      var d = DEFAULTS[kind];
      var v = (raw && raw[kind]) || {};
      out[kind] = {
        tone: typeof v.tone === 'string' ? v.tone : d.tone,
        vibration: typeof v.vibration === 'boolean' ? v.vibration : d.vibration,
        silent: typeof v.silent === 'boolean' ? v.silent : d.silent,
        custom: typeof v.custom === 'boolean' ? v.custom : d.custom,
        customName: typeof v.customName === 'string' ? v.customName : ''
      };
    });
    return out;
  }

  function writeAll(all) {
    try { localStorage.setItem(KEY, JSON.stringify(all)); } catch (e) {}
  }

  function get(kind) { return readAll()[kind]; }

  function set(kind, patch) {
    var all = readAll();
    all[kind] = Object.assign({}, all[kind], patch || {});
    writeAll(all);
    return all[kind];
  }

  /* ---------- custom tone storage (this device only) ---------- */

  function openDb() {
    return new Promise(function (resolve, reject) {
      if (!('indexedDB' in window)) { reject(new Error('no indexeddb')); return; }
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () { req.result.createObjectStore('tones'); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function saveCustom(kind, blob, name) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction('tones', 'readwrite');
        tx.objectStore('tones').put({ blob: blob, name: name, at: Date.now() }, kind);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  function loadCustom(kind) {
    return openDb().then(function (db) {
      return new Promise(function (resolve) {
        var tx = db.transaction('tones', 'readonly');
        var req = tx.objectStore('tones').get(kind);
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { resolve(null); };
      });
    }).catch(function () { return null; });
  }

  function dropCustom(kind) {
    return openDb().then(function (db) {
      return new Promise(function (resolve) {
        var tx = db.transaction('tones', 'readwrite');
        tx.objectStore('tones').delete(kind);
        tx.oncomplete = function () { resolve(); };
        tx.onerror = function () { resolve(); };
      });
    }).catch(function () {});
  }

  /* ---------- playing ---------- */

  var ctx = null;
  var ringTimer = null;
  var ringAudio = null;
  var ringObjectUrl = null;

  function audioCtx() {
    if (!ctx) {
      var Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) return null;
      ctx = new Ctor();
    }
    if (ctx.state === 'suspended' && ctx.resume) ctx.resume();
    return ctx;
  }

  function playPattern(pattern, loop) {
    var ac = audioCtx();
    if (!ac) return;
    var at = ac.currentTime + 0.02;
    var total = 0;
    pattern.forEach(function (step) {
      var freq = step[0];
      var dur = step[1];
      if (freq > 0) {
        var osc = ac.createOscillator();
        var gain = ac.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, at);
        gain.gain.exponentialRampToValueAtTime(0.28, at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
        osc.connect(gain).connect(ac.destination);
        osc.start(at);
        osc.stop(at + dur + 0.02);
      }
      at += dur;
      total += dur;
    });
    if (loop) {
      ringTimer = setTimeout(function () { playPattern(pattern, true); }, Math.max(400, total * 1000));
    }
  }

  function toneById(kind, id) {
    var list = TONES[kind] || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function playOnce(kind, id) {
    var tone = toneById(kind, id);
    if (!tone) return;
    stopRing();
    playPattern(tone.pattern, false);
  }

  function playCustomLoop(kind) {
    return loadCustom(kind).then(function (row) {
      if (!row || !row.blob) return false;
      if (ringObjectUrl) { URL.revokeObjectURL(ringObjectUrl); ringObjectUrl = null; }
      ringObjectUrl = URL.createObjectURL(row.blob);
      ringAudio = new Audio(ringObjectUrl);
      ringAudio.loop = true;
      ringAudio.volume = 1;
      ringAudio.play().catch(function () {});
      return true;
    });
  }

  function vibrate(kind) {
    var cfg = get(kind);
    if (!cfg.vibration || cfg.silent) return;
    if (!navigator.vibrate) return;
    try {
      navigator.vibrate(kind === 'ring' ? [600, 400, 600, 400, 600] : [120, 80, 120]);
    } catch (e) {}
  }

  function stopRing() {
    if (ringTimer) { clearTimeout(ringTimer); ringTimer = null; }
    if (ringAudio) {
      try { ringAudio.pause(); } catch (e) {}
      ringAudio = null;
    }
    if (ringObjectUrl) { URL.revokeObjectURL(ringObjectUrl); ringObjectUrl = null; }
  }

  /** Start the ringtone for an incoming or outgoing call. */
  function ring() {
    var cfg = get('ring');
    if (cfg.silent) return;
    stopRing();
    vibrate('ring');
    if (cfg.custom) {
      playCustomLoop('ring').then(function (ok) {
        if (!ok) {
          var tone = toneById('ring', cfg.tone) || TONES.ring[0];
          playPattern(tone.pattern, true);
        }
      });
      return;
    }
    var tone = toneById('ring', cfg.tone) || TONES.ring[0];
    playPattern(tone.pattern, true);
  }

  /** A short tone for a message that arrived while the app is open. */
  function ping() {
    var cfg = get('notify');
    if (cfg.silent) return;
    vibrate('notify');
    if (cfg.custom) {
      loadCustom('notify').then(function (row) {
        if (!row || !row.blob) {
          var tone = toneById('notify', cfg.notify) || TONES.notify[0];
          playPattern(tone.pattern, false);
          return;
        }
        var url = URL.createObjectURL(row.blob);
        var audio = new Audio(url);
        audio.play().catch(function () {}).then(function () {
          setTimeout(function () { URL.revokeObjectURL(url); }, 8000);
        });
      });
      return;
    }
    var tone = toneById('notify', cfg.tone) || TONES.notify[0];
    playPattern(tone.pattern, false);
  }

  function addCustom(kind, file) {
    if (!file) return Promise.reject(new Error('no file'));
    if (!/^audio\//.test(file.type || '')) return Promise.reject(new Error('not audio'));
    if (file.size > 3 * 1024 * 1024) return Promise.reject(new Error('too big'));
    return saveCustom(kind, file, file.name || 'تسجيل').then(function () {
      set(kind, { custom: true, customName: file.name || 'تسجيل' });
    });
  }

  window.YoviaSounds = {
    tones: function (kind) { return (TONES[kind] || []).slice(); },
    get: get,
    all: readAll,
    set: set,
    preview: playOnce,
    previewCustom: function (kind) { return playCustomLoop(kind); },
    custom: loadCustom,
    addCustom: addCustom,
    removeCustom: function (kind) { return dropCustom(kind).then(function () { set(kind, { custom: false, customName: '' }); }); },
    ring: ring,
    stopRing: stopRing,
    ping: ping,
    vibrate: vibrate
  };
})();
