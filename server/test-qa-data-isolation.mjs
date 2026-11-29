// server/test-qa-data-isolation.mjs
// Regression test suite for mixed QA and non-QA data isolation

import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { runMigration, VERIFIED_QA_EVENT_IDS } from './migrate-qa-data.mjs';

const mongod = await MongoMemoryServer.create({
  binary: {
    systemBinary: process.env.MONGOMS_SYSTEM_BINARY || path.join(os.homedir(), '.cache/mongodb-binaries/mongod-x64-win32-8.2.6.exe')
  }
});
const testDbName = 'codesrijan_qa_isolation_test';
process.env.MONGO_URI = mongod.getUri(testDbName);
process.env.MONGO_DB_NAME = testDbName;
process.env.SEED_ADMIN_PASSWORD = '';
process.env.SEED_STUDENT_PASSWORD = '';

await mongoose.connect(process.env.MONGO_URI, { dbName: testDbName });

const { httpServer, registrationWindowState, hackathonRegistrationState, hackathonLifecycleState, hackathonOperationsPhase, hackathonRegistrationCutoff, resolveRegistrationPricing, areProblemStatementsReleased } = await import('./server.js');
const { getRegistrationWindowState } = await import('../src/lib/registrationWindow.ts');
const { getPlatformContext } = await import('./services/srijanbot.js');
const { User, Team, Hackathon, Registration, ProblemStatement, Project, ProjectTask, Evaluation } = await import('./models/index.js');
const { Session } = await import('./models/auth.js');
const { MentorAssignment } = await import('./models/tertiary.js');

await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));
const baseUrl = 'http://127.0.0.1:' + httpServer.address().port + '/api';

const apiGet = async (path, token) => {
  const res = await fetch(baseUrl + path, {
    headers: token ? { Authorization: 'Bearer ' + token } : {}
  });
  return { status: res.status, data: await res.json(), headers: res.headers };
};

const apiPost = async (path, body, token) => {
  const res = await fetch(baseUrl + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {})
    },
    body: JSON.stringify(body)
  });
  return { status: res.status, data: await res.json() };
};

test.after(async () => {
  await new Promise(resolve => httpServer.close(resolve));
  await mongoose.disconnect();
  await mongod.stop();
});

test.beforeEach(async () => {
  await Promise.all([
    Hackathon.deleteMany({}),
    Registration.deleteMany({}),
    ProblemStatement.deleteMany({}),
    Team.deleteMany({}),
    User.deleteMany({}),
    Project.deleteMany({}),
    ProjectTask.deleteMany({}),
    Evaluation.deleteMany({}),
    Session.deleteMany({}),
    MentorAssignment.deleteMany({})
  ]);
});

test('1. Public stats excludes QA registrations and distinguishes active from featured event', async () => {
  await Hackathon.create([
    {
      id: 'hack-real-001',
      name: 'CodeSrijan Real Hackathon 2026',
      status: 'registration_open',
      isTest: false,
      registrationStart: new Date(Date.now() - 86400000),
      registrationEnd: new Date(Date.now() + 86400000),
      startDate: new Date(Date.now() + 3 * 86400000),
      endDate: new Date(Date.now() + 4 * 86400000)
    },
    {
      id: 'qa-paid-hack-1792650786332',
      name: 'QA PAID HACKATHON 2026',
      status: 'registration_open',
      isTest: true
    }
  ]);

  await Registration.create([
    { id: 'reg-real-1', hackathonId: 'hack-real-001', userId: 'usr-1', isTest: false, status: 'registered' },
    { id: 'reg-real-2', hackathonId: 'hack-real-001', userId: 'usr-2', isTest: false, status: 'registered' },
    { id: 'reg-legacy-real', hackathonId: 'hack-real-001', userId: 'usr-3', status: 'registered' }, // legacy missing isTest
    { id: 'reg-qa-1', hackathonId: 'qa-paid-hack-1792650786332', userId: 'usr-qa-1', isTest: true, status: 'registered' },
    { id: 'reg-qa-2', hackathonId: 'qa-paid-hack-1792650786332', userId: 'usr-qa-2', isTest: true, status: 'registered' }
  ]);

  await User.create([
    { id: 'usr-1', email: 'real1@example.com', role: 'student', college: 'Real College' },
    { id: 'usr-2', email: 'real2@example.com', role: 'student', college: 'Real College' }
  ]);

  const res = await apiGet('/public/stats');
  assert.equal(res.status, 200);
  assert.equal(res.data.registrationsCount, 3);
  assert.equal(res.data.activeHackathon, null, 'an event with a future start date is not currently active');
  assert.equal(res.data.featuredRegistrationEvent.id, 'hack-real-001');
  assert.equal(res.data.featuredRegistrationEvent.registrationWindowState, 'open');
});

