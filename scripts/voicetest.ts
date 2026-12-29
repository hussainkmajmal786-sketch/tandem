// Proves voice works on Windows: downloads the speech files, lets Windows say some tasks aloud into files, and checks the words.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Voice } from '../src/app/voice';

if (process.platform !== 'win32') { console.error('The voice test needs Windows.'); process.exit(1); }
const dir = mkdtempSync(join(tmpdir(), 'tandem-voice-'));
const voice = new Voice(dir);
let t = Date.now();
await voice.download(() => {});
console.log(`PASS  downloads the speech files  (${((Date.now() - t) / 1000).toFixed(1)} s)`);
const lines = ['Open Notepad and write a shopping list with milk, eggs and bread.', 'Search Google for the weather in London.', 'Email Priya that I will be ten minutes late.', 'Open the calculator.'];
const plain = (s: string) => s.toLowerCase().replace(/\b10\b/g, 'ten').replace(/[^a-z ]/g, '').split(/\s+/).filter(Boolean);
let failed = 0;
for (const [i, line] of lines.entries()) {
  const wav = join(dir, `${i}.wav`);
  execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, 'Sixteen', 'Mono'); $s.SetOutputToWaveFile('${wav}', $f); $s.Speak('${line}'); $s.Dispose()`]);
  const pcm = readFileSync(wav).subarray(44);
  const samples = Float32Array.from({ length: pcm.length >> 1 }, (_, k) => pcm.readInt16LE(k * 2) / 32768);
  t = Date.now();
  const text = await voice.transcribe(samples, 'en');
  const heard = new Set(plain(text));
  const missed = plain(line).filter((w) => !heard.has(w));
  // One misheard word is allowed: names are hard.
  const ok = missed.length <= 1;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  "${text}"  (${Date.now() - t} ms${missed.length ? `, missed: ${missed}` : ''})`);
}
process.exit(failed ? 1 : 0);
