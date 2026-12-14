import { openResearchMaterials } from './materials.mts';
import {
  loadProjectSources,
  prepareSelectedLocalEvidence,
  readFrozenEvidenceRecord,
  writeFrozenEvidenceRecord,
  type EvidenceFreezeRecord
} from './sources.mts';
import { sha256 } from '../source.mjs';

type Authority = Readonly<{
  role: 'owner';
  workspaceId: string;
  ownerId: string;
  projectId: string;
  projectDir: string;
}>;
type Selection = { id: string; revision: number };
type Present = {
  selection: Selection;
  name: string;
  originalSha256: string;
  kind: 'pdf' | 'text';
  pageCount: number;
  sample: { page: number; text: string };
};
type Status = 'missing' | 'changed' | 'removed' | 'unreadable';
type MaterialRead = { selection: Selection; status: Status } | (Present & { status: 'readable' });

const digest = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const identity = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value);
const principal = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  Buffer.byteLength(value) <= 256 &&
  !/[\p{Cc}\p{Cf}]/u.test(value);
const code = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;
const fields = (value: unknown, keys: string): value is Record<string, unknown> =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join(',') === keys;
function refuse(code: string): never {
  throw Object.assign(new Error(code), { code });
}
const order = (a: Selection, b: Selection) => (a.id < b.id ? -1 : a.id === b.id ? 0 : 1);
function choices(input: unknown): Selection[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 2)
    refuse('EVIDENCE_INVALID_SELECTION');
  const options = input
    .map((row: unknown) => {
      if (
        !fields(row, 'id,revision') ||
        !identity(row.id) ||
        typeof row.revision !== 'number' ||
        !Number.isSafeInteger(row.revision) ||
        row.revision < 1
      )
        refuse('EVIDENCE_INVALID_SELECTION');
      return { id: row.id, revision: row.revision };
    })
    .sort(order);
  if (options.length === 2 && options[0].id === options[1].id) refuse('EVIDENCE_INVALID_SELECTION');
  return options;
}
const scopeHash = ({ workspaceId, ownerId, projectId }: Authority) =>
  sha256(JSON.stringify(['research-evidence-owner@1', workspaceId, ownerId, projectId]));

/** The trusted host must resolve fresh authenticated owner/project authority from opaque
 * request context. Inputs contain only material IDs/revisions or an opaque receipt hash.
 * This port never starts a Run, performs acquisition, or grants provider access. */
