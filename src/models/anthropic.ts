import Anthropic from '@anthropic-ai/sdk';
import { costOf, type Price } from '../core/cost';
import type { ModelClient, ModelTurn, ToolCall, ToolSpec, UserItem } from '../core/types';

export interface AnthropicOptions {
  apiKey: string;
  model: string;
  price: Price;
  system: string;
  tools: ToolSpec[];
  effort?: 'low' | 'medium' | 'high';
  baseURL?: string;
}

export class AnthropicModel implements ModelClient {
  private client: Anthropic;
  private history: Anthropic.MessageParam[] = [];

  constructor(private o: AnthropicOptions) {
    this.client = new Anthropic({ apiKey: o.apiKey, baseURL: o.baseURL });
  }

  async send(items: UserItem[], signal: AbortSignal): Promise<ModelTurn> {
    const content = items.map((i): Anthropic.ContentBlockParam => i.type === 'text'
      ? { type: 'text', text: i.text }
      : {
          type: 'tool_result', tool_use_id: i.id, is_error: i.isError,
          content: [
            { type: 'text', text: i.text },
            ...(i.picture ? [{ type: 'image' as const, source: { type: 'base64' as const, media_type: i.picture.mediaType, data: i.picture.base64 } }] : []),
          ],
        });
    const messages: Anthropic.MessageParam[] = [...this.history, { role: 'user', content }];
    let r: Anthropic.Message;
    try {
      r = await this.client.messages.create({
        model: this.o.model.replace(/:fast$/, ''),
        ...(this.o.model.endsWith(':fast') ? { speed: 'fast' as const } : {}),
        max_tokens: 16000,
        thinking: { type: 'adaptive' },
        output_config: { effort: this.o.effort ?? 'medium' },
        cache_control: { type: 'ephemeral' },
        system: this.o.system,
        tools: this.o.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema as Anthropic.Tool.InputSchema })),
        messages,
      }, { signal });
    } catch (e) {
      throw new Error(explain(e));
    }
    const costUsd = costOf(this.o.price, {
      input: r.usage.input_tokens, output: r.usage.output_tokens,
      cacheRead: r.usage.cache_read_input_tokens ?? 0, cacheWrite: r.usage.cache_creation_input_tokens ?? 0,
    });
    const text = r.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('\n').trim();
    if (r.stop_reason === 'refusal') throw new Error('The AI model declined this task.');
    if (r.stop_reason !== 'tool_use' && r.stop_reason !== 'end_turn') throw new Error(`The AI model stopped early (${r.stop_reason}). Try again.`);
    // Thinking blocks go back exactly as they came.
    this.history = [...messages, { role: 'assistant', content: r.content }];
    const calls: ToolCall[] = r.stop_reason === 'tool_use'
      ? r.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input }))
      : [];
    return { text, calls, costUsd };
  }
}

function explain(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return 'Your Anthropic API key was not accepted. Check it in Settings.';
  if (e instanceof Anthropic.PermissionDeniedError) return 'Your Anthropic account cannot use this model.';
  if (e instanceof Anthropic.NotFoundError) return 'That model was not found. Check the name in Settings.';
  if (e instanceof Anthropic.RateLimitError) return 'Anthropic is limiting requests right now. Wait a minute and try again.';
  if (e instanceof Anthropic.APIConnectionError) return 'Could not reach Anthropic. Check your internet connection.';
  if (e instanceof Anthropic.APIError) return `Anthropic returned an error: ${e.message}`;
  return (e as Error).message;
}
