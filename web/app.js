"use strict";
const $ = (id) => document.getElementById(id);
const SUGGESTIONS = [
  "Chopin nokturny",
  "Bach suity wiolonczelowe",
  "Arvo Pärt Spiegel im Spiegel",
  "Debussy Clair de lune",
  "Górecki III Symfonia",
  "Keith Jarrett The Köln Concert",
  "Satie Gymnopédies",
  "Max Richter Vivaldi Recomposed",
];

let key = "";
// What the panel remembers between runs: queue, history, recent searches.
const lib = { queue: [], history: [], searches: [], repeat: false, theme: "auto" };
const THEMES = { auto: ["auto", "automatyczny"], dark: ["moon", "ciemny"], light: ["sun", "jasny"] };
// A playback session: { kind: "video" | "file", id, backend, local, receiver }.
let session = null;
// The track on the transport bar: { item, time, duration, paused, ad, file }.
let now = null;
let busy = false;
let filter = "";
let view = { kind: "welcome" };
let lastProgress = 0;

/* ---------- helpers ---------- */
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k === "class") node.className = v;
    else if (k in node && typeof v !== "string") node[k] = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}
const svgNS = "http://www.w3.org/2000/svg";
function icon(name) {
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(svgNS, "use");
  use.setAttribute("href", "#i-" + name);
  svg.append(use);
  return svg;
}
function iconButton(name, label, onclick, extra = {}) {
  return h("button", { class: "icon", title: label, "aria-label": label, onclick, ...extra }, icon(name));
}
function plural(n, one, few, many) {
  const tens = n % 100, units = n % 10;
  if (n === 1) return one;
  if (units >= 2 && units <= 4 && (tens < 12 || tens > 14)) return few;
  return many;
}
function clock(seconds) {
  seconds = Math.max(0, Math.round(seconds || 0));
  const hh = Math.floor(seconds / 3600),
    mm = Math.floor((seconds % 3600) / 60),
    ss = String(seconds % 60).padStart(2, "0");
  return hh ? `${hh}:${String(mm).padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
}
function span(seconds) {
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return rest ? `${hours} godz ${rest} min` : `${hours} godz`;
}
function short(seconds) {
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}
const hourFormat = new Intl.DateTimeFormat("pl-PL", { hour: "2-digit", minute: "2-digit" });
const at = (ms) => hourFormat.format(new Date(ms));
const thumbURL = (id) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
const watchURL = (id) => `https://www.youtube.com/watch?v=${id}`;
function thumb(id, extra = "") {
  return h("img", {
    class: "thumb " + extra,
    src: id ? thumbURL(id) : "",
    alt: "",
    loading: "lazy",
    referrerpolicy: "no-referrer",
  });
}
const track = (item) => ({
  uid: crypto.randomUUID(),
  id: item.id,
  title: item.title,
  channel: item.channel || "",
  seconds: item.seconds || 0,
});

function status(message, kind = "") {
  $("status").textContent = message;
  $("lamp").className = "lamp " + kind;
}
async function api(path, body, headers = {}) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "X-Player-Key": key, ...headers },
    body,
  });
  if (!response.ok) throw Error((await response.text()).trim());
  return response.status === 204 ? null : response.json();
}
async function bridge(message) {
  if (!globalThis.chrome?.runtime?.sendMessage)
    throw Error("Uruchom odtwarzacz z dołączonym silnikiem.");
  const response = await chrome.runtime.sendMessage(BRIDGE_ID, message);
  if (!response?.ok) throw Error(response?.error || "Odtwarzacz nie odpowiada.");
  return response;
}

let saveTimer = 0;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    lib.history = lib.history.slice(0, 40);
    lib.searches = lib.searches.slice(0, 8);
    api("/library", JSON.stringify(lib), { "Content-Type": "application/json" }).catch(() => {});
  }, 400);
}

