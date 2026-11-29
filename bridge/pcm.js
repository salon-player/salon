// Resampling to 44.1 kHz is performed by the AudioContext.
class StereoBlocks extends AudioWorkletProcessor {
  constructor() {
    super();
    this.offset = 0;
    this.left = new Int16Array(4608);
    this.right = new Int16Array(4608);
  }
  process(inputs) {
    const channels = inputs[0];
    if (!channels.length) return true;
    const left = channels[0],
      right = channels[1] || left;
    for (let i = 0; i < left.length; i++) {
      this.left[this.offset] = Math.max(
        -32768,
        Math.min(32767, left[i] * 32768),
      );
      this.right[this.offset] = Math.max(
        -32768,
        Math.min(32767, right[i] * 32768),
      );
      if (++this.offset === this.left.length) {
        this.port.postMessage(
          [this.left, this.right],
          [this.left.buffer, this.right.buffer],
        );
        this.left = new Int16Array(4608);
        this.right = new Int16Array(4608);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("stereo-blocks", StereoBlocks);
