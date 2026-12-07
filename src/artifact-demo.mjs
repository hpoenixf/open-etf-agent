// Original synthetic structured rows; proposals use the same Runtime/Host as all other cases.
export function createArtifactDemoGateway() {
  let step = 0;
  return {
    mode: 'fixture',
    async next({ messages }) {
      step++;
      const call = (name, args) => ({
        kind: 'calls',
        calls: [{ id: 'artifact-step-' + step, name, arguments: args }]
      });
      if (step === 1) return call('read_page', { documentId: 'atlas-a', page: 1 });
      if (step === 2) return call('read_page', { documentId: 'atlas-b', page: 1 });
      if (step === 3)
        return call('create_csv', {
          rows: [
            ['feature', 'version A', 'version B'],
            ['free formats', 'CSV', 'CSV, Markdown'],
            ['rows/export', '120', '300'],
            ['connection', 'online', 'online']
          ]
        });
      const values = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
      if (step === 4)
        return call('save_report', {
          text: '# Synthetic functionality change table\n\nThe attached CSV is deterministically encoded from explicit synthetic rows. Both acquired pages remain the source snapshots. Runtime evidence, not model quality scoring.',
          sourceIds: values.filter((v) => v?.sourceId).map((v) => v.sourceId),
          attachmentIds: [values.find((v) => v?.artifactId).artifactId]
        });
      return { kind: 'final', text: 'Report and CSV saved with actual receipts.' };
    }
  };
}
