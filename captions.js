/* Live Captions: the browser's speech recognition turns the mic into words,
   and the words are revealed at a steady pace with emojis, effects and the
   odd GIF. Words are shown exactly as heard; the fun is only decoration. */
(function () {
  "use strict";
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  var wrap = $("cc-wrap"), stage = $("cc-stage"), go = $("cc-go"), gifEl = $("cc-gif");
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var MOBILE = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  var STORE = "solosgems-captions";

  var EMOJI = {
    love: "❤️", heart: "❤️", happy: "😊", sad: "😢", cry: "😭", crying: "😭", laugh: "😂", haha: "😂", hahaha: "😂", lol: "😂",
    funny: "😂", joke: "😂", hilarious: "🤣", wow: "😮", omg: "😱", amazing: "🤩", awesome: "🤩", incredible: "🤩", cool: "😎",
    great: "👍", good: "👍", nice: "👍", perfect: "👌", ok: "👌", okay: "👌", thanks: "🙏", thank: "🙏", please: "🙏", sorry: "🙏",
    hello: "👋", hi: "👋", hey: "👋", bye: "👋", goodbye: "👋", morning: "🌅", night: "🌙", tonight: "🌙", sleep: "😴", tired: "😴",
    food: "🍽️", eat: "🍽️", eating: "🍽️", hungry: "🍽️", dinner: "🍽️", lunch: "🥪", breakfast: "🥞", pizza: "🍕", burger: "🍔",
    coffee: "☕", tea: "🍵", cake: "🎂", birthday: "🎂", party: "🎉", congrats: "🎉", congratulations: "🎉", celebrate: "🎉",
    dog: "🐶", puppy: "🐶", cat: "🐱", kitty: "🐱", bird: "🐦", fish: "🐟", horse: "🐴", money: "💰", dollar: "💵", cash: "💵",
    rich: "💰", car: "🚗", drive: "🚗", driving: "🚗", plane: "✈️", flight: "✈️", travel: "✈️", trip: "🧳", home: "🏠", house: "🏠",
    school: "🏫", work: "💼", job: "💼", phone: "📱", call: "📞", music: "🎵", song: "🎵", sing: "🎤", dance: "💃", dancing: "💃",
    game: "🎮", movie: "🎬", book: "📚", read: "📖", sun: "☀️", sunny: "☀️", rain: "🌧️", snow: "❄️", cold: "🥶", hot: "🔥",
    fire: "🔥", baby: "👶", kid: "🧒", grandma: "👵", granny: "👵", grandpa: "👴", mom: "👩", mother: "👩", dad: "👨", father: "👨",
    family: "👨‍👩‍👧", friend: "🤝", doctor: "🩺", sick: "🤒", medicine: "💊", hospital: "🏥", beach: "🏖️", christmas: "🎄",
    halloween: "🎃", thanksgiving: "🦃", turkey: "🦃", gift: "🎁", present: "🎁", flower: "🌸", garden: "🌻", tree: "🌳",
    water: "💧", beer: "🍺", wine: "🍷", win: "🏆", won: "🏆", winner: "🏆", football: "🏈", basketball: "🏀", soccer: "⚽",
    baseball: "⚾", think: "🤔", idea: "💡", smart: "🧠", crazy: "🤪", weird: "🤨", scary: "😱", scared: "😱", angry: "😠",
    mad: "😠", kiss: "😘", beautiful: "😍", pretty: "😍", cute: "🥰", strong: "💪", gym: "💪", time: "⏰", late: "⏰",
    fast: "⚡", slow: "🐢", secret: "🤫", quiet: "🤫", computer: "💻", internet: "🌐", robot: "🤖", rocket: "🚀", moon: "🌙",
    star: "⭐", world: "🌍", pray: "🙏", church: "⛪", magic: "✨", ghost: "👻", cookie: "🍪", chocolate: "🍫", apple: "🍎",
    banana: "🍌", egg: "🥚", chicken: "🍗", taco: "🌮", wedding: "💍", married: "💍", hug: "🤗"
  };
  var FX = {};
  "wow omg amazing awesome incredible insane unbelievable fantastic perfect best yay woo woohoo".split(" ").forEach(function (w) { FX[w] = "hype"; });
  "love loved lovely beautiful cute kiss hug darling sweetheart honey adorable".split(" ").forEach(function (w) { FX[w] = "love"; });
  "haha hahaha lol funny hilarious laugh laughing joke".split(" ").forEach(function (w) { FX[w] = "laugh"; });
  "scary scared angry mad crazy terrible horrible ouch help emergency".split(" ").forEach(function (w) { FX[w] = "shake"; });
  "yes yeah yep sure absolutely definitely".split(" ").forEach(function (w) { FX[w] = "yes"; });
  "no nope never".split(" ").forEach(function (w) { FX[w] = "no"; });
  var FLOAT = { hype: ["✨", "🤩", "⭐"], love: ["❤️", "💕", "😍"], laugh: ["😂", "🤣", "😆"], shake: ["😱", "💥", "⚡"] };
  var GIFQ = {
    haha: "laughing", lol: "laughing", hilarious: "laughing", love: "love", wow: "wow", omg: "omg", amazing: "amazing",
    birthday: "happy birthday", congratulations: "congratulations", congrats: "congratulations", dog: "cute dog", puppy: "cute puppy",
    cat: "cute cat", pizza: "pizza", dance: "dance", dancing: "dance", party: "party", thanks: "thank you", hello: "hello wave",
    goodbye: "bye bye", coffee: "coffee", money: "money", crazy: "crazy", sleep: "sleepy", tired: "tired", hungry: "hungry",
    win: "winning", won: "winning", sad: "sad", angry: "angry", grandma: "grandma", christmas: "christmas", halloween: "halloween",
    thanksgiving: "thanksgiving", wedding: "wedding", baby: "cute baby", yay: "yay", awesome: "awesome", delicious: "delicious"
  };
  var QWORDS = /^(what|why|how|who|where|when|which|whose|is|are|do|does|did|can|could|would|will|should|qué|cómo|dónde|quién|cuándo|por qué)$/i;

  // ---- settings ----
  var opts = { size: MOBILE ? 34 : 52, emoji: true, fx: true, gifs: true, herald: false, bg: "dark", lang: "" };
  try { Object.assign(opts, JSON.parse(localStorage.getItem(STORE) || "{}")); } catch (e) {}
  if (!opts.lang) {
    var nav = navigator.language || "en-US";
    var match = Array.prototype.find.call($("cc-lang").options, function (o) { return o.value === nav; }) ||
      Array.prototype.find.call($("cc-lang").options, function (o) { return o.value.slice(0, 2) === nav.slice(0, 2); });
    opts.lang = match ? match.value : "en-US";
  }
  function saveOpts() { try { localStorage.setItem(STORE, JSON.stringify(opts)); } catch (e) {} }
  function applyOpts() {
    wrap.style.setProperty("--cc-size", opts.size + "px");
    wrap.classList.remove("bg-dark", "bg-light", "bg-green");
    wrap.classList.add("bg-" + opts.bg);
    $("cc-emoji").checked = opts.emoji; $("cc-fx").checked = opts.fx; $("cc-gifs").checked = opts.gifs;
    $("cc-bg").value = opts.bg; $("cc-lang").value = opts.lang;
    $("cc-herald").textContent = "Herald: " + (opts.herald ? "on" : "off");
    $("cc-herald").setAttribute("aria-pressed", String(opts.herald));
    $("cc-herald").classList.toggle("on", opts.herald);
  }
  applyOpts();
  ["emoji", "fx", "gifs"].forEach(function (k) {
    $("cc-" + k).addEventListener("change", function () { opts[k] = this.checked; saveOpts(); });
  });
  $("cc-bg").addEventListener("change", function () { opts.bg = this.value; saveOpts(); applyOpts(); });
  $("cc-lang").addEventListener("change", function () { opts.lang = this.value; saveOpts(); if (running) { stopRec(); startRec(); } });
  $("cc-bigger").addEventListener("click", function () { opts.size = Math.min(130, opts.size + 6); saveOpts(); applyOpts(); });
  $("cc-smaller").addEventListener("click", function () { opts.size = Math.max(18, opts.size - 6); saveOpts(); applyOpts(); });
  $("cc-more").addEventListener("click", function () { $("cc-panel").hidden = !$("cc-panel").hidden; });
  $("cc-herald").addEventListener("click", function () { opts.herald = !opts.herald; saveOpts(); applyOpts(); });
  $("cc-flip").addEventListener("click", function () { wrap.classList.toggle("flip"); });
  $("cc-full").addEventListener("click", function () {
    var on = !wrap.classList.contains("full");
    wrap.classList.toggle("full", on);
    $("cc-full").textContent = on ? "Exit big screen" : "Big screen";
    try {
      if (on && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(function () {});
      if (!on && document.fullscreenElement) document.exitFullscreen();
    } catch (e) {}
  });
  document.addEventListener("fullscreenchange", function () {
    if (!document.fullscreenElement && wrap.classList.contains("full")) { wrap.classList.remove("full"); $("cc-full").textContent = "Big screen"; }
  });

  // ---- the screen ----
  var queue = [], line = null, lineFirst = "", sinceEmoji = 9, lastGif = 0, gifOff = false, gifTimer = 0, level = 0;

  function clean(w) { return w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, ""); }
  function lookup(map, c) { return map[c] || (c.length > 3 && c.slice(-1) === "s" ? map[c.slice(0, -1)] : undefined); }

  function newLine() {
    var hello = $("cc-hello");
    if (hello) hello.remove();
    var lines = stage.querySelectorAll(".cc-line");
    Array.prototype.forEach.call(lines, function (l, i) {
      var age = lines.length - i;
      l.classList.toggle("old", age === 1);
      l.classList.toggle("older", age > 1);
    });
    line = el("p", "cc-line");
    lineFirst = "";
    stage.appendChild(line);
  }

  function trim() {
    // offsetTop ignores the flip transform; overflow sits above the top edge.
    while (stage.children.length > 1 && stage.firstChild.offsetTop < 0) stage.removeChild(stage.firstChild);
  }

  function show(word) {
    if (!line) newLine();
    var c = clean(word);
    if (!lineFirst) lineFirst = c;
    var span = el("span", "cc-w", word);
    var kind = lookup(FX, c);
    if (opts.fx) {
      if (kind) span.classList.add("fx-" + kind);
      else if (/^\d/.test(c)) span.classList.add("fx-num");
      if (!MOBILE && level > 0.18) span.style.fontSize = (1 + Math.min(0.6, (level - 0.18) * 2.5)).toFixed(2) + "em";
    }
    line.appendChild(span);
    sinceEmoji++;
    var emo = lookup(EMOJI, c);
    if (opts.emoji && emo && sinceEmoji >= 3) {
      line.appendChild(el("span", "cc-emo", emo));
      sinceEmoji = 0;
    }
    if (opts.fx && FLOAT[kind]) burst(FLOAT[kind]);
    var q = lookup(GIFQ, c);
    if (opts.gifs && q) gif(q);
    trim();
  }

  function endLine() {
    if (!line) return;
    var last = line.querySelector(".cc-w:last-of-type");
    if (last && QWORDS.test(lineFirst) && !/[?？]$/.test(last.textContent)) {
      last.textContent += "?";
      if (opts.fx) line.appendChild(el("span", "cc-emo fx-q", "❓"));
    }
    line = null;
  }

  // Herald mode: now and then the Herald adds a short aside, set apart from
  // the speaker's words so nobody mistakes it for what was said.
  var lastQuip = 0, quipWords = 0, quipBusy = false;
  function maybeQuip(words) {
    quipWords += words;
    if (!opts.herald || quipBusy || quipWords < 8 || Date.now() - lastQuip < 25000) return;
    quipBusy = true;
    lastQuip = Date.now();
    quipWords = 0;
    fetch("/api/caption-quip", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lines: log.slice(-3).map(function (u) { return u.text; }) })
    }).then(function (r) { return r.json().catch(function () { return {}; }); })
      .then(function (d) { if (d && d.quip && opts.herald && running) queue.push({ quip: d.quip }); })
      .catch(function () {})
      .then(function () { quipBusy = false; });
  }
  function showQuip(text) {
    endLine();
    newLine();
    line.classList.add("cc-quip");
    line.textContent = "📜 " + text;
    line = null;
    trim();
  }

  function burst(set) {
    for (var i = 0; i < 3; i++) {
      var f = el("span", "cc-float", set[i % set.length]);
      f.style.left = (10 + Math.random() * 80) + "%";
      f.style.animationDelay = (i * 0.15) + "s";
      wrap.appendChild(f);
      setTimeout(f.remove.bind(f), 3000);
    }
  }

  function gif(q) {
    var now = Date.now();
    if (gifOff || now - lastGif < 20000) return;
    lastGif = now;
    fetch("/api/quest-gif?q=" + encodeURIComponent(q))
      .then(function (r) { return r.json().catch(function () { return {}; }); })
      .then(function (d) {
        if (d && d.off) gifOff = true;
        if (!d || !d.url) return;
        gifEl.onload = function () {
          gifEl.hidden = false;
          clearTimeout(gifTimer);
          gifTimer = setTimeout(function () { gifEl.hidden = true; }, 5000);
        };
        gifEl.alt = d.title || q;
        gifEl.src = d.url;
      })
      .catch(function () {});
  }

  // Steady reveal: a calm word rate that speeds up only when words pile up,
  // so the lag stays short and even.
  function tick() {
    var t = queue.shift();
    if (t && t.quip) showQuip(t.quip);
    else if (t === "\n") endLine();
    else if (t) show(t);
    var n = queue.length;
    setTimeout(tick, n > 20 ? 60 : n > 10 ? 110 : n > 4 ? 170 : 230);
  }
  tick();

  // ---- speech ----
  var rec = null, running = false, done = {}, starts = {}, t0 = 0, log = [], lock = null, restartTimer = 0;

  function say(msg) {
    newLine();
    line.appendChild(el("span", "cc-err", msg));
    line = null;
  }

  function startRec() {
    rec = new SR();
    rec.lang = opts.lang;
    rec.interimResults = true;
    rec.continuous = !MOBILE;   // mobile browsers repeat words in continuous mode
    done = {}; starts = {};
    rec.onresult = function (e) {
      for (var i = e.resultIndex; i < e.results.length; i++) {
        var r = e.results[i], words = r[0].transcript.trim().split(/\s+/).filter(Boolean);
        var have = done[i] || 0;
        if (words.length && starts[i] == null) starts[i] = Date.now() - t0;
        var upto = r.isFinal ? words.length : Math.max(have, words.length - 2);
        for (var k = have; k < upto; k++) queue.push(words[k]);
        done[i] = upto;
        if (r.isFinal) {
          if (words.length) {
            queue.push("\n");
            log.push({ start: starts[i] || 0, end: Date.now() - t0, text: r[0].transcript.trim() });
            maybeQuip(words.length);
          }
          done[i] = Infinity;
        }
      }
    };
    rec.onerror = function (e) {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        say("The microphone is blocked. Allow it from the address bar, then tap Start.");
        setRunning(false);
      } else if (e.error === "network") {
        say("Speech service unreachable. Check your connection.");
      } else if (e.error === "language-not-supported") {
        say("This browser can't caption that language. Pick another under More.");
        setRunning(false);
      }
    };
    rec.onend = function () {
      queue.push("\n");
      if (running) restartTimer = setTimeout(function () { try { startRec(); } catch (e) {} }, 150);
    };
    try { rec.start(); } catch (e) {}
  }

  function stopRec() {
    clearTimeout(restartTimer);
    if (rec) { rec.onend = null; try { rec.stop(); } catch (e) {} rec = null; }
  }

  function setRunning(on) {
    running = on;
    go.textContent = on ? "Stop" : "Start";
    go.classList.toggle("on", on);
    wrap.classList.toggle("running", on);
    if (on) {
      if (!t0) t0 = Date.now();
      startRec();
      wakeLock();
      meter();
    } else {
      stopRec();
      queue.push("\n");
      if (lock) { lock.release().catch(function () {}); lock = null; }
      stopMeter();
    }
  }

  go.addEventListener("click", function () {
    if (!SR) {
      say("This browser can't do live captions. Open this page in Chrome, Edge or Safari.");
      return;
    }
    setRunning(!running);
  });

  function wakeLock() {
    if (!navigator.wakeLock) return;
    navigator.wakeLock.request("screen").then(function (l) { lock = l; }, function () {});
  }
  document.addEventListener("visibilitychange", function () { if (running && document.visibilityState === "visible") wakeLock(); });

  // Loudness makes words bigger. Desktop only: phones won't share the mic.
  var meterStream = null, meterCtx = null;
  function meter() {
    if (MOBILE || !navigator.mediaDevices || meterStream) return;
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (s) {
      meterStream = s;
      meterCtx = new (window.AudioContext || window.webkitAudioContext)();
      var an = meterCtx.createAnalyser();
      an.fftSize = 512;
      meterCtx.createMediaStreamSource(s).connect(an);
      var buf = new Float32Array(an.fftSize);
      (function loop() {
        if (!meterStream) return;
        an.getFloatTimeDomainData(buf);
        var sum = 0;
        for (var i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        var rms = Math.sqrt(sum / buf.length) * 4;
        level = rms > level ? rms : level * 0.95 + rms * 0.05;
        requestAnimationFrame(loop);
      })();
    }, function () {});
  }
  function stopMeter() {
    if (meterStream) meterStream.getTracks().forEach(function (t) { t.stop(); });
    if (meterCtx) meterCtx.close().catch(function () {});
    meterStream = null; meterCtx = null; level = 0;
  }

  // ---- saving ----
  function stamp(ms) {
    var h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60, x = ms % 1000;
    function p(n, w) { return String(n).padStart(w || 2, "0"); }
    return p(h) + ":" + p(m) + ":" + p(s) + "," + p(x, 3);
  }
  function download(text, name, type) {
    var a = el("a");
    a.href = URL.createObjectURL(new Blob([text], { type: type }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
  }
  $("cc-srt").addEventListener("click", function () {
    if (!log.length) return say("Nothing captioned yet.");
    download(log.map(function (u, i) {
      var end = Math.max(u.end, u.start + 1000);
      return (i + 1) + "\n" + stamp(u.start) + " --> " + stamp(end) + "\n" + u.text + "\n";
    }).join("\n"), "captions.srt", "application/x-subrip");
  });
  $("cc-txt").addEventListener("click", function () {
    if (!log.length) return say("Nothing captioned yet.");
    download(log.map(function (u) { return u.text; }).join("\n") + "\n", "transcript.txt", "text/plain");
  });
  $("cc-clear").addEventListener("click", function () { stage.innerHTML = ""; line = null; queue = []; });
})();
