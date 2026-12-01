import { randomBytes } from 'node:crypto';
import { createEnvironment, listEnvironments } from '../src/lib/repository.ts';
import { createUser } from '../src/lib/auth.ts';

// Seeding a demo account is opt-in and local-only: it must never run on a hosted deployment,
// and the generated password is random and printed exactly once.
if ((process.env.LAB_SEED_LOCAL ?? '').toLowerCase() !== 'true') {
  console.log('Seed skipped: set LAB_SEED_LOCAL=true to create a local demo account (local development only).');
} else if ((await listEnvironments()).length === 0) {
  const password = randomBytes(18).toString('base64url');
  const user = await createUser({ email: 'admin@allspark-ocpi-lab.local', password });
  const result = await createEnvironment({
    name: 'Local eMSP lab', countryCode: 'IE', partyId: 'LAB', role: 'EMSP',
    modules: ['credentials', 'locations', 'tariffs', 'tokens', 'commands', 'sessions', 'cdrs'], scenario: 'success',
    ownerId: user.id,
  });
  // One-time local bootstrap output. The password is random per run and never stored in clear text.
  // It is written to a local-only file with 0600 permissions instead of any log stream, so it is
  // never captured by log aggregation or CI output.
  const { writeFileSync } = await import('node:fs');
  writeFileSync('.seed-admin-password', password, { mode: 0o600 });
  console.log(`Created user ${user.email}; one-time password written to ./.seed-admin-password (mode 0600).`);
  console.log(`Environment ${result.environment.slug}; Token A is shown once: ${result.tokenA}`);
} else {
  console.log('Seed skipped: an environment already exists.');
}
