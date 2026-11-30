"use strict";
const $ = (id) => document.getElementById(id);
const SUGGESTIONS = SUGGESTION_LIST[lang];

let key = "";
// Kept between runs by the backend (see store.go):
// settings are the user's choices, state is what to restore on the next start,
// history is what was played, newest first.
let settings = { language: "auto", theme: "auto", restoreQueue: true, resume: true, keepHistory: true, notify: true, receiver: null };
const state = { queue: [], searches: [], repeat: false, filter: "", output: "", now: null, stations: [], heard: [] };
let history = [];
let places = null;
let cacheBytes = 0;
const HISTORY_LIMIT = 500;
// Pieces played in this run, newest last, for "previous".
const played = [];
const THEMES = { auto: ["auto", "themeAuto"], dark: ["moon", "themeDark"], light: ["sun", "themeLight"] };
// A playback session: { kind: "video" | "file" | "radio", id, backend, local, name, bridge }.
// bridge: the player window plays it (YouTube, or radio on the receiver).
// Radio also has { stream, station }, and audio when the panel plays it.
let session = null;
// The track on the transport bar: { item, time, duration, paused, ad, file }.
// Radio counts as a file (it is not a YouTube piece) and adds { radio, started, song }.
let now = null;
let busy = false;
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
  const unit = lang === "pl" ? "godz" : "h";
  return rest ? `${hours} ${unit} ${rest} min` : `${hours} ${unit}`;
}
function short(seconds) {
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}
const hourFormat = new Intl.DateTimeFormat(lang === "pl" ? "pl-PL" : undefined, { hour: "numeric", minute: "2-digit" });
const at = (ms) => hourFormat.format(new Date(ms));
const thumbURL = (id) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
const watchURL = (id, start) => `https://www.youtube.com/watch?v=${id}` + (start ? `&t=${start}s` : "");
const validTrack = (t) => t && typeof t === "object" && /^[\w-]{11}$/.test(t.id) && typeof t.title === "string";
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
    throw Error(t("needEngine"));
  const response = await chrome.runtime.sendMessage(BRIDGE_ID, { ...message, lang });
  if (!response?.ok) throw Error(response?.error || t("noAnswer"));
  return response;
}

const JSON_TYPE = { "Content-Type": "application/json" };
const saveTimers = {};
function save(path, data) {
  clearTimeout(saveTimers[path]);
  saveTimers[path] = setTimeout(() => api(path, JSON.stringify(data()), JSON_TYPE).catch(() => {}), 400);
}
function snapshot() {
  state.searches = state.searches.slice(0, 8);
  return state;
}
const persist = () => save("/state", snapshot);
const persistHistory = () => save("/history", () => history);
async function saveSettings() {
  const answer = await api("/settings", JSON.stringify(settings), JSON_TYPE);
  settings = answer.settings;
  return answer;
}
// The piece on the transport bar, with its position, so it can resume after a restart.
let positionSaved = 0;
function rememberNow() {
  const item = now?.item;
  state.now = item && !now.file ? { ...plain(item), at: Math.floor(now.time || 0) } : null;
  positionSaved = Date.now();
  persist();
}
const plain = (item) => ({ id: item.id, title: item.title, channel: item.channel || "", seconds: item.seconds || 0 });

