import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const [account, publicOrigin] = process.argv.slice(2);
const token = process.env.CLOUDFLARE_API_TOKEN;
const worker = 'delivery-ndr-reference';
if (!/^[a-f0-9]{32}$/.test(account ?? '') || !publicOrigin || !token) {
  throw new Error('The deployment requires an account ID, public Worker URL and Cloudflare build token.');
}

const api = 'https://api.cloudflare.com/client/v4/accounts/' + account + '/workers';
const deployments = '/scripts/' + worker + '/deployments';
const latest = '/workers/' + worker + '/versions/latest';

async function cloud(path, method = 'GET', body) {
  const response = await fetch(api + path, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000)
  });
  const data = await response.json();
  if (!response.ok || !data.success) {
    const codes = data.errors?.map(({ code }) => code).join(', ') || 'none';
    throw new Error(`Cloudflare ${method} ${path} returned ${response.status} (error codes: ${codes})`);
  }
  return data.result;
}

async function activeVersion() {
  const state = await cloud(deployments);
  const versions = state.deployments?.[0]?.versions;
  if (versions?.length !== 1 || versions[0].percentage !== 100 || !versions[0].version_id) {
    throw new Error('Expected exactly one active version at 100% traffic.');
  }
  return versions[0].version_id;
}

async function healthy(attempts) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await fetch(new URL('/healthz', publicOrigin), { signal: AbortSignal.timeout(8_000) });
      if (response.ok && (await response.json()).automation_configured === true) return true;
    } catch {
      // Retry short-lived route and network failures.
    }
    if (attempt + 1 < attempts) await delay(4000);
  }
  return false;
}

const deploy = (version) => cloud(deployments, 'POST', {
  strategy: 'percentage',
  versions: [{ version_id: version, percentage: 100 }]
});

const previous = await activeVersion();
if (!await healthy(3)) throw new Error('The current version is unhealthy. Release cancelled.');
console.log('Inheriting encrypted bindings from active version', previous);
const releaseTag = 'git-' + execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim();
execFileSync('npx', ['--yes', 'wrangler@4.92.0', 'versions', 'upload', '--tag', releaseTag], {
  stdio: ['ignore', 'inherit', 'inherit'],
  env: { ...process.env, CI: 'true' },
  timeout: 120_000
});

const uploaded = await cloud(latest);
if (uploaded.annotations?.['workers/tag'] !== releaseTag || !uploaded.id) {
  throw new Error('Latest upload does not match this Git build. No deployment attempted.');
}
if (await activeVersion() !== previous) throw new Error('Production changed during upload. No deployment attempted.');

const restored = await cloud(latest, 'PATCH', {
  env: Object.fromEntries(
    ['STORE_SECRET', 'OPS_PASSWORD'].map(name => [name, { type: 'inherit', version_id: previous }])
  )
});
if (!restored.id || restored.id === uploaded.id || await activeVersion() !== previous) {
  throw new Error('Cannot verify the staged release. No deployment attempted.');
}
console.log('Staged version with inherited bindings', restored.id);
await deploy(restored.id);
await delay(12_000);
if (!await healthy(6)) {
  if (await activeVersion() === restored.id) await deploy(previous);
  throw new Error('The new release did not pass its pilot health check. Restored the previous deployment if still active.');
}
if (await activeVersion() !== restored.id) throw new Error('The validated version is no longer the active deployment.');
console.log('Production deployment healthy', restored.id);
