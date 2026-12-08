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
    return { conversations: [], settings: Object.assign({}, DEFAULTS) };
  }

  function load() {
    try {
      var raw = localStorage.getItem(KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.conversations)) {
          return {
            conversations: parsed.conversations,
            settings: Object.assign({}, DEFAULTS, parsed.settings || {})
          };
        }
      }
    } catch (err) { /* corrupt storage: start clean */ }
    return blank();
  }

  var state = load();

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (err) { /* private mode */ }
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
    detail: document.getElementById('view-detail')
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
  var sheet = document.getElementById('sheet');
  var newName = document.getElementById('new-name');
  var toastEl = document.getElementById('toast');
  var detailTitle = document.getElementById('detail-title');
  var detailBody = document.getElementById('detail-body');
  var clockEl = document.getElementById('clock');

  var currentId = null;
  var filter = '';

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
    return conv.messages.length ? conv.messages[conv.messages.length - 1] : null;
  }

  function preview(conv) {
    var m = lastMessage(conv);
    if (!m) return 'محادثة جديدة';
    return (m.dir === 'out' ? 'أنت: ' : '') + m.text;
  }

  function avatarNode(conv, sizeClass) {
    var el = document.createElement('span');
    el.className = 'avatar ' + sizeClass;
    if (conv.id === ASSISTANT_ID) {
      el.classList.add('avatar-mark');
      var img = document.createElement('img');
      img.src = 'assets/img/logo.svg';
      img.alt = '';
      el.appendChild(img);
    } else {
      el.textContent = (conv.name || '؟').trim().charAt(0);
    }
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

    listEl.innerHTML = '';

    if (!convs.length) {
      listEl.hidden = true;
      emptyEl.hidden = false;
      if (q) {
        emptyTitle.textContent = 'مفيش نتايج';
        emptySub.textContent = 'مفيش محادثة بالاسم ده. تقدر تبدأ واحدة جديدة.';
        emptyCta.textContent = 'ابدأ محادثة جديدة';
      } else {
        emptyTitle.textContent = 'مفيش محادثات لسه';
        emptySub.textContent = 'أول رسالة توصل أو تبعتها هتظهر هنا';
        emptyCta.textContent = 'ابدأ محادثة';
      }
      return;
    }

    emptyEl.hidden = true;
    listEl.hidden = false;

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
      if (conv.unread > 0) {
        var badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = conv.unread > 99 ? '99+' : String(conv.unread);
        end.appendChild(badge);
      }
      li.appendChild(end);

      if (conv.id === currentId) li.classList.add('is-active');

      var go = function () { window.location.hash = '#/chat/' + conv.id; };
      li.addEventListener('click', go);
      li.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); }
      });

      listEl.appendChild(li);
    });
  }

  /* ---------------- thread ---------------- */

  function renderThread(conv) {
    threadName.textContent = conv.name;
    threadStatus.textContent = conv.id === ASSISTANT_ID ? 'متصل دلوقتي' : 'آخر ظهور قريب';
    threadAvatar.innerHTML = '';
    if (conv.id === ASSISTANT_ID) {
      threadAvatar.classList.add('avatar-mark');
      var img = document.createElement('img');
      img.src = 'assets/img/logo.svg';
      img.alt = '';
      threadAvatar.appendChild(img);
    } else {
      threadAvatar.classList.remove('avatar-mark');
      threadAvatar.textContent = (conv.name || '؟').trim().charAt(0);
    }

    threadEl.innerHTML = '';

    if (!conv.messages.length) {
      var hint = document.createElement('div');
      hint.className = 'thread-hint';
      hint.textContent = conv.id === ASSISTANT_ID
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
      var bubble = document.createElement('div');
      bubble.className = 'bubble ' + (m.dir === 'out' ? 'out' : 'in');
      bubble.appendChild(document.createTextNode(m.text));
      var meta = document.createElement('span');
      meta.className = 'meta';
      meta.appendChild(document.createTextNode(timeOf(m.ts)));
      if (m.dir === 'out') {
        meta.insertAdjacentHTML('beforeend',
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m2 12.5 4 4 8-8"/><path d="m10 16.5 2 2 9-9"/></svg>');
      }
      bubble.appendChild(meta);
      threadEl.appendChild(bubble);
    });
  }

  function scrollThread() {
    threadEl.scrollTop = threadEl.scrollHeight;
  }

  /* ---------------- messages ---------------- */

  function addMessage(conv, text, dir) {
    conv.messages.push({ id: uid(), text: text, dir: dir, ts: Date.now() });
    conv.updatedAt = Date.now();
    if (dir === 'in') conv.unread = (conv.unread || 0) + 1;
    save();
    return conv;
  }

  function send(text) {
    var conv = find(currentId);
    if (!conv || !text) return;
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
    addMessage(conv, payload.text, 'in');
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
      if (name === 'thread' || name === 'account' || name === 'detail') {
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

    var tabFor = (name === 'thread' || name === 'account' || name === 'detail') ? 'chats' : name;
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
  }

  function route() {
    var hash = window.location.hash || '#/chats';
    var match;

    if ((match = hash.match(/^#\/chat\/([^/]+)$/))) {
      openThread(decodeURIComponent(match[1]));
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
    else if (hash === '#/status') show('status');
    else if (hash === '#/calls') show('calls');
    else show('chats');
    renderList();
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

  function renderDetail(key) {
    detailTitle.textContent = DETAILS[key] || 'تفاصيل';
    var s = state.settings;
    var html = '';

    if (key === 'account') {
      html = '<div class="list-section"><div class="rows">' +
        rowHtml('الاسم', 'يوسف شنوده') +
        rowHtml('الرقم', '<span dir="ltr">+20 122 901 0082</span>') +
        rowHtml('الاسم المعروض', 'يوسف شنوده') +
        '</div></div>' +
        '<div class="detail-note">تعديل بيانات الحساب هيتضاف لما الحسابات تتوصل.</div>';

    } else if (key === 'privacy') {
      html = '<div class="list-section"><div class="rows">' +
        '<div class="row"><span class="row-txt"><span class="row-title">آخر ظهور</span>' +
        '<span class="row-sub">الناس تشوف آخر مرة فتحت فيها التطبيق</span></span>' +
        '<span class="row-end">' + switchHtml('lastSeen', s.lastSeen) + '</span></div>' +
        '<div class="row"><span class="row-txt"><span class="row-title">علامة القراءة</span>' +
        '<span class="row-sub">تظهر علامتين لما تقرا الرسالة</span></span>' +
        '<span class="row-end">' + switchHtml('readReceipts', s.readReceipts) + '</span></div>' +
        '</div></div>' +
        '<div class="detail-note">الإعدادات دي محفوظة على الجهاز ده بس لحد ما يبقى فيه سيرفر.</div>';

    } else if (key === 'notifications') {
      html = '<div class="list-section"><div class="rows">' +
        '<div class="row"><span class="row-txt"><span class="row-title">كتم الإشعارات</span>' +
        '<span class="row-sub">مش هتظهر رسالة تنبيه لما رسالة توصل</span></span>' +
        '<span class="row-end">' + switchHtml('muted', s.muted) + '</span></div>' +
        '</div></div>';

    } else if (key === 'storage') {
      html = '<div class="list-section"><div class="rows">' +
        rowHtml('المحادثات', state.conversations.length + ' محادثة') +
        rowHtml('الرسايل', countMessages() + ' رسالة') +
        rowHtml('المساحة المستخدمة', bytesLabel(storedBytes())) +
        '</div></div>' +
        '<div class="list-section"><div class="rows">' +
        '<button class="row danger" type="button" id="clear-all"><span class="row-txt">' +
        '<span class="row-title">امسح كل المحادثات</span>' +
        '<span class="row-sub">مش ممكن ترجع تاني</span></span></button>' +
        '</div></div>';

    } else if (key === 'devices') {
      html = '<div class="list-section"><div class="rows">' +
        rowHtml('الجهاز ده', navigator.userAgent.indexOf('Mobile') !== -1 ? 'موبايل · المتصفح الحالي' : 'كمبيوتر · المتصفح الحالي', '<span class="pill">نشط</span>') +
        '</div></div>' +
        '<div class="detail-note">مفيش أجهزة تانية مربوطة. ربط الأجهزة هيتضاف مع الحسابات.</div>';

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
        rowHtml('خطتك الحالية', 'FREE', '<span class="pill">FREE</span>') +
        rowHtml('الجواهر', '0') +
        '</div></div>' +
        '<div class="detail-note">الخطط والجواهر هتتوصل بحساب يوفيا بعدين.</div>';

    } else if (key === 'help') {
      html = '<div class="detail-note detail-note-top">لو حصلت مشكلة في يوفيا شات، اكتبها هنا وهتتحول لتذكرة لما الدعم يتوصل.</div>' +
        '<div class="list-section"><div class="rows">' +
        '<button class="row" type="button" data-toast="الدعم لسه مش متوصل"><span class="row-txt">' +
        '<span class="row-title">كلّم الدعم</span><span class="row-sub">قريب</span></span></button>' +
        '</div></div>';

    } else if (key === 'logout') {
      html = '<div class="detail-note detail-note-top">مفيش حسابات مربوطة بالتطبيق لسه. تسجيل الخروج هنا بيمسح المحادثات المحفوظة على الجهاز ده.</div>' +
        '<div class="list-section"><div class="rows">' +
        '<button class="row danger" type="button" id="do-logout"><span class="row-txt">' +
        '<span class="row-title">امسح البيانات واخرج</span></span></button>' +
        '</div></div>';
    }

    detailBody.innerHTML = html;
  }

  function countMessages() {
    return state.conversations.reduce(function (total, c) { return total + c.messages.length; }, 0);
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
      state.settings[key] = !state.settings[key];
      setting.setAttribute('aria-checked', state.settings[key] ? 'true' : 'false');
      save();
      return;
    }

    if (event.target.closest('#clear-all')) {
      state.conversations = [];
      save();
      toast('اتمسحت كل المحادثات');
      window.location.hash = '#/chats';
      renderList();
      return;
    }

    if (event.target.closest('#do-logout')) {
      state = blank();
      save();
      toast('تم المسح');
      window.location.hash = '#/chats';
      renderList();
      return;
    }
  });

  document.getElementById('new-chat').addEventListener('click', openSheet);
  emptyCta.addEventListener('click', function () {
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
  document.getElementById('thread-more').addEventListener('click', function () {
    toast('خيارات المحادثة هتتضاف بعدين');
  });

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
    var conv = openOrCreate(name);
    closeSheet();
    window.location.hash = '#/chat/' + conv.id;
  }
  document.getElementById('create-chat').addEventListener('click', createFromInput);
  newName.addEventListener('keydown', function (event) {
    if (event.key === 'Enter') { event.preventDefault(); createFromInput(); }
  });

  searchEl.addEventListener('input', function () {
    filter = searchEl.value;
    renderList();
  });

  composer.addEventListener('submit', function (event) {
    event.preventDefault();
    var text = composerInput.value.trim();
    if (!text) return;
    send(text);
    composerInput.value = '';
  });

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

  /* public hook for a future backend: YoviaChat.receive({name, text}) */
  window.YoviaChat = {
    receive: receive,
    state: function () { return JSON.parse(JSON.stringify(state)); },
    reset: function () { state = blank(); save(); renderList(); }
  };

  route();
})();
