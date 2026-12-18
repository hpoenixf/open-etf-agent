import type { FrozenTask } from '../research-project/contracts.mts';
import { readdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { ensureSafeDirectory, safeDirectory, publishImmutable } from '../storage/files.mts';
import { errorCode, object, readSuiteJson } from './boundary.mts';

function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const canonical = (value: unknown) =>
  JSON.stringify(value, (_, item) =>
    object(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]])
        )
      : item
  );
const hash = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex');
const hex = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function exact(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (!object(value) || Object.keys(value).sort().join(',') !== [...keys].sort().join(','))
    fail('TEMPLATE_FIELDS');
}
const identifier = (value: unknown): string => {
  if (
    typeof value !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(value) ||
    ['examples', 'import'].includes(value)
  )
    fail('TEMPLATE_ID');
  return value;
};
const revisionNumber = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 256)
    fail('TEMPLATE_REVISION');
  return value;
};
function string(value: unknown, maximum: number, required = false): asserts value is string {
  if (
    typeof value !== 'string' ||
    Buffer.byteLength(value) > maximum ||
    value.includes('\0') ||
    Buffer.from(value).toString('utf8') !== value ||
    (required && !value.trim())
  )
    fail('TEMPLATE_TEXT');
}
const filename = (revision: number) => String(revision).padStart(6, '0') + '.json';
export type TemplateParameter = {
  key: string;
  label: string;
  type: 'text' | 'multiline' | 'date';
  required: boolean;
  default: string;
};
export type ResearchTemplate = {
  name: string;
  description: string;
  enabled: boolean;
  request: string;
  parameters: TemplateParameter[];
};
type TemplateRevision = {
  schemaVersion: 'research-template-revision@1';
  projectId: string;
  id: string;
  revision: number;
  createdAt: number;
  previousSha256: string | null;
  template: ResearchTemplate;
  sha256: string;
};
type PreviewInput = { id: string; revision?: number; parameters?: unknown };
type TemplatePreview = {
  schemaVersion: 'research-template-preview@1';
  projectId: string;
  id: string;
  revision: number;
  templateSha256: string;
  parameters: Record<string, string>;
  question: string;
  sha256: string;
};
function stringDigest(value: unknown): string {
  if (!hex(value)) fail('TEMPLATE_HISTORY');
  return value;
}
const PARAMETER = /{{\s*([a-z][a-z0-9_]{0,31})\s*}}/g;
export const RESEARCH_TEMPLATE_LIMITS = Object.freeze({
  templates: 128,
  revisions: 256,
  parameters: 16,
  requestBytes: 12000
});

/** Request text only. No config, capabilities, provider, tool or schedule fields. */
export function normalizeResearchTemplate(input: unknown): ResearchTemplate {
  exact(input, ['name', 'description', 'enabled', 'request', 'parameters']);
  string(input.name, 180, true);
  string(input.description, 1000);
  string(input.request, 10000, true);
  if (
    typeof input.enabled !== 'boolean' ||
    !Array.isArray(input.parameters) ||
    input.parameters.length > 16
  )
    fail('TEMPLATE_INPUT');
  const names = new Set<string>();
  const parameters = input.parameters.map((parameter: unknown): TemplateParameter => {
    exact(parameter, ['key', 'label', 'type', 'required', 'default']);
    if (
      typeof parameter.key !== 'string' ||
      !/^[a-z][a-z0-9_]{0,31}$/.test(parameter.key) ||
      ['constructor', 'prototype'].includes(parameter.key) ||
      names.has(parameter.key)
    )
      fail('TEMPLATE_PARAMETER');
    names.add(parameter.key);
    string(parameter.label, 160, true);
    string(parameter.default, 6000);
    if (
      (parameter.type !== 'text' && parameter.type !== 'multiline' && parameter.type !== 'date') ||
      typeof parameter.required !== 'boolean'
    )
      fail('TEMPLATE_PARAMETER');
    if (parameter.type === 'date' && parameter.default) validateDate(parameter.default);
    return {
      key: parameter.key,
      label: parameter.label,
      type: parameter.type,
      required: parameter.required,
      default: parameter.default
    };
  });
  const used = [...input.request.matchAll(PARAMETER)].map((match) => match[1]);
  if (
    used.some((key) => !names.has(key)) ||
    [...names].some((key) => !used.includes(key)) ||
    /{{|}}/.test(input.request.replace(PARAMETER, ''))
  )
    fail('TEMPLATE_PLACEHOLDER');
  const normalized = {
    name: input.name,
    description: input.description,
    enabled: input.enabled,
    request: input.request,
    parameters
  };
  if (Buffer.byteLength(canonical(normalized)) > 16000) fail('TEMPLATE_LIMIT');
  return normalized;
}
function validateDate(value: string) {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    fail('TEMPLATE_DATE');
}
function expand(template: ResearchTemplate, supplied: unknown) {
  if (
    !object(supplied) ||
    Object.keys(supplied).some(
      (key) => !template.parameters.some((parameter) => parameter.key === key)
    )
  )
    fail('TEMPLATE_PARAMETER');
  const parameters = Object.fromEntries(
    template.parameters.map((parameter) => {
      const value = Object.hasOwn(supplied, parameter.key)
        ? supplied[parameter.key]
        : parameter.default;
      string(value, 6000, parameter.required);
      if (parameter.type === 'date' && value) validateDate(value);
      return [parameter.key, value];
    })
  );
  if (parameters.start_date && parameters.end_date && parameters.start_date > parameters.end_date)
    fail('TEMPLATE_DATE_RANGE');
  const question = template.request.replace(PARAMETER, (_, key: string) => parameters[key]);
  string(question, RESEARCH_TEMPLATE_LIMITS.requestBytes, true);
  return { parameters, question };
}

