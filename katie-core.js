/* Katie: pieces shared by the page and the server. The starting schedule,
   and the quick-add reader that turns "Dentist fri 3pm" into a title, a date
   and a time. Dates are plain YYYY-MM-DD strings so both sides agree. */

export function katieDefaults(uid) {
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
    v: 2, title: "Daily Homemaking Schedule",
    cards: cards.map((c) => ({ id: c[0], name: c[1], sub: c[2], items: c[3].map((t) => ({ id: uid(), text: t })) })),
    done: {}, todos: [], groceries: [], appts: [], settings: { remind: "30" }
  };
}

const day = (iso) => new Date(iso + "T00:00:00Z");
const toIso = (d) => d.toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = day(iso); d.setUTCDate(d.getUTCDate() + n); return toIso(d); };
const pad = (n) => String(n).padStart(2, "0");
const DOW = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, weds: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 };
const MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const END = "(?=[\\s.,!?]|$)";

// "Dentist fri 3pm" -> { title: "Dentist", date: "2026-12-04", time: "15:00", found: true }
export function katieParse(text, todayIso) {
  let s = " " + String(text || "") + " ", date = "", time = "";
  const cut = (re, fn) => { const m = s.match(re); if (m && fn(m) !== false) s = s.replace(m[0], " "); };
  cut(new RegExp("\\s(?:at\\s+)?(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm|a\\.m\\.|p\\.m\\.|a|p)" + END, "i"), (m) => {
    if (+m[1] < 1 || +m[1] > 12 || (m[2] && +m[2] > 59)) return false;
    time = pad(+m[1] % 12 + (/^p/i.test(m[3]) ? 12 : 0)) + ":" + (m[2] || "00");
  });
  if (!time) cut(new RegExp("\\s(?:at\\s+)?(\\d{1,2}):(\\d{2})" + END), (m) => {
    let h = +m[1];
    if (h > 23 || +m[2] > 59) return false;
    if (h >= 1 && h <= 7) h += 12;   // "at 3:30" means the afternoon
    time = pad(h) + ":" + m[2];
  });
  if (!time) cut(new RegExp("\\s(?:at\\s+)?noon" + END, "i"), () => { time = "12:00"; });
  cut(new RegExp("\\s(?:on\\s+)?(today|tonight|tomorrow|tmrw|tmw)" + END, "i"), (m) => { date = /^to(day|night)/i.test(m[1]) ? todayIso : addDays(todayIso, 1); });
  if (!date) cut(new RegExp("\\s(?:on\\s+|this\\s+)?(next\\s+)?(sunday|sun|monday|mon|tuesday|tues|tue|wednesday|weds|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat)" + END, "i"), (m) => {
    let n = (DOW[m[2].toLowerCase()] - day(todayIso).getUTCDay() + 7) % 7;
    if (m[1] && n === 0) n = 7;
    date = addDays(todayIso, n);
  });
  const year = +todayIso.slice(0, 4);
  const pick = (y, mo, d, given) => {
    const dt = new Date(Date.UTC(y, mo, d));
    if (dt.getUTCMonth() !== mo) return "";
    let out = toIso(dt);
    if (!given && out < todayIso) out = toIso(new Date(Date.UTC(y + 1, mo, d)));
    return out;
  };
  if (!date) cut(new RegExp("\\s(?:on\\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?" + END, "i"), (m) => {
    date = pick(m[3] ? +m[3] : year, MON.indexOf(m[1].slice(0, 3).toLowerCase()), +m[2], !!m[3]);
    if (!date) return false;
  });
  if (!date) cut(new RegExp("\\s(?:on\\s+)?(\\d{1,2})/(\\d{1,2})(?:/(\\d{2,4}))?" + END), (m) => {
    const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : year;
    date = pick(y, +m[1] - 1, +m[2], !!m[3]);
    if (!date) return false;
  });
  const found = !!(date || time);
  let title = s.replace(/\s+(at|on|by)\s*$/i, "").replace(/\s+/g, " ").trim();
  if (!title) title = String(text || "").trim();
  return { title: title.charAt(0).toUpperCase() + title.slice(1), date: date || todayIso, time: time, found: found };
}

// For texts from the Shortcut: "grocery milk, eggs", "todo call mom",
// "remind me to call mom", or anything with a day or time is an appointment.
export function katieRoute(text) {
  const t = String(text || "").trim();
  let m = t.match(/^(?:add\s+)?(?:groceries|grocery|grocery list|shopping|shopping list|buy|get)\b[\s:,-]*(.+)$/i);
  if (m) return { kind: "grocery", text: m[1] };
  m = t.match(/^(?:add\s+)?(?:to\s*do|todo|task|remind me to|reminder to|reminder)\b[\s:,-]*(.+)$/i);
  if (m) return { kind: "todo", text: m[1] };
  m = t.match(/^(?:add\s+)?(?:appointment|appt|event|calendar)\b[\s:,-]*(.+)$/i);
  if (m) return { kind: "appt", text: m[1] };
  return { kind: "auto", text: t };
}

if (typeof window !== "undefined") window.KatieCore = { katieDefaults, katieParse, katieRoute };
