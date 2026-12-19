/**
 * Adapt a local observation fixture through the optional official Data SDK.
 * Importing this module does not load the SDK. Call this factory only when the
 * application explicitly enables the SDK provider.
 */
export async function officialProvider(config) {
  if (!config || typeof config !== 'object' || !config.query || !Array.isArray(config.observations))
    throw new Error('INVALID_OFFICIAL_CONFIG');

  let readFund;
  try {
    ({ readFund } = await import('@fundlix/data'));
  } catch {
    throw new Error('OFFICIAL_SDK_UNAVAILABLE');
  }
  const { query, observations } = config;
  const sample = observations.find(
    (row) =>
      row?.metric === query.metric &&
      row?.status === 'available' &&
      row?.fund?.market === query.fund?.market &&
      row?.fund?.code === query.fund?.code &&
      (row?.fund?.shareClass ?? null) === (query.fund?.shareClass ?? null)
  );
  if (!sample) throw new Error('OFFICIAL_METRIC_UNAVAILABLE');
  const capabilities = [
    {
      metric: query.metric,
      title: config.title ?? query.metric,
      revision: config.revision ?? '1',
      subject: `${query.fund.market}:${query.fund.code}${query.fund.shareClass ? `:${query.fund.shareClass}` : ''}`,
      unit: sample.unit,
      currency: sample.currency,
      basis: sample.basis
    }
  ];

  return {
    capabilities,
    async query(metric, { on }) {
      if (metric !== query.metric) throw new Error('OFFICIAL_METRIC_MISMATCH');
      const result = await readFund({ ...query, metric, on, knownBy: null }, observations);
      if (result.status === 'missing') return [];
      if (result.status !== 'available' || !result.observation)
        throw new Error('OFFICIAL_RESULT_UNAVAILABLE');
      const row = result.observation;
      if (
        row.metric !== capabilities[0].metric ||
        row.unit !== capabilities[0].unit ||
        row.currency !== capabilities[0].currency ||
        row.basis !== capabilities[0].basis ||
        row.fund?.market !== query.fund.market ||
        row.fund?.code !== query.fund.code ||
        (row.fund?.shareClass ?? null) !== (query.fund.shareClass ?? null)
      )
        throw new Error('OFFICIAL_IDENTITY_MISMATCH');
      return [row];
    }
  };
}
