// Optional operator launcher. Requires the official bao CLI and an existing
// least-privilege session. It never logs in or retargets a provider.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const [mount, path, ...args] = process.argv.slice(2);
const deny = (code, hint) => {
  process.stderr.write(hint + '\n');
  process.exitCode = code;
};
if (
  !/^[A-Za-z0-9_-]+$/.test(mount ?? '') ||
  !/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(path ?? '') ||
  args[0] !== 'run' ||
  !['ask', 'work'].includes(args[1]) ||
  args.includes('--key-stdin')
) {
  deny(2, 'Usage: node src/openbao-byok-cli.mjs MOUNT RELATIVE_PATH run ask|work [options]');
} else {
  let trustedHttps;
  try {
    const address = new URL(process.env.BAO_ADDR ?? '');
    trustedHttps =
      address.protocol === 'https:' &&
      !address.username &&
      !address.password &&
      !address.search &&
      !address.hash;
  } catch {
    trustedHttps = false;
  }
  if (
    !trustedHttps ||
    process.env.BAO_SKIP_VERIFY ||
    process.env.VAULT_SKIP_VERIFY ||
    process.env.BAO_AGENT_ADDR ||
    process.env.VAULT_AGENT_ADDR
  ) {
    deny(2, 'Set BAO_ADDR to your trusted HTTPS OpenBao address; keep verification enabled.');
  } else {
    const result = spawnSync('bao', ['kv', 'get', '-mount=' + mount, '-field=value', path], {
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 15000,
      maxBuffer: 8192
    });
    try {
      if (result.error || result.status !== 0 || !result.stdout?.byteLength) {
        deny(1, 'No authorized OpenBao credential; research not started.');
      } else {
        const cli = fileURLToPath(new URL('./research-cli.mjs', import.meta.url));
        const childEnv = { ...process.env };
        // A provider process does not need the vault token used by the launcher.
        delete childEnv.BAO_TOKEN;
        delete childEnv.VAULT_TOKEN;
        const run = spawnSync(process.execPath, [cli, ...args, '--key-stdin'], {
          env: childEnv,
          input: result.stdout,
          stdio: ['pipe', 'inherit', 'inherit']
        });
        process.exitCode = run.status ?? 1;
      }
    } finally {
      result.stdout?.fill(0);
      result.stderr?.fill(0);
    }
  }
}
