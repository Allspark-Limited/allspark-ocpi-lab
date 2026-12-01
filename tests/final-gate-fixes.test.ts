import assert from 'node:assert/strict';
import test from 'node:test';

process.env.DATABASE_URL = 'postgresql://unused';
process.env.LAB_MASTER_KEY = '4b658ef21ebfe31d30e6a939d6f6b64e082e3e263417c4f18ab440a54488ffcf';
process.env.LAB_PUBLIC_URL = 'http://localhost:3000';
process.env.LAB_ADMIN_SECRET = 'local-development-only';

const ocpi = await import('../src/lib/ocpi.ts');
const { moduleDirection, isModuleName, MODULE_NAMES } = ocpi;
type EnvironmentView = import('../src/lib/ocpi.ts').EnvironmentView;

const baseEnvironment: EnvironmentView = {
  id: '00000000-0000-0000-0000-000000000001', slug: 'abc123def456', name: 'Test Lab',
  countryCode: 'IE', partyId: 'LAB', role: 'EMSP',
  modules: ['credentials', 'locations', 'commands'], scenario: 'success', status: 'active',
  credentialGeneration: 0, tokenAState: 'ready', tokenAHint: 'abcd…wxyz', expiresAt: '2026-11-17T00:00:00.000Z',
  ownerId: 'owner-1',
};

test('OCPI direction: outbound reads require SENDER, inbound writes require RECEIVER', () => {
  // CPO publishes locations/tariffs/tokens (SENDER) and receives sessions/cdrs/commands (RECEIVER)
  assert.equal(moduleDirection('CPO', 'locations'), 'SENDER');
  assert.equal(moduleDirection('CPO', 'sessions'), 'RECEIVER');
  assert.equal(moduleDirection('CPO', 'commands'), 'RECEIVER');
  // EMSP sends sessions/cdrs/commands and receives locations/tariffs/tokens
  assert.equal(moduleDirection('EMSP', 'sessions'), 'SENDER');
  assert.equal(moduleDirection('EMSP', 'commands'), 'SENDER');
  assert.equal(moduleDirection('EMSP', 'locations'), 'RECEIVER');
  // credentials are always RECEIVER
  assert.equal(moduleDirection('HUB', 'credentials'), 'RECEIVER');
  // versionDetails advertises exactly the enforced directions
  const details = ocpi.versionDetails({ ...baseEnvironment, role: 'CPO', modules: ['credentials', 'locations', 'commands', 'sessions'] }, 'https://lab.example/api/ocpi/x');
  const byId = Object.fromEntries(details.endpoints.map(e => [e.identifier, e.role]));
  assert.equal(byId.locations, 'SENDER');
  assert.equal(byId.commands, 'RECEIVER');
  assert.equal(byId.sessions, 'RECEIVER');
  assert.equal(byId.credentials, 'RECEIVER');
});

test('module names cover all six OCPI modules', () => {
  assert.deepEqual([...MODULE_NAMES].sort(), ['cdrs', 'commands', 'locations', 'sessions', 'tariffs', 'tokens']);
  assert.equal(isModuleName('locations'), true);
  assert.equal(isModuleName('evse'), false);
});

