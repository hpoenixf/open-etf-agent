import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {inspectSkillPackage, checkSkillPackage, openSkillPackageStore} from './skill-packages.mjs';

export const SKILL_PACKAGE_HELP = `Local Skill package management (data only; no scripts executed)

  node src/skill-package-cli.mjs inspect --source DIR
  node src/skill-package-cli.mjs check --source DIR
  node src/skill-package-cli.mjs install --store DIR --source PACKAGE
  node src/skill-package-cli.mjs list --store DIR
  node src/skill-package-cli.mjs lock --store DIR
  node src/skill-package-cli.mjs enable --store DIR --id PACKAGE --version X.Y.Z
  node src/skill-package-cli.mjs upgrade --store DIR --source PACKAGE --expected-version X.Y.Z
  node src/skill-package-cli.mjs rollback --store DIR --id PACKAGE [--version X.Y.Z]
  node src/skill-package-cli.mjs disable --store DIR --id PACKAGE
  node src/skill-package-cli.mjs catalog --store DIR
  node src/skill-package-cli.mjs read --store DIR --skill PACKAGE/SKILL [--resource PATH]

Mutations optionally accept --expected-generation N. Install stays disabled until
an explicit enable. Every selected version is content-locked; upgrades are explicit.
Discovery reads package.json metadata only; full validation happens at installation.
`;
const fail = code => {throw Object.assign(new Error(code), {code});};
const mutations = new Set(['install', 'enable', 'upgrade', 'rollback', 'disable']);
const specifications = {
  inspect: {required: ['source']}, check: {required: ['source']}, install: {required: ['store', 'source']}, list: {required: ['store']}, lock: {required: ['store']},
  enable: {required: ['store', 'id', 'version']}, upgrade: {required: ['store', 'source', 'expected-version']},
  rollback: {required: ['store', 'id'], optional: ['version']}, disable: {required: ['store', 'id']},
  catalog: {required: ['store']}, read: {required: ['store', 'skill'], optional: ['resource']}
};
export function parseSkillPackageArguments(args) {
  if (!args.length || args.length === 1 && ['help', '-h', '--help'].includes(args[0])) return {help: true};
  const [command, ...rest] = args, spec = specifications[command];
  if (!spec) fail('SKILL_PACKAGE_CLI_COMMAND_INVALID');
  const allowed = new Set([...spec.required, ...(spec.optional ?? []), ...(mutations.has(command) ? ['expected-generation'] : [])]), options = {};
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i]?.slice(2), value = rest[i + 1];
    if (!rest[i].startsWith('--') || !allowed.has(name) || Object.hasOwn(options, name) || !value || value.startsWith('--') || value.includes('\0')) fail('SKILL_PACKAGE_CLI_ARGUMENT_INVALID');
    options[name] = value;
  }
  if (spec.required.some(name => !options[name])) fail('SKILL_PACKAGE_CLI_ARGUMENT_REQUIRED');
  if (options['expected-generation'] !== undefined && (!/^(0|[1-9]\d*)$/.test(options['expected-generation']) || !Number.isSafeInteger(Number(options['expected-generation'])))) fail('SKILL_PACKAGE_GENERATION_INVALID');
  return {command, options};
}
export async function runSkillPackageCli(args, {stdout = process.stdout, stderr = process.stderr} = {}) {
  let store;
  try {
    const parsed = parseSkillPackageArguments(args);
    if (parsed.help) {stdout.write(SKILL_PACKAGE_HELP); return 0;}
    const {command, options: o} = parsed;
    let result;
    if (command === 'inspect') result = await inspectSkillPackage({directory: resolve(o.source)});
    else if (command === 'check') result = await checkSkillPackage({directory: resolve(o.source)});
    else {
      store = await openSkillPackageStore({directory: resolve(o.store), create: command === 'install', readOnly: !mutations.has(command)});
      const expectedGeneration = o['expected-generation'] === undefined ? undefined : Number(o['expected-generation']);
      if (command === 'install') result = await store.install({source: resolve(o.source), expectedGeneration});
      else if (command === 'upgrade') result = await store.upgrade({source: resolve(o.source), expectedVersion: o['expected-version'], expectedGeneration});
      else if (['enable', 'rollback', 'disable'].includes(command)) result = await store[command]({id: o.id, version: o.version, expectedGeneration});
      else if (command === 'list') result = await store.list();
      else if (command === 'lock') result = store.lock();
      else {
        const catalog = await store.catalog();
        result = command === 'catalog' ? {skills: catalog.list(), diagnostics: catalog.diagnostics} :
          o.resource === undefined ? await catalog.read(o.skill) : await catalog.resource(o.skill, o.resource);
      }
    }
    stdout.write(JSON.stringify(result) + '\n'); return 0;
  } catch (error) {
    const code = typeof error?.code === 'string' && /^SKILL_PACKAGE_[A-Z_]{1,70}$/.test(error.code) ? error.code : 'SKILL_PACKAGE_UNAVAILABLE';
    stderr.write(JSON.stringify({error: code}) + '\n'); return 1;
  } finally {store?.close();}
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = await runSkillPackageCli(process.argv.slice(2));