function applyTheme() {
  if (!THEMES[settings.theme]) settings.theme = "auto";
  $("prefTheme").value = settings.theme;
  if (settings.theme === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = settings.theme;
  const [name, label] = THEMES[settings.theme];
  $("theme").replaceChildren(icon(name));
  $("theme").title = `${t("theme")}: ${t(label)}`;
  $("theme").setAttribute("aria-label", `${t("theme")}: ${t(label)}. ${t("changeTheme")}`);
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
  const opt = new Option((device.name || t("receiver")) + " · " + device.ip, JSON.stringify(device));
  select.add(opt);
  return opt;
}
let scanning = false;
async function scan() {
  busy = scanning = true;
  controls();
  $("discovery").textContent = t("scanning");
  try {
    const list = await api("/devices");
    for (const item of list) addDevice(item);
    if ($("devices").value === "local" && list.length === 1) $("devices").selectedIndex = 1;
    $("discovery").textContent = list.length
      ? t("found", { n: list.length })
      : t("noReceivers");
  } catch (e) {
    $("discovery").textContent = e.message;
  } finally {
    busy = scanning = false;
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
  if (state.filter === "radio") return searchStations(query);
  $("q").value = query;
  view = { kind: "loading", query };
  renderResults();
  try {
    const found = await api("/lookup?" + new URLSearchParams({ q: query, filter: state.filter }));
    if (view.query !== query) return;
    if (!/^https?:|youtu/i.test(query)) {
      state.searches = [query, ...state.searches.filter((s) => s.toLowerCase() !== query.toLowerCase())];
      persist();
    }
    view =
      found.source === "playlist"
        ? { kind: "playlist", query, title: found.title, items: found.items, back: { kind: "welcome" } }
        : { kind: "results", query, items: found.items, title: found.title, link: found.source === "video" };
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
    status(t("loadingPlaylist"));
    const list = await api("/playlist?" + new URLSearchParams({ id: item.id }));
    enqueue(list.items, where);
    status(t("added", { n: count(list.items.length, "track"), title: list.title }));
  } catch (e) {
    status(e.message, "error");
  }
}

function inQueue(id) {
  return state.queue.some((t) => t.id === id) || now?.item?.id === id;
}
function videoRow(item, extra = "") {
  const done = inQueue(item.id);
  const sub = [item.channel, item.seconds ? clock(item.seconds) : null, extra].filter(Boolean).join(" · ");
  return h(
    "li",
    { class: "row result", "data-id": item.id },
    thumb(item.id),
    h("div", { class: "text" },
      h("div", { class: "title", title: item.title }, item.title),
      h("div", { class: "sub" }, sub, done ? h("span", { class: "tag" }, " · " + t("inQueue")) : null),
    ),
    h("div", { class: "actions" },
      iconButton("play", t("playNow"), () => playNow(item), { "data-act": "now" }),
      iconButton("first", t("playNext"), () => enqueue([item], "next"), { "data-act": "next" }),
      iconButton("last", t("addEnd"), () => enqueue([item], "end"), { "data-act": "end", class: done ? "icon done" : "icon" }),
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
      h("button", { class: "quiet text-action", onclick: () => openPlaylist(item) }, t("open")),
      iconButton("last", t("addWhole"), () => addPlaylist(item, "end")),
    ),
  );
}
function legend() {
  return h("div", { class: "legend" },
    h("span", {}, icon("play"), t("legendNow")),
    h("span", {}, icon("first"), t("legendNext")),
    h("span", {}, icon("last"), t("legendEnd")),
  );
}
function renderResults() {
  const box = $("results");
  box.replaceChildren();
  if (view.kind === "welcome" && state.filter === "radio") {
    renderRadioHome(box);
    return;
  }
  if (view.kind === "stations") {
    renderStations(box);
    return;
  }
  if (view.kind === "welcome") {
    box.append(
      h("div", { class: "welcome" },
        h("h3", {}, t("welcome")),
        h("p", {}, t("welcomeText")),
        state.searches.length ? h("h4", {}, t("recentSearches")) : null,
        state.searches.length ? h("div", { class: "chips" }, state.searches.map((s) => h("button", { class: "chip", onclick: () => search(s) }, s))) : null,
        h("h4", {}, t("calmEvening")),
        h("div", { class: "chips" }, SUGGESTIONS.map((s) => h("button", { class: "chip", onclick: () => search(s) }, s))),
        history.length
          ? h("p", { class: "welcome-more" },
              h("button", { class: "quiet small", onclick: openHistory }, icon("clock"), t("historyLink", { n: count(history.length, "track") })),
            )
          : null,
      ),
    );
    return;
  }
  if (view.kind === "history") {
    renderHistory(box);
    return;
  }
  if (view.kind === "loading") {
    box.append(h("p", { class: "loading" }, t("searching")));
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
          h("div", { class: "meta" }, [view.channel, count(items.length, "track"), total ? span(total) : null].filter(Boolean).join(" · ")),
        ),
        h("div", { class: "actions" },
          h("button", { class: "quiet text-action", onclick: () => playAll(items) }, icon("play"), t("playFromStart")),
          h("button", { class: "quiet text-action", onclick: () => enqueue(items, "end") }, t("addAll")),
        ),
      ),
    );
  } else {
    const label = t(view.link ? "fromLink" : state.filter === "playlists" ? "albums" : state.filter === "long" ? "longForms" : "tracks");
    box.append(
      h("div", { class: "results-head" },
        h("h3", {}, view.link ? view.title : t("quote", { text: view.query })),
        h("span", { class: "meta" }, `${label} · ${items.length}`),
      ),
    );
  }
  if (!items.length) {
    box.append(h("p", { class: "note" }, t("nothingFound")));
    return;
  }
  if (items.some((i) => i.kind === "video")) box.append(legend());
  box.append(h("ol", { class: "list" }, items.map((i) => (i.kind === "playlist" ? playlistRow(i) : videoRow(i)))));
}
function backButton(back) {
  return h("button", { class: "quiet small", onclick: () => { view = back; renderResults(); } }, icon("back"), t("backToResults"));
}

/* ---------- history ---------- */
const dayFormat = new Intl.DateTimeFormat(lang === "pl" ? "pl-PL" : "en-GB", { weekday: "long", day: "numeric", month: "long" });
function dayLabel(ms) {
  if (!ms) return t("earlier");
  const day = new Date(ms).setHours(0, 0, 0, 0);
  const today = new Date().setHours(0, 0, 0, 0);
  if (day === today) return t("today");
  if (today - day <= 86400000 * 1.5) return t("yesterday");
  const text = dayFormat.format(ms);
  return text[0].toUpperCase() + text.slice(1);
}
function openHistory() {
  const back = view.kind === "results" || view.kind === "playlist" ? view : null;
  view = { kind: "history", back };
  renderResults();
  $("results").scrollTop = 0;
}
function renderHistory(box) {
  if (view.back) box.append(backButton(view.back));
  const total = history.reduce((sum, item) => sum + (item.plays || 1), 0);
  box.append(
    h("div", { class: "results-head" },
      h("div", { class: "text" },
        h("h3", {}, t("historyTitle")),
        h("div", { class: "meta" }, history.length ? t("historyMeta", { n: count(history.length, "track"), plays: total }) : ""),
      ),
      history.length
        ? h("div", { class: "actions" }, confirmButton(t("clearHistory"), clearHistory))
        : null,
    ),
  );
  if (!settings.keepHistory) box.append(h("p", { class: "note" }, t("historyOff")));
  if (!history.length) {
    box.append(h("p", { class: "note" }, t("historyEmpty")));
    return;
  }
  box.append(legend());
  let group = null;
  let list = null;
  for (const item of history) {
    const label = dayLabel(item.played);
    if (label !== group) {
      group = label;
      list = h("ol", { class: "list" });
      box.append(h("h4", { class: "day" }, label), list);
    }
    const when = [item.played ? t("playedAt", { time: at(item.played) }) : "", item.plays > 1 ? t("plays", { n: item.plays }) : ""].filter(Boolean).join(" · ");
    list.append(videoRow({ ...item, kind: "video" }, when));
  }
}
// Counts a piece as played when it finishes, is skipped or is stopped.
function remember(item) {
  if (!settings.keepHistory || !item?.id) return;
  const before = history.find((entry) => entry.id === item.id);
  history = [
    { ...plain(item), played: Date.now(), plays: (before?.plays || 0) + 1 },
    ...history.filter((entry) => entry.id !== item.id),
  ].slice(0, HISTORY_LIMIT);
  persistHistory();
}
async function clearHistory() {
  try {
    clearTimeout(saveTimers["/history"]);
    await api("/forget?what=history");
    history = [];
    renderQueue();
    renderResults();
    renderPrefs();
  } catch (e) {
    status(e.message, "error");
  }
}
// Buttons that delete something ask once more before acting.
function askTwice(button, action) {
  let timer = 0;
  let label = "";
  const reset = () => {
    clearTimeout(timer);
    if (!button.dataset.confirm) return;
    delete button.dataset.confirm;
    button.textContent = label;
  };
  button.addEventListener("click", () => {
    if (button.dataset.confirm) {
      reset();
      action();
      return;
    }
    label = button.textContent;
    button.dataset.confirm = "1";
    button.textContent = t("sure");
    timer = setTimeout(reset, 3000);
  });
  return button;
}
const confirmButton = (label, action) => askTwice(h("button", { type: "button", class: "quiet small" }, label), action);

