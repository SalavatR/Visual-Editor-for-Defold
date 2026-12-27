import type { SoundInfo } from '../core/properties';
import { h } from './dom';

/** Plays the sound of a component, as loud and as fast as the game would. */
export class Listener {
  private now?: { path: string; stop(): void; set(s: SoundInfo): void };
  private ticket = 0;
  private views: { path: string; show(): void }[] = [];

  constructor(private bytes: (path: string) => Promise<Uint8Array | null>, private failed: (message: string) => void) {}

  /** Goes on with what plays while its values change, and ends it when it is no longer on show. */
  follow(sounds: SoundInfo[]) {
    this.views = [];
    const same = sounds.find(s => s.path === this.now?.path);
    if (same) this.now!.set(same);
    else this.stop();
  }
  stop() {
    this.ticket++;
    this.now?.stop();
    this.now = undefined;
    this.show();
  }
  private show() {
    this.views.forEach(v => v.show());
  }

  button(s: SoundInfo): HTMLElement {
    const b = h('button', { onclick: () => (this.now?.path === s.path ? this.stop() : void this.play(s)) });
    const show = () => {
      const on = this.now?.path === s.path;
      b.textContent = on ? '■ Stop' : '▶ Listen';
      b.title = on ? 'Stop the sound' : `Play ${s.path} with the gain, pan and speed set here`;
    };
    this.views.push({ path: s.path, show });
    show();
    return b;
  }

  private async play(s: SoundInfo) {
    this.stop();
    const ticket = this.ticket;
    let context: AudioContext | undefined;
    try {
      const data = await this.bytes(s.path);
      if (ticket !== this.ticket) return;
      if (!data) throw new Error(`File not found: ${s.path}`);
      const audio = (context = new AudioContext());
      const buffer = await audio.decodeAudioData(data.slice().buffer).catch(() => {
        throw new Error(`${s.path} cannot be played here`);
      });
      if (ticket !== this.ticket) return void audio.close();
      const [source, gain, pan] = [audio.createBufferSource(), audio.createGain(), audio.createStereoPanner()];
      source.buffer = buffer;
      source.connect(gain).connect(pan).connect(audio.destination);
      const set = (v: SoundInfo) => {
        source.loop = v.loop;
        source.playbackRate.value = Math.max(0.01, v.speed);
        gain.gain.value = Math.max(0, v.gain);
        pan.pan.value = Math.max(-1, Math.min(1, v.pan));
      };
      set(s);
      const mine = { path: s.path, set, stop: () => {
        source.onended = null;
        // Without a sound nothing should keep the audio device busy.
        void audio.close();
      } };
      source.onended = () => this.now === mine && this.stop();
      source.start();
      this.now = mine;
      this.show();
    } catch (e) {
      void context?.close();
      this.failed((e as Error).message);
    }
  }
}
