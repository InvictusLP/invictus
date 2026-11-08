import { request } from 'node:http';
import { z } from 'zod';

/** Who the private network says is behind an address, or null when it names no user (a tagged or unknown peer). */
export type Whois = (address: string, port: number) => Promise<{ login: string } | null>;

const answerSchema = z.object({ UserProfile: z.object({ LoginName: z.string().min(1).max(256) }).optional() });
const MAX_BYTES = 16 * 1024;
const TIMEOUT_MS = 1500;

/**
 * Asks the private network daemon's local API (`GET /localapi/v0/whois`) over its socket. Any failure throws, so the
 * caller refuses: an address is never trusted for want of an answer.
 */
export const tailscaleWhois =
  (socketPath: string): Whois =>
  (address, port) =>
    new Promise((resolve, reject) => {
      const remote = address.includes(':') ? `[${address}]:${port}` : `${address}:${port}`;
      const call = request(
        {
          socketPath,
          path: `/localapi/v0/whois?addr=${encodeURIComponent(remote)}`,
          headers: { host: 'local-tailscaled.sock' },
          timeout: TIMEOUT_MS,
        },
        (response) => {
          const chunks: Buffer[] = [];
          let size = 0;
          response.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_BYTES) {
              reject(new Error('whois answer too large'));
              call.destroy();
            } else chunks.push(chunk);
          });
          response.on('error', reject);
          response.on('end', () => {
            if (response.statusCode === 404) {
              resolve(null);
              return;
            }
            if (response.statusCode !== 200) {
              reject(new Error(`whois answered ${response.statusCode}`));
              return;
            }
            try {
              const parsed = answerSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
              resolve(parsed.UserProfile ? { login: parsed.UserProfile.LoginName } : null);
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      call.on('timeout', () => call.destroy(new Error('whois timed out')));
      call.on('error', reject);
      call.end();
    });
