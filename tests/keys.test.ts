import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const KEY = /nvapi-[\w-]{20,}|sk-[\w-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|AIza[\w-]{30,}|hf_[A-Za-z0-9]{20,}|BEGIN [A-Z ]*PRIVATE KEY/;
it('no file in the project holds a key', () => {
  expect(KEY.test('nvapi-' + 'a'.repeat(30))).toBe(true);
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
  expect(files.length).toBeGreaterThan(20);
  // Only the name is reported, so the key does not end up in a public log.
  expect(files.filter((f) => KEY.test(readFileSync(f, 'utf8')))).toEqual([]);
});