/* ---------- internet radio ---------- */
const STATION_LIMIT = 100;
const regionNames = (() => {
  try {
    return new Intl.DisplayNames([lang], { type: "region" });
  } catch {
    return null;
  }
})();
function placeName(code) {
  try {
    return (code && regionNames?.of(code)) || code || "";
  } catch {
    return code || "";
  }
}
// The country of the system's language settings, for popular stations.
function homeCountry() {
  try {
    const region = new Intl.Locale(navigator.language || "").maximize().region;
    if (/^[A-Z]{2}$/.test(region || "")) return region;
  } catch {}
  return lang === "pl" ? "PL" : "";
}
const validStation = (s) =>
  s && typeof s === "object" && typeof s.id === "string" && s.id && s.id.length <= 64 && typeof s.name === "string" && /^https?:\/\//.test(s.url || "");
const plainStation = (s) => ({
  id: s.id,
  name: s.name,
  url: s.url,
  favicon: /^https:\/\//.test(s.favicon || "") ? s.favicon : "",
  homepage: s.homepage || "",
  country: s.country || "",
  tags: Array.isArray(s.tags) ? s.tags.slice(0, 4).map(String) : [],
  codec: s.codec || "",
  bitrate: Number(s.bitrate) || 0,
});
const isFavourite = (id) => state.stations.some((s) => s.id === id);
function toggleFavourite(station) {
  state.stations = isFavourite(station.id)
    ? state.stations.filter((s) => s.id !== station.id)
    : [plainStation(station), ...state.stations].slice(0, STATION_LIMIT);
  persist();
  renderResults();
}
// Stations played recently, newest first.
function hear(station) {
  state.heard = [plainStation(station), ...state.heard.filter((s) => s.id !== station.id)].slice(0, 8);
  persist();
}
function stationLogo(station) {
  const box = h("span", { class: "station-logo", "aria-hidden": "true" }, icon("radio"));
  if (station.favicon) {
    const img = h("img", { src: station.favicon, alt: "", loading: "lazy", referrerpolicy: "no-referrer" });
    img.onerror = () => img.remove();
    box.append(img);
  }
  return box;
}
function stationRow(station) {
  const fav = isFavourite(station.id);
  const on = session?.kind === "radio" && session.station.id === station.id;
  const format = [station.codec, station.bitrate ? `${station.bitrate} kb/s` : ""].filter(Boolean).join(" ");
  const sub = [placeName(station.country), station.tags.slice(0, 3).join(", "), format].filter(Boolean).join(" · ");
  return h(
    "li",
    { class: "row result station" + (on ? " playing" : ""), "data-station": station.id },
    stationLogo(station),
    h("div", { class: "text" },
      h("div", { class: "title", title: station.name }, station.name),
      h("div", { class: "sub" }, on ? h("span", { class: "tag" }, t("listening") + " · ") : null, sub),
    ),
    h("div", { class: "actions" },
      iconButton("play", t("listen"), () => playStation(station), { "data-act": "listen" }),
      iconButton("star", t(fav ? "unfavourite" : "favourite"), () => toggleFavourite(station), {
        class: fav ? "icon star on" : "icon star",
        "aria-pressed": String(fav),
        "data-act": "favourite",
      }),
    ),
  );
}
let popular = null;
let popularLoading = false;
async function loadPopular(country) {
  if (popularLoading || !key) return;
  popularLoading = true;
  try {
    const items = await api("/radio/search?" + new URLSearchParams({ country }));
    popular = { country, items: items.filter(validStation).map(plainStation), at: Date.now() };
  } catch (e) {
    popular = { country, items: [], error: e.message, at: Date.now() };
  } finally {
    popularLoading = false;
  }
  if (state.filter === "radio" && view.kind === "welcome") renderResults();
}
function renderRadioHome(box) {
  const country = homeCountry();
  const recent = state.heard.filter((s) => !isFavourite(s.id));
  box.append(
    h("div", { class: "welcome" },
      h("h3", {}, t("radioTitle")),
      h("p", {}, t("radioText")),
      h("h4", {}, t("genres")),
      h("div", { class: "chips" }, GENRE_LIST[lang].map(([label, tag]) => h("button", { class: "chip", onclick: () => searchStations(tag) }, label))),
    ),
  );
  const group = (title, stations) => box.append(h("h4", { class: "day" }, title), h("ol", { class: "list" }, stations.map(stationRow)));
  if (state.stations.length) group(t("favouriteStations"), state.stations);
  if (recent.length) group(t("recentStations"), recent);
  const title = country ? t("popularIn", { place: placeName(country) }) : t("popularWorld");
  // A failed attempt is tried again after half a minute.
  if (popular?.country === country && (!popular.error || Date.now() - popular.at < 30000)) {
    if (popular.error) box.append(h("h4", { class: "day" }, title), h("p", { class: "note error" }, popular.error));
    else if (popular.items.length) group(title, popular.items);
  } else {
    box.append(h("h4", { class: "day" }, title), h("p", { class: "loading" }, t("searching")));
    loadPopular(country);
  }
}
async function searchStations(query) {
  $("q").value = query;
  view = { kind: "loading", query };
  renderResults();
  try {
    const items = await api("/radio/search?" + new URLSearchParams({ q: query }));
    if (view.query !== query) return;
    view = { kind: "stations", query, items: items.filter(validStation).map(plainStation) };
  } catch (e) {
    if (view.query !== query) return;
    view = { kind: "error", query, message: e.message };
  }
  renderResults();
}
function renderStations(box) {
  box.append(
    h("div", { class: "results-head" },
      h("h3", {}, t("quote", { text: view.query })),
      h("span", { class: "meta" }, count(view.items.length, "station")),
    ),
  );
  if (!view.items.length) {
    box.append(h("p", { class: "note" }, t("nothingFound")));
    return;
  }
  box.append(h("ol", { class: "list" }, view.items.map(stationRow)));
}
function refreshStations() {
  if (state.filter === "radio" && (view.kind === "stations" || view.kind === "welcome")) renderResults();
}
// The panel plays a station through the backend, which passes the stream on.
const streamURL = (s) => "/radio/stream?" + new URLSearchParams({ key, url: s.station.url, id: s.stream, n: Date.now() });
// On the receiver the player window plays it, so it reaches the usual MP3 stream.
const radioPage = (s, paused) =>
  location.origin +
  "/radio.html?" +
  new URLSearchParams({ key, url: s.station.url, id: s.stream, name: s.station.name, lang, n: Date.now(), ...(paused ? { paused: "1" } : {}) });
