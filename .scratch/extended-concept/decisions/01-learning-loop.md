Type: wayfinder:grilling
Status: resolved
Closed: 2026-12-29

## Parent

[extended-concept map](../map.md)

## Question

What is a learning loop? How does it differ from the existing course/lesson model, what pedagogical theories ground it, and how does it compose into topics — establishing the core content unit the rest of the extended concept builds on?

Specifically:
- What does a "loop" consist of (content, activity, assessment, feedback)?
- Which pedagogical frameworks are explicitly referenced (e.g. retrieval practice, spaced repetition, Bloom's taxonomy, Rosenshine's principles)?
- How do loops relate to each other — sequential, branching, prerequisite?
- How are loops grouped into topics, and how do topics relate to the existing course/subject model?
- What does a teacher author when building a loop vs a lesson?

## Answer

**Hierarchy**: Teacher → Course → Topic → Loop. Course stays the unit teachers publish and subscribers get access to. Lesson is retired as a content unit.

**Topic**: a teacher-authored section of a Course, linked to exactly one curriculum node within the Course's subject and KeyStage. Topics belong to their teacher (two teachers may each have a Topic on the same node). A Topic contains only an ordered sequence of Loops; no Topic-level assessment for now (passed to Marking as a possibility).

**Loop**: one learning objective followed by five stages in a fixed, platform-enforced order. Teachers fill every stage; they cannot skip or reorder stages. Learners see a Loop called a "Lesson"; "Loop" is the domain and teacher-facing term.

1. **Recall**: retrieval questions chosen by the platform from the Check questions of Loops the learner has already done in the same Course, at spaced intervals. Each learner's Recall reflects their own history. When history is too thin (first Loop, early Loops), the Course's teacher-written prior-knowledge questions fill in, so Recall is never skipped. Teachers may add their own Recall questions.
2. **Teach**: explanation in small steps; each step may include images, video or a worked example, and may end with a quick check-for-understanding question. Quick questions don't count towards the result. Media types and hosting are build decisions.
3. **Practise**: questions marked instantly one at a time; guided questions with teacher-written hints first, then independent questions without. Does not count towards the result.
4. **Check**: a short assessment against the objective; the Loop's single measure of how the learner did.
5. **Feedback**: shown immediately after Check; pre-written by the teacher: an explanation per Check question and a next-step message chosen by result. Applies to auto-markable questions; feedback on open-ended answers belongs to Marking.

**Progress**: a Loop is completed when the learner submits Check, whatever the score; the Check result is recorded separately (two signals: how far, how well). Learners may always move on; Feedback recommends revisiting after a weak result, and weak results bring those questions back sooner in Recall.

**Pedagogical grounding** (named in the spec): Rosenshine's Principles of Instruction (backbone), retrieval practice and spaced repetition (Recall), formative assessment (Check and Feedback). Bloom's taxonomy optional, as a label for question demand only.

**What a teacher authors**: per Course, prior-knowledge questions; per Loop, the objective, Teach steps, Practise questions and hints, Check questions, and Feedback. Today's Lesson is a single block of text with a completed flag; a Loop replaces it with this structure.

**Constraints carried forward**:
- Recall is limited to the same Course for now, but the design must not preclude extending it across Courses where applicable.
- The single ordered sequence is the default route; the aspiration is personalised learning routes driven by a knowledge graph (recorded in the map's Not yet specified).

Glossary updated: Course (now contains Topics), and new entries Topic, Loop, Recall, Prior-knowledge questions, Teach, Practise, Check, Feedback.
