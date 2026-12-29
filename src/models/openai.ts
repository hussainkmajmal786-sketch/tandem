import { setTimeout as sleep } from 'node:timers/promises';
import { costOf, type Price } from '../core/cost';
import type { ModelClient, ModelTurn, ToolSpec, UserItem } from '../core/types';

export interface OpenAIOptions { baseURL: string; apiKey: string; model: string; price: Price; system: string; tools: ToolSpec[]; retryMs?: number;
  /** Gives up on an answer that takes longer. */
  waitMs?: number;
  /** More fields for the request, such as a server's own switch for thinking. */
  extra?: object;
  /** For servers that accept few pictures per request, small answers by default, and only the standard message fields. */
  strict?: boolean;
}
type Message = { role: string; content?: unknown; [k: string]: unknown };
const hasPicture = (m: Message) => Array.isArray(m.content);
const NO_PICTURE = 'There was a picture here. It is no longer shown.';
const BLIND = 'This model cannot see pictures. Work with the listed controls and their text only, and do not click by x and y.';

/** Any server that speaks the OpenAI chat completions format: OpenAI, OpenRouter, NVIDIA, Ollama, LM Studio. */
export class OpenAICompatibleModel implements ModelClient {
  private history: Message[];
  private blind = false;
  constructor(private o: OpenAIOptions) { this.history = [{ role: 'system', content: o.system }]; }

  async send(items: UserItem[], signal: AbortSignal): Promise<ModelTurn> {
    const added: Message[] = [];
    const pictures: object[] = [];
    for (const i of items) {
      if (i.type === 'text') { added.push({ role: 'user', content: i.text }); continue; }
      added.push({ role: 'tool', tool_call_id: i.id, content: i.isError ? `Error: ${i.text}` : i.text });
      // This format has no pictures in tool results, so they follow as a user message.
      if (i.picture) pictures.push({ type: 'image_url', image_url: { url: `data:${i.picture.mediaType};base64,${i.picture.base64}` } });
    }
    if (pictures.length) added.push({ role: 'user', content: [{ type: 'text', text: 'The picture from look:' }, ...pictures] });
    let messages = [...this.history, ...added];
    if (this.o.strict && pictures.length) messages = messages.map((m, i) => (hasPicture(m) && i < messages.length - 1 ? { role: 'user', content: NO_PICTURE } : m));
    if (this.blind) messages = withoutPictures(messages);

    const ask = () => this.request({
      model: this.o.model, messages, ...(this.o.strict ? { max_tokens: 8192 } : {}), ...this.o.extra,
      tools: this.o.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })),
    }, signal);
    let body: any;
    try { body = await ask(); } catch (e) {
      // Tandem can still work from the names of the controls.
      if (!(e instanceof Refused) || !messages.some(hasPicture)) throw e;
      // A server error may be only the picture service, so later pictures get another chance.
      if (e.status < 500) {
        if (!/image|picture|vision|multi-?modal|content.*(string|str)\b/i.test(e.message)) throw e;
        this.blind = true;
      }
      messages = withoutPictures(messages);
      body = await ask();
    }

    const choice = body.choices?.[0];
    if (!choice?.message) throw new Error(body.error?.message ?? 'The AI server sent an empty answer.');
    const u = body.usage ?? {};
    const cached = u.prompt_tokens_details?.cached_tokens ?? 0;
    const costUsd = typeof u.cost === 'number' ? u.cost : costOf(this.o.price, { input: (u.prompt_tokens ?? 0) - cached, cacheRead: cached, output: u.completion_tokens ?? 0 });
    if (choice.finish_reason === 'length') throw new Error('The AI model ran out of room for its answer. Try again.');
    const said = choice.message;
    this.history = [...messages, this.o.strict ? { role: 'assistant', content: said.content ?? '', ...(said.tool_calls?.length ? { tool_calls: said.tool_calls } : {}) } : said];
    const calls = (choice.message.tool_calls ?? []).map((c: any) => {
      let input: unknown = null;
      try { input = JSON.parse(c.function.arguments || '{}'); } catch { /* reported to the model as invalid input */ }
      return { id: c.id, name: c.function.name, input };
    });
    return { text: choice.message.content ?? '', calls, costUsd };
  }

  private async request(payload: object, signal: AbortSignal): Promise<any> {
    const url = `${this.o.baseURL.replace(/\/+$/, '')}/chat/completions`;
    const waitMs = this.o.waitMs ?? 180_000;
    for (let attempt = 0; ; attempt++) {
      let r: Response;
      try {
        r = await fetch(url, {
          method: 'POST', signal: AbortSignal.any([signal, AbortSignal.timeout(waitMs)]), body: JSON.stringify(payload),
          headers: { 'content-type': 'application/json', ...(this.o.apiKey ? { authorization: `Bearer ${this.o.apiKey}` } : {}) },
        });
      } catch (e) {
        if (signal.aborted) throw e;
        if ((e as Error).name === 'TimeoutError') throw new Error(`"${this.o.model}" did not answer within ${Math.round(waitMs / 1000)} seconds. The service may be busy. Try again, or choose another model in Settings.`);
        throw new Error(`Could not reach ${new URL(url).host}. Check the address and your connection.`);
      }
      if (r.ok) return r.json(); // The time limit covers reading the answer too.
      if ((r.status === 429 && attempt < 6) || (r.status >= 500 && attempt < 3)) {
        const asked = Number(r.headers.get('retry-after')) * 1000;
        await sleep(asked > 0 && asked <= 60_000 ? asked : (this.o.retryMs ?? 1000) * 2 ** attempt, undefined, { signal });
        continue;
      }
      if (r.status === 429) throw new Error('The AI service is busy or your request limit is reached. Wait a minute, then try again.');
      if (r.status === 401) throw new Error('Your API key was not accepted. Check it in Settings.');
      const text = await r.text();
      let message = text;
      try { const j = JSON.parse(text); message = String(j.error?.message ?? (typeof j.detail === 'string' ? j.detail : j.message) ?? text); } catch { /* plain text */ }
      if (r.status === 404) throw new Error(`The AI service did not find the model "${this.o.model}", or your key cannot use it. Choose another model in Settings.`);
      throw new Refused(r.status, `The AI server returned ${r.status}: ${message.slice(0, 300)}`);
    }
  }
}

/** The server understood the request and said no. */
class Refused extends Error { constructor(readonly status: number, message: string) { super(message); } }
const withoutPictures = (messages: Message[]) => messages.map((m) => (hasPicture(m) ? { role: 'user', content: BLIND } : m));
