/* Yovia Chat - working prototype.
   Conversations live in localStorage. No backend yet.
   Incoming messages arrive through window.YoviaChat.receive() (for a future backend)
   or from another open tab of this app (BroadcastChannel). */

(function () {
  'use strict';

  var KEY = 'yovia-chat:v1';
  var ASSISTANT_ID = 'yovia';
  var ASSISTANT_NAME = 'يوفيا';
  var DEFAULTS = { lastSeen: true, readReceipts: true, muted: false };

  /* ---------------- state ---------------- */

  function blank() {
    return { conversations: [], statuses: [], calls: [], session: null, profile: { photo: null }, settings: Object.assign({}, DEFAULTS) };
  }

  function load() {
    try {
      var raw = localStorage.getItem(KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.conversations)) {
          return {
            demoConversations: Array.isArray(parsed.demoConversations) ? parsed.demoConversations : [],
            conversations: parsed.conversations,
            statuses: Array.isArray(parsed.statuses) ? parsed.statuses : [],
            calls: Array.isArray(parsed.calls) ? parsed.calls : [],
            session: parsed.session || null,
            profile: Object.assign({ photo: null }, parsed.profile || {}),
            settings: Object.assign({}, DEFAULTS, parsed.settings || {})
          };
        }
      }
    } catch (err) { /* corrupt storage: start clean */ }
    return blank();
  }

  var state = load();

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
      return true;
    } catch (err) {
      toast('مساحة التخزين اتملت، امسح صورة أو محادثة');
      return false;
    }
  }

  function uid() {
    return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function find(id) {
    for (var i = 0; i < state.conversations.length; i++) {
      if (state.conversations[i].id === id) return state.conversations[i];
    }
    return null;
  }

  function findByName(name) {
    for (var i = 0; i < state.conversations.length; i++) {
      if (state.conversations[i].name === name) return state.conversations[i];
    }
    return null;
  }

  function createConversation(name) {
    var conv = {
      id: uid(),
      name: name,
      messages: [],
      unread: 0,
      updatedAt: Date.now()
    };
    state.conversations.push(conv);
    save();
    return conv;
  }

  function openOrCreate(name) {
    var existing = findByName(name);
    return existing || createConversation(name);
  }

  /* ---------------- dom ---------------- */

  var views = {
    chats: document.getElementById('view-chats'),
    thread: document.getElementById('view-thread'),
    status: document.getElementById('view-status'),
    calls: document.getElementById('view-calls'),
    account: document.getElementById('view-account'),
    trash: document.getElementById('view-trash'),
    sounds: document.getElementById('view-sounds'),
    detail: document.getElementById('view-detail'),
    groupnew: document.getElementById('view-groupnew'),
    groupinfo: document.getElementById('view-groupinfo')
  };
  var tabbar = document.getElementById('tabbar');
  var listEl = document.getElementById('chat-list');
  var emptyEl = document.getElementById('empty-state');
  var emptyTitle = document.getElementById('empty-title');
  var emptySub = document.getElementById('empty-sub');
  var emptyCta = document.getElementById('empty-cta');
  var searchEl = document.getElementById('search');
  var threadEl = document.getElementById('thread');
  var threadName = document.getElementById('thread-name');
  var threadStatus = document.getElementById('thread-status');
  var threadAvatar = document.getElementById('thread-avatar');
  var composer = document.getElementById('composer');
  var composerInput = document.getElementById('composer-input');
  var replyBar = document.getElementById('reply-bar');
  var replyBarName = document.getElementById('reply-bar-name');
  var replyBarText = document.getElementById('reply-bar-text');
  var sheet = document.getElementById('sheet');
  var newName = document.getElementById('new-name');
  var toastEl = document.getElementById('toast');
  var detailTitle = document.getElementById('detail-title');
  var detailBody = document.getElementById('detail-body');
  var clockEl = document.getElementById('clock');

  var currentId = null;
  var filter = '';
  var replyTarget = null;

  /* ---------------- helpers ---------------- */

  function pad(n) { return n < 10 ? '0' + n : String(n); }

  function timeOf(ts) {
    var d = new Date(ts);
    return d.getHours() + ':' + pad(d.getMinutes());
  }

  function dayLabel(ts) {
    var d = new Date(ts);
    var today = new Date();
    var startOf = function (x) { return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(); };
    var diff = Math.round((startOf(today) - startOf(d)) / 86400000);
    if (diff === 0) return 'اليوم';
    if (diff === 1) return 'أمس';
    return d.getDate() + '/' + (d.getMonth() + 1) + '/' + d.getFullYear();
  }

  function listTime(ts) {
    var d = new Date(ts);
    var today = new Date();
    var startOf = function (x) { return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime(); };
    var diff = Math.round((startOf(today) - startOf(d)) / 86400000);
    if (diff === 0) return timeOf(ts);
    if (diff === 1) return 'أمس';
    return d.getDate() + '/' + (d.getMonth() + 1);
  }

  function lastMessage(conv) {
    for (var i = conv.messages.length - 1; i >= 0; i--) {
      if (!conv.messages[i].event) return conv.messages[i];
    }
    return null;
  }

  function L(ar, en) { return (window.YC_I18N && YC_I18N.lang === 'en') ? en : ar; }

  function eventText(ev) {
    var name = ev.name || L('عضو', 'A member');
    if (ev.type === 'member_joined') {
      return ev.via === 'invite_link'
        ? L(name + ' دخل عن طريق لينك الدعوة', name + ' joined via the invite link')
        : L(name + ' انضم للجروب', name + ' joined the group');
    }
    return L(name + ' خرج من الجروب', name + ' left the group');
  }

  function preview(conv) {
    var m = lastMessage(conv);
    if (!m) return conv.isGroup ? 'جروب جديد' : 'محادثة جديدة';
    var prefix = m.dir === 'out' ? 'أنت: ' : (conv.isGroup && m.sender ? m.sender + ': ' : '');
    return prefix + (m.sticker ? 'استيكر' : (m.image ? 'صورة' : (m.file ? (m.file.name || 'ملف') : m.text)));
  }

  function threadStatusText(conv) {
    if (conv.isGroup) return membersLabel(conv);
    if (conv.id === ASSISTANT_ID || conv.assistant) return 'متصل دلوقتي';
    if (conv.peer && conv.peer.last_seen_at) return 'آخر ظهور ' + whenLabel(conv.peer.last_seen_at);
    if (conv.peer && conv.peer.read_receipts === false) return 'آخر ظهور مخفي';
    return 'آخر ظهور قريب';
  }

  /* "typing…" under the chat name: we send a heartbeat while there is text in
     the box, and read the other side's heartbeat on the normal poll. */
  var typingSentAt = 0;

  function pollTyping(conv) {
    if (!conv || !conv.server || !YoviaApi.typingPeers) return;
    YoviaApi.typingPeers(conv.id).then(function (res) {
      if (!currentId || currentId !== conv.id) return;
      showTyping(conv, (res && res.typing) || []);
    }).catch(function () {});
  }

  function showTyping(conv, names) {
    if (!threadStatus) return;
    if (!names.length) { threadStatus.textContent = threadStatusText(conv); return; }
    threadStatus.textContent = names.length === 1
      ? names[0] + ' بيكتب…'
      : names.slice(0, 2).join('، ') + ' بيكتبوا…';
  }

  function pingTyping() {
    var conv = currentId ? find(currentId) : null;
    if (!conv || !conv.server || !YoviaApi.typing) return;
    if (Date.now() - typingSentAt < 3000) return;
    typingSentAt = Date.now();
    YoviaApi.typing(conv.id).catch(function () {});
  }

  function membersLabel(conv) {
    var n = (conv.members || []).length;
    return n ? n + ' أعضاء' : 'جروب';
  }

  function groupAvatar(el) {
    el.classList.add('avatar-group');
    el.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><circle cx="9" cy="9" r="3.2"/><path d="M3.5 19c.6-3 2.8-4.6 5.5-4.6s4.9 1.6 5.5 4.6"/><path d="M16 7.2a3 3 0 0 1 0 5.6M17.5 14.7c1.7.6 2.8 2 3.2 4.3"/></svg>';
  }

  function paintAvatar(el, conv) {
    el.innerHTML = '';
    el.classList.remove('avatar-mark', 'avatar-group', 'avatar-photo');
    if (conv.photo) {
      el.classList.add('avatar-photo');
      var photo = document.createElement('img');
      photo.src = conv.photo;
      photo.alt = '';
      el.appendChild(photo);
      return;
    }
    if (conv.isGroup) { groupAvatar(el); return; }
    if (conv.id === ASSISTANT_ID || conv.assistant) {
      el.classList.add('avatar-mark');
      var img = document.createElement('img');
      img.src = 'assets/img/logo.svg';
      img.alt = '';
      el.appendChild(img);
      return;
    }
    el.textContent = (conv.name || '؟').trim().charAt(0);
  }

  function avatarNode(conv, sizeClass) {
    var el = document.createElement('span');
    el.className = 'avatar ' + sizeClass;
    paintAvatar(el, conv);
    return el;
  }

  var toastTimer = null;
  function toast(text) {
    toastEl.textContent = text;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.hidden = true; }, 2200);
  }

  /* ---------------- chat list ---------------- */

  function renderList() {
    var convs = state.conversations.slice().sort(function (a, b) { return b.updatedAt - a.updatedAt; });
    var q = filter.trim();
    if (q) {
      convs = convs.filter(function (c) {
        return c.name.indexOf(q) !== -1 || preview(c).indexOf(q) !== -1;
      });
    }

    var archivedCount = convs.filter(function (c) { return c.archived; }).length;
    convs = convs.filter(function (c) { return state.showArchived ? c.archived : !c.archived; });
    var archivedRow = !q && (archivedCount > 0 || state.showArchived);

    listEl.innerHTML = '';

    if (!convs.length && !archivedRow) {
      listEl.hidden = true;
      emptyEl.hidden = false;
      if (q) {
        emptyTitle.textContent = 'مفيش نتايج';
        emptySub.textContent = 'مفيش محادثة بالاسم ده. تقدر تبدأ واحدة جديدة.';
        emptyCta.textContent = 'ابدأ محادثة جديدة';
      } else {
        emptyTitle.textContent = 'مفيش محادثات لسه';
        emptySub.textContent = 'دوّر على حد باسم المستخدم في الشريط فوق، أو ابدأ محادثة جديدة.';
        emptyCta.textContent = 'دوّر على حد';
      }
      return;
    }

    emptyEl.hidden = true;
    listEl.hidden = false;

    if (archivedRow) {
      var archLi = document.createElement('li');
      archLi.className = 'chat-row archived-row';
      archLi.setAttribute('role', 'button');
      archLi.tabIndex = 0;
      var archIcon = document.createElement('span');
      archIcon.className = 'archived-icon';
      archIcon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 7.5h17v3h-17z"/><path d="M5 10.5V20h14v-9.5"/><path d="M9.8 14h4.4"/></svg>';
      archLi.appendChild(archIcon);
      var archMain = document.createElement('div');
      archMain.className = 'chat-main';
      var archName = document.createElement('div');
      archName.className = 'chat-name';
      archName.textContent = state.showArchived ? 'رجوع للمحادثات' : 'المؤرشفة';
      archMain.appendChild(archName);
      archLi.appendChild(archMain);
      var archEnd = document.createElement('div');
      archEnd.className = 'chat-end';
      var archCount = document.createElement('span');
      archCount.className = 'chat-time';
      archCount.textContent = String(archivedCount);
      archEnd.appendChild(archCount);
      archLi.appendChild(archEnd);
      archLi.addEventListener('click', function () {
        state.showArchived = !state.showArchived;
        renderList();
      });
      listEl.appendChild(archLi);
    }

    convs.forEach(function (conv) {
      var li = document.createElement('li');
      li.className = 'chat-row';
      li.setAttribute('role', 'button');
      li.tabIndex = 0;
      li.appendChild(avatarNode(conv, 'avatar-md'));

      var main = document.createElement('div');
      main.className = 'chat-main';

      var top = document.createElement('div');
      top.className = 'chat-top';
      var name = document.createElement('div');
      name.className = 'chat-name';
      var nameSpan = document.createElement('span');
      nameSpan.textContent = conv.name;
      name.appendChild(nameSpan);
      top.appendChild(name);
      main.appendChild(top);

      var last = document.createElement('div');
      last.className = 'chat-last';
      last.textContent = preview(conv);
      main.appendChild(last);
      li.appendChild(main);

      var end = document.createElement('div');
      end.className = 'chat-end';
      var time = document.createElement('span');
      time.className = 'chat-time';
      time.textContent = listTime(conv.updatedAt);
      end.appendChild(time);
      if (conv.muted) {
        var muteIcon = document.createElement('span');
        muteIcon.className = 'chat-muted';
        muteIcon.setAttribute('aria-label', 'مكتومة');
        muteIcon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5v5h3l4 3.2V6.3L7 9.5z"/><path d="M15.5 9.5 20 15M20 9.5 15.5 15"/></svg>';
        end.appendChild(muteIcon);
      }
      if (conv.unread > 0) {
        var badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = conv.unread > 99 ? '99+' : String(conv.unread);
        end.appendChild(badge);
      }
      li.appendChild(end);

      if (conv.id === currentId) li.classList.add('is-active');

      var go = function () {
        if (li.getAttribute('data-menu-open') === '1') { li.removeAttribute('data-menu-open'); return; }
        window.location.hash = '#/chat/' + conv.id;
      };
      li.addEventListener('click', go);
      var pressTimer = null;
      li.addEventListener('pointerdown', function (event) {
        if (event.button && event.button !== 0) return;
        pressTimer = setTimeout(function () {
          pressTimer = null;
          li.setAttribute('data-menu-open', '1');
          openChatMenu(conv.id);
        }, 480);
      });
      ['pointerup', 'pointerleave', 'pointercancel'].forEach(function (evt) {
        li.addEventListener(evt, function () { if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; } });
      });
      li.addEventListener('contextmenu', function (event) {
        event.preventDefault();
        openChatMenu(conv.id);
      });
      li.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); }
      });

      listEl.appendChild(li);
    });
  }

  /* ---------------- thread ---------------- */

  function renderThread(conv) {
    threadName.textContent = conv.name;
    updateBlockedNote(conv);
    threadStatus.textContent = threadStatusText(conv);
    threadAvatar.className = 'avatar avatar-xs';
    paintAvatar(threadAvatar, conv);

    threadEl.innerHTML = '';

    if (!conv.messages.length) {
      var hint = document.createElement('div');
      hint.className = 'thread-hint';
      hint.textContent = (conv.id === ASSISTANT_ID || conv.assistant)
        ? 'دي أول محادثة بينك وبين يوفيا. اكتب رسالة وابدأ.'
        : 'مفيش رسايل في المحادثة دي لسه.';
      threadEl.appendChild(hint);
      return;
    }

    var lastDay = null;
    conv.messages.forEach(function (m) {
      var label = dayLabel(m.ts);
      if (label !== lastDay) {
        var day = document.createElement('span');
        day.className = 'day';
        day.textContent = label;
        threadEl.appendChild(day);
        lastDay = label;
      }
      if (m.event) {
        var note = document.createElement('span');
        note.className = 'day sys-notice';
        note.setAttribute('data-msg-id', m.id);
        note.setAttribute('data-event', m.event.type);
        note.textContent = eventText(m.event) + ' · ' + timeOf(m.ts);
        threadEl.appendChild(note);
        return;
      }
      var bubble = document.createElement('div');
      bubble.className = 'bubble ' + (m.dir === 'out' ? 'out' : 'in');
      if (m.id) bubble.setAttribute('data-msg-id', m.id);
      if (m.deleted) bubble.classList.add('is-deleted');
      if (conv.isGroup && m.dir === 'in' && m.sender) {
        var who = document.createElement('span');
        who.className = 'bubble-sender';
        who.textContent = m.sender;
        bubble.appendChild(who);
      }
      if (conv.isGroup && m.dir === 'out') {
        var mineLabel = document.createElement('span');
        mineLabel.className = 'bubble-sender bubble-sender-me';
        mineLabel.textContent = 'أنت';
        bubble.appendChild(mineLabel);
      }
      if (m.reply) {
        var quoted = document.createElement('span');
        quoted.className = 'bubble-reply';
        var qname = document.createElement('span');
        qname.className = 'bubble-reply-name';
        qname.textContent = m.reply.sender || 'رسالة';
        var qtext = document.createElement('span');
        qtext.className = 'bubble-reply-text';
        qtext.textContent = m.reply.deleted ? 'رسالة اتمسحت'
          : (m.reply.text || (m.reply.image ? 'صورة' : ''));
        quoted.appendChild(qname);
        quoted.appendChild(qtext);
        bubble.appendChild(quoted);
      }
      if (m.image) {
        var pic = document.createElement('img');
        pic.src = m.image;
        if (m.sticker) {
          pic.className = 'bubble-sticker';
          pic.alt = 'استيكر';
          bubble.classList.add('is-sticker');
        } else {
          bubble.classList.add('has-image');
          pic.className = 'bubble-img';
          pic.alt = 'صورة';
          pic.addEventListener('click', function () { openLightbox(m.image); });
        }
        bubble.appendChild(pic);
      }
      if (m.file) {
        var frow = document.createElement('a');
        frow.className = 'bubble-file';
        frow.href = m.file.url;
        frow.target = '_blank';
        frow.rel = 'noopener';
        frow.setAttribute('download', m.file.name || 'file');
        var ficon = document.createElement('span');
        ficon.className = 'file-icon';
        ficon.textContent = fileBadge(m.file.name);
        var fmeta = document.createElement('span');
        fmeta.className = 'file-meta';
        var fname = document.createElement('span');
        fname.className = 'file-name';
        fname.textContent = m.file.name || 'ملف';
        var fsub = document.createElement('span');
        fsub.className = 'file-sub';
        fsub.textContent = fileSizeText(m.file.size);
        fmeta.appendChild(fname);
        fmeta.appendChild(fsub);
        var fdl = document.createElement('span');
        fdl.className = 'file-dl';
        fdl.textContent = '\u2913';
        frow.appendChild(ficon);
        frow.appendChild(fmeta);
        frow.appendChild(fdl);
        bubble.classList.add('has-file');
        bubble.appendChild(frow);
      }
      if (m.text) bubble.appendChild(document.createTextNode(m.text));
      if (m.deleted && !m.text && !m.image && !m.file) {
        var gone = document.createElement('span');
        gone.className = 'bubble-gone';
        gone.textContent = 'الرسالة دي اتمسحت';
        bubble.appendChild(gone);
      }
      var meta = document.createElement('span');
      meta.className = 'meta';
      meta.appendChild(document.createTextNode(timeOf(m.ts)));
      if (m.dir === 'out') meta.appendChild(tickNode(m));
      bubble.appendChild(meta);
      threadEl.appendChild(bubble);
    });
  }

  function scrollThread() {
    threadEl.scrollTop = threadEl.scrollHeight;
  }

  /* ---------------- messages ---------------- */

  function addMessage(conv, text, dir, sender) {
    conv.messages.push({ id: uid(), text: text, dir: dir, ts: Date.now(), sender: sender || null });
    conv.updatedAt = Date.now();
    if (dir === 'in') conv.unread = (conv.unread || 0) + 1;
    save();
    return conv;
  }

  function send(text) {
    var conv = find(currentId);
    if (!conv || !text) return;

    if (server.on && conv.server) {
      // One send at a time: a double tap on the button, or Enter twice, must not
      // post the same message twice.
      if (conv.sending) return;
      conv.sending = true;
      var replyId = replyTarget ? replyTarget.id : null;
      var replyQuote = replyTarget ? { sender: replyTarget.sender, text: replyTarget.text, image: false, deleted: false } : null;
      addMessage(conv, text, 'out');
      var outgoing = conv.messages[conv.messages.length - 1];
      if (replyQuote) outgoing.reply = replyQuote;
      conv.unread = 0;
      clearReplyTarget();
      renderThread(conv);
      scrollThread();
      renderList();
      var payload = { body: text };
      if (replyId) payload.reply_to_id = replyId;
      YoviaApi.send(conv.id, payload).then(function (res) {
        conv.sending = false;
        var reply = res && res.assistant_message;
        if (reply && reply.body) {
          conv.messages.push({
            id: reply.id || uid(),
            text: reply.body,
            dir: 'in',
            ts: Date.parse(reply.created_at) || Date.now(),
            sender: ASSISTANT_NAME,
            image: reply.image_url || null
          });
          conv.updatedAt = Date.now();
          save();
          if (currentId === conv.id) { renderThread(conv); scrollThread(); }
          renderList();
        }
        return loadMessages(conv, true);
      }).catch(function () {
        conv.sending = false;
        toast('السيرفر مش راضي يستقبل الرسالة، محفوظة عندك بس');
      });
      return;
    }

    addMessage(conv, text, 'out');
    conv.unread = 0;
    renderThread(conv);
    scrollThread();
    renderList();
    if (channel) {
      channel.postMessage({ type: 'incoming', conversationId: conv.id, name: conv.name, text: text });
    }
  }

  /* incoming from another tab, or from window.YoviaChat.receive() later on */
  function receive(payload) {
    if (!payload || !payload.text) return;
    var conv = null;
    if (payload.conversationId) conv = find(payload.conversationId);
    if (!conv && payload.name) conv = findByName(payload.name);
    if (!conv) {
      var name = payload.name || 'محادثة';
      conv = {
        id: payload.conversationId || (name === ASSISTANT_NAME ? ASSISTANT_ID : uid()),
        name: name,
        messages: [],
        unread: 0,
        updatedAt: Date.now()
      };
      state.conversations.push(conv);
    }
    addMessage(conv, payload.text, 'in', payload.sender);
    if (window.location.hash === '#/chat/' + conv.id && !document.hidden) {
      conv.unread = 0;
      renderThread(conv);
      scrollThread();
    }
    renderList();
    if (!state.settings.muted) toast('رسالة جديدة من ' + conv.name);
  }

  var channel = null;
  if ('BroadcastChannel' in window) {
    channel = new BroadcastChannel('yovia-chat');
    channel.onmessage = function (event) {
      if (event.data && event.data.type === 'incoming') receive(event.data);
    };
  }

  /* ---------------- routing ---------------- */

  function isWide() {
    return window.matchMedia('(min-width: 900px)').matches;
  }

  function show(name) {
    var wide = isWide();
    var visible = {};

    if (wide) {
      // two panes: the list stays beside whatever opens on the main side
      if (name === 'thread' || name === 'account' || name === 'detail' || name === 'groupnew' || name === 'groupinfo' || name === 'sounds') {
        visible[name] = true;
        visible.chats = true;
      } else {
        visible[name] = true;
      }
    } else {
      visible[name] = true;
    }

    Object.keys(views).forEach(function (key) {
      views[key].hidden = !visible[key];
    });

    tabbar.hidden = wide ? false : !(name === 'chats' || name === 'status' || name === 'calls');
    document.body.setAttribute('data-view', name);
    paintLang();
    if (window.YC_I18N) YC_I18N.apply(document.body);
    startPush();

    var tabFor = (name === 'thread' || name === 'account' || name === 'detail' || name === 'groupnew' || name === 'groupinfo') ? 'chats' : name;
    Array.prototype.forEach.call(tabbar.querySelectorAll('.tab'), function (tab) {
      tab.classList.toggle('is-active', tab.getAttribute('data-tab') === tabFor);
    });
  }

  function openThread(id) {
    var conv = find(id);
    if (!conv) { window.location.hash = '#/chats'; return; }
    currentId = id;
    conv.unread = 0;
    save();
    show('thread');
    renderThread(conv);
    scrollThread();
    renderList();
    clearReplyTarget();
    if (server.on && conv.server) {
      markRead(conv);
      if (!conv.loaded) loadMessages(conv).catch(function () {});
      if (!conv.members) {
        YoviaApi.chat(conv.id).then(function (res) {
          conv.members = ((res && res.members) || []).map(function (m) { return m.display_name || 'عضو'; });
          if (currentId === conv.id) renderThread(conv);
        }).catch(function () {});
      }
    }
  }

  function langNow() { return (window.YC_I18N && YC_I18N.lang) || 'ar'; }

  function paintLang() {
    var ar = document.getElementById('lang-ar');
    var en = document.getElementById('lang-en');
    if (!ar || !en) return;
    ar.classList.toggle('is-on', langNow() !== 'en');
    en.classList.toggle('is-on', langNow() === 'en');
  }

  var pushStarted = false;

  // Register this device for notifications as soon as there is a session. The
  // permission prompt itself lives in the notifications screen; here we only
  // make sure an already-granted phone actually gets a subscription.
  function startPush() {
    if (pushStarted || !window.YoviaPush) return;
    var tok = '';
    try { tok = localStorage.getItem('yovia-chat:api-token') || ''; } catch (e) {}
    if (!tok) return;
    pushStarted = true;
    try {
      YoviaPush.enable({ base: (window.YOVIA_API_URL || location.origin), token: tok, quiet: true });
    } catch (e) { pushStarted = false; }
  }

  function route() {
    var hash = window.location.hash || '#/chats';
    var match;

    // #/link?code=… : the QR was scanned. If we are signed in, open the approve form filled in.
    var linkMatch = hash.match(/^#\/link\?(?:[^#]*&)?code=([A-Za-z0-9]{4,12})/);
    if (linkMatch) {
      var scannedCode = linkMatch[1].toUpperCase();
      if (state.session && server.on) {
        currentId = null;
        show('detail');
        renderDetail('devices');
        prefillDeviceLink(scannedCode);
        try { history.replaceState(null, '', location.pathname + location.search + '#/detail/devices'); } catch (err) {}
        return;
      }
      showAuth();
      return;
    }

    if ((match = hash.match(/^#\/join\/([0-9a-f]{24})$/))) {
      if (!server.on && window.YoviaApi && YoviaApi.token() && state.session) {
        currentId = null;
        show('groupinfo');
        document.getElementById('groupinfo-title').textContent = L('دعوة جروب', 'Group invite');
        document.getElementById('groupinfo-body').innerHTML = '<div class="detail-note detail-note-top">' + L('بحمّل...', 'Loading...') + '</div>';
        return;
      }
      if (!(state.session && server.on)) {
        try { sessionStorage.setItem('yovia-pending-join', match[1]); } catch (err) {}
        showAuth();
        return;
      }
      currentId = null;
      show('groupinfo');
      renderJoin(match[1]);
      return;
    }

    if ((match = hash.match(/^#\/chat\/([^/]+)$/))) {
      openThread(decodeURIComponent(match[1]));
      return;
    }
    if (hash === '#/group/new') {
      currentId = null;
      show('groupnew');
      renderGroupNew();
      return;
    }
    if ((match = hash.match(/^#\/group\/([^/]+)$/))) {
      currentId = null;
      show('groupinfo');
      renderGroupInfo(decodeURIComponent(match[1]));
      return;
    }
    if ((match = hash.match(/^#\/detail\/([^/]+)$/))) {
      currentId = null;
      show('detail');
      renderDetail(decodeURIComponent(match[1]));
      return;
    }
    currentId = null;
    if (hash === '#/account') show('account');
    else if (hash === '#/trash') { show('trash'); renderTrash(); }
    else if (hash === '#/sounds') { show('sounds'); renderSounds(); }
    else if (hash === '#/status') show('status');
    else if (hash === '#/calls') show('calls');
    else show('chats');
    renderList();
    renderStatus();
    renderCalls();

    renderProfileAvatar();

    var profilePhone = document.getElementById('profile-phone');
    if (profilePhone) {
      profilePhone.textContent = (state.session && state.session.phone) || '';
      var phoneNote = document.getElementById('profile-phone-note');
      if (phoneNote) {
        var hasNumber = !!(state.session && state.session.phone);
        phoneNote.textContent = !hasNumber ? '' : (state.session.phone_verified ? '' : 'الرقم ده مش متوثق');
        phoneNote.hidden = !phoneNote.textContent;
      }
      var profileName = document.getElementById('profile-name');
      if (profileName) {
        profileName.textContent =
          (server.user && server.user.display_name) ||
          (state.session && state.session.display_name) ||
          (state.session && state.session.phone) || '';
      }
      var profileUsername = document.getElementById('profile-username');
      if (profileUsername) {
        var uname = (server.user && server.user.username) || '';
        profileUsername.textContent = uname ? '@' + uname : '';
        profileUsername.hidden = !uname;
      }
    }

    var splashSub = document.querySelector('#desk-splash .splash-sub');
    if (splashSub) {
      splashSub.textContent =
        hash === '#/status' ? 'اختار حالة من القايمة عشان تشوفها، أو انشر واحدة جديدة' :
        hash === '#/calls' ? 'اختار مكالمة من السجل عشان تفتح المحادثة' :
        'اختار محادثة من القايمة، أو ابدأ واحدة جديدة';
    }
  }

  /* ---------------- detail screens ---------------- */

  var DETAILS = {
    account: 'الحساب',
    privacy: 'الخصوصية',
    notifications: 'الإشعارات',
    storage: 'التخزين والبيانات',
    devices: 'الأجهزة المرتبطة',
    ai: 'يوفيا AI',
    plan: 'الخطة والجواهر',
    help: 'المساعدة والدعم',
    logout: 'تسجيل الخروج'
  };

  function rowHtml(title, sub, right) {
    return '<div class="row"><span class="row-txt"><span class="row-title">' + title + '</span>' +
      (sub ? '<span class="row-sub">' + sub + '</span>' : '') + '</span>' +
      '<span class="row-end">' + (right || '') + '</span></div>';
  }

  function switchHtml(key, on) {
    return '<button class="switch" type="button" role="switch" aria-checked="' + (on ? 'true' : 'false') +
      '" data-setting="' + key + '"><span class="sr-only"></span></button>';
  }

  function bytesLabel(n) {
    if (n < 1024) return n + ' بايت';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' كيلو';
    return (n / (1024 * 1024)).toFixed(2) + ' ميجا';
  }

  function storedBytes() {
    try { return (localStorage.getItem(KEY) || '').length; } catch (err) { return 0; }
  }

  /* ---------------- this device's push state ---------------- */

  function b64Bytes(value) {
    var padded = (value + '='.repeat((4 - value.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/');
    var raw = atob(padded);
    var bytes = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }

  function pushApi(path, body) {
    var base = window.YOVIA_API_URL || location.origin;
    var tok = '';
    try { tok = localStorage.getItem('yovia-chat:api-token') || ''; } catch (e) {}
    return fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: body
        ? { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }
        : { Authorization: 'Bearer ' + tok },
      body: body ? JSON.stringify(body) : undefined
    }).then(function (res) {
      if (!res.ok) throw new Error('السيرفر رفض (' + res.status + ')');
      return res.json().catch(function () { return {}; });
    });
  }

  function currentSubscription() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return Promise.resolve(null);
    return navigator.serviceWorker.getRegistration().then(function (reg) {
      if (!reg) return null;
      return reg.pushManager.getSubscription();
    }).catch(function () { return null; });
  }

  function checkPushState() {
    var line = document.getElementById('push-state');
    if (!line) return;
    if (typeof Notification === 'undefined' || !('PushManager' in window)) {
      line.textContent = 'المتصفح ده مش بيدعم إشعارات الويب.';
      return;
    }
    currentSubscription().then(function (sub) {
      if (Notification.permission === 'denied') {
        line.textContent = 'المتصفح رافض الإشعارات للموقع ده. افتح إعدادات الموقع في المتصفح واسمح بالإشعارات، وبعدين اضغط الزرار.';
      } else if (sub) {
        line.textContent = 'الجهاز ده متسجل للإشعارات ✅ وهتوصلك حتى لو التطبيق مقفول.';
      } else if (Notification.permission === 'granted') {
        line.textContent = 'الإشعارات مسموحة من المتصفح، بس الجهاز لسه مش متسجل على السيرفر. اضغط الزرار تحت.';
      } else {
        line.textContent = 'لسه مطلبناش إذن الإشعارات من المتصفح. اضغط الزرار تحت.';
      }
    });
  }

  function enablePushNow() {
    var line = document.getElementById('push-state');
    var say = function (text) { if (line) line.textContent = text; };
    if (typeof Notification === 'undefined' || !('PushManager' in window)) {
      say('المتصفح ده مش بيدعم إشعارات الويب.');
      return Promise.resolve();
    }
    say('بنسأل المتصفح...');
    return Notification.requestPermission().then(function (perm) {
      if (perm !== 'granted') throw new Error('الإذن مش متاح (' + perm + ')');
      return navigator.serviceWorker.register('sw.js');
    }).then(function (reg) {
      return pushApi('/api/push/key').then(function (data) {
        if (!data || !data.publicKey) throw new Error('مفيش مفتاح إشعارات على السيرفر');
        return reg.pushManager.getSubscription().then(function (sub) {
          return sub || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64Bytes(data.publicKey) });
        });
      });
    }).then(function (sub) {
      var json = sub.toJSON ? sub.toJSON() : { endpoint: sub.endpoint, keys: {} };
      return pushApi('/api/push/subscribe', { endpoint: sub.endpoint, keys: json.keys || {} });
    }).then(function () {
      say('الجهاز ده متسجل للإشعارات ✅ وهتوصلك حتى لو التطبيق مقفول.');
    }).catch(function (err) {
      say('مش قادر أسجل الجهاز: ' + ((err && err.message) || 'سبب مش معروف'));
    });
  }

  function pushPanelHtml() {
    return '<div class="snd-section"><div class="snd-title">الإشعارات على الجهاز ده</div>' +
      '<div class="snd-note" id="push-state">بنتأكد من الحالة...</div>' +
      '<div class="snd-add"><button type="button" class="snd-btn" id="push-enable">شغّل الإشعارات على الجهاز ده</button></div>' +
      '</div>';
  }

  function renderDetail(key) {
    detailTitle.textContent = DETAILS[key] || 'تفاصيل';
    var s = state.settings;
    var html = '';

    if (key === 'account') {
      var myPhone = (server.user && server.user.phone) || (state.session && state.session.phone) || '';
      var myUser = (server.user && server.user.username) || (state.session && state.session.username) || '';
      html = '<div class="list-section"><div class="rows">' +
        rowHtml('الاسم', meName()) +
        rowHtml('الرقم', '<span dir="ltr">' + myPhone + '</span>') +
        rowHtml('اسم المستخدم', myUser ? '<span dir="ltr">@' + myUser + '</span>' : 'لسه مفيش') +
        '</div></div>' +
        '<div class="detail-note">اسم المستخدم بيتغير من الزرار اللي فوق.</div>' +
        '<div class="list-section"><div class="rows">' +
        rowHtml('تغيير الباسورد', 'اكتب الباسورد الحالي، وبعدين الجديد مرتين') +
        '</div></div>' +
        '<div class="pw-form">' +
        '<div class="auth-field"><input id="pw-current" type="password" autocomplete="current-password" placeholder="الباسورد الحالي" aria-label="الباسورد الحالي"></div>' +
        '<div class="auth-field"><input id="pw-new" type="password" autocomplete="new-password" placeholder="الباسورد الجديد (8 حروف على الأقل)" aria-label="الباسورد الجديد"></div>' +
        '<div class="auth-field"><input id="pw-new2" type="password" autocomplete="new-password" placeholder="تأكيد الباسورد الجديد" aria-label="تأكيد الباسورد الجديد"></div>' +
        '<div class="auth-err" id="pw-err" hidden></div>' +
        '<button class="btn btn-block" type="button" id="pw-save">غيّر الباسورد</button>' +
        '</div>';

    } else if (key === 'privacy') {
      var onServer = !!(server.on && server.user);
      var rrOn = onServer ? server.user.read_receipts !== false : state.settings.readReceipts;
      var lsOn = onServer ? server.user.last_seen_visible !== false : state.settings.lastSeen;
      html = '<div class="list-section"><div class="rows">' +
        '<div class="row"><span class="row-txt"><span class="row-title">علامة القراءة</span>' +
        '<span class="row-sub">لما تقفلها، مش بنبعت لحد إنك قريت الرسالة</span></span>' +
        '<span class="row-end">' + switchHtml('readReceipts', rrOn) + '</span></div>' +
        '<div class="row"><span class="row-txt"><span class="row-title">آخر ظهور</span>' +
        '<span class="row-sub">لما تقفلها، مش بنسجل آخر ظهور ولا بنوريه لحد</span></span>' +
        '<span class="row-end">' + switchHtml('lastSeen', lsOn) + '</span></div>' +
        '</div></div>' +
        '<div class="detail-note">' + (onServer
          ? 'اللي بيتبعت فعلاً: علامة القراءة بتوصل للطرف التاني لما تقرا، وآخر ظهور بيتشاف في المحادثة. اقفل أي واحد فيهم وهيتوقف على السيرفر، مش على الشاشة بس.'
          : 'سجل دخول الأول، وبعدها الإعدادات دي بتتحفظ على حسابك.') + '</div>';

    } else if (key === 'notifications') {
      html = '<div class="list-section"><div class="rows" id="push-rows">' +
        rowHtml('إشعارات الرسايل', 'بنجهز الحالة…') +
        '</div></div>' +
        '<div class="detail-note" id="push-note" hidden></div>';
      setTimeout(fillPushBox, 0);

    } else if (key === 'storage') {
      html = '<div class="list-section"><div class="rows">' +
        rowHtml('المحادثات', state.conversations.length + ' محادثة') +
        rowHtml('الرسايل', countMessages() + ' رسالة') +
        rowHtml('المساحة المستخدمة', bytesLabel(storedBytes())) +
        '</div></div>' +
        '<div class="detail-note">الأرقام دي محسوبة من اللي محفوظ على الجهاز ده. مسح المحادثات بيمسح نسخة الجهاز بس.</div>' +
        '<div class="list-section"><div class="rows">' +
        '<button class="row danger" type="button" id="clear-all"><span class="row-txt">' +
        '<span class="row-title">امسح كل المحادثات</span>' +
        '<span class="row-sub">مش ممكن ترجع تاني</span></span></button>' +
        '</div></div>';

    } else if (key === 'devices') {
      html = '<div class="list-section"><div class="rows" id="devices-rows">' +
        rowHtml('الأجهزة المرتبطة', 'بنجهز القايمة…') +
        '</div></div>' +
        '<div class="list-section"><div class="rows">' +
        '<button class="row" type="button" id="device-link-open"><span class="row-txt">' +
        '<span class="row-title">ربط جهاز جديد</span>' +
        '<span class="row-sub">اكتب الكود اللي ظاهر على الجهاز التاني</span></span></button>' +
        '</div></div>' +
        '<div class="pw-form" id="device-link-form" hidden>' +
        '<div class="auth-field"><input id="device-link-code" type="text" dir="ltr" maxlength="8" autocomplete="off" spellcheck="false" placeholder="الكود (8 حروف وأرقام)" aria-label="كود ربط الجهاز"></div>' +
        '<div class="auth-err" id="device-link-err" hidden></div>' +
        '<button class="btn btn-block" type="button" id="device-link-approve">اربط الجهاز ده</button>' +
        '</div>' +
        '<div class="detail-note">كل جهاز مربوط بياخد جلسة لوحده. لو قفلته من هنا، أول طلب منه بيترفض على طول.</div>';
      setTimeout(loadDevices, 0);

    } else if (key === 'ai') {
      html = '<div class="list-section"><div class="rows">' +
        '<a class="row" href="https://yovia-ai-one-cyan.vercel.app" target="_blank" rel="noopener">' +
        '<span class="row-ico row-ico-gold"><img src="assets/img/logo.svg" alt=""></span>' +
        '<span class="row-txt"><span class="row-title">افتح يوفيا AI</span>' +
        '<span class="row-sub">المساعد الكامل في تاب جديد</span></span>' +
        '<span class="row-end"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-8 8"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/></svg></span>' +
        '</a></div></div>' +
        '<div class="detail-note">جوه يوفيا شات، المحادثة مع يوفيا بتفتح من زرار المحادثة الجديدة.</div>';

    } else if (key === 'plan') {
      html = '<div class="list-section"><div class="rows">' +
        rowHtml('خطتك الحالية', 'كل اللي شغال في التطبيق متاح مجانًا', '<span class="pill">FREE</span>') +
        rowHtml('الجواهر', 'لسه مش موجودة في النسخة دي') +
        '</div></div>' +
        '<div class="detail-note">مفيش خطط مدفوعة ولا جواهر في يوفيا شات دلوقتي، فمفيش حاجة بتتخصم منك.</div>';

    } else if (key === 'help') {
      html = '<div class="detail-note detail-note-top">لو حصلت مشكلة في يوفيا شات، اكتبها هنا وهتتحول لتذكرة لما الدعم يتوصل.</div>' +
        '<div class="list-section"><div class="rows">' +
        '<button class="row" type="button" data-toast="الدعم لسه مش متوصل"><span class="row-txt">' +
        '<span class="row-title">كلّم الدعم</span><span class="row-sub">قريب</span></span></button>' +
        '</div></div>';

    } else if (key === 'logout') {
      html = '<div class="detail-note detail-note-top">تسجيل الخروج بيمسح الجلسة والمحادثات المحفوظة على الجهاز ده.</div>' +
        '<div class="list-section"><div class="rows">' +
        '<button class="row danger" type="button" id="do-logout"><span class="row-txt">' +
        '<span class="row-title">امسح البيانات واخرج</span></span></button>' +
        '</div></div>';
    }

    if (key === 'notifications') html = pushPanelHtml() + html;
    detailBody.innerHTML = html;
    if (key === 'notifications') {
      checkPushState();
      var pushBtn = document.getElementById('push-enable');
      if (pushBtn) pushBtn.addEventListener('click', function () { enablePushNow(); });
    }
  }

  function countMessages() {
    return state.conversations.reduce(function (total, c) { return total + c.messages.length; }, 0);
  }

  /** Called when the server refuses our session (a device was revoked, or the token expired). */
  window.YoviaAuthExpired = function () {
    if (!state.session) return;
    if (window.YoviaApi) YoviaApi.setToken('');
    server.on = false;
    server.user = null;
    if (server.timer) clearInterval(server.timer);
    if (callPollTimer) { clearInterval(callPollTimer); callPollTimer = null; }
    state = blank();
    save();
    renderList();
    renderStatus();
    showAuth();
    window.location.hash = '#/chats';
    toast('الجلسة دي اتقفلت، سجل دخول تاني');
  };

  /* ---------------- linked devices ---------------- */

  function whenLabel(iso) {
    var ts = Date.parse(iso);
    if (!ts) return '';
    var diff = Date.now() - ts;
    if (diff < 60000) return 'دلوقتي';
    if (diff < 3600000) return 'منذ ' + Math.round(diff / 60000) + ' دقيقة';
    if (diff < 86400000) return 'منذ ' + Math.round(diff / 3600000) + ' ساعة';
    var d = new Date(ts);
    return d.getDate() + '/' + (d.getMonth() + 1) + '/' + d.getFullYear();
  }

  /** Gives this browser a device session if its token predates sessions. */
  function ensureDeviceSession() {
    if (!window.YoviaApi || !YoviaApi.token()) return Promise.resolve();
    return YoviaApi.deviceSession().then(function (res) {
      if (res && res.token) YoviaApi.setToken(res.token);
    }).catch(function () {});
  }

  function loadDevices() {
    var rows = document.getElementById('devices-rows');
    if (!rows) return;
    if (!server.on || !window.YoviaApi || !YoviaApi.token()) {
      rows.innerHTML = rowHtml('الأجهزة المرتبطة', 'محتاج تكون متوصل بالحساب');
      return;
    }
    YoviaApi.devices().then(function (res) {
      var list = (res && res.devices) || [];
      if (!list.length) {
        rows.innerHTML = rowHtml('الأجهزة المرتبطة', 'مفيش أجهزة مسجلة');
        return;
      }
      rows.innerHTML = list.map(function (d) {
        var sub = 'اتربط ' + whenLabel(d.created_at) + ' · آخر نشاط ' + whenLabel(d.last_seen_at);
        var right = d.current
          ? '<span class="pill">الجهاز ده</span>'
          : '<button class="link" type="button" data-revoke="' + d.id + '">اقفل</button>';
        return rowHtml(d.label || 'جهاز', sub, right);
      }).join('');
    }).catch(function () {
      rows.innerHTML = rowHtml('الأجهزة المرتبطة', 'مش قادر أجيب القايمة دلوقتي');
    });
  }

  function revokeDevice(id) {
    if (!window.YoviaApi) return;
    YoviaApi.revokeDevice(id).then(function (res) {
      if (res && res.current) {
        toast('قفلنا الجهاز ده، هتخرج دلوقتي');
        YoviaApi.setToken('');
        server.on = false;
        server.user = null;
        if (server.timer) clearInterval(server.timer);
        state = blank();
        save();
        renderList();
        showAuth();
        window.location.hash = '#/chats';
        return;
      }
      toast('الجهاز اتقفل');
      loadDevices();
    }).catch(function (e) {
      toast((e && e.message) ? e.message : 'مش قادر أقفل الجهاز ده');
    });
  }

  function approveDeviceLink() {
    var input = document.getElementById('device-link-code');
    var err = document.getElementById('device-link-err');
    var btn = document.getElementById('device-link-approve');
    if (!input || !err || !btn || !window.YoviaApi) return;

    var code = (input.value || '').trim().toUpperCase();
    if (code.length < 6) {
      err.textContent = 'اكتب الكود كامل';
      err.hidden = false;
      input.focus();
      return;
    }
    err.hidden = true;
    btn.disabled = true;
    YoviaApi.approveDeviceLink(code).then(function () {
      input.value = '';
      toast('الجهاز اتربط');
      loadDevices();
    }).catch(function (e) {
      err.textContent = (e && e.message) ? e.message : 'مش قادر أربط الجهاز ده';
      err.hidden = false;
    }).then(function () { btn.disabled = false; });
  }

  /** Draws the linking QR locally on a canvas: no external service. */
  function drawLinkQr(text) {
    var canvas = document.getElementById('auth-link-qr');
    if (!canvas) return;
    if (typeof qrcode !== 'function') { canvas.hidden = true; return; }
    try {
      var qr = qrcode(0, 'L');
      qr.addData(text);
      qr.make();
      var count = qr.getModuleCount();
      var size = canvas.width;
      var cell = Math.max(1, Math.floor((size - 24) / count));
      var offset = Math.round((size - cell * count) / 2);
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = '#0d0e12';
      for (var r = 0; r < count; r++) {
        for (var c = 0; c < count; c++) {
          if (qr.isDark(r, c)) ctx.fillRect(offset + c * cell, offset + r * cell, cell, cell);
        }
      }
      canvas.hidden = false;
    } catch (err) {
      canvas.hidden = true;
    }
  }

  /** Fills the approve form after a QR deep link opened the app. */
  function prefillDeviceLink(code) {
    var form = document.getElementById('device-link-form');
    var input = document.getElementById('device-link-code');
    var err = document.getElementById('device-link-err');
    if (!form || !input) return;
    form.hidden = false;
    input.value = code;
    if (err) err.hidden = true;
    setTimeout(function () {
      try { form.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) {}
      var btn = document.getElementById('device-link-approve');
      if (btn) btn.focus();
    }, 150);
  }

  function stopLinkPoll() {
    if (authLinkTimer) {
      clearInterval(authLinkTimer);
      authLinkTimer = null;
    }
  }

  /** This browser has no account yet: show a code and wait for the phone to approve it. */
  function startDeviceLink() {
    if (!window.YoviaApi) return;
    authErr.hidden = true;
    if (authLinkErr) authLinkErr.hidden = true;

    YoviaApi.startDeviceLink().then(function (res) {
      if (!res || !res.code) throw new Error('مش قادر أعمل كود دلوقتي');
      authPhoneStep.hidden = true;
      authRegisterStep.hidden = true;
      if (authSetStep) authSetStep.hidden = true;
      authLinkStep.hidden = false;
      authLinkCode.textContent = res.code;
      var linkUrl = new URL('#/link?code=' + res.code, location.href).href;
      drawLinkQr(linkUrl);
      stopLinkPoll();

      var deadline = Date.now() + ((Number(res.expires_in) || 120) * 1000);
      authLinkTimer = setInterval(function () {
        if (Date.now() > deadline) {
          stopLinkPoll();
          authLinkErr.textContent = 'الكود انتهت صلاحيته، اضغط رجوع واعمل كود جديد';
          authLinkErr.hidden = false;
          return;
        }
        YoviaApi.deviceLinkStatus(res.code).then(function (st) {
          if (!st) return;
          if (st.status === 'approved' && st.token) {
            stopLinkPoll();
            YoviaApi.setToken(st.token);
            authLinkStep.hidden = true;
            auth.hidden = true;
            server.on = true;
            return YoviaApi.me().then(function (me) {
              server.user = me.user;
              state.session = {
                phone: (me.user && me.user.phone) || '',
                display_name: (me.user && me.user.display_name) || '',
                username: (me.user && me.user.username) || '',
                id: (me.user && me.user.id) || '',
                at: Date.now(),
                server: true
              };
              save();
              return hydrate();
            }).then(function () {
              startServerPoll();
              startCallPolling();
              route();
              toast('الجهاز اتربط');
            });
          }
          if (st.status === 'expired' || st.status === 'used') {
            stopLinkPoll();
            authLinkErr.textContent = st.status === 'used'
              ? 'الكود ده اتستخدم خلاص'
              : 'الكود انتهت صلاحيته، اضغط رجوع واعمل كود جديد';
            authLinkErr.hidden = false;
          }
        }).catch(function () {});
      }, 2500);
    }).catch(function (e) {
      authFail((e && e.message) ? e.message : 'مش قادر أبدأ الربط دلوقتي');
    });
  }

  /* ---------------- password change ---------------- */

  function changePasswordForm() {
    var cur = document.getElementById('pw-current');
    var next = document.getElementById('pw-new');
    var again = document.getElementById('pw-new2');
    var err = document.getElementById('pw-err');
    var btn = document.getElementById('pw-save');
    if (!cur || !next || !again || !err || !btn) return;

    var fail = function (msg) {
      err.textContent = msg;
      err.hidden = false;
    };
    err.hidden = true;

    if (!server.on || !window.YoviaApi || !YoviaApi.token()) { fail('محتاج تكون متوصل بالحساب الأول'); return; }
    if (!cur.value) { fail('اكتب الباسورد الحالي'); cur.focus(); return; }
    if (next.value.length < 8) { fail('الباسورد الجديد لازم 8 حروف على الأقل'); next.focus(); return; }
    if (next.value !== again.value) { fail('الباسورد الجديد والتأكيد مش زي بعض'); again.focus(); return; }

    btn.disabled = true;
    YoviaApi.changePassword({ current_password: cur.value, new_password: next.value }).then(function () {
      cur.value = '';
      next.value = '';
      again.value = '';
      toast('الباسورد اتغير');
    }).catch(function (e) {
      fail((e && e.message) ? e.message : 'مش قادر أغيّر الباسورد دلوقتي');
    }).then(function () { btn.disabled = false; });
  }

  /* ---------------- push notifications ---------------- */

  function pushSupported() {
    return !!(window.navigator && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window);
  }

  function isIosBrowser() {
    return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function isStandalone() {
    return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  }

  function fillPushBox() {
    var rows = document.getElementById('push-rows');
    if (!rows) return;
    var note = document.getElementById('push-note');

    var head = function (title, sub) {
      return '<div class="row"><span class="row-txt"><span class="row-title">' + title +
        '</span><span class="row-sub">' + sub + '</span></span></div>';
    };
    var action = function (title, sub, kind, label) {
      return '<div class="row"><span class="row-txt"><span class="row-title">' + title +
        '</span><span class="row-sub">' + sub + '</span></span>' +
        '<span class="row-end"><button class="link" type="button" data-push="' + kind + '">' + label + '</button></span></div>';
    };

    if (!pushSupported()) {
      rows.innerHTML = head('إشعارات الرسايل', 'المتصفح ده مش بيدعم إشعارات الويب');
      if (note) {
        note.textContent = (isIosBrowser() && !isStandalone())
          ? 'على الآيفون الإشعارات بتشتغل بعد ما تضيف يوفيا شات للشاشة الرئيسية.'
          : '';
        note.hidden = !note.textContent;
      }
      return;
    }

    var permission = Notification.permission;

    navigator.serviceWorker.ready.then(function (reg) {
      return reg.pushManager.getSubscription();
    }).then(function (sub) {
      var permLabel = permission === 'granted' ? 'مسموح'
        : (permission === 'denied' ? 'مرفوض من إعدادات المتصفح' : 'لسه مسألناش');
      var html = head('إشعارات الرسايل', sub ? 'متوصل على الجهاز ده' : 'مش متوصل')
        + head('إذن المتصفح', permLabel);

      if (sub) {
        html += action('إشعار تجربة', 'هيوصلك إشعار على الجهاز ده دلوقتي', 'test', 'ابعت');
        html += action('اقفل الإشعارات', 'مش هيوصلك تنبيه على الجهاز ده', 'off', 'اقفل');
      } else if (permission !== 'denied') {
        html += action('شغّل الإشعارات', 'تنبيه لما رسالة توصلك وانت مش فاتح التطبيق', 'on', 'شغّل');
      }
      rows.innerHTML = html;

      var text = '';
      if (permission === 'denied') {
        text = 'الإشعارات مقفولة من إعدادات المتصفح. افتحها من إعدادات الموقع وبعدين ارجع هنا.';
      } else if (!sub && isIosBrowser() && !isStandalone()) {
        text = 'على الآيفون لازم تضيف يوفيا شات للشاشة الرئيسية الأول، وبعدها تشغّل الإشعارات من هنا.';
      }
      if (note) { note.textContent = text; note.hidden = !text; }
    }).catch(function () {
      rows.innerHTML = head('إشعارات الرسايل', 'مش قادر أقرأ حالة الإشعارات دلوقتي');
    });
  }

  function handlePushAction(kind) {
    var api = window.YoviaApi;
    var opts = { base: api ? api.base() : '', token: api ? api.token() : '' };
    if (!window.YoviaPush) { toast('الإشعارات مش متاحة هنا'); return; }

    if (kind === 'on') {
      window.YoviaPush.enable(opts).then(function (sub) {
        toast(sub ? 'الإشعارات اتشغلت' : 'الإشعارات مش متاحة دلوقتي');
        fillPushBox();
      });
      return;
    }
    if (kind === 'off') {
      window.YoviaPush.disable(opts).then(function () {
        toast('الإشعارات اتقفلت');
        fillPushBox();
      });
      return;
    }
    if (kind === 'test') {
      if (!opts.base || !opts.token) { toast('محتاج تكون متوصل بالحساب'); return; }
      fetch(String(opts.base).replace(/\/+$/, '') + '/api/push/test', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + opts.token }
      }).then(function (res) { return res.ok ? res.json() : null; }).then(function (data) {
        toast(data && Number(data.sent) > 0 ? 'بعتنا إشعار تجربة' : 'مفيش اشتراك متوصل على السيرفر');
        fillPushBox();
      }).catch(function () { toast('مش قادر أبعت الإشعار دلوقتي'); });
    }
  }

  /* ---------------- statuses from the server ---------------- */

  function loadStatuses() {
    if (!server.on || !window.YoviaApi || !YoviaApi.token()) return Promise.resolve();
    return YoviaApi.statuses().then(function (res) {
      var rows = (res && res.statuses) || [];
      var myId = (server.user && server.user.id) || '';
      state.statuses = rows.map(function (row) {
        return {
          id: row.id,
          name: row.display_name || 'حد',
          text: row.body || '',
          bg: row.bg || 'gold',
          ts: Date.parse(row.created_at) || Date.now(),
          mine: row.user_id === myId,
          viewCount: row.view_count === null || row.view_count === undefined ? 0 : Number(row.view_count),
          reaction: row.my_reaction || '',
          image: row.image_url || null,
          video: row.video_url || null,
          duration: row.duration_ms || null
        };
      });
      save();
      renderStatus();
    }).catch(function () {});
  }

  /* ---------------- events ---------------- */

  document.addEventListener('click', function (event) {
    var toastTarget = event.target.closest('[data-toast]');
    if (toastTarget) { toast(toastTarget.getAttribute('data-toast')); return; }

    var back = event.target.closest('[data-back]');
    if (back) {
      if (window.history.length > 1) window.history.back();
      else window.location.hash = '#/chats';
      return;
    }

    var setting = event.target.closest('[data-setting]');
    if (setting) {
      var key = setting.getAttribute('data-setting');
      var next = !state.settings[key];
      state.settings[key] = next;
      setting.setAttribute('aria-checked', next ? 'true' : 'false');
      save();
      if (server.on && server.user) {
        var privacy = key === 'readReceipts' ? { read_receipts: next }
          : (key === 'lastSeen' ? { last_seen_visible: next } : null);
        if (privacy) {
          YoviaApi.updateMe(privacy).then(function (res) {
            server.user = (res && res.user) || server.user;
            save();
            toast('اتحفظ على حسابك');
          }).catch(function (err) {
            toast((err && err.message) || 'مش قادر أحفظ الإعداد');
          });
        }
      }
      return;
    }

    if (event.target.closest('#auth-link-start')) { startDeviceLink(); return; }
    if (event.target.closest('#auth-link-back')) { showAuth(); return; }

    var revokeBtn = event.target.closest('[data-revoke]');
    if (revokeBtn) { revokeDevice(revokeBtn.getAttribute('data-revoke')); return; }

    if (event.target.closest('#device-link-open')) {
      var linkForm = document.getElementById('device-link-form');
      if (linkForm) {
        linkForm.hidden = false;
        var linkInput = document.getElementById('device-link-code');
        if (linkInput) linkInput.focus();
      }
      return;
    }
    if (event.target.closest('#device-link-approve')) { approveDeviceLink(); return; }

    if (event.target.closest('#pw-save')) { changePasswordForm(); return; }

    var pushButton = event.target.closest('[data-push]');
    if (pushButton) { handlePushAction(pushButton.getAttribute('data-push')); return; }

    if (event.target.closest('#clear-all')) {
      state.conversations = [];
      save();
      toast('اتمسحت كل المحادثات');
      window.location.hash = '#/chats';
      renderList();
      return;
    }

    if (event.target.closest('#do-logout')) {
      if (window.YoviaApi) YoviaApi.setToken('');
      server.on = false;
      server.user = null;
      if (server.timer) clearInterval(server.timer);
      state = blank();
      save();
      toast('تم المسح');
      window.location.hash = '#/chats';
      renderList();
      showAuth();
      return;
    }
  });

  document.getElementById('new-chat').addEventListener('click', openSheet);
  emptyCta.addEventListener('click', function () {
    if (server.on && !filter.trim()) {
      searchEl.focus();
      return;
    }
    if (filter.trim()) {
      var conv = openOrCreate(filter.trim());
      searchEl.value = '';
      filter = '';
      window.location.hash = '#/chat/' + conv.id;
    } else {
      openSheet();
    }
  });
  document.getElementById('chats-more').addEventListener('click', function () {
    window.location.hash = '#/account';
  });
  function openChatMenu(convId) {
    var conv = find(convId);
    if (!conv || !chatMenu) return;
    chatMenuTargetId = conv.id;
    var muted = !!conv.muted;
    ['chat-mute-8h', 'chat-mute-1w', 'chat-mute-always'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) { el.hidden = muted; }
    });
    var unmuteRow = document.getElementById('chat-unmute');
    if (unmuteRow) { unmuteRow.hidden = !muted; }
    var archived = !!conv.archived;
    var archiveRow = document.getElementById('chat-archive');
    if (archiveRow) { archiveRow.hidden = archived; }
    var unarchiveRow = document.getElementById('chat-unarchive');
    if (unarchiveRow) { unarchiveRow.hidden = !archived; }
    var blocked = !!(conv.otherId && state.blocked && state.blocked.indexOf(conv.otherId) !== -1);
    var blockRow = document.getElementById('chat-block');
    if (blockRow) { blockRow.hidden = blocked; }
    var unblockRow = document.getElementById('chat-unblock');
    if (unblockRow) { unblockRow.hidden = !blocked; }
    chatMenu.hidden = false;
  }

  function openSheet() {
    sheet.hidden = false;
    newName.value = '';
    setTimeout(function () { newName.focus(); }, 60);
  }
  function closeSheet() { sheet.hidden = true; }

  document.getElementById('sheet-close').addEventListener('click', closeSheet);
  sheet.addEventListener('click', function (event) { if (event.target === sheet) closeSheet(); });

  document.getElementById('chat-yovia').addEventListener('click', function () {
    var conv = find(ASSISTANT_ID) || (function () {
      var c = { id: ASSISTANT_ID, name: ASSISTANT_NAME, messages: [], unread: 0, updatedAt: Date.now() };
      state.conversations.push(c);
      save();
      return c;
    })();
    closeSheet();
    window.location.hash = '#/chat/' + conv.id;
  });

  function createFromInput() {
    var name = newName.value.trim();
    if (!name) { newName.focus(); return; }
    if (server.on) {
      closeSheet();
      searchEl.value = name;
      searchEl.dispatchEvent(new Event('input'));
      return;
    }
    var conv = openOrCreate(name);
    closeSheet();
    window.location.hash = '#/chat/' + conv.id;
  }
  document.getElementById('create-chat').addEventListener('click', createFromInput);
  newName.addEventListener('keydown', function (event) {
    if (event.key === 'Enter') { event.preventDefault(); createFromInput(); }
  });

  var peopleEl = document.getElementById('people-list');
  var peopleTimer = null;
  var peopleSeq = 0;

  function renderPeople(users) {
    if (!peopleEl) return;
    peopleEl.innerHTML = '';
    if (!users || !users.length) { peopleEl.hidden = true; return; }
    users.forEach(function (u) {
      var li = document.createElement('li');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'person';
      var name = u.display_name || u.username || '';
      var av = document.createElement('span');
      av.className = 'person-av';
      av.textContent = name.charAt(0) || '?';
      var txt = document.createElement('span');
      txt.className = 'person-txt';
      var n = document.createElement('span');
      n.className = 'person-name';
      n.textContent = name;
      var h = document.createElement('span');
      h.className = 'person-handle';
      h.textContent = u.username ? '@' + u.username : '';
      txt.appendChild(n);
      txt.appendChild(h);
      btn.appendChild(av);
      btn.appendChild(txt);
      btn.addEventListener('click', function () { openPerson(u); });
      li.appendChild(btn);
      peopleEl.appendChild(li);
    });
    peopleEl.hidden = false;
  }

  function openPerson(u) {
    searchEl.value = '';
    filter = '';
    renderList();
    renderPeople([]);
    if (!server.on) { toast('محتاج تكون متوصل بالسيرفر'); return; }
    YoviaApi.openDirect(u.id).then(function (res) {
      return hydrate().then(function () { return res; });
    }).then(function (res) {
      window.location.hash = '#/chat/' + res.conversation_id;
    }).catch(function (err) {
      toast((err && err.message) || 'مش قادر أفتح المحادثة');
    });
  }

  if (composerInput) {
    composerInput.addEventListener('input', function () {
      if (composerInput.value.trim() !== '') pingTyping();
    });
  }

  searchEl.addEventListener('input', function () {
    filter = searchEl.value;
    renderList();
    var q = filter.trim();
    clearTimeout(peopleTimer);
    peopleSeq++;
    if (!server.on || q.length < 2) { renderPeople([]); return; }
    var seq = peopleSeq;
    peopleTimer = setTimeout(function () {
      YoviaApi.users(q).then(function (res) {
        if (seq !== peopleSeq) return;
        renderPeople((res && res.users) || []);
      }).catch(function () {});
    }, 250);
  });

  /* ---- username sheet ---- */
  var sheetUsername = document.getElementById('sheet-username');
  var usernameInput = document.getElementById('username-input');
  var profileUsernameBtn = document.getElementById('profile-username');

  function closeUsernameSheet() { if (sheetUsername) sheetUsername.hidden = true; }

  if (profileUsernameBtn) {
    profileUsernameBtn.addEventListener('click', function () {
      if (!server.on || !server.user) { toast('محتاج تكون متوصل بالسيرفر'); return; }
      usernameInput.value = server.user.username || '';
      sheetUsername.hidden = false;
      setTimeout(function () { usernameInput.focus(); usernameInput.select(); }, 60);
    });
  }
  if (sheetUsername) {
    document.getElementById('username-close').addEventListener('click', closeUsernameSheet);
    sheetUsername.addEventListener('click', function (e) { if (e.target === sheetUsername) closeUsernameSheet(); });
    document.getElementById('username-save').addEventListener('click', saveUsername);
    usernameInput.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); saveUsername(); }
    });
  }

  function saveUsername() {
    var value = usernameInput.value.trim().replace(/^@/, '');
    if (!/^[A-Za-z0-9_]{3,20}$/.test(value)) {
      toast('اسم المستخدم لازم 3-20 حرف انجليزي أو رقم أو _');
      return;
    }
    YoviaApi.updateMe({ username: value }).then(function (res) {
      server.user = (res && res.user) || server.user;
      save();
      closeUsernameSheet();
      route();
      toast('اسم المستخدم اتغير');
    }).catch(function (err) {
      toast((err && err.message) || 'مش قادر أغير الاسم');
    });
  }

  composer.addEventListener('submit', function (event) {
    event.preventDefault();
    var text = composerInput.value.trim();
    if (!text) return;
    send(text);
    composerInput.value = '';
  });

  /* ---------------- status photo and video ---------------- */

  var statusFilePhoto = document.getElementById('status-file-photo');
  var statusFileVideo = document.getElementById('status-file-video');

  function postStatusMedia(kind, file) {
    if (!(server.on && window.YoviaApi && YoviaApi.token())) {
      toast('الحالات بالصور والفيديو بتحتاج تكون متوصل بالحساب');
      return;
    }
    var caption = statusText.value.trim();
    toast(kind === 'video' ? 'بنرفع الفيديو…' : 'بنرفع الصورة…');
    YoviaApi.postStatusMedia(kind, file, caption).then(function () {
      sheetStatus.hidden = true;
      statusText.value = '';
      updateCount();
      toast('الحالة اتنشرت');
      loadStatuses();
    }).catch(function (e) {
      toast((e && e.message) ? e.message : 'مش قادر أنشر الحالة دلوقتي');
    });
  }

  if (statusFilePhoto) {
    document.getElementById('status-add-photo').addEventListener('click', function () { statusFilePhoto.click(); });
    statusFilePhoto.addEventListener('change', function () {
      var file = statusFilePhoto.files && statusFilePhoto.files[0];
      statusFilePhoto.value = '';
      if (!file) return;
      if (file.size > 5 * 1024 * 1024) { toast('الصورة أكبر من 5 ميجا'); return; }
      postStatusMedia('image', file);
    });
  }

  if (statusFileVideo) {
    document.getElementById('status-add-video').addEventListener('click', function () { statusFileVideo.click(); });
    statusFileVideo.addEventListener('change', function () {
      var file = statusFileVideo.files && statusFileVideo.files[0];
      statusFileVideo.value = '';
      if (!file) return;
      if (file.size > 25 * 1024 * 1024) { toast('الفيديو أكبر من 25 ميجا'); return; }
      var url = URL.createObjectURL(file);
      var probe = document.createElement('video');
      probe.preload = 'metadata';
      probe.onloadedmetadata = function () {
        var seconds = probe.duration;
        URL.revokeObjectURL(url);
        if (!isFinite(seconds) || seconds <= 0) { toast('مش قادر أقرا مدة الفيديو ده'); return; }
        if (seconds > 30.5) { toast('الفيديو أطول من 30 ثانية، اختار حاجة أقصر'); return; }
        postStatusMedia('video', file);
      };
      probe.onerror = function () { URL.revokeObjectURL(url); toast('الملف ده مش فيديو مفهوم، جرب mp4'); };
      probe.src = url;
    });
  }

  /* ---------------- stickers ---------------- */

  var stickerSheet = document.getElementById('sticker-sheet');
  var stickerPacksEl = document.getElementById('sticker-packs');
  var stickerNote = document.getElementById('sticker-note');
  var stickerFile = document.getElementById('sticker-file');
  var stickerBtn = document.getElementById('sticker-btn');
  var stickerPacks = [];

  function closeStickerSheet() { closePanel(); }

  function renderStickerPacks() {
    if (!stickerPacksEl) return;
    stickerPacksEl.innerHTML = '';
    if (!stickerPacks.length) {
      var empty = document.createElement('div');
      empty.className = 'detail-note';
      empty.textContent = 'مفيش استيكرات لسه. اضغط "أضف استيكر من جهازك" واختار ملف webp أو png أو gif.';
      stickerPacksEl.appendChild(empty);
      return;
    }
    stickerPacks.forEach(function (pack) {
      var title = document.createElement('div');
      title.className = 'sticker-pack-name';
      title.textContent = pack.name;
      stickerPacksEl.appendChild(title);
      var grid = document.createElement('div');
      grid.className = 'sticker-grid';
      (pack.stickers || []).forEach(function (st) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'sticker-cell';
        var img = document.createElement('img');
        img.src = st.url || '';
        img.alt = 'استيكر';
        img.addEventListener('error', function () {
          if (img.dataset.retried) return;
          img.dataset.retried = '1';
          setTimeout(loadStickers, 400);
        });
        b.appendChild(img);
        b.addEventListener('click', function () { sendSticker(st.id); });
        grid.appendChild(b);
      });
      if (!(pack.stickers || []).length) {
        var none = document.createElement('div');
        none.className = 'detail-note';
        none.textContent = 'الباك ده فاضي.';
        grid.appendChild(none);
      }
      stickerPacksEl.appendChild(grid);
    });
  }

  function loadStickers() {
    if (!stickerPacksEl) return;
    if (!(server.on && window.YoviaApi && YoviaApi.token())) {
      stickerPacksEl.innerHTML = '';
      stickerNote.textContent = 'الاستيكرات بتحتاج تكون متوصل بالحساب.';
      stickerNote.hidden = false;
      return;
    }
    stickerNote.hidden = true;
    YoviaApi.stickers().then(function (res) {
      stickerPacks = (res && res.packs) || [];
      renderStickerPacks();
    }).catch(function (e) {
      stickerNote.textContent = (e && e.message) ? e.message : 'مش قادر أجيب الاستيكرات دلوقتي';
      stickerNote.hidden = false;
    });
  }

  function sendSticker(stickerId) {
    var conv = find(currentId);
    if (!conv) return;
    if (!(server.on && conv.server && window.YoviaApi && YoviaApi.token())) {
      toast('الاستيكرات بتحتاج تكون متوصل بالحساب');
      return;
    }
    closeStickerSheet();
    YoviaApi.send(conv.id, {
      body: '',
      sticker_id: stickerId,
      reply_to_id: replyTarget ? replyTarget.id : null
    }).then(function () {
      clearReplyTarget();
      return loadMessages(conv, true);
    }).catch(function (e) {
      toast((e && e.message) ? e.message : 'الاستيكر ما اتبعتش');
    });
  }

  if (stickerFile) {
    document.getElementById('sticker-add-file').addEventListener('click', function () { stickerFile.click(); });
    document.getElementById('sticker-new-pack').addEventListener('click', function () {
      if (!(server.on && window.YoviaApi && YoviaApi.token())) { toast('محتاج تكون متوصل بالحساب'); return; }
      YoviaApi.stickerPack('باكي ' + (stickerPacks.length + 1)).then(function () { loadStickers(); })
        .catch(function (e) { toast((e && e.message) ? e.message : 'مش قادر أعمل باك'); });
    });
    stickerFile.addEventListener('change', function () {
      var file = stickerFile.files && stickerFile.files[0];
      stickerFile.value = '';
      if (!file) return;
      if (file.size > 512 * 1024) { toast('الاستيكر كبير أوي، خليه أقل من 512 كيلو'); return; }
      var ready = stickerPacks[0]
        ? Promise.resolve(stickerPacks[0])
        : YoviaApi.stickerPack('باكي 1').then(function (res) { return res.pack; });
      ready.then(function (pack) {
        var reader = new FileReader();
        reader.onload = function () {
          YoviaApi.uploadSticker(pack.id, String(reader.result)).then(function () {
            toast('الاستيكر اتضاف');
            loadStickers();
          }).catch(function (e) { toast((e && e.message) ? e.message : 'الاستيكر ما اتحملش'); });
        };
        reader.readAsDataURL(file);
      }).catch(function (e) { toast((e && e.message) ? e.message : 'مش قادر أعمل باك'); });
    });
  }

  /* ---------------- gifs ---------------- */

  var gifSheet = document.getElementById('gif-sheet');
  var gifGrid = document.getElementById('gif-grid');
  var gifNote = document.getElementById('gif-note');
  var gifSearch = document.getElementById('gif-search');
  var gifBtn = document.getElementById('gif-btn');
  var gifTimer = null;

  function gifAvailable() {
    return !!(server.on && window.YoviaApi && YoviaApi.token());
  }

  function closeGifSheet() { closePanel(); }

  function renderGifs(items) {
    if (!gifGrid) return;
    gifGrid.innerHTML = '';
    items.forEach(function (g) {
      var cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'gif-cell';
      cell.setAttribute('aria-label', g.title || 'GIF');
      var img = document.createElement('img');
      img.src = g.preview;
      img.alt = g.title || 'GIF';
      img.loading = 'lazy';
      cell.appendChild(img);
      cell.addEventListener('click', function () { sendGif(g.id); });
      gifGrid.appendChild(cell);
    });
  }

  function loadGifs(query) {
    if (!gifGrid) return;
    if (!gifAvailable()) {
      gifGrid.innerHTML = '';
      gifNote.textContent = 'الـ GIF بتحتاج تكون متوصل بالحساب.';
      gifNote.hidden = false;
      return;
    }
    gifNote.hidden = true;
    var task = query ? YoviaApi.gifSearch(query) : YoviaApi.gifTrending();
    task.then(function (res) {
      var items = (res && res.gifs) || [];
      renderGifs(items);
      if (!items.length) {
        gifNote.textContent = 'مفيش نتايج للبحث ده';
        gifNote.hidden = false;
      }
    }).catch(function (e) {
      gifGrid.innerHTML = '';
      gifNote.textContent = (e && e.message) ? e.message : 'مش قادر أجيب GIFs دلوقتي';
      gifNote.hidden = false;
    });
  }

  function sendGif(gifId) {
    var conv = find(currentId);
    if (!conv) return;
    if (!gifAvailable() || !conv.server) {
      toast('الـ GIF بتحتاج تكون متوصل بالحساب');
      return;
    }
    closeGifSheet();
    YoviaApi.sendGif(conv.id, gifId).then(function () {
      return loadMessages(conv, true);
    }).catch(function (e) {
      toast((e && e.message) ? e.message : 'الـ GIF ما اتبعتش');
    });
  }

  if (gifSearch) {
    gifSearch.addEventListener('input', function () {
      if (gifTimer) clearTimeout(gifTimer);
      var q = gifSearch.value.trim();
      gifTimer = setTimeout(function () { loadGifs(q); }, 320);
    });
  }

  /* ---------------- emoji picker ---------------- */

  var EMOJI_SET = ['😀','😃','😄','😁','😆','😅','😂','🤣','😊','😇','🙂','😉','😍','🥰','😘','😗','😋','😛','😜','🤪','😝','🤗','🤔','🤨','😐','😑','😶','😏','😒','🙄','😬','😌','😔','😪','😴','🥳','🥺','😢','😭','😤','😠','😡','👍','👎','👏','🙏','❤️','🔥','💯','🎉','🌹','☕','🎶','💪','👌','🤝','🙌','✨'];

  var emojiPanel = document.getElementById('emoji-panel');

  if (emojiPanel && !emojiPanel.childElementCount) {
    EMOJI_SET.forEach(function (emoji) {
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('data-emoji', emoji);
      b.setAttribute('aria-label', emoji);
      b.textContent = emoji;
      emojiPanel.appendChild(b);
    });
  }

  function insertEmoji(emoji) {
    if (!composerInput) return;
    var value = composerInput.value;
    var start = composerInput.selectionStart;
    var end = composerInput.selectionEnd;
    if (typeof start !== 'number' || start < 0) { start = value.length; end = value.length; }
    composerInput.value = value.slice(0, start) + emoji + value.slice(end);
    var pos = start + emoji.length;
    try { composerInput.setSelectionRange(pos, pos); } catch (err) {}
    composerInput.focus();
  }

  if (emojiPanel) {
    emojiPanel.addEventListener('click', function (event) {
      var b = event.target.closest('[data-emoji]');
      if (!b) return;
      event.preventDefault();
      event.stopPropagation();
      insertEmoji(b.getAttribute('data-emoji'));
    });
  }

  /* ---------------- one panel for emoji, gifs and stickers ---------------- */

  var panelSheet = document.getElementById('panel-sheet');
  var panelBtn = document.getElementById('panel-btn');
  var panelTabs = Array.prototype.slice.call(document.querySelectorAll('.panel-tab'));
  var panelPanes = {
    emoji: document.getElementById('pane-emoji'),
    gif: document.getElementById('pane-gif'),
    sticker: document.getElementById('pane-sticker')
  };
  var activePanelTab = 'emoji';

  function closePanel() {
    if (!panelSheet || panelSheet.hidden) return;
    panelSheet.hidden = true;
    if (panelBtn) { panelBtn.setAttribute('aria-expanded', 'false'); }
  }

  function selectPanelTab(name) {
    if (!panelPanes[name]) { name = 'emoji'; }
    activePanelTab = name;
    Object.keys(panelPanes).forEach(function (key) {
      if (panelPanes[key]) { panelPanes[key].hidden = key !== name; }
    });
    panelTabs.forEach(function (tab) {
      var on = tab.getAttribute('data-tab') === name;
      tab.classList.toggle('is-active', on);
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (name === 'gif') {
      loadGifs(gifSearch && gifSearch.value.trim() ? gifSearch.value.trim() : '');
    } else if (name === 'sticker') {
      loadStickers();
    }
  }

  function openPanel(name) {
    if (!panelSheet) return;
    panelSheet.hidden = false;
    if (panelBtn) { panelBtn.setAttribute('aria-expanded', 'true'); }
    selectPanelTab(name || activePanelTab || 'emoji');
  }

  if (panelBtn) {
    panelBtn.addEventListener('click', function (event) {
      event.preventDefault();
      event.stopPropagation();
      if (!panelSheet) return;
      if (panelSheet.hidden) { openPanel('emoji'); } else { closePanel(); }
    });
  }
  if (panelSheet) {
    document.getElementById('panel-close').addEventListener('click', closePanel);
    panelSheet.addEventListener('click', function (event) {
      if (event.target === panelSheet) { closePanel(); }
    });
    panelTabs.forEach(function (tab) {
      tab.addEventListener('click', function (event) {
        event.preventDefault();
        selectPanelTab(tab.getAttribute('data-tab'));
      });
    });
  }

  window.addEventListener('hashchange', route);

  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(route, 150);
  });

  function tickClock() {
    var d = new Date();
    clockEl.textContent = d.getHours() + ':' + pad(d.getMinutes());
  }
  tickClock();
  setInterval(tickClock, 30000);

  /* ================= statuses ================= */

  function meName() {
    var s = state.session || {};
    var u = server.user || {};
    return u.display_name || s.display_name || s.phone || 'أنا';
  }
  var STATUS_TTL = 24 * 60 * 60 * 1000;
  var BG_CLASS = { gold: 'bg-gold', slate: 'bg-slate', ink: 'bg-ink' };
  var draftBg = 'gold';

  var myStatusEl = document.getElementById('my-status');
  var otherStatusEl = document.getElementById('other-status');
  var updatesEmpty = document.getElementById('updates-empty');
  var sheetStatus = document.getElementById('sheet-status');
  var statusText = document.getElementById('status-text');
  var statusCount = document.getElementById('status-count');
  var statusCompose = document.getElementById('status-compose');
  var statusBgs = document.getElementById('status-bgs');
  var viewer = document.getElementById('viewer');
  var viewerBars = document.getElementById('viewer-bars');
  var viewerText = document.getElementById('viewer-text');
  var viewerBody = document.getElementById('viewer-body');
  var viewerName = document.getElementById('viewer-name');
  var viewerTime = document.getElementById('viewer-time');
  var viewerAvatar = document.getElementById('viewer-avatar');
  var viewerDel = document.getElementById('viewer-del');
  var viewerViewsBtn = document.getElementById('viewer-views');
  var viewerReact = document.getElementById('viewer-react');
  var viewerReactions = document.getElementById('viewer-reactions');
  var statusViewsSheet = document.getElementById('status-views-sheet');
  var viewedIds = {};

  function viewsLabel(n) {
    if (!n) return 'مفيش مشاهدات';
    if (n === 1) return 'مشاهدة واحدة';
    if (n === 2) return 'مشاهدتين';
    return n + ' مشاهدات';
  }

  /** Records one view per status per session, and only for other people's. */
  function recordStatusView(st) {
    if (!st || st.mine || !st.id || viewedIds[st.id]) return;
    if (!(server.on && window.YoviaApi && YoviaApi.token())) return;
    viewedIds[st.id] = true;
    YoviaApi.statusView(st.id).catch(function () { delete viewedIds[st.id]; });
  }

  function openStatusViewers(st) {
    if (!st || !st.id || !statusViewsSheet) return;
    var listEl = document.getElementById('status-views-list');
    var titleEl = document.getElementById('status-views-title');
    var noteEl = document.getElementById('status-views-note');
    statusViewsSheet.hidden = false;
    listEl.innerHTML = '';
    noteEl.hidden = true;

    if (!(server.on && window.YoviaApi && YoviaApi.token())) {
      noteEl.textContent = 'المشاهدين بيتسجلوا على السيرفر، سجل دخول عشان تشوفهم.';
      noteEl.hidden = false;
      return;
    }

    var loading = document.createElement('div');
    loading.className = 'detail-note';
    loading.textContent = 'بنجيب المشاهدين…';
    listEl.appendChild(loading);

    YoviaApi.statusViewers(st.id).then(function (res) {
      var views = (res && res.views) || [];
      titleEl.textContent = views.length ? 'المشاهدين (' + views.length + ')' : 'المشاهدين';
      listEl.innerHTML = '';
      if (!views.length) {
        var empty = document.createElement('div');
        empty.className = 'detail-note';
        empty.textContent = 'مفيش حد شاف الحالة دي لسه.';
        listEl.appendChild(empty);
        return;
      }
      views.forEach(function (v) {
        var row = document.createElement('div');
        row.className = 'row';
        var txt = document.createElement('span');
        txt.className = 'row-txt';
        var name = document.createElement('span');
        name.className = 'row-title';
        name.textContent = v.display_name || 'حد';
        var when = document.createElement('span');
        when.className = 'row-sub';
        when.textContent = whenLabel(v.viewed_at) + (v.reaction ? ' · ' + v.reaction : '');
        txt.appendChild(name);
        txt.appendChild(when);
        row.appendChild(txt);
        listEl.appendChild(row);
      });
    }).catch(function (err) {
      listEl.innerHTML = '';
      noteEl.textContent = (err && err.message) || 'مش قادر أجيب المشاهدين دلوقتي';
      noteEl.hidden = false;
    });
  }

  function ago(ts) {
    var mins = Math.round((Date.now() - ts) / 60000);
    if (mins < 1) return 'دلوقتي';
    if (mins < 60) return 'منذ ' + mins + ' دقيقة';
    var hrs = Math.round(mins / 60);
    if (hrs < 24) return 'منذ ' + hrs + ' ساعة';
    return 'منذ يوم';
  }

  function pruneStatuses() {
    state.statuses = state.statuses || [];
    var cutoff = Date.now() - STATUS_TTL;
    var before = state.statuses.length;
    state.statuses = state.statuses.filter(function (st) { return st.ts > cutoff; });
    if (state.statuses.length !== before) save();
  }

  function statusRow(name, list, mine) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'row status-row';

    var ring = document.createElement('span');
    ring.className = 'status-ring' + (list.length ? ' has' : '') + (mine && list.length ? ' mine' : '');
    var av = document.createElement('span');
    av.className = 'avatar avatar-md' + (mine ? ' avatar-gold' : '');
    var myPhoto = mine && state.profile && state.profile.photo;
    if (myPhoto) {
      av.classList.add('avatar-photo');
      var pimg = document.createElement('img');
      pimg.src = myPhoto;
      pimg.alt = '';
      av.appendChild(pimg);
    } else {
      av.textContent = mine ? 'ي' : (name || '؟').trim().charAt(0);
    }
    ring.appendChild(av);
    btn.appendChild(ring);

    var txt = document.createElement('span');
    txt.className = 'row-txt';
    var title = document.createElement('span');
    title.className = 'row-title';
    title.textContent = mine ? 'حالتي' : name;
    var sub = document.createElement('span');
    sub.className = 'row-sub';
    var views = list.reduce(function (sum, st) { return sum + (st.viewCount || 0); }, 0);
    sub.textContent = mine
      ? (list.length ? list.length + ' حالة · ' + viewsLabel(views) + ' · ' + ago(list[list.length - 1].ts) : 'أضف حالة')
      : list.length + ' حالة · ' + ago(list[list.length - 1].ts);
    txt.appendChild(title);
    txt.appendChild(sub);
    btn.appendChild(txt);

    btn.addEventListener('click', function () {
      if (mine && !list.length) { openStatusSheet(); return; }
      openViewer(list, mine);
    });
    return btn;
  }

  function renderStatus() {
    if (!myStatusEl) return;
    pruneStatuses();
    myStatusEl.innerHTML = '';
    otherStatusEl.innerHTML = '';

    var mine = state.statuses.filter(function (st) { return st.mine; })
      .sort(function (a, b) { return a.ts - b.ts; });
    myStatusEl.appendChild(statusRow(meName(), mine, true));

    var groups = {}, order = [];
    state.statuses.forEach(function (st) {
      if (st.mine) return;
      if (!groups[st.name]) { groups[st.name] = []; order.push(st.name); }
      groups[st.name].push(st);
    });
    order.forEach(function (name) {
      groups[name].sort(function (a, b) { return a.ts - b.ts; });
      otherStatusEl.appendChild(statusRow(name, groups[name], false));
    });

    updatesEmpty.hidden = order.length > 0;
    otherStatusEl.hidden = order.length === 0;
  }

  function setDraftBg(bg) {
    draftBg = BG_CLASS[bg] ? bg : 'gold';
    statusCompose.className = 'status-compose ' + BG_CLASS[draftBg];
    Array.prototype.forEach.call(statusBgs.querySelectorAll('.sw'), function (sw) {
      sw.classList.toggle('is-on', sw.getAttribute('data-bg') === draftBg);
    });
  }

  function updateCount() {
    statusCount.textContent = statusText.value.length + '/140';
  }

  function openStatusSheet() {
    sheetStatus.hidden = false;
    statusText.value = '';
    setDraftBg('gold');
    updateCount();
    setTimeout(function () { statusText.focus(); }, 60);
  }

  function postStatus() {
    var text = statusText.value.trim();
    if (!text) { statusText.focus(); return; }

    if (server.on && window.YoviaApi && YoviaApi.token()) {
      YoviaApi.postStatus({ body: text, bg: draftBg }).then(function () {
        sheetStatus.hidden = true;
        toast('الحالة اتنشرت');
        loadStatuses();
      }).catch(function (e) {
        toast((e && e.message) ? e.message : 'مش قادر أنشر الحالة دلوقتي');
      });
      return;
    }

    state.statuses = state.statuses || [];
    state.statuses.push({ id: uid(), name: meName(), text: text, bg: draftBg, ts: Date.now(), mine: true });
    save();
    sheetStatus.hidden = true;
    renderStatus();
    toast('الحالة اتنشرت');
  }

  var viewerList = [], viewerIndex = 0, viewerTimer = null, viewerIsMine = false;

  function openViewer(list, mine) {
    if (!list || !list.length) return;
    viewerList = list.slice();
    viewerIsMine = !!mine;
    viewerIndex = 0;
    viewer.hidden = false;
    paintViewer();
  }

  function closeViewer() {
    viewer.hidden = true;
    clearTimeout(viewerTimer);
    viewerTimer = null;
    viewerList = [];
  }

  function paintViewer() {
    var st = viewerList[viewerIndex];
    if (!st) { closeViewer(); return; }

    viewerBars.innerHTML = '';
    viewerList.forEach(function (_, i) {
      var bar = document.createElement('i');
      if (i < viewerIndex) bar.className = 'done';
      else if (i === viewerIndex) bar.className = 'on';
      viewerBars.appendChild(bar);
    });

    viewerBody.className = 'viewer-body ' + (BG_CLASS[st.bg] || 'bg-gold');
    viewerText.textContent = st.text;
    viewerName.textContent = viewerIsMine ? meName() : st.name;
    viewerTime.textContent = ago(st.ts);
    viewerAvatar.textContent = viewerIsMine ? 'ي' : (st.name || '؟').trim().charAt(0);
    viewerAvatar.classList.toggle('avatar-gold', viewerIsMine);
    var oldMedia = viewerBody.querySelector('.viewer-media');
    if (oldMedia) oldMedia.remove();
    if (st.video) {
      var vid = document.createElement('video');
      vid.className = 'viewer-media';
      vid.src = st.video;
      vid.autoplay = true;
      vid.muted = true;
      vid.loop = true;
      vid.playsInline = true;
      vid.setAttribute('playsinline', '');
      vid.controls = true;
      viewerBody.appendChild(vid);
    } else if (st.image) {
      var shot = document.createElement('img');
      shot.className = 'viewer-media';
      shot.src = st.image;
      shot.alt = 'صورة الحالة';
      viewerBody.appendChild(shot);
    }
    viewerText.hidden = !st.text;

    viewerDel.hidden = !viewerIsMine;
    if (viewerViewsBtn) {
      viewerViewsBtn.hidden = !viewerIsMine;
      if (viewerIsMine) viewerViewsBtn.textContent = 'المشاهدين (' + (st.viewCount || 0) + ')';
      else recordStatusView(st);
    }
    if (viewerReact) {
      viewerReact.hidden = viewerIsMine;
      viewerReact.textContent = st.reaction || '❤️';
      viewerReact.classList.toggle('on', !!st.reaction);
      if (viewerIsMine && viewerReactions) viewerReactions.hidden = true;
    }

    clearTimeout(viewerTimer);
    viewerTimer = setTimeout(nextStatus, 6000);
  }

  if (viewerViewsBtn) {
    viewerViewsBtn.addEventListener('click', function (event) {
      event.stopPropagation();
      openStatusViewers(viewerList[viewerIndex]);
    });
  }

  var STATUS_EMOJI = ['❤️', '😂', '😮', '😢', '👏', '🔥'];

  if (viewerReactions) {
    STATUS_EMOJI.forEach(function (emoji) {
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('data-emoji', emoji);
      b.textContent = emoji;
      viewerReactions.appendChild(b);
    });
    viewerReactions.addEventListener('click', function (event) {
      var btn = event.target.closest('[data-emoji]');
      if (!btn) return;
      event.stopPropagation();
      var st = viewerList[viewerIndex];
      if (!st) return;
      var emoji = btn.getAttribute('data-emoji');
      var same = st.reaction === emoji;
      if (!(server.on && window.YoviaApi && YoviaApi.token())) {
        toast('التفاعل محتاج تكون متوصل بالحساب');
        return;
      }
      var call = same ? YoviaApi.statusUnreact(st.id) : YoviaApi.statusReact(st.id, emoji);
      call.then(function () {
        st.reaction = same ? '' : emoji;
        viewerReactions.hidden = true;
        paintViewer();
        toast(same ? 'شيلنا التفاعل' : 'تفاعلك وصل لصاحب الحالة');
      }).catch(function (e) {
        toast((e && e.message) ? e.message : 'مش قادر أسجل التفاعل دلوقتي');
      });
    });
  }

  if (viewerReact) {
    viewerReact.addEventListener('click', function (event) {
      event.stopPropagation();
      if (!viewerReactions) return;
      viewerReactions.hidden = !viewerReactions.hidden;
      if (!viewerReactions.hidden) {
        clearTimeout(viewerTimer);
        viewerTimer = setTimeout(nextStatus, 15000);
      }
    });
  }
  if (statusViewsSheet) {
    document.getElementById('status-views-close').addEventListener('click', function () {
      statusViewsSheet.hidden = true;
    });
    statusViewsSheet.addEventListener('click', function (event) {
      if (event.target === statusViewsSheet) statusViewsSheet.hidden = true;
    });
  }

  function nextStatus() {
    if (viewerIndex + 1 < viewerList.length) { viewerIndex++; paintViewer(); }
    else closeViewer();
  }

  function deleteCurrentStatus() {
    var st = viewerList[viewerIndex];
    if (!st) return;

    if (server.on && window.YoviaApi && YoviaApi.token() && st.mine) {
      YoviaApi.deleteStatus(st.id).then(function () {
        closeViewer();
        toast('الحالة اتمسحت');
        loadStatuses();
      }).catch(function (e) {
        toast((e && e.message) ? e.message : 'مش قادر أمسح الحالة دلوقتي');
      });
      return;
    }

    state.statuses = (state.statuses || []).filter(function (x) { return x.id !== st.id; });
    save();
    closeViewer();
    renderStatus();
    toast('الحالة اتمسحت');
  }

  /* ================= calls ================= */

  var callListEl = document.getElementById('call-list');
  var callsEmpty = document.getElementById('calls-empty');
  var callsFoot = document.getElementById('calls-foot');
  var callsClear = document.getElementById('calls-clear');
  var callPicker = document.getElementById('call-picker');
  var sheetCall = document.getElementById('sheet-call');

  function renderCalls() {
    if (!callListEl) return;
    state.calls = state.calls || [];
    var calls = state.calls;
    callListEl.innerHTML = '';
    callsClear.hidden = calls.length === 0;
    callsFoot.hidden = calls.length === 0;
    callsEmpty.hidden = calls.length > 0;
    callListEl.hidden = calls.length === 0;

    calls.forEach(function (call) {
      var li = document.createElement('li');
      li.className = 'chat-row';
      li.setAttribute('role', 'button');
      li.tabIndex = 0;

      var av = document.createElement('span');
      av.className = 'avatar avatar-md';
      av.textContent = (call.name || '؟').trim().charAt(0);
      li.appendChild(av);

      var main = document.createElement('div');
      main.className = 'chat-main';
      var name = document.createElement('div');
      name.className = 'chat-name';
      var nameSpan = document.createElement('span');
      nameSpan.textContent = call.name;
      name.appendChild(nameSpan);
      main.appendChild(name);

      var sub = document.createElement('div');
      sub.className = 'chat-last call-sub';
      sub.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6.6 3.5 9 3l1.7 4-2 1.4a12 12 0 0 0 5.9 5.9l1.4-2 4 1.7-.5 2.4a2 2 0 0 1-2.2 1.6C10.6 19.4 4.6 13.4 4 5.7a2 2 0 0 1 1.6-2.2Z"/></svg>';
      sub.appendChild(document.createTextNode('صادرة · لم تتصل'));
      main.appendChild(sub);
      li.appendChild(main);

      var end = document.createElement('div');
      end.className = 'chat-end';
      var time = document.createElement('span');
      time.className = 'chat-time';
      time.textContent = listTime(call.ts);
      end.appendChild(time);
      li.appendChild(end);

      var open = function () {
        if (call.convId && find(call.convId)) window.location.hash = '#/chat/' + call.convId;
        else toast('المحادثة دي مش موجودة على الجهاز');
      };
      li.addEventListener('click', open);
      li.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
      });

      callListEl.appendChild(li);
    });
  }

  function startCall(conv) {
    if (!conv) return;
    if (server.on && conv.server && callSupported()) { beginCall(conv, false); return; }
    state.calls = state.calls || [];
    state.calls.unshift({ id: uid(), convId: conv.id, name: conv.name, ts: Date.now(), outcome: 'unavailable' });
    if (state.calls.length > 60) state.calls.length = 60;
    save();
    renderCalls();
    toast('المكالمات مش متوصلة لسه · المحاولة اتسجلت');
  }

  function openCallSheet() {
    callPicker.innerHTML = '';
    var convs = state.conversations.slice().sort(function (a, b) { return b.updatedAt - a.updatedAt; });
    if (!convs.length) {
      var note = document.createElement('div');
      note.className = 'status-empty';
      note.textContent = 'مفيش محادثات لسه. ابدأ محادثة الأول، وبعدها تقدر تعمل مكالمة.';
      callPicker.appendChild(note);
    }
    convs.forEach(function (conv) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'row';
      btn.appendChild(avatarNode(conv, 'avatar-sm'));
      var txt = document.createElement('span');
      txt.className = 'row-txt';
      var title = document.createElement('span');
      title.className = 'row-title';
      title.textContent = conv.name;
      txt.appendChild(title);
      btn.appendChild(txt);
      btn.addEventListener('click', function () {
        sheetCall.hidden = true;
        startCall(conv);
      });
      callPicker.appendChild(btn);
    });
    sheetCall.hidden = false;
  }

  /* ================= wiring ================= */

  document.getElementById('status-new').addEventListener('click', openStatusSheet);
  document.getElementById('status-close').addEventListener('click', function () { sheetStatus.hidden = true; });
  sheetStatus.addEventListener('click', function (e) { if (e.target === sheetStatus) sheetStatus.hidden = true; });
  statusText.addEventListener('input', updateCount);
  statusBgs.addEventListener('click', function (e) {
    var sw = e.target.closest('.sw');
    if (sw) setDraftBg(sw.getAttribute('data-bg'));
  });
  document.getElementById('status-post').addEventListener('click', postStatus);

  viewerBody.addEventListener('click', nextStatus);
  document.getElementById('viewer-close').addEventListener('click', closeViewer);
  viewerDel.addEventListener('click', function (e) { e.stopPropagation(); deleteCurrentStatus(); });

  document.getElementById('call-new').addEventListener('click', openCallSheet);
  document.getElementById('calls-cta').addEventListener('click', openCallSheet);
  document.getElementById('call-close').addEventListener('click', function () { sheetCall.hidden = true; });
  sheetCall.addEventListener('click', function (e) { if (e.target === sheetCall) sheetCall.hidden = true; });
  callsClear.addEventListener('click', function () {
    state.calls = [];
    save();
    renderCalls();
    toast('سجل المكالمات اتمسح');
  });
  document.getElementById('thread-call').addEventListener('click', function () {
    startCall(find(currentId));
  });
  document.getElementById('top-calls').addEventListener('click', function () {
    window.location.hash = '#/calls';
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !viewer.hidden) closeViewer();
    if (e.key === 'Escape' && !lightbox.hidden) closeLightbox();
  });

  /* ================= login ================= */

  var auth = document.getElementById('auth');
  var authPhoneStep = document.getElementById('auth-phone-step');
  var authSetStep = document.getElementById('auth-set-step');
  var authLinkStep = document.getElementById('auth-link-step');
  var authLinkCode = document.getElementById('auth-link-code');
  var authLinkErr = document.getElementById('auth-link-err');
  var authLinkTimer = null;
  var authCc = document.getElementById('auth-cc');
  var authPhone = document.getElementById('auth-phone');
  var authPassword = document.getElementById('auth-password');
  var authRegisterStep = document.getElementById('auth-register-step');
  var authRegPhone = document.getElementById('auth-reg-phone');
  var authRegUsername = document.getElementById('auth-reg-username');
  var authRegPassword = document.getElementById('auth-reg-password');
  var authRegErr = document.getElementById('auth-reg-err');
  var pendingRegPhone = '';
  var authErr = document.getElementById('auth-err');
  var setPhoneShown = document.getElementById('auth-set-phone');
  var setPass = document.getElementById('auth-set-password');
  var setPass2 = document.getElementById('auth-set-password2');
  var setErr = document.getElementById('auth-set-err');
  var pendingSetPhone = '';

  function digitsOf(v) { return String(v || '').replace(/\D/g, ''); }

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"]/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c];
    });
  }

  var GROUP_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><circle cx="9" cy="9" r="3.2"/><path d="M3.5 19c.6-3 2.8-4.6 5.5-4.6s4.9 1.6 5.5 4.6"/><path d="M16 7.2a3 3 0 0 1 0 5.6M17.5 14.7c1.7.6 2.8 2 3.2 4.3"/></svg>';

  function showAuth() {
    auth.hidden = false;
    stopLinkPoll();
    if (authLinkStep) authLinkStep.hidden = true;
    if (authSetStep) authSetStep.hidden = true;
    if (authRegisterStep) authRegisterStep.hidden = true;
    var recStep = document.getElementById('auth-recover-step');
    if (recStep) recStep.hidden = true;
    var codesStep = document.getElementById('auth-codes-step');
    if (codesStep) codesStep.hidden = true;
    authPhoneStep.hidden = false;
    authErr.hidden = true;
    if (setErr) setErr.hidden = true;
    setTimeout(function () { authPhone.focus(); }, 80);
  }

  function openRegister(phone, note) {
    pendingRegPhone = phone || '';
    authPhoneStep.hidden = true;
    if (authSetStep) authSetStep.hidden = true;
    authRegisterStep.hidden = false;
    authRegPhone.textContent = pendingRegPhone || (authCc.value + ' ' + digitsOf(authPhone.value));
    authRegErr.hidden = true;
    if (note) { authRegErr.textContent = note; authRegErr.hidden = false; }
    if (authRegPassword && authPassword.value) authRegPassword.value = authPassword.value;
    setTimeout(function () { (authRegUsername.value ? authRegPassword : authRegUsername).focus(); }, 60);
  }

  function authFail(msg) {
    authErr.textContent = msg;
    authErr.hidden = false;
  }

  function fullPhone() {
    var digits = digitsOf(authPhone.value);
    if (digits.length < 8) { authFail('اكتب رقم موبايل صح'); authPhone.focus(); return null; }
    return '+' + digitsOf(authCc.value) + digits;
  }

  function afterLogin(res) {
    YoviaApi.setToken(res.token);
    server.user = res.user;
    state.session = {
      phone: (res.user && res.user.phone) || authPhone.value,
      display_name: (res.user && res.user.display_name) || '',
      username: (res.user && res.user.username) || '',
      phone_verified: !!(res.user && res.user.phone_verified),
      id: (res.user && res.user.id) || '',
      at: Date.now(),
      server: true
    };
    save();
    auth.hidden = true;
    authPassword.value = '';
    if (authRegisterStep) authRegisterStep.hidden = true;
    if (authRegPassword) authRegPassword.value = '';
    pendingRegPhone = '';
    if (setPass) setPass.value = '';
    if (setPass2) setPass2.value = '';
    return hydrate().then(function () {
      server.on = true;
      startServerPoll();
      startCallPolling();
      if (window.YoviaPush) window.YoviaPush.enable({ token: YoviaApi.token(), base: YoviaApi.base(), quiet: true });
      var pend = '';
      try { pend = sessionStorage.getItem('yovia-pending-join') || ''; sessionStorage.removeItem('yovia-pending-join'); } catch (err) {}
      if (pend) { try { history.replaceState(null, '', location.pathname + location.search + '#/join/' + pend); } catch (err) {} }
      route();
      toast('أهلاً بيك');
    });
  }

  /* The login field takes a number or a username: the username is the identity,
     a number is only a label until it has been proven. */
  function identifierValue() {
    var raw = String(authPhone.value || '').trim().replace(/^@/, '');
    if (!raw) return null;
    if (/[A-Za-z_]/.test(raw)) return raw;
    var digits = digitsOf(raw);
    if (digits.length < 8) return null;
    return '+' + digitsOf(authCc.value) + digits;
  }

  function doLogin() {
    if (!apiReady() || !YoviaApi.configured()) { authFail('السيرفر مش متوصل'); return; }
    var identifier = identifierValue();
    if (!identifier) { authFail('اكتب رقم موبايل صح أو اسم المستخدم'); authPhone.focus(); return; }
    var pass = authPassword.value;
    if (pass.length < 8) { authFail('الباسورد لازم 8 حروف على الأقل'); authPassword.focus(); return; }
    authErr.hidden = true;
    YoviaApi.login({ identifier: identifier, password: pass }).then(afterLogin).catch(function (err) {
      if (err && err.code === 'no_password') {
        authFail('الحساب ده مفيش فيه باسورد، ادخل بكود استرجاع');
        showRecover(identifier);
        return;
      }
      if (err && err.code === 'no_account') {
        if (identifier.charAt(0) === '+') { openRegister(identifier, 'مفيش حساب بالرقم ده، اعمله دلوقتي'); }
        else { authFail('مفيش حساب باسم المستخدم ده'); }
        return;
      }
      if (err && err.code === 'account_deleted') {
        if (window.confirm('الحساب ده محذوف. تحب ترجعه؟')) {
          YoviaApi.restoreAccount({ identifier: identifier, password: pass }).then(afterLogin).catch(function (e2) {
            authFail((e2 && e2.message) || 'مش قادر أرجّع الحساب');
          });
        }
        return;
      }
      if (err && err.status === 401) { authFail('البيانات غلط، جرب تاني'); authPassword.select(); return; }
      authFail((err && err.message) || 'مش قادر أسجل دخول');
    });
  }

  var recoveryCodesStep = document.getElementById('auth-codes-step');
  var recoveryCodesBox = document.getElementById('recovery-codes');
  var authRecoverStep = document.getElementById('auth-recover-step');
  var authRecId = document.getElementById('auth-rec-id');
  var authRecCode = document.getElementById('auth-rec-code');
  var authRecPass = document.getElementById('auth-rec-pass');
  var authRecErr = document.getElementById('auth-rec-err');

  function showRecoveryCodes(codes) {
    if (!recoveryCodesStep || !recoveryCodesBox || !codes || !codes.length) return;
    auth.hidden = false;
    authPhoneStep.hidden = true;
    if (authRegisterStep) authRegisterStep.hidden = true;
    if (authSetStep) authSetStep.hidden = true;
    if (authRecoverStep) authRecoverStep.hidden = true;
    if (authLinkStep) authLinkStep.hidden = true;
    recoveryCodesBox.innerHTML = '';
    codes.forEach(function (code) {
      var row = document.createElement('div');
      row.className = 'recovery-code';
      row.textContent = code;
      recoveryCodesBox.appendChild(row);
    });
    recoveryCodesStep.hidden = false;
  }

  function showRecover(prefill) {
    if (!authRecoverStep) return;
    auth.hidden = false;
    authPhoneStep.hidden = true;
    if (authRegisterStep) authRegisterStep.hidden = true;
    if (authSetStep) authSetStep.hidden = true;
    if (recoveryCodesStep) recoveryCodesStep.hidden = true;
    if (authLinkStep) authLinkStep.hidden = true;
    authRecoverStep.hidden = false;
    authRecId.value = prefill || identifierValue() || '';
    authRecCode.value = '';
    authRecPass.value = '';
    authRecErr.hidden = true;
    setTimeout(function () { (authRecId.value ? authRecCode : authRecId).focus(); }, 60);
  }

  function submitRecover() {
    var identifier = String(authRecId.value || '').trim();
    var code = String(authRecCode.value || '').trim();
    var pass = String(authRecPass.value || '');
    if (!identifier) { authRecErr.textContent = 'اكتب رقمك أو اسم المستخدم'; authRecErr.hidden = false; return; }
    if (!code) { authRecErr.textContent = 'اكتب كود الاسترجاع'; authRecErr.hidden = false; return; }
    if (pass.length < 8) { authRecErr.textContent = 'الباسورد الجديد لازم 8 حروف على الأقل'; authRecErr.hidden = false; return; }
    authRecErr.hidden = true;
    YoviaApi.recover({ identifier: identifier, code: code, new_password: pass }).then(function (res) {
      authRecPass.value = '';
      authRecCode.value = '';
      afterLogin(res);
    }).catch(function (err) {
      authRecErr.textContent = (err && err.message) || 'مش قادر أسترجع الحساب';
      authRecErr.hidden = false;
    });
  }

  if (document.getElementById('auth-forgot')) {
    document.getElementById('auth-forgot').addEventListener('click', function () { showRecover(''); });
  }
  if (document.getElementById('auth-rec-save')) {
    document.getElementById('auth-rec-save').addEventListener('click', submitRecover);
  }
  if (document.getElementById('auth-rec-back')) {
    document.getElementById('auth-rec-back').addEventListener('click', showAuth);
  }
  if (document.getElementById('auth-codes-done')) {
    document.getElementById('auth-codes-done').addEventListener('click', function () {
      if (recoveryCodesStep) recoveryCodesStep.hidden = true;
      auth.hidden = true;
    });
  }
  if (document.getElementById('auth-codes-copy')) {
    document.getElementById('auth-codes-copy').addEventListener('click', function () {
      var text = Array.prototype.map.call(recoveryCodesBox.querySelectorAll('.recovery-code'), function (n) { return n.textContent; }).join('\n');
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { toast('الأكواد اتنسخت'); }).catch(function () { toast('مش قادر أنسخ، اكتبهم بإيدك'); });
      } else {
        toast('مش قادر أنسخ، اكتبهم بإيدك');
      }
    });
  }

  function regFail(msg) {
    authRegErr.textContent = msg;
    authRegErr.hidden = false;
  }

  function doRegister() {
    if (!apiReady() || !YoviaApi.configured()) { regFail('السيرفر مش متوصل'); return; }
    var phone = pendingRegPhone;
    if (!phone) {
      var typed = fullPhone();
      if (!typed) { showAuth(); return; }
      phone = typed;
    }
    var pass = authRegPassword.value;
    if (pass.length < 8) { regFail('الباسورد لازم 8 حروف على الأقل'); authRegPassword.focus(); return; }
    var body = { phone: phone, password: pass, display_name: phone };
    var uname = authRegUsername.value.trim().replace(/^@/, '');
    if (uname) body.username = uname;
    authRegErr.hidden = true;
    YoviaApi.register(body).then(function (res) {
      return afterLogin(res).then(function () { showRecoveryCodes(res.recovery_codes); });
    }).catch(function (err) {
      if (err && err.code === 'username_taken') { regFail('اسم المستخدم ده محجوز، جرب غيره'); authRegUsername.focus(); return; }
      if (err && err.code === 'phone_taken') { regFail('الرقم ده متسجل قبل كده، ارجع وسجل دخول بالباسورد'); return; }
      regFail((err && err.message) || 'مش قادر أعمل الحساب');
    });
  }

  function openSetPassword(phone) {
    pendingSetPhone = phone;
    authPhoneStep.hidden = true;
    authSetStep.hidden = false;
    if (setPhoneShown) setPhoneShown.textContent = phone;
    setErr.hidden = true;
    setPass.value = '';
    setPass2.value = '';
    setTimeout(function () { setPass.focus(); }, 60);
  }

  function submitSetPassword() {
    var p1 = setPass.value;
    var p2 = setPass2.value;
    if (p1.length < 8) { setErr.textContent = 'الباسورد لازم 8 حروف على الأقل'; setErr.hidden = false; return; }
    if (p1 !== p2) { setErr.textContent = 'الباسوردين مش زي بعض'; setErr.hidden = false; return; }
    setErr.hidden = true;
    YoviaApi.setPassword({ phone: pendingSetPhone, password: p1 }).then(afterLogin).catch(function (err) {
      if (err && err.code === 'has_password') {
        setErr.textContent = 'الحساب ده فيه باسورد بالفعل، ارجع وسجل دخول بيه';
        setErr.hidden = false;
        return;
      }
      setErr.textContent = (err && err.message) || 'مش قادر أحفظ الباسورد';
      setErr.hidden = false;
    });
  }

  document.getElementById('auth-login').addEventListener('click', doLogin);
  document.getElementById('auth-register').addEventListener('click', function () {
    var typed = digitsOf(authPhone.value);
    openRegister(typed.length >= 8 ? ('+' + digitsOf(authCc.value) + typed) : '', '');
  });
  document.getElementById('auth-reg-create').addEventListener('click', doRegister);
  document.getElementById('auth-reg-back').addEventListener('click', showAuth);
  document.getElementById('auth-reg-edit').addEventListener('click', showAuth);
  authRegPassword.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); doRegister(); }
  });
  document.getElementById('auth-set-save').addEventListener('click', submitSetPassword);
  document.getElementById('auth-set-back').addEventListener('click', showAuth);
  [authPhone, authPassword].forEach(function (el) {
    if (!el) return;
    el.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); doLogin(); }
    });
  });
  [setPass, setPass2].forEach(function (el) {
    if (!el) return;
    el.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); submitSetPassword(); }
    });
  });

  /* ================= groups ================= */

  var groupNameEl = document.getElementById('group-name');
  var groupMembersEl = document.getElementById('group-members');
  var groupAddName = document.getElementById('group-add-name');
  var groupSelected = {};
  var groupExtra = [];

  function groupCandidates() {
    var names = [];
    state.conversations.forEach(function (c) {
      if (c.isGroup || c.id === ASSISTANT_ID) return;
      if (names.indexOf(c.name) === -1) names.push(c.name);
    });
    groupExtra.forEach(function (n) { if (names.indexOf(n) === -1) names.push(n); });
    return names;
  }

  function paintGroupMembers() {
    groupMembersEl.innerHTML = '';
    var names = groupCandidates();
    if (!names.length) {
      var empty = document.createElement('div');
      empty.className = 'status-empty';
      empty.textContent = 'مفيش أعضاء لسه. ضيف اسم أو رقم من الخانة اللي تحت.';
      groupMembersEl.appendChild(empty);
      return;
    }
    names.forEach(function (name) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'row member-row' + (groupSelected[name] ? ' is-picked' : '');
      var av = document.createElement('span');
      av.className = 'avatar avatar-sm';
      av.textContent = String(name).trim().charAt(0);
      btn.appendChild(av);
      var txt = document.createElement('span');
      txt.className = 'row-txt';
      var title = document.createElement('span');
      title.className = 'row-title';
      title.textContent = name;
      txt.appendChild(title);
      btn.appendChild(txt);
      var tick = document.createElement('span');
      tick.className = 'member-tick';
      tick.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7"/></svg>';
      btn.appendChild(tick);
      btn.addEventListener('click', function () {
        if (groupSelected[name]) delete groupSelected[name];
        else groupSelected[name] = true;
        paintGroupMembers();
      });
      groupMembersEl.appendChild(btn);
    });
  }

  function renderGroupNew() {
    groupNameEl.value = '';
    groupSelected = {};
    groupExtra = [];
    groupAddName.value = '';
    draftGroupPhoto = null;
    document.getElementById('groupnew-title').textContent = groupKind === 'announcement' ? L('جروب إعلانات', 'Announcements group') : L('جروب جديد', 'New group');
    paintGroupAvatar();
    paintGroupMembers();
  }

  function addGroupMember() {
    var name = groupAddName.value.trim();
    if (!name) { groupAddName.focus(); return; }
    if (groupExtra.indexOf(name) === -1) groupExtra.push(name);
    groupSelected[name] = true;
    groupAddName.value = '';
    paintGroupMembers();
  }

  var groupKind = 'normal';

  function createServerGroup(name, members) {
    var ids = [];
    var lookups = [];
    members.forEach(function (n) {
      var direct = state.conversations.filter(function (c) { return c.server && !c.isGroup && c.otherId && c.name === n; })[0];
      if (direct) { ids.push(direct.otherId); return; }
      lookups.push(YoviaApi.users(n).then(function (res) {
        var key = String(n).trim().replace(/^@/, '').toLowerCase();
        var hits = ((res && res.users) || []).filter(function (u) {
          return !u.is_assistant && ((u.username || '').toLowerCase() === key || (u.display_name || '').toLowerCase() === key || u.phone === n);
        });
        if (hits.length !== 1) throw new Error(L('مش لاقي «' + n + '» أو في أكتر من واحد بنفس الاسم', 'Could not find a single person for "' + n + '"'));
        ids.push(hits[0].id);
      }));
    });
    return Promise.all(lookups).then(function () {
      return YoviaApi.createGroup({ title: name, member_ids: ids.filter(function (v, i, a) { return a.indexOf(v) === i; }), only_admins_post: groupKind === 'announcement' });
    }).then(function (res) {
      return hydrate().then(function () {
        window.location.hash = '#/chat/' + res.conversation_id;
        toast(L('الجروب اتعمل', 'Group created'));
      });
    }).catch(function (e) { toast(e.message || L('مش قادر أعمل الجروب', 'Could not create the group')); });
  }

  function createGroupNow() {
    var name = groupNameEl.value.trim();
    var members = Object.keys(groupSelected);
    if (!name) { groupNameEl.focus(); toast('اكتب اسم الجروب'); return; }
    if (!members.length) { toast('اختار عضو واحد على الأقل'); return; }
    if (server.on && window.YoviaApi && YoviaApi.token()) { createServerGroup(name, members); return; }
    var conv = {
      id: uid(),
      name: name,
      isGroup: true,
      photo: draftGroupPhoto || null,
      members: members,
      messages: [],
      unread: 0,
      updatedAt: Date.now()
    };
    state.conversations.push(conv);
    save();
    renderList();
    window.location.hash = '#/chat/' + conv.id;
    toast('الجروب اتعمل');
  }

  function renderGroupInfo(id) {
    var conv = find(id);
    var body = document.getElementById('groupinfo-body');
    var title = document.getElementById('groupinfo-title');
    if (!conv || !conv.isGroup) {
      title.textContent = L('الجروب', 'Group');
      body.innerHTML = '<div class="detail-note detail-note-top">' + L('الجروب مش موجود.', 'This group does not exist.') + '</div>';
      return;
    }
    title.textContent = conv.name;
    var head =
      '<div class="group-head">' +
        (conv.photo
          ? '<span class="avatar avatar-lg avatar-photo"><img src="' + esc(conv.photo) + '" alt=""></span>'
          : '<span class="avatar avatar-lg avatar-group">' + GROUP_SVG + '</span>') +
        '<div class="group-head-name">' + esc(conv.name) + '</div>' +
        '<div class="group-head-sub" id="gi-sub"></div>' +
      '</div>';
    if (!(server.on && conv.server)) {
      body.innerHTML = head + '<div class="detail-note">' + (window.YoviaApi && YoviaApi.token() ? L('بحمّل...', 'Loading...') : L('مفيش سيرفر لسه.', 'Not connected yet.')) + '</div>';
      return;
    }
    body.innerHTML = head + '<div class="detail-note" id="gi-load">' + L('بحمّل...', 'Loading...') + '</div>';
    YoviaApi.chat(id).then(function (res) {
      if (location.hash !== '#/group/' + id) return;
      var members = (res && res.members) || [];
      var isAdmin = !!(res && res.is_admin);
      conv.isAdmin = isAdmin;
      conv.onlyAdmins = !!(res && res.conversation && res.conversation.only_admins_post);
      document.getElementById('gi-sub').textContent = L('جروب · ' + members.length + ' أعضاء', 'Group · ' + members.length + ' members');
      var html = head.replace('id="gi-sub"></div>', 'id="gi-sub">' + L('جروب · ' + members.length + ' أعضاء', 'Group · ' + members.length + ' members') + '</div>');
      if (isAdmin) {
        html += '<div class="list-section"><div class="section-label">' + L('لينك الدعوة', 'Invite link') + '</div>' +
          '<div class="invite-box" id="gi-invite"><div class="invite-url" id="gi-url">...</div>' +
          '<div class="invite-actions">' +
            '<button class="btn btn-sm" type="button" id="gi-copy">' + L('انسخ اللينك', 'Copy link') + '</button>' +
            (navigator.share ? '<button class="btn btn-sm" type="button" id="gi-share">' + L('شارك', 'Share') + '</button>' : '') +
            '<button class="btn btn-sm btn-ghost" type="button" id="gi-reset">' + L('لينك جديد', 'Reset link') + '</button>' +
          '</div>' +
          '<div class="invite-note">' + L('أي حد معاه اللينك يقدر يدخل الجروب. لو عملت لينك جديد، القديم بيقف.', 'Anyone with the link can join this group. Resetting the link stops the old one.') + '</div></div></div>';
      }
      html += '<div class="list-section"><div class="section-label">' + L('إعدادات الجروب', 'Group settings') + '</div><div class="rows">' +
        '<div class="row"><span class="row-txt"><span class="row-title">' + L('الأدمن بس يبعت رسايل', 'Only admins can send messages') + '</span>' +
        '<span class="row-sub">' + (isAdmin ? L('الباقي يقروا بس', 'Everyone else can only read') : (conv.onlyAdmins ? L('مقفول للإرسال', 'Closed for sending') : L('الكل يقدر يبعت', 'Everyone can send'))) + '</span></span>' +
        '<span class="row-end">' + (isAdmin ? '<button class="switch" type="button" role="switch" aria-checked="' + (conv.onlyAdmins ? 'true' : 'false') + '" data-gs="only-admins"><span class="sr-only"></span></button>' : '') + '</span></div></div></div>' +
        '<div class="list-section"><div class="section-label">' + L('الأعضاء', 'Members') + '</div><div class="rows">' +
        members.map(function (m) {
          var me = server.user && m.user_id === server.user.id;
          return rowHtml(esc(m.display_name || L('عضو', 'Member')) + (me ? ' ' + L('(أنت)', '(you)') : ''),
            m.role === 'admin' ? L('مشرف', 'Admin') : L('عضو', 'Member'));
        }).join('') + '</div></div>' +
        '<div class="list-section"><button class="btn btn-block btn-danger" type="button" id="gi-leave">' + L('اخرج من الجروب', 'Leave group') + '</button></div>';
      body.innerHTML = html;

      var sw = body.querySelector('[data-gs="only-admins"]');
      if (sw) sw.addEventListener('click', function () {
        var next = sw.getAttribute('aria-checked') !== 'true';
        YoviaApi.groupSettings(id, { only_admins_post: next }).then(function (r) {
          conv.onlyAdmins = !!r.only_admins_post;
          sw.setAttribute('aria-checked', conv.onlyAdmins ? 'true' : 'false');
          toast(conv.onlyAdmins ? L('الجروب بقى للأدمن بس', 'Only admins can send now') : L('الكل يقدر يبعت', 'Everyone can send'));
        }).catch(function (e) { toast(e.message || ''); });
      });
      document.getElementById('gi-leave').addEventListener('click', function () {
        if (!window.confirm(L('تخرج من الجروب ده؟', 'Leave this group?'))) return;
        YoviaApi.leaveChat(id).then(function () {
          state.conversations = state.conversations.filter(function (c) { return c.id !== id; });
          save();
          window.location.hash = '#/chats';
          toast(L('خرجت من الجروب', 'You left the group'));
          hydrate().catch(function () {});
        }).catch(function (e) { toast(e.message || L('مش قادر أخرج دلوقتي', 'Could not leave right now')); });
      });
      if (!isAdmin) return;
      var urlEl = document.getElementById('gi-url');
      var link = '';
      function setLink(res) { link = res.url; urlEl.textContent = link; }
      YoviaApi.invite(id).then(setLink).catch(function (e) { urlEl.textContent = e.message || ''; });
      document.getElementById('gi-copy').addEventListener('click', function () {
        if (!link) return;
        var done = function () { toast(L('اتنسخ اللينك', 'Link copied')); };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(link).then(done, function () { toast(link); });
        else toast(link);
      });
      var shareBtn = document.getElementById('gi-share');
      if (shareBtn) shareBtn.addEventListener('click', function () {
        if (link) navigator.share({ title: conv.name, url: link }).catch(function () {});
      });
      document.getElementById('gi-reset').addEventListener('click', function () {
        if (!window.confirm(L('اللينك القديم هيقف. نكمل؟', 'The old link will stop working. Continue?'))) return;
        YoviaApi.resetInvite(id).then(function (res) { setLink(res); toast(L('اتعمل لينك جديد', 'New link created')); })
          .catch(function (e) { toast(e.message || ''); });
      });
    }).catch(function (e) {
      var n = document.getElementById('gi-load');
      if (n) n.textContent = e.message || '';
    });
  }

  function renderJoin(code) {
    var body = document.getElementById('groupinfo-body');
    document.getElementById('groupinfo-title').textContent = L('دعوة جروب', 'Group invite');
    body.innerHTML = '<div class="detail-note detail-note-top">' + L('بحمّل...', 'Loading...') + '</div>';
    YoviaApi.invitePreview(code).then(function (p) {
      if (p.already_member && p.conversation_id) {
        history.replaceState(null, '', location.pathname + location.search + '#/chat/' + p.conversation_id);
        route();
        return;
      }
      body.innerHTML =
        '<div class="group-head">' +
          (p.photo_url ? '<span class="avatar avatar-lg avatar-photo"><img src="' + esc(p.photo_url) + '" alt=""></span>'
            : '<span class="avatar avatar-lg avatar-group">' + GROUP_SVG + '</span>') +
          '<div class="group-head-name">' + esc(p.title || '') + '</div>' +
          '<div class="group-head-sub">' + L('جروب · ' + p.member_count + ' أعضاء', 'Group · ' + p.member_count + ' members') + '</div>' +
        '</div>' +
        '<div class="list-section"><button class="btn btn-block" type="button" id="join-go">' + L('ادخل الجروب', 'Join group') + '</button></div>' +
        '<div class="detail-note" id="join-err" hidden></div>';
      document.getElementById('join-go').addEventListener('click', function () {
        this.disabled = true;
        YoviaApi.joinInvite(code).then(function (res) {
          return hydrate().then(function () {
            history.replaceState(null, '', location.pathname + location.search + '#/chat/' + res.conversation_id);
            route();
            toast(L('دخلت الجروب', 'You joined the group'));
          });
        }).catch(function (e) {
          var n = document.getElementById('join-err');
          n.textContent = e.message || ''; n.hidden = false;
          var b = document.getElementById('join-go'); if (b) b.disabled = false;
        });
      });
    }).catch(function (e) {
      body.innerHTML = '<div class="detail-note detail-note-top" id="join-err">' + esc(e.message || L('اللينك ده مش شغال', 'This invite link does not work')) + '</div>';
    });
  }

  document.getElementById('new-group').addEventListener('click', function () {
    closeSheet();
    groupKind = 'normal';
    window.location.hash = '#/group/new';
  });
  document.getElementById('new-announcement').addEventListener('click', function () {
    closeSheet();
    groupKind = 'announcement';
    window.location.hash = '#/group/new';
  });
  document.getElementById('group-add').addEventListener('click', addGroupMember);
  groupAddName.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); addGroupMember(); }
  });
  document.getElementById('group-create').addEventListener('click', createGroupNow);

  document.querySelector('#view-thread .thread-id').addEventListener('click', function () {
    var conv = find(currentId);
    if (conv && conv.isGroup) window.location.hash = '#/group/' + conv.id;
  });

  /* ================= pictures ================= */

  var fileProfile = document.getElementById('file-profile');
  var fileGroup = document.getElementById('file-group');
  var filePhoto = document.getElementById('file-photo');
  var lightbox = document.getElementById('lightbox');
  var lightboxImg = document.getElementById('lightbox-img');
  var groupAvatarBtn = document.getElementById('group-avatar');
  var draftGroupPhoto = null;

  function readImageFile(file, max, cb) {
    var reader = new FileReader();
    reader.onload = function () {
      var img = new Image();
      img.onload = function () {
        var scale = Math.min(1, max / Math.max(img.width, img.height));
        var w = Math.round(img.width * scale);
        var h = Math.round(img.height * scale);
        var canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        var url;
        try { url = canvas.toDataURL('image/jpeg', 0.72); } catch (err) { url = reader.result; }
        cb(url, w, h);
      };
      img.onerror = function () { cb(null); };
      img.src = reader.result;
    };
    reader.onerror = function () { cb(null); };
    reader.readAsDataURL(file);
  }

  function readAvatarFile(file, cb) {
    var reader = new FileReader();
    reader.onload = function () {
      var img = new Image();
      img.onload = function () {
        var side = Math.min(img.width, img.height);
        var size = 320;
        var canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        canvas.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
        var url;
        try { url = canvas.toDataURL('image/jpeg', 0.8); } catch (err) { url = reader.result; }
        cb(url);
      };
      img.onerror = function () { cb(null); };
      img.src = reader.result;
    };
    reader.onerror = function () { cb(null); };
    reader.readAsDataURL(file);
  }

  function renderProfileAvatar() {
    var el = document.getElementById('profile-avatar');
    if (!el) return;
    var photo = state.profile && state.profile.photo;
    el.innerHTML = '';
    el.classList.toggle('avatar-photo', !!photo);
    if (photo) {
      var img = document.createElement('img');
      img.src = photo;
      img.alt = '';
      el.appendChild(img);
    } else {
      el.textContent = 'ي';
    }
  }

  function paintGroupAvatar() {
    if (!groupAvatarBtn) return;
    groupAvatarBtn.innerHTML = '';
    groupAvatarBtn.classList.toggle('avatar-photo', !!draftGroupPhoto);
    if (draftGroupPhoto) {
      var img = document.createElement('img');
      img.src = draftGroupPhoto;
      img.alt = '';
      groupAvatarBtn.appendChild(img);
    } else {
      groupAvatarBtn.innerHTML = GROUP_SVG;
    }
  }

  function openLightbox(src) {
    lightboxImg.src = src;
    lightbox.hidden = false;
  }

  function closeLightbox() {
    lightbox.hidden = true;
    lightboxImg.src = '';
  }

  function sendImage(file) {
    var conv = find(currentId);
    if (!conv) return;
    if (file.size > 4 * 1024 * 1024) { toast('الصورة أكبر من 4 ميجا، جرب صورة أصغر'); return; }
    if (server.on && conv.server && window.YoviaApi) {
      toast('بتبعت الصورة…');
      YoviaApi.sendImage(conv.id, file, '', replyTarget ? replyTarget.id : null).then(function () {
        clearReplyTarget();
        return loadMessages(conv, true);
      }).catch(function (err) {
        toast((err && err.message) || 'الصورة ما اتبعتتش');
      });
      return;
    }
    readImageFile(file, 900, function (url) {
      if (!url) { toast('الصورة مش اتقريت'); return; }
      conv.messages.push({ id: uid(), text: '', dir: 'out', ts: Date.now(), image: url });
      conv.updatedAt = Date.now();
      conv.unread = 0;
      if (!save()) {
        conv.messages.pop();
        return;
      }
      renderThread(conv);
      scrollThread();
      renderList();
    });
  }

  document.getElementById('profile-photo-btn').addEventListener('click', function () { fileProfile.click(); });
  document.getElementById('profile-avatar').addEventListener('click', function () { fileProfile.click(); });
  fileProfile.addEventListener('change', function () {
    var file = fileProfile.files && fileProfile.files[0];
    fileProfile.value = '';
    if (!file) return;
    readAvatarFile(file, function (url) {
      if (!url) { toast('الصورة مش اتقريت'); return; }
      state.profile = state.profile || { photo: null };
      var previous = state.profile.photo;
      state.profile.photo = url;
      if (!save()) { state.profile.photo = previous; return; }
      renderProfileAvatar();
      renderStatus();
      renderList();
      toast('صورة الحساب اتغيرت');
    });
  });

  groupAvatarBtn.addEventListener('click', function () { fileGroup.click(); });
  fileGroup.addEventListener('change', function () {
    var file = fileGroup.files && fileGroup.files[0];
    fileGroup.value = '';
    if (!file) return;
    readAvatarFile(file, function (url) {
      if (!url) { toast('الصورة مش اتقريت'); return; }
      draftGroupPhoto = url;
      paintGroupAvatar();
    });
  });

  function fileSizeText(bytes) {
    var n = Number(bytes) || 0;
    if (n < 1024) return n + ' بايت';
    if (n < 1024 * 1024) return Math.round(n / 1024) + ' كيلو';
    return (n / (1024 * 1024)).toFixed(1) + ' ميجا';
  }

  function fileBadge(name) {
    var parts = String(name || '').split('.');
    var ext = parts.length > 1 ? parts.pop().toUpperCase() : '';
    return ext && ext.length <= 4 ? ext : 'ملف';
  }

  function sendFile(file) {
    var conv = find(currentId);
    if (!conv) return;
    if (!(server.on && conv.server && window.YoviaApi)) {
      toast('المرفقات بتحتاج تكون متوصل بالحساب');
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      toast('الملف أكبر من 4 ميجا، جرب ملف أصغر');
      return;
    }
    toast('بيبعت الملف…');
    YoviaApi.sendFile(conv.id, file, '', replyTarget ? replyTarget.id : null).then(function () {
      clearReplyTarget();
      return loadMessages(conv, true);
    }).catch(function (err) {
      toast((err && err.message) || 'الملف ما اتبعتش');
    });
  }

  document.getElementById('pick-photo').addEventListener('click', function () { filePhoto.click(); });
  filePhoto.addEventListener('change', function () {
    var file = filePhoto.files && filePhoto.files[0];
    filePhoto.value = '';
    if (!file) return;
    if (file.type && file.type.indexOf('image/') === 0) { sendImage(file); return; }
    sendFile(file);
  });

  lightbox.addEventListener('click', closeLightbox);
  document.getElementById('lightbox-close').addEventListener('click', function (e) {
    e.stopPropagation();
    closeLightbox();
  });


  /* ================= server mode: the PHP API (api/) ================= */
  /* Everything below is inactive until a server URL and a token exist, so the
     localStorage demo above keeps working exactly as it did. */

  var server = { on: false, user: null, timer: null };

  /* ---- delivery ticks, read markers, a list that keeps itself current ---- */

  var TICK_ONE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7"/></svg>';
  var TICK_TWO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m2 12.5 4 4 8-8"/><path d="m10 16.5 2 2 9-9"/></svg>';

  function tickNode(m) {
    var el = document.createElement('span');
    el.className = 'tick' + (m.read ? ' is-read' : (m.delivered ? ' is-delivered' : ''));
    el.innerHTML = (m.read || m.delivered) ? TICK_TWO : TICK_ONE;
    el.setAttribute('aria-label', m.read ? 'اتقريت' : (m.delivered ? 'وصلت' : 'اتبعتت'));
    return el;
  }

  var readTimer = null;

  /** Tell the server this thread is open, so unread clears and ticks turn gold. */
  function markRead(conv) {
    if (!conv || !conv.server || !server.on) return;
    conv.unread = 0;
    if (readTimer) clearTimeout(readTimer);
    readTimer = setTimeout(function () {
      YoviaApi.markRead(conv.id).catch(function () {});
    }, 400);
  }

  /** Refresh the list in place so a new message shows up without a reload. */
  function mergeChats(chats) {
    var byId = {};
    state.conversations.forEach(function (c) { byId[c.id] = c; });
    state.conversations = chats.map(function (chat) {
      var conv = byId[chat.id];
      if (!conv) {
        var fresh = convFromChat(chat);
        fresh.muted = !!chat.muted;
        fresh.archived = !!chat.archived;
        return fresh;
      }
      conv.muted = !!chat.muted;
      conv.archived = !!chat.archived;
    conv.onlyAdmins = !!chat.only_admins_post;
    conv.isAdmin = chat.my_role === 'admin';
      conv.otherId = chat.other_user_id || conv.otherId || null;
      conv.name = chat.display_name || chat.title || conv.name;
      conv.isGroup = chat.kind === 'group';
      conv.photo = chat.display_avatar_url || null;
      conv.unread = Number(chat.unread || 0);
      conv.updatedAt = Date.parse(chat.last_at || chat.updated_at) || conv.updatedAt;
      conv.server = true;
      conv.assistant = chat.other_user_id === YoviaApi.YOVIA_ID;
      if (!conv.messages.length && (chat.last_body || chat.last_image_path)) {
        conv.messages = [{
          id: 'last-' + chat.id,
          text: chat.last_body || '',
          dir: (server.user && chat.last_sender_id === server.user.id) ? 'out' : 'in',
          ts: Date.parse(chat.last_at) || conv.updatedAt,
          image: chat.last_image_url || null
        }];
      }
      return conv;
    });
    if (currentId && !find(currentId)) currentId = null;
    save();
    renderList();
  }

  var lastClearAt = 0;

  function pollChats() {
    if (!server.on) return Promise.resolve();
    YoviaApi.blocks().then(function (res) {
      state.blocked = (res && res.blocked) || [];
      var open = find(currentId);
      if (open) { updateBlockedNote(open); }
    }).catch(function () { state.blocked = state.blocked || []; });
    var startedAt = Date.now();
    return YoviaApi.chats().then(function (res) {
      // A response that left before the clear can still carry the old chat.
      if (startedAt < lastClearAt) return;
      mergeChats((res && res.chats) || []);
    }).catch(function () {});
  }

  /* ---- reply, delete a message, clear a chat ---- */

  var msgMenu = document.getElementById('msg-menu');
  var chatMenu = document.getElementById('chat-menu');
  var msgMenuTarget = null;
  var chatMenuTargetId = null;
  var pressTimer = null;
  var suppressThreadClick = false;

  function setReplyTarget(conv, message) {
    replyTarget = {
      id: message.id,
      sender: message.dir === 'out' ? 'أنت' : (message.sender || conv.name),
      text: message.deleted ? 'رسالة اتمسحت' : (message.text || (message.image ? 'صورة' : ''))
    };
    if (replyBarName) replyBarName.textContent = replyTarget.sender;
    if (replyBarText) replyBarText.textContent = replyTarget.text;
    if (replyBar) replyBar.hidden = false;
    composerInput.focus();
  }

  function clearReplyTarget() {
    replyTarget = null;
    if (replyBar) replyBar.hidden = true;
  }

  function openMsgMenu(bubble) {
    var conv = find(currentId);
    if (!conv || !bubble) return;
    var id = bubble.getAttribute('data-msg-id');
    var message = null;
    (conv.messages || []).forEach(function (m) { if (m.id === id) message = m; });
    if (!message) return;
    msgMenuTarget = message;
    var delAll = document.getElementById('msg-delete-all');
    if (delAll) delAll.hidden = message.dir !== 'out';
    var delMe = document.getElementById('msg-delete-me');
    if (delMe) delMe.hidden = !!message.deleted;
    msgMenu.hidden = false;
  }

  function closeMsgMenu() {
    if (msgMenu) msgMenu.hidden = true;
    msgMenuTarget = null;
  }

  function deleteMessage(scope) {
    var conv = find(currentId);
    var message = msgMenuTarget;
    if (!conv || !message) { closeMsgMenu(); return; }
    var finish = function () {
      if (scope === 'all') {
        message.deleted = true;
        message.text = '';
        message.image = null;
        message.read = false;
        message.delivered = false;
      } else {
        conv.messages = conv.messages.filter(function (x) { return x.id !== message.id; });
      }
      closeMsgMenu();
      save();
      if (currentId === conv.id) renderThread(conv);
      renderList();
      toast(scope === 'all' ? 'الرسالة اتمسحت للطرفين' : 'الرسالة اتمسحت عندك');
    };
    if (!conv.server || !server.on) { finish(); return; }
    YoviaApi.deleteMessage(conv.id, message.id, scope).then(finish).catch(function (err) {
      closeMsgMenu();
      toast((err && err.message) || 'مش قادر أمسح الرسالة');
    });
  }

  function clearChat() {
    var conv = find(currentId);
    if (chatMenu) chatMenu.hidden = true;
    if (!conv) return;
    var finish = function () {
      lastClearAt = Date.now();
      state.conversations = state.conversations.filter(function (c) { return c.id !== conv.id; });
      currentId = null;
      save();
      renderList();
      window.location.hash = '#/chats';
      toast('المحادثة اتمسحت عندك');
      pollChats();
    };
    if (!conv.server || !server.on) { finish(); return; }
    YoviaApi.clearChat(conv.id).then(finish).catch(function (err) {
      toast((err && err.message) || 'مش قادر أمسح المحادثة');
    });
  }

  function deleteChat() {
    var conv = find(currentId) || find(chatMenuTargetId);
    if (chatMenu) chatMenu.hidden = true;
    if (!conv) return;
    if (!(conv.server && server.on && window.YoviaApi)) {
      toast('حذف المحادثة بيحتاج تكون متوصل بالحساب');
      return;
    }
    YoviaApi.deleteChat(conv.id).then(function () {
      state.conversations = state.conversations.filter(function (c) { return c.id !== conv.id; });
      currentId = null;
      save();
      renderList();
      window.location.hash = '#/chats';
      toast('المحادثة في سلة المحذوفات، هتفضل 30 يوم');
    }).catch(function (err) {
      toast((err && err.message) || 'مش قادر أحذف المحادثة');
    });
  }

  if (document.getElementById('chat-delete')) {
    document.getElementById('chat-delete').addEventListener('click', deleteChat);
  }

  /* ---------------- the 30-day trash ---------------- */

  function trashRow(kind, id, title, sub) {
    var row = document.createElement('div');
    row.className = 'row';
    var txt = document.createElement('span');
    txt.className = 'row-txt';
    var t = document.createElement('span');
    t.className = 'row-title';
    t.textContent = title;
    var s = document.createElement('span');
    s.className = 'row-sub';
    s.textContent = sub;
    txt.appendChild(t);
    txt.appendChild(s);
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'link';
    btn.textContent = 'استرجع';
    btn.addEventListener('click', function () {
      btn.disabled = true;
      YoviaApi.restoreTrash(kind, id).then(function () {
        toast('رجعت تاني');
        renderTrash();
        if (kind === 'chat') { pollChats(); }
        else { var open = find(currentId); if (open) loadMessages(open, true).catch(function () {}); }
      }).catch(function (err) {
        btn.disabled = false;
        toast((err && err.message) || 'مش قادر أرجّعها');
      });
    });
    row.appendChild(txt);
    row.appendChild(btn);
    return row;
  }

  function trashSection(label, rows) {
    var wrap = document.createElement('div');
    wrap.className = 'list-section';
    var head = document.createElement('div');
    head.className = 'section-label';
    head.textContent = label;
    var box = document.createElement('div');
    box.className = 'rows';
    rows.forEach(function (r) { box.appendChild(r); });
    wrap.appendChild(head);
    wrap.appendChild(box);
    return wrap;
  }

  /* ---------------- sounds and vibration ---------------- */

  function sndToneRow(kind, id, name, custom) {
    var cfg = YoviaSounds.get(kind);
    var on = custom ? !!cfg.custom : (!cfg.custom && cfg.tone === id);
    return '<button type="button" class="snd-tone' + (on ? ' is-on' : '') + '" data-snd-tone="' + kind + ':' + id + '">' +
      '<span>' + name + '</span>' +
      '<span class="snd-play" data-snd-play="' + kind + ':' + id + '">سمّع</span>' +
      (on ? '<span class="tick">✓</span>' : '') +
      '</button>';
  }

  function sndSection(kind, title, note) {
    var cfg = YoviaSounds.get(kind);
    var html = '<div class="snd-section"><div class="snd-title">' + title + '</div><div class="rows">';
    YoviaSounds.tones(kind).forEach(function (t) { html += sndToneRow(kind, t.id, t.name, false); });
    if (cfg.custom) html += sndToneRow(kind, 'custom', cfg.customName || 'تسجيلك', true);
    html += '</div>';
    html += '<div class="snd-add">' +
      '<button type="button" class="snd-btn" data-snd-add="' + kind + '">أضف نغمة من جهازك</button>' +
      (cfg.custom ? '<button type="button" class="snd-btn" data-snd-drop="' + kind + '">شيل نغمتك</button>' : '') +
      '</div>';
    html += '<div class="snd-add">' +
      '<button type="button" class="snd-btn' + (cfg.vibration ? ' is-on' : '') + '" data-snd-toggle="' + kind + ':vibration">الاهتزاز: ' + (cfg.vibration ? 'شغال' : 'مقفول') + '</button>' +
      '<button type="button" class="snd-btn' + (cfg.silent ? ' is-on' : '') + '" data-snd-toggle="' + kind + ':silent">صامت: ' + (cfg.silent ? 'شغال' : 'مقفول') + '</button>' +
      '</div>';
    html += '<div class="snd-note">' + note + '</div></div>';
    return html;
  }

  function renderSounds() {
    var body = document.getElementById('sounds-body');
    if (!body || !window.YoviaSounds) return;
    body.innerHTML =
      sndSection('ring', 'نغمة المكالمة', 'بتشتغل لما حد يكلمك أو لما بتكلم حد. الاهتزاز بيشتغل لو المتصفح سامح.') +
      sndSection('notify', 'نغمة الإشعارات', 'بتشتغل لما رسالة توصلك والتطبيق مفتوح. الاهتزاز بيشتغل لو المتصفح سامح.');
  }

  function pickSoundFile(kind) {
    var input = document.createElement('input');
    input.type = 'file';
    input.accept = 'audio/*';
    input.style.display = 'none';
    document.body.appendChild(input);
    input.addEventListener('change', function () {
      var file = input.files && input.files[0];
      document.body.removeChild(input);
      if (!file) return;
      YoviaSounds.addCustom(kind, file).then(function () {
        toast('النغمة اتضافت');
        renderSounds();
      }).catch(function (err) {
        var why = (err && err.message) || '';
        toast(why === 'not audio' ? 'الملف ده مش صوت' : (why === 'too big' ? 'الملف أكبر من 3 ميجا' : 'مش قادر أضيف الملف ده'));
      });
    });
    input.click();
  }

  var soundsBody = document.getElementById('sounds-body');
  if (soundsBody) {
    soundsBody.addEventListener('click', function (e) {
      var el = e.target.closest('[data-snd-play],[data-snd-tone],[data-snd-toggle],[data-snd-add],[data-snd-drop]');
      if (!el || !window.YoviaSounds) return;
      var play = el.getAttribute('data-snd-play');
      if (play) {
        e.stopPropagation();
        var p = play.split(':');
        if (p[1] === 'custom') YoviaSounds.previewCustom(p[0]); else YoviaSounds.preview(p[0], p[1]);
        return;
      }
      var pick = el.getAttribute('data-snd-tone');
      if (pick) {
        var q = pick.split(':');
        if (q[1] === 'custom') YoviaSounds.set(q[0], { custom: true });
        else YoviaSounds.set(q[0], { custom: false, tone: q[1] });
        YoviaSounds.preview(q[0], q[1] === 'custom' ? null : q[1]);
        renderSounds();
        return;
      }
      var tog = el.getAttribute('data-snd-toggle');
      if (tog) {
        var t = tog.split(':');
        var cfg = YoviaSounds.get(t[0]);
        YoviaSounds.set(t[0], t[1] === 'vibration' ? { vibration: !cfg.vibration } : { silent: !cfg.silent });
        renderSounds();
        return;
      }
      var add = el.getAttribute('data-snd-add');
      if (add) { pickSoundFile(add); return; }
      var drop = el.getAttribute('data-snd-drop');
      if (drop) YoviaSounds.removeCustom(drop).then(renderSounds);
    });
  }

  function renderTrash() {
    var box = document.getElementById('trash-body');
    if (!box) return;
    box.innerHTML = '';
    if (!(server.on && window.YoviaApi && YoviaApi.token())) {
      var note = document.createElement('div');
      note.className = 'trash-note';
      note.textContent = 'سلة المحذوفات بتحتاج تكون متوصل بالحساب.';
      box.appendChild(note);
      return;
    }
    YoviaApi.trash().then(function (res) {
      var chats = (res && res.chats) || [];
      var msgs = (res && res.messages) || [];
      box.innerHTML = '';
      if (!chats.length && !msgs.length) {
        var empty = document.createElement('div');
        empty.className = 'trash-empty';
        empty.textContent = 'سلة المحذوفات فاضية.';
        box.appendChild(empty);
        return;
      }
      if (msgs.length) {
        box.appendChild(trashSection('رسايل محذوفة', msgs.map(function (m) {
          var when = timeOf(Date.parse(m.deleted_at) || Date.now());
          var what = m.preview || 'رسالة';
          return trashRow('message', m.id, m.chat_name || 'محادثة', what + ' · اتحذفت ' + when);
        })));
      }
      if (chats.length) {
        box.appendChild(trashSection('محادثات محذوفة', chats.map(function (c) {
          var when = timeOf(Date.parse(c.deleted_at) || Date.now());
          return trashRow('chat', c.id, c.chat_name || 'محادثة', 'اتحذفت ' + when + ' · الرسايل زي ما هي');
        })));
      }
    }).catch(function (err) {
      box.innerHTML = '';
      var bad = document.createElement('div');
      bad.className = 'trash-note';
      bad.textContent = (err && err.message) || 'مش قادر أفتح سلة المحذوفات';
      box.appendChild(bad);
    });
  }

  if (document.getElementById('account-delete')) {
    document.getElementById('account-delete').addEventListener('click', function () {
      var sure = window.confirm('حسابك هيتحذف ويختفي، وتقدر ترجعه خلال 30 يوم. نكمل؟');
      if (!sure) return;
      YoviaApi.deleteAccount().then(function () {
        YoviaApi.setToken('');
        server.user = null;
        server.on = false;
        state.session = null;
        save();
        showAuth();
        toast('الحساب في سلة المحذوفات 30 يوم');
      }).catch(function (err) {
        toast((err && err.message) || 'مش قادر أحذف الحساب');
      });
    });
  }

  if (msgMenu) {
    document.getElementById('msg-reply').addEventListener('click', function () {
      var conv = find(currentId);
      if (conv && msgMenuTarget) setReplyTarget(conv, msgMenuTarget);
      closeMsgMenu();
    });
    document.getElementById('msg-delete-me').addEventListener('click', function () { deleteMessage('me'); });
    document.getElementById('msg-delete-all').addEventListener('click', function () { deleteMessage('all'); });
    document.getElementById('msg-cancel').addEventListener('click', closeMsgMenu);
    msgMenu.addEventListener('click', function (event) { if (event.target === msgMenu) closeMsgMenu(); });
  }

  function setChatArchived(archived) {
    var conv = find(chatMenuTargetId || currentId);
    if (!conv || !conv.server) { toast('الأرشفة بتحتاج تكون متوصل بالحساب'); return; }
    YoviaApi.archiveChat(conv.id, { archived: archived }).then(function (res) {
      conv.archived = !!(res && res.archived);
      if (chatMenu) { chatMenu.hidden = true; }
      renderList();
      toast(conv.archived ? 'المحادثة اتأرشفت' : 'الأرشفة اتلغت');
    }).catch(function (e) {
      toast((e && e.message) ? e.message : 'مش قادر أأرشف دلوقتي');
    });
  }

  function setChatBlocked(blocked) {
    var conv = find(chatMenuTargetId || currentId);
    if (!conv || !conv.server || !conv.otherId) { toast('الحظر بيحتاج تكون متوصل بالحساب'); return; }
    var task = blocked ? YoviaApi.blockUser(conv.otherId) : YoviaApi.unblockUser(conv.otherId);
    task.then(function () {
      state.blocked = (state.blocked || []).filter(function (id) { return id !== conv.otherId; });
      if (blocked) { state.blocked.push(conv.otherId); }
      if (chatMenu) { chatMenu.hidden = true; }
      toast(blocked ? 'المستخدم اتحظر' : 'الحظر اتلغى');
    }).catch(function (e) {
      toast((e && e.message) ? e.message : 'مش قادر أغيّر الحظر دلوقتي');
    });
  }

  [['chat-block', true], ['chat-unblock', false]].forEach(function (pair) {
    var el = document.getElementById(pair[0]);
    if (el) {
      el.addEventListener('click', function (event) {
        event.preventDefault();
        setChatBlocked(pair[1]);
      });
    }
  });

  [['chat-archive', true], ['chat-unarchive', false]].forEach(function (pair) {
    var el = document.getElementById(pair[0]);
    if (el) {
      el.addEventListener('click', function (event) {
        event.preventDefault();
        setChatArchived(pair[1]);
      });
    }
  });

  function setChatMuted(body) {
    var conv = find(chatMenuTargetId || currentId);
    if (!conv || !conv.server) { toast('الكتم بيحتاج تكون متوصل بالحساب'); return; }
    YoviaApi.muteChat(conv.id, body).then(function (res) {
      conv.muted = !!(res && res.muted);
      if (chatMenu) { chatMenu.hidden = true; }
      renderList();
      toast(conv.muted ? 'المحادثة اتكتمت' : 'الكتم اتلغى');
    }).catch(function (e) {
      toast((e && e.message) ? e.message : 'مش قادر أغيّر الكتم دلوقتي');
    });
  }

  [['chat-mute-8h', { duration: '8h' }], ['chat-mute-1w', { duration: '1w' }],
   ['chat-mute-always', { duration: 'always' }], ['chat-unmute', { muted: false }]].forEach(function (pair) {
    var el = document.getElementById(pair[0]);
    if (el) {
      el.addEventListener('click', function (event) {
        event.preventDefault();
        setChatMuted(pair[1]);
      });
    }
  });

  if (chatMenu) {
    document.getElementById('chat-clear').addEventListener('click', clearChat);
    document.getElementById('chat-menu-cancel').addEventListener('click', function () { chatMenu.hidden = true; });
    chatMenu.addEventListener('click', function (event) { if (event.target === chatMenu) chatMenu.hidden = true; });
  }

  var replyCancelBtn = document.getElementById('reply-cancel');
  if (replyCancelBtn) replyCancelBtn.addEventListener('click', clearReplyTarget);

  threadEl.addEventListener('pointerdown', function (event) {
    var bubble = event.target.closest('.bubble');
    if (!bubble) return;
    if (pressTimer) clearTimeout(pressTimer);
    pressTimer = setTimeout(function () {
      pressTimer = null;
      suppressThreadClick = true;
      setTimeout(function () { suppressThreadClick = false; }, 700);
      openMsgMenu(bubble);
    }, 480);
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (name) {
    threadEl.addEventListener(name, function () {
      if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
    });
  });
  threadEl.addEventListener('contextmenu', function (event) {
    var bubble = event.target.closest('.bubble');
    if (!bubble) return;
    event.preventDefault();
    openMsgMenu(bubble);
  });
  threadEl.addEventListener('click', function (event) {
    if (!suppressThreadClick) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);

  function apiReady() { return typeof window.YoviaApi !== 'undefined'; }

  function convFromChat(chat) {
    var conv = find(chat.id) || { id: chat.id, messages: [] };
    conv.name = chat.display_name || chat.title || 'محادثة';
    conv.isGroup = chat.kind === 'group';
    conv.photo = chat.display_avatar_url || null;
    conv.unread = Number(chat.unread || 0);
    conv.updatedAt = Date.parse(chat.last_at || chat.updated_at) || conv.updatedAt || Date.now();
    conv.server = true;
    conv.assistant = chat.other_user_id === YoviaApi.YOVIA_ID;
    conv.otherId = chat.other_user_id || conv.otherId || null;
    conv.muted = !!chat.muted;
    conv.archived = !!chat.archived;
    if (!conv.messages.length && (chat.last_body || chat.last_image_path)) {
      conv.messages = [{
        id: 'last-' + chat.id,
        text: chat.last_body || '',
        dir: (server.user && chat.last_sender_id === server.user.id) ? 'out' : 'in',
        ts: conv.updatedAt,
        image: chat.last_image_url || null,
        sender: null
      }];
    }
    return conv;
  }

  function hydrate() {
    return YoviaApi.chats().then(function (res) {
      var chats = (res && res.chats) || [];
      var local = state.conversations.filter(function (c) { return !c.server; });
      if (local.length) state.demoConversations = local;
      state.conversations = chats.map(convFromChat);
      server.on = true;
      if (server.user) {
        state.settings.readReceipts = server.user.read_receipts !== false;
        state.settings.lastSeen = server.user.last_seen_visible !== false;
      }
      save();
      renderList();
      loadStatuses();
      return chats;
    });
  }

  function mapServerMessage(m) {
    var mine = server.user ? server.user.id : null;
    return {
          id: m.id,
          event: m.kind === 'event' && m.event ? { type: m.event.type, via: m.event.via || null, name: m.event.actor_name || '', actorId: m.event.actor_id } : null,
          text: m.body || '',
          dir: m.sender_id === mine ? 'out' : 'in',
          ts: Date.parse(m.created_at) || Date.now(),
          sender: m.is_assistant ? ASSISTANT_NAME : (m.sender_name || null),
          image: m.image_url || null,
          file: m.file_url ? { url: m.file_url, name: m.file_name || 'ملف', mime: m.file_mime || '', size: m.file_size || 0 } : null,
          sticker: !!m.sticker,
          deleted: !!m.deleted,
          delivered: !!m.delivered,
          read: !!m.read,
          reply: m.reply ? {
            sender: m.reply.sender,
            text: m.reply.body || '',
            image: !!m.reply.image,
            deleted: !!m.reply.deleted
          } : null
    };
  }

  /* ---------------- search inside one conversation ---------------- */

  var searchBar = document.getElementById('thread-search-bar');
  var searchInput = document.getElementById('thread-search-input');
  var searchResults = document.getElementById('thread-search-results');
  var searchBtn = document.getElementById('thread-search');
  var searchTimer = null;

  function closeSearch() {
    if (searchBar) { searchBar.hidden = true; }
    if (searchResults) { searchResults.hidden = true; searchResults.innerHTML = ''; }
    if (searchInput) { searchInput.value = ''; }
  }

  function highlightMessage(id) {
    var node = threadEl.querySelector('[data-msg-id="' + id + '"]');
    if (!node) return false;
    node.scrollIntoView({ block: 'center' });
    node.classList.add('msg-hit');
    setTimeout(function () { node.classList.remove('msg-hit'); }, 1700);
    return true;
  }

  function jumpToResult(conv, id, createdAt) {
    closeSearch();
    if (highlightMessage(id)) { return; }
    var before = new Date(Date.parse(createdAt) + 1000).toISOString();
    YoviaApi.messagesBefore(conv.id, before, 50).then(function (res) {
      var older = ((res && res.messages) || []).map(mapServerMessage);
      var seen = {};
      conv.messages.forEach(function (m) { seen[m.id] = true; });
      older.forEach(function (m) { if (!seen[m.id]) { conv.messages.push(m); } });
      conv.messages.sort(function (a, b) { return a.ts - b.ts; });
      renderThread(conv);
      if (!highlightMessage(id)) { toast('مش لاقي الرسالة دي في المحادثة'); }
    }).catch(function () { toast('مش قادر أفتح الرسالة دي'); });
  }

  function renderSearchResults(conv, query, rows) {
    if (!searchResults) return;
    searchResults.innerHTML = '';
    if (!rows.length) {
      var empty = document.createElement('div');
      empty.className = 'search-empty';
      empty.textContent = 'مفيش رسايل فيها «' + query + '»';
      searchResults.appendChild(empty);
    } else {
      rows.forEach(function (row) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'search-hit';
        var top = document.createElement('div');
        top.className = 'hit-top';
        var who = document.createElement('span');
        who.textContent = row.sender_name || '';
        var when = document.createElement('span');
        when.textContent = new Date(row.created_at).toLocaleString(langNow() === 'en' ? 'en-GB' : 'ar-EG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
        top.appendChild(who);
        top.appendChild(when);
        var body = document.createElement('div');
        body.className = 'hit-body';
        var text = row.body || '';
        var idx = text.toLowerCase().indexOf(query.toLowerCase());
        if (idx >= 0) {
          body.appendChild(document.createTextNode(text.slice(0, idx)));
          var mark = document.createElement('mark');
          mark.textContent = text.slice(idx, idx + query.length);
          body.appendChild(mark);
          body.appendChild(document.createTextNode(text.slice(idx + query.length)));
        } else {
          body.textContent = text;
        }
        b.appendChild(top);
        b.appendChild(body);
        b.addEventListener('click', function () { jumpToResult(conv, row.id, row.created_at); });
        searchResults.appendChild(b);
      });
    }
    searchResults.hidden = false;
  }

  function runSearch(conv, query) {
    if (!conv || !conv.server || !window.YoviaApi || !YoviaApi.token()) return;
    YoviaApi.searchChat(conv.id, query).then(function (res) {
      renderSearchResults(conv, query, (res && res.messages) || []);
    }).catch(function (e) {
      toast((e && e.message) ? e.message : 'البحث ما اشتغلش');
    });
  }

  if (searchBtn) {
    searchBtn.addEventListener('click', function (event) {
      event.preventDefault();
      var conv = find(currentId);
      if (!conv || !conv.server) { toast('البحث بيحتاج تكون متوصل بالحساب'); return; }
      searchBar.hidden = false;
      searchInput.focus();
    });
  }
  if (searchInput) {
    searchInput.addEventListener('input', function () {
      var conv = find(currentId);
      if (!conv) return;
      var q = searchInput.value.trim();
      if (searchTimer) clearTimeout(searchTimer);
      if (q.length < 2) {
        searchResults.hidden = true;
        searchResults.innerHTML = '';
        return;
      }
      searchTimer = setTimeout(function () { runSearch(conv, q); }, 260);
    });
  }
  if (document.getElementById('thread-search-close')) {
    document.getElementById('thread-search-close').addEventListener('click', closeSearch);
  }

  function updateBlockedNote(conv) {
    var note = document.getElementById('blocked-note');
    if (!note) return;
    var blocked = !!(conv && conv.otherId && state.blocked && state.blocked.indexOf(conv.otherId) !== -1);
    note.hidden = !blocked;
    var closed = !!(conv && conv.isGroup && conv.onlyAdmins && !conv.isAdmin);
    var closedEl = document.getElementById('composer-closed');
    if (closedEl) closedEl.hidden = !closed;
    if (composer) composer.hidden = closed;
  }

  if (document.getElementById('blocked-unblock')) {
    document.getElementById('blocked-unblock').addEventListener('click', function () {
      var conv = find(currentId);
      if (!conv || !conv.otherId) return;
      YoviaApi.unblockUser(conv.otherId).then(function () {
        state.blocked = (state.blocked || []).filter(function (id) { return id !== conv.otherId; });
        updateBlockedNote(conv);
        toast('الحظر اتلغى');
      }).catch(function (e) {
        toast((e && e.message) ? e.message : 'مش قادر ألغي الحظر دلوقتي');
      });
    });
  }

  function loadMessages(conv, quiet) {
    return YoviaApi.messages(conv.id).then(function (res) {
      var known = conv.seenIds || (conv.seenIds = {});
      var wasLoaded = !!conv.loaded;
      (conv.messages || []).forEach(function (m) { known[m.id] = 1; });
      conv.messages = ((res && res.messages) || []).map(mapServerMessage);
      var arrived = conv.messages.filter(function (m) { return m.dir === 'in' && !m.event && !known[m.id]; });
      conv.messages.forEach(function (m) { known[m.id] = 1; });
      if (wasLoaded && arrived.length && window.YoviaSounds && !document.hidden) YoviaSounds.ping();
      conv.peer = (res && res.peer) || null;
      conv.loaded = true;
      var lastReal = lastMessage(conv);
      if (lastReal) conv.updatedAt = lastReal.ts;
      save();
      if (currentId === conv.id) {
        renderThread(conv);
        if (!quiet) scrollThread();
        if (!document.hidden) markRead(conv);
      }
      renderList();
    }).catch(function (err) {
      if (!quiet) toast(err.message || 'مش قادر أجيب الرسايل');
      throw err;
    });
  }

  function connectServer() {
    var urlEl = document.getElementById('api-url');
    var passEl = document.getElementById('api-password');
    var errEl = document.getElementById('api-err');
    var url = (urlEl.value || '').trim();
    var pass = passEl.value || '';

    function fail(msg) { errEl.textContent = msg; errEl.hidden = false; }
    errEl.hidden = true;

    if (!apiReady()) { fail('مكتبة الاتصال مش محمّلة'); return; }
    if (!url) { fail('اكتب رابط السيرفر الأول'); return; }
    if (digitsOf(authPhone.value).length < 8) { fail('اكتب رقم موبايل صح'); return; }
    if (pass.length < 6) { fail('الباسورد لازم 6 حروف على الأقل'); return; }

    var phone = '+' + digitsOf(authCc.value) + digitsOf(authPhone.value);
    YoviaApi.setBase(url);

    YoviaApi.login({ phone: phone, password: pass }).catch(function (err) {
      if (err.status === 401) {
        return YoviaApi.register({ phone: phone, password: pass, display_name: phone });
      }
      throw err;
    }).then(function (res) {
      YoviaApi.setToken(res.token);
      server.user = res.user;
      return hydrate();
    }).then(function () {
      state.session = {
        phone: phone,
        display_name: (server.user && server.user.display_name) || '',
        username: (server.user && server.user.username) || '',
        id: (server.user && server.user.id) || '',
        at: Date.now(),
        server: true
      };
      save();
      auth.hidden = true;
      toast('متوصل بالسيرفر');
      startServerPoll();
      if (window.YoviaPush) window.YoviaPush.enable({ token: YoviaApi.token(), base: YoviaApi.base() });
      route();
    }).catch(function (err) {
      YoviaApi.setToken('');
      fail(err.message || 'مش قادر أوصل للسيرفر');
    });
  }

  function startServerPoll() {
    if (server.timer) clearInterval(server.timer);
    var tick = 0;
    server.timer = setInterval(function () {
      if (!server.on || document.hidden) return;
      tick++;
      var conv = currentId ? find(currentId) : null;
      if (conv && conv.server) loadMessages(conv, true).catch(function () {});
      if (conv && conv.server) pollTyping(conv);
      if (tick % 2 === 0) pollChats();
      if (tick % 10 === 0) loadStatuses();
    }, 3000);
  }

  function bootServer() {
    var toggle = document.getElementById('auth-server-toggle');
    var panel = document.getElementById('auth-server');
    if (toggle && panel) {
      toggle.addEventListener('click', function () {
        panel.hidden = !panel.hidden;
        if (!panel.hidden) {
          document.getElementById('api-url').value = YoviaApi.base() || '';
          document.getElementById('api-url').focus();
        }
      });
    }
    var connect = document.getElementById('api-connect');
    if (connect) connect.addEventListener('click', connectServer);

    if (!apiReady() || !YoviaApi.configured() || !YoviaApi.token()) {
      if (!state.conversations.length && state.demoConversations && state.demoConversations.length) {
        state.conversations = state.demoConversations;
        save();
        renderList();
      }
      // A leftover local-only session from before passwords: sign in again.
      if (state.session && !YoviaApi.token()) {
        state.session = null;
        save();
        showAuth();
      }
      return;
    }

    YoviaApi.me().then(function (res) {
      server.user = res.user;
      ensureDeviceSession();
      if (state.session) {
        state.session.display_name = (res.user && res.user.display_name) || state.session.display_name || '';
        state.session.username = (res.user && res.user.username) || state.session.username || '';
        state.session.phone = (res.user && res.user.phone) || state.session.phone || '';
        save();
      }
      return hydrate();
    }).then(function () {
      server.on = true;
      if (state.session) auth.hidden = true;
      route();   // the first paint can run before /api/me answers, so paint again with the real profile
      startServerPoll();
      startCallPolling();
      if (window.YoviaPush) window.YoviaPush.enable({ token: YoviaApi.token(), base: YoviaApi.base(), quiet: true });
      var conv = currentId ? find(currentId) : null;
      if (conv && conv.server) loadMessages(conv).catch(function () {});
    }).catch(function () {
      server.on = false;
    });
  }


  /* ================= real calls (WebRTC) ================= */

  var callEl = document.getElementById('call-screen');
  var callRemoteEl = document.getElementById('call-remote');
  var callLocalEl = document.getElementById('call-local');
  var callNameEl = document.getElementById('call-name');
  var callStatusEl = document.getElementById('call-status');
  var callAvatarEl = document.getElementById('call-avatar');
  var callAcceptBtn = document.getElementById('call-accept');
  var callDeclineBtn = document.getElementById('call-decline');
  var callHangupBtn = document.getElementById('call-hangup');
  var callMuteBtn = document.getElementById('call-mute');
  var callCamBtn = document.getElementById('call-cam');
  var callSpkBtn = document.getElementById('call-spk');
  var callShareBtn = document.getElementById('call-share');

  var RTC_CONFIG = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };

  // The relay credentials come from the server, never from the page.
  function loadRtcConfig() {
    if (!window.YoviaApi || !YoviaApi.rtcConfig) return Promise.resolve(RTC_CONFIG);
    return YoviaApi.rtcConfig().then(function (res) {
      if (res && res.iceServers && res.iceServers.length) {
        RTC_CONFIG = { iceServers: res.iceServers };
      }
      return RTC_CONFIG;
    }).catch(function () { return RTC_CONFIG; });
  }
  var activeCall = null;
  var callSince = '';   // '' lets the server pick a recent window, so a wrong device clock cannot lose a call
  var callPollTimer = null;

  function callSupported() {
    return !!(window.RTCPeerConnection && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  }

  function setCallStatus(text) { if (callStatusEl) callStatusEl.textContent = text; }

  // jsonb comes back as a JSON string over PDO; normalise it.
  function sigPayload(sig) {
    if (!sig || sig.payload == null) return null;
    if (typeof sig.payload === 'string') {
      try { return JSON.parse(sig.payload); } catch (e) { return null; }
    }
    return sig.payload;
  }

  function callSignal(kind, payload) {
    if (!activeCall || !server.on) return Promise.resolve();
    return YoviaApi.signal({
      conversation_id: activeCall.convId,
      call_id: activeCall.id,
      kind: kind,
      payload: payload || null
    }).catch(function () {});
  }

  function getMedia(withVideo) {
    return navigator.mediaDevices.getUserMedia({
      audio: true,
      video: withVideo ? { facingMode: 'user', width: { ideal: 640 } } : false
    });
  }

  function newPeer() {
    var pc = new RTCPeerConnection(RTC_CONFIG);
    pc.onicecandidate = function (e) {
      if (e.candidate) callSignal('ice', e.candidate.toJSON());
    };
    pc.ontrack = function (e) {
      if (e.streams && e.streams[0]) {
        callRemoteEl.srcObject = e.streams[0];
        callRemoteEl.play().catch(function () {});
      }
    };
    pc.onconnectionstatechange = function () {
      if (!activeCall || activeCall.pc !== pc) return;
      if (pc.connectionState === 'connected') {
        activeCall.answered = true;
        stopPresence();
        setCallStatus('متصل');
      }
      if (pc.connectionState === 'failed') {
        setCallStatus('مش قادرين نوصل الاتصال');
        setTimeout(function () { if (activeCall && activeCall.pc === pc) endCall(true, 'hangup'); }, 1200);
      }
    };
    return pc;
  }

  function flushIce() {
    if (!activeCall || !activeCall.pc || !activeCall.pc.remoteDescription) return;
    var queue = activeCall.iceQueue || [];
    activeCall.iceQueue = [];
    queue.forEach(function (c) { activeCall.pc.addIceCandidate(c).catch(function () {}); });
  }

  function showCallScreen(show) { if (callEl) callEl.hidden = !show; }

  function resetCallButtons(role, incoming) {
    var incomingNow = !!incoming;
    callAcceptBtn.hidden = !incomingNow;
    callDeclineBtn.hidden = !incomingNow;
    callHangupBtn.hidden = incomingNow;
    callMuteBtn.hidden = incomingNow;
    callCamBtn.hidden = incomingNow;
    callMuteBtn.classList.remove('on');
    callCamBtn.classList.remove('on');
    if (callSpkBtn) { callSpkBtn.hidden = incomingNow; callSpkBtn.classList.remove('on'); }
    if (callShareBtn) { callShareBtn.hidden = incomingNow; callShareBtn.classList.remove('on'); }
  }

  function endCall(notify, kind) {
    if (!activeCall) return;
    var c = activeCall;
    activeCall = null;
    if (notify) {
      YoviaApi.signal({ conversation_id: c.convId, call_id: c.id, kind: kind || 'hangup', payload: null }).catch(function () {});
    }
    try { if (c.pc) c.pc.close(); } catch (e) {}
    try { if (c.stream) c.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
    stopPresence();
    if (window.YoviaSounds) YoviaSounds.stopRing();
    if (c.screenStream) { try { c.screenStream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {} }
    callRemoteEl.srcObject = null;
    callLocalEl.srcObject = null;
    callLocalEl.hidden = true;
    showCallScreen(false);
    setCallStatus('بيتصل…');
  }

  var presenceTimer = null;

  function stopPresence() {
    if (presenceTimer) { clearInterval(presenceTimer); presenceTimer = null; }
  }

  // While a call is waiting to be answered the screen says "ringing" when the
  // other side is around and "connecting" when they are not, and it keeps
  // asking so the words follow their presence instead of freezing.
  function watchPresence(convId) {
    stopPresence();
    var tick = function () {
      if (!activeCall || activeCall.convId !== convId || activeCall.answered) { stopPresence(); return; }
      YoviaApi.presence(convId).then(function (res) {
        if (!activeCall || activeCall.convId !== convId || activeCall.answered) { stopPresence(); return; }
        setCallStatus(res && res.reachable ? 'يرن' : 'يتصل');
      }).catch(function () {});
    };
    tick();
    presenceTimer = setInterval(tick, 2000);
  }

  function beginCall(conv, withVideo) {
    if (activeCall) { toast('فيه مكالمة شغالة'); return; }
    if (!callSupported()) { toast('المتصفح ده مش بيدعم المكالمات'); return; }
    activeCall = {
      id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      convId: conv.id,
      role: 'caller',
      video: !!withVideo,
      iceQueue: []
    };
    callNameEl.textContent = conv.name || 'مكالمة';
    callAvatarEl.textContent = (conv.name || 'ي').charAt(0);
    resetCallButtons('caller', false);
    setCallStatus('يتصل');
    showCallScreen(true);
    watchPresence(conv.id);
    if (window.YoviaSounds) YoviaSounds.ring();

    loadRtcConfig().then(function () { return getMedia(withVideo); }).then(function (stream) {
      if (!activeCall) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
      activeCall.stream = stream;
      callLocalEl.srcObject = stream;
      callLocalEl.hidden = !withVideo;
      var pc = newPeer();
      activeCall.pc = pc;
      stream.getTracks().forEach(function (t) { pc.addTrack(t, stream); });
      return pc.createOffer().then(function (offer) {
        return pc.setLocalDescription(offer);
      }).then(function () {
        return callSignal('offer', {
          sdp: pc.localDescription.sdp,
          type: pc.localDescription.type,
          video: !!withVideo
        });
      });
    }).catch(function (err) {
      toast('مش قادر أفتح المايك أو الكاميرا: ' + ((err && err.message) || ''));
      endCall(true, 'hangup');
    });
  }

  function acceptCall() {
    if (!activeCall || activeCall.role !== 'callee' || !activeCall.offer) return;
    var withVideo = !!activeCall.video;
    if (window.YoviaSounds) YoviaSounds.stopRing();
    resetCallButtons('callee', false);
    setCallStatus('بيوصل…');
    loadRtcConfig().then(function () { return getMedia(withVideo); }).then(function (stream) {
      if (!activeCall) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
      activeCall.stream = stream;
      callLocalEl.srcObject = stream;
      callLocalEl.hidden = !withVideo;
      var pc = newPeer();
      activeCall.pc = pc;
      stream.getTracks().forEach(function (t) { pc.addTrack(t, stream); });
      return pc.setRemoteDescription({ type: 'offer', sdp: activeCall.offer.sdp })
        .then(function () { return pc.createAnswer(); })
        .then(function (answer) { return pc.setLocalDescription(answer); })
        .then(function () {
          flushIce();
          return callSignal('answer', { sdp: pc.localDescription.sdp, type: pc.localDescription.type });
        });
    }).catch(function (err) {
      toast('مش قادر أفتح المايك أو الكاميرا: ' + ((err && err.message) || ''));
      endCall(true, 'decline');
    });
  }

  function incomingCall(sig) {
    if (activeCall) return;
    var conv = find(sig.conversation_id) || { id: sig.conversation_id, name: 'مكالمة' };
    var payload = sigPayload(sig) || {};
    activeCall = {
      id: sig.call_id,
      convId: sig.conversation_id,
      role: 'callee',
      video: !!payload.video,
      offer: payload,
      iceQueue: []
    };
    callNameEl.textContent = conv.name || 'مكالمة';
    callAvatarEl.textContent = (conv.name || 'ي').charAt(0);
    resetCallButtons('callee', true);
    setCallStatus(activeCall.video ? 'مكالمة فيديو جاية' : 'مكالمة جاية');
    showCallScreen(true);
    if (window.YoviaSounds) YoviaSounds.ring();
  }

  function handleSignal(sig) {
    if (sig.kind === 'offer') {
      if (!activeCall) { incomingCall(sig); return; }
      if (sig.call_id !== activeCall.id) return;
      // The other side changed the call (turned a camera on, started sharing
      // a screen). Answer the new offer so the extra video reaches this end.
      var pc2 = activeCall.pc;
      var rePayload = sigPayload(sig) || {};
      if (!pc2 || !rePayload.sdp) return;
      if (rePayload.video) activeCall.video = true;
      pc2.setRemoteDescription({ type: 'offer', sdp: rePayload.sdp })
        .then(function () { flushIce(); return pc2.createAnswer(); })
        .then(function (answer) { return pc2.setLocalDescription(answer); })
        .then(function () {
          return callSignal('answer', { sdp: pc2.localDescription.sdp, type: pc2.localDescription.type });
        })
        .catch(function () {});
      return;
    }
    if (!activeCall || sig.call_id !== activeCall.id) {
      return;
    }
    if (sig.kind === 'answer' && activeCall.pc) {
      var answerPayload = sigPayload(sig) || {};
      activeCall.pc.setRemoteDescription({ type: 'answer', sdp: answerPayload.sdp })
        .then(flushIce)
        .catch(function () {});
      return;
    }
    if (sig.kind === 'ice') {
      var cand = sigPayload(sig);
      if (activeCall.pc && activeCall.pc.remoteDescription) {
        activeCall.pc.addIceCandidate(cand).catch(function () {});
      } else {
        (activeCall.iceQueue = activeCall.iceQueue || []).push(cand);
      }
      return;
    }
    if (sig.kind === 'decline' || sig.kind === 'hangup') {
      endCall(false);
      toast(sig.kind === 'decline' ? 'المكالمة اترفضت' : 'المكالمة اتقفلت');
    }
  }

  function pollCallSignals() {
    if (!server.on || document.hidden) return;
    YoviaApi.signals(callSince).then(function (res) {
      var list = (res && res.signals) || [];
      list.forEach(function (sig) {
        callSince = sig.created_at;
        handleSignal(sig);
      });
    }).catch(function () {});
  }

  function startCallPolling() {
    if (callPollTimer) clearInterval(callPollTimer);
    callPollTimer = setInterval(pollCallSignals, 2000);
  }

  if (callAcceptBtn) callAcceptBtn.addEventListener('click', acceptCall);
  if (callDeclineBtn) callDeclineBtn.addEventListener('click', function () { endCall(true, 'decline'); });
  if (callHangupBtn) callHangupBtn.addEventListener('click', function () { endCall(true, 'hangup'); });
  if (callMuteBtn) callMuteBtn.addEventListener('click', function () {
    if (!activeCall || !activeCall.stream) return;
    var tracks = activeCall.stream.getAudioTracks();
    var on = !tracks.every(function (t) { return !t.enabled; });
    tracks.forEach(function (t) { t.enabled = !on; });
    callMuteBtn.classList.toggle('on', on);
  });
  /* Ask the other side to accept the tracks we now send. Both ends can do it. */
  function renegotiate() {
    if (!activeCall || !activeCall.pc) return Promise.resolve();
    var pc = activeCall.pc;
    return pc.createOffer().then(function (offer) {
      return pc.setLocalDescription(offer);
    }).then(function () {
      return callSignal('offer', {
        sdp: pc.localDescription.sdp,
        type: pc.localDescription.type,
        video: !!activeCall.video
      });
    }).catch(function () {});
  }

  /* The camera button opens a camera in the middle of a voice call, sends the
     video to the other side, and turns it off again without dropping the call. */
  if (callCamBtn) callCamBtn.addEventListener('click', function () {
    if (!activeCall || !activeCall.stream) return;
    var video = activeCall.stream.getVideoTracks()[0];
    if (video) {
      var turningOn = !video.enabled;
      video.enabled = turningOn;
      callCamBtn.classList.toggle('on', turningOn);
      callLocalEl.hidden = !turningOn;
      if (turningOn) callLocalEl.play().catch(function () {});
      return;
    }
    callCamBtn.classList.add('on');
    getMedia(true).then(function (stream) {
      if (!activeCall) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
      var track = stream.getVideoTracks()[0];
      if (!track) throw new Error('no camera');
      activeCall.stream.addTrack(track);
      activeCall.video = true;
      callLocalEl.srcObject = activeCall.stream;
      callLocalEl.hidden = false;
      callLocalEl.play().catch(function () {});
      if (activeCall.pc) {
        activeCall.videoSender = activeCall.pc.addTrack(track, activeCall.stream);
      }
      return renegotiate();
    }).catch(function (err) {
      callCamBtn.classList.remove('on');
      toast('مش قادر أفتح الكاميرا: ' + ((err && err.message) || ''));
    });
  });

  /* Screen sharing: desktop browsers only. A phone browser has no screen to share. */
  function stopShare() {
    if (!activeCall) return;
    var screen = activeCall.screenStream;
    var camTrack = activeCall.stream && activeCall.stream.getVideoTracks()[0];
    activeCall.screenStream = null;
    activeCall.sharing = false;
    if (callShareBtn) callShareBtn.classList.remove('on');
    if (activeCall.videoSender && camTrack) {
      activeCall.videoSender.replaceTrack(camTrack).then(function () { return renegotiate(); }).catch(function () {});
    }
    if (camTrack) {
      callLocalEl.srcObject = activeCall.stream;
      callLocalEl.hidden = !camTrack.enabled;
    } else {
      callLocalEl.hidden = true;
    }
    if (screen) { try { screen.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {} }
  }

  if (callShareBtn) callShareBtn.addEventListener('click', function () {
    if (!activeCall || !activeCall.pc) return;
    if (activeCall.sharing) { stopShare(); return; }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      toast('المتصفح ده مش بيسمح بمشاركة الشاشة، وده بيشتغل على الكمبيوتر بس');
      return;
    }
    navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }).then(function (screen) {
      if (!activeCall || !activeCall.pc) { screen.getTracks().forEach(function (t) { t.stop(); }); return; }
      var track = screen.getVideoTracks()[0];
      if (!track) throw new Error('no screen');
      activeCall.screenStream = screen;
      activeCall.sharing = true;
      activeCall.video = true;
      if (callShareBtn) callShareBtn.classList.add('on');
      callLocalEl.srcObject = screen;
      callLocalEl.hidden = false;
      callLocalEl.play().catch(function () {});
      track.onended = function () { stopShare(); };
      if (activeCall.videoSender) {
        return activeCall.videoSender.replaceTrack(track).then(function () { return renegotiate(); });
      }
      activeCall.videoSender = activeCall.pc.addTrack(track, screen);
      return renegotiate();
    }).catch(function (err) {
      if (err && err.name === 'NotAllowedError') { toast('مشاركة الشاشة اتلغت'); return; }
      toast('مش قادر أشارك الشاشة: ' + ((err && err.message) || ''));
    });
  });

  /* Speaker: a browser can only pick an output device where setSinkId exists
     (desktop Chrome). On a phone the site cannot move the sound between the
     earpiece and the loudspeaker, so the button says so instead of pretending. */
  if (callSpkBtn) callSpkBtn.addEventListener('click', function () {
    if (!activeCall) return;
    if (typeof callRemoteEl.setSinkId !== 'function') {
      toast('المتصفح ده مش بيسمح نغيّر مخرج الصوت من الموقع، استخدم زرار الصوت في الموبايل');
      return;
    }
    var wantOn = !activeCall.spk;
    navigator.mediaDevices.enumerateDevices().then(function (list) {
      var outs = list.filter(function (d) { return d.kind === 'audiooutput'; });
      var target = '';
      if (wantOn) {
        var spk = outs.filter(function (d) { return /speaker|لاسلكي|external/i.test(d.label || ''); })[0];
        target = spk ? spk.deviceId : (outs.length ? outs[outs.length - 1].deviceId : '');
      }
      return callRemoteEl.setSinkId(target);
    }).then(function () {
      if (!activeCall) return;
      activeCall.spk = wantOn;
      callSpkBtn.classList.toggle('on', wantOn);
    }).catch(function (err) {
      toast('مش قادر أغيّر مخرج الصوت: ' + ((err && err.message) || ''));
    });
  });

  /* public hook for a future backend: YoviaChat.receive({name, text}) */
  window.YoviaChat = {
    receive: receive,
    /* a status arriving from someone else, e.g. YoviaChat.status({name:'مريم', text:'…', bg:'slate'}) */
    status: function (payload) {
      if (!payload || !payload.text) return;
      state.statuses = state.statuses || [];
      state.statuses.push({
        id: uid(),
        name: payload.name || 'محادثة',
        text: payload.text,
        bg: BG_CLASS[payload.bg] ? payload.bg : 'gold',
        ts: Date.now(),
        mine: false
      });
      save();
      renderStatus();
      toast('حالة جديدة من ' + (payload.name || 'حد'));
    },
    state: function () { return JSON.parse(JSON.stringify(state)); },
    reset: function () {
      state = blank();
      save();
      renderList();
      renderStatus();
      renderCalls();
      showAuth();
    }
  };

  /* The service worker caches the shell, so a plain reload can run an old build.
     Compare this build with the one the server ships and take the new one at once. */
  var BUILD = 'v21';

  function checkBuild() {
    if (!window.fetch) return;
    fetch('sw.js?ts=' + Date.now(), { cache: 'no-store' })
      .then(function (res) { return res.ok ? res.text() : ''; })
      .then(function (text) {
        var match = /VERSION\s*=\s*'yovia-chat-([^']+)'/.exec(text || '');
        if (!match || match[1] === BUILD) return;
        try {
          if (sessionStorage.getItem('yovia-build') === match[1]) return;
          sessionStorage.setItem('yovia-build', match[1]);
        } catch (err) {}
        var jobs = [];
        if (window.caches && caches.keys) {
          jobs.push(caches.keys().then(function (keys) {
            return Promise.all(keys.map(function (key) { return caches.delete(key); }));
          }));
        }
        if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
          jobs.push(navigator.serviceWorker.getRegistrations().then(function (regs) {
            return Promise.all(regs.map(function (reg) { return reg.unregister(); }));
          }));
        }
        Promise.all(jobs).catch(function () {}).then(function () { window.location.reload(); });
      })
      .catch(function () {});
  }

  checkBuild();
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) checkBuild();
  });

  var arBtn = document.getElementById('lang-ar');
  var enBtn = document.getElementById('lang-en');
  if (arBtn) arBtn.addEventListener('click', function () { if (window.YC_I18N) YC_I18N.set('ar'); });
  if (enBtn) enBtn.addEventListener('click', function () { if (window.YC_I18N) YC_I18N.set('en'); });
  if (window.YC_I18N) YC_I18N.watch();

  bootServer();
  route();
  if (!state.session) showAuth();
})();
