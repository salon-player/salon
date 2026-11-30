"use strict";
// The player window's page for internet radio. It plays the station through
// Salon's backend, and the bridge captures it for the receiver like YouTube.
(() => {
  const params = new URLSearchParams(location.search);
  const name = params.get("name") || "Salon";
  document.title = name;
  document.getElementById("name").textContent = name;
  const pl = /^pl\b/i.test(params.get("lang") || "");
  const state = document.getElementById("state");
  if (params.get("paused")) {
    state.textContent = pl ? "Pauza" : "Paused";
    return;
  }
  state.textContent = pl ? "Radio na żywo" : "Live radio";
  const sound = document.getElementById("sound");
  sound.src = "/radio/stream?" + new URLSearchParams({ key: params.get("key") || "", url: params.get("url") || "", id: params.get("id") || "" });
  sound.play().catch(() => {});
  if (navigator.mediaSession) navigator.mediaSession.metadata = new MediaMetadata({ title: name, artist: "Salon" });
})();
