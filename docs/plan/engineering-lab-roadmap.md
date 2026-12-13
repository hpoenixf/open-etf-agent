**English** | [简体中文](engineering-lab-roadmap.zh-CN.md)

# Engineering Lab: infrastructure and distributed systems roadmap

**Status: planned (2026-12-13).** Tracking epic [#184](https://github.com/hpoenixf/open-etf-agent/issues/184). This optional learning and engineering track uses actual Open ETF Agent workflows (scheduled research, report publication and delivery) to compare architecture choices. It does not change the [core product roadmap](v1-to-v2.md), the [application/integration track](application-integration-roadmap.md), the existing capability comparison, or any release gate. No production adoption, release number or date is promised.

## Work packages and sequence

| Priority / package | Concrete workflow and skills | Acceptance evidence | Dependency |
| --- | --- | --- | --- |
| P0 · [LAB-01 / #185](https://github.com/hpoenixf/open-etf-agent/issues/185) | Docker/Compose; reproducible non-root image, Git PR, CI checks, immutable artifact promotion | Clean checkout, synthetic run and original report readback across restart; restore/rollback receipts | Existing CLI and deployment |
| P0 · [LAB-02 / #186](https://github.com/hpoenixf/open-etf-agent/issues/186) | PostgreSQL: query plans, indexes, connection pools, isolation, contention and recovery | Fixed workload, comparable p50/p95/p99, locks, rollback and backup restoration; preserve accounting | Existing native persistence; reuse #154 |
| P1 · [LAB-03 / #187](https://github.com/hpoenixf/open-etf-agent/issues/187) | Redis cache-aside for reference data; TTL, invalidation, hot keys and fallback | Hit rate, latency, upstream requests, freshness and behavior during cache outage; no cache of authority | LAB-01 |
| P1 · [LAB-04 / #188](https://github.com/hpoenixf/open-etf-agent/issues/188) | Kafka for synthetic confirmed research occurrences; events, partitions, consumer groups, offset, retries and DLQ | Replay, rebalance, crashes and broker outage; queue lag and throughput; one durable business effect per intended identity, no blind model retry | LAB-01; reuse #179 where relevant |
| P1 · [LAB-05 / #189](https://github.com/hpoenixf/open-etf-agent/issues/189) | Transactional outbox and report notifications; reliable handoff, reconciliation and idempotency | Crash before/after commit, acknowledgement loss, duplicate consumption and fake-delivery readback; distinguish unknown external outcome | LAB-02; Kafka optional; related #180 |
| P1 · [LAB-06 / #190](https://github.com/hpoenixf/open-etf-agent/issues/190) | Multi-instance Worker/API; lease, fencing, heartbeat, capacity and recovery | Concurrent claims, network/DB/process failure, cancellation and stale writer rejection; bounded throughput/recovery measures and accounting | LAB-01/02 |
| P2 · [LAB-07 / #191](https://github.com/hpoenixf/open-etf-agent/issues/191) | Optional notification microservice: independent rollout, HTTP/event contract, service DNS, timeout, backpressure and circuit breaker | Compare monolith and service, compatibility and isolated failure; no research publication disruption | LAB-05/06 |
| P2 · [LAB-08 / #192](https://github.com/hpoenixf/open-etf-agent/issues/192) | Local Kubernetes: deployments, services, probes, resource limits, storage, rollout; Prometheus/Grafana or equivalent and incident response | Controlled scaling, pod/dependency failures, restore, SLO and RTO/RPO evidence, incident runbook | LAB-01/06; LAB-07 optional |

P0/P1/P2 are priorities within the Lab, not the product schedule. Work on database and Compose foundations first; optional cache/transport experiments can evolve independently. Finish a bounded package with evidence before claiming it qualified. Prefer local containers or a disposable cluster; no purchase or production migration is implied.

## Architecture and safety

- Reuse the original Session, Run, Admission, Publication, Schedule and Delivery owners; adapters must not create competing authority, permission or accounting state. Compare database-backed coordination against optional queues and in-process modules against services rather than assuming distribution is better.
- Keep CLI quickstart, existing lightweight deployment and provider-free tests supported without Redis, Kafka or Kubernetes. Experimental dependencies must be explicit, opt-in, pinned and resource-bounded. Cache keys include appropriate identity and freshness; cache is not a source of authoritative financial or access facts.
- Use synthetic research inputs, fake providers, a test delivery sink and isolated databases/namespaces by default. No personal holdings, raw traces, secrets, actual recipients, unbounded paid calls or production changes. Unknown paid/provider effects must be reconciled before retry. At-least-once messaging does not imply exactly-once external delivery.
- Git and CI/CD are cross-cutting: a reviewed PR, reproducible locked build, applicable existing regression gates, targeted integration smoke, artifact identity and rollback evidence. Do not weaken existing gates to accommodate a lab.
- Production promotion is a separate decision: demonstrate user demand, compare simpler alternatives, measure reliability/latency/cost and migration/rollback, and obtain separate approval and qualification. Do not add a mandatory platform just for learning.

## Definition of done and learning evidence

Each issue should deliver an ADR explaining the problem, mechanism and alternatives (including why not to adopt), runnable commands/fixtures, pinned versions and workload, baseline and candidate measurements, fault injection and invariants, explicit limitations and a safe teardown/runbook. Record negative results. Synthetic load, offline tests, real service integration, release and hosted qualification remain distinct. A successful lab demonstrates a particular mechanism, not broad production readiness or individual mastery. The reviewer should be able to reproduce the scenario, explain the failure mode and justify the design without relying on generated code alone.

Existing foundations: [PostgreSQL deployment](../hosted-project-postgres.md) · [scheduled delivery](../schedule-delivery.md) · [deployment recovery](../deployment-recovery.md) · [operator observability](../operator-observability.md).
