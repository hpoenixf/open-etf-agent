import { readdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { ensureSafeDirectory, safeDirectory, publishImmutable } from '../storage-files.mjs';
import {
  inspectResearchProject,
  readProjectJson,
  submitResearchTask,
  inspectResearchTask
} from '../research-project.mjs';

const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const canonical = (value) =>
  JSON.stringify(value, (_, item) =>
    object(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]])
        )
      : item
  );
const hash = (value) => createHash('sha256').update(canonical(value)).digest('hex');
const hex = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const exact = (value, keys) => {
  if (!object(value) || Object.keys(value).sort().join(',') !== [...keys].sort().join(','))
    fail('TEMPLATE_FIELDS');
};
const identifier = (value) => {
  if (
    typeof value !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(value) ||
    ['examples', 'import'].includes(value)
  )
    fail('TEMPLATE_ID');
  return value;
};
const revisionNumber = (value) => {
  if (!Number.isInteger(value) || value < 1 || value > 256) fail('TEMPLATE_REVISION');
  return value;
};
const string = (value, maximum, required = false) => {
  if (
    typeof value !== 'string' ||
    Buffer.byteLength(value) > maximum ||
    value.includes('\0') ||
    Buffer.from(value).toString('utf8') !== value ||
    (required && !value.trim())
  )
    fail('TEMPLATE_TEXT');
  return value;
};
const filename = (revision) => String(revision).padStart(6, '0') + '.json';
const PARAMETER = /{{\s*([a-z][a-z0-9_]{0,31})\s*}}/g;
export const RESEARCH_TEMPLATE_LIMITS = Object.freeze({
  templates: 128,
  revisions: 256,
  parameters: 16,
  requestBytes: 12000
});

/** Request text only. No config, capabilities, provider, tool or schedule fields. */
export function normalizeResearchTemplate(input) {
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
  const names = new Set();
  const parameters = input.parameters.map((parameter) => {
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
      !['text', 'multiline', 'date'].includes(parameter.type) ||
      typeof parameter.required !== 'boolean'
    )
      fail('TEMPLATE_PARAMETER');
    if (parameter.type === 'date' && parameter.default) validateDate(parameter.default);
    return { ...parameter };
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
function validateDate(value) {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    fail('TEMPLATE_DATE');
}
function expand(template, supplied) {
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
  const question = template.request.replace(PARAMETER, (_, key) => parameters[key]);
  string(question, RESEARCH_TEMPLATE_LIMITS.requestBytes, true);
  return { parameters, question };
}

/** Immutable project-local template revisions. Reuses Project identity and safe file publication. */
export async function openResearchTemplates({ projectDir }) {
  projectDir = await safeDirectory(projectDir);
  const { projectId } = await inspectResearchProject({ projectDir });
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
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }
  async function history(id) {
    identifier(id);
    let folder;
    try {
      await safeDirectory(directory);
      folder = await safeDirectory(join(directory, id));
    } catch (error) {
      if (error.code === 'ENOENT') fail('TEMPLATE_NOT_FOUND');
      throw error;
    }
    const files = (await readdir(folder, { withFileTypes: true }))
      .filter((entry) => !entry.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (!files.length) fail('TEMPLATE_NOT_FOUND');
    if (files.length > RESEARCH_TEMPLATE_LIMITS.revisions) fail('TEMPLATE_LIMIT');
    const records = [];
    for (const [index, file] of files.entries()) {
      if (!file.isFile() || file.isSymbolicLink() || file.name !== filename(index + 1))
        fail('TEMPLATE_HISTORY');
      const record = await readProjectJson(join(folder, file.name), 32768);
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
        !Number.isSafeInteger(body.createdAt) ||
        body.createdAt < 0 ||
        sha256 !== hash(body)
      )
        fail('TEMPLATE_HISTORY');
      normalizeResearchTemplate(body.template);
      records.push(record);
    }
    return records;
  }
  async function read(id, revision) {
    const records = await history(id);
    if (revision === undefined) return records.at(-1);
    revisionNumber(revision);
    const record = records[revision - 1];
    if (!record) fail('TEMPLATE_REVISION_NOT_FOUND');
    return record;
  }
  async function save({ id, template, expectedRevision }) {
    identifier(id);
    template = normalizeResearchTemplate(template);
    let previous = null;
    try {
      previous = await read(id);
    } catch (error) {
      if (error.code !== 'TEMPLATE_NOT_FOUND') throw error;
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
      schemaVersion: 'research-template-revision@1',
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
      if (error.code === 'EEXIST') fail('TEMPLATE_CONFLICT');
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
  async function buildPreview({ id, revision, parameters = {} }) {
    const current = await read(id);
    if (!current.template.enabled) fail('TEMPLATE_DISABLED');
    const record = revision === undefined ? current : await read(id, revision);
    if (!record.template.enabled) fail('TEMPLATE_DISABLED');
    const expanded = expand(record.template, parameters);
    const body = {
      schemaVersion: 'research-template-preview@1',
      projectId,
      id,
      revision: record.revision,
      templateSha256: record.sha256,
      ...expanded
    };
    return { ...body, sha256: hash(body) };
  }
  async function preview(input) {
    const value = await buildPreview(input);
    const folder = await ensureSafeDirectory(join(projectDir, 'research-template-previews'));
    try {
      await publishImmutable(folder, value.sha256 + '.json', Buffer.from(canonical(value) + '\n'));
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (
        canonical(await readProjectJson(join(folder, value.sha256 + '.json'), 32768)) !==
        canonical(value)
      )
        fail('TEMPLATE_PREVIEW_CHANGED');
    }
    return value;
  }
  async function verifyPreview(value) {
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
      id: value.id,
      revision: value.revision,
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
    async readPreview(sha256) {
      if (!hex(sha256)) fail('TEMPLATE_PREVIEW_CHANGED');
      let value;
      try {
        value = await readProjectJson(
          join(projectDir, 'research-template-previews', sha256 + '.json'),
          32768
        );
      } catch (error) {
        if (error.code === 'ENOENT') fail('TEMPLATE_PREVIEW_NOT_FOUND');
        throw error;
      }
      if (value.sha256 !== sha256) fail('TEMPLATE_PREVIEW_CHANGED');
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
          if (error.code !== 'TEMPLATE_NOT_FOUND') throw error;
        }
      }
      return items.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
    },
    async copy({ id, revision, newId, name }) {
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
    async setEnabled({ id, expectedRevision, enabled }) {
      if (typeof enabled !== 'boolean') fail('TEMPLATE_INPUT');
      const record = await read(id);
      return save({ id, expectedRevision, template: { ...record.template, enabled } });
    },
    async export({ id, revision }) {
      const record = await read(id, revision);
      const body = {
        schemaVersion: 'research-template-export@1',
        template: record.template,
        source: { id: record.id, revision: record.revision, templateSha256: hash(record.template) }
      };
      return { ...body, sha256: hash(body) };
    },
    async import({ id, document }) {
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

/** CLI admission uses the original ordinary Run. No worker, scheduler or authority is added. */
export async function submitResearchTemplateRun({
  projectDir,
  runId,
  preview,
  sourceManifestSha256,
  authorization
}) {
  const templates = await openResearchTemplates({ projectDir });
  const frozen = await templates.verifyPreview(preview);
  await submitResearchTask({
    projectDir,
    runId,
    question: frozen.question,
    sourceManifestSha256,
    authorization
  });
  return inspectResearchTask({ projectDir, runId });
}