function radioNow(station) {
  return { item: { title: station.name, channel: t("radio") }, file: true, radio: true, time: 0, duration: 0, paused: false, started: Date.now(), song: "" };
}
// A YouTube piece interrupted by the radio comes back first in the queue.
function setAside() {
  if (session?.kind !== "video" || !now?.item) return;
  const at = Math.floor(now.time || 0);
  state.queue.unshift({ ...plain(now.item), uid: crypto.randomUUID(), ...(at > 5 ? { start: at } : {}) });
}
async function playStation(station) {
  if (busy) return;
  station = plainStation(station);
  busy = true;
  controls();
  let s = null;
  try {
    const r = receiver();
    if (session?.bridge && !session.local && !r.local) {
      // The receiver keeps its stream; the player window switches to the station.
      setAside();
      s = session;
      Object.assign(s, { kind: "radio", stream: crypto.randomUUID(), station });
      now = radioNow(station);
      refreshStations();
      await bridge({ action: "load", session: s.id, url: radioPage(s) });
    } else {
      setAside();
      if (session) await stopAll(null);
      busy = true;
      s = { kind: "radio", stream: crypto.randomUUID(), station, local: r.local, name: r.name };
      session = s;
      now = radioNow(station);
      showNow();
      refreshStations();
      if (r.local) {
        s.audio = new Audio(streamURL(s));
        s.audio.onerror = () => session === s && !now?.paused && stopAll(t("radioFailed"), "error");
        status(t("radioConnecting"));
        await s.audio.play();
        if (session === s) status(now.song ? "♪ " + now.song : t("radioSpeakers"), "on");
      } else {
        s.backend = await startRemote("live", null);
        status(t("connecting"));
        const answer = await bridge({ action: "start", id: s.backend, key, url: radioPage(s), name: r.name, local: false });
        s.id = answer.id;
        s.bridge = true;
        watchBackend(s);
      }
    }
    hear(station);
    updateMedia();
  } catch (e) {
    // An error from the station may already have stopped it, with a better message.
    if (session === s) {
      if (s?.audio) {
        s.audio.onerror = null;
        s.audio.removeAttribute("src");
        s.audio.load();
      }
      if (s?.bridge) await bridge({ action: "stop", session: s.id, message: "" }).catch(() => {});
      else if (s?.backend) await api("/stop/" + s.backend).catch(() => {});
      session = null;
      now = null;
      status(e.message, "error");
    }
  } finally {
    busy = false;
    connect();
    changed();
    showNow();
    refreshStations();
  }
}
function songChanged(title) {
  if (!now?.radio) return;
  now.song = title;
  if (title) status("♪ " + title, "on");
  updateMedia();
  if (!title || !settings.notify || (!document.hidden && document.hasFocus())) return;
  api("/notify", JSON.stringify({ id: "", title, channel: session.station.name, next: "" }), JSON_TYPE).catch(() => {});
}
function onRadioEvent(msg) {
  if (session?.kind !== "radio" || msg.radio !== session.stream) return;
  if (msg.error) stopAll(msg.error, "error");
  else if (typeof msg.title === "string") songChanged(msg.title);
}
// The system media panel shows what the panel itself plays.
function updateMedia() {
  if (!navigator.mediaSession) return;
  if (session?.kind !== "radio" || !session.audio) return;
  const station = session.station;
  navigator.mediaSession.metadata = new MediaMetadata({
    title: now.song || station.name,
    artist: now.song ? station.name : t("radio"),
    album: "Salon",
    artwork: station.favicon ? [{ src: station.favicon }] : [],
  });
}

