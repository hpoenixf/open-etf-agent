import { lstat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { safeDirectory } from '../../storage/files.mts';
import { readPrivatePortfolioJson } from '../../portfolio-ledger/statement.mts';
import { policyBook } from './policy.mts';
import { id } from './budget.mts';

const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('preview'), id, input: z.unknown() }),
  z.strictObject({ action: z.literal('inspect'), id }),
  z.strictObject({ action: z.literal('calendar'), policy: id }),
  z.strictObject({
    action: z.literal('decide'),
    id,
    revision: z.string(),
    choice: z.enum(['confirm', 'cancel'])
  })
]);
try {
  const [directory, file, ...rest] = process.argv.slice(2);
  if (rest.length || !isAbsolute(directory) || !isAbsolute(file) || !process.getuid) throw Error();
  const stat = await lstat(await safeDirectory(directory));
  if (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) throw Error();
  const request = command.parse(await readPrivatePortfolioJson(file));
  const book = policyBook(directory, 'local-os:' + stat.uid);
  const output =
    request.action === 'calendar'
      ? book.read(request.policy)
      : request.action === 'preview'
        ? await book.propose(request.id, request.input)
        : request.action === 'inspect'
          ? await book.inspect(request.id)
          : await book.decide({
              id: request.id,
              revision: request.revision,
              choice: request.choice
            });
  console.log(JSON.stringify(output, null, 2));
} catch {
  console.error('Check the private policy directory, request file and decision revision.');
  process.exitCode = 1;
}
