(async () => {
  const request = (action) =>
    chrome.runtime.sendMessage({ target: "controller", action });
  const info = await request("info");
  if (!info?.name) return;
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed!important;bottom:16px!important;left:16px!important;z-index:2147483647!important";
  const shadow = host.attachShadow({ mode: "closed" });
  const button = document.createElement("button");
  button.style.cssText =
    "background:#15251d;color:#def5d2;border:1px solid #87a38b;border-radius:8px;font:600 14px/1.4 system-ui;padding:10px 14px;cursor:pointer;box-shadow:0 2px 8px #0005";
  button.textContent = "■  Zatrzymaj i wróć";
  button.title = info.name;
  button.onclick = (e) => {
    if (e.isTrusted) request("stop");
  };
  shadow.append(button);
  document.documentElement.append(host);
  if (info.status && !info.read) {
    setTimeout(async () => {
      const result = await request("info");
      if (result && !result.read) {
        const note = document.createElement("div");
        note.textContent =
          "Amplituner nie pobrał audio. Sprawdź odbiór pliku MP3.";
        note.style.cssText =
          "background:#18251d;color:white;font:14px system-ui;padding:8px";
        shadow.prepend(note);
      }
    }, 12000);
  }
})();
