import { isDeepStrictEqual } from 'node:util';
import { makeMcp } from './connectors.mjs';

function requireValid(ok) {
  if (!ok) throw new Error('INVALID_DATA_CATALOG');
}
async function read(client, name, args) {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 10000 });
  requireValid(
    !result.isError &&
      result.structuredContent &&
      Buffer.byteLength(JSON.stringify(result.structuredContent)) <= 131072
  );
  return result.structuredContent;
}

// Native services declare a query template per series. The host owns the tool
// names and cutoff parameters. No provider text can add tools or permissions.
export async function discoverSeries(client, id) {
  const providers = Object.create(null);
  let cursor,
    index = 0,
    pages = 0;
  do {
    requireValid(++pages <= 16);
    const reply = await read(client, 'list_data', cursor ? { cursor } : {});
    requireValid(Array.isArray(reply.items));
    for (const dataset of reply.items) {
      if (!dataset.series) continue;
      requireValid(typeof dataset.id === 'string' && Array.isArray(dataset.series));
      for (const cap of dataset.series) {
        requireValid(++index <= 128 && cap.query?.metric === cap.metric);
        providers[id + ':' + index] = {
          capabilities: [cap],
          async query(metric, { on }) {
            requireValid(metric === cap.metric);
            const value = await read(client, 'query_data', {
              dataset: dataset.id,
              query: { ...cap.query, on, knownBy: null }
            });
            if (value.status === 'missing' && value.observation === null) return [];
            const row = value.observation;
            requireValid(
              value.status === 'available' &&
                row?.status === 'available' &&
                ['metric', 'unit', 'basis', 'currency'].every((key) => row[key] === cap[key]) &&
                (cap.query.fund
                  ? isDeepStrictEqual(row.fund, cap.query.fund)
                  : row.subject === cap.subject)
            );
            return [row];
          }
        };
      }
    }
    cursor = reply.nextCursor;
    requireValid(
      cursor == null || (typeof cursor === 'string' && cursor.length > 0 && cursor.length <= 256)
    );
  } while (cursor);
  requireValid(index > 0);
  return providers;
}
export async function openCatalog(config, id) {
  const { client } = await makeMcp(config);
  try {
    const providers = await discoverSeries(client, id);
    return { providers, close: () => client.close() };
  } catch {
    await client.close().catch(() => {});
    throw new Error('DATA_CATALOG_UNAVAILABLE');
  }
}
