// Existing Runtime/Session import path; decision logic lives in the typed core.
export {
  ORIGINAL_READ_CORRECTION,
  controlErrorCode,
  decideRunControl,
  matchesOriginalReadCorrection,
  validateControlObservations
} from './runtime/run-control.mts';
