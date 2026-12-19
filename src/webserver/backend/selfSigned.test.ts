import { X509Certificate } from 'node:crypto';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { createSelfSignedCertificate } from './selfSigned';

describe('createSelfSignedCertificate', () => {
  it('makes a certificate that signs itself, for its names, for its days', () => {
    const { certificate } = createSelfSignedCertificate({
      altNames: ['localhost', '127.0.0.1', 'example-host'],
      days: 360,
    });
    const cert = new X509Certificate(certificate);

    expect(cert.verify(cert.publicKey)).toBe(true);
    expect(cert.subject).toBe('CN=omegga');
    expect(cert.checkHost('localhost')).toBe('localhost');
    expect(cert.checkHost('example-host')).toBe('example-host');
    expect(cert.checkIP('127.0.0.1')).toBe('127.0.0.1');
    expect(cert.checkHost('elsewhere.example')).toBeUndefined();

    const days =
      (Date.parse(cert.validTo) - Date.parse(cert.validFrom)) / 86_400_000;
    expect(Math.round(days)).toBe(360);
    expect(Date.parse(cert.validFrom)).toBeLessThanOrEqual(Date.now());
  });

  it('always writes a serial that parses', () => {
    // a 0x00 first byte made about 1 in 256 serials non-minimal DER
    for (let i = 0; i < 1000; i++) {
      const { certificate } = createSelfSignedCertificate({ days: 1 });
      const serial = new X509Certificate(certificate).serialNumber;
      expect(serial).toMatch(/^[4-7][0-9A-F]{31}$/);
    }
  });

  it('serves https that a client trusting it accepts', async () => {
    const { certificate, serviceKey } = createSelfSignedCertificate({
      days: 1,
    });
    const server = https.createServer(
      { cert: certificate, key: serviceKey },
      (_req, res) => res.end('ok'),
    );
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const body = await new Promise<string>((resolve, reject) => {
        https
          .get(
            {
              host: '127.0.0.1',
              port,
              ca: certificate,
              servername: 'localhost',
            },
            res => {
              let data = '';
              res.on('data', chunk => (data += chunk));
              res.on('end', () => resolve(data));
            },
          )
          .on('error', reject);
      });
      expect(body).toBe('ok');
    } finally {
      server.close();
    }
  });
});
