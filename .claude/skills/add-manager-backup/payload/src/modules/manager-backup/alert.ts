/**
 * An alert to the person's phone when a scheduled backup fails: nobody watches the journal of a weekly timer.
 *
 * It goes through the NanoVoice voice channel's `POST /notify` (skill add-voice), on this machine only, with the token
 * that channel keeps in `data/voice-notify.token`. Without the voice channel there is nobody to tell this way and
 * nothing is sent. Best effort: an alert that cannot be sent never hides the backup's own error.
 */
import fs from 'node:fs';
import path from 'node:path';

export type AlertOutcome = 'sent' | 'no-channel' | 'failed';

export interface AlertOptions {
  /** The install's data folder, where the voice channel keeps its notify token. */
  dataDir: string;
  /** VOICE_BIND_HOST and VOICE_CHANNEL_PORT from the install's .env. */
  env: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** The alerts are shown by the app as they are; it speaks Italian. Short, one line, no secret in it. */
export function backupFailedText(error: unknown): string {
  const why = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim();
  return `Backup programmato di NanoClaw non riuscito: ${why.length > 300 ? `${why.slice(0, 299)}…` : why}`;
}

export async function alertPhone(text: string, options: AlertOptions): Promise<AlertOutcome> {
  let token: string;
  try {
    token = fs.readFileSync(path.join(options.dataDir, 'voice-notify.token'), 'utf8').trim();
  } catch {
    return 'no-channel';
  }
  if (!token) return 'no-channel';
  let host = options.env.VOICE_BIND_HOST?.trim() || '127.0.0.1';
  // Listening on every address: this machine's own loopback reaches it (and /notify only answers local callers).
  if (host === '0.0.0.0' || host === '::') host = '127.0.0.1';
  const port = options.env.VOICE_CHANNEL_PORT?.trim() || '8767';
  const url = `http://${host.includes(':') ? `[${host}]` : host}:${port}/notify`;
  try {
    const res = await (options.fetchImpl ?? fetch)(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ text, source: 'backup' }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 5_000),
    });
    return res.ok ? 'sent' : 'failed';
  } catch {
    return 'failed';
  }
}
