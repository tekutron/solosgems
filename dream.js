// The Dreamer (dream.html). Step one posts the question to /api/dream
// (mode "unfold") and shows the sparks it returns; step two posts the
// question plus the sparks the visitor kept (mode "dream") and streams the
// answer (server-sent events from Workers AI). Nothing is saved.
(function () {
  "use strict";
  var form = document.getElementById("dr-form");
  var q = document.getElementById("dr-q");
  var go = document.getElementById("dr-go");
  var reset = document.getElementById("dr-new");
  var examples = document.getElementById("dr-examples");
  var sparksBox = document.getElementById("dr-sparks-box");
  var sparksList = document.getElementById("dr-sparks");
  var dreamBtn = document.getElementById("dr-dream");
  var reroll = document.getElementById("dr-reroll");
  var outBox = document.getElementById("dr-out-box");
  var out = document.getElementById("dr-out");
  var status = document.getElementById("dr-status");
  var lock = document.getElementById("dr-lock");
  var pass = document.getElementById("dr-pass");
  var thread = document.getElementById("dr-thread");
  var more = document.getElementById("dr-more");
  var moreQ = document.getElementById("dr-more-q");
  var moreGo = document.getElementById("dr-more-go");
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
    var parts = text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/);
    parts.forEach(function (part) {
      if (/^`[^`]+`$/.test(part)) parent.appendChild(el("code", null, part.slice(1, -1)));
      else if (/^\*\*[^*]+\*\*$/.test(part)) parent.appendChild(el("strong", null, part.slice(2, -2)));
      else if (part) parent.appendChild(document.createTextNode(part));
    });
  }

  function render(body, text) {
    body.innerHTML = "";
    // Markdown headings ("## Wild storm") show as bold section titles.
    text = text.replace(/^#{1,4}\s+(.+?)\s*#*$/gm, "**$1**");
    text.split(/\n{2,}/).forEach(function (para) {
      if (!para.trim()) return;
      var lines = para.split("\n");
      var isList = lines.every(function (l) { return /^\s*([-*]|\d+[.)])\s+/.test(l) || !l.trim(); });
      if (isList) {
        var list = el(/^\s*\d/.test(lines[0]) ? "ol" : "ul");
        lines.forEach(function (l) {
          if (!l.trim()) return;
          var li = el("li");
          inline(li, l.replace(/^\s*([-*]|\d+[.)])\s+/, ""));
          list.appendChild(li);
        });
        body.appendChild(list);
        return;
      }
      var p = el("p");
      lines.forEach(function (l, j) {
        if (j) p.appendChild(el("br"));
        inline(p, l);
      });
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
    reroll.disabled = on;
    moreGo.disabled = on;
  }

  function post(body) {
    return fetch("/api/dream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then(function (res) {
      if (res.ok) return res;
      return res.json().catch(function () { return {}; }).then(function (d) {
        if (res.status === 401) {
          locked(true);
          throw new Error("Your session ran out. Unlock again.");
        }
        throw new Error(d.error || "The Dreamer could not answer. Try again in a moment.");
      });
    });
  }

  function showSparks() {
    sparksList.innerHTML = "";
    sparks.forEach(function (s, i) {
      var li = el("li", "dr-spark");
      var label = el("label");
      var box = el("input");
      box.type = "checkbox";
      box.checked = s.on;
      box.addEventListener("change", function () {
        s.on = box.checked;
        li.classList.toggle("off", !s.on);
      });
      var words = el("span");
      words.appendChild(el("span", "dr-kind", s.kind));
      words.appendChild(document.createTextNode(s.text));
      label.appendChild(box);
      label.appendChild(words);
      var follow = el("button", "dr-follow", "→");
      follow.type = "button";
      follow.title = "Make this the new question";
      follow.setAttribute("aria-label", "Make this the new question: " + s.text);
      follow.addEventListener("click", function () {
        if (busy) return;
        q.value = s.text;
        grow();
        unfold(s.text);
      });
      li.appendChild(label);
      li.appendChild(follow);
      sparksList.appendChild(li);
    });
    sparksBox.hidden = false;
  }

  function unfold(text) {
    text = text.trim();
    if (!text || busy) return;
    question = text;
    examples.hidden = true;
    reset.hidden = false;
    outBox.hidden = true;
    thread.innerHTML = "";
    more.hidden = true;
    talk = [];
    setBusy(true);
    say("Unfolding the questions behind your question...");
    post({ mode: "unfold", question: question })
      .then(function (res) { return res.json(); })
      .then(function (d) {
        sparks = (d.sparks || []).map(function (s) { return { kind: s.kind, text: s.text, on: true }; });
        showSparks();
        say("");
      })
      .catch(function (e) { say(e.message, true); })
      .then(function () { setBusy(false); });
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
    render(out, "...");
    say("Dreaming. The Dreamer thinks before it writes, so big answers take a minute or two.");
    post({ mode: "dream", question: question, sparks: kept })
      .then(function (res) { return readStream(res, out); })
      .then(function (full) {
        full = full.replace(/<\|eot_id\|>[\s\S]*$/, "").trim();
        if (!full) throw new Error("The Dreamer woke up with nothing. Try again.");
        render(out, full);
        talk = [{ role: "user", content: question }, { role: "assistant", content: full }];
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
        if (!full) throw new Error("The Dreamer went quiet. Try again.");
        render(body, full);
        talk.push({ role: "assistant", content: full });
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

  // The Dreamer is private: it shares the Vault password and session cookie
  // (checked by the server; nothing secret lives in this file).
  function locked(on) {
    lock.hidden = !on;
    form.hidden = on;
    examples.hidden = on || !!question;
    if (on) pass.focus();
    else q.focus();
  }

  lock.addEventListener("submit", function (e) {
    e.preventDefault();
    say("Checking...");
    fetch("/api/vault/unlock", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ password: pass.value }),
    })
      .then(function (res) { return res.json().then(function (d) { return { ok: res.ok, d: d }; }); })
      .then(function (r) {
        if (!r.ok || !r.d.ok) throw new Error(r.d.error === "too_many_attempts" ? "Too many tries. Wait a bit." : "Wrong password.");
        pass.value = "";
        say("");
        locked(false);
      })
      .catch(function (err) { say(err.message, true); });
  });

  // Open for now (DREAM_PRIVATE in worker.js). To lock it again, flip that
  // and restore the check: fetch("/api/vault/status") then locked(!d.unlocked).
  locked(false);

  // Grow the box with its text, up to a few lines.
  function grow() {
    q.style.height = "auto";
    q.style.height = Math.min(q.scrollHeight, 140) + "px";
    q.style.overflowY = q.scrollHeight > 140 ? "auto" : "hidden";
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    unfold(q.value);
  });
  q.addEventListener("input", grow);
  q.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      unfold(q.value);
    }
  });
  dreamBtn.addEventListener("click", dream);
  reroll.addEventListener("click", function () { unfold(question); });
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
    examples.hidden = false;
    reset.hidden = true;
    say("");
    q.focus();
  });
  Array.prototype.forEach.call(document.querySelectorAll(".dr .ak-chip"), function (b) {
    b.addEventListener("click", function () {
      q.value = b.textContent;
      grow();
      unfold(b.textContent);
    });
  });
  // The Dreamer's own study journal (GET /api/dream/journal).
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
