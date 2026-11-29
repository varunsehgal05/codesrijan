# CodeSrijan Live QA Execution Report

**Executed:** 2026-11-25 (IST)  
**Frontend:** https://codesrijan-nine.vercel.app  
**API:** https://codesrijan-api-6tfr.onrender.com/api  
**Mode:** Production read-only functional checks. Existing QA logins were used for role views. No business records were created or edited. Authentication may create/update ordinary session records.

## Executive result

Production is **not release-ready** based on this live sweep. The audit reproduced a P0 workspace crash and confirmed student email exposure in recruitment. Several pages show stale loading/empty states even though their APIs return data. The homepage uses counters that do not match the public stats API, and a paid event is labeled free on the problem page.

Judge and Mentor logins succeeded, but their live dashboards contain no assignments, teams, submissions, evaluations, requests, or sessions. A positive “student submitted work → assigned Judge/Mentor receives it” test cannot be run without creating/altering production fixtures. The user’s standing instruction is to keep live data unchanged, so this test is **BLOCKED**, not passed.

## Critical and high-priority defects

| ID | Severity | Finding | Live evidence |
|---|---|---|---|
| LIVE-01 | P0 | Student `/workspace` crashes. | Authenticated Student page displayed “This page didn’t load.” Browser console recorded `ReferenceError: isCreating is not defined` from the deployed workspace bundle. Retry reproduced the error. |
| LIVE-02 | P1 | `/recruitment` exposes other students’ email addresses to a Student account. | Student-facing candidate cards rendered personal email addresses and college/friend counts. This is a confirmed live privacy leak; values are intentionally omitted here. |
| LIVE-03 | P1 | Homepage impact metrics are not live-data accurate; countdown is blank. | UI showed 4,000+ hackers, 630+ projects, 11,500 registrations, 600+ colleges and `--:--:--`. `GET /public/stats` returned 11 hackers, 0 projects, 3 registrations, 5 colleges. |
| LIVE-04 | P1 | Paid hackathon is labeled free on `/problems`. | `/hackathons` showed the paid 24-hour event at ₹100/member. `/problems` labeled that same active event `FREE ARENA ($0)`. |
| LIVE-05 | P1 | Live pages fail to render available API data. | `/timeline` remained at 0 milestones/synchronizing while `GET /timeline` returned 20 milestones. `/leaderboard` stayed at 0/synchronizing while API returned one scored row. `/sponsors` stayed querying although API returned sponsor rows. `/announcements` stayed at 0/establishing link while API returned one public announcement. `/gallery` stayed loading though both gallery APIs returned 200. |
| LIVE-06 | P1 | Production registration status is stale after the event deadlines. | Both listed hackathons showed “Registration Open”; API data says each registration deadline and event end date had passed by 2026-11-25. The paid event ended Nov 20 and registration ended Nov 18; the free event ended Nov 14 and registration ended Nov 11. |
| LIVE-07 | P1 | Student dashboard and team state contradict each other. | Dashboard showed an event/payment state and incomplete enrollment. `/team` showed a forming squad, “No challenge selected yet,” and an enabled `DISBAND SQUAD` action, while the dashboard/recruitment described the squad as active/locked. No action was clicked. |
| LIVE-08 | P1 | Judge and Mentor dashboards have no test work to receive. | QA Judge dashboard GET returned 200 with 0 submissions, assignments, evaluations, teams, hackathons, and criteria. QA Mentor dashboard GET returned 200 with 0 teams, requests, sessions, assignments, and notifications. Positive receipt is untestable with current live fixtures. |
| LIVE-09 | P2 | Dashboard readiness checklist skips a number and conflicts with enrollment status. | Student dashboard showed steps 1, 2, 3, 5, 6 (no step 4) and marked enrollment incomplete while showing a pending fee/event. Another read-only Student view showed 2/5 progress for the same type of state. |
| LIVE-10 | P2 | Free-agent recruitment cards can be labeled as locked. | Recruitment page advertised recruiting free hackers while candidate cards also showed `FREE AGENT` and `SQUAD ROSTER LOCKED (ACTIVE IN HACKATHON)`. |
| LIVE-11 | P2 | API health is briefly degraded during startup. | First `GET /health` returned 503 while the database was connecting; a later retry returned 200 with the database connected. |
| LIVE-12 | P2 | Deployed Admin user-list route is missing. | `GET /api/admin/users` returned 404. Local source has the alias, but that fix is not deployed. |

## Route coverage ledger

“Rendered” means the live page returned visible content; it does not mean every control or workflow on the page was exercised. No form with a business side effect was submitted.