test('1a. Public hackathon endpoints return allowlisted fields and hide unrevealed statements', async () => {
  await Hackathon.create({
    id: 'hack-public-shape', name: 'Public Shape Test', status: 'registration_open',
    description: 'Public event description',
    registrationStart: new Date(Date.now() - 86400000), registrationEnd: new Date(Date.now() + 86400000),
    startDate: new Date(Date.now() + 3 * 86400000), endDate: new Date(Date.now() + 4 * 86400000),
    fee: 500, entryType: 'paid', upiId: 'test@upi', payeeName: 'QA Payee',
    eligibilityRules: 'Open to enrolled students', hackathonRules: 'Be respectful',
    problemStatements: [{ title: 'Secret until reveal', description: 'Not public yet', isPublished: true }],
    problemRevealMode: 'manual', problemStatementsRevealed: false, createdBy: 'private-organizer-id',
    coordinatorEmail: 'private@example.com', coordinatorPhone: '9999999999',
    evaluationPolicy: { mandatoryFeedback: true }
  });

  await Hackathon.create([
    { id: 'hack-manual-past', name: 'Manual release remains closed', status: 'active', problemRevealMode: 'manual', problemStatementsRevealed: false, startDate: new Date(Date.now() - 86400000) },
    { id: 'hack-at-start-past', name: 'Scheduled release event', status: 'active', problemRevealMode: 'at_start', problemStatementsRevealed: false, startDate: new Date(Date.now() - 86400000) },
    { id: 'hack-immediate', name: 'Immediate release event', status: 'active', problemRevealMode: 'immediate', problemStatementsRevealed: false, startDate: new Date(Date.now() + 86400000) },
    { id: 'hack-draft-revealed', name: 'Draft must stay private', status: 'draft', problemRevealMode: 'immediate', problemStatementsRevealed: true },
    { id: 'hack-cancelled-revealed', name: 'Cancelled must stay private', status: 'cancelled', problemRevealMode: 'immediate', problemStatementsRevealed: true }
  ]);
  await ProblemStatement.create([
    { id: 'problem-public-global', title: 'Public global directive', isPublished: true },
    { id: 'problem-manual-hidden', hackathonId: 'hack-manual-past', title: 'Manual hidden directive', isPublished: true },
    { id: 'problem-at-start-released', hackathonId: 'hack-at-start-past', title: 'Scheduled released directive', isPublished: true },
    { id: 'problem-immediate-released', hackathonId: 'hack-immediate', title: 'Immediate released directive', isPublished: true },
    { id: 'problem-orphan-hidden', hackathonId: 'hack-missing-event', title: 'Orphan directive', isPublished: true },
    { id: 'problem-locked', hackathonId: 'hack-immediate', title: 'Locked directive', isPublished: true, isLocked: true },
    { id: 'problem-draft-event', hackathonId: 'hack-draft-revealed', title: 'Draft event directive', isPublished: true },
    { id: 'problem-cancelled-event', hackathonId: 'hack-cancelled-revealed', title: 'Cancelled event directive', isPublished: true },
    { id: 'problem-unpublished', hackathonId: 'hack-immediate', title: 'Unpublished directive', isPublished: false }
  ]);

  const detail = await apiGet('/hackathons/hack-public-shape');
  assert.equal(detail.status, 200);
  assert.deepEqual(Object.keys(detail.data).sort(), [
    'amenities', 'description', 'entryType', 'fee', 'feeBasis', 'id', 'mode', 'name', 'problemRevealMode',
    'participationType', 'payeeName', 'problemStatementsRevealed', 'startDate',
    'status', 'upiId', 'currency', 'eligibilityRules', 'hackathonRules',
    'eligibleAcademicYears', 'eligibleBranches', 'eligibleColleges', 'endDate',
    'registrationStart', 'registrationEnd', 'lifecycleState', 'registrationWindowState', 'registrationCutoff'
  ].sort());
  assert.equal(detail.data.upiId, 'test@upi');
  assert.equal(detail.data.eligibilityRules, 'Open to enrolled students');
  assert.equal(detail.headers.get('cache-control'), 'private, no-store, max-age=0, must-revalidate');
  for (const field of ['_id', 'createdBy', 'coordinatorEmail', 'coordinatorPhone', 'evaluationPolicy', 'problemStatements']) {
    assert.equal(Object.hasOwn(detail.data, field), false, `${field} must not be public before reveal`);
  }

  const active = await apiGet('/hackathons/active');
  assert.equal(active.status, 404, 'future event is not currently running');
  const featured = await apiGet('/hackathons/featured');
  assert.equal(featured.status, 200);
  assert.equal(featured.data.id, 'hack-public-shape');
  assert.equal(featured.data.lifecycleState, 'upcoming');
  assert.equal(featured.data.registrationWindowState, 'open');

  const catalog = await apiGet('/hackathons');
  assert.equal(catalog.status, 200);
  assert.equal(catalog.headers.get('cache-control'), 'private, no-store, max-age=0, must-revalidate');
  const publicEntry = catalog.data.find((item) => item.id === 'hack-public-shape');
  assert.ok(publicEntry);
  assert.deepEqual(Object.keys(publicEntry).sort(), Object.keys(detail.data).sort());
  assert.equal(publicEntry.lifecycleState, 'upcoming');
  assert.equal(Object.hasOwn(publicEntry, '_id'), false);
  assert.equal(Object.hasOwn(publicEntry, 'problemStatements'), false);
  assert.equal(Object.hasOwn(publicEntry, 'createdBy'), false);

  const rawAdminToken = crypto.randomBytes(32).toString('hex');
  await User.create({ id: 'qa-admin-public-shape', email: 'qa-admin-public-shape@example.invalid', role: 'admin', emailVerified: true, accountStatus: 'active' });
  await Session.create({ userId: 'qa-admin-public-shape', sessionTokenHash: crypto.createHash('sha256').update(rawAdminToken).digest('hex'), expiresAt: new Date(Date.now() + 600000) });
  const adminDetail = await apiGet('/hackathons/hack-public-shape', rawAdminToken);
  assert.equal(adminDetail.status, 200);
  assert.equal(adminDetail.data.coordinatorEmail, 'private@example.com');
  assert.equal(adminDetail.data.problemStatements[0].title, 'Secret until reveal');
  assert.equal(adminDetail.headers.get('cache-control'), 'private, no-store, max-age=0, must-revalidate');
  const adminCatalog = await apiGet('/hackathons', rawAdminToken);
  assert.equal(adminCatalog.status, 200);
  const adminEntry = adminCatalog.data.find((item) => item.id === 'hack-public-shape');
  assert.equal(adminEntry.coordinatorEmail, 'private@example.com');
  assert.equal(adminEntry.problemStatements[0].title, 'Secret until reveal');

  const manualProblems = await apiGet('/hackathons/hack-manual-past/problems');
  assert.equal(manualProblems.status, 200);
  assert.deepEqual(manualProblems.data, [], 'a locked event must not expose even global directives in its arena response');
  assert.equal((await apiGet('/hackathons/hack-missing-event/problems')).status, 404);
  assert.deepEqual((await apiGet('/hackathons/hack-immediate/problems')).data.map(problem => problem.id), ['problem-immediate-released']);

  const publicProblems = await apiGet('/problems');
  assert.equal(publicProblems.status, 200);
  const publicProblemIds = publicProblems.data.map(problem => problem.id);
  assert.ok(publicProblemIds.includes('problem-public-global'));
  assert.ok(publicProblemIds.includes('problem-at-start-released'));
  assert.ok(publicProblemIds.includes('problem-immediate-released'));
  assert.ok(!publicProblemIds.includes('problem-manual-hidden'));
  assert.ok(!publicProblemIds.includes('problem-orphan-hidden'));
  assert.ok(!publicProblemIds.includes('problem-locked'));
  assert.ok(!publicProblemIds.includes('problem-draft-event'));
  assert.ok(!publicProblemIds.includes('problem-cancelled-event'));
  assert.ok(!publicProblemIds.includes('problem-unpublished'));
  assert.equal(publicProblems.headers.get('cache-control'), 'private, no-store, max-age=0, must-revalidate');

  assert.equal((await apiGet('/problems/problem-manual-hidden')).status, 404);
  assert.equal((await apiGet('/problems/problem-orphan-hidden')).status, 404);
  assert.equal((await apiGet('/problems/problem-locked')).status, 404);
  assert.equal((await apiGet('/problems/problem-locked')).headers.get('cache-control'), 'private, no-store, max-age=0, must-revalidate');
  assert.equal((await apiGet('/problems/problem-draft-event')).status, 404);
  assert.equal((await apiGet('/problems/problem-cancelled-event')).status, 404);
  assert.equal((await apiGet('/problems/problem-at-start-released')).status, 200);
  assert.equal((await apiGet('/problems/problem-public-global')).status, 200);
  assert.equal((await apiGet('/search?q=Locked+directive')).data.problems.length, 0, 'search must not reveal locked problem metadata');
  assert.equal((await apiGet('/search?q=Locked+directive')).headers.get('cache-control'), 'private, no-store, max-age=0, must-revalidate');
  assert.equal((await apiGet('/problems/problem-manual-hidden', rawAdminToken)).status, 200);

  const rawStudentToken = crypto.randomBytes(32).toString('hex');
  await User.create({ id: 'qa-problem-picker', email: 'qa-problem-picker@example.invalid', role: 'student', accountStatus: 'active', emailVerified: true });
  await Session.create({ userId: 'qa-problem-picker', sessionTokenHash: crypto.createHash('sha256').update(rawStudentToken).digest('hex'), expiresAt: new Date(Date.now() + 600000) });
  await Team.create({ id: 'qa-problem-picker-team', name: 'QA Problem Picker Team', leaderId: 'qa-problem-picker', memberIds: [], hackathonId: 'hack-immediate', isSubmitted: false });
  assert.equal((await apiPost('/teams/qa-problem-picker-team/select-problem', { problemId: 'problem-locked' }, rawStudentToken)).status, 404, 'a hidden locked problem cannot be selected by direct POST');
  assert.equal((await apiPost('/teams/qa-problem-picker-team/select-problem', { problemId: 'problem-at-start-released' }, rawStudentToken)).status, 403, 'a released problem from another event cannot be selected');
  const context = await getPlatformContext({
    headers: { authorization: `Bearer ${rawStudentToken}` },
    body: { message: 'show problem statements' }
  });
  assert.equal(JSON.stringify(context).includes('Secret until reveal'), false, 'SrijanBot context must not include unrevealed embedded statements');
  assert.equal(JSON.stringify(context).includes('Manual hidden directive'), false, 'SrijanBot context must not include unreleased problem records');
  for (const role of ['judge', 'mentor']) {
    const token = crypto.randomBytes(32).toString('hex');
    const userId = `qa-problem-${role}`;
    await User.create({ id: userId, email: `${userId}@example.invalid`, role, accountStatus: 'active', emailVerified: true });
    await Session.create({ userId, sessionTokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 600000) });
    assert.equal((await apiGet('/problems/problem-manual-hidden', token)).status, 404, `${role} must not read unreleased public problem details`);
    const roleContext = await getPlatformContext({ headers: { authorization: `Bearer ${token}` }, body: { message: 'show problem statements' } });
    assert.equal(JSON.stringify(roleContext).includes('Manual hidden directive'), false, `${role} SrijanBot context must exclude unreleased problem records`);
  }
});

