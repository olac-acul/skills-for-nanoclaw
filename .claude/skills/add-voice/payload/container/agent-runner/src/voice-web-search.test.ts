import { describe, expect, it } from 'bun:test';

import { announceWebSearch, toolCalled, WEB_SEARCH_LINE } from './voice-web-search.js';
import type { WriteMessageOut } from './db/messages-out.js';

const voiceRoute = { inReplyTo: 'voice-in-1', channelType: 'voice', platformId: 'voice:default', threadId: null };

function deps(route: typeof voiceRoute | null) {
  const written: WriteMessageOut[] = [];
  return { written, deps: { route: () => route, write: async (m: WriteMessageOut) => (written.push(m), written.length) } };
}

const tool = (name: string, status = 'pending') => ({
  type: 'message.part.updated',
  properties: { part: { type: 'tool', tool: name, callID: `call-${name}`, state: { status } } },
});

describe('tool calls in OpenCode events', () => {
  it('are recognized by their tool part', () => {
    expect(toolCalled(tool('webfetch'))).toBe('webfetch');
    expect(toolCalled(tool('nanoclaw_voice_working', 'completed'))).toBe('nanoclaw_voice_working');
  });

  it('are not seen in other events', () => {
    expect(toolCalled({ type: 'message.part.updated', properties: { part: { type: 'text', text: 'ciao' } } })).toBeNull();
    expect(toolCalled({ type: 'session.idle', properties: {} })).toBeNull();
    expect(toolCalled(undefined)).toBeNull();
  });
});

describe('announcement', () => {
  it('tells the voice app once per request when a web tool starts without voice_working', async () => {
    const { written, deps: d } = deps({ ...voiceRoute, inReplyTo: 'voice-in-web' });
    expect(await announceWebSearch(tool('webfetch'), d)).toBe(true);
    expect(await announceWebSearch(tool('webfetch', 'running'), d)).toBe(false);
    expect(await announceWebSearch(tool('webfetch', 'completed'), d)).toBe(false);
    expect(await announceWebSearch(tool('websearch'), d)).toBe(false); // a second search in the same reply
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ in_reply_to: 'voice-in-web', channel_type: 'voice', platform_id: 'voice:default' });
    expect(JSON.parse(written[0]!.content)).toEqual({ text: WEB_SEARCH_LINE, voice_working: true });
  });

  it('adds nothing when the model called voice_working first', async () => {
    const { written, deps: d } = deps({ ...voiceRoute, inReplyTo: 'voice-in-said' });
    expect(await announceWebSearch(tool('nanoclaw_voice_working'), d)).toBe(false);
    expect(await announceWebSearch(tool('webfetch'), d)).toBe(false);
    expect(written).toHaveLength(0);
  });

  it('tells it again for the next request', async () => {
    const first = deps({ ...voiceRoute, inReplyTo: 'voice-in-7' });
    const second = deps({ ...voiceRoute, inReplyTo: 'voice-in-8' });
    expect(await announceWebSearch(tool('webfetch'), first.deps)).toBe(true);
    expect(await announceWebSearch(tool('webfetch'), second.deps)).toBe(true);
  });

  it('ignores other tools, other channels and turns with no request', async () => {
    const voice = deps({ ...voiceRoute, inReplyTo: 'voice-in-other' });
    expect(await announceWebSearch(tool('bash'), voice.deps)).toBe(false);
    expect(await announceWebSearch(tool('nanoclaw_weather_forecast'), voice.deps)).toBe(false);
    const telegram = deps({ ...voiceRoute, channelType: 'telegram', platformId: 'telegram:1', inReplyTo: 'tg-1' });
    expect(await announceWebSearch(tool('webfetch'), telegram.deps)).toBe(false);
    const none = deps(null);
    expect(await announceWebSearch(tool('webfetch'), none.deps)).toBe(false);
    expect([...voice.written, ...telegram.written, ...none.written]).toHaveLength(0);
    // the other tool did not use up the request
    expect(await announceWebSearch(tool('webfetch'), voice.deps)).toBe(true);
  });

  it('never throws into the event loop', async () => {
    let tried = 0;
    const failing = {
      route: () => ({ ...voiceRoute, inReplyTo: 'voice-in-failing' }),
      write: async () => {
        tried++;
        throw new Error('db gone');
      },
    };
    expect(await announceWebSearch(tool('webfetch'), failing)).toBe(false);
    expect(tried).toBe(1);
  });
});
