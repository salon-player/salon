const TEXT = {
  pl: { encoder: "Błąd kodera MP3.", ended: "Odtwarzanie zakończone.", slow: "Połączenie z odtwarzaczem jest zbyt wolne.", over: "Sesja zakończona." },
  en: { encoder: "MP3 encoder error.", ended: "Playback ended.", slow: "The connection to the player is too slow.", over: "The session has ended." },
};
async function record(streamId, s) {
  const say = (key) => (TEXT[s.lang] || TEXT.en)[key];
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId },
    },
    video: false,
  });
  const context = new AudioContext({ sampleRate: 44100 });
  await context.resume();
  await context.audioWorklet.addModule("pcm.js");
  const encoder = new Worker("encoder.js");
  const input = context.createMediaStreamSource(stream),
    node = new AudioWorkletNode(context, "stereo-blocks");
  input.connect(node);
  node.connect(context.destination);
  node.port.onmessage = ({ data }) =>
    encoder.postMessage(
      data,
      data.map((a) => a.buffer),
    );
  let ended = false,
    sending = false;
  const chunks = [];
  const fail = (error) => {
    if (ended) return;
    ended = true;
    chrome.runtime.sendMessage({
      target: "controller",
      action: "error",
      error,
    });
  };
  encoder.onerror = () => fail(say("encoder"));
  stream.getAudioTracks()[0].onended = () => fail(say("ended"));
  encoder.onmessage = async ({ data }) => {
    if (ended) return;
    chunks.push(data);
    if (chunks.length > 60) {
      fail(say("slow"));
      return;
    }
    if (sending) return;
    sending = true;
    try {
      while (chunks.length && !ended) {
        const response = await fetch(s.origin + "/audio/" + s.id, {
          method: "POST",
          headers: { "X-Player-Key": s.key },
          body: new Blob(chunks.splice(0)),
        });
        if (!response.ok) throw Error(await response.text());
      }
    } catch (e) {
      fail(e.message);
    } finally {
      sending = false;
    }
  };
  setInterval(async () => {
    try {
      const response = await fetch(s.origin + "/status/" + s.id, {
        method: "POST",
        headers: { "X-Player-Key": s.key },
      });
      if (!response.ok) throw Error(say("over"));
      const result = await response.json();
      if (result.failed) fail(result.status);
    } catch (e) {
      fail(e.message);
    }
  }, 2000);
}
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.target !== "audio" || sender.id !== chrome.runtime.id) return;
  record(msg.streamId, msg.session).then(
    () => reply({ ok: true }),
    (e) => reply({ error: e.message }),
  );
  return true;
});