test('1b. Registration rejects unopened, expired, missing, and reversed server-side windows', async () => {
  const rawToken = crypto.randomBytes(32).toString('hex');
  await User.create({ id: 'window-test-student', email: 'window-test@example.invalid', role: 'student', accountStatus: 'active', emailVerified: true });
  await Session.create({ userId: 'window-test-student', sessionTokenHash: crypto.createHash('sha256').update(rawToken).digest('hex'), expiresAt: new Date(Date.now() + 600000) });
  await Team.create({ id: 'window-test-team', name: 'Window QA Team', leaderId: 'window-test-student', memberIds: [] });

  const now = Date.now();
  const future = new Date(Date.now() + 86400000);
  const past = new Date(Date.now() - 86400000);
  await Hackathon.create([
    { id: 'window-not-open', name: 'Not open yet', status: 'registration_open', registrationStart: future, registrationEnd: new Date(future.getTime() + 86400000) },
    { id: 'window-expired', name: 'Already closed', status: 'registration_open', registrationStart: new Date(past.getTime() - 86400000), registrationEnd: past },
    { id: 'window-event-ended', name: 'Event ended despite stale open dates', status: 'active', startDate: new Date(past.getTime() - 86400000), endDate: past, registrationStart: past, registrationEnd: future },
    { id: 'window-missing', name: 'Missing schedule', status: 'registration_open', registrationEnd: new Date(future.getTime() + 86400000) },
    { id: 'window-missing-end', name: 'Missing end', status: 'registration_open', registrationStart: past },
    { id: 'window-null-start', name: 'Null start', status: 'registration_open', registrationStart: null, registrationEnd: new Date(future.getTime() + 86400000) },
    { id: 'window-reversed', name: 'Reversed schedule', status: 'registration_open', registrationStart: future, registrationEnd: past },
    { id: 'window-status-closed', name: 'Closed event status', status: 'completed', registrationStart: past, registrationEnd: future },
    { id: 'window-upcoming-open', name: 'Upcoming event accepting registration', status: 'upcoming', registrationStart: new Date(now - 60000), registrationEnd: new Date(now + 60000), teamSizeMin: 1, teamSizeMax: 4 }
  ]);

  const expectedMessages = {
    'window-not-open': 'Registration window has not started yet.',
    'window-expired': 'Registration deadline has passed.',
    'window-event-ended': 'Registration deadline has passed.',
    'window-missing': 'Registration schedule is missing or invalid. Contact the event organizer.',
    'window-missing-end': 'Registration schedule is missing or invalid. Contact the event organizer.',
    'window-null-start': 'Registration schedule is missing or invalid. Contact the event organizer.',
    'window-reversed': 'Registration schedule is missing or invalid. Contact the event organizer.',
    'window-status-closed': 'Registration is currently closed for this event (Status: completed).'
  };
  for (const [hackathonId, message] of Object.entries(expectedMessages)) {
    const result = await apiPost(`/hackathons/${hackathonId}/register`, { type: 'solo' }, rawToken);
    assert.equal(result.status, 403, hackathonId);
    assert.equal(result.data.message, message, hackathonId);
    assert.equal(await Registration.countDocuments({ hackathonId, userId: 'window-test-student' }), 0, `${hackathonId} must not create a registration`);
  }

  const accepted = await apiPost('/hackathons/window-upcoming-open/register', { type: 'team', teamId: 'window-test-team' }, rawToken);
  assert.equal(accepted.status, 200, accepted.data.message || 'open upcoming event should accept registration');
  assert.equal(accepted.data.success, true);
  assert.equal(await Registration.countDocuments({ hackathonId: 'window-upcoming-open', userId: 'window-test-student' }), 1);

  const instant = new Date('2026-11-20T12:00:00.000Z');
  assert.equal(registrationWindowState(instant, new Date(instant.getTime() + 1), instant), 'open', 'registration opens at its inclusive start boundary');
  assert.equal(registrationWindowState(instant, instant, instant), 'closed', 'registration end is exclusive');
  assert.equal(registrationWindowState('2026-11-20T17:30:00+05:30', '2026-11-20T17:30:00+05:30', instant), 'closed', 'equivalent timezone offsets compare by instant');
  assert.equal(registrationWindowState(null, new Date(instant.getTime() + 1000), instant), 'invalid');
  assert.equal(registrationWindowState(new Date(instant.getTime() + 1), new Date(instant.getTime() + 1000), instant), 'not_started');
  assert.equal(registrationWindowState(new Date(instant.getTime() - 1000), new Date(instant.getTime() - 1), instant), 'closed');
});

test('1c. Frontend and API eligibility states agree at boundaries and invalid cases', () => {
  const instant = new Date('2026-11-20T12:00:00.000Z');
  const cases = [
    ['inclusive registration start', { id: 'parity-open', status: 'registration_open', registrationStart: instant, registrationEnd: new Date(instant.getTime() + 1000) }, 'open'],
    ['exclusive registration end', { id: 'parity-end', status: 'registration_open', registrationStart: new Date(instant.getTime() - 1000), registrationEnd: instant }, 'closed'],
    ['upcoming status with equivalent offset', { id: 'parity-offset', status: 'upcoming', registrationStart: '2026-11-20T17:30:00+05:30', registrationEnd: '2026-11-20T18:30:00+05:30' }, 'open'],
    ['future opening', { id: 'parity-future', status: 'registration_open', registrationStart: new Date(instant.getTime() + 1), registrationEnd: new Date(instant.getTime() + 1000) }, 'not_started'],
    ['expired closing', { id: 'parity-expired', status: 'active', registrationStart: new Date(instant.getTime() - 1000), registrationEnd: new Date(instant.getTime() - 1) }, 'closed'],
    ['missing dates', { id: 'parity-missing', status: 'registration_open', registrationStart: null, registrationEnd: new Date(instant.getTime() + 1000) }, 'invalid'],
    ['reversed dates', { id: 'parity-reversed', status: 'registration_open', registrationStart: new Date(instant.getTime() + 1000), registrationEnd: instant }, 'invalid'],
    ['closed lifecycle status', { id: 'parity-status', status: 'completed', registrationStart: new Date(instant.getTime() - 1000), registrationEnd: new Date(instant.getTime() + 1000) }, 'status_closed'],
    ['manual registration close override', { id: 'parity-manual-close', status: 'registration_closed', registrationStart: new Date(instant.getTime() - 1000), registrationEnd: new Date(instant.getTime() + 1000) }, 'status_closed'],
    ['legacy demo exception', { id: 'hack-demo-2', status: 'completed' }, 'open']
  ];

  for (const [name, event, expected] of cases) {
    assert.equal(hackathonRegistrationState(event, instant), expected, `API: ${name}`);
    assert.equal(getRegistrationWindowState(event, instant), expected, `frontend: ${name}`);
  }
});

