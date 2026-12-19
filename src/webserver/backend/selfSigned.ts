/*
  A self-signed certificate for the web UI, made with node:crypto alone, so
  https needs no openssl binary. node can sign but not build certificates, so
  the X.509 structure is written out as DER here: just the fields a TLS
  server certificate needs.
*/

import { generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import net from 'node:net';

const length = (n: number) => {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
};

const tlv = (tag: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
};

const sequence = (...parts: Buffer[]) => tlv(0x30, ...parts);
const set = (...parts: Buffer[]) => tlv(0x31, ...parts);
const explicit = (n: number, ...parts: Buffer[]) => tlv(0xa0 + n, ...parts);
const octets = (buf: Buffer) => tlv(0x04, buf);
const utf8 = (s: string) => tlv(0x0c, Buffer.from(s, 'utf8'));

const objectId = (dotted: string) => {
  const [a, b, ...rest] = dotted.split('.').map(Number);
  const out = [40 * a + b];
  for (const n of rest) {
    const bytes = [n & 0x7f];
    for (let v = n >>> 7; v > 0; v >>>= 7) bytes.unshift((v & 0x7f) | 0x80);
    out.push(...bytes);
  }
  return tlv(0x06, Buffer.from(out));
};

// DER integers are signed: a leading high bit needs a zero byte in front
const integer = (buf: Buffer) =>
  tlv(0x02, buf[0] & 0x80 ? Buffer.concat([Buffer.from([0]), buf]) : buf);

// UTCTime until 2050, GeneralizedTime after, as RFC 5280 asks
const time = (d: Date) => {
  const s = d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z';
  return d.getUTCFullYear() < 2050
    ? tlv(0x17, Buffer.from(s.slice(2)))
    : tlv(0x18, Buffer.from(s));
};

const altName = (name: string) =>
  net.isIPv4(name)
    ? tlv(0x87, Buffer.from(name.split('.').map(Number)))
    : tlv(0x82, Buffer.from(name, 'ascii'));

export interface SelfSignedOptions {
  commonName?: string;
  /** host names and IPv4 addresses the certificate is for */
  altNames?: string[];
  days: number;
}

/** PEM certificate and key, as the web UI's https server takes them */
export interface SelfSignedCertificate {
  certificate: string;
  serviceKey: string;
}

export function createSelfSignedCertificate({
  commonName = 'omegga',
  altNames = ['localhost', '127.0.0.1'],
  days,
}: SelfSignedOptions): SelfSignedCertificate {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  const name = sequence(set(sequence(objectId('2.5.4.3'), utf8(commonName))));
  const algorithm = sequence(objectId('1.2.840.10045.4.3.2')); // ecdsa-with-SHA256

  // a minute back, so a client whose clock is slightly behind accepts it
  const notBefore = new Date(Date.now() - 60_000);
  const notAfter = new Date(notBefore.getTime() + days * 86_400_000);
  // positive, and with a non-zero first byte so the DER integer is minimal
  // (a leading 0x00 before a byte below 0x80 is rejected as bad padding)
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x40;

  const extensions = explicit(
    3,
    sequence(
      sequence(objectId('2.5.29.19'), octets(sequence())), // not a CA
      sequence(
        objectId('2.5.29.17'), // subjectAltName
        octets(sequence(...[...new Set(altNames)].map(altName))),
      ),
      sequence(
        objectId('2.5.29.37'), // extKeyUsage: serverAuth
        octets(sequence(objectId('1.3.6.1.5.5.7.3.1'))),
      ),
    ),
  );

  const tbs = sequence(
    explicit(0, integer(Buffer.from([2]))), // v3
    integer(serial),
    algorithm,
    name,
    sequence(time(notBefore), time(notAfter)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    extensions,
  );
  const signature = sign('sha256', tbs, privateKey);
  const der = sequence(tbs, algorithm, tlv(0x03, Buffer.from([0]), signature));

  const base64 = der.toString('base64').match(/.{1,64}/g) ?? [];
  return {
    certificate: `-----BEGIN CERTIFICATE-----\n${base64.join('\n')}\n-----END CERTIFICATE-----\n`,
    serviceKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}