function applyTheme() {
  if (!THEMES[lib.theme]) lib.theme = "auto";
  if (lib.theme === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = lib.theme;
  const [name, label] = THEMES[lib.theme];
  $("theme").replaceChildren(icon(name));
  $("theme").title = "Motyw: " + label;
  $("theme").setAttribute("aria-label", "Motyw: " + label + ". Zmień motyw");
}

/* ---------- output devices ---------- */
function addDevice(device) {
  const select = $("devices");
  for (const opt of select.options) {
    if (opt.value !== "local" && JSON.parse(opt.value).ip === device.ip) {
      opt.value = JSON.stringify(device);
      return opt;
    }
  }
  const opt = new Option((device.name || "Amplituner") + " · " + device.ip, JSON.stringify(device));
  select.add(opt);
  return opt;
}
async function scan() {
  busy = true;
  controls();
  $("discovery").textContent = "Wyszukiwanie w sieci lokalnej…";
  try {
    const list = await api("/devices");
    for (const item of list) addDevice(item);
    if ($("devices").value === "local" && list.length === 1) $("devices").selectedIndex = 1;
    $("discovery").textContent = list.length
      ? "Znalezione urządzenia: " + list.length + "."
      : "Brak odpowiedzi. Włącz Yamahę i sprawdź, czy laptop jest w tej samej sieci.";
  } catch (e) {
    $("discovery").textContent = e.message;
  } finally {
    busy = false;
    controls();
  }
}

/* ---------- search ---------- */
async function search(query = $("q").value) {
  query = query.trim();
  if (!query) {
    view = { kind: "welcome" };
    renderResults();
    return;
  }
  $("q").value = query;
  view = { kind: "loading", query };
  renderResults();
  try {
    const found = await api("/lookup?" + new URLSearchParams({ q: query, filter }));
    if (view.query !== query) return;
    if (!/^https?:|youtu/i.test(query)) {
      lib.searches = [query, ...lib.searches.filter((s) => s.toLowerCase() !== query.toLowerCase())];
      persist();
    }
    const link = found.title !== query;
    view =
      link && found.title !== "Link"
        ? { kind: "playlist", query, title: found.title, items: found.items, back: { kind: "welcome" } }
        : { kind: "results", query, items: found.items, title: found.title, link };
  } catch (e) {
    if (view.query !== query) return;
    view = { kind: "error", query, message: e.message };
  }
  renderResults();
}
async function openPlaylist(item) {
  const back = view;
  view = { kind: "loading", query: back.query };
  renderResults();
  try {
    const list = await api("/playlist?" + new URLSearchParams({ id: item.id }));
    view = { kind: "playlist", query: back.query, title: list.title, channel: item.channel, items: list.items, back };
  } catch (e) {
    view = { kind: "error", query: back.query, message: e.message, back };
  }
  renderResults();
}
async function addPlaylist(item, where) {
  try {
    status("Wczytywanie playlisty…");
    const list = await api("/playlist?" + new URLSearchParams({ id: item.id }));
    enqueue(list.items, where);
    status(`Dodano ${list.items.length} ${plural(list.items.length, "utwór", "utwory", "utworów")}: ${list.title}`);
  } catch (e) {
    status(e.message, "error");
  }
}

function inQueue(id) {
  return lib.queue.some((t) => t.id === id) || now?.item?.id === id;
}
function videoRow(item) {
  const done = inQueue(item.id);
  const sub = [item.channel, item.seconds ? clock(item.seconds) : null].filter(Boolean).join(" · ");
  return h(
    "li",
    { class: "row result", "data-id": item.id },
    thumb(item.id),
    h("div", { class: "text" },
      h("div", { class: "title", title: item.title }, item.title),
      h("div", { class: "sub" }, sub, done ? h("span", { class: "tag" }, " · w kolejce") : null),
    ),
    h("div", { class: "actions" },
      iconButton("play", "Graj teraz", () => playNow(item), { "data-act": "now" }),
      iconButton("first", "Zagraj jako następny", () => enqueue([item], "next"), { "data-act": "next" }),
      iconButton("last", "Dodaj na koniec kolejki", () => enqueue([item], "end"), { "data-act": "end", class: done ? "icon done" : "icon" }),
    ),
  );
}
function playlistRow(item) {
  return h(
    "li",
    { class: "row result" },
    thumb(item.cover, "playlist"),
    h("div", { class: "text" },
      h("div", { class: "title", title: item.title }, item.title),
      h("div", { class: "sub" }, [item.channel, item.count].filter(Boolean).join(" · ")),
    ),
    h("div", { class: "actions" },
      h("button", { class: "quiet text-action", onclick: () => openPlaylist(item) }, "Otwórz"),
      iconButton("last", "Dodaj całość na koniec kolejki", () => addPlaylist(item, "end")),
    ),
  );
}
function legend() {
  return h("div", { class: "legend" },
    h("span", {}, icon("play"), "graj teraz"),
    h("span", {}, icon("first"), "jako następny"),
    h("span", {}, icon("last"), "na koniec kolejki"),
  );
}
function renderResults() {
  const box = $("results");
  box.replaceChildren();
  if (view.kind === "welcome") {
    box.append(
      h("div", { class: "welcome" },
        h("h3", {}, "Czego posłuchamy?"),
        h("p", {}, "Wpisz kompozytora, utwór albo wykonawcę. Możesz też wkleić link do filmu lub playlisty YouTube."),
        lib.searches.length ? h("h4", {}, "Ostatnie wyszukiwania") : null,
        lib.searches.length ? h("div", { class: "chips" }, lib.searches.map((s) => h("button", { class: "chip", onclick: () => search(s) }, s))) : null,
        h("h4", {}, "Na spokojny wieczór"),
        h("div", { class: "chips" }, SUGGESTIONS.map((s) => h("button", { class: "chip", onclick: () => search(s) }, s))),
      ),
    );
    return;
  }
  if (view.kind === "loading") {
    box.append(h("p", { class: "loading" }, "Szukam…"));
    return;
  }
  if (view.kind === "error") {
    if (view.back) box.append(backButton(view.back));
    box.append(h("p", { class: "note error" }, view.message));
    return;
  }
  const items = view.items || [];
  if (view.kind === "playlist") {
    const total = items.reduce((sum, t) => sum + (t.seconds || 0), 0);
    box.append(
      backButton(view.back),
      h("div", { class: "results-head" },
        h("div", { class: "text" },
          h("h3", { title: view.title }, view.title),
          h("div", { class: "meta" }, [view.channel, `${items.length} ${plural(items.length, "utwór", "utwory", "utworów")}`, total ? span(total) : null].filter(Boolean).join(" · ")),
        ),
        h("div", { class: "actions" },
          h("button", { class: "quiet text-action", onclick: () => playAll(items) }, icon("play"), "Graj od początku"),
          h("button", { class: "quiet text-action", onclick: () => enqueue(items, "end") }, "Dodaj wszystkie"),
        ),
      ),
    );
  } else {
    const label = view.link ? "Z linku" : filter === "playlists" ? "Albumy i playlisty" : filter === "long" ? "Długie formy" : "Utwory";
    box.append(
      h("div", { class: "results-head" },
        h("h3", {}, view.link ? view.title : `„${view.query}”`),
        h("span", { class: "meta" }, `${label} · ${items.length}`),
      ),
    );
  }
  if (!items.length) {
    box.append(h("p", { class: "note" }, "Nic nie znaleziono. Spróbuj innej pisowni albo innego rodzaju wyników."));
    return;
  }
  if (items.some((i) => i.kind === "video")) box.append(legend());
  box.append(h("ol", { class: "list" }, items.map((i) => (i.kind === "playlist" ? playlistRow(i) : videoRow(i)))));
}
function backButton(back) {
  return h("button", { class: "quiet small", onclick: () => { view = back; renderResults(); } }, icon("back"), "Wyniki wyszukiwania");
}

/* ---------- queue ---------- */
function enqueue(items, where) {
  const tracks = items.filter((i) => i.kind !== "playlist").map(track);
  if (!tracks.length) return;
  if (where === "next") lib.queue.unshift(...tracks);
  else lib.queue.push(...tracks);
  if (tracks.length === 1)
    status(where === "next" ? `Zagra jako następny: ${tracks[0].title}` : `Na końcu kolejki: ${tracks[0].title}`);
  changed();
}
function changed() {
  persist();
  renderQueue();
  if (view.kind === "results" || view.kind === "playlist") renderResults();
  controls();
}
function remaining() {
  if (!now || now.file) return 0;
  const length = now.duration || now.item.seconds || 0;
  return Math.max(0, length - (now.time || 0));
}
function analyse() {
  const q = lib.queue;
  const known = q.filter((t) => t.seconds > 0);
  const total = known.reduce((s, t) => s + t.seconds, 0);
  const unknown = q.length - known.length;
  const counts = new Map();
  for (const t of q) counts.set(t.channel || "Nieznany kanał", (counts.get(t.channel || "Nieznany kanał") || 0) + 1);
  const channels = [...counts].sort((a, b) => b[1] - a[1]);
  const seen = new Map();
  for (const t of q) seen.set(t.id, (seen.get(t.id) || 0) + 1);
  const repeats = [...seen.values()].filter((n) => n > 1).length;
  const longest = known.reduce((best, t) => (!best || t.seconds > best.seconds ? t : best), null);
  const long = known.filter((t) => t.seconds >= 1200).length;
  return { total, unknown, channels, repeats, longest, long, seen, end: Date.now() + (remaining() + total) * 1000 };
}
function renderInsights(a) {
  const box = $("insights");
  box.replaceChildren();
  if (!lib.queue.length) return;
  const n = lib.queue.length;
  box.append(
    h("dl", { class: "stats" },
      h("div", { class: "stat" }, h("dt", {}, "Utwory"), h("dd", {}, String(n))),
      h("div", { class: "stat" }, h("dt", {}, "Czas"), h("dd", { title: a.total ? span(a.total) : "" }, a.total ? short(a.total) : "—")),
      h("div", { class: "stat" }, h("dt", {}, "Koniec"), h("dd", { title: a.unknown ? "Bez utworów o nieznanej długości" : "" }, a.total ? (a.unknown ? "po " : "ok. ") + at(a.end) : "—")),
    ),
  );
  const facts = [];
  if (a.longest && n > 1) facts.push(h("li", {}, "Najdłuższy: ", h("span", { class: "tag" }, a.longest.title), ` (${clock(a.longest.seconds)})`));
  if (a.long) facts.push(h("li", {}, `Długie formy (20 min+): ${a.long}`));
  if (a.repeats) facts.push(h("li", { class: "warn" }, `Powtarzają się ${a.repeats} ${plural(a.repeats, "utwór", "utwory", "utworów")}`));
  if (a.unknown) facts.push(h("li", {}, `Nieznana długość: ${a.unknown} ${plural(a.unknown, "utwór", "utwory", "utworów")}`));
  if (lib.repeat) facts.push(h("li", {}, "Powtarzanie włączone: odtworzone utwory wracają na koniec."));
  const top = a.channels.slice(0, 5);
  const max = top[0]?.[1] || 1;
  const detail = h("details", { class: "detail", open: openInsights },
    h("summary", {}, "Przegląd kolejki · ", h("b", {}, `${a.channels.length} ${plural(a.channels.length, "kanał", "kanały", "kanałów")}`)),
    facts.length ? h("ul", { class: "facts" }, facts) : null,
    h("ul", { class: "shares" }, top.map(([name, count]) =>
      h("li", { class: "share" },
        h("span", { title: name }, name),
        h("span", {}, `${count} · ${Math.round((count / n) * 100)}%`),
        h("span", { class: "bar" }, h("i", { style: `width:${(count / max) * 100}%` })),
      ),
    )),
  );
  detail.addEventListener("toggle", () => (openInsights = detail.open));
  box.append(detail);
}
let openInsights = false;
function renderQueue() {
  const a = analyse();
  const n = lib.queue.length;
  $("queueSummary").textContent = n
    ? `${n} ${plural(n, "utwór", "utwory", "utworów")}${a.total ? " · " + span(a.total) : ""}`
    : "Pusta";
  $("repeat").setAttribute("aria-pressed", String(lib.repeat));
  $("clear").disabled = !n;
  $("shuffle").disabled = n < 2;
  renderInsights(a);
  const list = $("queue");
  list.replaceChildren();
  if (!n) {
    list.append(
      h("li", { class: "queue-empty" },
        h("p", {}, "Kolejka jest pusta"),
        "Wyszukaj utwór i dodaj go przyciskiem ", icon("last"), " albo zagraj od razu.",
      ),
    );
  }
  let start = Date.now() + remaining() * 1000;
  let certain = true;
  lib.queue.forEach((t, index) => {
    const when = certain ? at(start) : "";
    if (t.seconds > 0) start += t.seconds * 1000;
    else certain = false;
    const repeated = a.seen.get(t.id) > 1;
    const row = h(
      "li",
      { class: "row", draggable: "true", "data-uid": t.uid },
      h("span", { class: "grip", title: "Przeciągnij, aby zmienić kolejność" }, icon("grip")),
      h("span", { class: "when", title: certain || when ? "Przewidywany początek" : "" }, when),
      h("div", { class: "text" },
        h("div", { class: "title", title: t.title }, t.title),
        h("div", { class: "sub" },
          index === 0 ? h("span", { class: "tag" }, "następny · ") : null,
          repeated ? h("span", { class: "warn" }, "powtórzenie · ") : null,
          [t.seconds ? clock(t.seconds) : "długość nieznana", t.channel].filter(Boolean).join(" · "),
        ),
      ),
      h("div", { class: "actions" },
        iconButton("play", "Graj teraz", () => { lib.queue.splice(index, 1); playNow(t); }),
        index > 0 ? iconButton("up", "Przesuń na początek", () => { lib.queue.splice(index, 1); lib.queue.unshift(t); changed(); }) : null,
        iconButton("close", "Usuń z kolejki", () => { lib.queue.splice(index, 1); changed(); }),
      ),
    );
    dragHandlers(row, t.uid);
    list.append(row);
  });
  const history = $("history");
  history.replaceChildren(
    ...lib.history.slice(0, 15).map((t) =>
      h("li", { class: "row" },
        h("div", { class: "text" },
          h("div", { class: "title", title: t.title }, t.title),
          h("div", { class: "sub" }, [t.channel, t.seconds ? clock(t.seconds) : null].filter(Boolean).join(" · ")),
        ),
        h("div", { class: "actions" }, iconButton("last", "Dodaj ponownie na koniec", () => enqueue([t], "end"))),
      ),
    ),
  );
  $("historyBox").hidden = !lib.history.length;
}
let dragging = null;
function dragHandlers(row, uid) {
  row.addEventListener("dragstart", (e) => {
    dragging = uid;
    row.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", uid);
  });
  row.addEventListener("dragend", () => {
    dragging = null;
    row.classList.remove("dragging");
  });
  row.addEventListener("dragover", (e) => {
    if (!dragging || dragging === uid) return;
    e.preventDefault();
    const after = e.offsetY > row.offsetHeight / 2;
    row.classList.toggle("drop-after", after);
    row.classList.toggle("drop-before", !after);
  });
  row.addEventListener("dragleave", () => row.classList.remove("drop-after", "drop-before"));
  row.addEventListener("drop", (e) => {
    e.preventDefault();
    const after = row.classList.contains("drop-after");
    row.classList.remove("drop-after", "drop-before");
    const from = lib.queue.findIndex((t) => t.uid === dragging);
    if (from < 0) return;
    const [moved] = lib.queue.splice(from, 1);
    let to = lib.queue.findIndex((t) => t.uid === uid);
    if (after) to++;
    lib.queue.splice(to, 0, moved);
    changed();
  });
}

/* ---------- playback ---------- */
function controls() {
  const idle = !session && !busy;
  const playing = !!session && !busy;
  $("scan").disabled = !idle;
  $("devices").disabled = !idle;
  $("stop").disabled = !playing;
  $("skip").disabled = !(playing && session.kind === "video");
  $("show").disabled = !(playing && session.kind === "video");
  $("mp3").disabled = busy;
  const paused = !now || now.paused;
  $("playpause").disabled = busy || !key || (!session && !lib.queue.length);
  $("playpause").replaceChildren(icon(session && !paused ? "pause" : "play"));
  const label = session && !paused ? "Pauza" : "Odtwórz";
  $("playpause").title = label;
  $("playpause").setAttribute("aria-label", label);
}
function showNow() {
  const item = now?.item;
  $("nowTitle").textContent = item ? item.title : "Nic nie gra";
  $("nowTitle").title = item?.title || "";
  $("cover").style.backgroundImage = item?.id ? `url("${thumbURL(item.id)}")` : "";
  const length = now ? now.duration || item?.seconds || 0 : 0;
  const time = now?.time || 0;
  const seek = $("seek");
  seek.max = String(Math.max(0, Math.floor(length)));
  if (document.activeElement !== seek) seek.value = String(Math.floor(time));
  seek.style.setProperty("--p", length ? `${(Math.min(time, length) / length) * 100}%` : "0%");
  seek.disabled = !length || !session || (session.kind === "file" && !now.audio);
  $("elapsed").textContent = clock(time);
  $("remaining").textContent = length ? "−" + clock(length - time) : "0:00";
}
function receiver() {
  const value = $("devices").value;
  return value === "local" ? { local: true, name: "Głośniki laptopa" } : { local: false, ...JSON.parse(value) };
}
async function startRemote(mode, body) {
  const r = receiver();
  status("Wybudzanie amplitunera…");
  return api("/start?mode=" + mode, body, {
    "X-Receiver": JSON.stringify({ ip: r.ip, location: r.location }),
  });
}
async function playNow(item) {
  if (busy) return;
  const t = item.uid ? item : track(item);
  if (session?.kind === "video") {
    retire();
    await load(t);
    changed();
    return;
  }
  busy = true;
  controls();
  try {
    if (session) await stopAll(null);
    busy = true;
    const r = receiver();
    const backend = r.local ? null : await startRemote("live", null);
    status(r.local ? "Uruchamianie odtwarzacza…" : "Łączenie z amplitunerem…");
    const answer = await bridge({ action: "start", id: backend, key, url: watchURL(t.id), name: r.name, local: r.local });
    session = { kind: "video", id: answer.id, backend, local: r.local, name: r.name };
    begin(t);
    if (backend) watchBackend(session);
    status(r.local ? "Na głośnikach laptopa" : `Na ${r.name || "amplitunerze"}`, "on");
  } catch (e) {
    session = null;
    now = null;
    status(e.message, "error");
  } finally {
    busy = false;
    connect();
    changed();
    showNow();
  }
}
function begin(t) {
  now = { item: t, time: 0, duration: 0, paused: false, ad: false, loadedAt: Date.now() };
  lastProgress = Date.now();
  showNow();
}
async function load(t) {
  begin(t);
  try {
    await bridge({ action: "load", session: session.id, url: watchURL(t.id) });
  } catch (e) {
    status(e.message, "error");
  }
}
// Moves the finished or skipped track to history (and back to the queue on repeat).
function retire() {
  if (!now?.item || now.file) return;
  const done = { ...now.item, seconds: now.item.seconds || Math.round(now.duration) };
  lib.history = [done, ...lib.history.filter((t) => t.id !== done.id)];
  if (lib.repeat) lib.queue.push({ ...done, uid: crypto.randomUUID() });
}
async function advance() {
  if (session?.kind !== "video") return;
  retire();
  const next = lib.queue.shift();
  if (next) await load(next);
  else await stopAll("Kolejka zakończona");
  changed();
}
async function stopAll(message = "Zatrzymano", kind = "") {
  const s = session;
  session = null;
  if (s) {
    clearInterval(s.poll);
    try {
      if (s.kind === "video") await bridge({ action: "stop", session: s.id, message: "" });
      else if (s.audio) {
        s.audio.pause();
        URL.revokeObjectURL(s.objectURL);
      } else if (s.backend) await api("/stop/" + s.backend);
    } catch (e) {
      if (message !== null) {
        message += " · " + e.message;
        kind = "error";
      }
    }
  }
  if (now && !now.file && message !== null) retire();
  now = null;
  busy = false;
  if (message !== null) status(message, kind);
  showNow();
  controls();
}
function watchBackend(s) {
  const since = Date.now();
  let pending = false;
  s.poll = setInterval(async () => {
    if (pending || session !== s) return;
    pending = true;
    try {
      const result = await api("/status/" + s.backend);
      if (session !== s) return;
      if (result.status.startsWith("Błąd:")) await stopAll(result.status, "error");
      else if (result.read)
        status(s.kind === "file" ? "Yamaha pobrała dane pliku MP3" : `Na ${s.name || "amplitunerze"} · Yamaha odbiera dźwięk`, "on");
      else if (Date.now() - since > 12000)
        status("Yamaha nie pobrała audio. Sprawdź zaporę i przetestuj plik MP3.", "error");
      else status(result.status);
    } catch (e) {
      if (session === s) await stopAll(e.message, "error");
    } finally {
      pending = false;
    }
  }, 1500);
}
async function playFile(file) {
  if (!file || busy) return;
  if (file.size > 64 * 1024 * 1024) {
    status("Wybierz plik MP3 do 64 MB.", "error");
    return;
  }
  busy = true;
  controls();
  try {
    if (session) await stopAll(null);
    busy = true;
    const r = receiver();
    const item = { title: file.name.replace(/\.mp3$/i, ""), channel: "Plik MP3" };
    if (r.local) {
      const s = { kind: "file", local: true, objectURL: URL.createObjectURL(file) };
      s.audio = new Audio(s.objectURL);
      s.audio.onended = () => session === s && stopAll("Utwór zakończony");
      s.audio.onerror = () => session === s && stopAll("Nie można odtworzyć pliku.", "error");
      s.audio.ontimeupdate = () => {
        if (session !== s) return;
        now.time = s.audio.currentTime;
        now.duration = Number.isFinite(s.audio.duration) ? s.audio.duration : 0;
        showNow();
      };
      session = s;
      now = { item, file: true, audio: true, time: 0, duration: 0, paused: false };
      await s.audio.play();
      status("Na głośnikach laptopa", "on");
    } else {
      const backend = await startRemote("file", file);
      session = { kind: "file", backend, name: r.name };
      now = { item, file: true, time: 0, duration: 0, paused: false };
      status("Oczekiwanie na odbiór audio…");
      watchBackend(session);
    }
  } catch (e) {
    session = null;
    now = null;
    status(e.message, "error");
  } finally {
    busy = false;
    $("mp3").value = "";
    showNow();
    controls();
  }
}
async function togglePause() {
  if (busy) return;
  if (!session) {
    const next = lib.queue.shift();
    if (next) await playNow(next);
    return;
  }
  const pause = !now.paused;
  if (session.kind === "file") {
    if (!session.audio) return;
    if (pause) session.audio.pause();
    else await session.audio.play();
  } else {
    try {
      await bridge({ action: "control", session: session.id, cmd: pause ? "pause" : "play" });
    } catch (e) {
      status(e.message, "error");
      return;
    }
  }
  now.paused = pause;
  controls();
}
async function playAll(items) {
  const tracks = items.filter((i) => i.kind !== "playlist").map(track);
  if (!tracks.length) return;
  const [first, ...rest] = tracks;
  lib.queue.unshift(...rest);
  await playNow(first);
}

/* ---------- events from the player window ---------- */
let port = null;
function connect() {
  if (port || !globalThis.chrome?.runtime?.connect) return;
  try {
    port = chrome.runtime.connect(BRIDGE_ID, { name: "panel" });
  } catch {
    port = null;
    return;
  }
  port.onMessage.addListener(onPlayer);
  port.onDisconnect.addListener(() => {
    port = null;
    setTimeout(connect, 500);
  });
}
function onPlayer(event) {
  if (!session || session.kind !== "video" || event.id !== session.id) return;
  if (event.event === "stopped") {
    session = null;
    stopAll(event.message);
    return;
  }
  if (!now || event.videoId !== now.item.id) return;
  if (event.event === "ended") {
    if (now.ended) return;
    now.ended = true;
    advance();
    return;
  }
  if (event.event === "progress") {
    if (event.time > (now.time || 0) || event.paused) lastProgress = Date.now();
    now.time = event.time;
    now.duration = event.duration;
    now.ad = event.ad;
    if (event.duration && !now.item.seconds) {
      now.item.seconds = Math.round(event.duration);
      renderQueue();
    }
    if (now.paused !== event.paused) {
      now.paused = event.paused;
      controls();
    }
    showNow();
  }
}
// The player window is hidden; say so when it does not start playing.
setInterval(() => {
  if (session?.kind !== "video" || !now || now.paused) return;
  if (Date.now() - lastProgress > 15000) {
    status("Odtwarzacz nie gra. Otwórz go przyciskiem „Pokaż wideo”.", "error");
    lastProgress = Date.now();
  }
}, 3000);
// Keep the predicted start times current.
setInterval(() => lib.queue.length && renderQueue(), 30000);

/* ---------- wiring ---------- */
$("searchForm").addEventListener("submit", (e) => {
  e.preventDefault();
  search();
});
$("q").addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    $("q").value = "";
    view = { kind: "welcome" };
    renderResults();
  }
});
for (const button of document.querySelectorAll(".filters button")) {
  button.addEventListener("click", () => {
    filter = button.dataset.filter;
    for (const other of document.querySelectorAll(".filters button"))
      other.setAttribute("aria-checked", String(other === button));
    if ($("q").value.trim()) search();
  });
}
$("scan").onclick = scan;
$("theme").onclick = () => {
  const order = ["auto", "dark", "light"];
  lib.theme = order[(order.indexOf(lib.theme) + 1) % order.length];
  applyTheme();
  persist();
};
$("devices").onchange = controls;
$("mp3").onchange = () => playFile($("mp3").files[0]);
$("playpause").onclick = togglePause;
$("skip").onclick = () => advance();
$("stop").onclick = () => session && stopAll();
$("show").onclick = () => session?.kind === "video" && bridge({ action: "show", session: session.id }).catch((e) => status(e.message, "error"));
$("seek").addEventListener("change", () => {
  const value = Number($("seek").value);
  if (session?.kind === "video") bridge({ action: "control", session: session.id, cmd: "seek", value }).catch(() => {});
  else if (session?.audio) session.audio.currentTime = value;
});
$("seek").addEventListener("input", () => {
  const max = Number($("seek").max) || 1;
  $("seek").style.setProperty("--p", `${(Number($("seek").value) / max) * 100}%`);
});
$("repeat").onclick = () => {
  lib.repeat = !lib.repeat;
  changed();
};
$("shuffle").onclick = () => {
  for (let i = lib.queue.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [lib.queue[i], lib.queue[j]] = [lib.queue[j], lib.queue[i]];
  }
  changed();
};
let clearTimer = 0;
$("clear").onclick = () => {
  const button = $("clear");
  if (button.dataset.confirm) {
    lib.queue = [];
    delete button.dataset.confirm;
    button.textContent = "Wyczyść";
    changed();
    return;
  }
  button.dataset.confirm = "1";
  button.textContent = "Na pewno?";
  clearTimeout(clearTimer);
  clearTimer = setTimeout(() => {
    delete button.dataset.confirm;
    button.textContent = "Wyczyść";
  }, 3000);
};
document.addEventListener("keydown", (e) => {
  const typing = e.target.closest?.("input, select, textarea, [contenteditable]");
  if (e.key === "/" && !typing) {
    e.preventDefault();
    $("q").focus();
    $("q").select();
  } else if (e.key === " " && !typing && !e.target.closest?.("button, summary")) {
    e.preventDefault();
    togglePause();
  }
});
window.addEventListener("pagehide", () => {
  if (session?.backend)
    fetch("/stop/" + session.backend, {
      method: "POST",
      headers: { "X-Player-Key": key },
      keepalive: true,
    }).catch(() => {});
});

applyTheme();
renderResults();
renderQueue();
showNow();
controls();
connect();
fetch("/config")
  .then((r) => r.json())
  .then((c) => {
    key = c.key;
    if (c.library && typeof c.library === "object") {
      for (const name of ["queue", "history", "searches"])
        if (Array.isArray(c.library[name])) lib[name] = c.library[name];
      lib.repeat = !!c.library.repeat;
      lib.theme = c.library.theme;
      applyTheme();
      lib.queue = lib.queue.filter((t) => t && /^[\w-]{11}$/.test(t.id)).map((t) => ({ ...t, uid: t.uid || crypto.randomUUID() }));
      renderQueue();
      if (view.kind === "welcome") renderResults();
    }
    if (c.receiver?.ip) addDevice(c.receiver).selected = true;
    else scan();
    controls();
  })
  .catch((e) => status(e.message, "error"));
$("q").focus();