test('1d. Canonical event lifecycle overrides stale statuses at date boundaries', () => {
  const now = new Date('2026-11-25T12:00:00.000Z');
  const event = {
    id: 'lifecycle-test',
    status: 'registration_open',
    registrationStart: '2026-11-01T00:00:00.000Z',
    registrationEnd: '2026-11-30T00:00:00.000Z',
    startDate: '2026-11-20T00:00:00.000Z',
    endDate: '2026-11-26T00:00:00.000Z'
  };
  assert.equal(hackathonLifecycleState(event, now), 'in_progress');
  assert.equal(hackathonLifecycleState({ ...event, startDate: now }, now), 'in_progress', 'start is inclusive');
  assert.equal(hackathonLifecycleState({ ...event, endDate: new Date(now.getTime() + 1) }, now), 'in_progress', 'one millisecond before end remains in progress');
  assert.equal(hackathonLifecycleState({ ...event, endDate: now }, now), 'completed', 'end is exclusive');
  assert.equal(hackathonLifecycleState({ ...event, endDate: '2026-11-24T23:59:59.999Z' }, now), 'completed', 'past end overrides stale registration_open status');
  assert.equal(hackathonLifecycleState({ ...event, startDate: '2026-11-26T00:00:00.000Z', endDate: '2026-11-27T00:00:00.000Z' }, now), 'upcoming');
  assert.equal(hackathonLifecycleState({ ...event, status: 'draft' }, now), 'draft');
  assert.equal(hackathonLifecycleState({ ...event, status: 'cancelled' }, now), 'cancelled');
  assert.equal(hackathonLifecycleState({ ...event, isArchived: true }, now), 'archived');
  assert.equal(hackathonLifecycleState({ ...event, status: 'completed', endDate: '2026-12-01T00:00:00.000Z' }, now), 'completed', 'stored completed state is not reopened by future dates');
  assert.equal(hackathonLifecycleState({ ...event, endDate: null }, now), 'invalid', 'missing event dates are not treated as active');
  assert.equal(hackathonLifecycleState({ ...event, endDate: event.startDate }, now), 'invalid', 'zero-length event interval is invalid');
  assert.equal(hackathonRegistrationCutoff({ registrationEnd: '2026-11-30T00:00:00.000Z', endDate: '2026-11-26T00:00:00.000Z' }).toISOString(), '2026-11-26T00:00:00.000Z');
  assert.equal(hackathonRegistrationCutoff({ registrationEnd: '2026-11-24T00:00:00.000Z', endDate: '2026-11-26T00:00:00.000Z' }).toISOString(), '2026-11-24T00:00:00.000Z');
});

test('1d1. Operations phase uses the same exclusive registration and event boundaries', () => {
  const registrationEnd = Date.parse('2026-11-25T12:00:00.000Z');
  const event = {
    status: 'registration_open',
    registrationStart: new Date(registrationEnd - 86400000),
    registrationEnd: new Date(registrationEnd),
    registrationDeadline: null,
    startDate: new Date(registrationEnd + 86400000),
    endDate: new Date(registrationEnd + 2 * 86400000),
    submissionDeadline: new Date(registrationEnd + 2 * 86400000)
  };
  assert.equal(hackathonOperationsPhase(event, registrationEnd - 1), 'registration_open');
  assert.equal(hackathonRegistrationState(event, registrationEnd - 1), 'open');
  assert.equal(hackathonOperationsPhase(event, registrationEnd), 'registration_closed', 'registration closes exactly at its end instant');
  assert.equal(hackathonRegistrationState(event, registrationEnd), 'closed');
  assert.equal(hackathonOperationsPhase(event, registrationEnd + 1), 'registration_closed');
  assert.equal(hackathonRegistrationState(event, registrationEnd + 1), 'closed');
  assert.equal(hackathonOperationsPhase({ ...event, startDate: new Date(registrationEnd) }, registrationEnd), 'hacking');
  assert.equal(hackathonOperationsPhase({ ...event, submissionDeadline: new Date(registrationEnd) }, registrationEnd), 'evaluating');
  assert.equal(hackathonOperationsPhase({ ...event, endDate: new Date(registrationEnd) }, registrationEnd), 'concluded');
});

test('1da. Admin event catalog exposes canonical lifecycle and registration window states', async () => {
  const now = Date.now();
  const adminToken = crypto.randomBytes(32).toString('hex');
  await User.create({ id: 'qa-event-state-admin', email: 'qa-event-state-admin@example.invalid', role: 'admin', emailVerified: true, accountStatus: 'active' });
  await Session.create({ userId: 'qa-event-state-admin', sessionTokenHash: crypto.createHash('sha256').update(adminToken).digest('hex'), expiresAt: new Date(now + 600000) });
  await Hackathon.create({
    id: 'qa-stale-open-ended',
    name: 'Ended event with stale open status',
    status: 'registration_open',
    registrationStart: new Date(now - 10 * 86400000),
    registrationEnd: new Date(now + 86400000),
    startDate: new Date(now - 3 * 86400000),
    endDate: new Date(now - 86400000)
  });

  const catalog = await apiGet('/admin/hackathons', adminToken);
  assert.equal(catalog.status, 200);
  const staleOpen = catalog.data.find(event => event.id === 'qa-stale-open-ended');
  assert.equal(staleOpen.status, 'registration_open', 'stored value remains available for management');
  assert.equal(staleOpen.lifecycleState, 'completed', 'derived lifecycle reflects the ended event');
  assert.equal(staleOpen.registrationWindowState, 'closed', 'event end closes registration even if registrationEnd is later');

  const operations = await apiGet('/admin/hackathon-operations', adminToken);
  assert.equal(operations.status, 200);
  assert.equal(operations.data.operations.find(event => event.id === 'qa-stale-open-ended').phase, 'concluded');
});

