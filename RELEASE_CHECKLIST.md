# MeshDrop v1 release candidate

Scope: local-network delay-tolerant desktop/browser prototype, not a certified emergency service. Router-free radio networking, mobile clients, large attachments and production security certification are out of scope for v1.

## Evidence from developer manual tests
Reported PASS on three local peer instances: public and reverse broadcast, private messaging, file sharing, duplicate prevention (5); offline store-and-forward (7); restricted topology multi-hop (6, including forward retest); restart recovery (7 excluding repeated forward test). Total 25 distinct checklist items. These are developer-reported results from the earlier revision, not automated results for this branch.

## Release gates
- [ ] On this branch: npm ci, npm run build, npm run lint, npm audit.
- [ ] Two peers with separate bridge ports and data directories; run node scripts/benchmark.mjs 8787 8789 20. Use disposable test storage because the benchmark sends real test messages. Record delivery percentage and p50/p95 round-trip-through-bridges delivery time (single host clock, not physical LAN latency).
- [ ] Repeat prior offline, private, multi-hop and persistence tests.
- [ ] Restart backend while UI stays open; verify automatic reconnection.
- [ ] Mac and Windows on same LAN: verify discovery, messages, file integrity, private isolation, SOS and offline recovery with WAN disconnected. Physical test results need explicit confirmation.
- [ ] Verify no runtime data or private keys are tracked: git ls-files .meshdrop; git check-ignore .meshdrop/.
- [ ] Review security limitations and tag only after passing acceptance gates.

## Limits
History is capped at 500 entries, 24-hour validity and attachment cache limit; file size up to 128 KiB. Public mode is not confidential. Private chat uses manually verified contact keys and does not provide forward secrecy. Signed receipts are not proof of human receipt or protection against malicious peers. Replay is best effort and currently republishes history every 15 seconds. Browser queue is volatile. No production reliability or security guarantees.
