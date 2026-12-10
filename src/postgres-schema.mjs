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
]);

export const dailyTables = Object.freeze(['watch', 'occurrence', 'digest_config', 'digest_day']);

// Publication revisions, stop/release receipts and other immutable facts are
// append-only under the runtime role. Only these state tables require UPDATE.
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
  ...dailyTables
]);

// Additive, administrator-installed capabilities. Absence keeps ordinary v1
// projects usable; a feature owner must refuse a Run requiring its table.
export const optionalTables = Object.freeze(['research_delivery_parts', ...dailyTables]);
