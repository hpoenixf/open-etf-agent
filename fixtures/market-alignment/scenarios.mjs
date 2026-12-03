import {readFileSync} from 'node:fs';
const baseline = JSON.parse(readFileSync(new URL('./cross-market.json', import.meta.url), 'utf8'));
export const crossMarket = () => structuredClone(baseline);
export function sameMarket() {
  const request = crossMarket();
  request.anchors = ['2026-11-24T22:00:00.000Z', '2026-11-25T22:00:00.000Z'];
  request.timeZone = 'America/New_York';
  request.policy.timeAlignment = 'strict';
  request.right.instrument.market = 'SYNTH-US';
  request.right.observations = request.right.observations.filter(row => ['2026-11-24', '2026-11-25'].includes(row.tradingDate))
    .map(row => ({...row, observedAt: row.tradingDate + 'T21:00:00.000Z', receivedAt: row.tradingDate + 'T21:30:00.000Z'}));
  request.calendars = request.calendars.filter(row => row.venue === 'SYNTH-US');
  return request;
}
export function lateQuote() {
  const request = crossMarket();
  request.right.observations[1].receivedAt = '2026-11-25T10:00:00.000Z';
  return request;
}
export function missingNav() {
  const request = crossMarket();
  request.right.observations[1].value = null;
  request.right.observations[1].missingReason = 'not-published';
  return request;
}