test('1e. Active public endpoints exclude past events with stale open statuses', async () => {
  await Hackathon.create({
    id: 'lifecycle-stale-active-event',
    name: 'Ended event with stale active status',
    status: 'registration_open',
    isTest: false,
    startDate: new Date(Date.now() - 2 * 86400000),
    endDate: new Date(Date.now() - 86400000),
    registrationStart: new Date(Date.now() - 7 * 86400000),
    registrationEnd: new Date(Date.now() + 86400000)
  });
  await Hackathon.create({
    id: 'lifecycle-featured-open-event',
    name: 'Upcoming event accepting registration',
    status: 'registration_open',
    isTest: false,
    startDate: new Date(Date.now() + 2 * 86400000),
    endDate: new Date(Date.now() + 3 * 86400000),
    registrationStart: new Date(Date.now() - 86400000),
    registrationEnd: new Date(Date.now() + 86400000)
  });
  const activeResult = await apiGet('/hackathons/active');
  assert.equal(activeResult.status, 404, 'future or ended events must not be selected as currently active');
  const featuredResult = await apiGet('/hackathons/featured');
  assert.equal(featuredResult.status, 200);
  assert.equal(featuredResult.data.id, 'lifecycle-featured-open-event');
  const statsResult = await apiGet('/public/stats');
  assert.equal(statsResult.status, 200);
  assert.equal(statsResult.data.activeHackathon, null, 'homepage stats must not advertise the ended event');
  assert.equal(statsResult.data.featuredRegistrationEvent.id, 'lifecycle-featured-open-event');
});

test('1f. Registration pricing never treats a configured positive fee as free', () => {
  assert.deepEqual(resolveRegistrationPricing({ entryType: 'paid', fee: 100, feeBasis: 'per_participant', currency: 'INR' }), {
    status: 'paid', amount: 100, feeBasis: 'per_participant', currency: 'INR'
  });
  assert.equal(resolveRegistrationPricing({ entryType: 'free', fee: 100, feeBasis: 'per_team', currency: 'INR' }).status, 'paid');
  assert.equal(resolveRegistrationPricing({ fee: 100, feeBasis: 'per_team', currency: 'INR' }).status, 'paid');
  assert.equal(resolveRegistrationPricing({ entryType: 'free', fee: 0 }).status, 'free');
  assert.equal(resolveRegistrationPricing({ entryType: 'paid', fee: 0 }).status, 'unavailable');
  assert.equal(resolveRegistrationPricing({ entryType: 'paid', fee: 100, feeBasis: 'per_team', currency: 'USD' }).status, 'unavailable');
  assert.equal(resolveRegistrationPricing({ entryType: 'paid', fee: 100, feeBasis: 'per_event', currency: 'INR' }).status, 'unavailable');
});

test('1g. Problem release modes honor manual, immediate, explicit, and scheduled policies', () => {
  const now = new Date('2026-11-25T12:00:00.000Z');
  const start = new Date('2026-11-25T12:00:00.000Z');
  assert.equal(areProblemStatementsReleased({ status: 'active', problemRevealMode: 'manual', problemStatementsRevealed: false, startDate: start }, now), false);
  assert.equal(areProblemStatementsReleased({ status: 'active', problemRevealMode: 'manual', problemStatementsRevealed: true }, now), true);
  assert.equal(areProblemStatementsReleased({ status: 'active', problemRevealMode: 'immediate', problemStatementsRevealed: false }, now), true);
  assert.equal(areProblemStatementsReleased({ status: 'active', problemRevealMode: 'at_start', problemStatementsRevealed: false, startDate: start }, now), true);
  assert.equal(areProblemStatementsReleased({ status: 'active', problemRevealMode: 'at_start', startDate: new Date(now.getTime() + 1) }, now), false);
  assert.equal(areProblemStatementsReleased({ status: 'active', startDate: new Date(now.getTime() - 1) }, now), false);
  assert.equal(areProblemStatementsReleased({ status: 'draft', problemRevealMode: 'immediate', problemStatementsRevealed: true }, now), false);
  assert.equal(areProblemStatementsReleased({ status: 'active', isArchived: true, problemRevealMode: 'immediate' }, now), false);
});

test('1h. Public gallery and Mentor dashboard do not disclose unreleased problem titles', async () => {
  await Hackathon.create([
    { id: 'release-live', name: 'Released event', status: 'active', problemRevealMode: 'immediate', startDate: new Date(Date.now() - 60000) },
    { id: 'release-manual', name: 'Manual event', status: 'active', problemRevealMode: 'manual', problemStatementsRevealed: false, startDate: new Date(Date.now() - 60000) },
    { id: 'release-cancelled', name: 'Cancelled event', status: 'cancelled', problemRevealMode: 'immediate' }
  ]);
  await ProblemStatement.create([
    { id: 'gallery-problem-released', title: 'Released public directive', hackathonId: 'release-live', isPublished: true },
    { id: 'gallery-problem-manual', title: 'Secret manual directive', hackathonId: 'release-manual', isPublished: true },
    { id: 'gallery-problem-cancelled', title: 'Cancelled secret directive', hackathonId: 'release-cancelled', isPublished: true },
    { id: 'gallery-problem-locked', title: 'Locked secret directive', hackathonId: 'release-live', isPublished: true, isLocked: true },
    { id: 'gallery-problem-draft', title: 'Draft secret directive', hackathonId: 'release-live', isPublished: false },
    { id: 'gallery-problem-global', title: 'Published global directive', isPublished: true }
  ]);
  await Team.create([
    { id: 'gallery-team-released', name: 'Released team', hackathonId: 'release-live', problemStatementId: 'gallery-problem-released', isSubmitted: true },
    { id: 'gallery-team-manual', name: 'Manual team', hackathonId: 'release-manual', problemStatementId: 'gallery-problem-manual', isSubmitted: true },
    { id: 'gallery-team-cancelled', name: 'Cancelled team', hackathonId: 'release-cancelled', problemStatementId: 'gallery-problem-cancelled', isSubmitted: true },
    { id: 'gallery-team-locked', name: 'Locked team', hackathonId: 'release-live', problemStatementId: 'gallery-problem-locked', isSubmitted: true },
    { id: 'gallery-team-draft', name: 'Draft team', hackathonId: 'release-live', problemStatementId: 'gallery-problem-draft', isSubmitted: true },
    { id: 'gallery-team-global', name: 'Global team', hackathonId: 'release-live', problemStatementId: 'gallery-problem-global', isSubmitted: true }
  ]);
  const gallery = await apiGet('/gallery/projects');
  assert.equal(gallery.status, 200);
  const titleByTeam = Object.fromEntries(gallery.data.map(row => [row.teamId, row.problemTitle]));
  assert.equal(titleByTeam['gallery-team-released'], 'Released public directive');
  assert.equal(titleByTeam['gallery-team-global'], 'Published global directive');
  for (const teamId of ['gallery-team-manual', 'gallery-team-cancelled', 'gallery-team-locked', 'gallery-team-draft']) {
    assert.equal(titleByTeam[teamId], 'Open Innovation', `${teamId} must not disclose a hidden directive title`);
  }
  assert.equal(JSON.stringify(gallery.data).includes('Secret manual directive'), false, 'hidden title must not appear elsewhere in gallery JSON');
  assert.equal(JSON.stringify(gallery.data).includes('Cancelled secret directive'), false, 'cancelled event title must not appear elsewhere in gallery JSON');

  const token = crypto.randomBytes(32).toString('hex');
  const mentorId = 'release-policy-mentor';
  await User.create({ id: mentorId, email: `${mentorId}@example.invalid`, role: 'mentor', accountStatus: 'active', emailVerified: true });
  await Session.create({ userId: mentorId, sessionTokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 600000) });
  await MentorAssignment.create([
    { id: 'mentor-release-assignment-manual', mentorId, teamId: 'gallery-team-manual', hackathonId: 'release-manual', status: 'assigned' },
    { id: 'mentor-release-assignment-live', mentorId, teamId: 'gallery-team-released', hackathonId: 'release-live', status: 'assigned' }
  ]);
  const mentorDashboard = await apiGet('/mentor/dashboard', token);
  assert.equal(mentorDashboard.status, 200);
  const mentorTeams = Object.fromEntries(mentorDashboard.data.teams.map(team => [team.id, team]));
  assert.equal(mentorTeams['gallery-team-manual'].problem, null, 'assigned Mentors must not see unreleased problem data');
  assert.equal(mentorTeams['gallery-team-released'].problem.title, 'Released public directive');
  assert.equal(JSON.stringify(mentorDashboard.data).includes('Secret manual directive'), false, 'hidden title must not appear in another Mentor response field');
  await Hackathon.updateOne({ id: 'release-manual' }, { $set: { problemStatementsRevealed: true } });
  const refreshedMentorDashboard = await apiGet('/mentor/dashboard', token);
  const refreshedManualTeam = refreshedMentorDashboard.data.teams.find(team => team.id === 'gallery-team-manual');
  assert.equal(refreshedManualTeam.problem.title, 'Secret manual directive', 'release becomes visible to the existing Mentor assignment on refresh');
});

