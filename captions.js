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
    thanksgiving: "thanksgiving", wedding: "wedding", baby: "cute baby", yay: "yay", awesome: "awesome", delicious: "delicious",
    yes: "yes", no: "no way", wow: "wow", cool: "cool", nice: "nice", great: "great job", perfect: "perfect", love: "love",
    happy: "happy dance", funny: "funny", joke: "ba dum tss", weird: "weird", scary: "scared", hot: "hot", cold: "freezing",
    rain: "rain", snow: "snow", sun: "sunshine", beach: "beach", food: "food", eat: "eating", dinner: "dinner", lunch: "lunch",
    breakfast: "breakfast", cake: "cake", cookie: "cookie", chocolate: "chocolate", tea: "tea", beer: "cheers", wine: "wine",
    car: "driving", drive: "driving", work: "working", school: "school", home: "home", sleepy: "sleepy", tired: "tired",
    music: "music", song: "singing", sing: "singing", game: "gaming", football: "football", basketball: "basketball",
    soccer: "soccer", baseball: "baseball", horse: "horse", bird: "bird", fish: "fish", money: "money", rich: "rich",
    magic: "magic", ghost: "ghost", robot: "robot", rocket: "rocket", star: "star", hug: "hug", kiss: "kiss",
    hi: "hi", hey: "hey", bye: "bye", morning: "good morning", night: "good night", please: "please", sorry: "sorry",
    think: "thinking", idea: "idea", smart: "smart", fast: "fast", slow: "slow motion", secret: "secret", gift: "gift",
    family: "family", friend: "friends", mom: "mom", dad: "dad", grandpa: "grandpa", kids: "kids", puppy: "puppy", kitty: "kitten"
  };
  var KEEP_REPEAT = { very: 1, no: 1, ha: 1, haha: 1, bye: 1, yeah: 1, yes: 1, go: 1, so: 1, really: 1, hey: 1, ok: 1, okay: 1, oh: 1, wow: 1, more: 1, now: 1, that: 1, had: 1 };
  var QWORDS = /^(what|why|how|who|where|when|which|whose|is|are|do|does|did|can|could|would|will|should|qué|cómo|dónde|quién|cuándo|por qué)$/i;

  // ---- settings ----
  var opts = { size: MOBILE ? 34 : 52, emoji: true, fx: true, gifs: true, herald: false, bg: "dark", lang: "", name: "", style: "" };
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
  // Each voice (this device, or another device in the room) writes its own
  // line, in its own color and font. Tokens: {w, v} word, {end, v}, {quip, v}.
  var STYLES = ["classic", "ocean", "neon", "lime", "sunset", "violet"];
  var people = {};   // voice -> {name, style} from the room roster
  function styleOf(v) {
    var p = v === myVoice ? { style: opts.style } : people[v] || {};
    return STYLES.indexOf(p.style) >= 0 ? p.style : STYLES[Math.max(0, v) % STYLES.length];
  }
  function nameOf(v) {
    var n = v === myVoice ? opts.name : (people[v] || {}).name;
    return n || "Voice " + (v + 1);
  }
  var queue = [], cur = {}, myVoice = 0, sinceEmoji = 9, lastGif = 0, gifOff = false, gifTimer = 0, level = 0;

  function clean(w) { return w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, ""); }
  function lookup(map, c) { return map[c] || (c.length > 3 && c.slice(-1) === "s" ? map[c.slice(0, -1)] : undefined); }

  function newLine(v) {
    v = v || 0;
    var hello = $("cc-hello");
    if (hello) hello.remove();
    var lines = stage.querySelectorAll(".cc-line");
    Array.prototype.forEach.call(lines, function (l, i) {
      var age = lines.length - i;
      l.classList.toggle("old", age === 1);
      l.classList.toggle("older", age > 1);
    });
    var line = el("p", "cc-line cc-st-" + styleOf(v) + (v % 2 ? " cc-right" : ""));
    if (v >= 0 && wrap.classList.contains("multi")) line.appendChild(el("span", "cc-who", nameOf(v)));
    stage.appendChild(line);
    cur[v] = { el: line, first: "" };
    return line;
  }

  function trim() {
    // offsetTop ignores the flip transform; overflow sits above the top edge.
    while (stage.children.length > 1 && stage.firstChild.offsetTop < 0) stage.removeChild(stage.firstChild);
  }

  function show(word, v) {
    v = v || 0;
    if (!cur[v]) newLine(v);
    var line = cur[v].el;
    var c = clean(word);
    // Light cleanup for reading: drop stutters ("the the"), fix "i", and
    // capitalize the start. Real repeats like "very very" or "no no" stay.
    if (c && c === cur[v].last && !KEEP_REPEAT[c]) return;
    cur[v].last = c;
    if (/^i('|$)/.test(word)) word = "I" + word.slice(1);
    if (!cur[v].first) { cur[v].first = c; word = word.charAt(0).toUpperCase() + word.slice(1); }
    var span = el("span", "cc-w", word);
    var kind = lookup(FX, c);
    if (opts.fx) {
      if (kind) span.classList.add("fx-" + kind);
      else if (/^\d/.test(c)) span.classList.add("fx-num");
      if (!MOBILE && v === myVoice && level > 0.18) span.style.fontSize = (1 + Math.min(0.6, (level - 0.18) * 2.5)).toFixed(2) + "em";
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

  function endLine(v) {
    v = v || 0;
    if (!cur[v]) return;
    var line = cur[v].el, words = line.querySelectorAll(".cc-w"), last = words[words.length - 1];
    if (last && QWORDS.test(cur[v].first) && !/[?？]$/.test(last.textContent)) {
      last.textContent += "?";
      if (opts.fx) line.appendChild(el("span", "cc-emo fx-q", "❓"));
    } else if (last && !/[.!?,…。？！]$/.test(last.textContent)) {
      last.textContent += ".";
    }
    cur[v] = null;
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
      .then(function (d) {
        if (!d || !d.quip || !opts.herald || !running) return;
        queue.push({ quip: d.quip, v: myVoice });
        send({ t: "quip", quip: d.quip });
      })
      .catch(function () {})
      .then(function () { quipBusy = false; });
  }
  function showQuip(text, v) {
    endLine(v);
    var line = newLine(v);
    line.classList.add("cc-quip");
    line.textContent = "📜 " + text;
    cur[v || 0] = null;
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
    if (gifOff || now - lastGif < 8000) return;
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
    if (t && t.quip) showQuip(t.quip, t.v);
    else if (t && t.end) endLine(t.v);
    else if (t) show(t.w, t.v);
    var n = queue.length;
    setTimeout(tick, n > 20 ? 60 : n > 10 ? 110 : n > 4 ? 170 : 230);
  }
  tick();

  // ---- speech ----
  var rec = null, running = false, done = {}, starts = {}, t0 = 0, log = [], lock = null, restartTimer = 0;

  function say(msg) {
    newLine(-1).appendChild(el("span", "cc-err", msg));
    cur[-1] = null;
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
        var raw = words.slice(have, upto), fresh = dedupe(raw);
        if (raw.length && !fresh.length && !have) { done[i] = Infinity; continue; }   // a resent repeat
        fresh.forEach(function (w) { queue.push({ w: w, v: myVoice }); });
        if (fresh.length) send({ t: "words", words: fresh });
        done[i] = upto;
        if (r.isFinal) {
          if (words.length) {
            queue.push({ end: true, v: myVoice });
            send({ t: "end" });
            log.push({ voice: myVoice, start: starts[i] || 0, end: Date.now() - t0, text: r[0].transcript.trim() });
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
      queue.push({ end: true, v: myVoice });
      send({ t: "end" });
      if (running) restartTimer = setTimeout(function () { try { startRec(); } catch (e) {} }, 150);
    };
    try { rec.start(); } catch (e) {}
  }

  // Phones sometimes resend the tail of what they just heard when the mic
  // restarts. Drop a chunk that repeats the last few words shown a moment ago.
  var recent = [], recentAt = 0;
  function dedupe(fresh) {
    if (!fresh.length) return fresh;
    var now = Date.now(), norm = function (w) { return clean(w); };
    if (now - recentAt < 4000 && fresh.length >= 2) {
      var tail = recent.slice(-fresh.length).map(norm).join(" ");
      if (tail === fresh.map(norm).join(" ")) return [];
    }
    recent = recent.concat(fresh).slice(-12);
    recentAt = now;
    return fresh;
  }

  function stopRec() {
    clearTimeout(restartTimer);
    if (rec) { rec.onend = null; try { rec.stop(); } catch (e) {} rec = null; }
  }

  function setRunning(on) {
    running = on;
    go.textContent = on ? "🔇 Mute" : t0 ? "🎙 Unmute" : "🎙 Start";
    go.setAttribute("aria-label", on ? "Mute the microphone" : "Turn on the microphone");
    go.classList.toggle("on", on);
    wrap.classList.toggle("running", on);
    if (on) {
      if (!t0) t0 = Date.now();
      startRec();
      wakeLock();
      meter();
    } else {
      stopRec();
      queue.push({ end: true, v: myVoice });
      send({ t: "end" });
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
      return (i + 1) + "\n" + stamp(u.start) + " --> " + stamp(end) + "\n" + who(u) + u.text + "\n";
    }).join("\n"), "captions.srt", "application/x-subrip");
  });
  $("cc-txt").addEventListener("click", function () {
    if (!log.length) return say("Nothing captioned yet.");
    download(log.map(function (u) { return who(u) + u.text; }).join("\n") + "\n", "transcript.txt", "text/plain");
  });
  $("cc-clear").addEventListener("click", function () { stage.innerHTML = ""; cur = {}; queue = []; });

  // Speaker labels only once more than one voice has spoken.
  function who(u) {
    var many = log.some(function (x) { return x.voice !== log[0].voice; });
    return many ? nameOf(u.voice || 0) + ": " : "";
  }

  // ---- sync rooms ----
  // Devices that join the same code share captions live through a Scrypt
  // room on the server. Each device gets its own voice slot (color + font).
  var ws = null, room = "", wantRoom = false, retry = 0, remote = {};
  var ROOM_ABC = "ABCDEFGHJKMNPQRSTUVWXYZ23456789", pinger = 0;
  // A stable id per tab (survives reloads), so a reconnect replaces the old connection.
  var deviceId = "";
  try { deviceId = sessionStorage.getItem("scrypt-device") || ""; } catch (e) {}
  if (!deviceId) {
    deviceId = Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(9)), function (b) { return (b % 36).toString(36); }).join("");
    try { sessionStorage.setItem("scrypt-device", deviceId); } catch (e) {}
  }
  function send(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); }
  function roomStatus(text) { $("cc-room-status").textContent = text; }
  function join(code) {
    code = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
    if (code.length < 4) return roomStatus("Codes are 4 to 8 letters or numbers.");
    leave();
    room = code; wantRoom = true; retry = 0;
    $("cc-room-code").value = code;
    try { history.replaceState(null, "", "?room=" + code); } catch (e) {}
    connect();
  }
  function connect() {
    if (!wantRoom) return;
    roomStatus("Connecting to " + room + "...");
    var sock = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/api/crier/" + room + "?d=" + deviceId);
    ws = sock;
    clearInterval(pinger);
    pinger = setInterval(function () { if (ws === sock) send({ t: "ping" }); }, 25000);
    sock.onmessage = function (e) {
      if (ws !== sock) return;
      var m;
      try { m = JSON.parse(e.data); } catch (err) { return; }
      if (m.t === "hello") {
        retry = 0;
        if (cur[myVoice]) { cur[m.voice] = cur[myVoice]; cur[myVoice] = null; }
        myVoice = m.voice;
      }
      if (m.t === "hello") { sendMe(); return; }
      if (m.t === "roster") {
        people = {};
        m.people.forEach(function (p) { people[p.voice] = p; });
        wrap.classList.toggle("multi", m.people.length > 1);
        $("cc-sync").classList.add("on");
        roomStatus("Room " + room + ": " + m.people.length + " device" + (m.people.length === 1 ? "" : "s") + " connected.");
        showRoster(m.people);
        return;
      }
      if (m.voice === myVoice) return;
      if (!t0) t0 = Date.now();
      var v = m.voice, buf = remote[v] = remote[v] || { words: [], start: 0 };
      if (m.t === "words") {
        if (!buf.words.length) buf.start = Date.now() - t0;
        m.words.forEach(function (w) { queue.push({ w: w, v: v }); buf.words.push(w); });
      } else if (m.t === "end") {
        queue.push({ end: true, v: v });
        if (buf.words.length) log.push({ voice: v, start: buf.start, end: Date.now() - t0, text: buf.words.join(" ") });
        buf.words = [];
      } else if (m.t === "quip") {
        queue.push({ quip: m.quip, v: v });
      }
    };
    sock.onclose = function (e) {
      if (ws !== sock) return;   // an old connection we already replaced
      ws = null;
      clearInterval(pinger);
      if (!wantRoom) return;
      if (e.code === 1006 && retry > 4) return roomStatus("Can't reach room " + room + ". Check your connection, then tap Join.");
      retry++;
      roomStatus("Reconnecting to " + room + "...");
      setTimeout(connect, Math.min(10000, 1000 * retry));
    };
  }
  function sendMe() { send({ t: "me", name: opts.name, style: opts.style }); }
  function showRoster(list) {
    var box = $("cc-roster");
    box.innerHTML = "";
    list.forEach(function (p) {
      var chip = el("span", "cc-chip cc-st-" + (STYLES.indexOf(p.style) >= 0 ? p.style : STYLES[p.voice % STYLES.length]));
      chip.textContent = (p.name || "Voice " + (p.voice + 1)) + (p.voice === myVoice ? " (you)" : "");
      box.appendChild(chip);
    });
  }
  function leave() {
    wantRoom = false;
    clearInterval(pinger);
    var old = ws;
    ws = null;
    if (old) { old.onclose = null; old.onmessage = null; try { old.close(); } catch (e) {} }
    myVoice = 0; room = "";
    wrap.classList.remove("multi");
    $("cc-sync").classList.remove("on");
    people = {};
    $("cc-roster").innerHTML = "";
    roomStatus("Not connected. Make a room, then open this page on another device and enter the same code.");
    try { history.replaceState(null, "", location.pathname); } catch (e) {}
  }
  $("cc-name").value = opts.name;
  $("cc-style").value = opts.style;
  $("cc-name").addEventListener("change", function () {
    opts.name = this.value.replace(/[<>]/g, "").trim().slice(0, 20);
    saveOpts(); sendMe();
  });
  $("cc-style").addEventListener("change", function () { opts.style = this.value; saveOpts(); sendMe(); });
  $("cc-sync").addEventListener("click", function () { $("cc-roombox").hidden = !$("cc-roombox").hidden; });
  $("cc-room-new").addEventListener("click", function () {
    var c = "";
    var rnd = crypto.getRandomValues(new Uint32Array(6));
    for (var i = 0; i < 6; i++) c += ROOM_ABC[rnd[i] % ROOM_ABC.length];
    join(c);
  });
  $("cc-room-join").addEventListener("click", function () { join($("cc-room-code").value); });
  $("cc-room-code").addEventListener("keydown", function (e) { if (e.key === "Enter") join(this.value); });
  $("cc-room-leave").addEventListener("click", leave);
  $("cc-room-link").addEventListener("click", function () {
    if (!room) return roomStatus("Make or join a room first.");
    var link = location.origin + location.pathname + "?room=" + room;
    navigator.clipboard.writeText(link).then(function () { roomStatus("Link copied: " + link); }, function () { roomStatus(link); });
  });
  var startRoom = new URLSearchParams(location.search).get("room");
  if (startRoom) { $("cc-roombox").hidden = false; join(startRoom); }
})();
