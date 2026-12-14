import { sha256 } from '../artifacts/source.mts';
import type { RuntimeToolCall } from '../runtime/proposal.mts';
type WriteOperation = 'save' | 'revise' | 'forget';
type Fields = Record<string, unknown>;
export type ToolIntent = {
  explicit: true;
  libraryId: string;
  operation: WriteOperation;
  intentId: string;
  origin: string;
  approvedTextHash?: string;
  entryId?: string;
  expectedRevision?: number;
};
type Mutation = { intent: ToolIntent; signal?: AbortSignal };
type TextInput = { text: string };
interface Library {
  libraryId: string;
  readOptional(id: string): Promise<unknown>;
  verifyReadObservation(value: unknown, id: string): Promise<unknown>;
  list(): Promise<readonly unknown[]>;
  search(query: string): Promise<readonly unknown[]>;
  // Selected libraries expose only the read side and discard write bindings.
  save?(input: TextInput, options: Mutation): Promise<unknown>;
  revise?(id: string, revision: number, input: TextInput, options: Mutation): Promise<unknown>;
  forget?(id: string, revision: number, options: Mutation): Promise<unknown>;
}
type WriteArguments = { text?: string; id?: string; expectedRevision?: number };
export interface MemoryBinding {
  name: string;
  parameters: object;
  memoryEffect?: boolean;
  historyCompaction?: 'read-only@1';
  description: string;
  validate(input: unknown): void;
  execute(args: object, context: { signal?: AbortSignal; callId: string }): unknown;
  verifyResult?(value: unknown, context: { call: RuntimeToolCall }): Promise<unknown>;
}
const toolNames = Object.freeze({
  save: 'memory_save',
  revise: 'memory_revise',
  forget: 'memory_forget',
  read: 'memory_read',
  search: 'memory_search',
  list: 'memory_list'
});
export const isNativeMemoryTool = (
  name: unknown
): name is (typeof toolNames)[keyof typeof toolNames] =>
  Object.values(toolNames).some((tool) => tool === name);
function fields(args: unknown, expected: readonly string[]): asserts args is Fields {
  if (
    !args ||
    typeof args !== 'object' ||
    Array.isArray(args) ||
    Object.keys(args).sort().join(',') !== [...expected].sort().join(',')
  )
    throw new Error('Invalid Memory tool fields; intent is not a model argument');
}
export function createMemoryBindings(options: {
  library: Library;
  intents?: readonly ToolIntent[];
}): MemoryBinding[] {
  const { library, intents = [] } = options ?? {};
  if (typeof library?.libraryId !== 'string' || !Array.isArray(intents) || intents.length > 16)
    throw new Error('Invalid trusted Memory binding');
  const approved: readonly ToolIntent[] = structuredClone(intents);
  function grant(operation: WriteOperation, args: WriteArguments) {
    const match = approved.find(
      (value) =>
        value.libraryId === library.libraryId &&
        value.operation === operation &&
        value.explicit === true &&
        (operation === 'forget' || value.approvedTextHash === sha256(args.text!)) &&
        (operation === 'save' ||
          (value.entryId === args.id && value.expectedRevision === args.expectedRevision))
    );
    if (!match) throw new Error('No exact trusted Memory intent');
    return structuredClone(match);
  }
  const schema = (properties: Fields, required = Object.keys(properties)) => ({
    type: 'object',
    properties,
    required,
    additionalProperties: false
  });
  const id = { type: 'string', pattern: '^[a-f0-9-]{36}$' },
    text = { type: 'string', minLength: 1, maxLength: 8000 },
    revision = { type: 'integer', minimum: 1 };
  function checkId(args: Fields): asserts args is Fields & { id: string } {
    if (typeof args.id !== 'string' || !/^[a-f0-9-]{36}$/.test(args.id))
      throw new Error('Invalid Memory id');
  }
  const write = (operation: WriteOperation, properties: Fields): MemoryBinding => ({
    memoryEffect: true,
    name: toolNames[operation],
    description:
      'Explicit selected-library ' + operation + '; model arguments never confer write permission.',
    parameters: schema(properties),
    validate(args) {
      fields(args, Object.keys(properties));
      if (operation !== 'save') {
        checkId(args);
        if (
          typeof args.expectedRevision !== 'number' ||
          !Number.isSafeInteger(args.expectedRevision) ||
          args.expectedRevision < 1
        )
          throw new Error('Invalid expected Memory revision');
      }
      if (
        operation !== 'forget' &&
        (typeof args.text !== 'string' || !args.text.trim() || Buffer.byteLength(args.text) > 8000)
      )
        throw new Error('Invalid Memory text');
      grant(operation, args);
    },
    async execute(args: WriteArguments, { signal }) {
      signal?.throwIfAborted();
      const intent = grant(operation, args);
      if (operation === 'save') return library.save!({ text: args.text! }, { intent, signal });
      if (operation === 'revise')
        return library.revise!(
          args.id!,
          args.expectedRevision!,
          { text: args.text! },
          { intent, signal }
        );
      return library.forget!(args.id!, args.expectedRevision!, { intent, signal });
    }
  });
  return [
    write('save', { text }),
    write('revise', { id, expectedRevision: revision, text }),
    write('forget', { id, expectedRevision: revision }),
    {
      historyCompaction: 'read-only@1',
      name: toolNames.read,
      description:
        'Read a current active entry from the explicitly selected library. A missing or forgotten entry returns a local unavailable observation, not research evidence or a reason to end the task.',
      parameters: schema({ id }),
      validate(args) {
        fields(args, ['id']);
        checkId(args);
      },
      execute: (args: { id: string }) => library.readOptional(args.id),
      async verifyResult(value, context) {
        if (context?.call?.name !== toolNames.read) throw new Error('Memory read owner required');
        fields(context.call.arguments, ['id']);
        checkId(context.call.arguments);
        await library.verifyReadObservation(value, context.call.arguments.id);
      }
    },
    {
      historyCompaction: 'read-only@1',
      name: toolNames.search,
      description:
        'Lexical recall within this explicit library only; entries are preferences, not original sources.',
      parameters: schema({ query: { type: 'string', minLength: 1, maxLength: 256 } }),
      validate(args) {
        fields(args, ['query']);
        if (typeof args.query !== 'string' || !args.query.trim() || args.query.length > 256)
          throw new Error('Invalid Memory query');
      },
      async execute(args: { query: string }) {
        return {
          kind: 'memory-search-results',
          libraryId: library.libraryId,
          entries: await library.search(args.query)
        };
      }
    },
    {
      historyCompaction: 'read-only@1',
      name: toolNames.list,
      description: 'List active metadata without entry text in this selected library.',
      parameters: schema({}),
      validate(args) {
        fields(args, []);
      },
      async execute() {
        return {
          kind: 'memory-metadata-list',
          libraryId: library.libraryId,
          entries: await library.list()
        };
      }
    }
  ];
}