test('1i. Workspace tasks persist for an authorized squad member and reject unrelated users', async () => {
  const leaderId = 'workspace-task-leader';
  const outsiderId = 'workspace-task-outsider';
  const leaderToken = crypto.randomBytes(32).toString('hex');
  const outsiderToken = crypto.randomBytes(32).toString('hex');
  await User.create([
    { id: leaderId, email: `${leaderId}@example.invalid`, role: 'student', accountStatus: 'active', emailVerified: true },
    { id: outsiderId, email: `${outsiderId}@example.invalid`, role: 'student', accountStatus: 'active', emailVerified: true }
  ]);
  await Session.create([
    { userId: leaderId, sessionTokenHash: crypto.createHash('sha256').update(leaderToken).digest('hex'), expiresAt: new Date(Date.now() + 600000) },
    { userId: outsiderId, sessionTokenHash: crypto.createHash('sha256').update(outsiderToken).digest('hex'), expiresAt: new Date(Date.now() + 600000) }
  ]);
  await Team.create({ id: 'workspace-task-team', name: 'Workspace Task QA Squad', leaderId, memberIds: [leaderId], isSubmitted: false });

  assert.equal((await apiGet('/teams/workspace-task-team/tasks', leaderToken)).status, 200, 'authorized leader can load the squad task list');
  const created = await apiPost('/teams/workspace-task-team/tasks', {
    title: 'Persistent integration objective',
    description: 'Created through the authenticated Workspace API.',
    status: 'todo',
    priority: 'medium'
  }, leaderToken);
  assert.equal(created.status, 200);
  assert.equal(created.data.title, 'Persistent integration objective');
  const refetched = await apiGet('/teams/workspace-task-team/tasks', leaderToken);
  assert.equal(refetched.status, 200);
  assert.equal(refetched.data.some(task => task.id === created.data.id && task.title === created.data.title), true, 'refetch returns the persisted task record');

  assert.equal((await apiGet('/teams/workspace-task-team/tasks', outsiderToken)).status, 403, 'unrelated student cannot read another squad task list');
  assert.equal((await apiPost('/teams/workspace-task-team/tasks', { title: 'Unauthorized objective' }, outsiderToken)).status, 403, 'unrelated student cannot create a task for another squad');
  assert.equal((await apiPost('/teams/workspace-task-team/submit', { description: 'Unauthorized test request' }, outsiderToken)).status, 403, 'unrelated student cannot submit another squad project');
  assert.equal(await ProjectTask.countDocuments({ teamId: 'workspace-task-team' }), 1, 'unauthorized requests create no extra task records');
  const unchangedTeam = await Team.findOne({ id: 'workspace-task-team' }).lean();
  assert.equal(unchangedTeam.isSubmitted, false, 'unauthorized submission leaves the squad unlocked');
});

test('2. Public leaderboard edge cases: genuine, QA, ambiguous, legacy, and multi-event teams', async () => {
  await Hackathon.create([
    { id: 'hack-real-001', name: 'Genuine Hackathon 2026', isTest: false },
    { id: 'qa-paid-hack-1792650786332', name: 'QA Test Hackathon', isTest: true }
  ]);

  // 1. Genuine submitted team belonging to a genuine event
  // 2. Test team belonging to a QA event (isTest: true)
  // 3. Ambiguous team linked to QA registration/event, but team.isTest remains UNSET/false
  // 4. Genuine team with missing legacy isTest field
  // 5. Team with multi-event participation (genuine event + QA event)
  await Team.create([
    { id: 'team-real-1', name: 'Real Alpha Team', hackathonId: 'hack-real-001', isSubmitted: true, isTest: false, bonusPoints: 10 },
    { id: 'team-qa-1', name: 'QA Test Squad', hackathonId: 'qa-paid-hack-1792650786332', isSubmitted: true, isTest: true, bonusPoints: 100 },
    { id: 't-1791543889807', name: 'Ambiguous Historical Squad', hackathonId: 'qa-paid-hack-1792650786332', isSubmitted: true, isTest: false, bonusPoints: 50 },
    { id: 'team-legacy-real', name: 'Real Legacy Team', hackathonId: 'hack-real-001', isSubmitted: true, bonusPoints: 5 },
    { id: 'team-multi-1', name: 'Multi Event Squad', hackathonId: 'hack-real-001', isSubmitted: true, isTest: false, bonusPoints: 0 }
  ]);

  await Registration.create([
    { id: 'reg-real-1', hackathonId: 'hack-real-001', teamId: 'team-real-1', userId: 'u1', isTest: false },
    { id: 'reg-legacy-1', hackathonId: 'hack-real-001', teamId: 'team-legacy-real', userId: 'u2' }, // legacy missing isTest
    { id: 'reg-qa-1', hackathonId: 'qa-paid-hack-1792650786332', teamId: 'team-qa-1', userId: 'u3', isTest: true },
    { id: 'reg-ambig-1', hackathonId: 'qa-paid-hack-1792650786332', teamId: 't-1791543889807', userId: 'u4', isTest: true },
    { id: 'reg-multi-real', hackathonId: 'hack-real-001', teamId: 'team-multi-1', userId: 'u5', isTest: false },
    { id: 'reg-multi-qa', hackathonId: 'qa-paid-hack-1792650786332', teamId: 'team-multi-1', userId: 'u5', isTest: true }
  ]);

  await Evaluation.create([
    { id: 'eval-real-1', hackathonId: 'hack-real-001', teamId: 'team-real-1', totalScore: 85, scores: [{ criteriaId: 'c1', score: 85 }] },
    { id: 'eval-legacy-1', hackathonId: 'hack-real-001', teamId: 'team-legacy-real', totalScore: 80, scores: [{ criteriaId: 'c1', score: 80 }] },
    { id: 'eval-qa-1', hackathonId: 'qa-paid-hack-1792650786332', teamId: 'team-qa-1', totalScore: 99, scores: [{ criteriaId: 'c1', score: 99 }] },
    { id: 'eval-ambig-1', hackathonId: 'qa-paid-hack-1792650786332', teamId: 't-1791543889807', totalScore: 95, scores: [{ criteriaId: 'c1', score: 95 }] },
    { id: 'eval-multi-genuine', hackathonId: 'hack-real-001', teamId: 'team-multi-1', totalScore: 75, scores: [{ criteriaId: 'c1', score: 75 }] },
    { id: 'eval-multi-qa-leak', hackathonId: 'qa-paid-hack-1792650786332', teamId: 'team-multi-1', totalScore: 1000, scores: [{ criteriaId: 'c1', score: 1000 }] }
  ]);

  const res = await apiGet('/leaderboard');
  assert.equal(res.status, 200);
  const returnedIds = res.data.map(t => t.id);

  // 1. Genuine team is included
  assert.ok(returnedIds.includes('team-real-1'), 'Genuine team must appear on public leaderboard');

  // 2. Legacy team without isTest field is included
  assert.ok(returnedIds.includes('team-legacy-real'), 'Legacy genuine team must appear on public leaderboard');

  // 3. Explicit QA team is excluded
  assert.ok(!returnedIds.includes('team-qa-1'), 'Explicit test team must not appear on public leaderboard');

  // 4. Ambiguous team linked to QA registration/event is excluded without mutating its team record
  assert.ok(!returnedIds.includes('t-1791543889807'), 'Ambiguous team linked only to QA activity must not appear on public leaderboard');

  // 5. Multi-event team appears with its genuine event score only (75, not 1075)
  assert.ok(returnedIds.includes('team-multi-1'), 'Multi-event team appears for its genuine participation');
  const multiTeamData = res.data.find(t => t.id === 'team-multi-1');
  assert.equal(multiTeamData.evalScore, 75, 'QA evaluation score (1000) must not leak into genuine leaderboard score');
});

