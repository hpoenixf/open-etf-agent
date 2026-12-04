import { openResearchTemplates } from './research-templates.mjs';
import { RESEARCH_TEMPLATE_EXAMPLES } from './research-template-examples.mjs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fields = (value, keys) => {
  if (!object(value) || Object.keys(value).sort().join(',') !== [...keys].sort().join(','))
    throw Object.assign(new Error('TEMPLATE_FIELDS'), { code: 'TEMPLATE_FIELDS' });
};
const statusFor = code => /NOT_FOUND/.test(code) ? 404 : /CONFLICT|DISABLED|PREVIEW_CHANGED/.test(code) ? 409 : /HISTORY|STORE/.test(code) ? 500 : 400;

/** Mount only inside createLocalGuiWorkspace's existing host/origin/auth guards. */
export async function handleResearchTemplateRequest({ req, projectDir, inputFor, send }) {
  const url = new URL(req.url, 'http://local.invalid');
  if (!url.pathname.startsWith('/api/research-templates')) return false;
  try {
    const match = /^\/api\/research-templates(?:\/([A-Za-z0-9][A-Za-z0-9_-]{0,47})(?:\/(history|export|copy|enabled|preview))?)?$/.exec(url.pathname);
    if (!match) { send(404, { error: 'NOT_FOUND' }); return true; }
    const [, id, action] = match, store = await openResearchTemplates({ projectDir });
    if (req.method === 'GET' || req.method === 'HEAD') {
      if ([...url.searchParams.keys()].some(key => key !== 'revision') || url.searchParams.getAll('revision').length > 1) {
        send(400, { error: 'TEMPLATE_FIELDS' }); return true;
      }
      const revision = url.searchParams.has('revision') ? Number(url.searchParams.get('revision')) : undefined;
      if (!id) send(200, { items: await store.list(), projectId: store.projectId });
      else if (id === 'examples' && !action) send(200, { examples: RESEARCH_TEMPLATE_EXAMPLES });
      else if (action === 'history') send(200, { items: await store.history(id) });
      else if (action === 'export') send(200, await store.export({ id, revision }), undefined, {
        'content-disposition': 'attachment; filename="research-template-' + id + '.json"',
      });
      else if (!action) send(200, await store.read(id, revision));
      else send(405, { error: 'METHOD_NOT_ALLOWED' });
      return true;
    }
    if (req.method !== 'POST' || url.search) { send(405, { error: 'METHOD_NOT_ALLOWED' }); return true; }
    const input = await inputFor(req);
    if (!id) {
      fields(input, ['id', 'template']);
      send(201, await store.save(input));
    } else if (id === 'import' && !action) {
      fields(input, ['id', 'document']); send(201, await store.import(input));
    } else if (id === 'examples' && !action) {
      fields(input, []);
      const items = [];
      for (const example of RESEARCH_TEMPLATE_EXAMPLES) {
        try { items.push({ id: example.id, state: 'preserved', record: await store.read(example.id) }); }
        catch (error) {
          if (error.code !== 'TEMPLATE_NOT_FOUND') throw error;
          items.push({ id: example.id, state: 'created', record: await store.save(example) });
        }
      }
      send(200, { items });
    } else if (!action) {
      fields(input, ['expectedRevision', 'template']); send(200, await store.save({ id, ...input }));
    } else if (action === 'copy') {
      fields(input, ['newId', 'name', 'revision']); send(201, await store.copy({ id, ...input }));
    } else if (action === 'enabled') {
      fields(input, ['expectedRevision', 'enabled']); send(200, await store.setEnabled({ id, ...input }));
    } else if (action === 'preview') {
      fields(input, ['revision', 'parameters']); send(200, await store.preview({ id, ...input }));
    } else send(405, { error: 'METHOD_NOT_ALLOWED' });
  } catch (error) {
    const code = typeof error.code === 'string' && /^[A-Z0-9_]{1,80}$/.test(error.code) ? error.code : 'TEMPLATE_REQUEST_FAILED';
    send(error.status ?? statusFor(code), { error: code });
  }
  return true;
}
