// Plays YouTube in a separate, minimised player window. The panel stays open,
// keeps the queue and drives the player through this worker.
const state = async () => (await chrome.storage.session.get("playing")).playing;
// Messages in the panel's language (sent with every request as msg.lang).
const TEXT = {
  pl: {
    badSession: "Nieprawidłowa sesja odtwarzania.",
    badPanel: "Nieprawidłowy panel.",
    noSound: "Nie udało się uruchomić dźwięku.",
    expired: "Sesja odtwarzania wygasła.",
    badTrack: "Nieprawidłowy adres utworu.",
    unknown: "Nieznane polecenie.",
    closed: "Zamknięto okno odtwarzacza",
    upNext: "Następnie: ",
    next: "Następny utwór",
  },
  en: {
    badSession: "Invalid playback session.",
    badPanel: "Invalid panel.",
    noSound: "Could not start the sound.",
    expired: "The playback session has expired.",
    badTrack: "Invalid track address.",
    unknown: "Unknown command.",
    closed: "The player window was closed",
    upNext: "Up next: ",
    next: "Next piece",
  },
};
const say = (lang, key) => (TEXT[lang] || TEXT.en)[key];
const isPanel = (raw) => {
  try {
    const u = new URL(raw);
    return (
      u.protocol === "http:" && u.hostname === "127.0.0.1" && u.pathname === "/"
    );
  } catch {
    return false;
  }
};
const validSource = (raw) => {
  try {
    const u = new URL(raw);
    return (
      u.protocol === "https:" &&
      [
        "www.youtube.com",
        "music.youtube.com",
        "youtube.com",
        "youtu.be",
        "m.youtube.com",
      ].includes(u.hostname)
    );
  } catch {
    return false;
  }
};
// Internet radio plays in Salon's own radio page, served by the backend next
// to the panel, so the player window carries it to the receiver like YouTube.
const validRadio = (raw, origin) => {
  try {
    const u = new URL(raw);
    return u.origin === origin && u.pathname === "/radio.html";
  } catch {
    return false;
  }
};

// Panels listening for player events. A port closes when the worker sleeps;
// the panel then connects again.
const ports = new Set();
chrome.runtime.onConnectExternal.addListener((port) => {
  if (!isPanel(port.sender?.url)) return port.disconnect();
  ports.add(port);
  port.onDisconnect.addListener(() => ports.delete(port));
});
function emit(event) {
  for (const port of ports) {
    try {
      port.postMessage(event);
    } catch {
      ports.delete(port);
    }
  }
}

async function backend(s, path) {
  const resp = await fetch(s.origin + path, {
    method: "POST",
    headers: { "X-Player-Key": s.key },
  });
  if (!resp.ok) throw Error(await resp.text());
  return resp.status === 204 ? null : resp.json();
}
async function finish(s, message) {
  if (!s || (await state())?.id !== s.id) return;
  await chrome.storage.session.remove("playing");
  try {
    if (await chrome.offscreen.hasDocument())
      await chrome.offscreen.closeDocument();
  } catch {}
  try {
    if (!s.local) await backend(s, "/stop/" + s.id);
  } catch {}
  await chrome.windows.remove(s.window).catch(() => {});
  chrome.notifications.clear(NOTIFICATION).catch(() => {});
  if (message) emit({ event: "stopped", id: s.id, message });
}

// Declines optional YouTube cookies unless a choice was already made, so the
// hidden player never stops on the consent page.
async function declineCookies() {
  const url = "https://www.youtube.com/";
  try {
    if (await chrome.cookies.get({ url, name: "SOCS" })) return;
    await chrome.cookies.set({
      url,
      domain: ".youtube.com",
      name: "SOCS",
      value: "CAI",
      secure: true,
      sameSite: "lax",
      expirationDate: Date.now() / 1000 + 390 * 86400,
    });
  } catch {}
}

async function start(msg, sender) {
  const origin = isPanel(sender.url) ? new URL(sender.url).origin : "";
  if (
    !origin ||
    !sender.tab?.id ||
    !(validSource(msg.url) || validRadio(msg.url, origin)) ||
    (!msg.local && !/^[0-9a-f]{48}$/.test(msg.id))
  )
    throw Error(say(msg.lang, "badSession"));
  if (msg.local) {
    const config = await fetch(origin + "/config").then((r) => r.json());
    if (config.key !== msg.key) throw Error(say(msg.lang, "badPanel"));
  } else
    await backend({ origin, key: msg.key }, "/status/" + msg.id);
  await finish(await state(), null);
  await declineCookies();
  // The window opens empty: capture starts before the first note, and the
  // track loads only once the session is ready.
  const win = await chrome.windows.create({
    url: "about:blank",
    type: "popup",
    state: "minimized",
  });
  const s = {
    panel: sender.tab.id,
    tab: win.tabs[0].id,
    window: win.id,
    origin,
    id: msg.local ? crypto.randomUUID() : msg.id,
    local: !!msg.local,
    key: msg.key,
    name: String(msg.name || "Yamaha"),
    lang: msg.lang === "pl" ? "pl" : "en",
  };
  await chrome.storage.session.set({ playing: s });
  if (s.local) {
    await chrome.tabs.update(s.tab, { url: msg.url });
    return { ok: true, id: s.id };
  }
  try {
    await chrome.offscreen.createDocument({
      url: "audio.html",
      reasons: ["USER_MEDIA"],
      justification: "Streaming the player\u2019s music to the receiver",
    });
    const streamId = await chrome.tabCapture.getMediaStreamId({
      targetTabId: s.tab,
    });
    const answer = await chrome.runtime.sendMessage({
      target: "audio",
      streamId,
      session: s,
    });
    if (!answer?.ok)
      throw Error(answer?.error || say(s.lang, "noSound"));
    await chrome.tabs.update(s.tab, { url: msg.url });
    return { ok: true, id: s.id };
  } catch (e) {
    await finish(s, null);
    throw e;
  }
}

