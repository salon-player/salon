// Runs in YouTube pages. Reports playback to the panel and obeys its controls;
// the worker ignores reports from tabs other than the player window.
(() => {
  let wanted = "play";
  const media = () =>
    document.querySelector("#movie_player video") ||
    document.querySelector("video, audio");
  const videoId = () => new URL(location.href).searchParams.get("v") || "";
  const ad = () => !!document.querySelector("#movie_player.ad-showing");
  const send = (action, data) =>
    chrome.runtime
      .sendMessage({ target: "controller", action, ...data })
      .catch(() => {});
  document.addEventListener(
    "ended",
    (e) => {
      if (e.target instanceof HTMLMediaElement && !ad())
        send("ended", { videoId: videoId() });
    },
    true,
  );
  setInterval(() => {
    const m = media();
    // YouTube pauses long sessions with a "Continue watching?" dialog.
    if (m?.paused && !m.ended && wanted === "play") {
      const confirm = document.querySelector(
        "yt-confirm-dialog-renderer #confirm-button button",
      );
      if (confirm?.offsetParent) confirm.click();
    }
    send("progress", {
      videoId: videoId(),
      time: m ? m.currentTime : 0,
      duration: m && Number.isFinite(m.duration) ? m.duration : 0,
      paused: m ? m.paused : true,
      ad: ad(),
    });
  }, 1000);
  // Next, previous and stop from the system media controls (see session.js).
  window.addEventListener("message", (e) => {
    if (e.source === window && e.data?.salon === "media")
      send("media", { media: String(e.data.action) });
  });
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.target !== "player") return;
    const m = media();
    if (!m) return;
    if (msg.cmd === "pause") {
      wanted = "pause";
      m.pause();
    } else if (msg.cmd === "play") {
      wanted = "play";
      m.play().catch(() => {});
    } else if (msg.cmd === "seek" && Number.isFinite(msg.value))
      m.currentTime = Math.max(0, msg.value);
  });
})();
