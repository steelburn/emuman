import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { VERSION } from './env.js';

export function downloadError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

/** Validate a user-supplied download URL. Only HTTP(S) is allowed. */
export function parseDownloadUrl(raw) {
  const value = String(raw || '').trim();
  if (!value) throw downloadError(400, 'A download URL is required');
  let url;
  try {
    url = new URL(value);
  } catch {
    throw downloadError(400, 'Invalid download URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw downloadError(400, 'Only http:// and https:// URLs are supported');
  }
  return url;
}

/**
 * Stream a URL into a local file. Writes to a temporary sibling file and only
 * renames it into place once the whole body has been received, so a failed or
 * oversized download never leaves a half-written image behind.
 */
export async function downloadToFile(
  rawUrl,
  dest,
  { maxBytes = 32 * 1024 ** 3, onProgress = null, idleTimeoutMs = 60000 } = {},
) {
  const url = parseDownloadUrl(rawUrl);
  const controller = new AbortController();
  let idleTimer = null;
  const bump = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => controller.abort(), idleTimeoutMs);
    idleTimer.unref?.();
  };
  bump();

  const tmp = `${dest}.part-${crypto.randomBytes(4).toString('hex')}`;
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': `emuman/${VERSION}`,
        accept: '*/*',
        'accept-encoding': 'identity',
      },
    });
    if (!response.ok) {
      throw downloadError(
        502,
        `Download failed: HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`.trim(),
      );
    }
    if (!response.body) throw downloadError(502, 'Download returned an empty response');

    const declared = Number(response.headers.get('content-length')) || 0;
    if (declared > maxBytes) {
      throw downloadError(413, `File exceeds the ${Math.round(maxBytes / 1024 ** 3)} GB download limit`);
    }

    await fsp.mkdir(path.dirname(dest), { recursive: true });

    let received = 0;
    let lastReport = 0;
    const report = (force = false) => {
      const now = Date.now();
      if (!force && now - lastReport < 250) return;
      lastReport = now;
      onProgress?.(received, declared || null);
    };

    const meter = new Transform({
      transform(chunk, _enc, cb) {
        bump();
        received += chunk.length;
        if (received > maxBytes) {
          cb(downloadError(413, `File exceeds the ${Math.round(maxBytes / 1024 ** 3)} GB download limit`));
          return;
        }
        report();
        cb(null, chunk);
      },
    });

    await pipeline(
      Readable.fromWeb(response.body),
      meter,
      fs.createWriteStream(tmp, { mode: 0o644 }),
    );

    await fsp.rename(tmp, dest);
    report(true);
    return {
      size: received,
      contentType: response.headers.get('content-type') || '',
      disposition: response.headers.get('content-disposition') || '',
      finalUrl: response.url,
    };
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    if (err?.statusCode) throw err;
    if (err?.name === 'AbortError' || controller.signal.aborted) {
      throw downloadError(504, 'Download timed out');
    }
    throw downloadError(502, `Download failed: ${err?.message || err}`);
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
  }
}
