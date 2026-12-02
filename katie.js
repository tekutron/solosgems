/* Katie: a simple life organizer behind a passcode. A weekly chore schedule
   (check marks kept per week, Daily per day), a to-do list, a grocery list
   and a calendar of appointments. There is one board, kept on the server, so
   every device sees the same thing. Edits save a moment after you make them;
   if two devices change things at once, both sets of changes are merged. */
(function () {
  "use strict";
  const { katieDefaults, katieParse } = window.KatieCore;
  const $ = (id) => document.getElementById(id);
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => (b % 36).toString(36)).join("");
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function store(k, v) { try { if (v == null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch (e) {} }
  function load(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
  // The old version kept a board copy in this browser; nothing private stays here now.
  try { ["katie-code", "katie-doc", "katie-tab"].forEach((k) => localStorage.removeItem(k)); } catch (e) {}

  // ---- dates (all local) ----
  const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const CARD_DAY = { mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6, sun: 0 };
  const pad = (n) => String(n).padStart(2, "0");
  const iso = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  const fromIso = (s) => { const p = s.split("-"); return new Date(+p[0], +p[1] - 1, +p[2]); };
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const today = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); };
  const monday = (d) => addDays(d, -((d.getDay() + 6) % 7));
  const short = (d) => MONTHS[d.getMonth()].slice(0, 3) + " " + d.getDate();
  function niceTime(t) {
    if (!t) return "";
    const h = +t.slice(0, 2), m = t.slice(3);
    return ((h + 11) % 12 + 1) + (m === "00" ? "" : ":" + m) + (h < 12 ? " AM" : " PM");
  }

  // ---- server ----
  let token = load("katie-token"), doc = null, base = null, rev = 0, feedKey = "";
  function api(path, opts) {
    opts = opts || {};
    opts.headers = Object.assign({ "Content-Type": "application/json", Authorization: "Bearer " + (token || "") }, opts.headers || {});
    opts.cache = "no-store";
    return fetch("/api/katie/" + path, opts).then((r) => r.json().catch(() => ({})).then((j) => ({ status: r.status, j: j })));
  }

  // Three-way merge: start from the server's copy and replay what this device
  // changed since it last synced (adds, edits, removals, check marks).
  function merge(b, l, s) {
    if (same(l, b)) return s === undefined ? undefined : clone(s);
    if (same(s, b)) return l === undefined ? undefined : clone(l);
    const idList = (a) => Array.isArray(a) && a.every((x) => x && typeof x === "object" && x.id);
    if (idList(l) && idList(s)) {
      const bm = {}, lm = {}, sm = {};
      (idList(b) ? b : []).forEach((x) => { bm[x.id] = x; });
      l.forEach((x) => { lm[x.id] = x; });
      s.forEach((x) => { sm[x.id] = x; });
      const out = [];
      s.forEach((x) => {
        if (bm[x.id] && !lm[x.id]) return;            // removed here
        out.push(lm[x.id] ? merge(bm[x.id], lm[x.id], x) : clone(x));
      });
      l.forEach((x, i) => {
        if (sm[x.id] || bm[x.id]) return;             // already placed, or removed there
        out.splice(Math.min(i, out.length), 0, clone(x)); // added here
      });
      return out;
    }
    const isObj = (o) => o && typeof o === "object" && !Array.isArray(o);
    if (isObj(l) && isObj(s)) {
      const out = {}, bb = isObj(b) ? b : {};
      new Set(Object.keys(l).concat(Object.keys(s))).forEach((k) => {
        const v = merge(bb[k], l[k], s[k]);
        if (v !== undefined) out[k] = v;
      });
      return out;
    }
    // One side removed a whole group (like a week's check marks) while the
    // other changed inside it: apply the changes to an empty group.
    if (isObj(b) && (isObj(l) || l === undefined) && (isObj(s) || s === undefined)) {
      const r = merge(b, l || {}, s || {});
      return Object.keys(r).length ? r : undefined;
    }
    return l === undefined ? undefined : clone(l);    // both changed the same thing: this device wins
  }

  let edits = 0, sentEdits = 0, inflight = false, saveTimer = 0;
  function status(t, bad) { const n = $("kt-save"); n.textContent = t; n.classList.toggle("bad", !!bad); }
  const unsaved = () => edits !== sentEdits || inflight;
  function changed() {
    edits++;
    status("Saving...");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(push, 700);
  }
  function push() {
    clearTimeout(saveTimer);
    if (inflight || !token || !doc || edits === sentEdits) return;
    inflight = true;
    const n = edits, sent = clone(doc);
    api("board", { method: "PUT", body: JSON.stringify({ baseRev: rev, doc: sent }) }).then((r) => {
      inflight = false;
      if (r.status === 200) {
        rev = r.j.rev; base = sent; sentEdits = n;
        if (edits !== sentEdits) push(); else status("Saved ✓");
      } else if (r.status === 409) {
        doc = merge(base, doc, r.j.doc || sent);
        base = r.j.doc; rev = r.j.rev;
        render(false);
        push();
      } else if (r.status === 401) {
        status("Locked. Enter your code to save.", true);
        lock(false);
      } else {
        status("Not saved: " + (r.j.error || "server error") + ". Retrying...", true);
        saveTimer = setTimeout(push, 5000);
      }
    }).catch(() => {
      inflight = false;
      status("Not saved yet: no connection. Retrying...", true);
      saveTimer = setTimeout(push, 5000);
    });
  }
  // Pick up changes made on another device (or by the Shortcut).
  function pull() {
    if (!token || inflight || !doc) return;
    api("board").then((r) => {
      if (r.status === 401) return lock(false);
      if (r.status !== 200 || inflight || r.j.rev === rev || !r.j.doc) return;
      doc = unsaved() ? merge(base, doc, r.j.doc) : clone(r.j.doc);
      base = r.j.doc; rev = r.j.rev; feedKey = r.j.key || feedKey;
      render(false);
      if (unsaved()) push();
    }).catch(() => {});
  }
  setInterval(() => { if (document.visibilityState === "visible") pull(); }, 20000);
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") { hiddenAt = Date.now(); push(); return; }
    // Lock again after 15 minutes away, like a phone.
    if (token && hiddenAt && Date.now() - hiddenAt > 15 * 60000 && !unsaved()) return lock(true);
    pull();
  });
  window.addEventListener("beforeunload", (e) => { if (unsaved()) { push(); e.preventDefault(); e.returnValue = ""; } });

  function open() {
    status("Loading...");
    return api("board").then((r) => {
      if (r.status !== 200) return lock(false);
      feedKey = r.j.key || "";
      if (r.j.doc) {
        // Keep anything typed while locked out, merged onto the saved copy.
        doc = doc && unsaved() ? merge(base, doc, r.j.doc) : clone(r.j.doc);
        base = r.j.doc; rev = r.j.rev;
      } else if (!doc) { doc = katieDefaults(uid); base = null; rev = r.j.rev || 0; edits++; }
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      doc.settings = doc.settings || {};
      if (tz && doc.settings.tz !== tz) { doc.settings.tz = tz; edits++; }
      $("kt-lock").hidden = true;
      $("kt-app").hidden = false;
      tab(load("katie-tab") || "week");
      render(true);
      if (edits !== sentEdits) push(); else status("Saved ✓");
    }).catch(() => { status("No connection. Try again in a moment.", true); });
  }

  // ---- lock screen ----
  let pin = "", pinLen = 4, waitTimer = 0, checking = false;
  const LETTERS = ["", "ABC", "DEF", "GHI", "JKL", "MNO", "PQRS", "TUV", "WXYZ", "+"];
  function clock() {
    const d = new Date();
    $("kt-lock-time").textContent = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }).replace(/\s?[AP]M/i, "");
    $("kt-lock-date").textContent = DAY_NAMES[d.getDay()] + ", " + MONTHS[d.getMonth()] + " " + d.getDate();
  }
  function dots() {
    const box = $("kt-dots");
    box.innerHTML = "";
    for (let i = 0; i < pinLen; i++) box.append(el("span", "kt-dot-pin" + (i < pin.length ? " on" : "")));
  }
  function buildPad() {
    const pad = $("kt-pad");
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 0].forEach((n) => {
      const b = el("button", "kt-key" + (n === 0 ? " zero" : ""));
      b.type = "button";
      b.setAttribute("aria-label", String(n));
      b.append(el("span", "kt-key-n", n), el("span", "kt-key-l", LETTERS[n === 0 ? 9 : n - 1] || " "));
      b.onclick = () => press(String(n));
      pad.append(b);
    });
  }
  function press(d) {
    if (waitTimer || checking || pin.length >= pinLen) return;
    pin += d;
    dots();
    if (pin.length === pinLen) setTimeout(tryPin, 120);
  }
  $("kt-del").onclick = () => { if (!checking) { pin = pin.slice(0, -1); dots(); } };
  document.addEventListener("keydown", (e) => {
    if ($("kt-lock").hidden) return;
    if (/^\d$/.test(e.key)) press(e.key);
    else if (e.key === "Backspace" && !checking) { pin = pin.slice(0, -1); dots(); }
  });
  function wait(sec) {
    const title = $("kt-lock-title");
    clearInterval(waitTimer);
    const tick = () => {
      if (sec <= 0) { clearInterval(waitTimer); waitTimer = 0; title.textContent = "Enter Passcode"; $("kt-pad").classList.remove("off"); return; }
      title.textContent = "Too many tries. Try again in " + (sec >= 60 ? Math.ceil(sec / 60) + " min" : sec + " sec");
      sec--;
    };
    $("kt-pad").classList.add("off");
    tick();
    waitTimer = setInterval(tick, 1000);
  }
  function tryPin() {
    checking = true;
    fetch("/api/katie/unlock", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pin: pin }), cache: "no-store" })
      .then((r) => r.json().catch(() => ({})).then((j) => ({ status: r.status, j: j })))
      .then((r) => {
        checking = false;
        pin = "";
        dots();
        if (r.j.token) {
          token = r.j.token;
          store("katie-token", token);
          return open();
        }
        const box = $("kt-dots");
        box.classList.remove("shake"); void box.offsetWidth; box.classList.add("shake");
        if (navigator.vibrate) navigator.vibrate(200);
        if (r.j.wait) wait(r.j.wait);
        else $("kt-lock-title").textContent = "Wrong passcode. Try again.";
      })
      .catch(() => { checking = false; pin = ""; dots(); $("kt-lock-title").textContent = "No connection. Try again."; });
  }
  // tellServer: the Lock button (end this session and forget the board).
  // Otherwise the session ran out; keep unsaved edits to send after unlocking.
  function lock(tellServer) {
    if (tellServer && token) api("lock", { method: "POST" }).catch(() => {});
    token = null;
    store("katie-token", null);
    if (tellServer) {
      doc = null; base = null; rev = 0; edits = sentEdits = 0; feedKey = "";
      // Wipe the board from the page too, not just hide it.
      ["kt-grid", "kt-todos", "kt-groceries", "kt-month", "kt-day", "kt-title", "kt-toast"].forEach((id) => { $(id).textContent = ""; });
      $("kt-webcal").href = "#";
    }
    pin = "";
    $("kt-app").hidden = true;
    $("kt-lock").hidden = false;
    if (!waitTimer) $("kt-lock-title").textContent = "Enter Passcode";
    fetch("/api/katie/unlock", { cache: "no-store" }).then((r) => r.json()).then((j) => {
      if (j.len) { pinLen = j.len; dots(); }
      if (j.wait) wait(j.wait);
    }).catch(() => {});
    dots(); clock();
  }
  setInterval(clock, 10000);
  $("kt-lockbtn").onclick = () => {
    if (unsaved()) { push(); return status("Saving first. Tap Lock again in a second.", true); }
    lock(true);
  };

  // ---- shared list row ----
  // A row: a circle to cross it off, text you can tap to edit (clear it to
  // remove), an optional extra bit (a date or time), and an x to remove.
  function row(o) {
    const li = el("li", o.done ? "done" : "");
    const check = el("button", "kt-check");
    check.type = "button";
    check.setAttribute("aria-label", (o.done ? "Mark not done: " : "Cross off: ") + o.text);
    check.onclick = () => { o.toggle(); changed(); render(true); };
    const text = el("span", "kt-text", o.text);
    text.contentEditable = "true";
    text.spellcheck = true;
    text.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); text.blur(); } };
    text.onblur = () => {
      const t = text.textContent.replace(/\s+/g, " ").trim();
      if (t === o.text) return;
      if (t) o.edit(t); else o.remove();
      changed(); later();
    };
    li.append(check, text);
    if (o.extra) li.append(o.extra);
    const x = el("button", "kt-x", "×");
    x.type = "button";
    x.setAttribute("aria-label", "Remove: " + o.text);
    x.onclick = () => { o.remove(); changed(); render(true); };
    li.append(x);
    return li;
  }
  function addForm(ph, onAdd) {
    const f = el("form", "kt-add");
    const i = el("input");
    i.placeholder = ph;
    i.setAttribute("aria-label", ph);
    i.autocomplete = "off";
    f.append(i);
    f.onsubmit = (e) => {
      e.preventDefault();
      const t = i.value.trim();
      if (!t) return;
      onAdd(t); changed(); render(true);
      const again = Array.from(document.querySelectorAll(".kt-add input")).find((n) => n.getAttribute("aria-label") === ph);
      if (again) again.focus();
    };
    return f;
  }
  function editable(node, get, set) {
    node.textContent = get();
    node.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); node.blur(); } };
    node.onblur = () => { const t = node.textContent.replace(/\s+/g, " ").trim(); if (t !== get()) { set(t); changed(); later(); } };
  }
  // Check marks: "w<monday>" for the weekly cards, "d<date>" for Daily.
  // Reading never creates an empty record; only a check mark does.
  function marks(key) {
    return {
      has: (id) => !!(doc.done[key] && doc.done[key][id]),
      flip: (id) => {
        const set = doc.done[key] || (doc.done[key] = {});
        if (set[id]) delete set[id]; else set[id] = 1;
        if (!Object.keys(set).length) delete doc.done[key];
      }
    };
  }
  const keyFor = (card, date) => card.id === "daily" ? "d" + iso(date) : "w" + iso(monday(date));
  function choreRow(card, it, date) {
    const m = marks(keyFor(card, date));
    return row({
      text: it.text, done: m.has(it.id),
      toggle: () => m.flip(it.id),
      edit: (t) => { it.text = t; },
      remove: () => { card.items.splice(card.items.indexOf(it), 1); }
    });
  }

  // ---- schedule: Daily across the top, then Monday to Sunday ----
  let weekStart = monday(today()), dailyDay = iso(today());
  function renderWeek() {
    const end = addDays(weekStart, 6), now = today(), thisWeek = iso(weekStart) === iso(monday(now));
    $("kt-weeklabel").textContent = "Week of " + short(weekStart) + " to " + short(end) + (thisWeek ? " (this week)" : "");
    editable($("kt-title"), () => doc.title, (t) => { doc.title = t || "Schedule"; });
    if (fromIso(dailyDay) < weekStart || fromIso(dailyDay) > end) dailyDay = iso(thisWeek ? now : weekStart);
    const grid = $("kt-grid");
    grid.innerHTML = "";
    doc.cards.forEach((card) => {
      const daily = card.id === "daily";
      const date = daily ? fromIso(dailyDay) : addDays(weekStart, (CARD_DAY[card.id] + 6) % 7);
      const sec = el("section", "kt-card" + (daily ? " daily" : "") + (!daily && iso(date) === iso(now) ? " today" : ""));
      const tab = el("div", "kt-tab");
      tab.append(el("span", "kt-day-name", card.name.toUpperCase()));
      if (!daily) tab.append(el("span", "kt-date", short(date)));
      sec.append(tab);
      const paper = el("div", "kt-paper");
      if (daily) {
        const chips = el("div", "kt-chips");
        for (let i = 0; i < 7; i++) {
          const d = addDays(weekStart, i);
          const b = el("button", "kt-chip" + (iso(d) === dailyDay ? " on" : "") + (iso(d) === iso(now) ? " now" : ""), DAY_NAMES[d.getDay()].slice(0, 3) + " " + d.getDate());
          b.type = "button";
          b.onclick = () => { dailyDay = iso(d); renderWeek(); };
          chips.append(b);
        }
        paper.append(chips);
      }
      const sub = el("div", "kt-sub");
      sub.contentEditable = "true";
      sub.dataset.ph = "+ heading";
      editable(sub, () => card.sub, (t) => { card.sub = t; });
      paper.append(sub);
      const ul = el("ul", "kt-items");
      card.items.forEach((it) => ul.append(choreRow(card, it, date)));
      paper.append(ul, addForm("+ Add to " + card.name, (t) => card.items.push({ id: uid(), text: t })));
      sec.append(paper);
      grid.append(sec);
    });
  }
  $("kt-prev").onclick = () => { weekStart = addDays(weekStart, -7); renderWeek(); };
  $("kt-next").onclick = () => { weekStart = addDays(weekStart, 7); renderWeek(); };
  $("kt-thisweek").onclick = () => { weekStart = monday(today()); dailyDay = iso(today()); renderWeek(); };

  // ---- lists ----
  function todoRow(t) {
    const due = el("input", "kt-due" + (t.due ? "" : " none"));
    due.type = "date";
    due.value = t.due || "";
    due.setAttribute("aria-label", "Due date for " + t.text);
    if (t.due && !t.done && t.due < iso(today())) due.classList.add("late");
    due.onchange = () => { t.due = due.value; changed(); render(true); };
    return row({
      text: t.text, done: t.done, extra: due,
      toggle: () => { t.done = !t.done; }, edit: (x) => { t.text = x; },
      remove: () => { doc.todos.splice(doc.todos.indexOf(t), 1); }
    });
  }
  function renderLists() {
    const todos = $("kt-todos");
    todos.innerHTML = "";
    const k = (t) => (t.done ? "1" : "0") + (t.due || "9999");
    doc.todos.slice().sort((a, b) => k(a) < k(b) ? -1 : k(a) > k(b) ? 1 : 0).forEach((t) => todos.append(todoRow(t)));
    if (!doc.todos.length) todos.append(el("li", "kt-empty", "Nothing to do. Nice."));
    const gro = $("kt-groceries");
    gro.innerHTML = "";
    doc.groceries.slice().sort((a, b) => a.done - b.done).forEach((g) => gro.append(row({
      text: g.text, done: g.done,
      toggle: () => { g.done = !g.done; }, edit: (x) => { g.text = x; },
      remove: () => { doc.groceries.splice(doc.groceries.indexOf(g), 1); }
    })));
    if (!doc.groceries.length) gro.append(el("li", "kt-empty", "List is empty."));
  }
  $("kt-todo-add").onsubmit = (e) => {
    e.preventDefault();
    const f = e.target, t = f[0].value.trim();
    if (!t) return;
    doc.todos.push({ id: uid(), text: t, done: false, due: f[1].value || "" });
    f[0].value = ""; f[1].value = "";
    changed(); render(true); f[0].focus();
  };
  $("kt-grocery-add").onsubmit = (e) => {
    e.preventDefault();
    const i = e.target[0];
    i.value.split(/\s*,\s*/).filter(Boolean).forEach((t) => doc.groceries.push({ id: uid(), text: t, done: false }));
    i.value = "";
    changed(); render(true); i.focus();
  };
  document.querySelectorAll(".kt-clear").forEach((b) => {
    b.onclick = () => { const k = b.dataset.clear; doc[k] = doc[k].filter((x) => !x.done); changed(); render(true); };
  });

  // ---- calendar ----
  let month = new Date(today().getFullYear(), today().getMonth(), 1), picked = iso(today());
  const apptsOn = (d) => doc.appts.filter((a) => a.date === d).sort((a, b) => (a.time || "").localeCompare(b.time || ""));
  function renderCal() {
    $("kt-monthlabel").textContent = MONTHS[month.getMonth()] + " " + month.getFullYear();
    const grid = $("kt-month");
    grid.innerHTML = "";
    ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].forEach((n) => grid.append(el("div", "kt-dow", n)));
    const start = monday(month), now = iso(today());
    for (let i = 0; i < 42; i++) {
      const d = addDays(start, i), ds = iso(d);
      if (i % 7 === 0 && i > 0 && d.getMonth() !== month.getMonth()) break;
      const cell = el("button", "kt-cell" + (d.getMonth() !== month.getMonth() ? " out" : "") + (ds === now ? " now" : "") + (ds === picked ? " on" : ""));
      cell.type = "button";
      cell.setAttribute("aria-label", DAY_NAMES[d.getDay()] + " " + MONTHS[d.getMonth()] + " " + d.getDate());
      cell.append(el("span", "kt-num", d.getDate()));
      const list = apptsOn(ds);
      list.slice(0, 3).forEach((a) => cell.append(el("span", "kt-ev" + (a.done ? " done" : ""), (a.time ? niceTime(a.time).replace(" ", "").toLowerCase() + " " : "") + a.title)));
      if (list.length > 3) cell.append(el("span", "kt-ev more", "+" + (list.length - 3) + " more"));
      if (doc.todos.some((t) => t.due === ds && !t.done)) cell.append(el("span", "kt-dot", "to do"));
      cell.onclick = () => { picked = ds; renderCal(); };
      grid.append(cell);
    }
    renderDay();
  }
  function renderDay() {
    const box = $("kt-day"), d = fromIso(picked);
    box.innerHTML = "";
    box.append(el("h2", "", DAY_NAMES[d.getDay()] + ", " + MONTHS[d.getMonth()] + " " + d.getDate()));
    box.append(el("h3", "", "Appointments"));
    const ul = el("ul", "kt-items");
    apptsOn(picked).forEach((a) => {
      const extra = el("span", "kt-when");
      const time = el("input");
      time.type = "time";
      time.value = a.time || "";
      time.setAttribute("aria-label", "Time for " + a.title);
      time.onchange = () => { a.time = time.value; changed(); render(true); };
      const rem = $("kt-remind").cloneNode(true);
      rem.removeAttribute("id");
      rem.value = a.remind == null ? "" : String(a.remind);
      rem.setAttribute("aria-label", "Reminder for " + a.title);
      rem.onchange = () => { a.remind = rem.value; changed(); };
      extra.append(time, rem);
      ul.append(row({
        text: a.title, done: !!a.done, extra: extra,
        toggle: () => { a.done = !a.done; }, edit: (t) => { a.title = t; },
        remove: () => { doc.appts.splice(doc.appts.indexOf(a), 1); }
      }));
    });
    if (!apptsOn(picked).length) ul.append(el("li", "kt-empty", "No appointments."));
    box.append(ul, addForm("+ Add an appointment (like Dentist 3pm)", (t) => addAppt(t, picked)));
    // That day's chores from the schedule, checkable right here.
    const chores = el("ul", "kt-items");
    doc.cards.forEach((card) => {
      if (card.id !== "daily" && CARD_DAY[card.id] !== d.getDay()) return;
      card.items.forEach((it) => chores.append(choreRow(card, it, d)));
    });
    box.append(el("h3", "", "Chores"), chores);
    const due = doc.todos.filter((t) => t.due === picked);
    if (due.length) {
      const tl = el("ul", "kt-items");
      due.forEach((t) => tl.append(todoRow(t)));
      box.append(el("h3", "", "To do"), tl);
    }
  }
  $("kt-mprev").onclick = () => { month = new Date(month.getFullYear(), month.getMonth() - 1, 1); renderCal(); };
  $("kt-mnext").onclick = () => { month = new Date(month.getFullYear(), month.getMonth() + 1, 1); renderCal(); };
  $("kt-mtoday").onclick = () => { month = new Date(today().getFullYear(), today().getMonth(), 1); picked = iso(today()); renderCal(); };

  // ---- quick add ----
  // On a picked calendar day, a plain "Dentist 3pm" lands on that day.
  function addAppt(text, dayIso) {
    const p = katieParse(text, iso(today()));
    const saidDay = p.date !== iso(today()) || /\b(today|tonight)\b/i.test(text);
    const a = { id: uid(), title: p.title, date: dayIso && !saidDay ? dayIso : p.date, time: p.time, remind: doc.settings.remind == null ? "30" : doc.settings.remind };
    doc.appts.push(a);
    return a;
  }
  let toastTimer = 0;
  function toast(t) {
    const n = $("kt-toast");
    n.textContent = t;
    n.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { n.hidden = true; }, 4000);
  }
  function quick(to) {
    const i = $("kt-quick-in"), t = i.value.trim();
    if (!t) { i.focus(); return toast("Type something first, like: Dentist fri 3pm"); }
    if (to === "appt") {
      const a = addAppt(t, null), d = fromIso(a.date);
      picked = a.date;
      month = new Date(d.getFullYear(), d.getMonth(), 1);
      toast("Added " + a.title + " on " + DAY_NAMES[d.getDay()] + " " + short(d) + (a.time ? " at " + niceTime(a.time) : "") + ". It's on the calendar.");
    } else if (to === "todo") {
      const p = katieParse(t, iso(today()));
      doc.todos.push({ id: uid(), text: p.found ? p.title : t, done: false, due: p.found ? p.date : "" });
      toast("Added to your to do list" + (p.found ? ", due " + short(fromIso(p.date)) : ""));
    } else {
      const items = t.split(/\s*,\s*/).filter(Boolean);
      items.forEach((x) => doc.groceries.push({ id: uid(), text: x, done: false }));
      toast("Added to groceries: " + items.join(", "));
    }
    i.value = "";
    changed(); render(true);
  }
  $("kt-quick").onsubmit = (e) => { e.preventDefault(); quick("appt"); };
  document.querySelectorAll("#kt-quick button[type=button]").forEach((b) => { b.onclick = () => quick(b.dataset.to); });

  // ---- tabs ----
  function tab(name) {
    document.querySelectorAll("#kt-tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === name));
    ["week", "cal", "lists", "sync"].forEach((n) => { $("kt-" + n).hidden = n !== name; });
    store("katie-tab", name);
  }
  document.querySelectorAll("#kt-tabs button").forEach((b) => { b.onclick = () => tab(b.dataset.tab); });

  // ---- phone & sync ----
  const links = () => ({
    ics: location.origin + "/api/katie/cal.ics?k=" + feedKey,
    add: location.origin + "/api/katie/add?k=" + feedKey
  });
  function renderSync() {
    $("kt-webcal").href = links().ics.replace(/^https?:/, "webcal:");
    $("kt-remind").value = doc.settings.remind == null ? "30" : doc.settings.remind;
  }
  $("kt-remind").onchange = (e) => { doc.settings.remind = e.target.value; changed(); };
  document.querySelectorAll(".kt-copy").forEach((b) => {
    b.onclick = () => {
      const t = links()[b.dataset.copy];
      navigator.clipboard.writeText(t).then(() => toast("Copied"), () => toast(t));
    };
  });
  $("kt-rekey").onclick = () => {
    api("rekey", { method: "POST" }).then((r) => {
      if (r.j.key) { feedKey = r.j.key; renderSync(); toast("New links made. Set up the iPhone calendar and the Shortcut again with the new links."); }
    });
  };
  $("kt-pinform").onsubmit = (e) => {
    e.preventDefault();
    const f = e.target;
    api("pin", { method: "POST", body: JSON.stringify({ old: f[0].value, pin: f[1].value }) }).then((r) => {
      if (r.j.ok) { f.reset(); toast("Passcode changed. Your other devices will ask for the new code."); }
      else toast(r.j.error || "Couldn't change the code.");
    });
  };

  // ---- drawing ----
  // Redraw everything, except while someone is typing in a box (then wait
  // until they leave it). Local actions pass force to redraw right away.
  let pending = false;
  function typing() {
    const a = document.activeElement;
    return a && (a.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName));
  }
  function later() { setTimeout(() => render(false), 0); }
  function render(force) {
    if (!doc) return;
    if (!force && typing()) { pending = true; return; }
    pending = false;
    renderWeek(); renderLists(); renderCal(); renderSync();
  }
  document.addEventListener("focusout", () => setTimeout(() => { if (pending && !typing()) render(false); }, 0));

  buildPad();
  if (token) open(); else lock(false);
})();
