/**
 * Signal channel adapter for NanoClaw v2.
 *
 * Uses signal-cli's TCP JSON-RPC daemon for bidirectional messaging.
 * Requires signal-cli (https://github.com/AsamK/signal-cli) installed
 * and a linked account.
 *
 * Ported from v1 — see v1 source for commit history.
 */
import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';

import type { ChannelAdapter, ChannelDefaults, ChannelSetup, InboundMessage, OutboundMessage } from './adapter.js';
import { registerChannelAdapter } from './channel-registry.js';
import { readEnvFile } from '../env.js';
import { log } from '../log.js';

// ---------------------------------------------------------------------------
// Signal CLI daemon management
// ---------------------------------------------------------------------------

interface DaemonHandle {
  stop: () => void;
  exited: Promise<void>;
  isExited: () => boolean;
}

function spawnSignalDaemon(cliPath: string, account: string, host: string, port: number): DaemonHandle {
  const args: string[] = [];
  if (account) args.push('-a', account);
  args.push('daemon', '--tcp', `${host}:${port}`, '--no-receive-stdout');
  args.push('--receive-mode', 'on-start');
  // Send read receipts (in addition to signal-cli's default delivery receipts)
  // so senders see their messages marked read once the daemon receives them.
  args.push('--send-read-receipts');

  const child = spawn(cliPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let exited = false;

  const exitedPromise = new Promise<void>((resolve) => {
    child.once('exit', (code, signal) => {
      exited = true;
      if (code !== 0 && code !== null) {
        const reason = signal ? `signal ${signal}` : `code ${code}`;
        log.error('signal-cli daemon exited', { reason });
      }
      resolve();
    });
    child.on('error', (err) => {
      exited = true;
      log.error('signal-cli spawn error', { err });
      resolve();
    });
  });

  child.stdout?.on('data', (data: Buffer) => {
    for (const line of data.toString().split(/\r?\n/)) {
      if (line.trim()) log.debug('signal-cli stdout', { line: line.trim() });
    }
  });
  child.stderr?.on('data', (data: Buffer) => {
    for (const line of data.toString().split(/\r?\n/)) {
      if (!line.trim()) continue;
      if (/\b(ERROR|WARN|FAILED|SEVERE)\b/i.test(line)) {
        log.warn('signal-cli stderr', { line: line.trim() });
      } else {
        log.debug('signal-cli stderr', { line: line.trim() });
      }
    }
  });

  return {
    stop: () => {
      if (!child.killed && !exited) child.kill('SIGTERM');
    },
    exited: exitedPromise,
    isExited: () => exited,
  };
}

// ---------------------------------------------------------------------------
// TCP JSON-RPC client for signal-cli daemon (--tcp mode)
//
// signal-cli 0.14.x --tcp exposes a newline-delimited JSON-RPC socket.
// Requests are sent as JSON + newline; responses and push notifications
// (inbound messages) arrive the same way.
// ---------------------------------------------------------------------------

const RPC_TIMEOUT_MS = 15_000;

class SignalTcpClient {
  private socket: Socket | null = null;
  private buffer = '';
  private pending = new Map<
    string,
    {
      resolve: (value: unknown) => void;
      reject: (err: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private onNotification: ((method: string, params: unknown) => void) | null = null;
  private onClose: (() => void) | null = null;

  constructor(
    private host: string,
    private port: number,
  ) {}

  connect(handlers?: {
    onNotification?: (method: string, params: unknown) => void;
    onClose?: () => void;
  }): Promise<void> {
    this.onNotification = handlers?.onNotification ?? null;
    this.onClose = handlers?.onClose ?? null;
    return new Promise((resolve, reject) => {
      const sock = createConnection(this.port, this.host, () => {
        this.socket = sock;
        resolve();
      });
      sock.on('error', (err) => {
        if (!this.socket) {
          reject(err);
          return;
        }
        log.warn('Signal TCP socket error', { err });
      });
      sock.on('data', (chunk) => this.onData(chunk));
      sock.on('close', () => {
        const wasConnected = this.socket !== null;
        this.socket = null;
        for (const [, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error('Signal TCP connection closed'));
        }
        this.pending.clear();
        if (wasConnected) this.onClose?.();
      });
    });
  }

  async rpc<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    if (!this.socket) throw new Error('Signal TCP not connected');
    const id = Math.random().toString(36).slice(2);
    const msg = JSON.stringify({ jsonrpc: '2.0', method, params, id }) + '\n';

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Signal RPC timeout: ${method}`));
      }, RPC_TIMEOUT_MS);

      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });
      this.socket!.write(msg);
    });
  }

  close() {
    this.socket?.destroy();
    this.socket = null;
  }

  isConnected(): boolean {
    return this.socket !== null && !this.socket.destroyed;
  }

  private onData(chunk: Buffer) {
    this.buffer += chunk.toString();
    let newlineIdx = this.buffer.indexOf('\n');
    while (newlineIdx !== -1) {
      const line = this.buffer.slice(0, newlineIdx).trim();
      this.buffer = this.buffer.slice(newlineIdx + 1);
      if (line) this.handleLine(line);
      newlineIdx = this.buffer.indexOf('\n');
    }
  }

  private handleLine(line: string) {
    let parsed: any;
    try {
      parsed = JSON.parse(line);
    } catch {
      log.debug('Signal TCP: unparseable line', { line: line.slice(0, 200) });
      return;
    }

    if (parsed.id && this.pending.has(parsed.id)) {
      const p = this.pending.get(parsed.id)!;
      this.pending.delete(parsed.id);
      clearTimeout(p.timer);
      if (parsed.error) {
        p.reject(new Error(parsed.error.message ?? 'Signal RPC error'));
      } else {
        p.resolve(parsed.result);
      }
      return;
    }

    if (parsed.method && this.onNotification) {
      this.onNotification(parsed.method, parsed.params);
    }
  }
}

async function signalTcpCheck(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      resolve(result);
    };
    const sock = createConnection(port, host, () => finish(true));
    sock.on('error', () => finish(false));
    const timer = setTimeout(() => finish(false), 5000);
  });
}

// ---------------------------------------------------------------------------
// Echo cache
// ---------------------------------------------------------------------------

const ECHO_TTL_MS = 10_000;

/**
 * Per-recipient dedup for messages we sent ourselves.
 *
 * signal-cli echoes our own outbound back via syncMessage (and, for Note to
 * Self, via sentMessage-with-self-destination). Without dedup, the agent sees
 * its own replies as new inbound and loops. We remember `(platformId, text)`
 * briefly after every send, and drop the first match within TTL.
 *
 * Keying on text alone is not enough: if we send "hi" to Alice and Bob then
 * sends "hi" from a different chat, Bob's real message gets silently dropped.
 */
class EchoCache {
  private entries = new Map<string, number>();

  private keyFor(platformId: string, text: string): string {
    return `${platformId}\x00${text.trim()}`;
  }

  remember(platformId: string, text: string): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.entries.set(this.keyFor(platformId, trimmed), Date.now());
    this.cleanup();
  }

  isEcho(platformId: string, text: string): boolean {
    const trimmed = text.trim();
    if (!trimmed) return false;
    const key = this.keyFor(platformId, trimmed);
    const ts = this.entries.get(key);
    if (!ts) return false;
    if (Date.now() - ts > ECHO_TTL_MS) {
      this.entries.delete(key);
      return false;
    }
    this.entries.delete(key);
    return true;
  }

  private cleanup(): void {
    const now = Date.now();
    for (const [key, ts] of this.entries) {
      if (now - ts > ECHO_TTL_MS) this.entries.delete(key);
    }
  }
}

// ---------------------------------------------------------------------------
// Signal envelope types
// ---------------------------------------------------------------------------

interface SignalQuote {
  id?: number;
  author?: string;
  authorNumber?: string;
  authorUuid?: string;
  authorName?: string;
  text?: string;
}

export interface SignalMention {
  start?: number;
  length?: number;
  uuid?: string;
  number?: string;
  name?: string;
}

interface SignalDataMessage {
  timestamp?: number;
  message?: string;
  mentions?: SignalMention[];
  groupInfo?: { groupId?: string; groupName?: string; type?: string };
  groupV2?: { id?: string };
  quote?: SignalQuote;
  attachments?: Array<{
    id?: string;
    contentType?: string;
    filename?: string;
    size?: number;
  }>;
}

interface SignalEnvelope {
  source?: string;
  sourceName?: string;
  sourceNumber?: string;
  sourceUuid?: string;
  dataMessage?: SignalDataMessage;
  syncMessage?: {
    sentMessage?: SignalDataMessage & {
      destination?: string;
      destinationNumber?: string;
    };
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Replace inline `@<placeholder>` mention markers with display names so the
 * agent sees `@Alice` instead of a raw UUID. Signal's protocol uses a single
 * placeholder character (typically U+FFFC) at each mention's `start` offset.
 */
function resolveMentions(text: string, mentions?: SignalMention[]): string {
  if (!mentions || mentions.length === 0) return text;
  const sorted = [...mentions].sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
  let result = '';
  let cursor = 0;
  for (const m of sorted) {
    const start = m.start ?? 0;
    const length = m.length ?? 1;
    const name = m.name || m.number || (m.uuid ? m.uuid.slice(0, 8) : 'someone');
    if (start < cursor) continue;
    result += text.slice(cursor, start) + `@${name}`;
    cursor = start + length;
  }
  result += text.slice(cursor);
  return result;
}

/**
 * Platform mention signal for the router: DMs always engage (isMention=true);
 * a group message counts as a mention only when the linked account itself is
 * tagged. Returns undefined (not false) otherwise — the router treats
 * undefined as "no platform signal" (see InboundMessage.isMention in
 * adapter.ts). Matches both `number` and `uuid` against the configured
 * account so either identifier shape works.
 */
export function computeSignalIsMention(
  account: string,
  isGroup: boolean,
  mentions?: SignalMention[],
): true | undefined {
  if (!isGroup) return true;
  return mentions?.some((m) => m.number === account || m.uuid === account) ? true : undefined;
}

/**
 * Optional voice-note transcription. Tries (in order):
 *   1. local whisper.cpp CLI when `WHISPER_BIN` is set
 *   2. OpenAI Whisper API when `OPENAI_API_KEY` is set
 * Returns null if neither path is configured or transcription fails — caller
 * falls back to a `[Voice Message]` placeholder.
 *
 * Signal voice notes are AAC/ADTS; whisper-cpp wants WAV. ffmpeg is invoked
 * if available to convert; if ffmpeg is missing the local path is skipped.
 *
 * Both run as child processes without a shell, with their arguments as a list, and asynchronously: a long voice note
 * must not stop the host (the panel, the other channels) while it is converted and transcribed.
 */
const run = promisify(execFile);
const FFMPEG_TIMEOUT_MS = 60_000;
const WHISPER_TIMEOUT_MS = 180_000;

async function transcribeAudioOptional(filePath: string): Promise<string | null> {
  const whisperBin = process.env.WHISPER_BIN;
  if (whisperBin) {
    try {
      const wavPath = `${filePath}.wav`;
      await run('ffmpeg', ['-y', '-loglevel', 'error', '-i', filePath, '-ar', '16000', '-ac', '1', wavPath], {
        timeout: FFMPEG_TIMEOUT_MS,
      });
      const model = process.env.WHISPER_MODEL || `${homedir()}/.local/share/whisper/models/ggml-base.en.bin`;
      const { stdout: out } = await run(whisperBin, ['-m', model, '-f', wavPath, '-nt', '-otxt', '-of', wavPath], {
        encoding: 'utf-8',
        timeout: WHISPER_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
      });
      try {
        unlinkSync(wavPath);
        unlinkSync(`${wavPath}.txt`);
      } catch {
        // the temporary files are already gone
      }
      const text = out.replace(/\[[^\]]*\]/g, '').trim();
      if (text) return text;
    } catch (err) {
      log.debug('Signal: local whisper transcription failed, trying OpenAI', { err });
    }
  }

  const apiKey = process.env.OPENAI_API_KEY;
  if (apiKey) {
    try {
      const buf = readFileSync(filePath);
      const boundary = `----nanoclaw-${Date.now()}`;
      const body = Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\nwhisper-1\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="audio.aac"\r\nContent-Type: audio/aac\r\n\r\n`,
        ),
        buf,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
        },
        body,
      });
      if (res.ok) {
        const json = (await res.json()) as { text?: string };
        if (json.text) return json.text.trim();
      }
    } catch (err) {
      log.debug('Signal: OpenAI transcription failed', { err });
    }
  }

  return null;
}

