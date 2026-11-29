"use strict";
const $ = (id) => document.getElementById(id);
let key = "",
  current = null,
  busy = false;
function status(message, kind = "") {
  $("status").textContent = message;
  $("lamp").className = kind;
}
function controls() {
  const ready = !!key && !!$("devices").value && !busy && !current;
  $("capture").disabled = !ready;
  $("playFile").disabled = !ready || !$("mp3").files.length;
  $("stop").disabled = !current || busy;
  $("scan").disabled = busy || !!current;
  $("devices").disabled = busy || !!current;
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
function addDevice(device) {
  const select = $("devices");
  for (const opt of select.options) {
    if (
      opt.value !== "local" &&
      opt.value &&
      JSON.parse(opt.value).ip === device.ip
    ) {
      opt.value = JSON.stringify(device);
      return opt;
    }
  }
  const opt = new Option(
    (device.name || "Amplituner") + " · " + device.ip,
    JSON.stringify(device),
  );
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
    if ($("devices").value === "local" && list.length === 1)
      $("devices").selectedIndex = 1;
    $("discovery").textContent = list.length
      ? "Znalezione urządzenia: " + list.length + "."
      : "Brak odpowiedzi. Przy pierwszym wyszukiwaniu włącz Yamahę i sprawdź, czy laptop jest w tej samej sieci.";
  } catch (e) {
    $("discovery").textContent = e.message;
  } finally {
    busy = false;
    controls();
  }
}
function musicURL() {
  const raw = $("url").value.trim();
  if (!raw) return "https://www.youtube.com/";
  if (!/^https?:/i.test(raw))
    return (
      "https://www.youtube.com/results?search_query=" + encodeURIComponent(raw)
    );
  const u = new URL(raw);
  if (
    u.protocol !== "https:" ||
    ![
      "youtube.com",
      "www.youtube.com",
      "music.youtube.com",
      "m.youtube.com",
      "youtu.be",
    ].includes(u.hostname)
  )
    throw Error("Podaj link do YouTube lub nazwę utworu.");
  return u.href;
}
async function finish(s, message = "Zatrzymano", kind = "") {
  if (current !== s) return;
  current = null;
  busy = true;
  clearInterval(s.poll);
  if (s.audio) {
    s.audio.pause();
    URL.revokeObjectURL(s.objectURL);
  }
  try {
    if (s.id) await api("/stop/" + s.id);
  } catch (e) {
    message += " · " + e.message;
    kind = "error";
  }
  busy = false;
  controls();
  status(message, kind);
}
function beginPolling(s) {
  let pending = false;
  const since = Date.now();
  s.poll = setInterval(async () => {
    if (pending || current !== s) return;
    pending = true;
    try {
      const result = await api("/status/" + s.id);
      if (current !== s) return;
      if (result.status.startsWith("Błąd:")) {
        await finish(s, result.status, "error");
        return;
      }
      if (result.read) status("Yamaha pobrała dane pliku MP3", "on");
      else
        status(
          Date.now() - since > 12000
            ? "Yamaha nie pobrała audio. Sprawdź zaporę i przetestuj plik MP3."
            : result.status,
        );
    } catch (e) {
      if (current === s) await finish(s, e.message, "error");
    } finally {
      pending = false;
    }
  }, 900);
}
async function start(live) {
  if (busy || current) return;
  const s = { live };
  current = s;
  busy = true;
  controls();
  try {
    const local = $("devices").value === "local";
    const receiver = local
      ? { name: "Głośniki laptopa" }
      : JSON.parse($("devices").value);
    const url = live ? musicURL() : null,
      file = $("mp3").files[0];
    if (!live && (!file || file.size > 64 * 1024 * 1024))
      throw Error("Wybierz plik MP3 do 64 MB.");
    if (local && !live) {
      s.objectURL = URL.createObjectURL(file);
      s.audio = new Audio(s.objectURL);
      s.audio.onended = () => finish(s, "Utwór zakończony");
      s.audio.onerror = () => finish(s, "Nie można odtworzyć pliku.", "error");
      await s.audio.play();
      status("Odtwarzanie na laptopie", "on");
      return;
    }
    status(local ? "Uruchamianie odtwarzacza…" : "Wybudzanie amplitunera…");
    if (!local)
      s.id = await api(
        "/start?mode=" + (live ? "live" : "file"),
        live ? null : file,
        {
          "X-Receiver": JSON.stringify({
            ip: receiver.ip,
            location: receiver.location,
          }),
        },
      );
    if (live) {
      if (!globalThis.chrome?.runtime?.sendMessage)
        throw Error("Uruchom odtwarzacz z dołączonym silnikiem.");
      const response = await chrome.runtime.sendMessage(BRIDGE_ID, {
        id: s.id,
        key,
        url,
        name: receiver.name,
        local,
      });
      if (!response?.ok)
        throw Error(
          response?.error || "Nie udało się uruchomić silnika audio.",
        );
      s.transferred = true;
      location.assign(url);
      return;
    }
    beginPolling(s);
    status("Oczekiwanie na odbiór audio…");
  } catch (e) {
    await finish(s, e.message, "error");
  } finally {
    busy = false;
    controls();
  }
}
$("scan").onclick = scan;
$("devices").onchange = controls;
$("mp3").onchange = controls;
$("capture").onclick = () => start(true);
$("playFile").onclick = () => start(false);
$("stop").onclick = () => {
  if (current) finish(current);
};
$("url").addEventListener("keydown", (e) => {
  if (e.key === "Enter") $("capture").click();
});
window.addEventListener("pagehide", () => {
  if (current?.id && !current.transferred)
    fetch("/stop/" + current.id, {
      method: "POST",
      headers: { "X-Player-Key": key },
      keepalive: true,
    }).catch(() => {});
});
controls();
fetch("/config")
  .then((r) => r.json())
  .then((c) => {
    key = c.key;
    if (c.receiver?.ip) {
      addDevice(c.receiver).selected = true;
      controls();
    } else scan();
  })
  .catch((e) => status(e.message, "error"));

if (location.hash) {
  try {
    status(decodeURIComponent(location.hash.slice(1)));
  } catch {}
  history.replaceState(null, "", "/");
}