/* ---------- queue ---------- */
function enqueue(items, where) {
  const tracks = items.filter((i) => i.kind !== "playlist").map(track);
  if (!tracks.length) return;
  if (where === "next") state.queue.unshift(...tracks);
  else state.queue.push(...tracks);
  if (tracks.length === 1)
    status(t(where === "next" ? "willPlayNext" : "atEnd", { title: tracks[0].title }));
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
  const q = state.queue;
  const known = q.filter((t) => t.seconds > 0);
  // A resumed piece only plays from where it stopped.
  const total = known.reduce((s, t) => s + Math.max(0, t.seconds - (t.start || 0)), 0);
  const unknown = q.length - known.length;
  const counts = new Map();
  for (const x of q) counts.set(x.channel || t("unknownChannel"), (counts.get(x.channel || t("unknownChannel")) || 0) + 1);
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
  if (!state.queue.length) return;
  const n = state.queue.length;
  box.append(
    h("dl", { class: "stats" },
      h("div", { class: "stat" }, h("dt", {}, t("statTracks")), h("dd", {}, String(n))),
      h("div", { class: "stat" }, h("dt", {}, t("statTime")), h("dd", { title: a.total ? span(a.total) : "" }, a.total ? short(a.total) : "—")),
      h("div", { class: "stat" }, h("dt", {}, t("statEnd")), h("dd", { title: a.unknown ? t("endUnknownHint") : "" }, a.total ? t(a.unknown ? "endAfter" : "endAbout", { time: at(a.end) }) : "—")),
    ),
  );
  const facts = [];
  if (a.longest && n > 1) facts.push(h("li", {}, t("longest"), h("span", { class: "tag" }, a.longest.title), ` (${clock(a.longest.seconds)})`));
  if (a.long) facts.push(h("li", {}, t("longCount", { n: a.long })));
  if (a.repeats) facts.push(h("li", { class: "warn" }, t("repeats", { n: count(a.repeats, "track") })));
  if (a.unknown) facts.push(h("li", {}, t("unknownCount", { n: count(a.unknown, "track") })));
  if (state.repeat) facts.push(h("li", {}, t("repeatOn")));
  const top = a.channels.slice(0, 5);
  const max = top[0]?.[1] || 1;
  const detail = h("details", { class: "detail", open: openInsights },
    h("summary", {}, t("overview"), h("b", {}, count(a.channels.length, "channel"))),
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
  const n = state.queue.length;
  $("queueSummary").textContent = n
    ? `${count(n, "track")}${a.total ? " · " + span(a.total) : ""}`
    : t("empty");
  $("repeat").setAttribute("aria-pressed", String(state.repeat));
  $("clear").disabled = !n;
  $("shuffle").disabled = n < 2;
  renderInsights(a);
  const list = $("queue");
  list.replaceChildren();
  if (!n) {
    list.append(
      h("li", { class: "queue-empty" },
        h("p", {}, t("emptyQueue")),
        t("emptyHint1"), icon("last"), t("emptyHint2"),
      ),
    );
  }
  let start = Date.now() + remaining() * 1000;
  let certain = true;
  state.queue.forEach((item, index) => {
    const when = certain ? at(start) : "";
    if (item.seconds > 0) start += Math.max(0, item.seconds - (item.start || 0)) * 1000;
    else certain = false;
    const repeated = a.seen.get(item.id) > 1;
    const row = h(
      "li",
      { class: "row", draggable: "true", "data-uid": item.uid },
      h("span", { class: "grip", title: t("drag") }, icon("grip")),
      h("span", { class: "when", title: when ? t("predicted") : "" }, when),
      h("div", { class: "text" },
        h("div", { class: "title", title: item.title }, item.title),
        h("div", { class: "sub" },
          index === 0 ? h("span", { class: "tag" }, t("nextTag")) : null,
          repeated ? h("span", { class: "warn" }, t("repeatTag")) : null,
          item.start ? h("span", { class: "tag" }, t("resumeTag", { time: clock(item.start) })) : null,
          [item.seconds ? clock(item.seconds) : t("unknownLength"), item.channel].filter(Boolean).join(" · "),
        ),
      ),
      h("div", { class: "actions" },
        iconButton("play", t("playNow"), () => { state.queue.splice(index, 1); playNow(item); }),
        index > 0 ? iconButton("up", t("toTop"), () => { state.queue.splice(index, 1); state.queue.unshift(item); changed(); }) : null,
        iconButton("close", t("remove"), () => { state.queue.splice(index, 1); changed(); }),
      ),
    );
    dragHandlers(row, item.uid);
    list.append(row);
  });
  $("history").replaceChildren(
    ...history.slice(0, 15).map((item) =>
      h("li", { class: "row" },
        h("div", { class: "text" },
          h("div", { class: "title", title: item.title }, item.title),
          h("div", { class: "sub" }, [item.channel, item.seconds ? clock(item.seconds) : null].filter(Boolean).join(" · ")),
        ),
        h("div", { class: "actions" }, iconButton("last", t("addAgain"), () => enqueue([item], "end"))),
      ),
    ),
  );
  $("historyBox").hidden = !history.length;
  $("allHistory").textContent = t("allHistory", { n: history.length });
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
    const from = state.queue.findIndex((t) => t.uid === dragging);
    if (from < 0) return;
    const [moved] = state.queue.splice(from, 1);
    let to = state.queue.findIndex((t) => t.uid === uid);
    if (after) to++;
    state.queue.splice(to, 0, moved);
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
  $("skip").disabled = !(playing && (session.kind === "video" || (session.kind === "radio" && state.queue.length > 0)));
  $("prev").disabled = !(playing && session.kind === "video");
  $("show").disabled = !(playing && session.kind === "video");
  $("mp3").disabled = busy;
  const paused = !now || now.paused;
  $("playpause").disabled = busy || !key || (!session && !state.queue.length);
  $("playpause").replaceChildren(icon(session && !paused ? "pause" : "play"));
  const label = t(session && !paused ? "pause" : "play");
  $("playpause").title = label;
  $("playpause").setAttribute("aria-label", label);
}
function showNow() {
  if (now?.radio) {
    const station = session?.station;
    $("nowTitle").textContent = now.item.title;
    $("nowTitle").title = now.item.title;
    $("cover").classList.add("radio");
    $("cover").style.backgroundImage = station?.favicon ? `url(${JSON.stringify(station.favicon)})` : "";
    const seek = $("seek");
    seek.max = "0";
    seek.value = "0";
    seek.style.setProperty("--p", "0%");
    seek.disabled = true;
    $("elapsed").textContent = now.paused ? "—" : clock((Date.now() - now.started) / 1000);
    $("remaining").textContent = t("live");
    return;
  }
  $("cover").classList.remove("radio");
  const item = now?.item;
  $("nowTitle").textContent = item ? item.title : t("nothing");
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
  return value === "local" ? { local: true, name: t("speakers") } : { local: false, ...JSON.parse(value) };
}
async function startRemote(mode, body) {
  const r = receiver();
  status(t("wakingUp"));
  return api("/start?mode=" + mode, body, {
    "X-Receiver": JSON.stringify({ ip: r.ip, location: r.location }),
  });
}
async function playNow(item) {
  if (busy) return;
  const entry = item.uid ? item : track(item);
  if (session?.kind === "video") {
    retire();
    await load(entry);
    changed();
    return;
  }
  // From the radio on the receiver, the player window simply switches to YouTube.
  if (session?.kind === "radio" && session.bridge) {
    session.kind = "video";
    delete session.station;
    delete session.stream;
    await load(entry);
    status(t("onReceiver", { name: session.name || t("aReceiver") }), "on");
    changed();
    refreshStations();
    return;
  }
  busy = true;
  controls();
  try {
    if (session) await stopAll(null);
    busy = true;
    const r = receiver();
    const backend = r.local ? null : await startRemote("live", null);
    status(t(r.local ? "startingPlayer" : "connecting"));
    const answer = await bridge({ action: "start", id: backend, key, url: watchURL(entry.id, entry.start), name: r.name, local: r.local });
    session = { kind: "video", id: answer.id, backend, local: r.local, name: r.name, bridge: true };
    begin(entry);
    if (backend) watchBackend(session);
    status(r.local ? t("onSpeakers") : t("onReceiver", { name: r.name || t("aReceiver") }), "on");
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
function begin(entry) {
  now = { item: entry, time: entry.start || 0, duration: 0, paused: false, ad: false, loadedAt: Date.now() };
  lastProgress = Date.now();
  rememberNow();
  showNow();
  announce(entry);
}
// Tells about the new piece with a system notification while Salon is in the
// background: Salon's own when the system allows it, the engine's otherwise.
function announce(entry) {
  if (!settings.notify || session?.kind !== "video" || (!document.hidden && document.hasFocus())) return;
  const piece = { title: entry.title, channel: entry.channel, next: state.queue[0]?.title || "" };
  const id = session.id;
  api("/notify", JSON.stringify({ id: entry.id, ...piece }), JSON_TYPE).catch(() =>
    bridge({ action: "notify", session: id, videoId: entry.id, ...piece }).catch(() => {}),
  );
}
// Buttons of Salon's own notifications.
function listen() {
  const events = new EventSource("/events?" + new URLSearchParams({ key }));
  events.onmessage = (e) => {
    if (e.data.startsWith("{")) {
      try {
        onRadioEvent(JSON.parse(e.data));
      } catch {}
      return;
    }
    if (e.data === "next" && session?.kind === "video") advance();
    else if (e.data === "show" && session?.bridge) bridge({ action: "focus", session: session.id }).catch(() => {});
  };
}
async function load(entry) {
  begin(entry);
  try {
    await bridge({ action: "load", session: session.id, url: watchURL(entry.id, entry.start) });
  } catch (e) {
    status(e.message, "error");
  }
}
// Moves the finished or skipped track to history (and back to the queue on repeat).
function retire() {
  if (!now?.item || now.file) return;
  const done = { ...plain(now.item), seconds: now.item.seconds || Math.round(now.duration) };
  remember(done);
  played.push(done);
  if (played.length > 100) played.shift();
  if (state.repeat) state.queue.push({ ...done, uid: crypto.randomUUID() });
}
// Goes back to the previous piece, or to the start of this one after its first seconds.
async function previous() {
  if (session?.kind !== "video" || !now || busy) return;
  const before = (now.time || 0) <= 5 ? played.pop() || history.find((item) => item.id !== now.item.id) : null;
  if (!before) {
    bridge({ action: "control", session: session.id, cmd: "seek", value: 0 }).catch(() => {});
    return;
  }
  state.queue.unshift({ ...plain(now.item), uid: crypto.randomUUID() });
  await load(track(before));
  changed();
}
async function advance() {
  // From the radio, next goes back to the queue.
  if (session?.kind === "radio") {
    const next = state.queue.shift();
    if (next) await playNow(next);
    return;
  }
  if (session?.kind !== "video") return;
  retire();
  const next = state.queue.shift();
  if (next) await load(next);
  else await stopAll(t("queueFinished"));
  changed();
}
async function stopAll(message = t("stopped"), kind = "") {
  const s = session;
  session = null;
  if (s) {
    clearInterval(s.poll);
    try {
      if (s.bridge) await bridge({ action: "stop", session: s.id, message: "" });
      else if (s.audio) {
        s.audio.onerror = null;
        s.audio.pause();
        // Without its address the element lets go of a radio stream.
        s.audio.removeAttribute("src");
        s.audio.load();
        if (s.objectURL) URL.revokeObjectURL(s.objectURL);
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
  if (message !== null) rememberNow();
  busy = false;
  if (message !== null) status(message, kind);
  if (s?.kind === "radio" && navigator.mediaSession) navigator.mediaSession.metadata = null;
  showNow();
  controls();
  if (s?.kind === "radio") refreshStations();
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
      if (result.failed) await stopAll(result.status, "error");
      else if (result.read)
        status(
          s.kind === "radio" && now?.song
            ? "♪ " + now.song
            : s.kind === "file"
              ? t("fileReceived")
              : t("streamReceived", { name: s.name || t("aReceiver") }),
          "on",
        );
      else if (Date.now() - since > 12000)
        status(t("notReceived"), "error");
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
    status(t("fileTooBig"), "error");
    return;
  }
  busy = true;
  controls();
  try {
    if (session) await stopAll(null);
    busy = true;
    const r = receiver();
    const item = { title: file.name.replace(/\.mp3$/i, ""), channel: t("mp3File") };
    if (r.local) {
      const s = { kind: "file", local: true, objectURL: URL.createObjectURL(file) };
      s.audio = new Audio(s.objectURL);
      s.audio.onended = () => session === s && stopAll(t("trackFinished"));
      s.audio.onerror = () => session === s && stopAll(t("cannotPlayFile"), "error");
      s.audio.ontimeupdate = () => {
        if (session !== s) return;
        now.time = s.audio.currentTime;
        now.duration = Number.isFinite(s.audio.duration) ? s.audio.duration : 0;
        showNow();
      };
      session = s;
      now = { item, file: true, audio: true, time: 0, duration: 0, paused: false };
      if (navigator.mediaSession) navigator.mediaSession.metadata = new MediaMetadata({ title: item.title, artist: "Salon" });
      await s.audio.play();
      status(t("onSpeakers"), "on");
    } else {
      const backend = await startRemote("file", file);
      session = { kind: "file", backend, name: r.name };
      now = { item, file: true, time: 0, duration: 0, paused: false };
      status(t("waitingReceiver"));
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
    const next = state.queue.shift();
    if (next) await playNow(next);
    return;
  }
  const pause = !now.paused;
  if (session.kind === "radio") {
    // A live stream starts afresh after a pause rather than lagging behind.
    const s = session;
    now.paused = pause;
    try {
      if (session.audio) {
        if (pause) {
          session.audio.pause();
          session.audio.removeAttribute("src");
          session.audio.load();
        } else {
          session.audio.src = streamURL(session);
          await session.audio.play();
        }
      } else await bridge({ action: "load", session: session.id, url: radioPage(session, pause) });
      if (!pause && session === s) now.started = Date.now();
    } catch (e) {
      // Stop during a slow start interrupts it; that is not an error.
      if (session !== s) return;
      now.paused = !pause;
      status(e.message, "error");
    }
    controls();
    showNow();
    return;
  }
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
  state.queue.unshift(...rest);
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
  if (!session?.bridge || event.id !== session.id) return;
  if (event.event === "stopped") {
    session = null;
    stopAll(event.message);
    return;
  }
  // Next, previous and stop from the system media controls or the notification.
  if (event.event === "media") {
    if (event.action === "nexttrack") advance();
    else if (event.action === "previoustrack") previous();
    else if (event.action === "stop") stopAll();
    return;
  }
  if (session.kind !== "video" || !now || event.videoId !== now.item.id) return;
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
    if (!event.ad && Date.now() - positionSaved > 10000) rememberNow();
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
    status(t("notPlaying"), "error");
    lastProgress = Date.now();
  }
}, 3000);
// The time listened to the radio.
setInterval(() => now?.radio && !now.paused && showNow(), 1000);
// Keep the predicted start times current.
setInterval(() => state.queue.length && renderQueue(), 30000);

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
function setFilter(value) {
  state.filter = value;
  for (const button of document.querySelectorAll(".filters button"))
    button.setAttribute("aria-checked", String(button.dataset.filter === value));
  const radio = value === "radio";
  $("q").placeholder = t(radio ? "radioPlaceholder" : "searchPlaceholder");
  $("q").setAttribute("aria-label", t(radio ? "radioLabel" : "searchLabel"));
}
for (const button of document.querySelectorAll(".filters button")) {
  button.addEventListener("click", () => {
    const wasRadio = state.filter === "radio";
    setFilter(button.dataset.filter);
    persist();
    // A search for pieces means little to the radio directory, and back.
    if (wasRadio !== (state.filter === "radio")) {
      $("q").value = "";
      view = { kind: "welcome" };
      renderResults();
    } else if ($("q").value.trim()) search();
  });
}
$("scan").onclick = scan;
$("theme").onclick = () => {
  const order = ["auto", "dark", "light"];
  settings.theme = order[(order.indexOf(settings.theme) + 1) % order.length];
  applyTheme();
  saveSettings().catch((e) => status(e.message, "error"));
};
$("devices").onchange = () => {
  state.output = $("devices").value === "local" ? "local" : "receiver";
  persist();
  controls();
};
$("mp3").onchange = () => playFile($("mp3").files[0]);
$("playpause").onclick = togglePause;
$("skip").onclick = () => advance();
$("prev").onclick = () => previous();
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
  state.repeat = !state.repeat;
  changed();
};
$("shuffle").onclick = () => {
  for (let i = state.queue.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [state.queue[i], state.queue[j]] = [state.queue[j], state.queue[i]];
  }
  changed();
};
askTwice($("clear"), () => {
  state.queue = [];
  changed();
});
$("allHistory").onclick = openHistory;

/* ---------- settings ---------- */
function size(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let n = bytes / 1024, i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toLocaleString(lang === "pl" ? "pl-PL" : "en-US", { maximumFractionDigits: 1 })} ${units[i]}`;
}
function renderPrefs() {
  $("prefNotify").checked = settings.notify;
  $("prefLanguage").value = settings.language;
  $("prefTheme").value = settings.theme;
  $("prefRestore").checked = settings.restoreQueue;
  $("prefResume").checked = settings.resume;
  $("prefHistory").checked = settings.keepHistory;
  const r = settings.receiver;
  $("prefReceiver").textContent = r?.ip ? `${r.name || t("receiver")} · ${r.ip}` : t("noSavedReceiver");
  $("forgetReceiver").disabled = !r?.ip;
  $("prefHistoryInfo").textContent = history.length ? count(history.length, "track") : t("historyEmptyShort");
  $("clearHistory").disabled = !history.length;
  $("prefSearches").textContent = state.searches.length ? state.searches.join(", ") : t("none");
  $("clearSearches").disabled = !state.searches.length;
  $("prefCache").textContent = size(cacheBytes);
  $("clearCache").disabled = !cacheBytes;
  for (const name of ["settings", "state", "cache"]) $("path-" + name).textContent = places?.[name] || "—";
  $("portableNote").hidden = !places?.portable;
}
async function changeSetting(apply) {
  apply();
  try {
    return await saveSettings();
  } catch (e) {
    $("prefNote").textContent = e.message;
  } finally {
    renderPrefs();
  }
}
$("openPrefs").onclick = async () => {
  $("prefNote").textContent = "";
  renderPrefs();
  $("prefs").showModal();
  try {
    cacheBytes = (await (await fetch("/config")).json()).cache || 0;
    renderPrefs();
  } catch {}
};
$("prefLanguage").onchange = async () => {
  const answer = await changeSetting(() => (settings.language = $("prefLanguage").value));
  if (!answer || answer.lang === lang) return;
  // Reloading would stop the music; a network search can simply start again.
  if (session || (busy && !scanning)) $("prefNote").textContent = t("languageLater");
  else location.reload();
};
$("prefTheme").onchange = () =>
  changeSetting(() => {
    settings.theme = $("prefTheme").value;
    applyTheme();
  });
$("prefRestore").onchange = () => changeSetting(() => (settings.restoreQueue = $("prefRestore").checked));
$("prefResume").onchange = () => changeSetting(() => (settings.resume = $("prefResume").checked));
$("prefNotify").onchange = () => changeSetting(() => (settings.notify = $("prefNotify").checked));
$("prefHistory").onchange = () =>
  changeSetting(() => (settings.keepHistory = $("prefHistory").checked)).then(() => view.kind === "history" && renderResults());
$("forgetReceiver").onclick = async () => {
  try {
    await api("/forget?what=receiver");
    settings.receiver = null;
  } catch (e) {
    $("prefNote").textContent = e.message;
  }
  renderPrefs();
};
askTwice($("clearHistory"), clearHistory);
$("clearSearches").onclick = () => {
  state.searches = [];
  persist();
  renderPrefs();
  if (view.kind === "welcome") renderResults();
};
$("clearCache").onclick = async () => {
  try {
    cacheBytes = (await api("/forget?what=cache")).cache;
  } catch (e) {
    $("prefNote").textContent = e.message;
  }
  renderPrefs();
};
// The panel itself plays local MP3 files; system controls then reach it directly.
if (navigator.mediaSession) {
  const media = navigator.mediaSession;
  media.setActionHandler("play", () => session?.audio && now?.paused && togglePause());
  media.setActionHandler("pause", () => session?.audio && !now?.paused && togglePause());
  media.setActionHandler("stop", () => session && stopAll());
  media.setActionHandler("nexttrack", () => session?.kind === "radio" && advance());
}
$("prefs").addEventListener("click", (e) => e.target === $("prefs") && $("prefs").close());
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
  // Keep the position of the piece that is playing when the window closes.
  if (key && session?.kind === "video" && now) {
    state.now = { ...plain(now.item), at: Math.floor(now.time || 0) };
    fetch("/state", { method: "POST", headers: { "X-Player-Key": key, ...JSON_TYPE }, body: JSON.stringify(snapshot()), keepalive: true }).catch(() => {});
  }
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
    listen();
    settings = { ...settings, ...c.settings };
    places = c.places;
    cacheBytes = c.cache || 0;
    applyTheme();
    const saved = c.state && typeof c.state === "object" ? c.state : {};
    if (Array.isArray(saved.searches)) state.searches = saved.searches.filter((s) => typeof s === "string");
    state.repeat = !!saved.repeat;
    state.output = saved.output === "local" ? "local" : "receiver";
    if (["", "long", "playlists", "radio"].includes(saved.filter)) setFilter(saved.filter);
    if (Array.isArray(saved.stations)) state.stations = saved.stations.filter(validStation).map(plainStation).slice(0, STATION_LIMIT);
    if (Array.isArray(saved.heard)) state.heard = saved.heard.filter(validStation).map(plainStation).slice(0, 8);
    if (settings.restoreQueue && Array.isArray(saved.queue))
      state.queue = saved.queue.filter(validTrack).map((t) => ({ ...t, uid: t.uid || crypto.randomUUID() }));
    // The piece that was playing when Salon closed comes back first, from where it stopped.
    const last = saved.now;
    if (settings.resume && validTrack(last) && last.at >= 15 && (!last.seconds || last.at < last.seconds - 15))
      state.queue.unshift({ ...plain(last), uid: crypto.randomUUID(), start: Math.floor(last.at) });
    state.now = null;
    if (Array.isArray(c.history))
      history = c.history.filter(validTrack).map((t) => ({ ...plain(t), played: Number(t.played) || 0, plays: Math.max(1, Number(t.plays) || 1) }));
    renderQueue();
    if (view.kind === "welcome") renderResults();
    if (settings.receiver?.ip) {
      const option = addDevice(settings.receiver);
      if (state.output !== "local") option.selected = true;
    } else scan();
    controls();
  })
  .catch((e) => status(e.message, "error"));
$("q").focus();
