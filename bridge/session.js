// Runs inside the YouTube page itself (the page's own world), before YouTube's
// scripts. The system media controls (MPRIS on Linux, the Windows media
// overlay, keyboard media keys) call the page's media session: play and pause
// stay with YouTube, while next, previous and stop go to Salon's queue instead
// of YouTube's own suggestions. player.js passes them on to the panel.
(() => {
  const session = navigator.mediaSession;
  if (!session) return;
  const ours = new Set(["nexttrack", "previoustrack", "stop"]);
  const set = session.setActionHandler.bind(session);
  Object.defineProperty(session, "setActionHandler", {
    value: (action, handler) => {
      if (!ours.has(action)) set(action, handler);
    },
  });
  for (const action of ours)
    set(action, () => window.postMessage({ salon: "media", action }, location.origin));
})();
