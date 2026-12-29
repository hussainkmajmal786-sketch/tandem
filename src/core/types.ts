export interface Rect { x: number; y: number; w: number; h: number }

/** One control on screen, as Windows reports it. Ids stay the same while the control exists. */
export interface ScreenElement {
  id: string;
  role: string;
  name: string;
  value?: string;
  enabled: boolean;
  focused?: boolean;
  password?: boolean;
  /** "on", "off", "selected", "expanded"... */
  state?: string;
  rect: Rect;
}

export interface WindowInfo { id: string; title: string; app: string }

export interface Screen {
  window: WindowInfo | null;
  windows: WindowInfo[];
  elements: ScreenElement[];
  /** True when there were more controls than the helper returns. */
  truncated?: boolean;
}

export interface Picture { base64: string; mediaType: 'image/jpeg' | 'image/png'; width: number; height: number }

export interface Glance { window: string; title: string; pixels: string; element?: ScreenElement | null }
export interface Point { x: number; y: number }
export type Direction = 'up' | 'down' | 'left' | 'right';
export type Target = { id: string } | { x: number; y: number };

/** Everything that touches the computer goes through here. x/y are pixels in the last picture. */
export interface Driver {
  observe(): Promise<Screen>;
  /**
   * A very quick check of the front window, for drivers where a full read is slow: which window it is, a print of
   * its pixels, and with an id that control as it is now.
   */
  glance?(id?: string): Promise<Glance>;
  /** With a region, only that part of the last picture, enlarged. */
  picture(region?: Rect): Promise<Picture>;
  /** The named control under a point in the last picture. */
  elementAt(x: number, y: number): Promise<ScreenElement | null>;
  click(target: Target, opts: { double?: boolean; right?: boolean; holding?: string }): Promise<void>;
  /** Presses the mouse at the first point, moves through the others and lets go at the last. */
  drag(points: Point[], opts: { right?: boolean; holding?: string }): Promise<void>;
  /** Moves the pointer without clicking. dx and dy move it from where it is, as games expect. */
  move(to: Target | { dx: number; dy: number }): Promise<void>;
  /** The whole text of one control. */
  read(id: string): Promise<string>;
  focus(id: string): Promise<void>;
  clear(): Promise<void>;
  type(text: string): Promise<void>;
  press(keys: string, opts?: { holdMs?: number; times?: number }): Promise<void>;
  scroll(direction: Direction, amount: number, at?: { id?: string; x?: number; y?: number; zoom?: boolean }): Promise<void>;
  openApp(name: string): Promise<string>;
  openUrl(url: string): Promise<void>;
  focusWindow(id: string): Promise<void>;
}

export const EFFECTS = ['none', 'sends', 'publishes', 'pays', 'deletes', 'installs', 'other_irreversible'] as const;
export type Effect = (typeof EFFECTS)[number];

export type UserItem =
  | { type: 'text'; text: string }
  | { type: 'tool_result'; id: string; text: string; picture?: Picture; isError?: boolean };

export interface ToolCall { id: string; name: string; input: unknown }

export interface ModelTurn { text: string; calls: ToolCall[]; costUsd: number }

export interface ToolSpec { name: string; description: string; schema: Record<string, unknown> }

/** Holds the conversation. Sending adds to it; nothing already sent is ever edited. */
export interface ModelClient {
  send(items: UserItem[], signal: AbortSignal): Promise<ModelTurn>;
}
