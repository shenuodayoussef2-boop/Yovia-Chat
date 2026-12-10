/* Yovia Chat - API client for the PHP backend (api/ in this repo).
   Nothing here runs unless a server URL is set, so the localStorage demo keeps
   working exactly as before. */

(function () {
  'use strict';

  var BASE_KEY = 'yovia-chat:api-base';
  var TOKEN_KEY = 'yovia-chat:api-token';
  var YOVIA_ID = '00000000-0000-4000-8000-000000000001';

  function read(key) {
    try { return localStorage.getItem(key) || ''; } catch (err) { return ''; }
  }

  function write(key, value) {
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    } catch (err) { /* private mode: the session just won't survive a reload */ }
  }

  function base() {
    var stored = read(BASE_KEY);
    var fallback = (typeof window !== 'undefined' && window.YOVIA_API_URL) || '';
    return String(stored || fallback).replace(/\/+$/, '');
  }

  function setBase(url) {
    write(BASE_KEY, String(url || '').trim().replace(/\/+$/, ''));
  }

  function token() { return read(TOKEN_KEY); }
  function setToken(value) { write(TOKEN_KEY, value || ''); }
  function configured() { return base() !== ''; }

  function request(method, path, body) {
    var headers = {};
    headers['Accept-Language'] = (window.YC_I18N && YC_I18N.lang === 'en') ? 'en' : 'ar';
    var current = token();
    if (current) headers.Authorization = 'Bearer ' + current;

    var init = { method: method, headers: headers };
    if (body instanceof FormData) {
      init.body = body;
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }

    return fetch(base() + path, init).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        if (text) {
          try { data = JSON.parse(text); } catch (err) { data = null; }
        }
        if (!res.ok) {
          var message = (data && data.error && data.error.message) || ('السيرفر رد بـ ' + res.status);
          var error = new Error(message);
          error.status = res.status;
          error.code = (data && data.error && data.error.code) || null;
          // A revoked or expired session: drop it and send the person back to the login screen.
          if (res.status === 401 && error.code === 'unauthorized' && typeof window.YoviaAuthExpired === 'function') {
            try { window.YoviaAuthExpired(); } catch (hookErr) {}
          }
          throw error;
        }
        return data;
      });
    });
  }

  window.YoviaApi = {
    presence: function (conversationId) {
      return request('GET', '/api/presence?conversation_id=' + encodeURIComponent(conversationId));
    },
    YOVIA_ID: YOVIA_ID,
    base: base,
    setBase: setBase,
    token: token,
    setToken: setToken,
    configured: configured,

    register: function (body) { return request('POST', '/api/auth/register', body); },
    login: function (body) { return request('POST', '/api/auth/login', body); },
    setPassword: function (body) { return request('POST', '/api/auth/set-password', body); },
    changePassword: function (body) { return request('POST', '/api/auth/change-password', body); },
    recover: function (body) { return request('POST', '/api/auth/recover', body); },

    deviceSession: function () { return request('POST', '/api/devices/session'); },
    devices: function () { return request('GET', '/api/devices'); },
    revokeDevice: function (id) { return request('DELETE', '/api/devices/' + id); },
    startDeviceLink: function () { return request('POST', '/api/devices/link'); },
    deviceLinkStatus: function (code) { return request('GET', '/api/devices/link/' + encodeURIComponent(code)); },
    approveDeviceLink: function (code) { return request('POST', '/api/devices/link/approve', { code: code }); },
    me: function () { return request('GET', '/api/me'); },
    updateMe: function (body) { return request('PATCH', '/api/me', body); },

    users: function (query) {
      return request('GET', '/api/users?q=' + encodeURIComponent(query || ''));
    },

    chats: function () { return request('GET', '/api/chats'); },
    chat: function (id) { return request('GET', '/api/chats/' + id); },
    openDirect: function (userId) { return request('POST', '/api/chats/direct', { user_id: userId }); },
    createGroup: function (body) { return request('POST', '/api/chats/group', body); },
    groupSettings: function (id, body) { return request('POST', '/api/chats/' + id + '/settings', body); },
    invite: function (id) { return request('GET', '/api/chats/' + id + '/invite'); },
    resetInvite: function (id) { return request('POST', '/api/chats/' + id + '/invite/reset'); },
    leaveChat: function (id) { return request('POST', '/api/chats/' + id + '/leave'); },
    invitePreview: function (code) { return request('GET', '/api/invites/' + code); },
    joinInvite: function (code) { return request('POST', '/api/invites/' + code + '/join'); },
    markRead: function (id) { return request('POST', '/api/chats/' + id + '/read'); },
  rtcConfig: function () { return request('GET', '/api/rtc-config'); },
    deleteMessage: function (id, messageId, scope) {
      return request('DELETE', '/api/chats/' + id + '/messages/' + messageId + (scope === 'all' ? '?scope=all' : ''));
    },
    clearChat: function (id) { return request('POST', '/api/chats/' + id + '/clear'); },

    messages: function (id) { return request('GET', '/api/chats/' + id + '/messages'); },
    messagesBefore: function (id, before, limit) { return request('GET', '/api/chats/' + id + '/messages?before=' + encodeURIComponent(before) + '&limit=' + (limit || 50)); },
    searchChat: function (id, q) { return request('GET', '/api/chats/' + id + '/search?q=' + encodeURIComponent(q)); },
    send: function (id, body) { return request('POST', '/api/chats/' + id + '/messages', body); },
    sendImage: function (id, file, text, replyTo) {
      var form = new FormData();
      form.append('file', file);
      if (text) form.append('body', text);
      if (replyTo) form.append('reply_to_id', replyTo);
      return request('POST', '/api/chats/' + id + '/images', form);
    },

    trash: function () { return request('GET', '/api/trash'); },
    typing: function (id) { return request('POST', '/api/chats/' + id + '/typing', {}); },
    typingPeers: function (id) { return request('GET', '/api/chats/' + id + '/typing'); },
    restoreTrash: function (kind, id) { return request('POST', '/api/trash/restore', { kind: kind, id: id }); },
    deleteChat: function (id) { return request('DELETE', '/api/chats/' + id); },
    deleteAccount: function () { return request('DELETE', '/api/me'); },
    restoreAccount: function (body) { return request('POST', '/api/auth/restore', body); },

    sendFile: function (id, file, text, replyTo) {
      var form = new FormData();
      form.append('file', file);
      if (text) form.append('body', text);
      if (replyTo) form.append('reply_to_id', replyTo);
      return request('POST', '/api/chats/' + id + '/files', form);
    },

    statuses: function () { return request('GET', '/api/statuses'); },
    postStatus: function (body) { return request('POST', '/api/statuses', body); },
    postStatusMedia: function (kind, file, body) {
      var form = new FormData();
      form.append('kind', kind);
      form.append('file', file);
      if (body) form.append('body', body);
      return request('POST', '/api/statuses/media', form);
    },
    deleteStatus: function (id) { return request('DELETE', '/api/statuses/' + id); },
    statusView: function (id) { return request('POST', '/api/statuses/' + id + '/view'); },
    statusViewers: function (id) { return request('GET', '/api/statuses/' + id + '/views'); },
    statusReact: function (id, emoji) { return request('POST', '/api/statuses/' + id + '/react', { emoji: emoji }); },
    stickers: function () { return request('GET', '/api/stickers'); },
    stickerPack: function (name) { return request('POST', '/api/stickers/packs', { name: name }); },
    uploadSticker: function (packId, dataUrl) { return request('POST', '/api/stickers', { pack_id: packId, data_url: dataUrl }); },
    deleteSticker: function (id) { return request('DELETE', '/api/stickers/' + id); },
    statusUnreact: function (id) { return request('DELETE', '/api/statuses/' + id + '/react'); },
    muteChat: function (id, body) { return request('POST', '/api/chats/' + id + '/mute', body || {}); },
    archiveChat: function (id, body) { return request('POST', '/api/chats/' + id + '/archive', body || {}); },
    blocks: function () { return request('GET', '/api/blocks'); },
    blockUser: function (id) { return request('POST', '/api/users/' + id + '/block'); },
    unblockUser: function (id) { return request('DELETE', '/api/users/' + id + '/block'); },
    gifState: function () { return request('GET', '/api/gifs/state'); },
    gifTrending: function () { return request('GET', '/api/gifs/trending'); },
    gifSearch: function (q) { return request('GET', '/api/gifs/search?q=' + encodeURIComponent(q)); },
    sendGif: function (conversationId, gifId) { return request('POST', '/api/chats/' + conversationId + '/gifs', { gif_id: gifId }); },

    calls: function () { return request('GET', '/api/calls'); },
    logCall: function (body) { return request('POST', '/api/calls', body); },

    signal: function (body) { return request('POST', '/api/calls/signal', body); },
    signals: function (since) { return request('GET', '/api/calls/signal?since=' + encodeURIComponent(since || '')); },

    health: function () { return request('GET', '/api/health'); }
  };
})();
