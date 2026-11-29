importScripts("lame.min.js");
const encoder = new lamejs.Mp3Encoder(2, 44100, 192);
onmessage = ({ data }) => {
  const packet = encoder.encodeBuffer(data[0], data[1]);
  if (packet.length) {
    const out = new Uint8Array(packet);
    postMessage(out, [out.buffer]);
  }
};
