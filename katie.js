/* Katie: a simple life organizer. A weekly chore schedule (check marks kept
   per week, Daily per day), a to-do list, a grocery list and a calendar of
   appointments. Everything saves on its own: on this device right away and
   to the server a moment later, under a private board code, so the same
   board opens on a phone or another computer. The server also serves the
   appointments as a calendar feed the iPhone can subscribe to. */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  const uid = () => Math.random().toString(36).slice(2, 10);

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

  // ---- the board ----
  function defaults() {
    const cards = [
      ["daily", "Daily", "", ["Dishes", "Laundry", "Make Beds", "10 Minute Tidy 3x/day", "Pick Up Toys upstairs & downstairs", "Organize something for 10 minutes"]],
      ["mon", "Monday", "BATHROOMS", ["Wipe down counters, mirrors", "Clean toilets, take out trash", "Every other week scrub Showers/tubs"]],
      ["tue", "Tuesday", "BEDROOMS", ["Change Bedding, wash sheets", "Organize Clothing", "General Pick up & Vacuum Floor", "Organize Closets"]],
      ["wed", "Wednesday", "KITCHEN", ["Wash countertops, stovetop, & sink", "Wipe down appliances & microwave", "Clean out Fridge, Freezer & Pantry", "Wash out garbage can", "Organize cupboards & pantry"]],
      ["thu", "Thursday", "", ["Grocery Shopping/ Errands", "Plan Meals for the week", "Update Mint account and enter receipts"]],
      ["fri", "Friday", "FLOORS and DUSTING", ["Vacuum all carpets & Mop tile floors", "Vacuum stairs, under sofas & inside sofa cushions every other week"]],
      ["sat", "Saturday", "Work Outside or Indoor Home Projects", ["Wash cars, clean out garage, sweep, weed, garden, wash windows.", "Organize garage or work on other home improvement projects"]],
      ["sun", "Sunday", "", ["Blogging, Journaling, Digital Scrapbooking", "Back up Photos", "Plan Monday's FHE lesson", "Spend the day with Family & Friends"]]
    ];
    return {
      v: 1, updated: 0, title: "Daily Homemaking Schedule",
      cards: cards.map((c) => ({ id: c[0], name: c[1], sub: c[2], items: c[3].map((t) => ({ id: uid(), text: t })) })),
      done: {}, todos: [], groceries: [], appts: [], settings: { remind: "30" }
    };
  }

  // ---- saving ----
  const CODE_KEY = "katie-code", DOC_KEY = "katie-doc";
  function store(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function load(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  let code = (location.hash.match(/b=([a-z0-9]{16,40})/) || [])[1] || load(CODE_KEY);
  if (!code) code = Array.from(crypto.getRandomValues(new Uint8Array(20)), (b) => (b % 36).toString(36)).join("");
  if (load(CODE_KEY) !== code) { store(CODE_KEY, code); store(DOC_KEY, ""); }
  if (location.hash) history.replaceState(null, "", location.pathname);
  let doc;
  try { doc = JSON.parse(load(DOC_KEY) || "null"); } catch (e) { doc = null; }
  if (!doc || !doc.cards) doc = defaults();

  let saveTimer = 0, saving = false, dirty = false;
  function status(t) { $("kt-save").textContent = t; }
  function changed() {
    doc.updated = Date.now();
    store(DOC_KEY, JSON.stringify(doc));
    dirty = true;
    status("Saving...");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(push, 1500);
  }
  function push() {
    if (saving) { saveTimer = setTimeout(push, 1000); return; }
    saving = true; dirty = false;
    fetch("/api/katie/" + code, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(doc) })
      .then((r) => { if (!r.ok) throw 0; if (!dirty) status("Saved"); })
      .catch(() => { dirty = true; status("Saved on this device. Will sync when online."); saveTimer = setTimeout(push, 15000); })
      .then(() => { saving = false; });
  }
  // Pull the server copy when the page opens or comes back into view, so
  // edits made on another device show up.
  function pull() {
    if (dirty || saving) return;
    fetch("/api/katie/" + code, { cache: "no-store" }).then((r) => r.json()).then((d) => {
      if (dirty || saving) return;
      if (d && d.cards && (d.updated || 0) > (doc.updated || 0)) {
        doc = d; store(DOC_KEY, JSON.stringify(doc)); render();
      } else if (d && d.empty && doc.updated) push();
      status("Saved");
    }).catch(() => status("Offline. Changes save on this device."));
  }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") pull(); });

  // ---- shared list row ----
  // A row: a circle to cross it off, text you can tap to edit (clear it to
  // remove), an optional extra bit (a date or time), and an x to remove.
  function row(o) {
    const li = el("li", o.done ? "done" : "");
    const check = el("button", "kt-check");
    check.type = "button";
    check.setAttribute("aria-label", o.done ? "Mark not done" : "Cross off");
    check.onclick = () => { o.toggle(); changed(); render(); };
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
    x.setAttribute("aria-label", "Remove");
    x.onclick = () => { o.remove(); changed(); render(); };
    li.append(x);
    return li;
  }
  function addForm(ph, onAdd) {
    const f = el("form", "kt-add");
    const i = el("input");
    i.placeholder = ph;
    i.setAttribute("aria-label", ph);
    f.append(i);
    f.onsubmit = (e) => {
      e.preventDefault();
      const t = i.value.trim();
      if (!t) return;
      onAdd(t); changed(); render();
      const again = document.querySelector('[aria-label="' + ph + '"]');
      if (again) again.focus();
    };
    return f;
  }
  function editable(node, get, set) {
    node.textContent = get();
    node.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); node.blur(); } };
    node.onblur = () => { const t = node.textContent.replace(/\s+/g, " ").trim(); if (t !== get()) { set(t); changed(); later(); } };
  }

  // ---- schedule ----
  let weekStart = monday(today()), dailyDay = iso(today());
  // Read-only lookups don't create empty records; a check mark does.
  const doneSet = (key) => {
    const has = () => doc.done[key] || {};
    return new Proxy({}, {
      get: (t, id) => has()[id],
      set: (t, id, v) => { (doc.done[key] = has())[id] = v; return true; },
      deleteProperty: (t, id) => { const o = has(); delete o[id]; if (!Object.keys(o).length) delete doc.done[key]; return true; }
    });
  };
  function keysFor(card, date) {
    return card.id === "daily" ? "d" + iso(date) : "w" + iso(monday(date));
  }
  function cardDate(card) {
    if (card.id === "daily") return fromIso(dailyDay);
    return addDays(weekStart, (CARD_DAY[card.id] + 6) % 7);
  }
  function renderWeek() {
    const end = addDays(weekStart, 6), now = today();
    $("kt-weeklabel").textContent = "Week of " + short(weekStart) + " to " + short(end) + (iso(weekStart) === iso(monday(now)) ? " (this week)" : "");
    editable($("kt-title"), () => doc.title, (t) => { doc.title = t || "Schedule"; });
    if (fromIso(dailyDay) < weekStart || fromIso(dailyDay) > end) dailyDay = iso(iso(weekStart) === iso(monday(now)) ? now : weekStart);
    const grid = $("kt-grid");
    grid.innerHTML = "";
    doc.cards.forEach((card) => {
      const date = cardDate(card), key = keysFor(card, date);
      const sec = el("section", "kt-card" + (card.id !== "daily" && iso(date) === iso(now) ? " today" : ""));
      const tab = el("div", "kt-tab");
      tab.append(el("span", "kt-day-name", card.name.toUpperCase()));
      if (card.id !== "daily") tab.append(el("span", "kt-date", short(date)));
      sec.append(tab);
      const paper = el("div", "kt-paper");
      if (card.id === "daily") {
        const chips = el("div", "kt-chips");
        for (let i = 0; i < 7; i++) {
          const d = addDays(weekStart, i), b = el("button", "kt-chip" + (iso(d) === dailyDay ? " on" : "") + (iso(d) === iso(now) ? " now" : ""), DAY_NAMES[d.getDay()].slice(0, 2));
          b.type = "button";
          b.title = DAY_NAMES[d.getDay()] + " " + short(d);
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
      const set = doneSet(key);
      card.items.forEach((it) => ul.append(row({
        text: it.text, done: !!set[it.id],
        toggle: () => { if (set[it.id]) delete set[it.id]; else set[it.id] = 1; },
        edit: (t) => { it.text = t; },
        remove: () => { card.items.splice(card.items.indexOf(it), 1); }
      })));
      paper.append(ul, addForm("+ Add to " + card.name, (t) => card.items.push({ id: uid(), text: t })));
      sec.append(paper);
      grid.append(sec);
    });
  }
  $("kt-prev").onclick = () => { weekStart = addDays(weekStart, -7); renderWeek(); };
  $("kt-next").onclick = () => { weekStart = addDays(weekStart, 7); renderWeek(); };
  $("kt-thisweek").onclick = () => { weekStart = monday(today()); dailyDay = iso(today()); renderWeek(); };

  // ---- lists ----
  function renderLists() {
    const todos = $("kt-todos");
    todos.innerHTML = "";
    doc.todos.slice().sort((a, b) => (a.done - b.done) || ((a.due || "9") < (b.due || "9") ? -1 : (a.due || "9") > (b.due || "9") ? 1 : 0)).forEach((t) => {
      const due = el("input", "kt-due");
      due.type = "date";
      due.value = t.due || "";
      due.setAttribute("aria-label", "Due date");
      if (t.due && !t.done && t.due < iso(today())) due.classList.add("late");
      due.onchange = () => { t.due = due.value; changed(); render(); };
      todos.append(row({
        text: t.text, done: t.done, extra: due,
        toggle: () => { t.done = !t.done; }, edit: (x) => { t.text = x; },
        remove: () => { doc.todos.splice(doc.todos.indexOf(t), 1); }
      }));
    });
    const gro = $("kt-groceries");
    gro.innerHTML = "";
    doc.groceries.slice().sort((a, b) => a.done - b.done).forEach((g) => gro.append(row({
      text: g.text, done: g.done,
      toggle: () => { g.done = !g.done; }, edit: (x) => { g.text = x; },
      remove: () => { doc.groceries.splice(doc.groceries.indexOf(g), 1); }
    })));
  }
  $("kt-todo-add").onsubmit = (e) => {
    e.preventDefault();
    const f = e.target, t = f[0].value.trim();
    if (!t) return;
    doc.todos.push({ id: uid(), text: t, done: false, due: f[1].value || "" });
    f[0].value = ""; f[1].value = "";
    changed(); render(); f[0].focus();
  };
  $("kt-grocery-add").onsubmit = (e) => {
    e.preventDefault();
    const i = e.target[0];
    i.value.split(/\s*,\s*/).filter(Boolean).forEach((t) => doc.groceries.push({ id: uid(), text: t, done: false }));
    i.value = "";
    changed(); render(); i.focus();
  };
  document.querySelectorAll(".kt-clear").forEach((b) => {
    b.onclick = () => { const k = b.dataset.clear; doc[k] = doc[k].filter((x) => !x.done); changed(); render(); };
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
      if (i >= 35 && d.getMonth() !== month.getMonth()) break;
      const cell = el("button", "kt-cell" + (d.getMonth() !== month.getMonth() ? " out" : "") + (ds === now ? " now" : "") + (ds === picked ? " on" : ""));
      cell.type = "button";
      cell.append(el("span", "kt-num", d.getDate()));
      const list = apptsOn(ds);
      list.slice(0, 3).forEach((a) => cell.append(el("span", "kt-ev", (a.time ? niceTime(a.time).replace(" ", "").toLowerCase() + " " : "") + a.title)));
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
      time.setAttribute("aria-label", "Time");
      time.onchange = () => { a.time = time.value; changed(); render(); };
      const rem = $("kt-remind").cloneNode(true);
      rem.removeAttribute("id");
      rem.value = a.remind == null ? "" : String(a.remind);
      rem.setAttribute("aria-label", "Reminder");
      rem.onchange = () => { a.remind = rem.value; changed(); };
      extra.append(time, rem);
      ul.append(row({
        text: a.title, done: !!a.done, extra: extra,
        toggle: () => { a.done = !a.done; }, edit: (t) => { a.title = t; },
        remove: () => { doc.appts.splice(doc.appts.indexOf(a), 1); }
      }));
    });
    box.append(ul, addForm("+ Add an appointment (like Dentist 3pm)", (t) => addAppt(t, d)));

    // That day's chores from the schedule, checkable right here.
    const chores = el("ul", "kt-items");
    doc.cards.forEach((card) => {
      if (card.id !== "daily" && CARD_DAY[card.id] !== d.getDay()) return;
      const set = doneSet(keysFor(card, d));
      card.items.forEach((it) => chores.append(row({
        text: it.text, done: !!set[it.id],
        toggle: () => { if (set[it.id]) delete set[it.id]; else set[it.id] = 1; },
        edit: (t) => { it.text = t; },
        remove: () => { card.items.splice(card.items.indexOf(it), 1); }
      })));
    });
    box.append(el("h3", "", "Chores"), chores);
    const due = doc.todos.filter((t) => t.due === picked);
    if (due.length) {
      const tl = el("ul", "kt-items");
      due.forEach((t) => tl.append(row({
        text: t.text, done: t.done,
        toggle: () => { t.done = !t.done; }, edit: (x) => { t.text = x; },
        remove: () => { doc.todos.splice(doc.todos.indexOf(t), 1); }
      })));
      box.append(el("h3", "", "To do"), tl);
    }
  }
  $("kt-mprev").onclick = () => { month = new Date(month.getFullYear(), month.getMonth() - 1, 1); renderCal(); };
  $("kt-mnext").onclick = () => { month = new Date(month.getFullYear(), month.getMonth() + 1, 1); renderCal(); };
  $("kt-mtoday").onclick = () => { month = new Date(today().getFullYear(), today().getMonth(), 1); picked = iso(today()); renderCal(); };

  // ---- quick add: "Dentist fri 3pm", "Haircut 12/5 10:30am", "Call mom tomorrow" ----
  const DOW = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, weds: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 };
  function parseWhen(text, base) {
    let s = " " + text + " ", date = null, time = "";
    const cut = (re, fn) => { const m = s.match(re); if (m && fn(m) !== false) s = s.replace(m[0], " "); };
    cut(/\s(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|a|p)(?=[\s.,!]|$)/i, (m) => {
      let h = +m[1] % 12;
      if (/^p/i.test(m[3])) h += 12;
      time = pad(h) + ":" + (m[2] || "00");
    });
    if (!time) cut(/\s(?:at\s+)?(\d{1,2}):(\d{2})(?=[\s.,!]|$)/, (m) => {
      let h = +m[1];
      if (h > 23) return false;
      if (h >= 1 && h <= 7) h += 12;   // "at 3:30" means the afternoon
      time = pad(h) + ":" + m[2];
    });
    if (!time) cut(/\s(?:at\s+)?noon(?=\s|$)/i, () => { time = "12:00"; });
    const t0 = today();
    cut(/\s(?:on\s+)?(today|tonight|tomorrow|tmrw|tmw)(?=[\s.,!]|$)/i, (m) => { date = /^to(day|night)/i.test(m[1]) ? t0 : addDays(t0, 1); });
    if (!date) cut(/\s(?:on\s+)?(next\s+)?(sun|sunday|mon|monday|tue|tues|tuesday|wed|weds|wednesday|thu|thur|thurs|thursday|fri|friday|sat|saturday)(?=[\s.,!]|$)/i, (m) => {
      let n = (DOW[m[2].toLowerCase()] - t0.getDay() + 7) % 7;
      if (m[1] && n === 0) n = 7;
      date = addDays(t0, n);
    });
    if (!date) cut(/\s(?:on\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?(?=[\s.,!]|$)/i, (m) => {
      const mo = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(m[1].slice(0, 3).toLowerCase());
      date = new Date(m[3] ? +m[3] : t0.getFullYear(), mo, +m[2]);
      if (!m[3] && date < t0) date = new Date(t0.getFullYear() + 1, mo, +m[2]);
    });
    if (!date) cut(/\s(?:on\s+)?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?=[\s.,!]|$)/, (m) => {
      const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : t0.getFullYear();
      date = new Date(y, +m[1] - 1, +m[2]);
      if (!m[3] && date < t0) date = new Date(y + 1, +m[1] - 1, +m[2]);
    });
    const title = s.replace(/\s+(at|on)\s*$/i, "").replace(/\s+/g, " ").trim();
    return { title: title || text.trim(), date: date || base || t0, time: time };
  }
  function addAppt(text, base) {
    const w = parseWhen(text, base);
    const a = { id: uid(), title: w.title.charAt(0).toUpperCase() + w.title.slice(1), date: iso(w.date), time: w.time, remind: doc.settings.remind == null ? "30" : doc.settings.remind };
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
    if (!t) { i.focus(); return; }
    if (to === "appt") {
      const a = addAppt(t, null), d = fromIso(a.date);
      picked = a.date;
      month = new Date(d.getFullYear(), d.getMonth(), 1);
      toast("Added " + a.title + " on " + DAY_NAMES[d.getDay()] + " " + short(d) + (a.time ? " at " + niceTime(a.time) : ""));
    } else if (to === "todo") {
      const w = parseWhen(t, null), dated = w.title !== t.trim() && w.title;
      doc.todos.push({ id: uid(), text: dated || t, done: false, due: dated ? iso(w.date) : "" });
      toast("Added to your to do list");
    } else {
      t.split(/\s*,\s*/).filter(Boolean).forEach((x) => doc.groceries.push({ id: uid(), text: x, done: false }));
      toast("Added to groceries");
    }
    i.value = "";
    changed(); render();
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
  function renderSync() {
    const ics = location.host + "/api/katie/" + code + "/cal.ics";
    $("kt-webcal").href = "webcal://" + ics;
    $("kt-link").textContent = location.origin + "/katie#b=" + code;
    $("kt-code").textContent = code;
    $("kt-remind").value = doc.settings.remind == null ? "30" : doc.settings.remind;
  }
  $("kt-remind").onchange = (e) => { doc.settings.remind = e.target.value; changed(); };
  document.querySelectorAll(".kt-copy").forEach((b) => {
    b.onclick = () => {
      const t = b.dataset.copy === "ics" ? location.origin + "/api/katie/" + code + "/cal.ics" : location.origin + "/katie#b=" + code;
      navigator.clipboard.writeText(t).then(() => toast("Copied"), () => toast(t));
    };
  });
  $("kt-usecode").onsubmit = (e) => {
    e.preventDefault();
    const c = e.target[0].value.trim().toLowerCase().replace(/.*b=/, "");
    if (!/^[a-z0-9]{16,40}$/.test(c)) return toast("That doesn't look like a board code.");
    store(CODE_KEY, c); store(DOC_KEY, "");
    location.reload();
  };

  // After an edit, redraw once focus has settled (and not under new typing).
  function later() { setTimeout(render, 0); }
  function render() {
    // Don't redraw under someone who is typing.
    const a = document.activeElement;
    if (a && a.isContentEditable) return;
    renderWeek(); renderLists(); renderCal(); renderSync();
  }
  tab(load("katie-tab") || "week");
  render();
  pull();
})();