| Route(s) | Result |
|---|---|
| `/` | Rendered; fake/stale stats and empty countdown confirmed (LIVE-03). |
| `/hackathons` | Rendered two published event cards; both statuses stale as open after deadlines (LIVE-06). |
| `/timeline` | Page rendered but remained at 0/synchronizing although API returned 20 (LIVE-05). |
| `/problems` | Page rendered two directives; paid event is mislabeled free (LIVE-04). |
| `/challenge` | Expected no-selection fallback rendered. |
| `/leaderboard` | Page rendered but showed 0/synchronizing against one API row (LIVE-05). |
| `/gallery` | Loading state remained despite successful API responses (LIVE-05). |
| `/highlights` | Public highlights content rendered. |
| `/sponsors` | Loading/query state remained despite successful populated API response (LIVE-05). |
| `/announcements` | Loading state showed 0; API returned one public “E2E Live Verification Test” announcement. It may be QA residue; it was not changed. |
| `/faq` | Correct “no intelligence available” empty state observed; API returned an empty list. |
| `/ai-assistant` | Copilot interface and suggestions rendered; no prompt was sent. |
| `/host-event` | Form rendered; not submitted. |
| `/about`, `/community`, `/code-of-conduct`, `/privacy-policy` | Public content rendered. |
| `/rules` | Redirected to `/code-of-conduct`. |
| `/login`, `/register` | Sign-in form inspected. Existing authenticated session redirected `/register` to dashboard; no registration submitted. Student test login succeeded. |
| `/dashboard` | Authenticated Student page rendered; state contradictions/checklist issue confirmed (LIVE-07, LIVE-09). |
| `/profile`, `/profile-overview` | Authenticated profile pages rendered. |
| `/settings` | Authenticated settings and preference controls rendered; no settings changed. |
| `/team` | Squad state and enabled destructive control mismatch confirmed (LIVE-07); no action clicked. |
| `/recruitment` | Student PII exposure and contradictory free-agent lock labels confirmed (LIVE-02, LIVE-10). No invite/friend/message actions clicked. |
| `/workspace` | P0 crash reproduced (LIVE-01). |
| `/certificates` | Page rendered; data synchronization state was visible. No issue conclusively established for certificate retrieval. |
| `/payment`, `/chat`, `/support`, `/notifications`, role command centers, Admin pages, registration detail, OTP/recovery, and remaining route inventory | **Not fully executed.** Browser control began timing out during the larger sweep. APIs for Judge/Mentor were tested separately. Do not infer PASS for these routes. |

## API evidence

- Public GETs returned 200: `/public/stats`, `/hackathons`, `/hackathons/active`, `/timeline`, `/problems`, `/leaderboard`, `/sponsors`, `/announcements`.
- Counts observed: 2 hackathons; 20 timeline milestones; 4 problems; 1 leaderboard row; 5 sponsors. Public announcements returned one item.
- Representative protected GETs without auth returned 401: users, teams, notifications, evaluations, admin analytics/payments/submissions, student registrations, Mentor dashboard, Judge dashboard, Judge submissions.
- Judge QA authenticated GETs returned 200 for `/judge/dashboard`, `/evaluations`, `/notifications`; dashboard counts were all zero. Mentor QA authenticated GETs returned 200 for `/mentor/dashboard`, `/mentor/requests/all`, `/mentor/guidance/queue`, `/notifications`; dashboard counts were all zero.
- `/api/admin/users` returned 404 on the deployed API (LIVE-12).
- 404 probes `/certificates`, `/mentor/teams/test23`, `/judge/submissions`, `/judge/evaluations`, and `/mentor/invitations` are not counted as product defects because they were not verified routes in the endpoint inventory.

## Production data and safety

- No registration, payment, team, submission, evaluation, assignment, note, notification, event, or announcement was created or changed.
- No `DISBAND SQUAD`, payment, evaluation submit, invite, join, or admin action was clicked.
- Authenticated role checks may have created normal session records.
- The “E2E Live Verification Test” announcement and `test23` leaderboard row were only observed. Their ownership/cleanup status is unknown; they were left untouched.
- Testing a student submission reaching Mentor/Judge is blocked until an isolated QA event/team/submission fixture and safe cleanup path exist, or explicit approval is given for persistent test data.

## Next actions

1. Prepare a release candidate that fixes LIVE-01 and LIVE-02 first, then the public data-loading issues and stale event/status UI.
2. Verify the role dashboards receive assigned work in a non-production fixture and capture the full Student-submit → Judge/Mentor-read path.
3. After a separately authorized deployment, repeat this live sweep and verify the exact same routes/API responses against the new deployment.
4. Complete the remaining 72-route inventory, mobile viewport checks, keyboard/accessibility checks, and per-role control testing. Current live report is a partial sweep, not “all pages passed.”

## Release decision

**FAIL / NOT RELEASE-READY.** Confirmed P0 crash and P1 privacy leak remain live, multiple route/API data mismatches exist, and most authenticated workflows and the full 72-route matrix were not executed. Local fixes are not evidence of production fixes; no deployment was performed.
