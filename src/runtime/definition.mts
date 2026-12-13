import { pdfSnapshotBinding } from '../pdf-input.mjs';
import { documentCatalogBinding } from '../source.mjs';
import { INTERACTION_PROFILE } from '../human-interaction.mjs';
import { RESPONSE_PROFILE } from '../human-response.mjs';
import { PUBLICATION_BINDING } from '../publication.mjs';
import type { createTaskTime } from '../temporal.mjs';
import type { Prepared } from './prepare.mts';

// Persist the public binding view, never the live gateway, callbacks or document bytes.
// The order and omission of optional fields remain part of the recovery contract.
export function runtimeConfiguration(
  {
    requireReport,
    dailyBudget,
    dailyBriefBudget,
    toolMenu,
    researchControl,
    directResponses,
    chartPromptRevision,
    reasoningEffort,
    researchProfile,
    knowledgeQueryEffects,
    reportDelivery,
    hostProjection,
    pdfInput,
    documentCatalog,
    authority,
    ordinaryResponse,
    multiResponse,
    interaction,
    publication,
    allowedTools,
    allowedDocuments,
    contextBytes,
    contextWorkingSetBytes,
    taskId,
    workingInput,
    gateway
  }: Prepared,
  temporal: ReturnType<typeof createTaskTime> | undefined,
  encodedCompaction: boolean
) {
  return {
    requireReport,
    ...(dailyBudget ? { dailyBriefBudget } : {}),
    ...(toolMenu ? { toolMenu } : {}),
    ...(researchControl ? { researchControl } : {}),
    ...(directResponses === true ? { directResponses: true } : {}),
    ...(chartPromptRevision ? { chartPromptRevision } : {}),
    ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    ...(researchProfile ? { researchProfile } : {}),
    ...(knowledgeQueryEffects ? { knowledgeQueryEffects } : {}),
    ...(reportDelivery === undefined ? {} : { reportDelivery }),
    ...(hostProjection ? { hostProjection } : {}),
    ...(pdfInput?.snapshot ? { pdfSnapshot: pdfSnapshotBinding(pdfInput.snapshot) } : {}),
    ...(documentCatalog ? { documentCatalog: documentCatalogBinding(documentCatalog) } : {}),
    ...(authority
      ? {
          documentProtection: {
            authorityId: authority.authorityId,
            libraryId: authority.libraryId
          }
        }
      : {}),
    ...(ordinaryResponse
      ? {
          ordinaryResponse: multiResponse ? INTERACTION_PROFILE : RESPONSE_PROFILE,
          ...(multiResponse ? { interaction } : {})
        }
      : {}),
    ...(temporal ? { taskTime: temporal } : {}),
    ...(publication ? { publication: PUBLICATION_BINDING.version } : {}),
    ...(allowedTools ? { allowedTools } : {}),
    ...(allowedDocuments ? { allowedDocuments } : {}),
    ...(contextBytes === undefined ? {} : { contextBytes }),
    ...(contextWorkingSetBytes === undefined ? {} : { contextWorkingSetBytes }),
    taskId,
    ...(workingInput
      ? {
          workingInput: {
            ...(workingInput.memoryLibrary
              ? { memoryLibraryId: workingInput.memoryLibrary.libraryId }
              : {}),
            ...(workingInput.compaction
              ? {
                  compaction: {
                    thresholdBytes: workingInput.compaction.thresholdBytes,
                    summaryTimeoutMs: workingInput.compaction.summaryTimeoutMs ?? 2000,
                    version: encodedCompaction
                      ? 'gateway-history-compaction@3'
                      : workingInput.compaction.mode === 'gateway'
                        ? 'gateway-history-compaction@2'
                        : 'history-compaction@1',
                    ...(encodedCompaction
                      ? {
                          encodedMaxBytes:
                            workingInput.compaction.encodedMaxBytes ??
                            gateway.inputBudget?.maxBytes ??
                            null
                        }
                      : {}),
                    ...(workingInput.compaction.mode === 'gateway'
                      ? { maxSummaryRounds: workingInput.compaction.maxSummaryRounds ?? 6 }
                      : {})
                  }
                }
              : {})
          }
        }
      : {})
  };
}
