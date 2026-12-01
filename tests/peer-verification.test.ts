import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

process.env.DATABASE_URL = 'postgresql://unused';
process.env.LAB_MASTER_KEY = '4b658ef21ebfe31d30e6a939d6f6b64e082e3e263417c4f18ab440a54488ffcf';
process.env.LAB_PUBLIC_URL = 'http://localhost:3000';
process.env.LAB_ADMIN_SECRET = 'local-development-only';
process.env.LAB_ALLOW_PRIVATE_CALLBACKS = 'true';

test('verifies symmetric OCPI 2.2.1 discovery and credentials endpoint', async () => {
  let base = '';
  let versionDetailsCalls = 0;
  const server = http.createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.url === '/versions') return response.end(JSON.stringify({ data: [{ version: '2.2.1', url: `${base}/2.2.1` }] }));
    if (request.url === '/2.2.1') {
      versionDetailsCalls += 1;
      // OCPI discovery endpoints are unauthenticated: a Token B header must not be required.
      assert.equal(request.headers.authorization, undefined);
      return response.end(JSON.stringify({ data: { version: '2.2.1', endpoints: [
        { identifier: 'credentials', role: 'RECEIVER', url: `${base}/2.2.1/credentials` },
        { identifier: 'locations', role: 'SENDER', url: `${base}/2.2.1/locations` },
      ] } }));
    }
    response.statusCode = 404; response.end('{}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  base = `http://127.0.0.1:${address.port}`;
  try {
    const { verifyPeer } = await import('../src/lib/peer-verification.ts');
    const result = await verifyPeer('synthetic-token-b', `${base}/versions`);
    assert.equal(result.versionUrl, `${base}/2.2.1`);
    assert.equal(result.endpoints.length, 2);
    assert.equal(versionDetailsCalls, 1);
  } finally { server.close(); }
});

test('blocks private destinations unless the local-only switch is explicit', async () => {
  // config() is cached per process, so the strict (private callbacks disabled) behavior
  // is verified in a fresh child process.
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
    process.env.DATABASE_URL = 'postgresql://unused';
    process.env.LAB_MASTER_KEY = '4b658ef21ebfe31d30e6a939d6f6b64e082e3e263417c4f18ab440a54488ffcf';
    process.env.LAB_PUBLIC_URL = 'http://localhost:3000';
    process.env.LAB_ADMIN_SECRET = 'local-development-only';
    const { assertSafeDestination } = await import('./src/lib/deliveries.ts');
    try { await assertSafeDestination('http://192.168.1.10:3000/callback'); console.log('ALLOWED'); }
    catch (error) { console.log(String(error)); }
  `], { cwd: process.cwd(), encoding: 'utf8' });
  assert.match(out, /destination_not_allowed/);
});
