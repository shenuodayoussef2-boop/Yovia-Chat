/* Yovia Chat - design prototype routing.
   Three views: chat list (#/chats), one open conversation (#/chat), account (#/account).
   No backend and no mode toggles: every message takes one path. */

(function () {
  'use strict';

  var views = {
    chats: document.getElementById('view-chats'),
    thread: document.getElementById('view-thread'),
    account: document.getElementById('view-account')
  };

  function show(name) {
    Object.keys(views).forEach(function (key) {
      if (!views[key]) return;
      views[key].hidden = key !== name;
    });
    // only the open conversation starts at the newest message; other views start at the top
    if (name === 'thread') {
      var threadEl = views.thread.querySelector('.thread');
      if (threadEl) threadEl.scrollTop = threadEl.scrollHeight;
    }
  }

  function route() {
    var hash = window.location.hash || '#/chats';
    if (hash.indexOf('#/account') === 0) return show('account');
    if (hash === '#/chat' || hash.indexOf('#/chat/') === 0) return show('thread');
    return show('chats');
  }

  window.addEventListener('hashchange', route);
  route();

  // open a conversation from the list
  document.querySelectorAll('[data-open]').forEach(function (row) {
    row.addEventListener('click', function () {
      window.location.hash = '#/chat';
    });
  });

  // back buttons go to the chat list
  document.querySelectorAll('[data-back]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      window.location.hash = '#/chats';
    });
  });

  // composer: send a message into the open thread
  var form = document.getElementById('composer');
  var input = document.getElementById('composer-input');
  var thread = document.getElementById('thread');

  function clock() {
    var d = new Date();
    return d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  if (form && input && thread) {
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var text = input.value.trim();
      if (!text) return;
      var bubble = document.createElement('div');
      bubble.className = 'bubble out';
      bubble.textContent = text;
      var meta = document.createElement('span');
      meta.className = 'meta';
      meta.textContent = clock();
      bubble.appendChild(meta);
      thread.appendChild(bubble);
      input.value = '';
      thread.scrollTop = thread.scrollHeight;
    });
  }
})();
