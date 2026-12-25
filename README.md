# PromptPlay

A lesson tool for private tutors who teach children one to one or in small groups. The tutor writes today's topic in one box and gets a lesson of short exercises, every child answers on their own phone while the tutor sees all answers on one screen, and afterwards each parent gets a note on WhatsApp and each child gets homework made from their own mistakes. The site also has step by step AI courses, where children learn prompting and make games with Claude.

One Node process, one SQLite file, no build step. Azerbaijani and English (notes for parents also in Russian).

## Run
```
npm install
cp .env.example .env   # set ANTHROPIC_API_KEY, ADMIN_EMAIL, ADMIN_PASSWORD
npm start              # http://localhost:3000
npm test               # offline end-to-end test with a fake Anthropic API
```
Needs Node >= 22.5 (built-in `node:sqlite`). Put it behind HTTPS (e.g. Caddy) for the pilot; students connect from home.

## The tutor side
| Address | What it is | Who opens it |
| --- | --- | --- |
| `/` | public home page for tutors, with the topic box | everyone |
| `/login` | sign up (name, email, password) or log in | tutors, admin |
| `/app` | the tutor's app: the box, groups, lessons, live grid, notes | tutors |
| `/join/<token>` | a group's permanent link: a nickname and in | children |
| `/play` | the child's page: live lesson, homework, results | children |
| `/r/<token>` | one lesson of one child, with the tutor's note | the parent, from WhatsApp |
| `/l/<token>` | a lesson one tutor gives to another, with "Use this lesson" | other tutors |
| `/admin.html` | who uses the site, cost, new passwords, course library | admin |

**How a lesson goes**
1. **Make**: the tutor writes a topic or pastes a text (`POST /api/tutor/lessons/draft`). The AI writes 6, 10 or 15 exercises with answers, hints and explanations. The tutor can change, move, remove or add any of them, or start from one of the twelve ready-made lessons in `server/ready/`, which need no AI.
2. **Teach**: "Start the lesson" opens it on the group's link. Each child works at their own pace and gets two tries. The tutor's grid shows every answer as it arrives, who is stuck for more than 90 seconds, who looks at something else and who raised a hand. A tap on a number shows everybody's answers, and the tutor can overrule any mark.
3. **Send**: "Finish the lesson" writes a note for each parent and about five homework questions from that child's mistakes. The tutor reads and changes them, sends the note with one tap to WhatsApp, and gives the homework, which waits on the same link.
4. **Remember**: every group and every child keeps a history. "Practise their mistakes" makes the next lesson from what the group got wrong.

**Exercise types**: `choice`, `gap` (every accepted answer is listed; case, spaces, final punctuation and English short forms do not matter), `short` (the AI marks by meaning, and raises an alert when a child writes something worrying) and `build` (the child makes a small game or a card with the AI helper). Choices and gaps are marked by the server without the AI. Right answers are never sent to a child's browser before the exercise is over.

