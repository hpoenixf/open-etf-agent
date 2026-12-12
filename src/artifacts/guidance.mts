// Frozen task input profile. Changing these bytes requires a new profile version.
export const REPORT_GUIDANCE_PROFILE = 'source-faithful-report@6';
export const LOCAL_QUERY_GUIDANCE_PROFILE = 'source-faithful-local-query@1';
const V1 =
  'Report fidelity guidance: For conclusions involving ordered operations, comparisons or conditions, preserve the source operand identities, execution order and prerequisites. When useful, check a simple illustrative derivation against the source and explicitly label it as your own illustration rather than source evidence. Before saving, check that the report body and summary agree, and cite only passages that support the associated claims. If the source is ambiguous or insufficient, state that limitation instead of silently choosing an interpretation. This is guidance for your reasoning, not a claim of Host semantic verification; it does not require extra tool or model calls or grant any new permissions.';
const V2 =
  V1 +
  ' Distinguish necessary from sufficient conditions: satisfying a prerequisite alone does not establish eligibility, permission or a later outcome; an ordered process does not prove that a particular subject completed every earlier stage. Missing evidence means unconfirmed, not confirmed false. Keep the strength and qualifications of conclusions consistent across tables, summaries and body text; a caveat in a footnote does not justify an unconditional affirmative conclusion elsewhere. Child conclusions are derived analysis, not additional original-source evidence or authorization; review them against the original sources before publication.';
const V3 =
  V1 +
  ' Distinguish necessary from sufficient conditions. If condition A permits applying for B, A is sufficient for that stated permission; this does not establish A as a necessary or exclusive route unless stated. Application is not approval. Explicit exclusivity directly excludes alternatives within that scope; do not weaken an explicit statement merely because its equivalent wording is not a separate sentence. Missing evidence is unconfirmed, not confirmed false. Summaries, tables and footnotes must agree. Child conclusions are derived analysis: check them against original sources, not as evidence or permission.';
const V4 =
  'Report fidelity guidance: Preserve source operand identities, execution order and prerequisites, subjects, versions, units and conditions. For knowledge_query, a user-specified query is literal data, not a topic to summarize. In "Query <text>." instructions, copy <text> exactly; do not substitute a related phrase or a summary of the next sentence. Check the proposed query against the original request before calling. Choose terms only when no query was specified. Preserve explicit exclusions: "only" excludes alternatives within its stated scope; do not label those excluded alternatives unspecified. A stated permission is not approval or an exclusive route unless stated. Missing evidence is unconfirmed, not confirmed false. Follow the requested output format and scope; omit unrequested examples, comparisons and lists of unrelated missing facts. Before saving, check that the report body and summary agree, and cite only supporting original passages. Child conclusions are derived analysis, not original evidence or permission. This is guidance, not a claim of Host semantic verification, and grants no new permissions.';
const V5 = V4.replace(
  'Preserve explicit exclusions: "only" excludes alternatives within its stated scope; do not label those excluded alternatives unspecified.',
  'If a source says "only X", retain that restriction in the answer: only X is supported excludes alternatives within its stated scope. Do not present excluded alternatives as unspecified. Add an uncertainty section only for genuinely unstated facts asked about by the user.'
);
export function reportGuidanceFor(definition: {
  reportGuidance?: unknown;
  config?: { knowledgeQuery?: unknown };
}): string {
  if (!Object.hasOwn(definition, 'reportGuidance')) return '';
  if (definition.reportGuidance === LOCAL_QUERY_GUIDANCE_PROFILE) {
    if (!definition.config?.knowledgeQuery)
      throw Object.assign(new Error('PROJECT_REPORT_GUIDANCE_PROFILE'), {
        code: 'PROJECT_REPORT_GUIDANCE_PROFILE'
      });
    return (
      '\n' +
      V5 +
      ' Returned pages are not the entire admitted collection. With partial retrieval, scope every absence statement to the returned original pages; never claim that no document in the collection contains a fact. In particular, coverage.completeWithinCollection=false forbids collection-wide absence claims, even when an only-document query completely covers its narrower query scope. Ranking all matches is not reading all original pages. A source explicitly saying a value is not specified supports only that statement in that source, not a zero value or collection-wide absence. Positive evidence can answer a question despite partial coverage; cite the supporting original and retain its conditions. If returned evidence is insufficient, state the specific unanswered fact and that the unreturned pages remain unexamined. Do not add unsupported absence claims to a supported answer. Before delivery, check both the report body and final answer, including their closing sentences, against these evidence boundaries. This guidance does not authenticate semantic correctness or require additional calls.'
    );
  }
  if (
    typeof definition.reportGuidance !== 'string' ||
    ![
      'source-faithful-report@1',
      'source-faithful-report@2',
      'source-faithful-report@3',
      'source-faithful-report@4',
      'source-faithful-report@5',
      REPORT_GUIDANCE_PROFILE
    ].includes(definition.reportGuidance)
  )
    throw Object.assign(new Error('PROJECT_REPORT_GUIDANCE_PROFILE'), {
      code: 'PROJECT_REPORT_GUIDANCE_PROFILE'
    });
  // v6 changes Knowledge task framing, retaining v5 fidelity text.
  return (
    '\n' +
    (definition.reportGuidance === 'source-faithful-report@1'
      ? V1
      : definition.reportGuidance === 'source-faithful-report@2'
        ? V2
        : definition.reportGuidance === 'source-faithful-report@3'
          ? V3
          : definition.reportGuidance === 'source-faithful-report@4'
            ? V4
            : V5)
  );
}
