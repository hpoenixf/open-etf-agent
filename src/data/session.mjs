import { openSync, readSync, fstatSync, constants, closeSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { localProvider } from '../../packages/data-bridge/index.mjs';
import { createDataSession, renderDataReport } from './research.mjs';

function read(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 131072) throw new Error('INVALID_DATA_FILE');
    const buffer = Buffer.alloc(stat.size);
    if (readSync(fd, buffer) !== stat.size) throw new Error('INVALID_DATA_FILE');
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } finally {
    closeSync(fd);
  }
}
export async function openDataSession(file, approvals = []) {
  const path = resolve(file);
  const raw = read(path);
  let config;
  try {
    config = JSON.parse(raw);
  } catch {
    throw new Error('INVALID_DATA_CONFIG');
  }
  if (config?.allowModel !== true) throw new Error('DATA_MODEL_ACCESS_REQUIRED');
  const connections = Object.entries(config.connections ?? {});
  if (!connections.length || connections.length > 16) throw new Error('INVALID_DATA_CONFIG');
  const unavailable = [];
  const providers = Object.create(null);
  const readers = Object.create(null);
  const releases = [];
  const close = async () => {
    await Promise.allSettled(releases.map((fn) => fn()));
  };
  const authorize = () => {
    try {
      return read(path) === raw;
    } catch {
      return false;
    }
  };
  try {
    for (const [id, c] of connections) {
      if (c?.enabled === false) continue;
      if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(id) || c?.enabled !== true)
        throw new Error('DATA_CONNECTION_NOT_ENABLED');
      if (!authorize()) throw new Error('DATA_ACCESS_REVOKED');
      try {
        if (c.type === 'local' || c.type === 'official') {
          let data;
          try {
            data = JSON.parse(read(resolve(dirname(path), c.file)));
          } catch {
            throw new Error('INVALID_DATA_FILE');
          }
          providers[id] =
            c.type === 'local'
              ? localProvider(data)
              : await (await import('./official.mjs')).officialProvider(data);
        } else {
          if (c.allowExternal !== true || c.cost !== 'free')
            throw new Error('DATA_EXTERNAL_ACCESS_DENIED');
          if (c.type === 'mcp' && c.allowProcess !== true)
            throw new Error('DATA_PROCESS_NOT_APPROVED');
          if (c.type === 'mcp' && c.textOnly === true) {
            readers[id] = {
              title: id,
              read: async () =>
                (await import('./connectors.mjs')).readUntrustedMcpText(c, c.request)
            };
            continue;
          }
          if (c.type === 'mcp' && c.discover === true) {
            const catalog = await (await import('./discovery.mjs')).openCatalog(c, id);
            releases.push(catalog.close);
            Object.assign(providers, catalog.providers);
            continue;
          }
          const connector =
            c.type === 'wind'
              ? await (await import('./wind.mjs')).openWindConnection(c)
              : await (await import('./connectors.mjs')).openDataConnector(c);
          releases.push(connector.close);
          providers[id] = connector.provider;
        }
      } catch (error) {
        const reason = error?.message;
        if (
          ![
            'INVALID_DATA_FILE',
            'OFFICIAL_SDK_UNAVAILABLE',
            'SOURCE_TIMEOUT',
            'SOURCE_UNAVAILABLE',
            'DATA_CATALOG_UNAVAILABLE',
            'GUI_WIND_KEY_REQUIRED'
          ].includes(reason)
        )
          throw error;
        unavailable.push({ connection: id, reason });
      }
    }
    const skills = config.skills ?? [];
    if (
      !Array.isArray(skills) ||
      skills.length > 8 ||
      skills.some(
        (s) =>
          typeof s?.id !== 'string' ||
          !/^[a-z0-9.-]{1,64}$/.test(s.id) ||
          typeof s.text !== 'string' ||
          s.text.length > 4096
      )
    )
      throw new Error('INVALID_DATA_SKILL');
    const approvedSkills = skills.filter((s) =>
      approvals.includes(s.id + ':' + createHash('sha256').update(s.text).digest('hex'))
    );
    const session = createDataSession({
      providers,
      readers,
      unavailable,
      authorize,
      maxReads: config.maxReads ?? 31,
      skills,
      approvedSkills
    });
    return {
      ...session,
      close,
      async save(result) {
        const evidence = session.evidence();
        if (!evidence.length) return {};
        const report = join(result.directory, 'data-report.html');
        await writeFile(
          join(result.directory, 'data-evidence.json'),
          JSON.stringify({ runId: result.runId, evidence }, null, 2),
          { flag: 'wx', mode: 0o600 }
        );
        await writeFile(report, renderDataReport(result, evidence), { flag: 'wx', mode: 0o600 });
        return { dataReport: report };
      }
    };
  } catch (error) {
    await close();
    throw error;
  }
}