**Where it lives**: `server/tutor.js` (routes and rules), `server/tutor-ai.js` (what the AI is asked and how its answers are checked), `public/tutor.*` (the app), `public/play.*` (the child's page). A group is a row in `classes` with `kind='group'`; lessons, played lessons, answers and notes are in `tutor_lessons`, `runs`, `answers` and `reports`.

**Add a ready-made lesson**: put `server/ready/<slug>.json` next to the others. Every text is one string or `{ "az": "...", "en": "..." }`. `npm test` checks that every exercise can be marked in both languages.

## Accounts
Tutors make their own account on `/login`. There is no email sending yet: when somebody forgets their password, the admin presses "New password" on `/admin.html` and passes the new one on. Children never need an account. The admin account comes from `.env`; use an email address there that is not a tutor's.

## Put it online
The app needs one server that is always on and a disk that survives restarts, because everything is in one database file. Serverless hosting such as Vercel does not work: it has no lasting disk and cannot hold the live connections. Run one copy only.

**Render** (`render.yaml` is ready): New, Blueprint, choose this repository, fill in the values it asks for. The disk needs a paid instance.

**Any other host that runs containers**: build the `Dockerfile`, mount a disk at `/data`, set the variables below and `TRUST_PROXY=1`.

**Your own server**: `npm ci --omit=dev`, a filled in `.env`, `npm start`, and Caddy or another HTTPS proxy in front. HTTPS is needed for the camera in video calls.

| Variable | What for |
| --- | --- |
| `ANTHROPIC_API_KEY` | everything the AI writes and checks. Without it ready-made and own lessons still work, except short answers and building with AI |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | the admin page |
| `CONTACT` | an email address, phone number or link shown on the public pages |
| `DAILY_SPEND_CAP` | US dollars a day for the AI, all tutors together (5 by default) |
| `TEACHER_DAILY_AI` | AI requests one tutor can make in a day (80 by default) |
| `PUBLIC_URL` | the site's address, only needed when the host name the server sees is not the public one |

Back up the database file (`/data/promptplay.db`) once a day: it is the only copy of the tutors' work.

## Course rooms
The original side of the site, for tutors who teach computers and AI. It is linked from "More tools" in the app.
- `/join` is where students enter with a class code; `/join/<token>` is a room's invite link.
- **Education centre** (`/center`): the open library of the site. Four levels, each with printable teaching materials for teachers, missions children play on their own, and the AI courses that belong to it (see "Education centre").
- **Courses** (`/course.html`): the teacher builds a course of levels in the browser, or uploads one as JSON. A starter course of 10 levels ships with the app (`server/starter-course.json`), and the **course library** (below) adds seven ready-made, bilingual courses. Each level has a story intro, a task, hidden guidance for the AI, completion criteria and an output type: `game` (HTML game), `creation` (a text card such as a superhero profile) or `chat` (conversation only).
- **Course library** (`/library.html`): teachers browse ready-made courses, preview every level and open a room in a minute (see "Course library").
- **Rooms** (`/teacher.html`): one course can be opened as many rooms as needed. Each room has its own invite link (`/join/<token>`, also as a QR code), a short class code, consent checkbox, daily limit and approval mode. "New link" revokes the old one.
- **Video meeting rooms**: a teacher who only wants to meet students face to face, like in a video call app, makes a "Video meeting" room on `/teacher.html`: a name and the consent checkbox, with no course to write or pick. It has the same invite link, QR code and class code as any room. "Start meeting" opens the call and takes the teacher straight into it; students open the link, write a nickname and press "Join call". The call fills the page instead of floating over it, and takes up to 8 people (see "Video call").
- **Sessions**: students can only join while the teacher has started the session. "End session" logs every student out at once; accounts and progress stay for next time. If the teacher's dashboard is closed for 15 minutes (`SESSION_GRACE_MS`), the room closes by itself. A **self-paced room** is the exception: it stays open so children can work on their own (see "Self-paced rooms").
- **Students** open the invite link, write a nickname and pick an avatar: no code and no PIN. The link is the room's key (share it only with the class; "New link" replaces it), and the same nickname logs back in from any device. Nobody can take a nickname that is in the lesson right now. A student who opens the link before the session starts can press Go and gets in by themselves as soon as the teacher starts; a logged-out student is sent back to the room's link with their nickname filled in.
- **Class code**: joining with the short code (easy to guess) still needs a nickname and a 4-digit PIN, and the same nickname and PIN log back in from any device. The teacher can set a new PIN for a student ("New PIN").
- **Level map** (`/student.html`): levels unlock in order. Inside a level the student chats with the AI on the left and sees the game or creation card on the right. "Check my work" saves the output and asks an AI evaluator to judge it against the level's criteria (1 to 3 stars). In "teacher approves" mode the result waits in the teacher's approval queue with the AI's suggestion. Finished levels can be replayed for more stars.
- **Teacher dashboard**: class map with each student's avatar on their current level, online and typing indicators, live feed with AI replies streamed token by token, safety alerts, approval queue, per-student progress with Pass/Reset overrides, and a gallery of every game and creation (with "show to class").
- **Student view**: the 👁 button next to a student (or "Open their screen" on their progress card) opens the page that student sees in a large popup over the dashboard, read-only (`/student.html?student=<id>`, also usable on its own): the level they are working on, their chat, their game or creation and their gallery. New messages, AI replies and "typing…" appear live, so the teacher can guide a student over the built-in video call. It also works after the session, to review where a student got stuck.
- **Away status**: the dashboard shows, as a calm status and never a warning, when a student's PromptPlay page is not in front of them (see "Away status").
- **Video call**: the teacher can talk face to face with up to 3 students at once (4 people in total) right inside the room, free and without any accounts or outside service (see "Video call").

## Course JSON
```json
{
  "title": "My course",
  "description": "optional",
  "levels": [
    { "title": "Invent a Superhero", "emoji": "🦸", "output": "creation",
      "intro": "Story shown to students", "task": "What the student must do",
      "ai_guide": "How the AI should help (hidden from students)",
      "criteria": "What counts as complete (used by the evaluator)" }
  ]
}
```
`title` and `task` are required for every level; `output` is `game`, `creation` or `chat` (default `game`); up to 100 levels. "Download JSON" in the course editor exports this format. Editing a course updates every room that uses it; student progress is kept for levels that still exist. Classes from the pilot are migrated automatically: their lessons become a course.

## Course library
Ready-made, classroom-ready courses, so a teacher can run a class without writing anything. Teachers reach it from the first card on `/teacher.html` ("Pick a ready-made course") or at `/library.html`.

**What a teacher can do**
- **Browse and filter** by age group (8 to 11, 12 to 17), theme, length (one session, 2 to 4, 5 or more) and programme (trial, term 1 to 3, holiday camp), or search by name. Every card shows the one-line promise for parents, the ages, sessions, minutes and levels.
- **Preview** the whole course: the plain-language learning goals ("What your child will learn", with a button that copies a parent summary), and every level with its story intro, task, what counts as done and how the AI will guide (students never see the last two).
- **Choose the course language** (Azerbaijani or English) independently of the app language.
- **Open a room**: one form (room name, approval mode, daily limit, consent) on the course page. It makes the room, its invite link and class code in one request. An untouched copy of the course is reused, so five rooms from one course do not fill "My courses".
- **Make my own copy**: creates a normal course of the teacher's own (same editor, same JSON download) to reword, reorder, remove or add levels. The library course and other teachers' courses never change. Once a copy is edited, new rooms from the library start again from the original.
- Finished courses point onward: the room header shows "Next adventure" links for the teacher, and a student who finishes the last level sees what comes next and is asked to tell the teacher.

**What the admin can do** (`/admin.html`, "Course library"): show or hide any course for teachers (rooms and copies that already exist keep working), preview, download any course as library JSON, and upload in-house courses in the same format, which then appear next to the built-in ones and can be replaced (upload the same `id`) or removed. Built-in courses can only be hidden.

**How it works**: built-in courses are JSON files in `server/library/` (`server/library.js` validates, filters and flattens them). In-house courses live in the `library_courses` table, hidden ones in `library_hidden`. A teacher's course remembers where it came from (`courses.library_slug`, `library_lang`, `library_hash`, `edited`); the library course itself is never touched by anything a teacher does.

### The courses
<!-- library:start (generated by "npm run library:docs", do not edit by hand) -->
| Course | Ages | Length | Levels | Programme |
| --- | --- | --- | --- | --- |
| **Trial Class: Make Your First Game with AI** (`trial-class`) | 8 to 17 | 1 session, 45 to 60 min | 4 | trial class |
| **AI Adventure: Junior Explorers** (`starter-junior`) | 8 to 11 | 6 sessions, 45 to 60 min | 10 | term 1 |
| **AI Adventure: Senior Makers** (`starter-senior`) | 12 to 17 | 5 sessions, 45 to 60 min | 10 | term 1 |
| **Storytelling Studio** (`storytelling-studio`) | 8 to 14 | 4 sessions, 45 to 60 min | 8 | term 2, holiday camp |
| **Science Explainers** (`science-explainers`) | 9 to 15 | 5 sessions, 45 to 60 min | 9 | term 2, holiday camp |
| **AI Detective** (`ai-detective`) | 10 to 17 | 5 sessions, 45 to 60 min | 9 | term 3 |
| **Master Project: From Idea to Demo Day** (`maker-project`) | 10 to 17 | 6 sessions, 45 to 60 min | 9 | term 3, holiday camp |

Learning goals, in plain words (the same text teachers see and can copy for parents):

**Trial Class: Make Your First Game with AI**: In one fun session, your child invents a hero, builds a game with an AI helper and plays it, learning the one skill behind it all: asking clearly.
- See that AI answers better when the request is clear.
- Invent an original hero and describe it with details.
- Build and play a real game, and change it by asking for what they want.
- Feel confident to keep learning with a full course.

**AI Adventure: Junior Explorers**: Your child learns to ask AI clearly while inventing heroes, creatures and worlds, then builds games they can play and share.
- Say clearly what they want from an AI: who, what and how.
- Improve a request step by step instead of giving up after the first try.
- Invent their own hero, creature and world using describing words.
- Plan a simple game (goal, winning, losing, controls) and ask for it in their own words.
- Explain what to fix when the AI's answer is wrong or not what they meant.
- Show their work to others with confidence.

**AI Adventure: Senior Makers**: Teens learn to direct AI with precision, from first experiments to a polished game of their own, and to judge what the AI gives back.
- Write precise requests: goal, audience, format and limits.
- Change one thing at a time, test the result and decide what to try next.
- Push past the AI's first, obvious ideas to reach original characters, creatures and worlds.
- Design a game on paper (core loop, rules, difficulty) before asking for it, then playtest and refine.
- Report a problem clearly: what happened, what was expected and how to repeat it.
- Present their work and explain the thinking behind their choices.

**Storytelling Studio**: Children invent characters, places and plot twists with an AI helper, write their own short story and read it aloud to the class.
- Turn a spark of an idea into a story with a beginning, a problem and an ending.
- Describe characters and places with details and senses instead of just 'big' or 'nice'.
- Plan a plot twist that surprises readers but still makes sense.
- Ask an AI for ideas and feedback while making every important choice themselves.
- Read their own story aloud with expression and confidence.

**Science Explainers**: Children learn to explain a science idea in their own words with AI help, check the facts, and turn it into a quiz game for their classmates.
- Ask better 'why' and 'how' questions to understand how things work.
- Explain a science idea simply, with an everyday example and a comparison.
- Check an AI's science facts against a book or a teacher instead of trusting them blindly.
- Plan a safe, simple experiment: question, prediction, steps and observations.
- Turn knowledge into a quiz game with fair questions and helpful hints.

**AI Detective**: Children learn how AI really works, why it makes mistakes, how to check facts, how to keep personal information private and how to spot unfair answers.
- Explain in simple words that AI predicts likely answers from patterns and does not think like a person.
- Spot confident but wrong answers and test an AI with follow-up questions.
- Check a claim in a second, trusted source before believing or sharing it.
- Know which personal information never goes into an AI chat, and rewrite a prompt to protect it.
- Notice when an AI answer is unfair or one-sided and ask for a fairer one.

**Master Project: From Idea to Demo Day**: Your child plans, builds, tests and polishes one game of their own with an AI helper, then presents it on demo day and says honestly what the AI did and what they decided.
- Choose a project idea small enough to finish, and say in one sentence what it is.
- Plan before building: write a one page design with the goal, core loop, rules, winning, losing and controls.
- Playtest with other people, listen without arguing and decide which feedback to act on.
- Write a clear bug report: what happened, what was expected and how to repeat it.
- Present their work, explain their choices and say honestly what the AI did and what they decided themselves.
<!-- library:end -->

### How to add a library course
1. Copy a file in `server/library/` (for example `trial-class.json`) to `server/library/<id>.json`. The file name must equal the `id` (lowercase letters, digits and hyphens, 3 to 40 characters).
2. Fill it in. Every text is an object with both languages, `{ "az": "...", "en": "..." }`; a plain string means the same text in both.

   | Field | Meaning |
   | --- | --- |
   | `id`, `emoji` | slug and the icon shown on cards |
   | `title`, `promise` | course name and the one line for parents (max 200 characters) |
   | `description` | a few sentences for teachers: how to run it |
   | `age` | `{ "min": 8, "max": 11 }` (a course matches an age filter when the ranges overlap) |
   | `themes` | one or more of `starter`, `stories`, `science`, `ai-literacy`, `games`, `trial` |
   | `programmes` | any of `trial`, `term-1`, `term-2`, `term-3`, `holiday` (the year plan) |
   | `sessions`, `minutes` | rough number of sessions, and `[min, max]` minutes per session |
   | `next` | ids of courses to suggest afterwards |
   | `goals` | `{ "az": [...], "en": [...] }` learning goals in plain words, 4 to 6 |
   | `az_reviewed` | set to `true` once a native speaker has read the Azerbaijani text |
   | `levels` | each `{ emoji, output, title, intro, task, ai_guide, criteria }` with `output` one of `game`, `creation`, `chat`, using the same limits as the course editor |
3. Run `npm run library:docs` to refresh the list above, then `npm test`. The tests check that both languages are complete, that levels fit the editor limits, the content rules below, and that the README is current.
4. For an in-house course, the admin uploads the same JSON on `/admin.html` instead of adding a file (both languages are not required there, a missing one falls back to the other).

**Content rules** (enforced by `test/library.test.js`): both languages written naturally, never word for word; in Azerbaijani avoid "yaratmaq" ("yarat") for what children make and use everyday verbs (düzəlt, qur, icad et, hazırla, yaz); no dashes as punctuation, no links; 8 to 10 levels (the trial 3 or 4) mixing games, creation cards and conversations; the last level makes something the child can show; every level practises saying clearly what you want, then improving it; made-up names only, no personal information, nothing adult or frightening, cartoon-level action only in games. The tutor's own prompt carries the same "yarat" rule so its Azerbaijani replies match.

**The Azerbaijani text of every library course needs a read-through by a native speaker before launch** (same as the home page). Until `az_reviewed` is `true`, the admin list and library show a warning on the course.

## Education centre
`/center` is the open part of the site: a library for teachers and a mission path for children, with no account and no class code. It is linked from the home page, the teacher dashboard and the student map.

**Four levels**, each with its own materials, its own missions and its own AI courses:

| Level | Ages | What it is about | AI adventures (library courses) |
| --- | --- | --- | --- |
| 🧭 **Explorer** / Kəşfçi (`explorer`) | 8 to 17 | meet AI and learn to say clearly what you want | `trial-class`, `starter-junior`, `starter-senior` |
| 🛠️ **Builder** / Qurucu (`builder`) | 8 to 17 | build real things with the helper and improve them step by step | `storytelling-studio`, `science-explainers` |
| 🔎 **Investigator** / Tədqiqatçı (`investigator`) | 10 to 17 | how AI works, checking its answers, privacy and fairness | `ai-detective` |
| 🏆 **Master** / Ustad (`master`) | 10 to 17 | one project of your own, from the first idea to demo day | `maker-project` |

**For teachers: materials and ideas**
- Every level ships six printable materials: a lesson plan, a worksheet, idea cards, a discussion guide, an unplugged activity (no screens) and a note for parents.
- The hub (`/center`) lists all of them with filters by type and level and a search box. A material opens as a clean sheet (`/center/<level>#m=<id>`) with "Print" (the page prints without navigation, with tick boxes and writing lines) and "Copy text".
- The "Materials" tab of a level also shows what the level teaches and every mission, with a preview link: `?preview=1` opens all missions and saves nothing, so a teacher can try them before class.
- The "AI adventures" tab shows the library courses of the level with their goals and steps. A signed-in teacher gets two buttons per course: open a live room, or open a self-paced room.

**For children: missions**
- Each level has a winding path of six **quick missions**, checked by the page at once, and two **offline missions** done with paper, family or friends. No AI and no typing of free text: nothing a child does here leaves the browser.
- Quick mission kinds: `choice` (pick the best answer, with a short "why"), `sort` (put cards into two or three boxes), `order` (put steps in the right order) and `match` (find the pairs). Offline missions list what is needed, the steps and what to show; the child ticks them off and confirms that a teacher or grown-up has seen the result.
- Stars: no mistakes gives 3, one or two mistakes 2, more 1. A mission can be replayed and the best result is kept. Offline missions give 3.
- Missions open in order. The next level opens when every quick mission of the level before it is done. Finishing a level earns its badge and a certificate to print (the name on it is typed by the child and stays in the browser).
- A student who is logged in to a room sees a "continue in my room" card that leads back to the AI part.

**Where progress lives**: only in the child's browser (`localStorage`, key `center.v1`). There is no account, nothing is sent to the server, and the hub has a "start over" button. The other side of that choice: a different device starts from zero and the teacher does not see centre progress. Work the teacher needs to see belongs in a room.

**How it works**: levels are JSON files in `server/center/` (`server/center.js` validates and loads them at start). Pages: `/center` (`center.html`), `/center/<level>` (`center-level.html`), `/center/<level>/mission/<mission>` (`center-mission.html`), with `center-lib.js` (progress and helpers), `center-i18n.js` (interface strings) and `center.css`. API, public and read-only: `GET /api/center` (all levels without long texts) and `GET /api/center/<level>` (the whole level, its courses without the hidden AI guidance, and the levels before and after). The right answers are part of the level data, which is fine for practice missions: nothing is graded.

### How to add or change a level
1. Edit a file in `server/center/`, or copy one to `server/center/<id>.json` for a new level. The file name must equal the `id`; `order` decides its place on the path. Every text is `{ "az": "...", "en": "..." }`.

   | Field | Meaning |
   | --- | --- |
   | `id`, `order`, `emoji` | slug, position on the path, badge icon |
   | `title`, `tagline`, `description` | name, one line for the card, a few sentences for teachers |
   | `age` | `{ "min": 8, "max": 17 }` |
   | `skills` | `{ "az": [...], "en": [...] }`, 3 to 6 things the level teaches |
   | `courses` | ids of library courses that belong to this level (each course belongs to exactly one level) |
   | `materials` | each `{ id, type, emoji, minutes, title, summary, body }`; `type` is `lesson-plan`, `worksheet`, `idea-cards`, `discussion`, `unplugged` or `parent-note`; `body` is simple markdown, written as a list of lines per language (`## heading`, `- item`, `1. step`, `- [ ] tick box`, a line of `___` for a writing line) |
   | `missions` | in path order. Quick: `{ id, type: "quick", kind, emoji, title, intro, ... }` plus `questions` (`choice`: `q`, `options`, `answer` as an index, `why`), `buckets` and `items` (`sort`), `steps` in the right order and `why` (`order`) or `pairs` of `left` and `right` (`match`). Offline: `{ id, type: "offline", emoji, title, intro, minutes, needs, steps, show }` |
   | `az_reviewed` | set to `true` once a native speaker has read the Azerbaijani text |
2. Run `npm run center:check` (all levels, or name the files). It validates the shape and applies the content rules below, and says exactly where a problem is.
3. Run `npm test`, then restart the server: levels are read once at start.

**Content rules** (enforced by `npm run center:check` and `test/center.test.js`): both languages written naturally, never word for word; in Azerbaijani no "yaratmaq" ("yarat") for what children make; no dashes as punctuation and no links; 5 to 8 materials per level, with at least a lesson plan, a worksheet and a parent note; 5 to 8 quick missions of at least three kinds and 1 to 3 offline missions; in a `choice` question the right answer is never much longer than the others, so it cannot be guessed by its length; every course named must exist in the library. Made-up names only, no personal information, nothing frightening.

**The Azerbaijani text of every level needs a read-through by a native speaker before launch.** Until `az_reviewed` is `true`, signed-in teachers and admins see a note on the level.

### Self-paced rooms
The quick missions need no AI. The AI adventures do, and children only ever talk to the AI inside a room that a teacher opened. A **self-paced room** lets them do that on their own time, for homework or a holiday week:
- **Opening one**: choose "Self-paced" as the room type in the new room form on `/teacher.html`, on a library course page, or with the button on a centre level. An existing room can be switched in its ⚙️ menu. Video meeting rooms are always live.
- **What changes**: the room is open from the moment it is made and does not close when the teacher's dashboard is closed (`SESSION_GRACE_MS` does not apply). Students join by the same link or class code whenever they like. "Close room" logs everyone out and "Open room" lets them back in.
- **What does not change**: the safety filter before every message, the child-safe tutor, the daily message limit per student, the spend cap, consent, and "teacher approves" mode (results then wait in the queue until the teacher returns).
- **While you were away**: when the teacher opens the dashboard of a self-paced room, a card sums up what happened since their last visit: students active, messages, levels checked, and every message the safety filter stopped, with the student's name. "I have seen this" starts the count again (`classes.seen_at`).
- **Be aware**: nobody watches a self-paced room live, so a safety alert is read later, not at once. Keep the daily limit modest, tell parents that the room is open at home, and close the room when the homework week is over.

## Video call
A small group call that lives inside a room: the teacher and up to 3 students (4 people) in a course room, or up to 8 people in a video meeting room, which is nothing but its call. It needs no Zoom link, accounts or paid service.

- **Starting**: while the session is live, the teacher presses **📹 Start video call** in the room header. Their camera and microphone turn on, and the call panel opens in the bottom corner of the dashboard.
- **Joining**: students in that room see a banner, "Your teacher started a video call", with a **Join call** button and how full the call is. They join with their camera and microphone **off** and turn them on themselves. The room's invite link and class code are all they need.
- **The panel** floats over the page, so students keep working on their level while they talk. It can be made bigger or smaller, and everyone can turn their microphone and camera on and off, share their screen (on a computer) and leave. Turning the camera off really switches it off.
- **Teacher controls**: on each student's tile, 🔇 asks them to mute and ✕ takes them out of the call (they cannot rejoin until the next call). The student list shows 📹 next to everyone in the call. **End call for everyone** closes it; ending the session or the room closing by itself also ends the call.
- **Limits**: in a course room the call takes 4 people. One place is always kept for the teacher, so at most 3 students can join, and a fourth student sees "The call is full". A video meeting room takes 8 people (the teacher and 7 students). Opening the call in a second tab moves that person to the new tab instead of taking another place. Nothing is ever recorded.
- **Meeting rooms**: in a "Video meeting" room the call is the page. Pictures sit in a grid that grows with the number of people, a click on a picture makes it the big one, and a shared screen is always shown big. "End meeting for everyone" ends the session too, because a meeting is its call.
- **Picture quality** follows the number of people, because every browser sends its video to each of the others:

  | People in the call | Picture | For each viewer |
  | --- | --- | --- |
  | 2 | 720p HD, 30 frames a second | up to 2.5 Mbit/s |
  | 3 or 4 | 540p, 24 frames a second | up to 0.9 Mbit/s |
  | 5 or 6 | 360p, 20 frames a second | up to 0.5 Mbit/s |
  | 7 or more | 270p, 15 frames a second | up to 0.28 Mbit/s |

  So one person uploads about 2 to 3 Mbit/s at most, whatever the size of the call. These are ceilings: on a slow connection or a slow computer the browser lowers the picture by itself, and raises it again when it can. The picture is sharp within a few seconds of joining (Chrome is told where to start instead of creeping up from 0.3 Mbit/s). A shared screen is sent in full HD at up to 15 frames a second and kept sharp before smooth, so text stays readable.

**How it works**: the video goes straight from browser to browser (WebRTC, everyone connected to everyone), so it never passes through the server and costs nothing to run. The server only passes the short setup messages between the browsers over event streams, like the rest of the live dashboard (`/api/classes/:id/call…`, `/api/student/call/events`, `/api/call/signal`, `/api/call/state` in `server/index.js`; the browser side is `public/call.js`). Browsers only allow the camera on `https` (or `localhost`), which the pilot setup already uses.

**Network settings** (optional, in `.env`):
- `STUN_URLS`: helps browsers find a direct path to each other. Defaults to Google's free public STUN server; set it to an empty value to turn it off.
- **A relay (TURN) is strongly recommended.** Without one, people whose internet blocks direct connections (mobile data, many school and office networks, some home routers) join the call and appear in it, but nobody can see or hear them, and they see nobody. Their tile then says "⚠️ no connection", and the teacher is told that a relay is missing.
- `CLOUDFLARE_TURN_KEY_ID` and `CLOUDFLARE_TURN_API_TOKEN` (the easiest relay): in the Cloudflare dashboard open **Realtime → TURN Server**, create a TURN key, and copy its ID and API token into `.env`. It is free up to 1000 GB a month, far more than a few classes use. The server asks Cloudflare for credentials that last a day and gives only those to the browsers; the API token never leaves the server. If Cloudflare cannot be reached, the call still starts without the relay, and the server tries again a minute later.
- `TURN_URLS` and `TURN_SECRET`: your own relay instead. The free, open source [coturn](https://github.com/coturn/coturn) can run on the same machine as the app: start it with `use-auth-secret` and `static-auth-secret=<the same TURN_SECRET>`, and set `TURN_URLS=turn:your.domain:3478`. The app then gives each browser a password that is valid for 12 hours. A TURN service with a fixed login works too, with `TURN_USERNAME` and `TURN_CREDENTIAL` instead of `TURN_SECRET`.
- `CALL_MAX`: the number of people in a course room's call, 4 by default (8 at most).
- `MEETING_MAX`: the number of people in a video meeting room, 8 by default (12 at most). Each browser sends its video to every other person, so a bigger meeting needs a media server (an SFU), which this app does not have: beyond about 8 people the pictures get small and weaker computers struggle.

## The AI model
- **Model**: `claude-haiku-5-5` by default (`MODEL` in `.env`), for the tutor, the safety filter and the level evaluator. It costs a tenth of Haiku 4.5 per token ($0.10 in, $0.50 out per million), and the admin page counts cost with those prices; `PRICE_IN` and `PRICE_OUT` override them for another model. `MODEL=claude-haiku-4-5` still works.
- **Thinking**: Haiku 5.5 thinks before it answers, and that thinking counts towards the length limit of a reply, so every request leaves room for it. Game levels think a little more (effort "medium") because a game is code; conversations, creations, the safety filter and the evaluator use "low" to stay quick.
- **Old games are not sent again**: on a game level every reply carries the whole game file. Only the newest game or creation goes back to the tutor; older versions are replaced by a one-line note, so a long session does not cost more with every message. If the student keeps talking until the newest game is older than the 16 messages that are sent, it travels in the system prompt instead, so the tutor can always change it (`server/history.js`).
- **Replies that end badly**: a reply that runs out of room in the middle of a game file is not left as "Building your game…" for ever. The half file is dropped, the student keeps their last working game and is told to ask for something smaller or one change at a time, and the teacher's feed marks the reply "cut off". A reply or a safety check that the model's own safeguards decline is handled too: the student gets a kind note, the question is blocked or left out of later requests, and nothing broken is stored.

## Away status
Helps the teacher notice who may not be following along, without getting in the way of a student who has a good reason to look elsewhere.

- **What the teacher sees**: a soft "↗ on another tab · 2 min" or "↗ in another window" pill next to the student in the list, a dashed outline on their chip in the class map, the number away in the list header, "↗ away" on their tile in the video call, and on their progress card how many times and for how long they left the page this session.
- **Notifications**: a short notice ("🐼 Babek left the PromptPlay page") appears when a student leaves. It can be turned off with "🔔 Tell me when a student leaves the page" in the room's ⚙️ menu (remembered per browser).
- **For the student nothing changes**: no warning, no pause, nothing blocks them. The banner on their page tells them openly that the teacher can see whether the page is in front of them.
- **What it can and cannot see**: the page only knows whether it is the tab in front (switched tab or minimised browser counts as "another tab") and whether its window has focus (another app or window counts as "another window"). It never sees which other tab, site or app the student uses. Glances shorter than 3 seconds are not reported, and playing the game on the page counts as being on the page. Closing the page shows as offline, not away.
- **Kept briefly**: the counts live in the server's memory for the current session only and start fresh when the session ends. Nothing is written to the database.

## Safety model
1. Every student message goes through a Haiku classifier first. Unsafe messages are logged, shown to the teacher as an alert (self-harm is highlighted red), and never reach the main AI. Classifier errors fail closed.
2. Lesson-scoped, child-safe system prompt (no personal info, refuse adult/off-topic).
3. Games run in `<iframe sandbox="allow-scripts">` (opaque origin) with a CSP of `default-src 'none'`: no network, storage, cookies or access to the platform.
4. Only a nickname, an avatar and, for students who join with the class code, a hashed PIN are stored about a child, next to what they write and make. Wrong PINs lock that account for 5 minutes after 5 tries. Messages are deleted after the admin-set retention (default 30 days), and so are games and idle students of course rooms. In a tutor's group results, homework and games stay until the tutor removes the child or the group, or the child has been away for 180 days.
5. The daily spend cap and the admin's total cap are checked before every AI request; cost is logged per class and teacher.
6. Video calls happen only inside a live room that the teacher opened, with the teacher always able to mute or remove anyone. Students start with camera and microphone off, and nothing is recorded or stored. Only browsers that hold a place in the call can send it setup messages.

## Home page
`public/index.html` is the public landing page. Plain HTML, CSS and ES modules: no framework, no build step, no CDN, fonts or trackers (zero third-party requests); the only images are the mascot files in `public/mascot/`. Page weight: about 155 KB of code in total (about 50 KB gzipped) plus about 15 KB of mascot art; `npm test` enforces both budgets.
- **Layout**: a spacious, story-first page that opens and closes under a night sky (dark in both themes; the middle follows the light or dark theme). A welcome screen (one greeting, one headline, one sentence, one button, the mascot waving next to it above a glowing planet), a band of ideas drifting by in two rows, a scroll story of five chapters, a row of plain facts in big numbers (10 levels, 3 stars, 2 languages, 0 installs), a grid of six skill cards, the parent FAQ and one closing call to action with the mascot cheering.
- **The story**: the chapters follow one child through a class: (1) a curious kid with ideas, who picks a player; (2) they learn to say exactly what they mean, and each better prompt makes a better game; (3) the AI builds the game and the child asks for a change (level 6 "Your First Game"); (4) "Check my work", stars and the ten levels of the starter course; (5) the teacher and the layers of protection. On wide screens the chapters scroll on the left while one sticky stage on the right plays the chapter being read; on phones the stage sticks under the top bar and the chapters slide up beneath it.
- **Files**: `index.html` (markup), `home.css` (on top of the tokens in `style.css`), `home.js` (language, top bar, player picker, scroll reveal, loads the story and the motion), `home-story.js` (the scroll story: picks the current chapter and plays its scene), `home-mini.js` (the animated game preview used by chapters 2 and 3), `home-motion.js` (pointer effects, mascots, counters), `home-fx.js` (typewriter, star burst, avatar), `home-i18n.js` (all strings), `mascot/` (the mascot poses).
- **Pointer effects** (mouse and trackpad only, off on touch screens and with reduced motion): the night sky moves in three parallax layers and a soft light follows the pointer, leaving a short trail of sparkles; the welcome mascot leans towards the pointer; the mascot peeking over the story stage slides along its top edge to stay near the pointer; cards light up under the pointer and tilt slightly; the two main buttons pull gently towards it. Every mascot pops in when its section arrives and hops with a burst of stars when clicked; the big numbers count up once.
- **Languages**: Azerbaijani (default) and English, same `lang` localStorage key as the rest of the app; the toggle switches without a reload and the current scene starts over in the new language. Strings live in `home-i18n.js` and are registered into the shared dictionary of `common.js`, so `t()` and `applyI18n()` work as everywhere else. **The Azerbaijani copy needs a read-through by a native speaker before launch.**
- **Static baseline**: the page is complete HTML in Azerbaijani before any script runs (no empty flash, no layout shift, readable without JavaScript; the stage only shows when scripts run). After editing the `az` strings run `npm run home:sync` to rewrite that text in `index.html`; `npm test` fails if it is out of date.
- **Player**: the avatar chosen in chapter 1 is saved in localStorage (`avatar`), shown on the stage, and preselected on the join page.
- **Motion**: animations only touch `transform` and `opacity` (including the `translate`, `scale` and `rotate` properties). The welcome text rises in and drifts away as the page scrolls (CSS scroll timelines where supported), scenes pause while the story is off screen or the tab is hidden, and with `prefers-reduced-motion` every scene shows its finished state, the ideas wrap into still rows, and the reveal, pointer effects and background drift are off. Colours reuse the `style.css` tokens; `home.css` adds a few AA-safe text shades and the night sky tokens (checked for both themes in `test/home.test.js`).
- **Placeholders to fill in** (business details not decided yet; they are bracketed and highlighted on the page):

| Placeholder | Where |
| --- | --- |
| `[PRIMARY CTA]` | button label: key `cta` in `home-i18n.js` (an example label is shown, "Book a free trial class") |
| `[CTA LINK]` | `href` of the three primary buttons in `index.html` (until set, they scroll to the footer contact line) |
| `[ORG NAME]`, `[CONTACT]` | footer in `index.html` |
| `[PRIVACY POLICY LINK]` | footer `href` in `index.html` (until set, it jumps to the FAQ) and the text of FAQ answer `a7` |
| `[PRICE]` | FAQ answer `a9` in `home-i18n.js` |
| `[LOCATIONS AND SCHEDULE]` | FAQ answer `a8` in `home-i18n.js` |
| `[OG IMAGE]` | `og:image` and `twitter:image` in the `<head>` of `index.html` |

- **Mascot**: a friendly robot in five poses, one file each in `public/mascot/`. The current art is a hand drawn placeholder meant to be replaced.

| File | Where | Pose | Shown at about |
| --- | --- | --- | --- |
| `hero.svg` | welcome screen | waving hello, full body | 330 px wide |
| `peek.svg` | top edge of the story stage | head and both hands holding an edge, cut off at the chest (the bottom 15% of the image overlaps the card) | 150 px wide |
| `think.svg` | on top of the skill cards | thinking, an idea above its head (the feet hide behind the cards) | 170 px wide |
| `help.svg` | next to the FAQ heading | friendly, holding up a question bubble | 200 px wide |
| `cheer.svg` | closing screen | both arms up, celebrating | 210 px wide |

  To swap in new art: export each pose with a transparent background, square or close to the current shape, at twice the display width (for example 660 px for the hero), as WebP or AVIF under 200 KB each (600 KB in total). Either keep the file names, or change the `src` (and the `width`/`height`, which only set the shape) of the matching `<img>` in `index.html`. The welcome pose stands on the bottom edge of its image, so leave little empty space below the feet. The pointer effects move and tilt the whole image, so any art works without code changes. `npm test` checks that every mascot file exists, stays decorative (empty `alt`, inside an `aria-hidden` block) and fits the budget.

  There is also a hidden social proof section (`#proof`) with a TODO: only add real, permitted quotes or numbers, never invented ones.

## Known pilot limits
- Replies stream to the student as they are generated; they are not re-checked after generation (input filter + system prompt only). If the pilot needs "zero unsafe replies" strictly, buffer and classify replies before display.
- The level evaluator is an AI judgement: a student could try to talk it into a pass. The teacher sees every submission and can reset a level, or switch the room to "teacher approves".
- Education centre: mission progress lives in the browser only (no sync between devices, the teacher does not see it), offline missions are confirmed by the child, and centre levels are files in the repository with no admin editor yet.
- A self-paced room has no live supervision: alerts are collected for the teacher's next visit, not pushed to them.
- No emails are sent: no confirmation of an address at sign-up, and a forgotten password goes through the admin.
- A safety alert from homework is shown in the tutor's app on their next visit, not pushed to their phone.
- The login limit (10 tries per address in 15 minutes) and the sign-up limit are kept in memory and start again after a restart.
- A parent's page is protected only by its long random link: whoever has the link can see that one lesson.
