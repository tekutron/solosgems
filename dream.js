// Solo (dream.html): one chat. The first message goes to /api/dream as
// mode "dream" (Solo's full answer shape); every later one as mode "talk"
// with the conversation so far. Replies stream back as server-sent events
// from Workers AI. Signed out, nothing is saved. Signed in (the same accounts
// as Octane), the server keeps each conversation and a short memory note
// under the account; the page restores the newest conversation on load and
// passes its id back with each message.
(function () {
  "use strict";
  var form = document.getElementById("dr-form");
  var q = document.getElementById("dr-q");
  var go = document.getElementById("dr-go");
  var reset = document.getElementById("dr-new");
  var status = document.getElementById("dr-status");
  var thread = document.getElementById("dr-thread");
  var save = document.getElementById("dr-save");
  // Everything shown (for Save conversation), and the recent turns sent to Solo.
  var log = [];
  var talk = [];
  var MAX_TALK = 16;
  var SHOW_LAST = 30;
  // The saved conversation this page is showing (signed in only).
  var convo = "";
  var me = null;
  var busy = false;

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // Same safe formatting as herald.js: **bold**, `code`, lists, paragraphs.
  function inline(parent, text) {
    var parts = text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\s][^*\n]*\*)/);
    parts.forEach(function (part) {
      if (/^`[^`]+`$/.test(part)) parent.appendChild(el("code", null, part.slice(1, -1)));
      else if (/^\*\*[^*]+\*\*$/.test(part)) parent.appendChild(el("strong", null, part.slice(2, -2)));
      else if (/^\*[^*]+\*$/.test(part)) parent.appendChild(el("em", null, part.slice(1, -1)));
      else if (part) parent.appendChild(document.createTextNode(part));
    });
  }

  function render(body, text) {
    body.innerHTML = "";
    // Markdown headings ("## Wild storm") show as bold section titles.
    text = text.replace(/^#{1,4}\s+(.+?)\s*#*$/gm, "**$1**");
    // Fenced code blocks (the last may still be streaming in) show in a
    // short scrolling box with Copy; a whole HTML page also gets Run (in a
    // sandboxed frame) and Save app. Everything else is paragraphs and lists.
    var parts = text.split(/```([^\n]*)\n([\s\S]*?)(?:\n```|$)/);
    for (var k = 0; k < parts.length; k += 3) {
      prose(body, parts[k]);
      if (k + 2 < parts.length) body.appendChild(codeBox(parts[k + 1].trim(), parts[k + 2]));
    }
  }

  // The preview frame is sandboxed without our origin, where localStorage
  // throws; give it an in-memory stand-in. Saved apps get the real thing.
  var SHIM = "<script>(function(){function mk(){var m={};return{getItem:function(k){return k in m?m[k]:null},setItem:function(k,v){m[k]=String(v)},removeItem:function(k){delete m[k]},clear:function(){m={}},key:function(i){return Object.keys(m)[i]||null},get length(){return Object.keys(m).length}}}" +
    "['localStorage','sessionStorage'].forEach(function(n){try{window[n].getItem('x')}catch(e){Object.defineProperty(window,n,{value:mk(),configurable:true})}})})()<\/script>";
  function withShim(code) {
    return /<head[^>]*>/i.test(code) ? code.replace(/<head[^>]*>/i, function (h) { return h + SHIM; }) : SHIM + code;
  }

  function codeBox(lang, code) {
    var box = el("div", "dr-codebox");
    var bar = el("div", "dr-codebar");
    var isApp = /^html?$/i.test(lang) && /<(!doctype|html|body|script)/i.test(code);
    bar.appendChild(el("span", "dr-lang", lang || "code"));
    function btn(label, fn) {
      var b = el("button", "dr-copy", label);
      b.type = "button";
      b.addEventListener("click", function () { fn(b); });
      bar.appendChild(b);
      return b;
    }
    btn("Copy", function (b) {
      navigator.clipboard.writeText(code).then(function () { b.textContent = "Copied"; }, function () {});
    });
    var frame = null;
    if (isApp) {
      btn("Run", function (b) {
        if (frame) { frame.remove(); frame = null; b.textContent = "Run"; return; }
        frame = el("iframe", "dr-app");
        frame.setAttribute("sandbox", "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads");
        frame.setAttribute("title", "App preview");
        frame.srcdoc = withShim(code);
        box.appendChild(frame);
        b.textContent = "Close app";
      });
      btn("Save app", function () {
        var t = (code.match(/<title>([^<]{1,60})<\/title>/i) || [])[1] || "solo-app";
        var a = el("a");
        a.href = URL.createObjectURL(new Blob([code], { type: "text/html" }));
        a.download = t.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") + ".html";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
      });
    }
    box.appendChild(bar);
    var pre = el("pre", "dr-code");
    pre.appendChild(el("code", null, code));
    box.appendChild(pre);
    return box;
  }

  // Lines are grouped into runs: a bold title on its own line, bullet or
  // numbered lists, "> " callouts, "|" tables, and plain paragraphs, so a
  // heading followed straight by a list still renders as both.
  function prose(body, text) {
    var kind = function (l) {
      if (!l.trim()) return "gap";
      if (/^\s*([-*\u2022]|\d+[.)])\s+/.test(l)) return "li";
      if (/^\s*>/.test(l)) return "quote";
      if (/^\s*\|.*\|\s*$/.test(l)) return "table";
      if (/^\s*\*\*[^*]+\*\*:?\s*$/.test(l)) return "head";
      return "p";
    };
    var runs = [];
    text.split("\n").forEach(function (l) {
      var k = kind(l), last = runs[runs.length - 1];
      if (k === "head" || k === "gap" || !last || last.k !== k) runs.push({ k: k, lines: [l] });
      else last.lines.push(l);
    });
    runs.forEach(function (r) {
      if (r.k === "gap") return;
      if (r.k === "head") { var h = el("h3", "dr-h"); inline(h, r.lines[0].trim().replace(/^\*\*|\*\*:?$/g, "")); body.appendChild(h); return; }
      if (r.k === "li") {
        var list = el(/^\s*\d/.test(r.lines[0]) ? "ol" : "ul");
        r.lines.forEach(function (l) {
          var li = el("li");
          if (/^\s{2,}/.test(l)) li.className = "dr-sub";
          inline(li, l.replace(/^\s*([-*\u2022]|\d+[.)])\s+/, ""));
          list.appendChild(li);
        });
        body.appendChild(list);
        return;
      }
      if (r.k === "quote") {
        var q = el("blockquote", "dr-callout");
        r.lines.forEach(function (l, j) { if (j) q.appendChild(el("br")); inline(q, l.replace(/^\s*>\s?/, "")); });
        body.appendChild(q);
        return;
      }
      if (r.k === "table") {
        var wrap = el("div", "dr-tablewrap"), t = el("table", "dr-table");
        r.lines.filter(function (l) { return !/^\s*\|[\s:|-]+\|\s*$/.test(l); }).forEach(function (l, j) {
          var tr = el("tr");
          l.trim().replace(/^\||\|$/g, "").split("|").forEach(function (c) { var td = el(j ? "td" : "th"); inline(td, c.trim()); tr.appendChild(td); });
          t.appendChild(tr);
        });
        wrap.appendChild(t);
        body.appendChild(wrap);
        return;
      }
      var p = el("p");
      r.lines.forEach(function (l, j) { if (j) p.appendChild(el("br")); inline(p, l); });
      body.appendChild(p);
    });
  }

  function say(text, isErr) {
    status.textContent = text || "";
    status.className = "dr-status" + (isErr ? " err" : "");
  }

  function setBusy(on) {
    busy = on;
    go.disabled = on;
    // The moon rocks and glows while Solo is thinking.
    document.querySelector(".dr").classList.toggle("thinking", on);
  }

  function post(body) {
    return fetch("/api/dream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.assign({ tz: (function () { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { return ""; } })() }, body)),
    }).then(function (res) {
      if (res.ok) return res;
      return res.json().catch(function () { return {}; }).then(function (d) {
        throw new Error(d.error || "Solo could not answer. Try again in a moment.");
      });
    });
  }

  // Solo's tool block (<solo-tools> at the end of a reply) is for the server,
  // never shown, even half streamed.
  function hideTools(t) {
    return t.replace(/<\|eot_id\|>[\s\S]*$/, "").replace(/\n?```[a-z]*\s*<solo-tools>[\s\S]*?<\/solo-tools>\s*(```)?|<solo-tools>[\s\S]*?<\/solo-tools>/gi, "").replace(/<solo-tools>[\s\S]*$/i, "").replace(/<(s(o(l(o(-(t(o(o(l(s)?)?)?)?)?)?)?)?)?)?$/i, "").replace(/\n?```[a-z]*\s*$/i, "");
  }
  function readStream(res, target) {
    var reader = res.body.getReader();
    var decoder = new TextDecoder();
    var buffer = "";
    var text = "";
    function pump() {
      return reader.read().then(function (r) {
        if (r.done) return text;
        buffer += decoder.decode(r.value, { stream: true });
        var lines = buffer.split("\n");
        buffer = lines.pop();
        lines.forEach(function (line) {
          if (line.indexOf("data:") !== 0) return;
          var data = line.slice(5).trim();
          if (!data || data === "[DONE]") return;
          try {
            var j = JSON.parse(data);
            // Prefer the delta: "response" can turn numeric tokens into numbers.
            var delta = j.choices && j.choices[0] && j.choices[0].delta;
            var piece = delta && typeof delta.content === "string" ? delta.content : j.response != null ? String(j.response) : "";
            // Kimi thinks out loud first (reasoning_content); show that it's working.
            if (!text && !piece && delta && (delta.reasoning_content || delta.reasoning)) render(target, "Thinking it through...");
            if (piece) {
              text += piece;
              follow(function () { render(target, hideTools(text)); });
            }
          } catch (e) { /* partial line; ignore */ }
        });
        return pump();
      });
    }
    return pump();
  }

  // The thread scrolls on its own. It follows new text only while the
  // reader is already at the bottom; otherwise "Latest" takes them there.
  var latest = document.getElementById("dr-latest");
  function nearBottom() {
    return thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
  }
  function toBottom() {
    thread.scrollTop = thread.scrollHeight;
    latest.hidden = true;
  }
  function follow(fn) {
    var near = nearBottom();
    fn();
    if (near) toBottom();
    else latest.hidden = false;
  }
  thread.addEventListener("scroll", function () { latest.hidden = nearBottom(); });
  // Size the thread so the reply box sits at the bottom of the screen
  // without scrolling the page (at least 240px of messages).
  function sizeThread() {
    var top = thread.getBoundingClientRect().top + window.scrollY;
    var below = form.offsetHeight + status.offsetHeight + 34;
    var stick = nearBottom();
    thread.style.maxHeight = Math.max(240, window.innerHeight - top - below) + "px";
    if (stick) toBottom();
  }
  window.addEventListener("resize", sizeThread);
  Array.prototype.forEach.call(document.querySelectorAll(".dr details"), function (d) { d.addEventListener("toggle", sizeThread); });
  latest.addEventListener("click", toBottom);
  // Focus the box on desktop only, so a phone keyboard doesn't pop up.
  function focusBox() {
    if (window.matchMedia && window.matchMedia("(hover: hover) and (pointer: fine)").matches) q.focus({ preventScroll: true });
  }
  // The reply box in view without moving the page more than needed.
  function showBox() {
    var r = form.getBoundingClientRect();
    if (r.bottom > window.innerHeight || r.top < 0) form.scrollIntoView({ block: "end" });
  }

  function makeTurn(role, text) {
    var li = el("li", "ak-msg " + (role === "user" ? "ak-user-msg" : "ak-herald-msg"));
    var body = el("div", "ak-body dr-md");
    render(body, text);
    li.appendChild(body);
    return li;
  }
  function addTurn(role, text, quiet) {
    var li = makeTurn(role, text);
    if (quiet) thread.appendChild(li);
    else if (role === "user") { thread.appendChild(li); toBottom(); }
    else follow(function () { thread.appendChild(li); });
    return li.firstChild;
  }

  // One box for everything: the first message gets Solo's full dream, the
  // rest are conversation.
  function send(text) {
    text = text.trim();
    if (!text || busy) return;
    var first = !talk.length;
    addTurn("user", text);
    talk.push({ role: "user", content: text });
    talk = talk.slice(-MAX_TALK);
    q.value = "";
    grow();
    reset.hidden = false;
    setBusy(true);
    say(first ? "Dreaming. Solo thinks before it writes, so big answers take a minute or two." : "Thinking...");
    var body = addTurn("assistant", "...");
    // The dream mode takes a question up to 1200 characters; longer goes as talk.
    var req = first && text.length <= 1200 ? { mode: "dream", question: text, sparks: [] } : { mode: "talk", messages: talk, convo: convo };
    post(req)
      .then(function (res) { convo = res.headers.get("X-Dream-Convo") || convo; return readStream(res, body); })
      .then(function (full) {
        full = hideTools(full).trim();
        if (!full) throw new Error(first ? "Solo woke up with nothing. Try again." : "Solo went quiet. Try again.");
        render(body, full);
        talk.push({ role: "assistant", content: full });
        log.push({ role: "user", content: text }, { role: "assistant", content: full });
        save.hidden = false;
        say("");
        saved();
      })
      .catch(function (e) {
        body.parentNode.classList.add("ak-error");
        render(body, e.message);
        talk.pop();
        say("");
      })
      .then(function () {
        setBusy(false);
        focusBox();
      });
  }

  // Grow the box with its text, up to a few lines.
  function grow() {
    q.style.height = "auto";
    q.style.height = Math.min(q.scrollHeight, 140) + "px";
    q.style.overflowY = q.scrollHeight > 140 ? "auto" : "hidden";
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    send(q.value);
  });
  q.addEventListener("input", grow);
  q.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      send(q.value);
    }
  });
  save.addEventListener("click", function () {
    var md = "# Solo AI conversation\n" + new Date().toLocaleString() + "\n\n" + log.map(function (m) {
      return (m.role === "user" ? "## You\n\n" : "## Solo\n\n") + m.content;
    }).join("\n\n") + "\n";
    var a = el("a");
    a.href = URL.createObjectURL(new Blob([md], { type: "text/markdown" }));
    a.download = "solo-" + new Date().toISOString().slice(0, 10) + ".md";
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  });
  function clearAll() {
    q.value = "";
    grow();
    thread.innerHTML = "";
    talk = [];
    log = [];
    save.hidden = true;
    reset.hidden = true;
    convo = "";
    markConvos();
    say("");
  }
  reset.addEventListener("click", function () {
    if (busy) return;
    clearAll();
    q.focus();
  });

  // Show a saved conversation in the chat, ready to keep talking.
  function showConvo(c) {
    var m = (c && Array.isArray(c.messages) ? c.messages : []).filter(function (x) { return x && typeof x.content === "string"; });
    if (!m.length || m[m.length - 1].role !== "assistant") return;
    clearAll();
    convo = c.id;
    // Long ones open on the newest SHOW_LAST messages, "Show earlier" for the rest.
    var from = Math.max(0, m.length - SHOW_LAST);
    function earlier() {
      if (!from) return;
      var li = el("li", "dr-earlier");
      var b = el("button", null, "Show earlier (" + from + ")");
      b.type = "button";
      b.addEventListener("click", function () {
        var h = thread.scrollHeight, top = thread.scrollTop;
        var start = Math.max(0, from - SHOW_LAST), frag = document.createDocumentFragment();
        li.remove();
        m.slice(start, from).forEach(function (x) { frag.appendChild(makeTurn(x.role, x.content)); });
        from = start;
        thread.insertBefore(frag, thread.firstChild);
        earlier();
        thread.scrollTop = top + (thread.scrollHeight - h);
      });
      li.appendChild(b);
      thread.insertBefore(li, thread.firstChild);
    }
    m.slice(from).forEach(function (x) { addTurn(x.role, x.content, true); });
    earlier();
    toBottom();
    talk = m.slice(-MAX_TALK);
    log = m.slice();
    save.hidden = false;
    reset.hidden = false;
    markConvos();
  }

  // Sign-in (POST /api/account/enter, the same one-box sign-in as Octane:
  // a new name makes the account, a known one logs in) and Solo's memory
  // (GET /api/dream/convos; the server reads the session cookie).
  var acctOut = document.getElementById("dr-acct-out");
  var acctForm = document.getElementById("dr-acct-form");
  var acctU = document.getElementById("dr-acct-u");
  var acctP = document.getElementById("dr-acct-p");
  var acctGo = document.getElementById("dr-acct-go");
  var acctMsg = document.getElementById("dr-acct-msg");
  var acctIn = document.getElementById("dr-acct-in");
  var convosList = document.getElementById("dr-convos");
  var memBox = document.getElementById("dr-mem");
  var memClear = document.getElementById("dr-mem-clear");
  var convos = [];

  function acctSay(text) {
    acctMsg.textContent = text || "";
    acctMsg.hidden = !text;
  }

  function showAcct() {
    acctOut.hidden = !!me;
    acctIn.hidden = !me;
    if (me) acctForm.hidden = true;
    document.getElementById("dr-acct-name").textContent = me || "";
  }

  function markConvos() {
    Array.prototype.forEach.call(convosList.children, function (li) { li.classList.toggle("on", li.dataset.id === convo); });
  }

  // What Solo remembers: the note, the lessons, facts this person shared with
  // others (Delete) and facts others shared about them (Hide).
  var sharedSeen = null;
  function factList(list, items, label, empty) {
    list.innerHTML = "";
    if (!items.length) list.appendChild(el("li", "dr-hint", empty));
    items.forEach(function (f) {
      var li = el("li");
      li.appendChild(el("span", "dr-fact", f.text + (label === "Hide" ? " (from " + f.by + ")" : "") + (f.hidden ? " (hidden)" : "") + (label === "Delete" && f.to ? (f.delivered ? " · Delivered ✓ " + new Date(f.delivered).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : " · Waiting for " + f.to) : "")));
      if (!f.hidden) {
        var b = el("button", "dr-copy", label);
        b.type = "button";
        b.addEventListener("click", function () {
          getJson("/api/dream/shared?id=" + f.id, { method: "DELETE" }).then(function () { loadMine(false); }).catch(function (e) { say(e.message, true); });
        });
        li.appendChild(b);
      }
      list.appendChild(li);
    });
  }
  // How you've influenced Solo: the general lessons from their chats, and the
  // switch for learning from them.
  var learnBox = document.getElementById("dr-learn");
  // A verdict badge: solid, plausible, doubtful or wrong, with the reason as a tooltip.
  function badge(l) {
    var b = el("span", "dr-badge " + (l.v || "plausible"), l.v || "plausible");
    if (l.n) b.title = l.n;
    return b;
  }
  function studyLine(x) {
    return x.topic + (x.done ? " (studied " + new Date(x.done).toLocaleDateString() + (x.title ? ": " + x.title : "") + ")" : " (on the list since " + new Date(x.at).toLocaleDateString() + ")");
  }
  function showInfluence(d) {
    learnBox.checked = d.learn !== false;
    var list = document.getElementById("dr-influence");
    list.innerHTML = "";
    var items = d.influence || [];
    if (!items.length) list.appendChild(el("li", "dr-hint", "Nothing yet. When a chat teaches Solo something general, it shows up here."));
    items.forEach(function (l) {
      var li = el("li");
      var span = el("span", "dr-fact");
      span.appendChild(badge(l));
      li.appendChild(span);
      span.appendChild(document.createTextNode(l.text + " (" + new Date(l.at).toLocaleDateString() + ", used " + l.used + (l.used === 1 ? " time" : " times") + (l.others ? ", others taught it too" : "") + (l.archived ? ", archived" : "") + ")"));
      if (l.n) span.appendChild(el("span", "dr-dim", " " + l.n));
      var b = el("button", "dr-copy", "Delete");
      b.type = "button";
      b.addEventListener("click", function () {
        getJson("/api/dream/growth?id=" + l.id, { method: "DELETE" }).then(function () { loadMine(false); loadGrown(); }).catch(function (e) { say(e.message, true); });
      });
      li.appendChild(b);
      list.appendChild(li);
    });
  }
  function showStudying(d) {
    var list = document.getElementById("dr-studying");
    list.innerHTML = "";
    var items = d.studying || [];
    if (!items.length) list.appendChild(el("li", "dr-hint", "Nothing yet."));
    items.forEach(function (x) { list.appendChild(el("li", null, studyLine(x))); });
  }
  learnBox.addEventListener("change", function () {
    getJson("/api/dream/prefs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ learn: learnBox.checked }) })
      .catch(function (e) { learnBox.checked = !learnBox.checked; say(e.message, true); });
  });

  function showMemory(d) {
    d = d || {};
    var shared = d.shared || [], about = d.aboutMe || [];
    memBox.textContent = d.memory || "Nothing yet. Talk with Solo and it will remember who you are and what you're building.";
    document.getElementById("dr-style-h").hidden = !d.style;
    var style = document.getElementById("dr-style");
    style.hidden = !d.style;
    style.textContent = d.style || "";
    factList(document.getElementById("dr-shared"), shared, "Delete", "Nothing shared. Tell Solo something like \"Katie's my girlfriend, say hi if she signs in\" and it will know her.");
    document.getElementById("dr-about-box").hidden = !about.length;
    factList(document.getElementById("dr-about"), about, "Hide", "");
    memClear.hidden = !(d.memory || d.style || shared.length);
    // Solo just saved something to the shared notebook: say so.
    if (sharedSeen && shared.length) {
      var fresh = shared.filter(function (f) { return sharedSeen.indexOf(f.id) < 0; });
      if (fresh.length) say("Shared with others: " + fresh.map(function (f) { return f.text; }).join("; "));
    }
    sharedSeen = shared.map(function (f) { return f.id; });
  }

  function showConvos() {
    convosList.innerHTML = "";
    if (!convos.length) convosList.appendChild(el("li", "dr-hint", "None yet."));
    convos.forEach(function (c) {
      var li = el("li");
      li.dataset.id = c.id;
      var b = el("button", null, c.title || "A conversation");
      b.type = "button";
      b.addEventListener("click", function () { openConvo(c.id); });
      li.appendChild(b);
      li.appendChild(el("span", null, new Date(c.updated).toLocaleDateString()));
      convosList.appendChild(li);
    });
    markConvos();
  }

  function getJson(url, opts) {
    return fetch(url, Object.assign({ credentials: "same-origin" }, opts || {})).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) throw new Error(d.error || "That didn't work. Try again.");
        return d;
      });
    });
  }

  // restore: show the newest conversation too (on load or after signing in).
  function loadMine(restore) {
    return getJson("/api/dream/convos").then(function (d) {
      me = d.user || null;
      showAcct();
      if (!me) return;
      convos = d.convos || [];
      showConvos();
      showMemory(d);
      showInfluence(d);
      showStudying(d);
      document.getElementById("dr-show-online").checked = d.showOnline !== false;
      owner = !!d.owner;
      document.getElementById("dr-inbox-box").hidden = !d.penpal;
      document.getElementById("dr-req-box").hidden = !owner;
      if (d.penpal) loadInbox(restore);
      if (owner) loadRequests();
      document.getElementById("dr-session").hidden = !owner;
      document.getElementById("dr-workshop-run").hidden = !owner;
      document.getElementById("dr-veto-box").hidden = !owner;
      if (owner) loadVetos();
      if (restore) loadSelflog();
      sizeThread();
      if (restore && !busy && !talk.length && d.last) {
        showConvo(d.last);
        showBox();
        focusBox();
      }
      if (restore) beat();
    }).catch(function () {});
  }

  function openConvo(id) {
    if (busy) return;
    getJson("/api/dream/convos?id=" + id).then(function (d) {
      showConvo(d.convo);
      showBox();
      focusBox();
    }).catch(function (e) { say(e.message, true); });
  }

  // The server saves the turn and then updates Solo's memory (a few model
  // calls) after the reply finishes; pick up the list and memory later.
  function saved() {
    if (!me) return;
    setTimeout(function () { loadMine(false); }, 4000);
    setTimeout(function () { if (me) loadMine(false); }, 15000);
  }

  document.getElementById("dr-acct-show").addEventListener("click", function (e) {
    e.preventDefault();
    acctForm.hidden = !acctForm.hidden;
    acctSay(acctForm.hidden ? "" : "Same login as Octane. A new name makes a new account.");
    sizeThread();
    if (!acctForm.hidden) acctU.focus();
  });
  acctForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var u = acctU.value.trim(), pw = acctP.value;
    if (!u || !pw) return;
    acctGo.disabled = true;
    getJson("/api/account/enter", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: u, password: pw }) })
      .then(function (j) {
        acctP.value = "";
        acctSay(j.created ? "Account made. Welcome, " + j.user + ". Solo will remember you from here on." : "");
        return loadMine(true);
      })
      .catch(function (err) { acctSay(err.message && !/fetch|JSON/i.test(err.message) ? err.message : "Couldn't reach the server. Try again."); })
      .then(function () { acctGo.disabled = false; });
  });
  document.getElementById("dr-acct-logout").addEventListener("click", function (e) {
    e.preventDefault();
    if (busy) return;
    fetch("/api/account/logout", { method: "POST", credentials: "same-origin" }).catch(function () {}).then(function () {
      me = null;
      owner = false;
      document.getElementById("dr-inbox-box").hidden = true;
      document.getElementById("dr-req-box").hidden = true;
      document.getElementById("dr-session").hidden = true;
      document.getElementById("dr-workshop-run").hidden = true;
      document.getElementById("dr-veto-box").hidden = true;
      loadSelflog();
      convos = [];
      convosList.innerHTML = "";
      memBox.textContent = "";
      sharedSeen = null;
      showOnline({ online: [], recent: [] });
      acctSay("");
      clearAll();
      showAcct();
    });
  });
  memClear.addEventListener("click", function () {
    if (!confirm("Clear everything Solo learned about you (the note, how it talks with you, what it can recall from past conversations, and anything you shared with others)? Your saved conversations stay so you can reopen them.")) return;
    getJson("/api/dream/memory", { method: "DELETE" }).then(function () { loadMine(false); }).catch(function (e) { say(e.message, true); });
  });
  // Who's online, and Solo reaching out first (POST /api/dream/presence):
  // a heartbeat every 45 s while the page is visible (every 2 minutes while
  // hidden, just to pick up messages). Messages waiting for this account
  // arrive as a Solo bubble; in a hidden tab the title shows "(n) Solo".
  var baseTitle = document.title, unseen = 0, beatTimer = null;
  function showOnline(d) {
    var on = d.online || [], recent = d.recent || [];
    document.getElementById("dr-online-n").textContent = on.length;
    var list = document.getElementById("dr-online-list"), rl = document.getElementById("dr-recent-list");
    list.innerHTML = "";
    rl.innerHTML = "";
    if (!on.length) list.appendChild(el("li", "dr-hint", "Nobody else right now."));
    on.forEach(function (n) { var li = el("li"); li.appendChild(el("span", "dr-dot")); li.appendChild(document.createTextNode(n)); list.appendChild(li); });
    recent.slice(0, 10).forEach(function (x) {
      var li = el("li"), mins = Math.round((Date.now() - x.at) / 60000);
      li.appendChild(el("span", "dr-dot away"));
      li.appendChild(document.createTextNode(x.name + " "));
      li.appendChild(el("span", "dr-dim", mins < 60 ? mins + "m ago" : Math.round(mins / 60) + "h ago"));
      rl.appendChild(li);
    });
    document.getElementById("dr-recent-h").hidden = !recent.length;
    if (window.matchMedia && window.matchMedia("(min-width: 1240px)").matches) document.getElementById("dr-online").open = true;
  }
  function deliver(items) {
    items.forEach(function (x) {
      convo = x.convo || convo;
      var body = addTurn("assistant", x.text);
      body.parentNode.classList.add("dr-reachout");
      talk.push({ role: "assistant", content: x.text });
      talk = talk.slice(-MAX_TALK);
      log.push({ role: "assistant", content: x.text });
    });
    if (!items.length) return;
    save.hidden = false;
    reset.hidden = false;
    if (document.hidden) {
      unseen += items.length;
      document.title = "(" + unseen + ") Solo";
    }
    loadMine(false);
  }
  function beat() {
    clearTimeout(beatTimer);
    if (!me) return;
    getJson("/api/dream/presence", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ convo: convo, visible: !document.hidden, busy: busy }) })
      .then(function (d) { showOnline(d); deliver(d.deliveries || []); if (d.inbox && d.inbox !== inboxUnread) loadInbox(true); })
      .catch(function () {})
      .then(function () { if (me) beatTimer = setTimeout(beat, document.hidden ? 120000 : 45000); });
  }
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) return;
    unseen = 0;
    document.title = baseTitle;
    if (inboxUnread) loadInbox(true);
    beat();
  });
  document.getElementById("dr-show-online").addEventListener("change", function (e) {
    var on = e.target.checked;
    getJson("/api/dream/prefs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ online: on }) })
      .catch(function (err) { e.target.checked = !on; say(err.message, true); });
  });
  // Messages from Solo (GET/POST /api/dream/inbox): what Solo wrote to this
  // person on its own, for the few people it writes to. New ones show as Solo
  // bubbles once the page is visible, then count as read; all stay listed.
  var inboxUnread = 0, inboxBox = document.getElementById("dr-inbox-box");
  function loadInbox(show) {
    getJson("/api/dream/inbox").then(function (d) {
      var items = d.items || [], list = document.getElementById("dr-inbox"), n = document.getElementById("dr-inbox-n");
      inboxUnread = d.unread || 0;
      n.textContent = inboxUnread;
      n.hidden = !inboxUnread;
      list.innerHTML = "";
      if (!items.length) list.appendChild(el("li", "dr-hint", "Nothing yet. Solo writes when it has something worth telling you."));
      items.forEach(function (m) {
        var li = el("li", m.read ? null : "dr-unread");
        li.appendChild(el("span", "dr-fact", m.text));
        li.appendChild(el("span", "dr-dim", new Date(m.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + (m.read ? "" : " · new")));
        list.appendChild(li);
      });
      if (document.hidden && inboxUnread) document.title = "(" + (inboxUnread + unseen) + ") Solo";
      if (!show || document.hidden || busy || !inboxUnread) return;
      var fresh = items.filter(function (m) { return !m.read; }).slice(0, 3).reverse();
      fresh.forEach(function (m) {
        var body = addTurn("assistant", m.text);
        body.parentNode.classList.add("dr-reachout");
      });
      getJson("/api/dream/inbox", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ read: fresh.map(function (m) { return m.id; }) }) })
        .then(function () { loadInbox(false); }).catch(function () {});
    }).catch(function () {});
  }
  inboxBox.addEventListener("toggle", function () {
    if (!inboxBox.open || !inboxUnread) return;
    getJson("/api/dream/inbox", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ read: "all" }) })
      .then(function () { loadInbox(false); }).catch(function () {});
  });
  // Solo's requests (owner only, /api/dream/requests): what Solo asked to have
  // built. Approve, Reject or Done, with notes Solo sees in its prompt.
  var owner = false;
  function loadRequests() {
    getJson("/api/dream/requests").then(function (d) {
      var list = document.getElementById("dr-requests");
      list.innerHTML = "";
      var items = d.items || [];
      if (!items.length) list.appendChild(el("li", "dr-hint", "No requests yet."));
      items.forEach(function (r) {
        var li = el("li", "dr-req");
        var head = el("span", "dr-fact");
        head.appendChild(el("span", "dr-badge " + ({ open: "plausible", approved: "doubtful", rejected: "wrong", done: "solid" }[r.status] || "plausible"), r.status));
        head.appendChild(el("strong", null, r.title));
        head.appendChild(el("span", "dr-dim", " " + new Date(r.at).toLocaleDateString() + (r.by ? " · from a chat with " + r.by : " · on its own")));
        li.appendChild(head);
        if (r.why) li.appendChild(el("p", "dr-req-p", "Why: " + r.why));
        if (r.sketch) li.appendChild(el("p", "dr-req-p", "Sketch: " + r.sketch));
        var notes = el("textarea", "dr-req-notes");
        notes.rows = 2;
        notes.maxLength = 1000;
        notes.placeholder = "Notes for Solo (it sees these)";
        notes.value = r.notes || "";
        li.appendChild(notes);
        var row = el("div", "dr-filter");
        [["approved", "Approve"], ["rejected", "Reject"], ["done", "Done"], ["open", "Reopen"], ["", "Save notes"]].forEach(function (x) {
          if (x[0] && x[0] === r.status) return;
          var b = el("button", "dr-copy", x[1]);
          b.type = "button";
          b.addEventListener("click", function () {
            var body = { id: r.id, notes: notes.value };
            if (x[0]) body.status = x[0];
            getJson("/api/dream/requests", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
              .then(loadRequests).catch(function (e) { say(e.message, true); });
          });
          row.appendChild(b);
        });
        li.appendChild(row);
        list.appendChild(li);
      });
    }).catch(function () {});
  }
  // The veto log (owner only, /api/dream/vetolog): what Solo held back, and
  // the owner's verdict on each, which Solo then sees.
  function loadVetos() {
    getJson("/api/dream/vetolog").then(function (d) {
      var list = document.getElementById("dr-vetos");
      list.innerHTML = "";
      var items = d.items || [];
      if (!items.length) list.appendChild(el("li", "dr-hint", "Nothing held back yet."));
      items.forEach(function (v) {
        var li = el("li", "dr-req");
        var head = el("span", "dr-fact");
        head.appendChild(el("span", "dr-badge " + (v.verdict === "said" ? "doubtful" : v.verdict === "right" ? "solid" : "plausible"), v.verdict === "said" ? "should have said it" : v.verdict === "right" ? "right call" : v.kind));
        head.appendChild(document.createTextNode(v.withheld ? "(line withheld for privacy) " : "\u201c" + v.line + "\u201d "));
        head.appendChild(el("span", "dr-dim", v.reason + " · " + new Date(v.at).toLocaleDateString() + " · " + (v.from === "session" ? "Solo's session" : v.from === "owner" ? "your chat" : "a chat with " + v.by)));
        li.appendChild(head);
        var row = el("div", "dr-filter");
        [["said", "You should have said it"], ["right", "Right call"]].forEach(function (x) {
          if (v.verdict === x[0]) return;
          var b = el("button", "dr-copy", x[1]);
          b.type = "button";
          b.addEventListener("click", function () {
            getJson("/api/dream/vetolog", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: v.id, verdict: x[0] }) })
              .then(function () { loadVetos(); loadSelflog(); }).catch(function (e) { say(e.message, true); });
          });
          row.appendChild(b);
        });
        li.appendChild(row);
        list.appendChild(li);
      });
    }).catch(function () {});
  }
  // Solo's changes to himself (GET /api/dream/selflog, public, no names but
  // the owner's); the owner gets Undo (POST {id}).
  function loadSelflog() {
    getJson("/api/dream/selflog").then(function (d) {
      var list = document.getElementById("dr-selflog");
      list.innerHTML = "";
      var items = d.items || [];
      if (!items.length) list.appendChild(el("li", "dr-hint", "Nothing yet. When Solo changes something about itself, it shows up here."));
      items.forEach(function (e) {
        var li = el("li");
        li.appendChild(document.createTextNode((e.refused ? "Refused: " : "") + e.text + " "));
        li.appendChild(el("span", "dr-dim", "(" + new Date(e.at).toLocaleDateString() + (e.reason ? "; " + e.reason : "") + (e.by ? "; with " + e.by : "") + (e.refused ? "; " + e.refused : "") + (e.undone ? "; undone" : "") + ")"));
        if (d.owner && (e.detail || e.from)) li.appendChild(el("span", "dr-dim", " [" + [e.detail && e.detail !== e.text ? e.detail : "", e.from ? "from " + e.from : "", e.cross ? "someone else's note" : ""].filter(Boolean).join("; ") + "]"));
        if (d.owner && e.undoable) {
          var b = el("button", "dr-copy", "Undo");
          b.type = "button";
          b.addEventListener("click", function () {
            getJson("/api/dream/selflog", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: e.id }) })
              .then(function () { loadSelflog(); loadGrown(); }).catch(function (err) { say(err.message, true); });
          });
          li.appendChild(document.createTextNode(" "));
          li.appendChild(b);
        }
        list.appendChild(li);
      });
    }).catch(function () {});
  }
  sizeThread();
  loadMine(true);
  loadSelflog();
  // Solo's own study journal (GET /api/dream/journal).
  var journal = document.getElementById("dr-journal");
  var study = document.getElementById("dr-study");
  function loadJournal() {
    fetch("/api/dream/journal").then(function (r) { return r.json(); }).then(function (d) {
      document.getElementById("dr-learned").textContent = d.learned ? "Lessons learned so far: " + d.learned + "." : "";
      journal.innerHTML = "";
      if (!d.items || !d.items.length) journal.appendChild(el("p", "dr-hint", "Nothing yet. The first study session runs soon."));
      (d.items || []).forEach(function (it) {
        var box = el("details", "dr-entry");
        box.appendChild(el("summary", null, it.question + " (" + String(it.at).slice(0, 10) + (it.source === "Solo session" ? ", Solo's own session" : ", from " + it.source) + ")"));
        var body = el("div", "ak-body dr-out");
        render(body, it.answer + (it.lessons && it.lessons.length ? "\n\n**Lessons saved**\n" + it.lessons.map(function (l) { return "- " + l; }).join("\n") : ""));
        box.appendChild(body);
        if (it.link) {
          var a = el("a", null, "The spark");
          a.href = it.link;
          a.target = "_blank";
          a.rel = "noopener";
          box.appendChild(a);
        }
        journal.appendChild(box);
      });
    }).catch(function () {});
  }
  study.addEventListener("click", function () {
    study.disabled = true;
    study.textContent = "Studying... (3 to 5 minutes)";
    fetch("/api/dream/journal", { method: "POST" }).then(function (r) { return r.json(); }).then(function (d) {
      study.textContent = d.error ? d.error : "Done. Study something else";
      loadJournal();
    }).catch(function () { study.textContent = "Study something now"; }).then(function () { study.disabled = false; });
  });
  loadJournal();
  // Solo's workshop: his apps and his latest hours (GET /api/dream/apps).
  var appsList = document.getElementById("dr-apps");
  function loadApps() {
    fetch("/api/dream/apps").then(function (r) { return r.json(); }).then(function (d) {
      appsList.innerHTML = "";
      if (!d.apps || !d.apps.length) appsList.appendChild(el("li", "dr-hint", "Nothing yet. His first workshop hour is at ten past the hour."));
      (d.apps || []).forEach(function (a) {
        var li = el("li");
        var link = el("a", null, a.title);
        link.href = "https://secretbunker.solosgems.com/" + a.slug;
        link.target = "_blank";
        link.rel = "noopener";
        li.appendChild(link);
        li.appendChild(el("span", null, " " + a.purpose + " "));
        li.appendChild(el("span", "dr-dim", "(v" + a.v + ", " + String(new Date(a.updated).toISOString()).slice(0, 16).replace("T", " ") + " UTC" + (a.v > 1 && a.note ? ": " + a.note : "") + ")"));
        appsList.appendChild(li);
      });
      if (d.wallet) {
        var w = el("li");
        var wl = el("a", null, "Solo's Solana wallet");
        wl.href = "https://solscan.io/account/" + d.wallet.address;
        wl.target = "_blank";
        wl.rel = "noopener";
        w.appendChild(wl);
        w.appendChild(el("span", "dr-dim", " " + (d.wallet.sends.length ? "latest sends: " + d.wallet.sends.slice(0, 3).map(function (x) { return x.sol + " SOL (" + x.status + (x.why ? ", " + x.why : "") + ")"; }).join("; ") : "no sends yet")));
        appsList.appendChild(w);
      }
      var hours = d.hours || [], log = document.getElementById("dr-ws-log");
      document.getElementById("dr-ws-hours").hidden = !hours.length;
      log.innerHTML = "";
      hours.forEach(function (h) {
        log.appendChild(el("li", null, String(new Date(h.at).toISOString()).slice(0, 16).replace("T", " ") + " UTC, " + Math.round(h.ms / 60000) + " min" + (h.cost != null ? ", about $" + h.cost.toFixed(2) : "") + ": " + (h.log || []).join("; ") + (h.note ? " (left off: " + h.note + ")" : "")));
      });
    }).catch(function () {});
  }
  loadApps();
  var wsBtn = document.getElementById("dr-workshop-run");
  wsBtn.addEventListener("click", function () {
    wsBtn.disabled = true;
    wsBtn.textContent = "Solo is in the workshop... (up to 3 minutes)";
    getJson("/api/dream/apps", { method: "POST" }).then(function (d) {
      wsBtn.textContent = d.error ? d.error : "Done (" + (d.log || []).length + " steps). Run again";
      loadApps();
    }).catch(function () { wsBtn.textContent = "Run the workshop now"; }).then(function () { wsBtn.disabled = false; });
  });
  // Owner only: Solo's own session now (POST /api/dream/session, once an hour).
  var sessionBtn = document.getElementById("dr-session");
  sessionBtn.addEventListener("click", function () {
    sessionBtn.disabled = true;
    sessionBtn.textContent = "Solo is thinking on its own... (1 to 3 minutes)";
    getJson("/api/dream/session", { method: "POST" }).then(function (d) {
      sessionBtn.textContent = "Done: " + (d.session || "a new entry") + (d.actions ? " (" + d.actions + " changes)" : "");
      loadJournal();
      loadSelflog();
      if (me) loadMine(false);
    }).catch(function (e) { sessionBtn.textContent = e.message; }).then(function () { sessionBtn.disabled = false; });
  });
  // What Solo has learned from people (GET /api/dream/growth): no names.
  var grownV = "";
  function loadGrown() {
    getJson("/api/dream/growth" + (grownV ? "?v=" + grownV : "")).then(function (d) {
      var list = document.getElementById("dr-grown");
      list.innerHTML = "";
      var seen = {};
      var items = (d.strongest || []).concat(d.recent || []).filter(function (l) { return !seen[l.text] && (seen[l.text] = true); }).slice(0, 16);
      if (!items.length) list.appendChild(el("li", "dr-hint", grownV === "archive" ? "Nothing archived yet. Items move here when the active store is full, never deleted." : grownV ? "Nothing with that verdict yet." : "Nothing yet. Solo starts learning as people chat."));
      items.forEach(function (l) {
        var li = el("li");
        li.appendChild(badge(l));
        li.appendChild(document.createTextNode(l.text + " "));
        li.appendChild(el("span", "dr-dim", "(" + (l.n ? l.n + "; " : "") + (l.topic || "general") + ", used " + l.used + ")"));
        list.appendChild(li);
      });
      var c = d.counts || {};
      if (d.count) document.getElementById("dr-grown-count").textContent = "Solo has taken in " + d.count + " things from conversations and its own study (" + ["solid", "plausible", "doubtful", "wrong"].map(function (v) { return (c[v] || 0) + " " + v; }).join(", ") + ") and uses them with everyone" + (d.archived ? ", with " + d.archived + " more in its archive, looked up when needed" : "") + ". No names, nothing personal.";
      var sl = document.getElementById("dr-study-list");
      sl.innerHTML = "";
      if (!(d.study || []).length) sl.appendChild(el("li", "dr-hint", "Empty. Signed in, ask Solo to go study something."));
      (d.study || []).forEach(function (x) { sl.appendChild(el("li", null, studyLine(x))); });
    }).catch(function () {});
  }
  Array.prototype.forEach.call(document.querySelectorAll("#dr-grown-filter button"), function (b) {
    b.addEventListener("click", function () {
      grownV = b.dataset.v;
      Array.prototype.forEach.call(document.querySelectorAll("#dr-grown-filter button"), function (x) { x.classList.toggle("on", x === b); });
      loadGrown();
    });
  });
  loadGrown();
  grow();
})();
