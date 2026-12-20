import seDonUrl from '../../../soundeffect/se_don.wav?url';
import seKaUrl from '../../../soundeffect/se_ka.wav?url';

export type TaikoHitSound = 'don' | 'ka' | 'bigDon' | 'bigKa';

export class TaikoSoundEngine {
  private ctx: AudioContext | null = null;
  private donBuffer: AudioBuffer | null = null;
  private kaBuffer: AudioBuffer | null = null;
  private loadPromise: Promise<void> | null = null;
  private masterGain: GainNode | null = null;
  private volume = 0.8;
  private muted = false;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.volume;
      this.masterGain.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  public async preload(): Promise<void> {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    if (this.donBuffer && this.kaBuffer) return;
    if (!this.loadPromise) {
      this.loadPromise = (async () => {
        const [donRes, kaRes] = await Promise.all([fetch(seDonUrl), fetch(seKaUrl)]);
        const [donAb, kaAb] = await Promise.all([donRes.arrayBuffer(), kaRes.arrayBuffer()]);
        const [donBuf, kaBuf] = await Promise.all([
          ctx.decodeAudioData(donAb),
          ctx.decodeAudioData(kaAb),
        ]);
        this.donBuffer = donBuf;
        this.kaBuffer = kaBuf;
      })();
    }
    await this.loadPromise;
  }

  public setVolume(volume: number): void {
    this.volume = Math.min(1, Math.max(0, volume));
    if (this.masterGain && !this.muted) {
      this.masterGain.gain.value = this.volume;
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain) {
      this.masterGain.gain.value = muted ? 0 : this.volume;
    }
  }

  public play(sound: TaikoHitSound, delaySec = 0): void {
    if (this.muted || !this.ctx || !this.masterGain) return;
    const isKa = sound === 'ka' || sound === 'bigKa';
    const isBig = sound === 'bigDon' || sound === 'bigKa';
    const buffer = isKa ? this.kaBuffer : this.donBuffer;
    if (!buffer) return;

    const source = this.ctx.createBufferSource();
    source.buffer = buffer;

    const noteGain = this.ctx.createGain();
    noteGain.gain.value = isBig ? 1.3 : 1.0;

    source.connect(noteGain);
    noteGain.connect(this.masterGain);

    const startTime = this.ctx.currentTime + Math.max(0, delaySec);
    source.start(startTime);
  }

  public dispose(): void {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
      this.masterGain = null;
      this.donBuffer = null;
      this.kaBuffer = null;
      this.loadPromise = null;
    }
  }
}
