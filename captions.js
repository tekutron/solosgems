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
  // Every spoken sentence is one line that updates in place: as the speech
  // engine corrects itself, words already on screen are swapped, never added
  // twice. Lines from other devices in a room work the same way, each in that
  // person's own color and font. Words are revealed at a steady pace.
  var STYLES = ["classic", "ocean", "neon", "lime", "sunset", "violet"];
  var people = {};   // voice -> {name, style} from the room roster
  function styleOf(v) {
    var p = people[v] || (v === myVoice ? { style: opts.style } : {});
    return STYLES.indexOf(p.style) >= 0 ? p.style : STYLES[Math.max(0, v) % STYLES.length];
  }
  function nameOf(v) {
    var p = people[v] || (v === myVoice ? { name: opts.name } : {});
    return p.name || "Voice " + (v + 1);
  }
  var utts = {}, order = [], myVoice = 0, sinceEmoji = 9, lastGif = 0, gifOff = false, gifTimer = 0, level = 0;

  function clean(w) { return w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, ""); }
  function lookup(map, c) { return map[c] || (c.length > 3 && c.slice(-1) === "s" ? map[c.slice(0, -1)] : undefined); }

  // Light cleanup for reading: drop stutters ("the the"), fix "i", capitalize
  // the start and end with "." or "?". Real repeats like "very very" stay.
  function tidy(words, final) {
    var out = [];
    words.forEach(function (w) {
      var c = clean(w), prev = out.length ? clean(out[out.length - 1]) : "";
      if (c && c === prev && !KEEP_REPEAT[c]) return;
      if (/^i('|$)/.test(w)) w = "I" + w.slice(1);
      out.push(w);
    });
    if (out.length) out[0] = out[0].charAt(0).toUpperCase() + out[0].slice(1);
    if (final && out.length) {
      var last = out.length - 1;
      if (!/[.!?,…。？！]$/.test(out[last])) out[last] += QWORDS.test(clean(out[0])) ? "?" : ".";
    }
    return out;
  }

  function newLine(v) {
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
    return line;
  }

  function trim() {
    // offsetTop ignores the flip transform; overflow sits above the top edge.
    while (stage.children.length > 1 && stage.firstChild.offsetTop < 0) stage.removeChild(stage.firstChild);
  }

  function fxClass(span, c, kind) {
    span.className = "cc-w";
    if (!opts.fx) return;
    if (kind) span.classList.add("fx-" + kind);
    else if (/^\d/.test(c)) span.classList.add("fx-num");
  }

  // The latest words for one sentence (key = voice + sentence id).
  function update(v, key, words, final) {
    var u = utts[key];
    if (!u) {
      if (!words.length) return;
      u = utts[key] = { v: v, key: key, el: null, units: [], words: [], final: false };
      order.push(u);
    }
    u.words = tidy(words, final);
    u.final = final;
    for (var i = 0; i < Math.min(u.units.length, u.words.length); i++) {
      var span = u.units[i].firstChild;
      if (span.textContent !== u.words[i]) {
        var c = clean(u.words[i]);
        span.textContent = u.words[i];
        fxClass(span, c, lookup(FX, c));
      }
    }
    while (u.units.length > u.words.length) u.units.pop().remove();
    if (final && u.units.length >= u.words.length) finish(u);
  }

  function reveal(u) {
    if (!u.el) u.el = newLine(u.v);
    var word = u.words[u.units.length], c = clean(word), kind = lookup(FX, c);
    var unit = el("span", "cc-unit"), span = el("span", "cc-w", word);
    fxClass(span, c, kind);
    if (opts.fx && !MOBILE && u.v === myVoice && level > 0.18) span.style.fontSize = (1 + Math.min(0.6, (level - 0.18) * 2.5)).toFixed(2) + "em";
    unit.appendChild(span);
    sinceEmoji++;
    var emo = lookup(EMOJI, c);
    if (opts.emoji && emo && sinceEmoji >= 3) {
      unit.appendChild(el("span", "cc-emo", emo));
      sinceEmoji = 0;
    }
    u.el.appendChild(unit);
    u.units.push(unit);
    if (opts.fx && FLOAT[kind]) burst(FLOAT[kind]);
    var q = lookup(GIFQ, c);
    if (opts.gifs && q) gif(q);
    if (u.final && u.units.length >= u.words.length) finish(u);
    trim();
  }

  function finish(u) {
    if (u.done) return;
    u.done = true;
    order.splice(order.indexOf(u), 1);
    delete utts[u.key];
    if (!u.words.length) { if (u.el) u.el.remove(); return; }
    var last = u.words[u.words.length - 1];
    if (u.el && opts.fx && /\?$/.test(last)) u.el.appendChild(el("span", "cc-emo fx-q", "❓"));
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
        showQuip(d.quip, myVoice);
        send({ t: "quip", quip: d.quip });
      })
      .catch(function () {})
      .then(function () { quipBusy = false; });
  }
  function showQuip(text, v) {
    var line = newLine(v);
    line.classList.add("cc-quip");
    line.textContent = "📜 " + text;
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

  // Steady reveal: one word at a time, oldest sentence first, at a calm rate
  // that speeds up only when words pile up, so the lag stays short and even.
  function tick() {
    var pending = 0, next = null;
    order.forEach(function (u) {
      var left = u.words.length - u.units.length;
      pending += Math.max(0, left);
      if (left > 0 && !next) next = u;
    });
    if (next) reveal(next);
    setTimeout(tick, pending > 20 ? 60 : pending > 10 ? 110 : pending > 4 ? 170 : 230);
  }
  tick();

  // ---- speech ----
  var rec = null, running = false, session = 0, starts = {}, t0 = 0, log = [], lock = null, restartTimer = 0, lastFinal = { words: [], at: -1e9 };

  function say(msg) {
    var line = newLine(-1);
    line.appendChild(el("span", "cc-err", msg));
  }

  // A sentence from this device: show it, share it with the room, and log it
  // once it's final.
  function heard(id, raw, final) {
    var words = raw.trim().split(/\s+/).filter(Boolean);
    if (!words.length && !final) return;
    if (starts[id] == null) starts[id] = Date.now() - t0;
    // The speech engine often echoes the end of the last sentence as a new
    // one ("...click start." then "start"), and may leave it hanging until the
    // mic resets. Hide a sentence that began right after the last one ended
    // and only repeats its tail.
    if (words.length && words.length <= lastFinal.words.length && starts[id] - lastFinal.at < 3000) {
      var tail = lastFinal.words.slice(-words.length).map(clean).join(" ");
      if (tail === words.map(clean).join(" ")) words = [];
    }
    update(myVoice, "me" + id, words, final);
    send({ t: "text", id: id, words: words.slice(0, 60), final: final });
    if (final && words.length) {
      var shown = tidy(words, true);
      lastFinal = { words: words, at: Date.now() - t0 };
      log.push({ voice: myVoice, start: starts[id] || 0, end: Date.now() - t0, text: shown.join(" ") });
      maybeQuip(words.length);
    }
  }

  function startRec() {
    rec = new SR();
    rec.lang = opts.lang;
    rec.interimResults = true;
    rec.continuous = !MOBILE;   // mobile browsers repeat words in continuous mode
    var s = ++session, finals = {}, openId = "";
    rec.onresult = function (e) {
      if (MOBILE) {
        // One sentence per mic session on phones; take the fullest version.
        var best = "", fin = false;
        for (var j = 0; j < e.results.length; j++) {
          var t = e.results[j][0].transcript;
          if (t.length >= best.length) best = t;
          if (e.results[j].isFinal) fin = true;
        }
        heard(s + "-0", best, fin);
        return;
      }
      // Chrome sends the sentence in progress as several pieces and merges
      // them on a pause. Show the pieces as one line, keyed by where the open
      // part starts, and clear any leftover line the moment it's merged away.
      var open = -1, parts = [];
      for (var i = 0; i < e.results.length; i++) {
        var r = e.results[i];
        if (r.isFinal) {
          if (!finals[s + "-" + i]) { finals[s + "-" + i] = 1; heard(s + "-" + i, r[0].transcript, true); }
        } else {
          if (open < 0) open = i;
          parts.push(r[0].transcript.trim());
        }
      }
      var id = open < 0 ? "" : s + "-" + open;
      if (openId && openId !== id && !finals[openId]) heard(openId, "", true);
      openId = id;
      if (id) heard(id, parts.join(" "), false);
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
      settle();
      if (running) restartTimer = setTimeout(function () { try { startRec(); } catch (e) {} }, 150);
    };
    try { rec.start(); } catch (e) {}
  }

  // When the mic stops, any sentence still in progress is final as it stands.
  function settle() {
    order.slice().forEach(function (u) {
      if (u.v === myVoice && !u.final && u.key.slice(0, 2) === "me") heard(u.key.slice(2), u.words.join(" ").replace(/[.?]$/, ""), true);
    });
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
      settle();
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
  $("cc-clear").addEventListener("click", function () { stage.innerHTML = ""; utts = {}; order = []; });

  // Speaker labels only once more than one voice has spoken.
  function who(u) {
    var many = log.some(function (x) { return x.voice !== log[0].voice; });
    return many ? nameOf(u.voice || 0) + ": " : "";
  }

  // ---- sync rooms ----
  // Devices that join the same code share captions live through a Scrypt
  // room on the server. Each device gets its own voice slot (color + font).
  var ws = null, room = "", wantRoom = false, retry = 0, remote = {};
  var styleNote = "";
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
  function lockMe(on) {
    $("cc-style").disabled = on;
    $("cc-lockhint").hidden = !on;
  }
  function connect() {
    if (!wantRoom) return;
    lockMe(true);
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
        myVoice = m.voice;
        sendMe();
        return;
      }
      if (m.t === "you") {
        var got = m.style, wanted = opts.style;
        styleNote = wanted && got !== wanted ? " Your style was taken, so you got " + got + "." : "";
        return;
      }
      if (m.t === "roster") {
        people = {};
        m.people.forEach(function (p) { people[p.voice] = p; });
        wrap.classList.toggle("multi", m.people.length > 1);
        $("cc-sync").classList.add("on");
        roomStatus("Room " + room + ": " + m.people.length + " device" + (m.people.length === 1 ? "" : "s") + " connected." + styleNote);
        showRoster(m.people);
        return;
      }
      if (m.voice === myVoice) return;
      if (!t0) t0 = Date.now();
      var v = m.voice, key = v + ":" + m.id;
      if (m.t === "text") {
        if (remote[key] == null) remote[key] = Date.now() - t0;
        update(v, key, m.words, m.final);
        if (m.final) {
          if (m.words.length) log.push({ voice: v, start: remote[key], end: Date.now() - t0, text: tidy(m.words, true).join(" ") });
          delete remote[key];
        }
      } else if (m.t === "quip") {
        showQuip(m.quip, v);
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
  // In a room, keep the style the room gave us; only the name may change.
  function sendMe() { send({ t: "me", name: opts.name, style: (ws && people[myVoice] && people[myVoice].style) || opts.style }); }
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
    lockMe(false);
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
    saveOpts();
    sendMe();
  });
  $("cc-style").addEventListener("change", function () { opts.style = this.value; saveOpts(); });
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
