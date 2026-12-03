// Solo (dream.html). Step one posts the question to /api/dream
// (mode "unfold") and shows the sparks it returns; step two posts the
// question plus the sparks the visitor kept (mode "dream") and streams the
// answer (server-sent events from Workers AI). Nothing is saved.
(function () {
  "use strict";
  var form = document.getElementById("dr-form");
  var q = document.getElementById("dr-q");
  var go = document.getElementById("dr-go");
  var reset = document.getElementById("dr-new");
  var sparksBox = document.getElementById("dr-sparks-box");
  var sparksList = document.getElementById("dr-sparks");
  var dreamBtn = document.getElementById("dr-dream");
  var outBox = document.getElementById("dr-out-box");
  var out = document.getElementById("dr-out");
  var status = document.getElementById("dr-status");
  var thread = document.getElementById("dr-thread");
  var more = document.getElementById("dr-more");
  var moreQ = document.getElementById("dr-more-q");
  var moreGo = document.getElementById("dr-more-go");
  var save = document.getElementById("dr-save");
  var log = [];
  // The conversation after a dream: the question, the dream, then follow-ups.
  var talk = [];
  var MAX_TALK = 16;
  var question = "";
  var sparks = [];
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
    dreamBtn.disabled = on;
    moreGo.disabled = on;
    // The moon rocks and glows while Solo is thinking.
    document.querySelector(".dr").classList.toggle("thinking", on);
  }

  function post(body) {
    return fetch("/api/dream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then(function (res) {
      if (res.ok) return res;
      return res.json().catch(function () { return {}; }).then(function (d) {
        throw new Error(d.error || "Solo could not answer. Try again in a moment.");
      });
    });
  }

  function showSparks() {
    sparksList.innerHTML = "";
    // Tap a spark to drop it (tap again to bring it back).
    sparks.forEach(function (s) {
      var li = el("li", "dr-spark", s.text);
      li.tabIndex = 0;
      li.setAttribute("role", "button");
      li.setAttribute("aria-pressed", "true");
      function toggle() {
        s.on = !s.on;
        li.classList.toggle("off", !s.on);
        li.setAttribute("aria-pressed", String(s.on));
      }
      li.addEventListener("click", toggle);
      li.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); }
      });
      sparksList.appendChild(li);
    });
    sparksBox.hidden = false;
  }

  // Straight to the answer; Solo asks its own questions when it needs clarity.
  function ask(text) {
    text = text.trim();
    if (!text || busy) return;
    question = text;
    sparks = [];
    sparksBox.hidden = true;
    reset.hidden = false;
    dream();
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

  function dream() {
    if (busy || !question) return;
    var kept = sparks.filter(function (s) { return s.on; }).map(function (s) { return { kind: s.kind, text: s.text }; });
    setBusy(true);
    outBox.hidden = false;
    thread.innerHTML = "";
    more.hidden = true;
    talk = [];
    log = [];
    save.hidden = true;
    render(out, "...");
    say("Dreaming. Solo thinks before it writes, so big answers take a minute or two.");
    post({ mode: "dream", question: question, sparks: kept })
      .then(function (res) { return readStream(res, out); })
      .then(function (full) {
        full = full.replace(/<\|eot_id\|>[\s\S]*$/, "").trim();
        if (!full) throw new Error("Solo woke up with nothing. Try again.");
        render(out, full);
        talk = [{ role: "user", content: question }, { role: "assistant", content: full }];
        log = talk.slice();
        save.hidden = false;
        thread.innerHTML = "";
        more.hidden = false;
        say("");
      })
      .catch(function (e) {
        render(out, "");
        outBox.hidden = true;
        say(e.message, true);
      })
      .then(function () { setBusy(false); });
  }

  function addTurn(role, text) {
    var li = el("li", "ak-msg " + (role === "user" ? "ak-user-msg" : "ak-herald-msg"));
    var body = el("div", "ak-body");
    render(body, text);
    li.appendChild(body);
    thread.appendChild(li);
    if (role === "user") li.scrollIntoView({ behavior: "smooth", block: "start" });
    return body;
  }

  function followUp(text) {
    text = text.trim();
    if (!text || busy || !talk.length) return;
    addTurn("user", text);
    talk.push({ role: "user", content: text });
    talk = talk.slice(-MAX_TALK);
    moreQ.value = "";
    growMore();
    setBusy(true);
    say("Thinking...");
    var body = addTurn("assistant", "...");
    post({ mode: "talk", messages: talk })
      .then(function (res) { return readStream(res, body); })
      .then(function (full) {
        full = full.replace(/<\|eot_id\|>[\s\S]*$/, "").trim();
        if (!full) throw new Error("Solo went quiet. Try again.");
        render(body, full);
        talk.push({ role: "assistant", content: full });
        log.push({ role: "user", content: text }, { role: "assistant", content: full });
        say("");
      })
      .catch(function (e) {
        body.parentNode.classList.add("ak-error");
        render(body, e.message);
        talk.pop();
        say("");
      })
      .then(function () {
        setBusy(false);
        moreQ.focus();
      });
  }

  function growMore() {
    moreQ.style.height = "auto";
    moreQ.style.height = Math.min(moreQ.scrollHeight, 140) + "px";
    moreQ.style.overflowY = moreQ.scrollHeight > 140 ? "auto" : "hidden";
  }

  more.addEventListener("submit", function (e) {
    e.preventDefault();
    followUp(moreQ.value);
  });
  moreQ.addEventListener("input", growMore);
  moreQ.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      followUp(moreQ.value);
    }
  });

  // Grow the box with its text, up to a few lines.
  function grow() {
    q.style.height = "auto";
    q.style.height = Math.min(q.scrollHeight, 140) + "px";
    q.style.overflowY = q.scrollHeight > 140 ? "auto" : "hidden";
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    ask(q.value);
  });
  q.addEventListener("input", grow);
  q.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      ask(q.value);
    }
  });
  dreamBtn.addEventListener("click", dream);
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
  reset.addEventListener("click", function () {
    if (busy) return;
    question = "";
    sparks = [];
    q.value = "";
    grow();
    sparksBox.hidden = true;
    outBox.hidden = true;
    thread.innerHTML = "";
    more.hidden = true;
    talk = [];
    log = [];
    save.hidden = true;
    reset.hidden = true;
    say("");
    q.focus();
  });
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
  grow();
})();
