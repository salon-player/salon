const state = async () => (await chrome.storage.session.get("playing")).playing;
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
async function backend(s, path) {
  const resp = await fetch(s.origin + path, {
    method: "POST",
    headers: { "X-Player-Key": s.key },
  });
  if (!resp.ok) throw Error(await resp.text());
  return resp.status === 204 ? null : resp.json();
}
async function finish(s, returnToPanel, message = "Zatrzymano") {
  if (!s || (await state())?.id !== s.id) return;
  await chrome.storage.session.remove("playing");
  try {
    if (await chrome.offscreen.hasDocument())
      await chrome.offscreen.closeDocument();
  } catch {}
  try {
    if (!s.local) await backend(s, "/stop/" + s.id);
  } catch {}
  if (returnToPanel)
    await chrome.tabs
      .update(s.tab, { url: s.origin + "/#" + encodeURIComponent(message) })
      .catch(() => {});
}
async function start(msg, sender) {
  if (
    !isPanel(sender.url) ||
    !sender.tab?.id ||
    !validSource(msg.url) ||
    (!msg.local && !/^[0-9a-f]{48}$/.test(msg.id))
  )
    throw Error("Nieprawidłowa sesja odtwarzania.");
  const s = {
    tab: sender.tab.id,
    origin: new URL(sender.url).origin,
    id: msg.local ? crypto.randomUUID() : msg.id,
    local: !!msg.local,
    key: msg.key,
    name: String(msg.name || "Yamaha"),
  };
  if (s.local) {
    const config = await fetch(s.origin + "/config").then((r) => r.json());
    if (config.key !== s.key) throw Error("Nieprawidłowy panel.");
  } else await backend(s, "/status/" + s.id);
  const old = await state();
  if (old) await finish(old, false);
  await chrome.storage.session.set({ playing: s });
  if (s.local) return { ok: true };
  try {
    await chrome.offscreen.createDocument({
      url: "audio.html",
      reasons: ["USER_MEDIA"],
      justification: "Przesyłanie muzyki z odtwarzacza do amplitunera",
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
      throw Error(answer?.error || "Nie udało się uruchomić dźwięku.");
    return { ok: true };
  } catch (e) {
    await finish(s, false);
    throw e;
  }
}
chrome.runtime.onMessageExternal.addListener((msg, sender, reply) => {
  if (!isPanel(sender.url)) return;
  start(msg, sender).then(reply, (e) => reply({ error: e.message }));
  return true;
});
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.target !== "controller") return;
  (async () => {
    const s = await state();
    if (!s) return null;
    if (
      sender.tab?.id === s.tab &&
      sender.url?.startsWith("https://") &&
      validSource(sender.url)
    ) {
      if (msg.action === "stop") {
        await finish(s, true);
        return true;
      }
      if (msg.action === "info") {
        const info = s.local ? {} : await backend(s, "/status/" + s.id);
        return { name: s.name, ...info };
      }
    }
    if (
      sender.url === chrome.runtime.getURL("audio.html") &&
      msg.action === "error"
    )
      await finish(s, true, msg.error);
    return null;
  })().then(reply, (e) => reply({ error: e.message }));
  return true;
});
chrome.tabs.onRemoved.addListener(async (tab) => {
  const s = await state();
  if (s?.tab === tab) await finish(s, false);
});
chrome.tabs.onUpdated.addListener(async (tab, change) => {
  if (change.status !== "loading") return;
  const s = await state();
  if (!s || s.tab !== tab) return;
  const page = await chrome.tabs.get(tab).catch(() => null);
  if (page?.url && new URL(page.url).origin === s.origin)
    await finish(s, false);
});
