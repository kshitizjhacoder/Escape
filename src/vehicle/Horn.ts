import { GameConfig } from "../core/GameConfig";

/**
 * The car horn, made with the browser's Web Audio: two buzzy notes a major third apart through
 * a soft filter, like a real twin-tone horn. It sounds while held and fades out in a few
 * milliseconds when let go, so there is no click.
 *
 * Browsers only allow sound after the player has clicked or pressed a key on the page.
 * The game starts with a click or Enter, so that is always true by the time the horn is used.
 */
export class Horn {
  private context: AudioContext | null = null;
  private gain: GainNode | null = null;
  private sounding = false;

  /** True while the horn is sounding. */
  get isOn(): boolean {
    return this.sounding;
  }

  set(on: boolean): void {
    if (on === this.sounding) return;
    this.sounding = on;
    const gain = on ? this.ensureAudio() : this.gain;
    if (!gain || !this.context) return;
    const now = this.context.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(on ? GameConfig.horn.volume : 0, now + (on ? 0.015 : 0.06));
    if (on && this.context.state === "suspended") void this.context.resume();
  }

  /** Build the sound graph the first time the horn is pressed. Returns null where there is no audio. */
  private ensureAudio(): GainNode | null {
    if (this.gain) return this.gain;
    const AudioCtor = typeof window !== "undefined" ? window.AudioContext : undefined;
    if (!AudioCtor) return null;
    const context = new AudioCtor();
    const gain = context.createGain();
    gain.gain.value = 0;
    const filter = context.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 2200;
    filter.Q.value = 0.7;
    for (const note of GameConfig.horn.notes) {
      const osc = context.createOscillator();
      osc.type = "square";
      osc.frequency.value = note;
      osc.connect(filter);
      osc.start();
    }
    filter.connect(gain);
    gain.connect(context.destination);
    this.context = context;
    this.gain = gain;
    return gain;
  }
}
