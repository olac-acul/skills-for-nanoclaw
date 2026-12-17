/**
 * "Cerco sul Web..." in the voice app when the model searches without saying so first.
 *
 * The voice instructions ask the model to call voice_working once before a web search, so that the app speaks a short
 * line and shows that the agent is working while the page loads. Some models skip it (a small model, or one with
 * reasoning off, in a fresh session with no earlier example to imitate), and the person then waits in silence. This
 * watches the OpenCode events of the turn (the same seam as the compaction announcement, see
 * scripts/voice-core-seams.mjs): when a web tool starts while answering a request from the voice app, and the model
 * has not called voice_working for that request, it writes the same working line voice_working would have written.
 *
 * Once per request. A voice_working call seen first means the model spoke for itself: nothing is added. If both lines
 * are written anyway (voice_working and the web tool in one step, in that order of events), the voice channel drops
 * an identical line repeated within the same reply. It never throws into the caller.
 */
import { writeMessageOut, type WriteMessageOut } from './db/messages-out.js';
import { getCurrentReplyRoute, type ReplyRoute } from './db/session-state.js';

export const WEB_SEARCH_LINE = 'Cerco sul Web...';
/** OpenCode's own web tools. */
const WEB_TOOLS = new Set(['webfetch', 'websearch']);

interface ToolEvent {
  type: string;
  properties?: Record<string, unknown>;
}

/** The tool an event shows being called (any state), or null when it is not a tool call. */
export function toolCalled(event: ToolEvent | undefined): string | null {
  if (!event || event.type !== 'message.part.updated') return null;
  const part = (event.properties ?? {}).part as { type?: unknown; tool?: unknown } | undefined;
  return part?.type === 'tool' && typeof part.tool === 'string' ? part.tool : null;
}

/** voice_working as OpenCode names it: the MCP server's name, an underscore, the tool's name. */
const isVoiceWorking = (tool: string): boolean => tool === 'voice_working' || tool.endsWith('_voice_working');

export interface WebSearchDeps {
  route: () => ReplyRoute | null;
  write: (message: WriteMessageOut) => Promise<number>;
}

/** The requests already handled (announced here, or by the model with voice_working): the latest ones. */
const handled = new Set<string>();

function remember(request: string): void {
  handled.add(request);
  if (handled.size > 50) handled.delete(handled.values().next().value as string);
}

/** Tells the voice app that the agent is searching the web. True when a line was written. */
export async function announceWebSearch(
  event: ToolEvent | undefined,
  deps: WebSearchDeps = { route: getCurrentReplyRoute, write: writeMessageOut },
): Promise<boolean> {
  try {
    const tool = toolCalled(event);
    if (!tool || (!WEB_TOOLS.has(tool) && !isVoiceWorking(tool))) return false;
    const route = deps.route();
    if (!route || route.channelType !== 'voice' || !route.platformId) return false;
    if (handled.has(route.inReplyTo)) return false;
    remember(route.inReplyTo); // before writing: the tool's next events (running, completed) come right after
    if (isVoiceWorking(tool)) return false; // the model said it itself
    await deps.write({
      id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      in_reply_to: route.inReplyTo,
      kind: 'chat',
      platform_id: route.platformId,
      channel_type: 'voice',
      thread_id: route.threadId ?? null,
      content: JSON.stringify({ text: WEB_SEARCH_LINE, voice_working: true }),
    });
    console.error(`[voice] ${tool} without voice_working: the app was told`);
    return true;
  } catch (error) {
    console.error(`[voice] could not tell the app about the web search: ${String(error).slice(0, 200)}`);
    return false;
  }
}
