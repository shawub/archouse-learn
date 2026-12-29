Type: wayfinder:map
Status: open
Coordinator: charting-extended-concept

## Destination

An extended product concept spec for archouse learn that introduces parents as a third actor alongside teachers and learners, structures teaching content as pedagogically-grounded learning loops organised into curriculum-linked topics, establishes a platform-owned UK curriculum taxonomy/ontology with AI grounding and deviation detection, and adds marking capability, richer AI tools for teachers, AI summaries of existing content for grab-and-go learning that leads into deeper learning, and parent progress tracking — covering the three-actor identity and safeguarding model throughout.

## Notes

Domain: UK schools, KeyStage KS1–KS4, 11 curriculum subjects. Builds on decisions in `.scratch/core-concept/` — treat those as settled. Load `grilling` and `domain-modeling` skills for every HITL ticket. Standing preference: v1 scope is the publish + subscribe loop extended with loops/topics/marking; pitched questions, seminars, and live AI belong in the spec but are deferred from v1 build.

## Decisions so far

- [What is a learning loop?](decisions/01-learning-loop.md): Course → Topic → Loop (Lesson retired); a Loop is one objective plus fixed stages Recall → Teach → Practise → Check → Feedback; spaced Recall from earlier Checks in the same Course; complete on submitting Check, result kept separately; learners always free to move on; learners see "Lesson".

## Added so far

- Terms: **Topic**, **Loop** (learner-facing "Lesson"), **Recall**, **Prior-knowledge questions**, **Teach**, **Practise**, **Check**, **Feedback**
- Changed term: **Course** now contains Topics, not Lessons
- Model: Teacher → Course → Topic → Loop; fixed, platform-enforced Loop shape
- Model: completion (Check submitted) and Check result as two separate progress signals

## Not yet specified

- Personalised learning routes: beyond the default single ordered sequence of Loops, use a knowledge graph (likely from the curriculum ontology, ticket 03) to offer each learner a personalised route
- Recall across Courses: v1 Recall stays within one Course; how it could extend across Courses where applicable
- Exact AI model requirements for curriculum grounding and teacher assistance
- Notification model for parents (push, email, in-app)
- Payment/access model changes introduced by parent actor

## Out of scope

- Seminar technology and live AI (spec mention only, deferred from v1)
- School admin / institutional accounts (resolved out-of-scope in core-concept)
- Monetisation model (business model decision, not concept spec)
- Moving existing Lessons into the Loop shape: a build decision that depends on how much real content exists at launch ([What is a learning loop?](decisions/01-learning-loop.md))

---

## Open tickets

- [ ] [02 — Three-actor identity and safeguarding model](tickets/02-identity-model.md)
- [ ] [03 — Platform curriculum taxonomy and ontology](tickets/03-curriculum-taxonomy.md)
- [ ] [04 — AI curriculum grounding and deviation detection](tickets/04-ai-grounding.md) `blocked by 03`
- [ ] [05 — Marking capability](tickets/05-marking.md)
- [ ] [06 — Parent tracking and progress visibility](tickets/06-parent-tracking.md) `blocked by 02`
- [ ] [07 — AI teacher tools for content creation](tickets/07-ai-teacher-tools.md) `blocked by 04`
- [ ] [08 — Topic and loop discovery for learners](tickets/08-discovery.md) `blocked by 02`
- [ ] [09 — AI summaries for grab-and-go learning](tickets/09-ai-summaries.md) `blocked by 07, 08`
