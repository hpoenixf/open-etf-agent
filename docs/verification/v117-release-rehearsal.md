# v1.0.17 · public deployment recovery rehearsal

The public release build recipe from [#63](https://github.com/hpoenixf/open-etf-agent/pull/63) is reused. The only functional addition is an isolated, provider-free rehearsal for a pinned previous/candidate pair. It verifies both archive identity and exact report readback, exercises failed startup and controller interruption, and restarts the candidate against two independent configurations.

- Source implementation and tests originally qualified on [1c1a76f](https://github.com/hpoenixf/open-etf-agent/commit/1c1a76f1b968761ecb17c38fbd3be74472f6dd22). Its [Ubuntu rehearsal](https://github.com/hpoenixf/open-etf-agent/actions/runs/46653895920/job/142665043680) passed the two independent builds, loopback recovery and cold restart.
- The three reviewed files were transferred byte-for-byte to [c6b9f4f](https://github.com/hpoenixf/open-etf-agent/commit/c6b9f4fea7e8db8ce7306304130fa7d80c033739), directly on top of v1.0.16. The eight Python regression cases passed again on that integration. No provider or hosted service was contacted.
- The earlier archive digest is evidence for its own fixed source, not the digest of this integration or any hosted deployment. This module does not certify production routing, service or credential bindings, scheduler promotion, or PostgreSQL recovery.

Run the regression checks with `python3 -m unittest discover -s test -p deploy_rehearsal_test.py -v`. For the end-to-end procedure, see [Deployment recovery](../deployment-recovery.md#isolated-activation-and-recovery-rehearsal).
