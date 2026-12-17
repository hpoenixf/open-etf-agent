import { resolve } from 'node:path';
import { errorCode, object, readSuiteJson } from './boundary.mts';
import { openResearchTemplates, submitResearchTemplateRun } from './templates.mts';
import { RESEARCH_TEMPLATE_EXAMPLES } from './template-examples.mts';

const HELP = `Research templates: immutable project-local request versions.
Usage: npm run research:template -- COMMAND --project DIR [options]
  list
  examples
  create --id ID --file TEMPLATE_JSON
  edit --id ID --revision N --file TEMPLATE_JSON
  read|history|export --id ID [--revision N (read/export only)]
  copy --id ID --new-id NEW_ID [--revision N] [--name NAME]
  disable|enable --id ID --revision N
  import --id NEW_ID --file EXPORTED_JSON
  preview --id ID [--revision N] --values PARAMETER_JSON
  submit --run ID --preview PREVIEW_JSON --manifest SHA256_OR_none --confirm-preview SHA256
         [--as-method] [--approve-provider --approve-data --approve-cost]

--as-method pins the current template and preview to one ordinary source-backed
report Run. It requires report capability and does not allow Child execution.
Preview writes no Run and calls no provider. Inspect its question before submit.
Redirect preview/export JSON to a file explicitly. Submit creates an ordinary Run;
use the existing research CLI to inspect/work it. No schedule or tool grant is created.
Export contains one selected immutable version; import creates revision 1 under a new ID.
`;
const specifications: Record<string, string[]> = {
  list: ['project'],
  examples: ['project'],
  create: ['project', 'id', 'file'],
  edit: ['project', 'id', 'revision', 'file'],
  read: ['project', 'id', 'revision?'],
  history: ['project', 'id'],
  export: ['project', 'id', 'revision?'],
  copy: ['project', 'id', 'new-id', 'revision?', 'name?'],
  disable: ['project', 'id', 'revision'],
  enable: ['project', 'id', 'revision'],
  import: ['project', 'id', 'file'],
  preview: ['project', 'id', 'revision?', 'values'],
  submit: [
    'project',
    'run',
    'preview',
    'manifest',
    'confirm-preview',
    'as-method?',
    'approve-provider?',
    'approve-data?',
    'approve-cost?'
  ]
};
function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
export async function runResearchTemplateCli(
  args: string[],
  { stdout = process.stdout, stderr = process.stderr } = {}
) {
  try {
    if (!args.length || (args.length === 1 && ['help', '--help'].includes(args[0]))) {
      stdout.write(HELP);
      return 0;
    }
    const [command, ...rest] = args,
      spec = specifications[command];
    if (!Object.hasOwn(specifications, command) || !spec) fail('TEMPLATE_CLI_COMMAND');
    const options: Record<string, string> = Object.create(null),
      allowed = spec.map((key) => key.replace(/\?$/, ''));
    for (let index = 0; index < rest.length; index++) {
      if (!rest[index].startsWith('--')) fail('TEMPLATE_CLI_OPTIONS');
      const key = rest[index].slice(2);
      if (!allowed.includes(key) || Object.hasOwn(options, key)) fail('TEMPLATE_CLI_OPTIONS');
      if (key.startsWith('approve-') || key === 'as-method') options[key] = 'true';
      else {
        const value = rest[++index];
        if (!value || value.startsWith('--')) fail('TEMPLATE_CLI_OPTIONS');
        options[key] = value;
      }
    }
    if (spec.filter((key) => !key.endsWith('?')).some((key) => !Object.hasOwn(options, key)))
      fail('TEMPLATE_CLI_OPTIONS');
    const projectDir = resolve(options.project),
      store = await openResearchTemplates({ projectDir });
    const revision = options.revision === undefined ? undefined : Number(options.revision);
    const emit = (value: unknown) => stdout.write(JSON.stringify(value, null, 2) + '\n');
    if (command === 'list') emit({ items: await store.list() });
    else if (command === 'examples') {
      const items = [];
      for (const example of RESEARCH_TEMPLATE_EXAMPLES) {
        try {
          items.push(await store.read(example.id));
        } catch (error) {
          if (errorCode(error) !== 'TEMPLATE_NOT_FOUND') throw error;
          items.push(await store.save(example));
        }
      }
      emit({ items });
    } else if (command === 'create' || command === 'edit')
      emit(
        await store.save({
          id: options.id,
          template: await readSuiteJson(resolve(options.file), 16000),
          ...(command === 'edit' ? { expectedRevision: revision } : {})
        })
      );
    else if (command === 'read') emit(await store.read(options.id, revision));
    else if (command === 'history') emit({ items: await store.history(options.id) });
    else if (command === 'export') emit(await store.export({ id: options.id, revision }));
    else if (command === 'copy')
      emit(
        await store.copy({ id: options.id, revision, newId: options['new-id'], name: options.name })
      );
    else if (command === 'disable' || command === 'enable')
      emit(
        await store.setEnabled({
          id: options.id,
          expectedRevision: Number(options.revision),
          enabled: command === 'enable'
        })
      );
    else if (command === 'import')
      emit(
        await store.import({
          id: options.id,
          document: await readSuiteJson(resolve(options.file), 32768)
        })
      );
    else if (command === 'preview')
      emit(
        await store.preview({
          id: options.id,
          revision,
          parameters: await readSuiteJson(resolve(options.values), 16000)
        })
      );
    else if (command === 'submit') {
      const preview = await readSuiteJson(resolve(options.preview), 32768);
      if (!object(preview) || options['confirm-preview'] !== preview.sha256)
        fail('TEMPLATE_PREVIEW_CONFIRMATION_REQUIRED');
      const result = await submitResearchTemplateRun({
        projectDir,
        runId: options.run,
        preview,
        asMethod: options['as-method'] === 'true',
        sourceManifestSha256: options.manifest === 'none' ? null : options.manifest,
        authorization: {
          providerApproved: options['approve-provider'] === 'true',
          dataApproved: options['approve-data'] === 'true',
          costApproved: options['approve-cost'] === 'true'
        }
      });
      if (!result.run) fail('TEMPLATE_CLI_FAILED');
      emit({
        runId: result.definition.runId,
        status: result.run.status,
        question: result.definition.question,
        ...(result.definition.researchMethod
          ? { researchMethod: result.definition.researchMethod }
          : {}),
        template: { id: preview.id, revision: preview.revision, sha256: preview.templateSha256 },
        sourceManifestSha256: result.definition.sourceManifestSha256
      });
    }
    return 0;
  } catch (error) {
    const observed = errorCode(error);
    const code = observed && /^[A-Z0-9_]{1,80}$/.test(observed) ? observed : 'TEMPLATE_CLI_FAILED';
    stderr.write(JSON.stringify({ error: code }) + '\n');
    return 1;
  }
}
