Type: wayfinder:map
Status: open
Coordinator: charting-extended-concept

## Destination

An extended product concept spec for archouse learn that introduces parents as a third actor alongside teachers and learners, structures teaching content as pedagogically-grounded learning loops organised into curriculum-linked topics, establishes a platform-owned UK curriculum taxonomy/ontology with AI grounding and deviation detection, and adds marking capability, richer AI tools for teachers, and parent progress tracking — covering the three-actor identity and safeguarding model throughout.

## Notes

Domain: UK schools, KeyStage KS1–KS4, 11 curriculum subjects. Builds on decisions in `.scratch/core-concept/` — treat those as settled. Load `grilling` and `domain-modeling` skills for every HITL ticket. Standing preference: v1 scope is the publish + subscribe loop extended with loops/topics/marking; pitched questions, seminars, and live AI belong in the spec but are deferred from v1 build.

## Decisions so far

<!-- empty -->

## Added so far

<!-- empty -->

## Not yet specified

- How learning loops compose with each other (sequences, prerequisites, branching)
- Exact AI model requirements for curriculum grounding and teacher assistance
- Notification model for parents (push, email, in-app)
- Payment/access model changes introduced by parent actor

## Out of scope

- Seminar technology and live AI (spec mention only, deferred from v1)
- School admin / institutional accounts (resolved out-of-scope in core-concept)
- Monetisation model (business model decision, not concept spec)

---

## Open tickets

- [ ] [01 — What is a learning loop?](tickets/01-learning-loop.md)
- [ ] [02 — Three-actor identity and safeguarding model](tickets/02-identity-model.md)
- [ ] [03 — Platform curriculum taxonomy and ontology](tickets/03-curriculum-taxonomy.md) `blocked by 01`
- [ ] [04 — AI curriculum grounding and deviation detection](tickets/04-ai-grounding.md) `blocked by 03`
- [ ] [05 — Marking capability](tickets/05-marking.md) `blocked by 01`
- [ ] [06 — Parent tracking and progress visibility](tickets/06-parent-tracking.md) `blocked by 02`
- [ ] [07 — AI teacher tools for content creation](tickets/07-ai-teacher-tools.md) `blocked by 01, 04`
- [ ] [08 — Topic and loop discovery for learners](tickets/08-discovery.md) `blocked by 01, 02`