test('3. Admin payments queue retains QA records with visible isTest tag and separated summary', async () => {
  const adminUser = await User.create({
    id: 'admin-test',
    email: 'admin@codesrijan.com',
    role: 'admin',
    accountStatus: 'active',
    emailVerified: true
  });
  
  const token = 'test-token-' + Date.now();
  const sessionTokenHash = crypto.createHash('sha256').update(token).digest('hex');
  await Session.create({
    userId: adminUser.id,
    sessionTokenHash,
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 3600000),
    revokedAt: null
  });

  await Registration.create([
    { id: 'reg-real-p1', hackathonId: 'hack-real-1', userId: 'u1', entryType: 'paid', paymentStatus: 'verified', isTest: false },
    { id: 'reg-real-p2', hackathonId: 'hack-real-1', userId: 'u2', entryType: 'paid', paymentStatus: 'payment_under_review', isTest: false },
    { id: 'reg-qa-p1', hackathonId: 'qa-paid-hack-1792650786332', userId: 'u-qa1', entryType: 'paid', paymentStatus: 'verified', isTest: true }
  ]);

  const res = await apiGet('/admin/payments', token);
  assert.equal(res.status, 200);
  assert.equal(res.data.registrations.length, 3);

  const qaReg = res.data.registrations.find(r => r.id === 'reg-qa-p1');
  const realReg = res.data.registrations.find(r => r.id === 'reg-real-p1');
  assert.equal(qaReg.isTest, true);
  assert.equal(realReg.isTest, false);

  assert.equal(res.data.summary.verifiedCount, 1);
  assert.equal(res.data.summary.pendingCount, 1);
  assert.equal(res.data.summary.testCount, 1);
});

test('4. Migration script enforces dual confirmation guards and protects team t-1791543889807', async () => {
  const host = mongod.instanceInfo.ip;

  await Hackathon.create([
    { id: VERIFIED_QA_EVENT_IDS[0], name: 'QA Event 1', isTest: false },
    { id: VERIFIED_QA_EVENT_IDS[1], name: 'QA Event 2' },
    { id: 'hack-prod-keep-safe', name: 'Genuine Hackathon', isTest: false }
  ]);

  await Registration.create([
    {
      id: 'reg-migrate-1',
      hackathonId: VERIFIED_QA_EVENT_IDS[0],
      teamId: 't-qa-squad-1',
      userId: 'u-mig-1',
      paymentStatus: 'verified',
      transactionReference: 'QA-UTR-999',
      paymentProofUrl: 'https://storage.test/qa-proof.png'
    },
    {
      id: 'reg-migrate-ambig',
      hackathonId: VERIFIED_QA_EVENT_IDS[0],
      teamId: 't-1791543889807',
      userId: 'u-mig-2',
      paymentStatus: 'verified',
      transactionReference: 'HISTORICAL-UTR-111'
    },
    {
      id: 'reg-prod-safe',
      hackathonId: 'hack-prod-keep-safe',
      teamId: 't-prod-safe',
      userId: 'u-prod-safe',
      paymentStatus: 'verified',
      transactionReference: 'REAL-UTR-777'
    }
  ]);

  await Team.create([
    { id: 't-qa-squad-1', name: 'QA Explicit Squad', isLocked: true },
    { id: 't-1791543889807', name: 'Historical Ambiguous Squad', isTest: false, isLocked: true },
    { id: 't-prod-safe', name: 'Real Squad', isTest: false, isLocked: true }
  ]);

  // Dry run (read-only by default)
  const dryReport = await runMigration({ mongoUri: process.env.MONGO_URI, apply: false, keepConnected: true });
  assert.equal(dryReport.mode, 'DRY_RUN');
  assert.equal(dryReport.summary.hackathonsFound, 2);
  assert.equal(dryReport.summary.registrationsFound, 2);
  assert.equal(dryReport.summary.teamsEvaluated, 2);
  assert.equal(dryReport.summary.teamsEligibleForUpdate, 1);
  assert.equal(dryReport.summary.teamsUnresolvedOrProtected, 1);

  // Assert dry-run did not mutate database
  let h1 = await Hackathon.findOne({ id: VERIFIED_QA_EVENT_IDS[0] });
  let tQa = await Team.findOne({ id: 't-qa-squad-1' });
  let tAmbig = await Team.findOne({ id: 't-1791543889807' });
  assert.equal(h1.isTest, false);
  assert.equal(tQa.isTest, false);
  assert.equal(tAmbig.isTest, false);

  // 1. Attempt apply without confirmTarget guard: must abort
  await assert.rejects(
    async () => {
      await runMigration({ mongoUri: process.env.MONGO_URI, apply: true, keepConnected: true });
    },
    /Execution aborted\. --apply requires explicit --confirm-target/
  );

  // 2. Attempt apply with wrong confirmTarget: must abort
  await assert.rejects(
    async () => {
      await runMigration({ mongoUri: process.env.MONGO_URI, apply: true, confirmTarget: 'wrong_db_name', confirmCluster: host, keepConnected: true });
    },
    /Target database mismatch/
  );

  // 3. Attempt apply with matching target DB but missing cluster host: must abort
  await assert.rejects(
    async () => {
      await runMigration({ mongoUri: process.env.MONGO_URI, apply: true, confirmTarget: testDbName, keepConnected: true });
    },
    /--apply requires explicit --confirm-cluster/
  );

  // 4. Attempt apply with matching target DB but wrong cluster host: must abort
  await assert.rejects(
    async () => {
      await runMigration({ mongoUri: process.env.MONGO_URI, apply: true, confirmTarget: testDbName, confirmCluster: 'wrong-cluster.example.com', keepConnected: true });
    },
    /Cluster host mismatch/
  );

  // 5. Apply with both correct confirmTarget and correct confirmCluster
  const applyReport = await runMigration({
    mongoUri: process.env.MONGO_URI,
    apply: true,
    confirmTarget: testDbName,
    confirmCluster: host,
    keepConnected: true
  });
  assert.equal(applyReport.mode, 'APPLY');
  assert.equal(applyReport.mutations.hackathonsModified, 2);
  assert.equal(applyReport.mutations.registrationsModified, 2);
  assert.equal(applyReport.mutations.teamsModified, 1); // Only t-qa-squad-1 is modified!

  h1 = await Hackathon.findOne({ id: VERIFIED_QA_EVENT_IDS[0] });
  const reg1 = await Registration.findOne({ id: 'reg-migrate-1' });
  const regAmbig = await Registration.findOne({ id: 'reg-migrate-ambig' });
  tQa = await Team.findOne({ id: 't-qa-squad-1' });
  tAmbig = await Team.findOne({ id: 't-1791543889807' });
  const prodH = await Hackathon.findOne({ id: 'hack-prod-keep-safe' });
  const prodT = await Team.findOne({ id: 't-prod-safe' });

  // Verification of updates and preservation of critical fields
  assert.equal(h1.isTest, true);
  assert.equal(reg1.isTest, true);
  assert.equal(reg1.transactionReference, 'QA-UTR-999', 'UTR must be preserved');
  assert.equal(reg1.paymentProofUrl, 'https://storage.test/qa-proof.png', 'Payment proof must be preserved');
  assert.equal(reg1.paymentStatus, 'verified', 'Payment status must be preserved');

  assert.equal(regAmbig.isTest, true);
  assert.equal(tQa.isTest, true); // Exclusive QA squad updated
  assert.equal(tQa.isLocked, true, 'isLocked must be preserved');

  assert.equal(tAmbig.isTest, false, 'Historical team t-1791543889807 must remain unchanged');
  assert.equal(tAmbig.isLocked, true, 'isLocked must be preserved');

  assert.equal(prodH.isTest, false);
  assert.equal(prodT.isTest, false);
});

