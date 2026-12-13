import { createMemoryBindings } from '../memory-tools.mjs';

// The mode decision precedes the owner import and all selected-library IO.
export async function openMemoryConsumer(
  options: { temporary: true; directory?: string } | { temporary?: boolean; directory: string }
) {
  const { directory, temporary = false } = options ?? {};
  if (typeof temporary !== 'boolean') throw new Error('Invalid temporary Memory mode');
  if (temporary)
    return Object.freeze({
      mode: 'temporary',
      libraryId: null,
      extensions: [],
      workingInput: undefined,
      close: async () => {}
    });
  const { openMemoryLibrary } = await import('../memory.mjs');
  if (typeof directory !== 'string') throw new Error('Explicit Memory directory required');
  const library = await openMemoryLibrary({ directory, writable: false });
  try {
    const extensions = createMemoryBindings({ library }).filter((binding) =>
      ['memory_search', 'memory_read', 'memory_list'].includes(binding.name)
    );
    return Object.freeze({
      mode: 'read-only',
      libraryId: library.libraryId,
      extensions,
      workingInput: { memoryLibrary: library },
      close: () => library.close()
    });
  } catch (error) {
    await library.close();
    throw error;
  }
}
