import { fetchWindFundDailyClose } from '../../src/adapters/wind/wind-fund.mts';

const query = { windCode: '000001.SZ', beginDate: '2030-01-01', endDate: '2030-01-02' };
const result = await fetchWindFundDailyClose(query, {
  onResponseShape(shape) {
    const schema: 'wind-fund-response-shape@1' = shape.schemaVersion;
    void schema;
    // @ts-expect-error Diagnostics report field shapes, not original vendor content.
    void shape.structured?.original;
  }
});
const period: '1d' = result.source.period;
const close: number = result.rows[0].close;
const identity: 'response-column' | 'request-only' = result.identityConfirmation;
void [period, close, identity];
// @ts-expect-error The caller cannot replace the endpoint.
void fetchWindFundDailyClose(query, { url: 'https://example.invalid' });
// @ts-expect-error A complete requested date range is required.
void fetchWindFundDailyClose({ windCode: '000001.SZ', beginDate: '2030-01-01' });
