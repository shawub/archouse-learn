# archouse learn

A UK-school learning platform where teachers publish courses and learners discover and subscribe to them.

## Language

**User**:
A person with an account on archouse learn. A user may act as a teacher (publishing courses, hosting seminars), a learner (subscribing to other teachers, consuming courses), or both simultaneously. These are non-exclusive capabilities, not a fixed identity.
_Avoid_: Account, Member

**Learner**:
The capability a user exercises when subscribing to teachers and consuming published courses. Any user can be a learner.
_Avoid_: Student, Pupil

**Teacher**:
The capability a user exercises when publishing courses and hosting seminars. Any user can be a teacher.
_Avoid_: Educator, Instructor

**Interests**:
The subjects and KeyStages a user selects to filter teacher discovery. Set at sign-up, editable. Used only as search/browse filters — not for algorithmic personalisation or recommendations.
_Avoid_: Preferences, Topics

**Subscribe**:
The act of a learner gaining access to all of a teacher's published courses. One subscription covers the full teacher catalogue.
_Avoid_: Enrol (per-course), Follow

**Subscription**:
The relationship between a learner and a teacher, created by subscribing. Grants access to all current and future published courses by that teacher.
_Avoid_: Enrollment, Registration

**Publish**:
The act of a teacher making a course discoverable to learners on the platform. Published courses appear in search results and are accessible to subscribed learners. A teacher can unpublish a course to remove it from discovery; subscriber-retention behaviour on unpublish is an implementation decision.
_Avoid_: Release, Share

**Course**:
The primary unit of published content. A teacher publishes one or more Courses; each Course covers one subject and KeyStage and contains an ordered set of Topics.
_Avoid_: Module, Class

**Topic**:
A teacher-authored section of a Course, linked to exactly one node of the platform's curriculum within the Course's subject and KeyStage. Topics belong to their teacher: two teachers may each have a Topic on the same curriculum node.
_Avoid_: Unit, Chapter, Module, Lesson

**Loop**:
The core unit of learning inside a Topic: one learning objective followed by five stages in a fixed order — Recall, Teach, Practise, Check, Feedback. The platform enforces the shape; the teacher writes what goes in each stage. Learners see a Loop called a "Lesson". The Loops in a Topic form one ordered sequence. A Loop is completed when the learner submits its Check, whatever the result.
_Avoid_: Learning loop (except where the longer form helps), Module, Unit; "Lesson" in teacher-facing or domain language

**Recall**:
The first stage of a Loop: retrieval questions on earlier material in the same Course, chosen by the platform from the Check questions of Loops the learner has already done, at spaced intervals. Uses the Course's prior-knowledge questions when the learner's history is too thin. Teachers may add their own.
_Avoid_: Starter, Warm-up, Review

**Prior-knowledge questions**:
Questions a teacher writes for a Course on what learners are expected to know before starting it. Used by Recall when there is no earlier material to draw on.
_Avoid_: Prerequisites, Diagnostic

**Teach**:
The second stage of a Loop: explanation in small steps, each of which may include images, video or a worked example, and may end with a quick question to check understanding. Quick questions do not count towards the result.
_Avoid_: Content, Lecture

**Practise**:
The third stage of a Loop: questions marked instantly one at a time — guided questions with hints first, then independent questions without. Practise does not count towards the result.
_Avoid_: Exercises, Homework

**Check**:
The fourth stage of a Loop: a short assessment against the Loop's objective. The Check result is the Loop's one measure of how well the learner did, recorded separately from completion. Learners may move on whatever the result.
_Avoid_: Test, Quiz, Exam

**Feedback**:
The fifth stage of a Loop, shown immediately after Check: the teacher's explanation for each Check question and a next-step message chosen by how well the learner did.
_Avoid_: Results, Marks

**Seminar**:
A standalone live event hosted by a teacher (not attached to a specific course). Subscription grants the right to RSVP; the teacher sets a capacity limit. Live sessions are one-way broadcasts with learner-submitted typed questions. A recording is available to all subscribers after the session.
_Avoid_: Session, Class, Live lesson, Webinar

**Ask**:
The verb for two distinct learner interactions with a teacher. "Ask a question" is attached to a specific lesson, private to the teacher by default; the teacher controls whether the Q&A is published to subscribers. "Ask for content" is a request for a new topic, visible only to the teacher. Learner identity is never exposed in published Q&A.
_Avoid_: Pitch, Submit, Post

## Relationships

- A **Teacher** publishes many **Courses**
- A **Course** contains an ordered set of **Topics**; each **Topic** links to one curriculum node
- A **Topic** contains an ordered sequence of **Loops**
- A **Course** has **Prior-knowledge questions**; **Recall** draws on them and on earlier **Check** questions in the same Course
- A **Learner** subscribes to many **Teachers** (one **Subscription** per Teacher)
- A **Subscription** grants access to all published Courses by that Teacher
- A **Teacher** hosts many **Seminars**; subscribed Learners may attend
