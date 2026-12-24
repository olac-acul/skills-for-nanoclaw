import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { alertPhone, backupFailedText } from './alert.js';

describe('alertPhone', () => {
  let dir: string;
  let server: http.Server;
  let port: number;
  let received: { auth?: string; body: string }[];
  let status: number;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-alert-'));
    received = [];
    status = 200;
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        if (req.method === 'POST' && req.url === '/notify') received.push({ auth: req.headers.authorization, body });
        res.writeHead(status).end('{}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('sends the alert to the voice channel with its notify token', async () => {
    fs.writeFileSync(path.join(dir, 'voice-notify.token'), 'n'.repeat(32) + '\n');
    const outcome = await alertPhone('Backup non riuscito', {
      dataDir: dir,
      env: { VOICE_BIND_HOST: '0.0.0.0', VOICE_CHANNEL_PORT: String(port) },
    });
    expect(outcome).toBe('sent');
    expect(received).toEqual([
      { auth: `Bearer ${'n'.repeat(32)}`, body: JSON.stringify({ text: 'Backup non riuscito', source: 'backup' }) },
    ]);
  });

  it('sends nothing without the voice channel, and never throws when the channel refuses or is down', async () => {
    const env = { VOICE_CHANNEL_PORT: String(port) };
    expect(await alertPhone('x', { dataDir: dir, env })).toBe('no-channel');
    expect(received).toEqual([]);

    fs.writeFileSync(path.join(dir, 'voice-notify.token'), 'n'.repeat(32));
    status = 401;
    expect(await alertPhone('x', { dataDir: dir, env })).toBe('failed');
    expect(await alertPhone('x', { dataDir: dir, env: { VOICE_CHANNEL_PORT: '1' } })).toBe('failed');
  });

  it('says what failed in one short line', () => {
    const text = backupFailedText(new Error('not enough free space\n  in /srv/backups'));
    expect(text).toBe('Backup programmato di NanoClaw non riuscito: not enough free space in /srv/backups');
    expect(backupFailedText(new Error('x'.repeat(1000))).length).toBeLessThan(400);
  });
});
