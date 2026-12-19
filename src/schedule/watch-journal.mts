import { linkSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { hash } from '../schedule-delivery/model.mts';

type Change<T, R> = { append?: T; result: R };
// A single immutable record reserves both the event and its budget slot.
// Recompute decisions after a competing process wins the same sequence.
export function watchJournal<T>(root: string, owner: string) {
  const folder = join(root, hash(['watch-review@1', owner]));
  function read(): T[] {
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
    const count = names.filter((name) => /^\d+\.json$/.test(name)).length;
    const records: T[] = [];
    let previous = 'start';
    for (let i = 0; i < count; i++) {
      const record = JSON.parse(readFileSync(join(folder, i + '.json'), 'utf8'));
      const digest = hash([owner, i, previous, record.value]);
      if (record.digest !== digest) throw Error('Invalid watch history');
      previous = digest;
      records.push(record.value);
    }
    return records;
  }
  function update<R>(decide: (records: T[]) => Change<T, R>): R {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    for (;;) {
      const history = read();
      const { append, result } = decide(history);
      if (!append) return result;
      const i = history.length;
      const previous = i
        ? JSON.parse(readFileSync(join(folder, i - 1 + '.json'), 'utf8')).digest
        : 'start';
      const value = JSON.parse(JSON.stringify(append));
      const tmp = join(folder, randomUUID());
      writeFileSync(tmp, JSON.stringify({ value, digest: hash([owner, i, previous, value]) }), {
        mode: 0o600,
        flag: 'wx',
        flush: true
      });
      try {
        linkSync(tmp, join(folder, i + '.json'));
        return result;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      } finally {
        unlinkSync(tmp);
      }
    }
  }
  return { read, update };
}