function chunkText(text: string, limit: number): string[] {
  const chunks: string[] = [];
  let remaining = text;
  while (remaining.length > 0) {
    if (remaining.length <= limit) {
      chunks.push(remaining);
      break;
    }
    let splitAt = remaining.lastIndexOf('\n', limit);
    if (splitAt <= 0) splitAt = limit;
    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt).replace(/^\n/, '');
  }
  return chunks;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Signal text styles — convert Markdown to Signal's offset-based formatting
// ---------------------------------------------------------------------------

interface SignalTextStyle {
  style: 'BOLD' | 'ITALIC' | 'STRIKETHROUGH' | 'MONOSPACE' | 'SPOILER';
  start: number;
  length: number;
}

interface StyledText {
  text: string;
  textStyles: SignalTextStyle[];
}

/**
 * Convert Markdown-ish input to Signal's offset-based style ranges.
 *
 * Walks the input recursively: at each level we find the leftmost matching
 * pattern, descend into its captured inner text (so `**bold with \`code\`
 * inside**` stays bold-plus-monospace rather than leaking stripped markers),
 * then continue past the match. Style offsets are recorded against the
 * *output* text length as it's built, so nested styles always point at the
 * right span of the final plain text.
 */
function parseSignalStyles(input: string): StyledText {
  const styles: SignalTextStyle[] = [];

  // Ordering matters: longer/greedier delimiters first so `` ``` `` beats
  // `` ` ``, `**` beats `*`. The italic-`*` pattern refuses to start on
  // whitespace so `*` isn't mistakenly opened on " * " in list-like text.
  const patterns: Array<{ regex: RegExp; style: SignalTextStyle['style'] }> = [
    { regex: /```([\s\S]+?)```/, style: 'MONOSPACE' },
    { regex: /`([^`]+)`/, style: 'MONOSPACE' },
    { regex: /\*\*([^]+?)\*\*/, style: 'BOLD' },
    { regex: /~~([^]+?)~~/, style: 'STRIKETHROUGH' },
    { regex: /\|\|([^]+?)\|\|/, style: 'SPOILER' },
    { regex: /\*([^*\s][^*]*?)\*/, style: 'ITALIC' },
    { regex: /_([^_\s][^_]*?)_/, style: 'ITALIC' },
  ];

  function walk(segment: string, outputBase: number): string {
    let earliest: { start: number; match: RegExpExecArray; style: SignalTextStyle['style'] } | null = null;
    for (const { regex, style } of patterns) {
      const m = regex.exec(segment);
      if (!m) continue;
      if (earliest === null || m.index < earliest.start) {
        earliest = { start: m.index, match: m, style };
      }
    }
    if (!earliest) return segment;

    const before = segment.slice(0, earliest.start);
    const fullMatch = earliest.match[0];
    const inner = earliest.match[1];
    const afterStart = earliest.start + fullMatch.length;
    const after = segment.slice(afterStart);

    const innerOut = walk(inner, outputBase + before.length);
    styles.push({
      style: earliest.style,
      start: outputBase + before.length,
      length: innerOut.length,
    });
    const afterOut = walk(after, outputBase + before.length + innerOut.length);

    return before + innerOut + afterOut;
  }

  const text = walk(input, 0);
  return { text, textStyles: styles };
}

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

/**
 * What reaches the agent: pictures and PDFs (a bill, a receipt), each up to MAX_ATTACHMENT_BYTES, at most
 * MAX_ATTACHMENTS per message. They go with their bytes, so the host saves a copy in the session's own inbox: the agent
 * never sees signal-cli's folder, which holds every chat's files, nor a path on this machine.
 */
export const ATTACHMENT_TYPES: Record<string, { type: 'image' | 'file'; ext: string; label: string }> = {
  'image/jpeg': { type: 'image', ext: 'jpg', label: 'foto' },
  'image/png': { type: 'image', ext: 'png', label: 'foto' },
  'image/webp': { type: 'image', ext: 'webp', label: 'foto' },
  'application/pdf': { type: 'file', ext: 'pdf', label: 'documento' },
};
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS = 4;
/** A file signal-cli keeps longer than this belongs to no message being handled: it is removed. */
export const ATTACHMENT_MAX_AGE_MS = 60 * 60_000;
const ATTACHMENT_SWEEP_EVERY_MS = 10 * 60_000;

/** signal-cli names its files with an id: a plain name, never a path. */
function attachmentFile(dataDir: string, id: string | undefined): string | null {
  if (!id || id !== basename(id) || id.startsWith('.') || !/^[\w.-]{1,128}$/.test(id)) return null;
  return join(dataDir, 'attachments', id);
}

/** The bytes of an attachment, when it is a regular file (not a symlink) within the size limit; null otherwise. */
export function readAttachment(
  dataDir: string,
  id: string | undefined,
  maxBytes = MAX_ATTACHMENT_BYTES,
): Buffer | null {
  const file = attachmentFile(dataDir, id);
  if (!file) return null;
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.size === 0 || info.size > maxBytes) return null;
    return readFileSync(file);
  } catch {
    return null;
  }
}

/** Removes the files of a message once it has been handled, or dropped: none is kept on this machine. */
export function removeAttachments(dataDir: string, list: Array<{ id?: string }> | undefined): void {
  for (const att of list ?? []) {
    const file = attachmentFile(dataDir, att.id);
    if (!file) continue;
    try {
      if (lstatSync(file).isFile()) unlinkSync(file);
    } catch {
      // already gone
    }
  }
}

/** Removes what signal-cli left behind (a message received while it was not handled): files older than [maxAgeMs]. */
export function sweepAttachments(dataDir: string, now = Date.now(), maxAgeMs = ATTACHMENT_MAX_AGE_MS): number {
  const dir = join(dataDir, 'attachments');
  let removed = 0;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    const file = join(dir, name);
    try {
      const info = lstatSync(file);
      if ((info.isFile() || info.isSymbolicLink()) && now - info.mtimeMs > maxAgeMs) {
        unlinkSync(file);
        removed++;
      }
    } catch {
      // gone meanwhile
    }
  }
  return removed;
}

/** The name the copy gets: the sender's own when it is a plain one with the right extension, a generic one otherwise. */
export function attachmentName(raw: string | undefined, kind: { ext: string; label: string }, index: number): string {
  const plain = (raw ?? '')
    .split(/[\\/]/)
    .pop()!
    .replace(/[^\w.-]+/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 80);
  if (plain && plain.toLowerCase().endsWith(`.${kind.ext}`) && plain.length > kind.ext.length + 1) return plain;
  return `${kind.label}-${index + 1}.${kind.ext}`;
}

/** A comma-separated list (SIGNAL_DM_ALLOW, SIGNAL_GROUP_ALLOW) as a set; null when empty: then nothing is filtered. */
export function allowList(raw: string | undefined): Set<string> | null {
  const items = (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? new Set(items) : null;
}

// ---------------------------------------------------------------------------
// SignalAdapter — v2 ChannelAdapter implementation
// ---------------------------------------------------------------------------

/**
 * Platform ID format:
 *   DM:    phone number or UUID (e.g. "+15555550123")
 *   Group: "group:<groupId>" (e.g. "group:abc123")
 *
 * channelType is always "signal". The router combines channelType + platformId
 * to look up or create the messaging_group.
 */
export function createSignalAdapter(config: {
  cliPath: string;
  account: string;
  tcpHost: string;
  tcpPort: number;
  manageDaemon: boolean;
  signalDataDir: string;
  /** Direct messages only from these numbers (or UUIDs); null: from anyone, as the router allows. */
  dmAllow?: Set<string> | null;
  /** Only these groups; messages from any other group are ignored. null: every group. */
  groupAllow?: Set<string> | null;
  /** The profile name set at start; none leaves the profile as it is (a dedicated number named at registration). */
  profileName?: string;
  /** Waits between attempts to reach signal-cli again after the connection dropped (doubling up to max). */
  reconnectMs?: { min: number; max: number };
}): ChannelAdapter {
  let daemon: DaemonHandle | null = null;
  let tcp: SignalTcpClient | null = null;
  let connected = false;
  let stopped = false;
  const reconnectMs = config.reconnectMs ?? { min: 1_000, max: 60_000 };
  let reconnectDelay = reconnectMs.min;
  let reconnectTimer: NodeJS.Timeout | null = null;
  const echoCache = new EchoCache();
  let setup: ChannelSetup | null = null;
  let sweepTimer: NodeJS.Timeout | null = null;

  // -- inbound handling --

  function handleNotification(method: string, params: unknown): void {
    if (method === 'receive') {
      const envelope = (params as any)?.envelope;
      if (envelope) {
        handleEnvelope(envelope).catch((err) => {
          log.error('Signal: error handling envelope', { err });
        });
      }
    }
  }

  /** Every message's files are removed once it has been handled or dropped, whatever happened to it. */
  async function handleEnvelope(envelope: SignalEnvelope): Promise<void> {
    try {
      await handleEnvelopeContent(envelope);
    } finally {
      removeAttachments(config.signalDataDir, envelope.dataMessage?.attachments);
      removeAttachments(config.signalDataDir, envelope.syncMessage?.sentMessage?.attachments);
    }
  }

  async function handleEnvelopeContent(envelope: SignalEnvelope): Promise<void> {
    if (!setup) return;

    // Sync messages (sent from another device)
    const syncSent = envelope.syncMessage?.sentMessage;
    if (syncSent) {
      const dest = (syncSent.destinationNumber ?? syncSent.destination ?? '').trim();
      // "Note to Self" — destination is our own account
      if (dest === config.account) {
        const text = (syncSent.message ?? '').trim();
        if (!text) return;
        const platformId = config.account;
        if (echoCache.isEcho(platformId, text)) return;
        const timestamp = syncSent.timestamp ? new Date(syncSent.timestamp).toISOString() : new Date().toISOString();

        setup.onMetadata(platformId, 'Note to Self', false);

        const msg: InboundMessage = {
          id: String(syncSent.timestamp ?? Date.now()),
          kind: 'chat',
          content: {
            text,
            sender: config.account,
            senderId: `signal:${config.account}`,
            senderName: 'Me',
            isFromMe: true,
            ...(syncSent.quote ? quoteToContent(syncSent.quote) : {}),
          },
          // Note-to-self is a DM with ourselves: same DM→mention rule.
          isMention: true,
          isGroup: false,
          timestamp,
        };
        await setup.onInbound(platformId, null, msg);
        return;
      }
      // Other sync messages are our outbound — skip
      return;
    }

    const dataMessage = envelope.dataMessage;
    if (!dataMessage) return;

    const rawText = (dataMessage.message ?? '').trim();
    const text = rawText ? resolveMentions(rawText, dataMessage.mentions) : '';

    const audioAttachment = dataMessage.attachments?.find((a) => a.contentType?.startsWith('audio/') && a.id);
    const fileAttachments =
      dataMessage.attachments?.filter((a) => a.id && ATTACHMENT_TYPES[(a.contentType ?? '').toLowerCase()]) ?? [];
    const otherAttachments =
      dataMessage.attachments?.filter(
        (a) => a !== audioAttachment && !ATTACHMENT_TYPES[(a.contentType ?? '').toLowerCase()],
      ) ?? [];
    const hasVoice = !text && !!audioAttachment;

    if (!text && !hasVoice && fileAttachments.length === 0 && otherAttachments.length === 0) return;

    const sender = (envelope.sourceNumber ?? envelope.sourceUuid ?? envelope.source ?? '').trim();
    if (!sender) return;

    const senderName = (envelope.sourceName?.trim() || sender).trim();

    // Modern Signal groups use groupV2; legacy groupInfo.groupId is the
    // pre-V2 fallback. Without the V2 read, V2-only groups appear as DMs
    // because `groupInfo` is undefined.
    const groupInfo = dataMessage.groupInfo;
    const groupId = dataMessage.groupV2?.id ?? groupInfo?.groupId;
    const isGroup = Boolean(groupId);

    const platformId = isGroup ? `group:${groupId}` : sender;

    // Only the groups and the people this account serves: anything else is ignored before it reaches NanoClaw (no
    // chat is created for it, nobody is woken), and its files go with the `finally` above.
    if (isGroup && config.groupAllow && !config.groupAllow.has(groupId!)) {
      log.debug('Signal: message from a group that is not allowed, ignored');
      return;
    }
    const senderIds = [envelope.sourceNumber, envelope.sourceUuid, envelope.source].filter(Boolean) as string[];
    if (!isGroup && config.dmAllow && !senderIds.some((id) => config.dmAllow!.has(id.trim()))) {
      log.debug('Signal: direct message from someone not allowed, ignored');
      return;
    }

    if (text && echoCache.isEcho(platformId, text)) {
      log.debug('Signal: skipping echo', { platformId });
      return;
    }
    const timestamp = dataMessage.timestamp ? new Date(dataMessage.timestamp).toISOString() : new Date().toISOString();

    const chatName = groupInfo?.groupName ?? (isGroup ? `Group ${groupId?.slice(0, 8)}` : senderName);

    setup.onMetadata(platformId, chatName, isGroup);

    let content = text;

    // Voice attachment — try transcription if WHISPER_BIN or OPENAI_API_KEY
    // is configured; otherwise fall back to the original placeholder so
    // operators who don't want transcription get the same UX as before.
    if (hasVoice && audioAttachment?.id) {
      // The id comes from signal-cli: through the same check as every other attachment, a plain name and never a path.
      const attachmentPath = attachmentFile(config.signalDataDir, audioAttachment.id);
      if (attachmentPath && existsSync(attachmentPath)) {
        log.info('Signal: voice attachment received', { isGroup });
        const transcript = await transcribeAudioOptional(attachmentPath);
        if (transcript) {
          content = `[Voice: ${transcript}]`;
          log.info('Signal: voice transcribed', { platformId, length: transcript.length });
        } else {
          content = '[Voice Message]';
        }
      } else {
        log.warn('Signal: voice attachment file not found', { isGroup });
        content = '[Voice Message - file not found]';
      }
    }

    // Pictures and PDFs go with their bytes: the host saves them in the session's inbox and the agent reads them there
    // (the prompt names each one). What cannot be passed on is said in the text, so the agent can tell the person.
    const attachments: Array<{ type: string; name: string; mimeType: string; size: number; data: string }> = [];
    const notes: string[] = [];
    fileAttachments.forEach((att, index) => {
      const mimeType = (att.contentType ?? '').toLowerCase();
      const kind = ATTACHMENT_TYPES[mimeType];
      if (index >= MAX_ATTACHMENTS) {
        notes.push(`[attachment not passed on: more than ${MAX_ATTACHMENTS} in one message]`);
        return;
      }
      const data = readAttachment(config.signalDataDir, att.id);
      if (!data) {
        notes.push(`[attachment not passed on: larger than ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB or unreadable]`);
        return;
      }
      attachments.push({
        type: kind.type,
        name: attachmentName(att.filename, kind, index),
        mimeType,
        size: data.length,
        data: data.toString('base64'),
      });
    });
    for (const att of otherAttachments) {
      notes.push(`[attachment not passed on: type ${(att.contentType ?? 'unknown').slice(0, 40)} is not read]`);
    }
    for (const note of [...new Set(notes)]) content = content ? `${content}\n${note}` : note;
    if (!content && attachments.length === 0) return;

    const msg: InboundMessage = {
      id: String(dataMessage.timestamp ?? Date.now()),
      kind: 'chat',
      content: {
        text: content,
        sender,
        senderId: `signal:${sender}`,
        senderName,
        ...(attachments.length > 0 ? { attachments } : {}),
        ...(dataMessage.quote ? quoteToContent(dataMessage.quote) : {}),
      },
      isMention: computeSignalIsMention(config.account, isGroup, dataMessage.mentions),
      isGroup,
      timestamp,
    };
    await setup.onInbound(platformId, null, msg);

    log.info('Signal message received', { isGroup, attachments: attachments.length });
  }

  /**
   * Build the `replyTo` object the agent-runner formatter expects (see
   * `container/agent-runner/src/formatter.ts:formatReplyContext`). The
   * formatter requires both `sender` and `text` to render the
   * `<quoted_message>` block; absent either, it omits the block entirely.
   *
   * The previous shape (`replyToSenderName` / `replyToMessageContent` /
   * `replyToMessageId` flat keys) did not match the formatter contract, so
   * quote-reply context was silently dropped end-to-end.
   */
  function quoteToContent(quote: SignalQuote): Record<string, unknown> {
    const sender = quote.authorName || quote.authorNumber || quote.author || quote.authorUuid || 'someone';
    const text = quote.text || '';
    return {
      replyTo: {
        id: quote.id ? String(quote.id) : undefined,
        sender,
        text,
      },
    };
  }

  // -- send helpers --

  /** Thrown, not logged and forgotten: the host keeps the message and tries again, instead of marking it delivered. */
  function notConnected(): Error {
    return new Error('Signal is not connected to signal-cli (reconnecting): the delivery is tried again');
  }

  async function sendText(platformId: string, text: string): Promise<void> {
    if (!connected || !tcp) throw notConnected();

    echoCache.remember(platformId, text);

    const MAX_CHUNK = 4000;
    const chunks = text.length <= MAX_CHUNK ? [text] : chunkText(text, MAX_CHUNK);

    for (const chunk of chunks) {
      try {
        const { text: plainText, textStyles } = parseSignalStyles(chunk);
        const params: Record<string, unknown> = { message: plainText };
        if (config.account) params.account = config.account;
        if (textStyles.length > 0) {
          params.textStyle = textStyles.map((s) => `${s.start}:${s.length}:${s.style}`);
        }

        if (platformId.startsWith('group:')) {
          params.groupId = platformId.slice('group:'.length);
        } else {
          params.recipient = [platformId];
        }

        try {
          await tcp.rpc('send', params);
        } catch (styledErr) {
          if (textStyles.length > 0) {
            log.debug('Signal: textStyle rejected, retrying with markup');
            delete params.textStyle;
            params.message = chunk;
            await tcp.rpc('send', params);
          } else {
            throw styledErr;
          }
        }
      } catch (err) {
        log.error('Signal: send failed', { platformId, err });
        throw err;
      }
    }

    log.info('Signal message sent', { platformId, length: text.length });
  }

  /**
   * Send one or more file attachments via signal-cli's `send` JSON-RPC, which
   * accepts an `attachments` array of host filesystem paths. The OutboundFile
   * Buffer is materialized to an OS temp file so signal-cli can read it, then
   * removed in the finally block.
   *
   * Caption text, if any, is sent first via `sendText` (which handles chunking
   * + textStyles) — keeps this function single-purpose and avoids a long
   * caption colliding with signal-cli's per-message size limits.
   */
  async function sendAttachments(platformId: string, files: { filename: string; data: Buffer }[]): Promise<void> {
    if (files.length === 0) return;
    if (!connected || !tcp) throw notConnected();

    const tempPaths: string[] = [];
    for (const file of files) {
      const safeName = file.filename.replace(/[/\\\0]/g, '_');
      const tempPath = join(tmpdir(), `signal-out-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safeName}`);
      writeFileSync(tempPath, file.data);
      tempPaths.push(tempPath);
    }

    try {
      const params: Record<string, unknown> = { attachments: tempPaths };
      if (config.account) params.account = config.account;
      if (platformId.startsWith('group:')) {
        params.groupId = platformId.slice('group:'.length);
      } else {
        params.recipient = [platformId];
      }
      await tcp.rpc('send', params);
      log.info('Signal attachments sent', { platformId, count: files.length, filenames: files.map((f) => f.filename) });
    } catch (err) {
      log.error('Signal: attachment send failed', { platformId, count: files.length, err });
      throw err;
    } finally {
      for (const p of tempPaths) {
        try {
          unlinkSync(p);
        } catch {
          /* best-effort cleanup */
        }
      }
    }
  }

  // -- connection --

  /** Opens the JSON-RPC connection to signal-cli; a drop of this connection starts the reconnection. */
  async function openTcp(): Promise<SignalTcpClient> {
    const client = new SignalTcpClient(config.tcpHost, config.tcpPort);
    await client.connect({ onNotification: handleNotification, onClose: () => lost(client) });
    tcp = client;
    return client;
  }

  function lost(client: SignalTcpClient): void {
    if (client !== tcp || !connected) return;
    connected = false;
    log.warn('Signal channel lost TCP connection to signal-cli daemon: reconnecting', {
      account: config.account,
      host: config.tcpHost,
      port: config.tcpPort,
    });
    scheduleReconnect();
  }

  function scheduleReconnect(): void {
    if (stopped || reconnectTimer) return;
    const delay = reconnectDelay;
    reconnectDelay = Math.min(reconnectDelay * 2, reconnectMs.max);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void reconnect();
    }, delay);
    reconnectTimer.unref();
  }

  async function reconnect(): Promise<void> {
    if (stopped) return;
    try {
      // A daemon of our own that died is started again; one run by someone else is only waited for.
      if (config.manageDaemon && (!daemon || daemon.isExited())) {
        daemon = spawnSignalDaemon(config.cliPath, config.account, config.tcpHost, config.tcpPort);
        if (!(await waitForDaemon())) throw new Error('signal-cli did not start');
      }
      await openTcp();
      if (stopped) {
        tcp?.close();
        return;
      }
      connected = true;
      reconnectDelay = reconnectMs.min;
      log.info('Signal channel reconnected', { account: config.account });
    } catch (err) {
      log.warn('Signal: reconnection failed, trying again', { err: String(err), inMs: reconnectDelay });
      scheduleReconnect();
    }
  }

  async function waitForDaemon(): Promise<boolean> {
    const maxWait = 30_000;
    const pollInterval = 1000;
    const start = Date.now();

    while (Date.now() - start < maxWait) {
      if (daemon?.isExited()) return false;
      const ok = await signalTcpCheck(config.tcpHost, config.tcpPort);
      if (ok) return true;
      await sleep(pollInterval);
    }
    return false;
  }

  // -- adapter --

  const adapter: ChannelAdapter = {
    name: 'signal',
    channelType: 'signal',
    supportsThreads: false,
    defaults: SIGNAL_DEFAULTS,

    async setup(cfg: ChannelSetup): Promise<void> {
      setup = cfg;

      if (config.manageDaemon) {
        daemon = spawnSignalDaemon(config.cliPath, config.account, config.tcpHost, config.tcpPort);
        const ready = await waitForDaemon();
        if (!ready) {
          daemon.stop();
          throw new Error('Signal daemon failed to start. Is signal-cli installed and your account linked?');
        }
      } else {
        const ok = await signalTcpCheck(config.tcpHost, config.tcpPort);
        if (!ok) {
          const err = new Error(
            `Signal daemon not reachable at ${config.tcpHost}:${config.tcpPort}. Start it manually or set SIGNAL_MANAGE_DAEMON=true`,
          );
          (err as any).name = 'NetworkError';
          throw err;
        }
      }

      stopped = false;
      // A drop later on is reconnected with growing waits; meanwhile deliveries throw and the host tries them again.
      const client = await openTcp();

      if (config.profileName) {
        try {
          await client.rpc('updateProfile', { name: config.profileName, account: config.account });
        } catch {
          log.debug('Signal: could not set profile name');
        }
      }

      try {
        await client.rpc('updateConfiguration', {
          typingIndicators: true,
          account: config.account,
        });
      } catch {
        log.debug('Signal: could not enable typing indicators');
      }

      sweepAttachments(config.signalDataDir);
      sweepTimer = setInterval(() => sweepAttachments(config.signalDataDir), ATTACHMENT_SWEEP_EVERY_MS);
      sweepTimer.unref();

      connected = true;
      log.info('Signal channel connected', {
        account: config.account,
        host: config.tcpHost,
        port: config.tcpPort,
      });
    },

    async teardown(): Promise<void> {
      stopped = true;
      connected = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      if (sweepTimer) clearInterval(sweepTimer);
      sweepTimer = null;
      tcp?.close();
      tcp = null;
      if (daemon && config.manageDaemon) {
        daemon.stop();
        await daemon.exited;
      }
      daemon = null;
      log.info('Signal channel disconnected');
    },

    isConnected(): boolean {
      return connected;
    },

    async deliver(platformId: string, _threadId: string | null, message: OutboundMessage): Promise<string | undefined> {
      const content = message.content as Record<string, unknown> | string | undefined;
      let text: string | null = null;
      if (typeof content === 'string') {
        text = content;
      } else if (content && typeof content === 'object' && typeof content.text === 'string') {
        text = content.text;
      }

      const files = message.files ?? [];

      // Send accompanying text first so it lands above the attachment(s) in
      // the recipient's chat. Both branches no-op cleanly if their input is
      // empty, so any combination of (text, files) works.
      if (text) await sendText(platformId, text);
      if (files.length > 0) await sendAttachments(platformId, files);
      return undefined;
    },

    async setTyping(platformId: string, _threadId: string | null): Promise<void> {
      if (!connected || !tcp) return;
      if (platformId.startsWith('group:')) return;

      try {
        const params: Record<string, unknown> = { recipient: [platformId] };
        if (config.account) params.account = config.account;
        await tcp.rpc('sendTyping', params);
      } catch (err) {
        log.debug('Signal: typing indicator failed', { platformId, err });
      }
    },
  };

  return adapter;
}

// ---------------------------------------------------------------------------
// Self-registration
// ---------------------------------------------------------------------------

const DEFAULT_TCP_HOST = '127.0.0.1';
const DEFAULT_TCP_PORT = 7583;

/**
 * Linked personal account, so auto-create is 'strict'. The adapter emits
 * top-level isGroup and isMention (DM→true; group→dataMessage.mentions
 * matched against config.account via computeSignalIsMention), so platform
 * mention wirings can fire. Group default is 'mention', never 'mention-sticky':
 * Signal is non-threaded and sessions are never deleted, so sticky in the
 * single shared session would mean engaged-forever.
 */
const SIGNAL_DEFAULTS: ChannelDefaults = {
  dm: { engageMode: 'pattern', engagePattern: '.', threads: false, unknownSenderPolicy: 'strict' },
  group: { engageMode: 'mention', threads: false, unknownSenderPolicy: 'strict' },
  mentions: 'platform',
};

registerChannelAdapter('signal', {
  factory: () => {
    const envVars = readEnvFile([
      'SIGNAL_ACCOUNT',
      'SIGNAL_TCP_HOST',
      'SIGNAL_TCP_PORT',
      'SIGNAL_CLI_PATH',
      'SIGNAL_MANAGE_DAEMON',
      'SIGNAL_DATA_DIR',
      'SIGNAL_DM_ALLOW',
      'SIGNAL_GROUP_ALLOW',
      'SIGNAL_PROFILE_NAME',
    ]);

    const account = process.env.SIGNAL_ACCOUNT || envVars.SIGNAL_ACCOUNT || '';
    if (!account) {
      log.debug('Signal: SIGNAL_ACCOUNT not set, skipping channel');
      return null;
    }

    const cliPath = process.env.SIGNAL_CLI_PATH || envVars.SIGNAL_CLI_PATH || 'signal-cli';
    const tcpHost = process.env.SIGNAL_TCP_HOST || envVars.SIGNAL_TCP_HOST || DEFAULT_TCP_HOST;
    const tcpPort = parseInt(process.env.SIGNAL_TCP_PORT || envVars.SIGNAL_TCP_PORT || String(DEFAULT_TCP_PORT), 10);
    const manageDaemon = (process.env.SIGNAL_MANAGE_DAEMON || envVars.SIGNAL_MANAGE_DAEMON || 'true') === 'true';

    const signalDataDir =
      process.env.SIGNAL_DATA_DIR || envVars.SIGNAL_DATA_DIR || join(homedir(), '.local', 'share', 'signal-cli');

    // Only check for `signal-cli` on PATH when the operator left cliPath at
    // the default AND asked us to manage the daemon. A custom absolute path
    // is treated as an explicit promise and spawn will surface its own ENOENT.
    if (manageDaemon && cliPath === 'signal-cli') {
      try {
        execFileSync('which', ['signal-cli'], { stdio: 'ignore' });
      } catch {
        log.debug('Signal: signal-cli binary not found, skipping channel');
        return null;
      }
    }

    return createSignalAdapter({
      cliPath,
      account,
      tcpHost,
      tcpPort,
      manageDaemon,
      signalDataDir,
      dmAllow: allowList(process.env.SIGNAL_DM_ALLOW || envVars.SIGNAL_DM_ALLOW),
      groupAllow: allowList(process.env.SIGNAL_GROUP_ALLOW || envVars.SIGNAL_GROUP_ALLOW),
      profileName: (process.env.SIGNAL_PROFILE_NAME || envVars.SIGNAL_PROFILE_NAME || '').trim() || undefined,
    });
  },
  defaults: SIGNAL_DEFAULTS,
});