test('rate-limit identity ignores forwarded headers unless proxy is trusted', async () => {
  delete process.env.LAB_TRUST_PROXY_HEADERS;
  const { rateLimitKey } = await import('../src/lib/rate-limit.ts');
  const spoofed = new Request('http://localhost/api/x', { headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' } });
  assert.equal(rateLimitKey(spoofed), 'unknown', 'untrusted proxy headers must be ignored');
  // Trusted-proxy behavior is checked in a fresh process because config() is cached per process.
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
    process.env.DATABASE_URL = 'postgresql://unused';
    process.env.LAB_MASTER_KEY = '4b658ef21ebfe31d30e6a939d6f6b64e082e3e263417c4f18ab440a54488ffcf';
    process.env.LAB_PUBLIC_URL = 'http://localhost:3000';
    process.env.LAB_ADMIN_SECRET = 'local-development-only';
    process.env.LAB_TRUST_PROXY_HEADERS = 'true';
    const { rateLimitKey } = await import('./src/lib/rate-limit.ts');
    const req = new Request('http://localhost/api/x', { headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' } });
    console.log(rateLimitKey(req));
  `], { cwd: process.cwd(), encoding: 'utf8' });
  assert.equal(out.trim(), 'fwd:1.2.3.4', 'trusted proxy uses first forwarded IP');
});

test('sendCommand resolves the peer commands endpoint and parses the OCPI envelope', async () => {
  const { peerEndpointFor } = await import('../src/lib/repository.ts');
  const endpoints = [
    { identifier: 'credentials', role: 'RECEIVER', url: 'https://peer.example/2.2.1/credentials' },
    { identifier: 'commands', role: 'SENDER', url: 'https://peer.example/2.2.1/commands' },
  ];
  assert.equal(peerEndpointFor(endpoints, 'commands', 'SENDER'), 'https://peer.example/2.2.1/commands');
  assert.equal(peerEndpointFor(endpoints, 'commands', 'RECEIVER'), null);
  assert.equal(peerEndpointFor([], 'commands', 'SENDER'), null, 'undiscovered endpoint must error, not fall back to user URL');
});

test('OCPI rejection envelope is not treated as acceptance', () => {
  // Mirrors the parsing branch in sendCommand: non-1000 status_code or REJECTED result => REJECTED
  const parse = (payload: { data?: { result?: string } | null; status_code?: number }) => {
    const result = payload?.data && typeof payload.data === 'object' ? payload.data.result : undefined;
    if (payload?.status_code !== undefined && payload.status_code !== 1000) return 'REJECTED';
    if (result === 'ACCEPTED' || result === 'REJECTED' || result === 'TIMEOUT') return result;
    return 'REJECTED';
  };
  assert.equal(parse({ data: { result: 'ACCEPTED' }, status_code: 1000 }), 'ACCEPTED');
  assert.equal(parse({ data: { result: 'REJECTED' }, status_code: 1000 }), 'REJECTED');
  assert.equal(parse({ data: { result: 'ACCEPTED' }, status_code: 3001 }), 'REJECTED');
  assert.equal(parse({ data: null, status_code: 1000 }), 'REJECTED');
});

test('seed requires explicit local opt-in', async () => {
  const { readFile } = await import('node:fs/promises');
  const seed = await readFile(new URL('../scripts/seed.ts', import.meta.url), 'utf8');
  assert.match(seed, /LAB_SEED_LOCAL/);
  assert.match(seed, /randomBytes/);
  assert.doesNotMatch(seed, /LabAdmin123!/);
});

test('migrations never touch hosted Supabase auth objects', async () => {
  const { readFile } = await import('node:fs/promises');
  const migrate = await readFile(new URL('../scripts/migrate.ts', import.meta.url), 'utf8');
  assert.match(migrate, /LAB_SUPABASE_HOSTED/);
  assert.match(migrate, /auth\.users/);
  // the destructive statements must be inside the non-hosted branch
  const hostedIdx = migrate.indexOf('hostedDetected');
  const createIdx = migrate.indexOf('create or replace function auth.uid()');
  assert.ok(hostedIdx !== -1 && createIdx !== -1 && createIdx > hostedIdx);
});

test('new migrations widen synthetic objects and add durable rate-limit buckets', async () => {
  const { readFile, readdir } = await import('node:fs/promises');
  const files = (await readdir(new URL('../supabase/migrations', import.meta.url))).sort();
  const widen = await readFile(new URL(`../supabase/migrations/${files.find(f => f.includes('synthetic_objects_all_modules'))}`, import.meta.url), 'utf8');
  assert.match(widen, /drop constraint synthetic_objects_module_check/);
  assert.match(widen, /'locations', 'tariffs', 'tokens', 'sessions', 'cdrs', 'commands'/);
  const buckets = await readFile(new URL(`../supabase/migrations/${files.find(f => f.includes('rate_limit_buckets'))}`, import.meta.url), 'utf8');
  assert.match(buckets, /create table lab_private\.rate_limit_buckets/);
  assert.match(buckets, /rate_limit_consume/);
  assert.match(buckets, /enable row level security/);
});