export function bindResearchEvidence<Context>(
  resolveAuthority: (context: Context) => Authority | null | Promise<Authority | null>
) {
  if (typeof resolveAuthority !== 'function') refuse('EVIDENCE_OWNER_REQUIRED');
  async function authority(context: Context): Promise<Authority> {
    const grant = await resolveAuthority(context);
    if (
      !grant ||
      grant.role !== 'owner' ||
      !principal(grant.workspaceId) ||
      !principal(grant.ownerId) ||
      !identity(grant.projectId) ||
      typeof grant.projectDir !== 'string' ||
      !grant.projectDir
    )
      refuse('EVIDENCE_OWNER_REQUIRED');
    return {
      role: grant.role,
      workspaceId: grant.workspaceId,
      ownerId: grant.ownerId,
      projectId: grant.projectId,
      projectDir: grant.projectDir
    };
  }
  async function assertOwner(context: Context, expected: Authority) {
    const current = await authority(context);
    if (scopeHash(current) !== scopeHash(expected) || current.projectDir !== expected.projectDir)
      refuse('EVIDENCE_OWNER_CHANGED');
  }
  async function readSelection(grant: Authority, selected: Selection[], signal?: AbortSignal) {
    const store = await openResearchMaterials({
      projectId: grant.projectId,
      projectDir: grant.projectDir
    });
    const rows: MaterialRead[] = [];
    const materialBindings: EvidenceFreezeRecord['materials'][number][] = [];
    const bundles: Parameters<typeof prepareSelectedLocalEvidence>[0] = [];
    let generation: string | null = null;
    for (const selection of selected) {
      signal?.throwIfAborted();
      try {
        const checked = await store.current({
          id: selection.id,
          expectedRevision: selection.revision,
          signal
        });
        if (generation !== null && generation !== checked.generationSha256)
          refuse('MATERIAL_CONFLICT');
        generation = checked.generationSha256;
        const bundle = checked.materials[0].bundle;
        if (
          bundle.manifest.schemaVersion !== 'project-sources@1' ||
          bundle.manifest.files.length !== 1
        ) {
          rows.push({ selection, status: 'unreadable' });
          continue;
        }
        const { kind, name, originalSha256 } = bundle.manifest.files[0];
        const pages =
          (kind === 'pdf' ? bundle.pdfSnapshot?.pages : bundle.catalog?.documents[0]?.pages) ?? [];
        const samplePage = pages.findIndex((p) => p.trim());
        if (samplePage === -1) {
          rows.push({ selection, status: 'unreadable' });
          continue;
        }
        bundles.push(bundle);
        materialBindings.push({ ...selection, manifestSha256: bundle.manifestSha256 });
        rows.push({
          selection,
          status: 'readable',
          name,
          originalSha256,
          kind,
          pageCount: pages.length,
          sample: { page: samplePage + 1, text: [...pages[samplePage]].slice(0, 256).join('') }
        });
      } catch (error) {
        signal?.throwIfAborted();
        const reason = code(error);
        if (reason === 'MATERIAL_NOT_FOUND') rows.push({ selection, status: 'missing' });
        else if (reason === 'MATERIAL_REMOVED') rows.push({ selection, status: 'removed' });
        else if (reason === 'MATERIAL_CONFLICT') rows.push({ selection, status: 'changed' });
        else if (
          reason === 'MATERIAL_CORRUPT' ||
          reason === 'ENOENT' ||
          (reason?.startsWith('PROJECT_SOURCE_') && reason !== 'PROJECT_SOURCE_CANCELLED')
        )
          rows.push({ selection, status: 'unreadable' });
        else throw error;
      }
    }
    const stable = async () => {
      signal?.throwIfAborted();
      if (generation !== null) await store.assertCurrent(generation);
    };
    await stable();
    const pdfs = rows.filter((row) => row.status === 'readable' && row.kind === 'pdf').length;
    const compatible =
      rows.every((row) => row.status === 'readable') &&
      pdfs <= 1 &&
      new Set(rows.flatMap((row) => (row.status === 'readable' ? [row.originalSha256] : [])))
        .size === rows.length;
    const combination = compatible ? prepareSelectedLocalEvidence(bundles) : null;
    const binding: EvidenceFreezeRecord | null = combination && {
      schemaVersion: 'research-evidence-freeze@1',
      scopeSha256: scopeHash(grant),
      materials: materialBindings,
      sourceManifestSha256: combination.manifestSha256
    };
    return { rows, stable, combination, binding };
  }
  async function preview(context: Context, input: unknown, signal?: AbortSignal) {
    const owner = await authority(context);
    const selection = await readSelection(owner, choices(input), signal);
    await assertOwner(context, owner);
    await selection.stable();
    return {
      materials: selection.rows,
      previewSha256: selection.binding ? sha256(JSON.stringify(selection.binding)) : null
    };
  }
  async function freeze(context: Context, input: unknown, signal?: AbortSignal) {
    const owner = await authority(context);
    if (!fields(input, 'materials,previewSha256') || !digest(input.previewSha256))
      refuse('EVIDENCE_PREVIEW_REQUIRED');
    const selection = await readSelection(owner, choices(input.materials), signal);
    if (
      !selection.binding ||
      !selection.combination ||
      sha256(JSON.stringify(selection.binding)) !== input.previewSha256
    )
      refuse('EVIDENCE_PREVIEW_STALE');
    await assertOwner(context, owner);
    await selection.stable();
    const frozenSha256 = await writeFrozenEvidenceRecord({
      projectDir: owner.projectDir,
      manifest: selection.combination.manifest,
      receipt: selection.binding,
      signal
    });
    await assertOwner(context, owner);
    await selection.stable();
    return { frozenSha256, sourceManifestSha256: selection.binding.sourceManifestSha256 };
  }
  // A raw manifest digest is content identity, not a grant. The host resolves
  // this receipt under current authorization before separate explicit admission.
  async function resolveFrozen(context: Context, reference: unknown, signal?: AbortSignal) {
    const owner = await authority(context);
    if (!digest(reference)) refuse('EVIDENCE_FREEZE_NOT_FOUND');
    let stored: unknown;
    try {
      stored = await readFrozenEvidenceRecord({ projectDir: owner.projectDir, reference, signal });
    } catch (error) {
      if (code(error) === 'ENOENT') refuse('EVIDENCE_FREEZE_NOT_FOUND');
      throw error;
    }
    if (
      !fields(stored, 'materials,schemaVersion,scopeSha256,sourceManifestSha256') ||
      stored.schemaVersion !== 'research-evidence-freeze@1' ||
      stored.scopeSha256 !== scopeHash(owner) ||
      !digest(stored.sourceManifestSha256) ||
      !Array.isArray(stored.materials) ||
      !stored.materials.every(
        (item: unknown) => fields(item, 'id,manifestSha256,revision') && digest(item.manifestSha256)
      )
    )
      refuse('EVIDENCE_FREEZE_NOT_FOUND');
    const selected = choices(stored.materials.map(({ id, revision }) => ({ id, revision })));
    const active = await readSelection(owner, selected, signal);
    if (!active.binding || sha256(JSON.stringify(active.binding)) !== reference)
      refuse('EVIDENCE_PREVIEW_STALE');
    await loadProjectSources({
      projectDir: owner.projectDir,
      manifestSha256: active.binding.sourceManifestSha256,
      signal
    });
    await assertOwner(context, owner);
    await active.stable();
    return { frozenSha256: reference, sourceManifestSha256: active.binding.sourceManifestSha256 };
  }
  return Object.freeze({ preview, freeze, resolveFrozen });
}
