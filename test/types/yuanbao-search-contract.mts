import { callYuanbaoSearchMcp, type YuanbaoRequest } from '../../src/web/yuanbao-search-mcp.mts';
async function searchContract(request: YuanbaoRequest) {
  const raw = await callYuanbaoSearchMcp(request);
  // @ts-expect-error the fixed endpoint cannot be supplied by the request
  await callYuanbaoSearchMcp({ ...request, endpoint: 'elsewhere' });
  // @ts-expect-error search results are not trusted document objects
  const pages = raw.Pages;
  void pages;
}
void searchContract;
