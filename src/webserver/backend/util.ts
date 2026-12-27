import soft from '@/softconfig';
import crypto from 'node:crypto';
import type { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod/v4';
import { createSelfSignedCertificate } from './selfSigned';

/**
 * What was typed to find a player or a user. Only the start of a longer text
 * counts: no name is that long, and a search takes longer the longer it is.
 */
export const nameSearch = z
  .string()
  .optional()
  .default('')
  .transform(text => text.slice(0, 64));

// generate SSL certs for the https server
export async function getSSLKeys(dataPath: string) {
  const certsPath = path.join(dataPath, soft.WEB_CERTS_DATA);
  let certData;
  const now = Date.now();

  // read cert data from json file
  if (fs.existsSync(certsPath)) {
    try {
      certData = JSON.parse(fs.readFileSync(certsPath, 'utf8'));

      // make sure the cert is not expired
      if (certData.expires < now) certData = undefined;
      // and that it parses: an earlier build could write a bad serial
      else new crypto.X509Certificate(certData.keys.certificate);
    } catch {
      // bad json or a certificate that doesn't parse: make a new one
      certData = undefined;
    }
  }

  // otherwise generate it
  if (!certData) {
    // expires in half the real duration time
    const days = 360;
    const expires = now + (days / 2) * 24 * 60 * 60 * 1000;
    try {
      const keys = createSelfSignedCertificate({
        days,
        altNames: ['localhost', '127.0.0.1', os.hostname()],
      });
      certData = { keys, expires, new: false };

      fs.writeFileSync(certsPath, JSON.stringify(certData));
      certData.new = true;
    } catch {
      // the data folder can't be written to
    }
  }

  return certData;
}

// generate a session secret for the cookies
export function getSessionSecret(dataPath: string) {
  const tokenPath = path.join(dataPath, soft.WEB_SESSION_TOKEN);
  const secretSize = 64;
  let secret;
  // read secret from file
  if (fs.existsSync(tokenPath)) {
    try {
      secret = fs.readFileSync(tokenPath, 'utf8');
    } catch {
      // nothing to do here - probably file is a folder or something
    }
  }

  if (!secret) {
    // generate a new secret
    const buf = Buffer.alloc(secretSize);
    secret = crypto.randomFillSync(buf).toString('hex');
    try {
      // write secret to file
      fs.writeFileSync(tokenPath, secret);
    } catch {
      // nothing to do here - maybe missing perms?
    }
  }

  return secret;
}

/**
 * Race an event listener against a timeout. Subscribes to `event` on
 * `emitter`, invoking `check` on every emission. Resolves with the first
 * truthy return value from `check`, or `false` after `ms` milliseconds.
 * Cleans up the listener in both cases.
 */
export function waitForEvent<T, Args extends unknown[] = unknown[]>(
  emitter: EventEmitter,
  event: string,
  check: (...args: Args) => T | false | undefined,
  ms = 5000,
): Promise<T | false> {
  return new Promise<T | false>(resolve => {
    const timer = setTimeout(() => {
      emitter.off(event, listener);
      resolve(false);
    }, ms);

    function listener(...args: Args) {
      const result = check(...args);
      if (result) {
        clearTimeout(timer);
        emitter.off(event, listener);
        resolve(result);
      }
    }

    emitter.on(event, listener);
  });
}