test('5. Duplicate UTR protection and payment review permissions', async () => {
  const adminUser = await User.create({
    id: 'admin-perm-test',
    email: 'admin.perm@codesrijan.com',
    role: 'admin',
    accountStatus: 'active',
    emailVerified: true
  });
  const studentUser = await User.create({
    id: 'student-perm-test',
    email: 'student.perm@codesrijan.com',
    role: 'student',
    accountStatus: 'active',
    emailVerified: true
  });

  const adminToken = 'admin-token-' + Date.now();
  const studentToken = 'student-token-' + Date.now();

  await Session.create([
    {
      userId: adminUser.id,
      sessionTokenHash: crypto.createHash('sha256').update(adminToken).digest('hex'),
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 3600000),
      revokedAt: null
    },
    {
      userId: studentUser.id,
      sessionTokenHash: crypto.createHash('sha256').update(studentToken).digest('hex'),
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 3600000),
      revokedAt: null
    }
  ]);

  const reg = await Registration.create({
    id: 'reg-perm-test',
    hackathonId: 'hack-paid-perm',
    userId: studentUser.id,
    entryType: 'paid',
    paymentStatus: 'payment_under_review',
    transactionReference: 'UTR-1234567890',
    paymentProofUrl: 'https://storage.test/proof.png',
    status: 'payment_under_review'
  });

  // 1. Student cannot review payment (403 Forbidden)
  const studentReviewRes = await apiPost(`/admin/payments/${reg.id}/review`, { decision: 'approve' }, studentToken);
  assert.equal(studentReviewRes.status, 403);

  // 2. Unauthenticated cannot review payment (401 Unauthorized)
  const unauthReviewRes = await apiPost(`/admin/payments/${reg.id}/review`, { decision: 'approve' });
  assert.equal(unauthReviewRes.status, 401);

  // 3. Admin can review payment (200 OK)
  const adminReviewRes = await apiPost(`/admin/payments/${reg.id}/review`, { decision: 'approve' }, adminToken);
  assert.equal(adminReviewRes.status, 200);

  // 4. Repeated decision fails gracefully (409 Conflict)
  const duplicateDecisionRes = await apiPost(`/admin/payments/${reg.id}/review`, { decision: 'approve' }, adminToken);
  assert.equal(duplicateDecisionRes.status, 409);

  const raceReg = await Registration.create({
    id: 'reg-review-race-test',
    hackathonId: 'hack-paid-race-perm',
    userId: studentUser.id,
    entryType: 'paid',
    paymentStatus: 'payment_under_review',
    transactionReference: 'UTR-RACE-123456',
    status: 'payment_under_review'
  });
  const concurrentDecisions = await Promise.all([
    apiPost(`/admin/payments/${raceReg.id}/review`, { decision: 'approve' }, adminToken),
    apiPost(`/admin/payments/${raceReg.id}/review`, { decision: 'approve' }, adminToken)
  ]);
  assert.deepEqual(concurrentDecisions.map(response => response.status).sort(), [200, 409]);
  const reviewedRace = await Registration.findOne({ id: raceReg.id }).lean();
  assert.equal(reviewedRace.reviewHistory.length, 1);

  const reAuditRaceReg = await Registration.create({
    id: 'reg-review-reaudit-race-test',
    hackathonId: 'hack-paid-reaudit-race-perm',
    userId: studentUser.id,
    entryType: 'paid',
    paymentStatus: 'verified',
    status: 'registered',
    reviewHistory: [{ status: 'verified', reason: 'Original decision', reviewedBy: 'seed', timestamp: new Date() }]
  });
  const concurrentReAudits = await Promise.all([
    apiPost(`/admin/payments/${reAuditRaceReg.id}/review`, { decision: 'reject', reason: 'Re-audit race A', reAudit: true }, adminToken),
    apiPost(`/admin/payments/${reAuditRaceReg.id}/review`, { decision: 'reject', reason: 'Re-audit race B', reAudit: true }, adminToken)
  ]);
  assert.deepEqual(concurrentReAudits.map(response => response.status).sort(), [200, 409]);
  const reviewedReAuditRace = await Registration.findOne({ id: reAuditRaceReg.id }).lean();
  assert.equal(reviewedReAuditRace.paymentStatus, 'rejected');
  assert.equal(reviewedReAuditRace.reviewHistory.length, 2);
});

test('6. Migration aborts if rogue unverified QA hackathon is detected', async () => {
  await Hackathon.create([
    { id: VERIFIED_QA_EVENT_IDS[0], name: 'Verified QA Event' },
    { id: 'qa-rogue-event-999999', name: 'Rogue Unverified QA Hackathon' }
  ]);

  await assert.rejects(
    async () => {
      await runMigration({ mongoUri: process.env.MONGO_URI, apply: false, keepConnected: true });
    },
    /Census anomaly detected: Found 1 rogue QA hackathons not in the allowlist/
  );
});

test('7. Migration aborts if registrations count exceeds expected census (>6)', async () => {
  await Hackathon.create([
    { id: VERIFIED_QA_EVENT_IDS[0], name: 'Verified QA Event' }
  ]);

  // Create 7 registrations (exceeds limit of 6)
  const excessiveRegs = Array.from({ length: 7 }, (_, i) => ({
    id: `reg-excess-${i}`,
    hackathonId: VERIFIED_QA_EVENT_IDS[0],
    userId: `u-excess-${i}`
  }));
  await Registration.create(excessiveRegs);

  await assert.rejects(
    async () => {
      await runMigration({ mongoUri: process.env.MONGO_URI, apply: false, keepConnected: true });
    },
    /Census anomaly detected: Found 7 registrations for allowlisted QA events/
  );
});
