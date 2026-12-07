export const rows = [
  ['name', 'value'],
  ['synthetic', '=1+1'],
  ['quoted', 'a,b']
];
export function csvGateway({ before } = {}) {
  let calls = 0;
  return {
    mode: 'fixture',
    get calls() {
      return calls;
    },
    async next(request) {
      calls++;
      await before?.(calls, request);
      const results = request.messages.filter((m) => m.role === 'tool').map((m) => m.result),
        source = results.find((r) => r.callId === 'csv-read')?.value,
        csv = results.find((r) => r.callId === 'csv-create')?.value,
        save = results.find((r) => r.callId === 'csv-save')?.value;
      if (!source)
        return {
          kind: 'calls',
          calls: [
            { id: 'csv-read', name: 'read_page', arguments: { documentId: 'atlas-a', page: 1 } }
          ]
        };
      if (!csv)
        return {
          kind: 'calls',
          calls: [{ id: 'csv-create', name: 'create_csv', arguments: { rows } }]
        };
      if (!save)
        return {
          kind: 'calls',
          calls: [
            {
              id: 'csv-save',
              name: 'save_report',
              arguments: {
                text: 'Synthetic attachment report [1].',
                sourceIds: [source.sourceId],
                attachmentIds: [csv.artifactId]
              }
            }
          ]
        };
      return { kind: 'final', text: 'Report and CSV saved.' };
    }
  };
}
