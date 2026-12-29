import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { PRICES } from '../src/core/cost';
import { SYSTEM, TOOLS } from '../src/core/tools';
import { AnthropicModel } from '../src/models/anthropic';
import { OpenAICompatibleModel } from '../src/models/openai';

let server: Server;
afterEach(() => server?.close());
const signal = new AbortController().signal;
async function serve(answers: { status?: number; body: any }[]) {
  const seen: { url: string; headers: any; body: any }[] = [];
  server = createServer((q, s) => {
    let raw = '';
    q.on('data', (d) => (raw += d)).on('end', () => {
      seen.push({ url: q.url!, headers: q.headers, body: JSON.parse(raw) });
      const a = answers[Math.min(seen.length, answers.length) - 1]!;
      s.writeHead(a.status ?? 200, { 'content-type': 'application/json' }).end(JSON.stringify(a.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
const picture = { base64: 'AAAA', mediaType: 'image/jpeg' as const, width: 1, height: 1 };

const claude = (content: any[], stop_reason = 'tool_use') => ({ body: { id: 'm', type: 'message', role: 'assistant', model: 'x', content, stop_reason, usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 10_000, cache_creation_input_tokens: 0 } } });
const thinking = { type: 'thinking', thinking: '', signature: 'sig' };
const use = { type: 'tool_use', id: 't1', name: 'look', input: {} };
const makeClaude = (baseURL: string) => new AnthropicModel({ apiKey: 'k', model: 'claude-opus-5-6', price: PRICES['claude-opus-5-6']!, system: SYSTEM, tools: TOOLS, baseURL });

it('Claude: keeps history append-only, returns thinking untouched, sends pictures, counts cost', async () => {
  const { seen, url } = await serve([claude([thinking, use]), claude([{ type: 'text', text: 'hi' }], 'end_turn')]);
  const m = makeClaude(url);
  const a = await m.send([{ type: 'text', text: 'go' }], signal);
  expect(a.calls).toEqual([{ id: 't1', name: 'look', input: {} }]);
  expect(a.costUsd).toBeCloseTo((1000 * 4 + 100 * 20 + 10_000 * 0.2) / 1e6);
  const b = await m.send([{ type: 'tool_result', id: 't1', text: 'pic', picture }], signal);
  expect(b).toMatchObject({ text: 'hi', calls: [] });
  const [first, second] = seen.map((s) => s.body);
  expect(second.messages.slice(0, 1)).toEqual(first.messages);
  expect(second.messages[1].content).toEqual([thinking, use]);
  expect(second.messages[2].content[0].content[1].source.data).toBe('AAAA');
  expect(second.system).toBe(first.system);
  expect(first).toMatchObject({ model: 'claude-opus-5-6', thinking: { type: 'adaptive' }, output_config: { effort: 'medium' } });
});
it('Claude: runs nothing after a refusal or a cut-off answer', async () => {
  for (const stop of ['refusal', 'max_tokens']) {
    const { url } = await serve([claude([use], stop)]);
    await expect(makeClaude(url).send([{ type: 'text', text: 'go' }], signal)).rejects.toThrow(/declined|stopped early/);
    server.close();
  }
});
it('Claude: explains a bad key', async () => {
  const { url } = await serve([{ status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'no' } } }]);
  await expect(makeClaude(url).send([{ type: 'text', text: 'go' }], signal)).rejects.toThrow('key was not accepted');
});

const gpt = (message: any, usage: any = { prompt_tokens: 1000, completion_tokens: 100 }) => ({ body: { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: null, ...message } }], usage } });
const makeOpenAI = (baseURL: string) => new OpenAICompatibleModel({ baseURL, apiKey: 'k', model: 'any', price: { input: 1, output: 2, cacheRead: 1, cacheWrite: 1 }, system: 's', tools: TOOLS, retryMs: 1 });
it('OpenAI format: retries when busy, sends pictures as a user message, uses the reported cost', async () => {
  const call = { id: 'c1', type: 'function', function: { name: 'look', arguments: '{}' } };
  const { seen, url } = await serve([{ status: 503, body: {} }, gpt({ tool_calls: [call] }), gpt({ content: 'ok' }, { cost: 0.5 })]);
  const m = makeOpenAI(`${url}/v1/`);
  const a = await m.send([{ type: 'text', text: 'go' }], signal);
  expect(a).toMatchObject({ calls: [{ id: 'c1', name: 'look', input: {} }] });
  expect(a.costUsd).toBeCloseTo(0.0012);
  expect((await m.send([{ type: 'tool_result', id: 'c1', text: 'pic', picture }], signal)).costUsd).toBe(0.5);
  expect(seen[1]!.url).toBe('/v1/chat/completions');
  expect(seen[2]!.body.messages.map((x: any) => x.role)).toEqual(['system', 'user', 'assistant', 'tool', 'user']);
});
it('OpenAI format: broken tool input reaches the agent as invalid, not as a crash', async () => {
  const { url } = await serve([gpt({ tool_calls: [{ id: 'c', function: { name: 'click', arguments: '{"id":' } }] })]);
  expect((await makeOpenAI(url).send([{ type: 'text', text: 'go' }], signal)).calls[0]!.input).toBeNull();
});
it('OpenAI format: goes on without pictures when the model cannot see', async () => {
  const { seen, url } = await serve([{ status: 400, body: { detail: 'This model does not support image input' } }, gpt({ content: 'ok' }), gpt({ content: 'ok' })]);
  const m = makeOpenAI(url);
  await m.send([{ type: 'tool_result', id: 'c1', text: 'pic', picture }], signal);
  await m.send([{ type: 'tool_result', id: 'c2', text: 'pic', picture }], signal);
  expect(seen).toHaveLength(3);
  for (const s of seen.slice(1)) expect(JSON.stringify(s.body)).not.toContain('image_url');
  expect(JSON.stringify(seen[1]!.body)).toContain('cannot see pictures');
});
it('strict servers get one picture, standard fields only, and room for the answer', async () => {
  const call = { id: 'c1', type: 'function', function: { name: 'look', arguments: '{}' } };
  const { seen, url } = await serve([gpt({ tool_calls: [call], content: null, reasoning_content: 'hm' }), gpt({ content: 'ok' })]);
  const m = new OpenAICompatibleModel({ baseURL: url, apiKey: 'k', model: 'any', price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, system: 's', tools: TOOLS, strict: true });
  await m.send([{ type: 'text', text: 'go' }], signal);
  await m.send([{ type: 'tool_result', id: 'c1', text: 'a', picture }], signal);
  await m.send([{ type: 'tool_result', id: 'c1', text: 'b', picture }], signal);
  expect(seen[1]!.body.messages[2]).toEqual({ role: 'assistant', content: '', tool_calls: [call] });
  expect(JSON.stringify(seen[2]!.body).match(/image_url"/g)).toHaveLength(2); // the type and the field of one picture
  expect(JSON.stringify(seen[2]!.body.messages.at(-1))).toContain('image_url');
  expect(seen[2]!.body.max_tokens).toBe(8192);
});
it('explains a missing model and a request limit in plain words', async () => {
  const a = await serve([{ status: 404, body: { detail: 'Not found for account' } }]);
  await expect(makeOpenAI(a.url).send([{ type: 'text', text: 'x' }], signal)).rejects.toThrow('Choose another model');
  server.close();
  const b = await serve([{ status: 429, body: {} }]);
  await expect(makeOpenAI(b.url).send([{ type: 'text', text: 'x' }], signal)).rejects.toThrow('request limit');
  expect(b.seen).toHaveLength(7);
});
it('every tool has an object schema', () => {
  for (const t of TOOLS) expect(t.schema).toMatchObject({ type: 'object', additionalProperties: false });
});

it('gives up on a silent server, and tries pictures again after a server error', async () => {
  server = createServer(() => { /* never answers */ });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const slow = new OpenAICompatibleModel({ baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, apiKey: 'k', model: 'any', price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, system: 's', tools: TOOLS, waitMs: 40 });
  await expect(slow.send([{ type: 'text', text: 'x' }], signal)).rejects.toThrow('did not answer');
  server.closeAllConnections(); server.close();
  const down = { status: 503, body: { error: { message: 'content safety screening is temporarily unavailable' } } };
  const { seen, url } = await serve([down, down, down, down, gpt({ content: 'ok' }), gpt({ content: 'ok' })]);
  const m = makeOpenAI(url);
  await m.send([{ type: 'tool_result', id: 'c1', text: 'pic', picture }], signal);
  expect(JSON.stringify(seen[4]!.body)).not.toContain('image_url');
  await m.send([{ type: 'tool_result', id: 'c2', text: 'pic', picture }], signal);
  expect(JSON.stringify(seen[5]!.body)).toContain('image_url');
});
