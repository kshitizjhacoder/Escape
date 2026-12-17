/**
 * AudioWorklet processor that runs the twin-rotor engine synthesiser on the audio thread.
 * Loaded by CarAudio with `import("../audio/engineWorklet.ts?worker&url")`, which makes Vite
 * bundle this file (and EngineSynth) into one script. The main thread posts control targets
 * (`Partial<SynthControls>`) on the node's port; the synthesiser glides to them.
 */

import { ENGINE_PROCESSOR, EngineSynth, type SynthControls } from "./EngineSynth";

// The AudioWorklet global scope is not in the DOM typings.
declare const sampleRate: number;
declare function registerProcessor(name: string, processor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

class RotaryEngineProcessor extends AudioWorkletProcessor {
  private readonly synth = new EngineSynth(sampleRate, (Math.random() * 4294967295) >>> 0);
  private first = true;

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent<Partial<SynthControls>>) => {
      this.synth.set(event.data);
      if (this.first) {
        this.synth.snap();
        this.first = false;
      }
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const channels = outputs[0];
    const out = channels?.[0];
    if (!channels || !out) return true;
    this.synth.render(out);
    for (let c = 1; c < channels.length; c += 1) channels[c]!.set(out);
    return true;
  }
}

registerProcessor(ENGINE_PROCESSOR, RotaryEngineProcessor);