/** Immutable project-local template revisions. Reuses Project identity and safe file publication. */
export async function templateStore(projectDir: string, projectId: string) {
  projectDir = await safeDirectory(projectDir);
  const directory = join(projectDir, 'research-templates');
  async function entries() {
    try {
      await safeDirectory(directory);
      const found = await readdir(directory, { withFileTypes: true });
      if (
        found.length > RESEARCH_TEMPLATE_LIMITS.templates ||
        found.some((entry) => !entry.isDirectory() || entry.isSymbolicLink())
      )
        fail('TEMPLATE_STORE');
      return found.map((entry) => identifier(entry.name)).sort();
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return [];
      throw error;
    }
  }
  async function history(id: string): Promise<TemplateRevision[]> {
    identifier(id);
    let folder;
    try {
      await safeDirectory(directory);
      folder = await safeDirectory(join(directory, id));
    } catch (error) {
      if (errorCode(error) === 'ENOENT') fail('TEMPLATE_NOT_FOUND');
      throw error;
    }
    const files = (await readdir(folder, { withFileTypes: true }))
      .filter((entry) => !entry.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (!files.length) fail('TEMPLATE_NOT_FOUND');
    if (files.length > RESEARCH_TEMPLATE_LIMITS.revisions) fail('TEMPLATE_LIMIT');
    const records: TemplateRevision[] = [];
    for (const [index, file] of files.entries()) {
      if (!file.isFile() || file.isSymbolicLink() || file.name !== filename(index + 1))
        fail('TEMPLATE_HISTORY');
      const record = await readSuiteJson(join(folder, file.name), 32768);
      exact(record, [
        'schemaVersion',
        'projectId',
        'id',
        'revision',
        'createdAt',
        'previousSha256',
        'template',
        'sha256'
      ]);
      const { sha256, ...body } = record;
      if (
        body.schemaVersion !== 'research-template-revision@1' ||
        body.projectId !== projectId ||
        body.id !== id ||
        body.revision !== index + 1 ||
        body.previousSha256 !== (records.at(-1)?.sha256 ?? null) ||
        typeof body.createdAt !== 'number' ||
        !Number.isSafeInteger(body.createdAt) ||
        body.createdAt < 0 ||
        sha256 !== hash(body)
      )
        fail('TEMPLATE_HISTORY');
      records.push({
        schemaVersion: body.schemaVersion,
        projectId,
        id,
        revision: index + 1,
        createdAt: body.createdAt,
        previousSha256: records.at(-1)?.sha256 ?? null,
        template: normalizeResearchTemplate(body.template),
        sha256: stringDigest(sha256)
      });
    }
    return records;
  }
  async function read(id: string, revision?: number): Promise<TemplateRevision> {
    const records = await history(id);
    if (revision === undefined) return records[records.length - 1];
    revisionNumber(revision);
    const record = records[revision - 1];
    if (!record) fail('TEMPLATE_REVISION_NOT_FOUND');
    return record;
  }
  async function save({
    id,
    template: input,
    expectedRevision
  }: {
    id: string;
    template: unknown;
    expectedRevision?: number;
  }): Promise<TemplateRevision> {
    identifier(id);
    const template = normalizeResearchTemplate(input);
    let previous: TemplateRevision | null = null;
    try {
      previous = await read(id);
    } catch (error) {
      if (errorCode(error) !== 'TEMPLATE_NOT_FOUND') throw error;
    }
    if (previous ? expectedRevision !== previous.revision : expectedRevision !== undefined)
      fail('TEMPLATE_CONFLICT');
    if (previous && canonical(previous.template) === canonical(template)) return previous;
    const revision = (previous?.revision ?? 0) + 1;
    if (
      revision > RESEARCH_TEMPLATE_LIMITS.revisions ||
      (!previous && (await entries()).length >= RESEARCH_TEMPLATE_LIMITS.templates)
    )
      fail('TEMPLATE_LIMIT');
    const folder = await ensureSafeDirectory(join(directory, id));
    const body = {
      schemaVersion: 'research-template-revision@1' as const,
      projectId,
      id,
      revision,
      createdAt: Date.now(),
      previousSha256: previous?.sha256 ?? null,
      template
    };
    const record = { ...body, sha256: hash(body) };
    try {
      await publishImmutable(folder, filename(revision), Buffer.from(canonical(record) + '\n'));
    } catch (error) {
      if (errorCode(error) === 'EEXIST') fail('TEMPLATE_CONFLICT');
      throw error;
    }
    const handle = await open(folder, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    return record;
  }
  async function buildPreview({
    id,
    revision,
    parameters = {}
  }: PreviewInput): Promise<TemplatePreview> {
    const current = await read(id);
    if (!current.template.enabled) fail('TEMPLATE_DISABLED');
    const record = revision === undefined ? current : await read(id, revision);
    if (!record.template.enabled) fail('TEMPLATE_DISABLED');
    const expanded = expand(record.template, parameters);
    const body = {
      schemaVersion: 'research-template-preview@1' as const,
      projectId,
      id,
      revision: record.revision,
      templateSha256: record.sha256,
      ...expanded
    };
    return { ...body, sha256: hash(body) };
  }
  async function preview(input: PreviewInput) {
    const value = await buildPreview(input);
    const folder = await ensureSafeDirectory(join(projectDir, 'research-template-previews'));
    try {
      await publishImmutable(folder, value.sha256 + '.json', Buffer.from(canonical(value) + '\n'));
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error;
      if (
        canonical(await readSuiteJson(join(folder, value.sha256 + '.json'), 32768)) !==
        canonical(value)
      )
        fail('TEMPLATE_PREVIEW_CHANGED');
    }
    return value;
  }
  async function verifyPreview(value: unknown) {
    exact(value, [
      'schemaVersion',
      'projectId',
      'id',
      'revision',
      'templateSha256',
      'parameters',
      'question',
      'sha256'
    ]);
    if (
      value.schemaVersion !== 'research-template-preview@1' ||
      value.projectId !== projectId ||
      !hex(value.sha256)
    )
      fail('TEMPLATE_PREVIEW_CHANGED');
    const actual = await buildPreview({
      id: identifier(value.id),
      revision: revisionNumber(value.revision),
      parameters: value.parameters
    });
    if (canonical(actual) !== canonical(value)) fail('TEMPLATE_PREVIEW_CHANGED');
    return actual;
  }
  return Object.freeze({
    projectId,
    read,
    history,
    save,
    preview,
    verifyPreview,
    async readPreview(sha256: string) {
      if (!hex(sha256)) fail('TEMPLATE_PREVIEW_CHANGED');
      let value: unknown;
      try {
        value = await readSuiteJson(
          join(projectDir, 'research-template-previews', sha256 + '.json'),
          32768
        );
      } catch (error) {
        if (errorCode(error) === 'ENOENT') fail('TEMPLATE_PREVIEW_NOT_FOUND');
        throw error;
      }
      if (!object(value) || value.sha256 !== sha256) fail('TEMPLATE_PREVIEW_CHANGED');
      return verifyPreview(value);
    },
    async list({ includeDisabled = true } = {}) {
      if (typeof includeDisabled !== 'boolean') fail('TEMPLATE_INPUT');
      const items = [];
      for (const id of await entries()) {
        try {
          const record = await read(id);
          if (includeDisabled || record.template.enabled) items.push(record);
        } catch (error) {
          if (errorCode(error) !== 'TEMPLATE_NOT_FOUND') throw error;
        }
      }
      return items.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
    },
    async copy({
      id,
      revision,
      newId,
      name
    }: {
      id: string;
      revision?: number;
      newId: string;
      name?: string;
    }) {
      const record = await read(id, revision);
      return save({
        id: newId,
        template: {
          ...record.template,
          name: name ?? record.template.name + '（副本）',
          enabled: true
        }
      });
    },
    async setEnabled({
      id,
      expectedRevision,
      enabled
    }: {
      id: string;
      expectedRevision: number;
      enabled: boolean;
    }) {
      if (typeof enabled !== 'boolean') fail('TEMPLATE_INPUT');
      const record = await read(id);
      return save({ id, expectedRevision, template: { ...record.template, enabled } });
    },
    async export({ id, revision }: { id: string; revision?: number }) {
      const record = await read(id, revision);
      const body = {
        schemaVersion: 'research-template-export@1',
        template: record.template,
        source: { id: record.id, revision: record.revision, templateSha256: hash(record.template) }
      };
      return { ...body, sha256: hash(body) };
    },
    async import({ id, document }: { id: string; document: unknown }) {
      exact(document, ['schemaVersion', 'template', 'source', 'sha256']);
      exact(document.source, ['id', 'revision', 'templateSha256']);
      identifier(document.source.id);
      revisionNumber(document.source.revision);
      const { sha256, ...body } = document;
      if (
        document.schemaVersion !== 'research-template-export@1' ||
        sha256 !== hash(body) ||
        document.source.templateSha256 !== hash(document.template)
      )
        fail('TEMPLATE_IMPORT_CHANGED');
      return save({ id, template: document.template });
    }
  });
}

function validateScope(task: FrozenTask) {
  if (
    !task.sourceManifestSha256 ||
    task.visualPdf !== undefined ||
    task.reportDelivery !== 'artifact-required@1' ||
    !task.config.capabilities.includes('report') ||
    task.config.capabilities.includes('child') ||
    task.specialistSelection ||
    task.schedule ||
    task.skillId ||
    task.harness
  )
    fail('TEMPLATE_METHOD_SCOPE');
}

export function validateFrozenResearchMethod(task: FrozenTask) {
  const selected = task.researchMethod;
  if (selected === undefined) return;
  validateScope(task);
  exact(selected, ['schemaVersion', 'id', 'revision', 'templateSha256', 'previewSha256']);
  identifier(selected.id);
  revisionNumber(selected.revision);
  if (
    selected.schemaVersion !== 'research-template-method@1' ||
    !hex(selected.templateSha256) ||
    !hex(selected.previewSha256)
  )
    fail('TEMPLATE_PREVIEW_CHANGED');
}

// A replay checks the original binding in the immutable Project task, never a new template revision.
export function prepareResearchMethod(projectDir: string, task: FrozenTask, input: unknown) {
  validateScope(task);
  const value = structuredClone(input);
  exact(value, [
    'schemaVersion',
    'projectId',
    'id',
    'revision',
    'templateSha256',
    'parameters',
    'question',
    'sha256'
  ]);
  const { sha256, ...body } = value;
  if (
    body.schemaVersion !== 'research-template-preview@1' ||
    body.projectId !== task.projectId ||
    body.question !== task.question ||
    !hex(body.templateSha256) ||
    !hex(sha256) ||
    hash(body) !== sha256
  )
    fail('TEMPLATE_PREVIEW_CHANGED');
  const binding = {
    schemaVersion: 'research-template-method@1' as const,
    id: identifier(body.id),
    revision: revisionNumber(body.revision),
    templateSha256: body.templateSha256,
    previewSha256: sha256
  };
  return {
    binding,
    async confirm() {
      const original = await readSuiteJson(
        join(projectDir, 'research-template-previews', binding.previewSha256 + '.json'),
        32768
      );
      if (canonical(original) !== canonical(value)) fail('TEMPLATE_PREVIEW_CHANGED');
      const store = await templateStore(projectDir, task.projectId);
      await store.verifyPreview(value);
      const latest = await store.read(binding.id);
      if (!latest.template.enabled) fail('TEMPLATE_DISABLED');
      if (latest.revision !== binding.revision || latest.sha256 !== binding.templateSha256)
        fail('TEMPLATE_METHOD_STALE');
    }
  };
}
