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
              render(target, text.replace(/<\|eot_id\|>[\s\S]*$/, ""));
            }
          } catch (e) { /* partial line; ignore */ }
        });
        return pump();
      });
    }
    return pump();
  }

  function addTurn(role, text, quiet) {
    var li = el("li", "ak-msg " + (role === "user" ? "ak-user-msg" : "ak-herald-msg"));
    var body = el("div", "ak-body dr-md");
    render(body, text);
    li.appendChild(body);
    thread.appendChild(li);
    if (role === "user" && !quiet) li.scrollIntoView({ behavior: "smooth", block: "start" });
    return body;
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
        full = full.replace(/<\|eot_id\|>[\s\S]*$/, "").trim();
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
        q.focus();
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
    if (m.length < 2 || m[m.length - 1].role !== "assistant") return;
    clearAll();
    convo = c.id;
    m.forEach(function (x) { addTurn(x.role, x.content, true); });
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
      li.appendChild(el("span", "dr-fact", f.text + (label === "Hide" ? " (from " + f.by + ")" : "") + (f.hidden ? " (hidden)" : "")));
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
      if (restore && !busy && !talk.length && d.last) showConvo(d.last);
    }).catch(function () {});
  }

  function openConvo(id) {
    if (busy) return;
    getJson("/api/dream/convos?id=" + id).then(function (d) {
      showConvo(d.convo);
      if (thread.lastChild) thread.lastChild.scrollIntoView({ behavior: "smooth", block: "start" });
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
      convos = [];
      convosList.innerHTML = "";
      memBox.textContent = "";
      sharedSeen = null;
      acctSay("");
      clearAll();
      showAcct();
    });
  });
  memClear.addEventListener("click", function () {
    if (!confirm("Clear everything Solo learned about you (the note, how it talks with you, what it can recall from past conversations, and anything you shared with others)? Your saved conversations stay so you can reopen them.")) return;
    getJson("/api/dream/memory", { method: "DELETE" }).then(function () { loadMine(false); }).catch(function (e) { say(e.message, true); });
  });
  loadMine(true);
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
        box.appendChild(el("summary", null, it.question + " (" + String(it.at).slice(0, 10) + ", from " + it.source + ")"));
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
