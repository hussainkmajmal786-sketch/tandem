export interface EarOptions { /** This much silence ends a sentence. */ pauseMs: number; giveUpMs: number; maxMs: number }
/** Decides from the loudness when the user has finished talking. */
export class Ear {
  private floor = Infinity;
  private quiet = 0;
  private total = 0;
  private spoke = 0;
  constructor(private o: EarOptions = { pauseMs: 900, giveUpMs: 7000, maxMs: 28_000 }) {}
  hear(rms: number, ms: number): 'listening' | 'done' | 'nothing' {
    this.total += ms;
    this.floor = Math.min(this.floor, Math.max(rms, 0.001));
    if (rms > Math.max(0.01, this.floor * 3)) { this.spoke += ms; this.quiet = 0; } else this.quiet += ms;
    const heard = this.spoke >= 150;
    if (!heard) return this.total >= this.o.giveUpMs ? 'nothing' : 'listening';
    return this.quiet >= this.o.pauseMs || this.total >= this.o.maxMs ? 'done' : 'listening';
  }
}

export interface Listening { /** Null when nothing was said. */ audio: Promise<Float32Array | null>; finish(): void; cancel(): void }

const TICK = 50;
export async function listen(level: (rms: number) => void, o?: EarOptions): Promise<Listening> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const ctx = new AudioContext();
  const meter = ctx.createAnalyser();
  meter.fftSize = 2048;
  ctx.createMediaStreamSource(stream).connect(meter);
  const recorder = new MediaRecorder(stream);
  const parts: Blob[] = [];
  let keep = true;
  recorder.ondataavailable = (e) => parts.push(e.data);
  const ear = new Ear(o);
  const wave = new Float32Array(meter.fftSize);
  const stop = (use: boolean) => { if (recorder.state === 'inactive') return; keep = use; recorder.stop(); };
  let last = performance.now();
  const timer = setInterval(() => {
    meter.getFloatTimeDomainData(wave);
    const rms = Math.sqrt(wave.reduce((n, v) => n + v * v, 0) / wave.length);
    level(rms);
    const now = performance.now();
    const state = ear.hear(rms, now - last);
    last = now;
    if (state !== 'listening') stop(state === 'done');
  }, TICK);
  const audio = new Promise<Float32Array | null>((resolve, reject) => {
    recorder.onstop = async () => {
      clearInterval(timer);
      for (const t of stream.getTracks()) t.stop();
      void ctx.close();
      if (!keep) return resolve(null);
      try { resolve((await new OfflineAudioContext(1, 1, 16_000).decodeAudioData(await new Blob(parts).arrayBuffer())).getChannelData(0)); } catch (e) { reject(e); }
    };
  });
  recorder.start();
  return { audio, finish: () => stop(true), cancel: () => stop(false) };
}
