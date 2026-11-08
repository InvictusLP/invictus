import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tailscaleWhois } from './tailnet.ts';

let dir: string;
let server: Server;
let seen: string | undefined;
let reply: { status: number; body: string };

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'invictus-tailnet-'));
  seen = undefined;
  server = createServer((request, response) => {
    seen = request.url;
    response.statusCode = reply.status;
    response.end(reply.body);
  });
  await new Promise<void>((done) => server.listen(join(dir, 'sock'), done));
});
afterEach(async () => {
  await new Promise((done) => server.close(done));
  await rm(dir, { recursive: true, force: true });
});

const whois = (address = '100.64.0.7', port = 4000) => tailscaleWhois(join(dir, 'sock'))(address, port);

describe('the private network lookup', () => {
  it('names the user behind an address', async () => {
    reply = { status: 200, body: JSON.stringify({ UserProfile: { LoginName: 'alice@example.org' } }) };
    expect(await whois()).toEqual({ login: 'alice@example.org' });
    expect(seen).toBe('/localapi/v0/whois?addr=100.64.0.7%3A4000');
  });

  it('brackets an IPv6 address', async () => {
    reply = { status: 404, body: '' };
    await whois('fd7a:115c::1', 4000);
    expect(seen).toBe('/localapi/v0/whois?addr=%5Bfd7a%3A115c%3A%3A1%5D%3A4000');
  });

  it('names no one for a peer without a user, or an unknown one', async () => {
    reply = { status: 200, body: JSON.stringify({ Node: { Name: 'tagged' } }) };
    expect(await whois()).toBeNull();
    reply = { status: 404, body: '' };
    expect(await whois()).toBeNull();
  });

  it('throws on an error, an unreadable answer or an oversized one', async () => {
    reply = { status: 500, body: '' };
    await expect(whois()).rejects.toThrow();
    reply = { status: 200, body: 'not json' };
    await expect(whois()).rejects.toThrow();
    reply = { status: 200, body: 'x'.repeat(20_000) };
    await expect(whois()).rejects.toThrow();
  });

  it('throws when the daemon is not there', async () => {
    await expect(tailscaleWhois(join(dir, 'missing'))('100.64.0.7', 1)).rejects.toThrow();
  });
});
