import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export interface VoiceFile { name: string; bytes: number; sha256: string }
/** Whisper base, by OpenAI (MIT licence), in the format of the sherpa-onnx engine. */
export const VOICE_FILES: VoiceFile[] = [
  { name: 'base-encoder.int8.onnx', bytes: 29_120_534, sha256: '0b8fb1304b6109976038efff5ace81720e00386f3ff6b54ee8c75291ca0a1e11' },
  { name: 'base-decoder.int8.onnx', bytes: 130_672_026, sha256: '9759d217388a01b3a4c7c15533201067b48ae819c4daafc8624e64b9409dc02d' },
  { name: 'base-tokens.txt', bytes: 816_730, sha256: 'b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126' },
];
export const VOICE_URL = 'https://huggingface.co/csukuangfj/sherpa-onnx-whisper-base/resolve/main';
export const SAMPLE_RATE = 16_000;
const MAX_SECONDS = 30;

/** Turns speech into text on this computer. Recordings are never saved or sent anywhere. */
export class Voice {
  private engine: { language: string; recognizer: Promise<any> } | null = null;
  private downloading: Promise<void> | null = null;
  constructor(private dir: string, private files = VOICE_FILES, private url = VOICE_URL) {}

  ready(): boolean { return this.files.every((f) => { const p = join(this.dir, f.name); return existsSync(p) && statSync(p).size === f.bytes; }); }

  download(progress: (part: number) => void): Promise<void> {
    return (this.downloading ??= this.fetchAll(progress).finally(() => { this.downloading = null; }));
  }
  private async fetchAll(progress: (part: number) => void) {
    mkdirSync(this.dir, { recursive: true });
    const total = this.files.reduce((n, f) => n + f.bytes, 0);
    let done = 0;
    for (const f of this.files) {
      const part = join(this.dir, `${f.name}.part`);
      try {
        const r = await fetch(`${this.url}/${f.name}`);
        if (!r.ok || !r.body) throw new Error(`the server answered ${r.status}`);
        const hash = createHash('sha256');
        const count = new Transform({ transform(chunk, _e, next) { hash.update(chunk); done += chunk.length; progress(Math.min(1, done / total)); next(null, chunk); } });
        await pipeline(Readable.fromWeb(r.body as any), count, createWriteStream(part));
        if (hash.digest('hex') !== f.sha256) throw new Error('the file arrived damaged');
        renameSync(part, join(this.dir, f.name));
      } catch (e) {
        rmSync(part, { force: true });
        throw new Error(`The voice download did not work: ${(e as Error).message}. Check your connection and try again.`);
      }
    }
  }

  /** Loads the engine ahead of time, so the first sentence is as quick as the rest. */
  async warm(language: string): Promise<void> {
    if (this.engine?.language !== language) {
      const at = (n: string) => join(this.dir, n);
      const engine = await import('sherpa-onnx-node');
      const { OfflineRecognizer } = engine.default ?? engine;
      const recognizer = OfflineRecognizer.createAsync({ modelConfig: {
        whisper: { encoder: at('base-encoder.int8.onnx'), decoder: at('base-decoder.int8.onnx'), language, task: 'transcribe' },
        tokens: at('base-tokens.txt'), numThreads: 4, provider: 'cpu',
      } });
      this.engine = { language, recognizer };
      recognizer.catch(() => { this.engine = null; });
    }
    await this.engine.recognizer;
  }

  /** @param language a two-letter code, or '' to detect it. */
  async transcribe(samples: Float32Array, language: string): Promise<string> {
    if (samples.length > SAMPLE_RATE * MAX_SECONDS) samples = samples.subarray(0, SAMPLE_RATE * MAX_SECONDS);
    await this.warm(language);
    const recognizer = await this.engine!.recognizer;
    const stream = recognizer.createStream();
    stream.acceptWaveform({ samples, sampleRate: SAMPLE_RATE });
    const result = (await recognizer.decodeAsync(stream)) ?? recognizer.getResult(stream);
    return tidy(result.text);
  }
}

/** Drops what the engine writes for noise, such as "[Music]". */
export function tidy(text: string): string {
  const t = text.replace(/\[[^\]]*\]|\([^)]*\)|♪/g, ' ').replace(/\s+/g, ' ').trim();
  return /[\p{L}\p{N}]/u.test(t) ? t : '';
}

/** What the speech engine tends to write for breathing, music and silence. */
export const isNoise = (t: string) => /^(thank you|thanks( for watching)?|you|bye|okay|oh|uh|um|hmm+|so)[.!, ]*$/i.test(t);
/** Said on its own, this ends the task at once. */
export const isStop = (t: string) => /^((please |tandem,? )?(stop|cancel|abort|halt|stop it|never ?mind)( please| now| tandem)?|(stop[,. ]*)+)[.!]*$/i.test(t.trim());
export const isYes = (t: string) => /^(yes|yeah|yep|ok|okay|sure|allow( it)?|approve|go ahead|do it|send it)([.!, ]+(please|yes|do it|go ahead|allow))*[.!]*$/i.test(t.trim());
