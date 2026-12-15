import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { ensureSafeDirectory, publishImmutable, safeDirectory } from '../storage/files.mts';
import { openResearchMaterials } from './materials.mts';
import { inspectResearchProject, readProjectJson } from './project.mts';
import { composeProjectLocalSources, loadProjectSources } from './sources.mts';

type Scope = { projectDir: string; signal?: AbortSignal };
type Member = { id: string; version: number };
type Ready = Member & {
  status: 'readable';
  kind: 'text' | 'pdf';
  name: string;
  bytes: number;
  manifestSha256: string;
  pages: { page: number; readable: boolean }[];
  preview: { page: number; text: string };
};
type Item = Ready | (Member & { status: 'missing' | 'removed' | 'unreadable' });
type Receipt = {
  schemaVersion: 'research-material-selection@1';
  projectId: string;
  configSha256: string;
  sourceManifestSha256: string;
  items: (Member & { manifestSha256: string })[];
};
type ProjectScope = Awaited<ReturnType<typeof projectScope>>;
const manifest = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const logical = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value);
const contentHash = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const codeOf = (error: unknown) => (error instanceof Error && 'code' in error ? error.code : null);
function fail(code: string, status = 409): never {
  throw Object.assign(new Error(code), { code, status });
}
function selectMembers(value: unknown): Member[] {
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > 2 ||
    value.some(
      (item) =>
        !item ||
        typeof item !== 'object' ||
        Object.keys(item).sort().join(',') !== 'id,version' ||
        !logical(item.id) ||
        !Number.isSafeInteger(item.version) ||
        item.version < 1 ||
        item.version > 32
    ) ||
    new Set(value.map((item) => item.id)).size !== value.length
  )
    fail('MATERIAL_SELECTION_INPUT', 400);
  return value.map(({ id, version }) => ({ id, version })).sort((a, b) => a.id.localeCompare(b.id));
}
async function projectScope({ projectDir, signal }: Scope) {
  const root = await safeDirectory(projectDir);
  const project = await inspectResearchProject({ projectDir: root });
  if (
    project.config.gateway.mode !== 'live' ||
    !project.config.capabilities.includes('pdf') ||
    project.config.capabilities.includes('child') ||
    project.config.ownerConnectivity !== undefined
  )
    fail('MATERIAL_SELECTION_UNAVAILABLE', 404);
  return {
    root,
    directory: join(root, 'research-material-selections'),
    projectId: project.projectId,
    configSha256: project.configSha256,
    signal
  };
}
async function registry(loc: ProjectScope) {
  try {
    return await openResearchMaterials({ projectDir: loc.root, projectId: loc.projectId });
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return null;
    throw error;
  }
}
async function inspect(loc: ProjectScope, members: Member[]) {
  const store = await registry(loc);
  const result = await store?.inspectSelection(members, loc.signal);
  const items: Item[] = result
    ? result.items.map((item) => {
        const { id, version } = item;
        if (item.status !== 'readable') return { id, version, status: item.status };
        const { bundle } = item;
        const [file] = bundle.manifest.files;
        const pages = bundle.pdfSnapshot?.pages ?? bundle.catalog?.documents[0]?.pages;
        if (bundle.manifest.files.length !== 1 || !file || !pages)
          return { id, version, status: 'unreadable' };
        const first = pages.findIndex((page) => !!page.trim());
        if (first === -1) return { id, version, status: 'unreadable' };
        return {
          id,
          version,
          status: 'readable',
          kind: file.kind,
          name: file.name,
          bytes: file.originalBytes,
          manifestSha256: bundle.manifestSha256,
          pages: pages.map((page, index) => ({ page: index + 1, readable: !!page.trim() })),
          preview: { page: first + 1, text: Array.from(pages[first]).slice(0, 500).join('') }
        };
      })
    : members.map((member) => ({ ...member, status: 'missing' }));
  const ready = items.filter((item): item is Ready => item.status === 'readable');
  const pdf = ready.find((item) => item.kind === 'pdf');
  const text = ready.find((item) => item.kind === 'text');
  return { store, generation: result?.generationSha256, items, pdf, text };
}
function fingerprint(loc: ProjectScope, items: Item[]) {
  // Compare the exact bounded projection that was displayed, not mutable selectors.
  return contentHash([loc.projectId, loc.configSha256, items]);
}
export async function listMaterialChoices(scope: Scope) {
  const loc = await projectScope(scope);
  const rows = await (await registry(loc))?.list();
  return {
    items: (rows ?? [])
      .map(({ id, versions }) => ({ id, version: versions.at(-1)!.version }))
      .sort((a, b) => a.id.localeCompare(b.id))
  };
}
export async function previewMaterialSelection({
  items: selectors,
  ...scope
}: Scope & { items: unknown }) {
  const loc = await projectScope(scope);
  const { items, pdf, text } = await inspect(loc, selectMembers(selectors));
  return { items, previewId: fingerprint(loc, items), canFreeze: !!pdf && !!text };
}
export async function freezeMaterialSelection({
  items: selectors,
  previewId,
  ...scope
}: Scope & { items: unknown; previewId: unknown }) {
  if (!manifest(previewId)) fail('MATERIAL_SELECTION_INPUT', 400);
  const loc = await projectScope(scope);
  const { items, generation, store, pdf, text } = await inspect(loc, selectMembers(selectors));
  if (fingerprint(loc, items) !== previewId) fail('MATERIAL_SELECTION_PREVIEW_CHANGED');
  if (!generation || !store || !pdf || !text) fail('MATERIAL_SELECTION_UNRESOLVED');
  const source = await composeProjectLocalSources({
    projectDir: loc.root,
    pdfSha256: pdf.manifestSha256,
    textSha256: text.manifestSha256,
    signal: loc.signal
  });
  try {
    await store.assertCurrent(generation);
  } catch (error) {
    if (codeOf(error) === 'MATERIAL_CONFLICT') fail('MATERIAL_SELECTION_PREVIEW_CHANGED');
    throw error;
  }
  const receipt: Receipt = {
    schemaVersion: 'research-material-selection@1',
    projectId: loc.projectId,
    configSha256: loc.configSha256,
    sourceManifestSha256: source.manifestSha256,
    items: [pdf, text].map(({ id, version, manifestSha256 }) => ({ id, version, manifestSha256 }))
  };
  const id = contentHash(receipt);
  const directory = await ensureSafeDirectory(loc.directory);
  try {
    await publishImmutable(directory, id + '.json', JSON.stringify(receipt) + '\n', loc.signal);
  } catch (error) {
    if (codeOf(error) !== 'EEXIST') throw error;
    await original(loc, id);
  }
  return { id, items, canSubmit: true };
}
async function original(loc: ProjectScope, id: unknown) {
  if (!manifest(id)) fail('MATERIAL_SELECTION_NOT_FOUND', 404);
  let receipt: Receipt;
  try {
    const directory = await safeDirectory(loc.directory);
    receipt = await readProjectJson<Receipt>(join(directory, id + '.json'), 4096);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') fail('MATERIAL_SELECTION_NOT_FOUND', 404);
    throw error;
  }
  if (
    receipt.schemaVersion !== 'research-material-selection@1' ||
    receipt.projectId !== loc.projectId ||
    !manifest(receipt.sourceManifestSha256) ||
    !manifest(receipt.configSha256) ||
    !Array.isArray(receipt.items) ||
    receipt.items.length !== 2 ||
    receipt.items.some((m) => !m || !manifest(m.manifestSha256)) ||
    contentHash(receipt) !== id
  )
    fail('MATERIAL_SELECTION_NOT_FOUND', 404);
  return receipt;
}
async function available(loc: ProjectScope, receipt: Receipt) {
  const selectors = selectMembers(receipt.items.map(({ id, version }) => ({ id, version })));
  const { items, pdf, text } = await inspect(loc, selectors);
  const matches = (item: Ready) =>
    receipt.items.some(
      (m) =>
        m.id === item.id && m.version === item.version && m.manifestSha256 === item.manifestSha256
    );
  let canSubmit =
    loc.configSha256 === receipt.configSha256 && !!pdf && !!text && matches(pdf) && matches(text);
  if (canSubmit)
    try {
      await loadProjectSources({
        projectDir: loc.root,
        manifestSha256: receipt.sourceManifestSha256,
        signal: loc.signal
      });
    } catch {
      loc.signal?.throwIfAborted();
      canSubmit = false;
    }
  return { items, canSubmit };
}
export async function readMaterialSelection({ id, ...scope }: Scope & { id: string }) {
  const loc = await projectScope(scope);
  const receipt = await original(loc, id);
  return { id, ...(await available(loc, receipt)) };
}
export async function resolveMaterialSelectionForSubmit({
  id,
  acceptedSource,
  ...scope
}: Scope & { id: string; acceptedSource?: string | null }) {
  const loc = await projectScope(scope);
  const receipt = await original(loc, id);
  if (
    loc.configSha256 !== receipt.configSha256 ||
    (acceptedSource === undefined
      ? !(await available(loc, receipt)).canSubmit
      : acceptedSource !== receipt.sourceManifestSha256)
  )
    fail('MATERIAL_SELECTION_UNRESOLVED');
  return receipt.sourceManifestSha256;
}