// A notification about the piece that has just started, shown by the system
// (libnotify on Linux, the Windows notification centre). One at a time.
const NOTIFICATION = "salon-now";
async function picture(videoId) {
  if (/^[\w-]{11}$/.test(videoId)) {
    try {
      const resp = await fetch(`https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`);
      if (resp.ok) {
        const bytes = new Uint8Array(await resp.arrayBuffer());
        let text = "";
        for (let i = 0; i < bytes.length; i += 0x8000)
          text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return "data:image/jpeg;base64," + btoa(text);
      }
    } catch {}
  }
  return chrome.runtime.getURL("icon-128.png");
}
async function notify(s, msg) {
  const title = String(msg.title || "").slice(0, 200);
  if (!title) return;
  const next = String(msg.next || "").slice(0, 200);
  await chrome.notifications.clear(NOTIFICATION).catch(() => {});
  await chrome.notifications.create(NOTIFICATION, {
    type: "basic",
    iconUrl: await picture(msg.videoId),
    title,
    message: String(msg.channel || "").slice(0, 200),
    contextMessage: next ? say(s.lang, "upNext") + next : "Salon",
    buttons: next ? [{ title: say(s.lang, "next") }] : [],
    silent: true,
  });
}
chrome.notifications.onClicked.addListener(async (id) => {
  if (id !== NOTIFICATION) return;
  chrome.notifications.clear(id);
  const s = await state();
  if (!s) return;
  const panel = await chrome.tabs.get(s.panel).catch(() => null);
  if (panel) await chrome.windows.update(panel.windowId, { focused: true }).catch(() => {});
});
chrome.notifications.onButtonClicked.addListener(async (id) => {
  if (id !== NOTIFICATION) return;
  chrome.notifications.clear(id);
  const s = await state();
  if (s) emit({ event: "media", id: s.id, action: "nexttrack" });
});

async function command(msg, sender) {
  if (msg.action === "start") return start(msg, sender);
  const s = await state();
  if (!s || s.panel !== sender.tab?.id || s.id !== msg.session)
    throw Error(say(msg.lang, "expired"));
  switch (msg.action) {
    case "load":
      if (!validSource(msg.url) && !validRadio(msg.url, s.origin))
        throw Error(say(msg.lang, "badTrack"));
      await chrome.tabs.update(s.tab, { url: msg.url });
      return { ok: true };
    case "control":
      if (!["play", "pause", "seek"].includes(msg.cmd))
        throw Error(say(msg.lang, "unknown"));
      await chrome.tabs.sendMessage(s.tab, {
        target: "player",
        cmd: msg.cmd,
        value: Number(msg.value),
      });
      return { ok: true };
    case "show":
      await chrome.windows.update(s.window, {
        state: "normal",
        focused: true,
        width: 960,
        height: 600,
      });
      return { ok: true };
    case "notify":
      await notify(s, msg);
      return { ok: true };
    case "focus": {
      const panel = await chrome.tabs.get(s.panel);
      await chrome.windows.update(panel.windowId, { focused: true });
      return { ok: true };
    }
    case "stop":
      await finish(s, msg.message || null);
      return { ok: true };
  }
  throw Error(say(msg.lang, "unknown"));
}

chrome.runtime.onMessageExternal.addListener((msg, sender, reply) => {
  if (!isPanel(sender.url)) return;
  command(msg, sender).then(reply, (e) => reply({ error: e.message }));
  return true;
});
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.target !== "controller") return;
  (async () => {
    const s = await state();
    if (!s) return null;
    if (sender.tab?.id === s.tab && validSource(sender.url)) {
      if (msg.action === "progress")
        emit({
          event: "progress",
          id: s.id,
          videoId: msg.videoId,
          time: msg.time,
          duration: msg.duration,
          paused: msg.paused,
          ad: msg.ad,
        });
      if (msg.action === "ended")
        emit({ event: "ended", id: s.id, videoId: msg.videoId });
      if (msg.action === "media" && ["nexttrack", "previoustrack", "stop"].includes(msg.media))
        emit({ event: "media", id: s.id, action: msg.media });
    }
    if (
      sender.url === chrome.runtime.getURL("audio.html") &&
      msg.action === "error"
    )
      await finish(s, msg.error);
    return null;
  })().then(reply, () => reply(null));
  return true;
});
chrome.tabs.onRemoved.addListener(async (tab) => {
  const s = await state();
  if (s?.tab === tab) await finish(s, say(s.lang, "closed"));
  else if (s?.panel === tab) await finish(s, null);
});
