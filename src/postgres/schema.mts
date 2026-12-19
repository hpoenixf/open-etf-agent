// Tables installed by the version 1 PostgreSQL migration.
export const requiredTables = Object.freeze([
  'owner_bindings',
  'roots',
  'runs',
  'publication_versions',
  'publication_events',
  'session_control_facts',
  'child_operation_receipts',
  'ordinary_responses',
  'human_interactions',
  'document_authority',
  'document_grants',
  'protected_dependencies',
  'protected_outputs',
  'protected_query_facts',
  'knowledge_query_usage',
  'knowledge_query_effects',
  'schedule_definitions',
  'schedule_occurrences',
  'capacity',
  'requests',
  'fallback_routes',
  'expiry_stops',
  'local_releases'
] as const);

// Publication revisions, stop/release receipts and other immutable facts are
// append-only under the runtime role. Only these state tables require UPDATE.
const dailyStateTables = [
  'daily_watch',
  'daily_occurrence',
  'daily_digest_config',
  'daily_digest_day'
] as const;
export const dailyTables = Object.freeze(['daily_binding', ...dailyStateTables] as const);
const jaegerReceiptStateTables = Object.freeze([
  'jaeger_receipt_clock',
  'jaeger_receipt_slots'
] as const);
export const jaegerReceiptTables = Object.freeze([
  'jaeger_receipt_owner',
  ...jaegerReceiptStateTables
] as const);
export const mutableTables = Object.freeze([
  'roots',
  'runs',
  'publication_events',
  'ordinary_responses',
  'human_interactions',
  'document_grants',
  'knowledge_query_usage',
  'knowledge_query_effects',
  'schedule_occurrences',
  'capacity',
  'requests',
  ...dailyStateTables,
  ...jaegerReceiptStateTables
] as const);

// Additive, administrator-installed capabilities. Absence keeps ordinary v1
// projects usable; a feature owner must refuse a Run requiring its table.
export const optionalTables = Object.freeze([
  'request_usage',
  'answer_feedback_events',
  'household_events',
  'research_delivery_parts',
  'research_follow_up_events',
  ...dailyTables,
  ...jaegerReceiptTables
] as const);
