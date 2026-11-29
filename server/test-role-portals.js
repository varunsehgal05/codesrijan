import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer as createHttpServer } from 'node:http';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { io as socketClient } from 'socket.io-client';
import { User, Team, TeamInvitation, TeamJoinRequest, Hackathon, Registration, Project, ProjectTask, Submission, Evaluation, MentorRequest, ProblemStatement, Certificate } from './models/index.js';
import { MentorAssignment, JudgeAssignment, EvaluationCriteria } from './models/tertiary.js';
import { Notification, ActivityLog, Conversation, Message, SupportTicket, Announcement } from './models/secondary.js';
import { Session, PasswordResetToken } from './models/auth.js';
import { setTestAppsScriptDispatcher, setTestTransporter } from './services/email.js';

// Use a disposable replica set because squad membership and registration writes
// use MongoDB transactions in production.
const mongod = await MongoMemoryReplSet.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY || path.join(os.homedir(), '.cache/mongodb-binaries/mongod-x64-win32-8.2.6.exe') },
    replSet: { count: 1 }
});
process.env.MONGO_URI = mongod.getUri('codesrijan_test_roles');
process.env.MONGO_DB_NAME = 'codesrijan_test_roles';
process.env.SEED_ADMIN_PASSWORD = '';
process.env.SEED_STUDENT_PASSWORD = '';
const firebaseAuthEmulatorStub = createHttpServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ users: [] }));
});
await new Promise(resolve => firebaseAuthEmulatorStub.listen(0, '127.0.0.1', resolve));
process.env.FIREBASE_AUTH_EMULATOR_HOST = `127.0.0.1:${firebaseAuthEmulatorStub.address().port}`;
setTestAppsScriptDispatcher(async () => ({ success: true, messageId: 'mock' }));
setTestTransporter({ sendMail: async () => ({ messageId: 'mock' }) });
await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGO_DB_NAME });
const { httpServer, setSystemSettings } = await import('./server.js');
await new Promise(resolve => httpServer.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${httpServer.address().port}/api`;
const tokens = {};
async function call(url, user, body, method = body === undefined ? 'GET' : 'POST', extraHeaders = {}) {
    const response = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: `Bearer ${tokens[user] || user}` } : {}), ...extraHeaders }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, data: await response.json().catch(() => null), headers: response.headers };
}
async function createStudentFixture(id) {
    await User.create({ id, email: `${id}@example.invalid`, role: 'student', name: id, emailVerified: true, accountStatus: 'active' });
    const token = crypto.randomBytes(32).toString('hex');
    tokens[id] = token;
    await Session.create({ userId: id, sessionTokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 600000) });
}
let requestId, evaluationId;
const scores = [{ criteriaId: 'innovation', score: 8 }, { criteriaId: 'execution', score: 6 }];
try {
    for (const [id, role, teamId] of [['student','student','team-a'], ['removed','student','team-a'], ['outsider','student','team-b'], ['mentor','mentor'], ['other-mentor','mentor'], ['reset-user','student'], ['delete-user','student'], ['profile-user','student'], ['judge','judge'], ['other-judge','judge'], ['admin','admin']]) {
        await User.create({ id, email: `${id}@example.invalid`, role, teamId, name: id, phone: id === 'student' ? '+15555550123' : undefined, fcmTokens: id === 'student' ? ['private-push-token'] : [], assignedHackathons: id === 'student' ? ['private-event'] : [], emailVerified: true, accountStatus: 'active' });
        tokens[id] = crypto.randomBytes(32).toString('hex');
        await Session.create({ userId: id, sessionTokenHash: crypto.createHash('sha256').update(tokens[id]).digest('hex'), expiresAt: new Date(Date.now()+600000) });
    }
    for (const id of ['joiner-teamcode', 'joiner-code', 'joiner-legacy']) {
        await User.create({ id, email: `${id}@example.invalid`, role: 'student', name: id, emailVerified: true, accountStatus: 'active' });
        tokens[id] = crypto.randomBytes(32).toString('hex');
        await Session.create({ userId: id, sessionTokenHash: crypto.createHash('sha256').update(tokens[id]).digest('hex'), expiresAt: new Date(Date.now()+600000) });
    }
    await Hackathon.create({ id: 'event', name: 'Isolated QA event', status: 'evaluation' });
    await Hackathon.create({ id: 'published-problem-event', name: 'Published problem fixture', status: 'active', problemRevealMode: 'immediate' });
    await Hackathon.create({ id: 'submit-event', name: 'Disposable student-to-staff workflow event', status: 'active', submissionDeadline: new Date(Date.now() + 86400000) });
    await Hackathon.create({ id: 'draft-event', name: 'Unpublished fixture', status: 'draft', qrImageUrl: 'https://example.invalid/private-qr.png', coordinatorEmail: 'private-coordinator@example.invalid' });
    await Team.create([{ id: 'team-a', name: 'Assigned squad', hackathonId: 'event', leaderId: 'student', memberIds: ['student','removed'], adminNote: 'Never expose', isSubmitted: true }, { id: 'team-b', name: 'Unassigned squad', hackathonId: 'event', leaderId: 'outsider', memberIds: ['outsider'], isSubmitted: true }, { id: 'team-submit', name: 'Submission QA squad', hackathonId: 'submit-event', problemStatementId: 'project-submit', leaderId: 'student', memberIds: ['student','removed'], status: 'active', isSubmitted: false, adminNote: 'Submission flow private admin note' }]);
    await Team.create([
        { id: 'team-join-teamcode', name: 'Team code join fixture', hackathonId: 'event', leaderId: 'leader-teamcode', memberIds: ['leader-teamcode'], status: 'forming' },
        { id: 'team-join-code', name: 'Code join fixture', hackathonId: 'event', leaderId: 'leader-code', memberIds: ['leader-code'], status: 'forming' },
        { id: 'team-join-legacy', name: 'Legacy join fixture', hackathonId: 'event', leaderId: 'leader-legacy', memberIds: ['leader-legacy'], status: 'forming' }
    ]);
    await TeamInvitation.create([
        { id: 'invite-for-joiner', teamId: 'team-a', senderId: 'student', receiverId: 'joiner-teamcode', status: 'pending' },
        { id: 'invite-for-outsider', teamId: 'team-a', senderId: 'student', receiverId: 'outsider', status: 'pending' },
        { id: 'invite-expired', teamId: 'team-a', senderId: 'student', receiverId: 'joiner-code', status: 'expired' }
    ]);
    await Project.create([{ id: 'project-a', teamId: 'team-a', hackathonId: 'event' }, { id: 'project-b', teamId: 'team-b', hackathonId: 'event' }, { id: 'project-submit', teamId: 'team-submit', hackathonId: 'submit-event', name: 'Disposable QA submission project' }]);
    await Submission.create([{ id: 'sub-a', projectId: 'project-a', teamId: 'team-a', hackathonId: 'event', status: 'submitted' }, { id: 'sub-b', projectId: 'project-b', teamId: 'team-b', hackathonId: 'event', status: 'submitted' }]);
    await ProblemStatement.create([
        { id: 'public-problem', hackathonId: 'published-problem-event', title: 'Published fixture', isPublished: true, attachmentUrl: 'https://example.invalid/public-problem.pdf' },
        { id: 'draft-problem', hackathonId: 'event', title: 'Unpublished fixture', isPublished: false, attachmentUrl: 'https://example.invalid/private-problem.pdf' }
    ]);
    await MentorAssignment.create({ id: 'ma', mentorId: 'mentor', teamId: 'team-a', hackathonId: 'event', status: 'assigned' });
    await JudgeAssignment.create([{ id: 'ja', judgeId: 'judge', projectId: 'project-a', hackathonId: 'event', status: 'assigned' }, { id: 'jb', judgeId: 'other-judge', projectId: 'project-b', hackathonId: 'event', status: 'assigned' }]);
    await EvaluationCriteria.create([{ id: 'innovation', hackathonId: 'event', name: 'Innovation', minScore: 0, maxScore: 10, weight: 40 }, { id: 'execution', hackathonId: 'event', name: 'Execution', minScore: 0, maxScore: 10, weight: 60 }]);
    await EvaluationCriteria.create([{ id: 'submit-event-innovation', hackathonId: 'submit-event', name: 'Innovation', minScore: 0, maxScore: 10, weight: 100 }]);
    await Evaluation.init();

    await ProblemStatement.create([
        { id: 'search-public', title: 'Searchable public problem', description: 'Public description', isPublished: true, pdfUrl: 'https://example.invalid/public.pdf' },
        { id: 'search-draft', title: 'Searchable draft problem', description: 'Private draft', isPublished: false, pdfUrl: 'https://example.invalid/private.pdf' }
    ]);
    await User.updateOne({ id: 'outsider' }, { $set: { friends: ['student'], teamLeaveCooldownUntil: new Date(Date.now() + 3600000), phone: '+15555550199' } });
    await Announcement.create([
        { id: 'announcement-active', title: 'Public active announcement', content: 'Visible to everyone', targetAudience: 'everyone', isActive: true },
        { id: 'announcement-inactive', title: 'Private inactive announcement', content: 'Hidden from public', targetAudience: 'everyone', isActive: false },
        { id: 'announcement-targeted', title: 'Targeted announcement', content: 'Not for public listing', targetAudience: 'students', isActive: true },
        { id: 'announcement-scheduled', title: 'Future announcement', content: 'Not yet published', targetAudience: 'everyone', isActive: true, publishAt: new Date(Date.now() + 86400000) }
    ]);
    await Announcement.collection.insertMany([
        { id: 'announcement-legacy-public', title: 'Legacy public announcement', content: 'No isActive field', targetAudience: 'everyone', createdAt: new Date(Date.now() - 1000), updatedAt: new Date() },
        { id: 'announcement-legacy-unknown-audience', title: 'Legacy unknown audience', content: 'No audience field', createdAt: new Date(Date.now() - 1000), updatedAt: new Date() }
    ]);

    await test('role endpoints reject missing and invalid authentication', async () => {
        for (const route of ['/mentor/dashboard', '/mentor/teams/team-a/notes', '/judge/dashboard', '/evaluations', '/submissions']) {
            const anonymous = await call(route);
            assert.equal(anonymous.status, 401);
            assert.equal(anonymous.headers.get('cache-control'), 'private, no-store');
            const invalid = await call(route, 'invalid-test-token');
            assert.equal(invalid.status, 401);
            assert.equal(invalid.headers.get('cache-control'), 'private, no-store');
        }
    });
    await test('wrong roles cannot access private role dashboards or scores', async () => {
        for (const [route, user] of [['/mentor/dashboard','student'], ['/mentor/dashboard','judge'], ['/judge/dashboard','mentor'], ['/evaluations','student'], ['/evaluations','mentor'], ['/submissions','student']]) {
            const response = await call(route, user);
            assert.equal(response.status, 403);
            assert.equal(response.headers.get('cache-control'), 'private, no-store');
        }
    });
    await test('private mentor and judge data is never cacheable while public listings stay outside the policy', async () => {
        for (const [route, user] of [['/mentor/dashboard', 'mentor'], ['/mentor/teams/team-a/notes', 'mentor'], ['/mentor/requests/all', 'mentor'], ['/judge/dashboard', 'judge'], ['/judge/submissions/sub-a', 'judge'], ['/evaluations', 'judge'], ['/submissions', 'judge'], ['/admin/mentor-assignments', 'admin'], ['/admin/judge-assignments', 'admin'], ['/admin/hackathons/event/rubric', 'admin']]) {
            const response = await call(route, user);
            assert.equal(response.status, 200, `${route} should be accessible to its assigned role`);
            assert.equal(response.headers.get('cache-control'), 'private, no-store', `${route} must not be cached`);
        }
        for (const [route, user] of [['/admin/mentor-assignments', undefined], ['/admin/mentor-assignments', 'mentor'], ['/admin/judge-assignments', 'student'], ['/admin/hackathons/event/rubric', undefined], ['/admin/hackathons/event/rubric', 'judge']]) {
            const response = await call(route, user);
            assert.equal(response.status, user ? 403 : 401, `${route} should enforce administrator access`);
            assert.equal(response.headers.get('cache-control'), 'private, no-store', `${route} errors must not be cached`);
        }
        const unmatched = await call('/mentor/not-a-real-route', 'mentor');
        assert.equal(unmatched.status, 404);
        assert.equal(unmatched.headers.get('cache-control'), 'private, no-store');
        const publicResponse = await call('/hackathons');
        assert.equal(publicResponse.status, 200);
        assert.notEqual(publicResponse.headers.get('cache-control'), 'private, no-store');
    });
    await test('profile URLs require HTTP or HTTPS before persistence', async () => {
        for (const github of ['not-a-valid-url', 'javascript:alert(1)', 'ftp://example.invalid/profile']) {
            const response = await call('/users/profile', 'profile-user', { github }, 'PUT');
            assert.equal(response.status, 400);
            assert.equal((await User.findOne({ id: 'profile-user' }).lean()).github, undefined);
        }
        const valid = await call('/users/profile', 'profile-user', { github: 'https://github.com/example' }, 'PUT');
        assert.equal(valid.status, 200);
        assert.equal((await User.findOne({ id: 'profile-user' }).lean()).github, 'https://github.com/example');
    });
    await test('admin registration CSV exports a leader name and email instead of an internal id', async () => {
        await Registration.create({ id: 'csv-reg-fixture', hackathonId: 'event', userId: 'student', teamId: 'team-a', type: 'team' });
        try {
            const response = await fetch(`${base}/admin/hackathons/event/export-csv`, { headers: { Authorization: `Bearer ${tokens.admin}` } });
            const csv = await response.text();
            assert.equal(response.status, 200);
            assert.match(csv, /"Leader Name","Leader Email"/);
            assert.match(csv, /"student","student@example\.invalid"/);
            assert.doesNotMatch(csv, /"Leader ID"|"student"\r?\n/);
        } finally {
            await Registration.deleteOne({ id: 'csv-reg-fixture' });
        }
    });
    await test('team submission reads enforce membership on the generic route', async () => {
        assert.equal((await call('/teams/team-a/submission')).status,401);
        assert.equal((await call('/teams/team-a/submission','student')).status,200);
        assert.equal((await call('/teams/team-a/submission','admin')).status,200);
        for (const user of ['outsider','mentor','judge']) assert.equal((await call('/teams/team-a/submission',user)).status,403);
        await Team.updateOne({id:'team-a'},{$pull:{memberIds:'student'}});
        assert.equal((await call('/teams/team-a/submission','student')).status,403);
        await Team.updateOne({id:'team-a'},{$addToSet:{memberIds:'student'}});
        assert.equal((await call('/teams/team-b/submission','outsider')).status,200);
    });
    await test('certificate upload validates data URIs and decoded file content before any certificate write', async () => {
        const initialCount = await Certificate.countDocuments();
        const validPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aY9kAAAAASUVORK5CYII=', 'base64');
        const validData = `data:image/png;base64,${validPng.toString('base64')}`;
        const payload = { recipientType: 'user', userId: 'student', title: 'Local QA certificate', fileData: validData };
        assert.equal((await call('/admin/certificates/upload',undefined,{},'POST')).status,401);
        assert.equal((await call('/admin/certificates/upload','student',payload)).status,403);
        const missingFile = await call('/admin/certificates/upload','admin',{recipientType:'user',userId:'student',title:'Local QA certificate'});
        assert.equal(missingFile.status,400);
        assert.equal(await Certificate.countDocuments(),initialCount);
        const invalidPayloads = [
            { fileData: '' },
            { fileData: { data: validData } },
            { fileData: 'data:image/png;base64,%%%=' },
            { fileData: `data:image/png;base64,${Buffer.from('%PDF-1.4\n%%EOF').toString('base64')}` },
            { fileData: `data:image/svg+xml;base64,${validPng.toString('base64')}` },
            { fileData: `data:image/png;base64,${Buffer.from([137,80,78,71,13,10,26,10]).toString('base64')}` },
            { fileData: 'https://example.invalid/certificate.png' }
        ];
        for (const candidate of invalidPayloads) {
            const response = await call('/admin/certificates/upload','admin',{...payload,...candidate});
            assert.equal(response.status,400);
            assert.equal(JSON.stringify(response.data).includes('storagePath'),false);
            assert.equal(await Certificate.countDocuments(),initialCount);
        }
        const encodedOversize = `data:image/png;base64,${'A'.repeat(14 * 1024 * 1024)}`;
        const encodedResponse = await call('/admin/certificates/upload','admin',{...payload,fileData:encodedOversize});
        assert.equal(encodedResponse.status,413);
        assert.equal(await Certificate.countDocuments(),initialCount);
        const decodedOversize = Buffer.alloc(10 * 1024 * 1024 + 1, 0).toString('base64');
        const decodedResponse = await call('/admin/certificates/upload','admin',{...payload,fileData:`data:image/png;base64,${decodedOversize}`});
        assert.equal(decodedResponse.status,413);
        assert.equal(await Certificate.countDocuments(),initialCount);

        const accepted = await call('/admin/certificates/upload','admin',payload);
        assert.equal(accepted.status,200);
        assert.equal(accepted.data.success,true);
        assert.equal(accepted.data.count,1);
        assert.equal(accepted.data.issued[0].userId,'student');
        assert.equal(JSON.stringify(accepted.data).includes(validData),false);
        const issued = await Certificate.findOne({id:accepted.data.issued[0].id}).lean();
        assert.equal(issued.metadata.fileUrl,validData);
        assert.equal(Buffer.from(issued.metadata.fileUrl.split(',')[1],'base64').equals(validPng),true);
        const rejectedReplacement = await call('/admin/certificates/upload','admin',{...payload,fileData:'data:image/png;base64,%%%='});
        assert.equal(rejectedReplacement.status,400);
        assert.equal(await Certificate.countDocuments(),initialCount + 1);
        assert.equal((await Certificate.findOne({id:issued.id})).metadata.fileUrl,validData);
        const acceptedPdf = await call('/admin/certificates/upload','admin',{...payload,userId:'outsider',fileData:`data:application/pdf;base64,${Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n').toString('base64')}`});
        assert.equal(acceptedPdf.status,200);
        const jpegBytes = await readFile(new URL('../public/codesrijan-icon.jpg',import.meta.url));
        const acceptedJpeg = await call('/admin/certificates/upload','admin',{...payload,userId:'outsider',fileData:`data:image/jpeg;base64,${jpegBytes.toString('base64')}`});
        assert.equal(acceptedJpeg.status,200);
        const webpBytes = await readFile(new URL('../docs/qa/live-chrome-02/live_chrome_02_recording.webp',import.meta.url));
        const acceptedWebp = await call('/admin/certificates/upload','admin',{...payload,userId:'outsider',fileData:`data:image/webp;base64,${webpBytes.toString('base64')}`});
        assert.equal(acceptedWebp.status,200);

        assert.equal((await call('/admin/certificates','student')).status,403);
        assert.equal((await call('/admin/certificates','admin')).status,200);
        assert.equal((await call('/admin/certificates/issue','student',{hackathonId:'event',target:'team',teamId:'team-b'})).status,403);
        const beforeIssueCount = await Certificate.countDocuments();
        for (const templateUrl of ['javascript:alert(1)', 'http://example.invalid/template.png', '//example.invalid/template.png', 'https://user:password@example.invalid/template.png', `https://example.invalid/${'a'.repeat(2048)}`, 'data:image/svg+xml;base64,PHN2Zz4=']) {
            const rejected = await call('/admin/certificates/issue','admin',{hackathonId:'event',target:'team',teamId:'team-b',templateUrl});
            assert.equal(rejected.status,400,`template URL should be rejected: ${templateUrl.slice(0,40)}`);
            assert.equal(await Certificate.countDocuments(),beforeIssueCount);
            assert.equal((await Hackathon.findOne({id:'event'})).certificateTemplateUrl || '', '');
        }
        const anonymousBatch = await call('/admin/certificates/batch',undefined,{},'POST');
        assert.equal(anonymousBatch.status,401);
        assert.equal((await call('/admin/certificates/batch','student',{})).status,403);
        const batchBefore = await Certificate.countDocuments();
        const unsupportedBatch = await call('/admin/certificates/batch','admin',{hackathonId:'event'});
        assert.equal(unsupportedBatch.status,501);
        assert.equal(await Certificate.countDocuments(),batchBefore);
        assert.match(unsupportedBatch.data.message,/not implemented/i);
        const acceptedTemplateUrl = 'https://templates.example.invalid/certificate.png';
        const templateIssue = await call('/admin/certificates/issue','admin',{hackathonId:'event',target:'team',teamId:'team-b',templateUrl:acceptedTemplateUrl});
        assert.equal(templateIssue.status,200);
        assert.equal((await Hackathon.findOne({id:'event'})).certificateTemplateUrl,acceptedTemplateUrl);
        const legacyIssue = await call('/admin/certificates/issue','admin',{hackathonId:'event',target:'team',teamId:'team-b'});
        assert.equal(legacyIssue.status,200);
        assert.equal(legacyIssue.data.count,1);
        const legacyCert = await Certificate.findOne({id:legacyIssue.data.certificates[0].id}).lean();
        assert.equal(legacyCert.userId,'outsider');
        assert.equal(legacyCert.teamId,'team-b');
        assert.equal(legacyCert.hackathonId,'event');
        assert.equal((await call('/certificates/generate',undefined,{},'POST')).status,401);
        const generated = await call('/certificates/generate','outsider',{});
        assert.equal(generated.status,200);
        assert.equal(generated.data.userId,'outsider');
        assert.equal(generated.data.teamId,'team-b');
        assert.equal((await call('/certificates/my','student')).data.some(cert => cert.userId === 'outsider'),false);
        const ownerCertificates = (await call('/certificates/my','student')).data;
        assert.equal(ownerCertificates.some(cert => cert.userId === 'outsider'),false);
        const ownedUpload = ownerCertificates.find(cert => cert.id === issued.id);
        assert.equal(ownedUpload.userId,'student');
        assert.equal(ownedUpload.metadata.fileUrl,validData);
        assert.equal(Object.hasOwn(ownedUpload.metadata,'recipientEmail'),false);
        assert.equal(Object.hasOwn(ownedUpload.metadata,'notes'),false);
        assert.equal(Object.hasOwn(ownedUpload,'__v'),false);
        const outsiderCertificates = (await call('/certificates/my','outsider')).data;
        assert.equal(outsiderCertificates.some(cert => cert.userId === 'outsider'),true);
        assert.equal(outsiderCertificates.every(cert => cert.userId === 'outsider'),true);
    });
    await test('Workspace submission reaches assigned mentor and judge dashboards', async () => {
        const payload = { githubLink: 'https://github.com/example/project', demoLink: 'https://example.invalid/demo', description: 'Local authorization test.', technologies: ['TypeScript'], isTest: true, status: 'draft', submittedAt: '2099-01-01T00:00:00.000Z' };
        assert.equal((await call('/teams/team-submit/submit', 'outsider', payload)).status, 403);
        assert.equal((await call('/teams/team-submit/submit', 'removed', payload)).status, 403);

        const mentorAssignment = await call('/admin/mentor-assignments', 'admin', { mentorId: 'mentor', teamId: 'team-submit', hackathonId: 'submit-event' });
        assert.equal(mentorAssignment.status, 201);
        const judgeAssignment = await call('/admin/judge-assignments', 'admin', { judgeId: 'judge', projectId: 'project-submit', hackathonId: 'submit-event' });
        assert.equal(judgeAssignment.status, 201);

        const concurrent = await Promise.all([call('/teams/team-submit/submit', 'student', payload), call('/teams/team-submit/submit', 'student', payload)]);
        assert.equal(concurrent.every(row => [200, 409].includes(row.status)), true);
        assert.equal(concurrent.some(row => row.status === 200), true);
        assert.equal(await Submission.countDocuments({ teamId: 'team-submit' }), 1);
        assert.equal((await Team.findOne({ id: 'team-submit' })).isSubmitted, true);
        const initialSubmission = await Submission.findOne({ teamId: 'team-submit', hackathonId: 'submit-event' }).lean();
        assert.ok(initialSubmission.submittedAt instanceof Date);
        assert.notEqual(initialSubmission.submittedAt.toISOString(), payload.submittedAt, 'backend must own the submission timestamp');
        const authoritativeSubmittedAt = initialSubmission.submittedAt.getTime();
        assert.equal((await call('/teams/team-submit/submit', 'student', payload)).status, 200);

        const createdSubmission = await Submission.findOne({ teamId: 'team-submit', hackathonId: 'submit-event' }).lean();
        assert.equal(createdSubmission.submittedAt.getTime(), authoritativeSubmittedAt, 'editing a submitted project must preserve its original submission timestamp');
        assert.equal(createdSubmission.projectId, 'project-submit');
        assert.equal(createdSubmission.status, 'locked');
        assert.equal(createdSubmission.submittedBy, 'student');
        assert.equal(createdSubmission.isTest, false, 'student-supplied isTest must not mark a genuine submission as QA data');

        const mentorDashboard = await call('/mentor/dashboard', 'mentor');
        const assignedTeam = mentorDashboard.data.teams.find(team => team.id === 'team-submit');
        assert.equal(assignedTeam.submission.id, createdSubmission.id);
        assert.equal(assignedTeam.submission.projectTitle, 'Submission QA squad');
        assert.equal(assignedTeam.adminNote, undefined);

        const judgeDashboard = await call('/judge/dashboard', 'judge');
        const receivedSubmission = judgeDashboard.data.submissions.find(submission => submission.id === createdSubmission.id);
        assert.equal(receivedSubmission.projectTitle, 'Submission QA squad');
        assert.equal(receivedSubmission.hackathonId, 'submit-event');
        assert.equal(judgeDashboard.data.metrics.totalAssigned, 2);
        const judgeDetail = await call(`/judge/submissions/${createdSubmission.id}`, 'judge');
        assert.equal(judgeDetail.status, 200);
        assert.equal(judgeDetail.data.rubric.criteria[0].id, 'submit-event-innovation');

        assert.equal((await call(`/admin/mentor-assignments/${mentorAssignment.data.id}`, 'admin', undefined, 'DELETE')).status, 200);
        assert.equal((await call(`/admin/judge-assignments/${judgeAssignment.data.id}`, 'admin', undefined, 'DELETE')).status, 200);
    });
    await test('student workspace submissions cannot forge QA classification or submission time', async () => {
        const teamId = 'team-submission-marker-guard';
        await Team.create({ id: teamId, name: 'Submission marker guard fixture', hackathonId: 'submit-event', leaderId: 'student', memberIds: ['student'], status: 'active', isSubmitted: false });
        const forgedSubmittedAt = '2099-01-01T00:00:00.000Z';
        try {
            const response = await call('/submissions', 'student', {
                teamId,
                repositoryUrl: 'https://github.com/example/marker-guard',
                demoUrl: 'https://example.invalid/marker-guard',
                description: 'Isolated submission timestamp test',
                projectTitle: 'Marker guard project',
                isTest: true,
                submittedAt: forgedSubmittedAt,
                status: 'draft'
            });
            assert.equal(response.status, 200);
            assert.equal(response.data.isTest, false);
            assert.equal(response.data.status, 'submitted');
            assert.notEqual(new Date(response.data.submittedAt).toISOString(), forgedSubmittedAt);
            const originalTimestamp = new Date(response.data.submittedAt).getTime();
            const legacyUpdate = await call(`/teams/${teamId}/submit`, 'student', { description: 'Updated submission text', submittedAt: forgedSubmittedAt, isTest: true });
            assert.equal(legacyUpdate.status, 200);
            assert.equal(new Date(legacyUpdate.data.submission.submittedAt).getTime(), originalTimestamp);
            assert.equal(legacyUpdate.data.submission.isTest, false);
        } finally {
            await Submission.deleteMany({ teamId });
            await Team.deleteOne({ id: teamId });
        }
    });
    await test('unpublished problem details require a verified admin session', async () => {
        assert.equal((await call('/problems/public-problem')).status,200);
        assert.equal((await call('/problems/draft-problem')).status,404);
        assert.equal((await call('/problems/draft-problem','invalid-test-token')).status,404);
        for (const user of ['student','outsider','mentor','judge']) assert.equal((await call('/problems/draft-problem',user)).status,404);
        assert.equal((await call('/problems/draft-problem','admin')).status,200);
    });
    await test('draft hackathons and unrevealed problems require a live admin session', async () => {
        assert.equal((await call('/hackathons/draft-event')).status,403);
        assert.equal((await call('/hackathons/draft-event','invalid-test-token')).status,403);
        for (const user of ['student','mentor','judge']) assert.equal((await call('/hackathons/draft-event',user)).status,403);
        const draft = await call('/hackathons/draft-event','admin'); assert.equal(draft.status,200); assert.equal(draft.data.qrImageUrl,'https://example.invalid/private-qr.png');
        assert.equal((await call('/hackathons/event')).status,200);
        assert.deepEqual((await call('/hackathons/event/problems')).data,[]);
        assert.deepEqual((await call('/hackathons/event/problems','student')).data,[]);
        const adminProblems = await call('/hackathons/event/problems','admin'); assert.equal(adminProblems.status,200); assert.ok(adminProblems.data.some(p=>p.id==='draft-problem'));
        const adminSession = await Session.findOne({userId:'admin'}).lean();
        await Session.updateOne({_id:adminSession._id},{$set:{expiresAt:new Date(0)}});
        assert.deepEqual((await call('/hackathons/event/problems','admin')).data,[]);
        assert.equal((await call('/hackathons/draft-event','admin')).status,403);
        await Session.updateOne({_id:adminSession._id},{$set:{expiresAt:adminSession.expiresAt}});
        await Session.updateOne({_id:adminSession._id},{$set:{revokedAt:new Date()}});
        assert.deepEqual((await call('/hackathons/event/problems','admin')).data,[]);
        assert.equal((await call('/hackathons/draft-event','admin')).status,403);
        await Session.updateOne({_id:adminSession._id},{$set:{revokedAt:null}});
    });
    await test('anonymous search returns only public fields and published problems', async () => {
        const userSearch = await call('/search?q=student'); assert.equal(userSearch.status, 200);
        const publicStudent = userSearch.data.users.find(user => user.id === 'student'); assert.ok(publicStudent);
        for (const key of ['email','phone','mobile','fcmTokens','accountStatus','emailVerified','assignedHackathons','assignedTeams','teamId']) assert.equal(publicStudent[key], undefined, `public search exposed ${key}`);
        const problemSearch = await call('/search?q=searchable'); assert.equal(problemSearch.status, 200);
        assert.deepEqual(problemSearch.data.problems.map(problem => problem.id), ['search-public']);
        assert.equal(problemSearch.data.problems[0].pdfUrl, undefined);
        for(const path of ['/search?q=%5B%5B','/search?q=%2E%2A','/search?q=%24regex','/search?q=%E6%B5%8B%E8%AF%95','/search?q=student&q=outsider','/search?q%5B%24ne%5D=student',`/search?q=${'x'.repeat(5000)}`,'/search?q=%20%20']) assert.equal((await call(path)).status,200);
        const literalWildcard=await call('/search?q=%2E%2A'); assert.deepEqual(literalWildcard.data,{teams:[],users:[],problems:[]});
    });
    await test('student directory omits personal email and private account relationships while admins retain full listing', async () => {
        assert.equal((await call('/users')).status, 401);
        const studentRows = await call('/users', 'student');
        assert.equal(studentRows.status, 200);
        const otherStudent = studentRows.data.find(user => user.id === 'outsider');
        assert.ok(otherStudent);
        for (const key of ['email', 'phone', 'friends', 'teamLeaveCooldownUntil', 'fcmTokens', 'accountStatus', 'emailVerified', 'assignedHackathons', 'isTest']) {
            assert.equal(otherStudent[key], undefined, `student directory exposed private field ${key}`);
        }
        assert.equal(otherStudent.name, 'outsider');
        assert.equal(otherStudent.teamId, 'team-b');
        assert.equal(studentRows.headers.get('cache-control')?.includes('no-store'), true);
        const studentSearch = await call('/users/search?q=outsider', 'student');
        assert.equal(studentSearch.status, 200);
        assert.equal(studentSearch.data.find(user => user.id === 'outsider').email, undefined);
        assert.equal(studentSearch.headers.get('cache-control')?.includes('no-store'), true);
        const adminRows = await call('/users', 'admin');
        assert.equal(adminRows.status, 200);
        assert.equal(adminRows.data.find(user => user.id === 'outsider').email, 'outsider@example.invalid');
        assert.equal(adminRows.data.find(user => user.id === 'outsider').friends[0], 'student');
        assert.equal(adminRows.data.some(user => user.id === 'mentor'), true);
        const adminSearch = await call('/users/search?q=outsider@example.invalid', 'admin');
        assert.equal(adminSearch.status, 200);
        assert.equal(adminSearch.data[0].email, 'outsider@example.invalid');
        assert.equal((await call('/admin/users')).status, 401);
        assert.equal((await call('/admin/users', 'student')).status, 403);
        const adminAlias = await call('/admin/users', 'admin');
        assert.equal(adminAlias.status, 200);
        assert.equal(adminAlias.data.find(user => user.id === 'outsider').email, 'outsider@example.invalid');
        assert.equal(adminAlias.data.some(user => Object.hasOwn(user, 'passwordHash')), false);
        assert.equal(adminAlias.headers.get('cache-control')?.includes('no-store'), true);
    });
    await test('student dossier hides other users’ email while preserving self and admin access', async () => {
        assert.equal((await call('/users/outsider/profile')).status, 401);
        const otherProfile = await call('/users/outsider/profile', 'student');
        assert.equal(otherProfile.status, 200);
        assert.equal(otherProfile.data.email, undefined);
        assert.equal(otherProfile.data.contactEmail, undefined);
        assert.equal(JSON.stringify(otherProfile.data).includes('outsider@example.invalid'), false);
        assert.equal(JSON.stringify(otherProfile.data).includes('contactEmail'), false);
        const reciprocalProfile = await call('/users/student/profile', 'outsider');
        assert.equal(reciprocalProfile.status, 200);
        assert.equal(reciprocalProfile.data.email, undefined);
        assert.equal(reciprocalProfile.data.contactEmail, undefined);
        assert.equal(JSON.stringify(reciprocalProfile.data).includes('student@example.invalid'), false);
        const ownProfile = await call('/users/profile-user/profile', 'profile-user');
        assert.equal(ownProfile.status, 200);
        assert.equal(ownProfile.data.email, 'profile-user@example.invalid');
        const adminProfile = await call('/users/outsider/profile', 'admin');
        assert.equal(adminProfile.status, 200);
        assert.equal(adminProfile.data.email, 'outsider@example.invalid');
    });
    await test('mentor dashboard selects the latest assigned submission by submission time', async () => {
        await Team.create([
            { id: 'team-latest-submission', name: 'Latest submission fixture', hackathonId: 'event', leaderId: 'student', memberIds: ['student'], status: 'submitted' },
            { id: 'team-other-mentor-submission', name: 'Other mentor fixture', hackathonId: 'event', leaderId: 'outsider', memberIds: ['outsider'], status: 'submitted' }
        ]);
        await MentorAssignment.create([
            { id: 'ma-latest', mentorId: 'mentor', teamId: 'team-latest-submission', hackathonId: 'event', status: 'assigned' },
            { id: 'ma-other-latest', mentorId: 'other-mentor', teamId: 'team-other-mentor-submission', hackathonId: 'event', status: 'assigned' }
        ]);
        const olderSubmissionTime = new Date('2026-11-20T10:00:00.000Z');
        const newerSubmissionTime = new Date('2026-11-24T10:00:00.000Z');
        await Submission.create([
            { id: 'sub-latest-created-later', teamId: 'team-latest-submission', hackathonId: 'event', projectTitle: 'Older submitted project', submittedAt: olderSubmissionTime, createdAt: new Date('2026-11-25T10:00:00.000Z') },
            { id: 'sub-latest-submitted-later', teamId: 'team-latest-submission', hackathonId: 'event', projectTitle: 'Latest submitted project', submittedAt: newerSubmissionTime, createdAt: new Date('2026-11-21T10:00:00.000Z') },
            { id: 'sub-latest-draft', teamId: 'team-latest-submission', hackathonId: 'event', projectTitle: 'Later draft must not replace submitted work', status: 'draft', submittedAt: new Date('2026-11-27T10:00:00.000Z') },
            { id: 'sub-latest-withdrawn', teamId: 'team-latest-submission', hackathonId: 'event', projectTitle: 'Later withdrawn work must not replace submitted work', status: 'withdrawn', submittedAt: new Date('2026-11-28T10:00:00.000Z') },
            { id: 'sub-other-mentor-latest', teamId: 'team-other-mentor-submission', hackathonId: 'event', projectTitle: 'Other mentor project', submittedAt: new Date('2026-11-26T10:00:00.000Z'), createdAt: new Date('2026-11-22T10:00:00.000Z') }
        ]);
        try {
            const response = await call('/mentor/dashboard', 'mentor');
            assert.equal(response.status, 200);
            assert.deepEqual(response.data.teams.map(team => team.id).sort(), ['team-a', 'team-latest-submission'].sort());
            assert.equal(response.data.teams.find(team => team.id === 'team-latest-submission').submission.projectTitle, 'Latest submitted project');
            const otherMentorResponse = await call('/mentor/dashboard', 'other-mentor');
            assert.equal(otherMentorResponse.status, 200);
            assert.deepEqual(otherMentorResponse.data.teams.map(team => team.id), ['team-other-mentor-submission']);
            assert.equal(otherMentorResponse.data.teams[0].submission.projectTitle, 'Other mentor project');
        } finally {
            await Submission.deleteMany({ teamId: { $in: ['team-latest-submission', 'team-other-mentor-submission'] } });
            await MentorAssignment.deleteMany({ id: { $in: ['ma-latest', 'ma-other-latest'] } });
            await Team.deleteMany({ id: { $in: ['team-latest-submission', 'team-other-mentor-submission'] } });
        }
    });
    await test('mentor dashboard joins linked project and released problem to assigned submitted work', async () => {
        const teamId = 'mentor-receipt-integration-team';
        const eventId = 'mentor-receipt-integration-event';
        const problemId = 'mentor-receipt-integration-problem';
        const projectId = 'mentor-receipt-integration-project';
        const submissionId = 'mentor-receipt-integration-submission';
        const assignmentId = 'mentor-receipt-integration-assignment';
        try {
            await Hackathon.create({ id: eventId, name: 'Mentor receipt integration event', status: 'active', problemRevealMode: 'immediate' });
            await ProblemStatement.create({ id: problemId, hackathonId: eventId, title: 'Released integration problem', description: 'Problem details are available to assigned staff.', isPublished: true });
            await Team.create({ id: teamId, name: 'Mentor receipt integration squad', description: 'Squad context', hackathonId: eventId, problemStatementId: problemId, leaderId: 'student', memberIds: ['student'], status: 'submitted' });
            await Project.create({ id: projectId, teamId, hackathonId: eventId, problemStatementId: problemId, name: 'Receipt project', description: 'Linked project overview', shortDescription: 'Short project context', githubUrl: 'https://github.com/example/mentor-receipt', liveDemoUrl: 'https://example.invalid/mentor-receipt', progress: 73 });
            await Submission.create({ id: submissionId, projectId, teamId, hackathonId: eventId, status: 'submitted', projectTitle: 'Receipt project', submittedBy: 'student', description: '' });
            await MentorAssignment.create({ id: assignmentId, mentorId: 'mentor', teamId, hackathonId: eventId, status: 'assigned' });

            const response = await call('/mentor/dashboard', 'mentor');
            assert.equal(response.status, 200);
            const received = response.data.teams.find(team => team.id === teamId);
            assert.ok(received, 'the assigned team is present');
            assert.equal(received.project.id, projectId);
            assert.equal(received.project.description, 'Linked project overview');
            assert.equal(received.project.progress, 73);
            assert.equal(received.problem.title, 'Released integration problem');
            assert.equal(received.submission.id, submissionId);
            assert.equal(received.submission.status, 'submitted');
            assert.equal(received.submission.projectTitle, 'Receipt project');
        } finally {
            await MentorAssignment.deleteOne({ id: assignmentId });
            await Submission.deleteOne({ id: submissionId });
            await Project.deleteOne({ id: projectId });
            await Team.deleteOne({ id: teamId });
            await ProblemStatement.deleteOne({ id: problemId });
            await Hackathon.deleteOne({ id: eventId });
        }
    });
    await test('admin test submission persists its QA marker in MongoDB', async () => {
        const teamId = 'isolated-qa-submission-team';
        let submissionId;
        try {
            const created = await call('/admin/submissions/test-submission', 'admin', {
                teamId,
                teamName: 'Disposable isolated QA team',
                projectTitle: 'Disposable QA project',
                hackathonId: 'event'
            });
            assert.equal(created.status, 200);
            submissionId = created.data.submission.id;
            assert.equal(created.data.submission.isTest, true);
            assert.equal((await Submission.findOne({ id: submissionId }).lean()).isTest, true);
            assert.equal((await Team.findOne({ id: teamId }).lean()).isTest, true);
            const mentorAssignment = await call('/admin/mentor-assignments', 'admin', { mentorId: 'mentor', teamId, hackathonId: 'event' });
            const judgeAssignment = await call('/admin/judge-assignments', 'admin', { judgeId: 'judge', projectId: submissionId, hackathonId: 'event' });
            assert.equal(mentorAssignment.status, 201);
            assert.equal(judgeAssignment.status, 201);
            const mentorTeam = (await call('/mentor/dashboard', 'mentor')).data.teams.find(team => team.id === teamId);
            assert.equal(mentorTeam.submission.isTest, true);
            assert.equal((await call('/judge/dashboard', 'judge')).data.submissions.some(submission => submission.id === submissionId), true);
            await call(`/admin/mentor-assignments/${mentorAssignment.data.id}`, 'admin', undefined, 'DELETE');
            await call(`/admin/judge-assignments/${judgeAssignment.data.id}`, 'admin', undefined, 'DELETE');
        } finally {
            if (submissionId) await Submission.deleteOne({ id: submissionId });
            await Team.deleteOne({ id: teamId });
        }
        const realTeamAttempt = await call('/admin/submissions/test-submission', 'admin', { teamId: 'team-submit' });
        assert.equal(realTeamAttempt.status, 409, 'QA harness must refuse to attach test data to a genuine team');
        assert.equal(await Submission.countDocuments({ teamId: 'team-submit' }), 1);
    });
    await test('public and admin aggregates exclude QA event ancestry even with ordinary IDs', async () => {
        const serverSource = await readFile(new URL('./server.js', import.meta.url), 'utf8');
        assert.equal((serverSource.match(/app\.get\('\/api\/admin\/analytics'/g) || []).length, 1, 'only one Admin Analytics route should be registered');
        const before = (await call('/public/stats')).data;
        const adminBefore = (await call('/admin/analytics', 'admin')).data;
        try {
            await User.create({ id: 'qa-stats-user', email: 'qa-stats@example.invalid', role: 'student', name: 'QA stats account', college: 'QA-only college', isTest: true });
            await Registration.create({ id: 'qa-stats-user-real-event-registration', userId: 'qa-stats-user', teamId: 'team-a', hackathonId: 'event', isTest: false });
            await Hackathon.create({ id: 'qa-stats-event', name: 'QA stats event', status: 'active', isTest: true });
            await Team.create({ id: 'qa-stats-team', name: 'QA stats team', hackathonId: 'qa-stats-event', leaderId: 'qa-stats-user', memberIds: ['qa-stats-user'], isTest: true });
            await Project.create({ id: 'qa-stats-project', teamId: 'qa-stats-team', hackathonId: 'qa-stats-event', name: 'QA stats project' });
            await Registration.create({ id: 'qa-stats-registration', userId: 'qa-stats-user', teamId: 'qa-stats-team', hackathonId: 'qa-stats-event', isTest: false });
            const objectIdEvent = await Hackathon.create({ id: 'ordinary-event-id-qa', name: 'Marked QA event with ordinary identifier', status: 'active', isTest: true });
            await Team.create({ id: 'ordinary-team-id-qa', name: 'Unmarked child of marked event', hackathonId: 'ordinary-event-id-qa', leaderId: 'student', memberIds: ['student'], isTest: false });
            await Project.create({ id: 'ordinary-team-project-qa', teamId: 'ordinary-team-id-qa', hackathonId: 'ordinary-event-id-qa', name: 'QA ancestry project' });
            await Project.create({ id: 'event-only-project-qa', teamId: 'unrelated-ordinary-team', hackathonId: 'ordinary-event-id-qa', name: 'QA event-only project' });
            await Team.create([
                { id: 'locked-only-team-qa', name: 'QA event in lock reference only', leaderId: 'student', memberIds: ['student'], lockedForHackathonId: 'ordinary-event-id-qa', isTest: false },
                { id: 'conflicting-event-team-qa', name: 'QA and production event references', leaderId: 'student', memberIds: ['student'], hackathonId: 'event', lockedForHackathonId: 'ordinary-event-id-qa', isTest: false }
            ]);
            await Project.create([
                { id: 'locked-only-project-qa', teamId: 'locked-only-team-qa', hackathonId: 'ordinary-event-id-qa', name: 'QA locked reference project' },
                { id: 'conflicting-event-project-qa', teamId: 'conflicting-event-team-qa', hackathonId: 'event', name: 'Conflicting reference project' }
            ]);
            await Team.collection.insertOne({ id: 'objectid-reference-team-qa', name: 'Raw ObjectId QA event reference', hackathonId: objectIdEvent._id, isTest: false });
            await Project.collection.insertOne({ id: 'objectid-reference-project-qa', teamId: 'unrelated-ordinary-team', hackathonId: objectIdEvent._id, name: 'Raw ObjectId QA project reference' });
            await Registration.collection.insertOne({ id: 'objectid-reference-registration-qa', userId: 'student', teamId: 'team-a', hackathonId: objectIdEvent._id, isTest: false });
            await Submission.collection.insertOne({ id: 'objectid-reference-submission-qa', teamId: 'unrelated-ordinary-team', hackathonId: objectIdEvent._id, isTest: false, projectTitle: 'Raw ObjectId QA submission reference' });
            await Team.create([
                { id: 'qa-null-event-team', name: 'QA marker with null event reference', isTest: true, hackathonId: null },
                { id: 'qa-malformed-event-team', name: 'QA marker with malformed event reference', isTest: true, hackathonId: 'malformed-ref' }
            ]);
            await Project.create([
                { id: 'qa-null-event-project', teamId: 'qa-null-event-team', name: 'QA null reference project' },
                { id: 'qa-malformed-event-project', teamId: 'qa-malformed-event-team', hackathonId: 'malformed-ref', name: 'QA malformed reference project' }
            ]);
            await Submission.create({ id: 'ordinary-team-submission-qa', teamId: 'ordinary-team-id-qa', hackathonId: 'ordinary-event-id-qa', projectTitle: 'QA ancestry submission', isTest: false });
            const after = (await call('/public/stats')).data;
            for (const key of ['hackersCount', 'projectsCount', 'registrationsCount', 'collegesCount']) assert.equal(after[key], before[key], `QA data changed public ${key}`);
            const leaderboard = await call('/leaderboard?includeAll=true');
            assert.equal(leaderboard.data.some(team => team.id === 'team-a'), true, 'ordinary production Team references remain visible');
            assert.equal(leaderboard.data.some(team => team.id === 'qa-stats-team'), false);
            assert.equal(leaderboard.data.some(team => team.id === 'ordinary-team-id-qa'), false);
            assert.equal(leaderboard.data.some(team => ['locked-only-team-qa', 'conflicting-event-team-qa'].includes(team.id)), false);
            const adminAfter = (await call('/admin/analytics', 'admin')).data;
            for (const key of ['userCount', 'teamCount', 'hackathonCount']) assert.equal(adminAfter.stats[key], adminBefore.stats[key], `QA data changed Admin production ${key}`);
            assert.equal(adminAfter.stream.users.some(user => user.id === 'qa-stats-user'), false);
            assert.equal(adminAfter.stream.teams.some(team => team.id === 'ordinary-team-id-qa'), false);
            assert.equal(adminAfter.stream.teams.some(team => ['locked-only-team-qa', 'conflicting-event-team-qa'].includes(team.id)), false);
            assert.equal(adminAfter.stream.teams.some(team => team.id === 'objectid-reference-team-qa'), false);
            assert.equal(adminAfter.stream.submissions.some(submission => submission.id === 'objectid-reference-submission-qa'), false);
        } finally {
            await Registration.deleteOne({ id: 'qa-stats-user-real-event-registration' });
            await Registration.deleteOne({ id: 'qa-stats-registration' });
            await Project.deleteOne({ id: 'qa-stats-project' });
            await Team.deleteOne({ id: 'qa-stats-team' });
            await Hackathon.deleteOne({ id: 'qa-stats-event' });
            await Submission.deleteOne({ id: 'ordinary-team-submission-qa' });
            await Project.deleteOne({ id: 'ordinary-team-project-qa' });
            await Project.deleteOne({ id: 'event-only-project-qa' });
            await Project.deleteMany({ id: { $in: ['locked-only-project-qa', 'conflicting-event-project-qa'] } });
            await Team.deleteMany({ id: { $in: ['locked-only-team-qa', 'conflicting-event-team-qa'] } });
            await Team.collection.deleteOne({ id: 'objectid-reference-team-qa' });
            await Project.collection.deleteOne({ id: 'objectid-reference-project-qa' });
            await Registration.collection.deleteOne({ id: 'objectid-reference-registration-qa' });
            await Submission.collection.deleteOne({ id: 'objectid-reference-submission-qa' });
            await Team.deleteMany({ id: { $in: ['qa-null-event-team', 'qa-malformed-event-team'] } });
            await Project.deleteMany({ id: { $in: ['qa-null-event-project', 'qa-malformed-event-project'] } });
            await Team.deleteOne({ id: 'ordinary-team-id-qa' });
            await Hackathon.deleteOne({ id: 'ordinary-event-id-qa' });
            await User.deleteOne({ id: 'qa-stats-user' });
        }
    });
    await test('ordinary users cannot provision QA markers through event or team creation', async () => {
        const markerUserId = 'qa-marker-creator';
        let createdHackathonId;
        let createdTeamId;
        await User.create({ id: markerUserId, email: 'qa-marker-creator@example.invalid', role: 'student', name: 'Marker creator', emailVerified: true, accountStatus: 'active' });
        const token = crypto.randomBytes(32).toString('hex');
        tokens[markerUserId] = token;
        await Session.create({ userId: markerUserId, sessionTokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 600000) });
        try {
            const event = await call('/hackathons', markerUserId, {
                id: 'qa-forged-event', name: 'QA marker forgery attempt', registrationStart: new Date().toISOString(),
                registrationEnd: new Date(Date.now() + 86400000).toISOString(), isTest: true
            });
            assert.equal(event.status, 200);
            createdHackathonId = event.data.id;
            assert.notEqual(createdHackathonId, 'qa-forged-event');
            assert.equal(event.data.isTest, false);

            const team = await call('/teams', markerUserId, { name: 'Forged test team', isTest: true });
            assert.equal(team.status, 200);
            createdTeamId = team.data.id;
            assert.equal(team.data.isTest, false);
        } finally {
            if (createdTeamId) await Team.deleteOne({ id: createdTeamId });
            if (createdHackathonId) await Hackathon.deleteOne({ id: createdHackathonId });
            await User.deleteOne({ id: markerUserId });
            await Session.deleteMany({ userId: markerUserId });
            delete tokens[markerUserId];
        }
    });
    await test('squad join accepts displayed team ID/code aliases and reports missing or invalid codes', async () => {
        const missing = await call('/teams/join', 'joiner-teamcode', {});
        assert.equal(missing.status, 400);
        assert.match(missing.data.message, /enter a squad invite code or team ID/i);
        const invalid = await call('/teams/join', 'joiner-teamcode', { teamCode: 'no-such-team' });
        assert.equal(invalid.status, 404);
        assert.match(invalid.data.message, /invalid squad code/i);

        const byTeamCode = await call('/teams/join', 'joiner-teamcode', { teamCode: 'team-join-teamcode' });
        assert.equal(byTeamCode.status, 200);
        assert.equal(byTeamCode.data.id, 'team-join-teamcode');
        const byCode = await call('/teams/join', 'joiner-code', { code: 'team-join-code' });
        assert.equal(byCode.status, 200);
        assert.equal(byCode.data.id, 'team-join-code');
        const byTeamId = await call('/teams/join', 'joiner-legacy', { teamId: 'team-join-legacy' });
        assert.equal(byTeamId.status, 200);
        assert.equal(byTeamId.data.id, 'team-join-legacy');
        assert.ok((await Team.findOne({ id: 'team-join-teamcode' })).memberIds.includes('joiner-teamcode'));
        assert.ok((await Team.findOne({ id: 'team-join-code' })).memberIds.includes('joiner-code'));
        assert.ok((await Team.findOne({ id: 'team-join-legacy' })).memberIds.includes('joiner-legacy'));
    });
    await test('event-associated forming squads allow membership actions until a real roster lock exists', async () => {
        const fixtureUsers = [
            'qa-bug10-request-leader', 'qa-bug10-requester',
            'qa-bug10-invite-leader', 'qa-bug10-invitee',
            'qa-bug10-dissolve-leader', 'qa-bug10-lock-leader', 'qa-bug10-lock-joiner',
            'qa-bug10-request-lock-joiner', 'qa-bug10-invite-lock-joiner',
            'qa-bug10-active-applicant'
        ];
        const fixtureTeams = [
            'qa-bug10-request-team', 'qa-bug10-invite-team', 'qa-bug10-dissolve-team',
            'qa-bug10-explicit-lock-team', 'qa-bug10-registration-team', 'qa-bug10-applicant-target'
        ];
        const statuses = ['registered', 'confirmed', 'active', 'payment_under_review', 'verified', 'awaiting_payment_proof'];
        const allFixtureUserIds = [...fixtureUsers, ...statuses.map((_, index) => `qa-bug10-joiner-${index}`)];
        try {
            for (const id of fixtureUsers) await createStudentFixture(id);
            await Team.create([
                { id: fixtureTeams[0], name: 'Event-linked forming request team', hackathonId: 'event', leaderId: fixtureUsers[0], memberIds: [fixtureUsers[0]], status: 'forming' },
                { id: fixtureTeams[1], name: 'Event-linked forming invite team', hackathonId: 'event', leaderId: fixtureUsers[2], memberIds: [fixtureUsers[2]], status: 'forming' },
                { id: fixtureTeams[2], name: 'Event-linked forming dissolve team', hackathonId: 'event', leaderId: fixtureUsers[4], memberIds: [fixtureUsers[4]], status: 'forming' },
                { id: fixtureTeams[3], name: 'Explicitly locked team', hackathonId: 'event', leaderId: fixtureUsers[5], memberIds: [fixtureUsers[5]], isLocked: true, status: 'forming' },
                { id: fixtureTeams[4], name: 'Registration-locked team', hackathonId: 'event', leaderId: fixtureUsers[5], memberIds: [fixtureUsers[5]], status: 'forming' },
                { id: fixtureTeams[5], name: 'Applicant registration target', hackathonId: 'event', leaderId: fixtureUsers[5], memberIds: [fixtureUsers[5]], status: 'forming' }
            ]);

            const joinRequest = await call(`/teams/${fixtureTeams[0]}/request`, fixtureUsers[1], {});
            assert.equal(joinRequest.status, 200, joinRequest.data?.message);
            const acceptedRequest = await call(`/teams/requests/${joinRequest.data.id}/accept`, fixtureUsers[0], {});
            assert.equal(acceptedRequest.status, 200, acceptedRequest.data?.message);
            assert.ok((await Team.findOne({ id: fixtureTeams[0] })).memberIds.includes(fixtureUsers[1]));

            const invite = await call(`/teams/${fixtureTeams[1]}/invite`, fixtureUsers[2], { receiverId: fixtureUsers[3] });
            assert.equal(invite.status, 200, invite.data?.message);
            const acceptedInvite = await call(`/teams/accept-invite/${invite.data.id}`, fixtureUsers[3], {});
            assert.equal(acceptedInvite.status, 200, acceptedInvite.data?.message);
            assert.ok((await Team.findOne({ id: fixtureTeams[1] })).memberIds.includes(fixtureUsers[3]));

            const dissolved = await call(`/teams/${fixtureTeams[2]}`, fixtureUsers[4], undefined, 'DELETE');
            assert.equal(dissolved.status, 200, dissolved.data?.message);
            assert.equal(await Team.exists({ id: fixtureTeams[2] }), null);

            const explicitLockJoin = await call('/teams/join', fixtureUsers[6], { teamCode: fixtureTeams[3] });
            assert.equal(explicitLockJoin.status, 403);
            const explicitLockRequest = await call(`/teams/${fixtureTeams[3]}/request`, fixtureUsers[6], {});
            assert.equal(explicitLockRequest.status, 403);
            const explicitLockInvite = await call(`/teams/${fixtureTeams[3]}/invite`, fixtureUsers[5], { receiverId: fixtureUsers[6] });
            assert.equal(explicitLockInvite.status, 403);
            const explicitLockDissolve = await call(`/teams/${fixtureTeams[3]}`, fixtureUsers[5], undefined, 'DELETE');
            assert.equal(explicitLockDissolve.status, 403);

            const lockedRequest = await TeamJoinRequest.create({ id: 'qa-bug10-locked-request', teamId: fixtureTeams[3], userId: fixtureUsers[7], status: 'pending' });
            const lockedApproval = await call(`/teams/requests/${lockedRequest.id}/accept`, fixtureUsers[5], {});
            assert.equal(lockedApproval.status, 403);
            const lockedInvite = await TeamInvitation.create({ id: 'qa-bug10-locked-invite', teamId: fixtureTeams[3], senderId: fixtureUsers[5], receiverId: fixtureUsers[8], status: 'pending' });
            const lockedInviteAccept = await call(`/teams/accept-invite/${lockedInvite.id}`, fixtureUsers[8], {});
            assert.equal(lockedInviteAccept.status, 403);

            for (let index = 0; index < statuses.length; index += 1) {
                const status = statuses[index];
                const teamId = `qa-bug10-registration-${index}`;
                const joinerId = `qa-bug10-joiner-${index}`;
                await createStudentFixture(joinerId);
                await Team.create({ id: teamId, name: `Registration-locked ${status}`, hackathonId: 'event', leaderId: fixtureUsers[5], memberIds: [fixtureUsers[5]], status: 'forming' });
                await Registration.collection.insertOne({
                    id: `qa-bug10-registration-record-${index}`,
                    hackathonId: 'event',
                    userId: `qa-bug10-enrolled-user-${index}`,
                    teamId,
                    status,
                    createdAt: new Date(),
                    updatedAt: new Date()
                });
                const join = await call('/teams/join', joinerId, { teamCode: teamId });
                assert.equal(join.status, 403, `${status} registration must lock direct joining`);
                const dissolve = await call(`/teams/${teamId}`, fixtureUsers[5], undefined, 'DELETE');
                assert.equal(dissolve.status, 403, `${status} registration must lock dissolution`);

                if (status === 'registered') {
                    const requestBlocked = await call(`/teams/${teamId}/request`, fixtureUsers[7], {});
                    assert.equal(requestBlocked.status, 403, 'active registration must block join-request creation');
                    const inviteBlocked = await call(`/teams/${teamId}/invite`, fixtureUsers[5], { receiverId: fixtureUsers[8] });
                    assert.equal(inviteBlocked.status, 403, 'active registration must block invitation issuance');

                    const pendingRequest = await TeamJoinRequest.create({ id: 'qa-bug10-registration-request', teamId, userId: fixtureUsers[7], status: 'pending' });
                    const approvalBlocked = await call(`/teams/requests/${pendingRequest.id}/accept`, fixtureUsers[5], {});
                    assert.equal(approvalBlocked.status, 403, 'active registration must block join-request approval');
                    const pendingInvite = await TeamInvitation.create({ id: 'qa-bug10-registration-invite', teamId, senderId: fixtureUsers[5], receiverId: fixtureUsers[8], status: 'pending' });
                    const inviteAcceptanceBlocked = await call(`/teams/accept-invite/${pendingInvite.id}`, fixtureUsers[8], {});
                    assert.equal(inviteAcceptanceBlocked.status, 403, 'active registration must block invitation acceptance');
                }
            }

            const registeredApplicantId = fixtureUsers[9];
            await Registration.collection.insertOne({ id: 'qa-bug10-applicant-registration', hackathonId: 'event', userId: registeredApplicantId, status: 'registered', createdAt: new Date(), updatedAt: new Date() });
            const applicantJoin = await call('/teams/join', registeredApplicantId, { teamCode: fixtureTeams[5] });
            assert.equal(applicantJoin.status, 403, 'an applicant with their own active registration cannot join a forming squad');
        } finally {
            await TeamJoinRequest.deleteMany({ teamId: { $in: fixtureTeams } });
            await TeamJoinRequest.deleteMany({ id: { $regex: /^qa-bug10-/ } });
            await TeamJoinRequest.deleteMany({ teamId: { $regex: /^qa-bug10-registration-/ } });
            await TeamInvitation.deleteMany({ teamId: { $in: fixtureTeams } });
            await TeamInvitation.deleteMany({ id: { $regex: /^qa-bug10-/ } });
            await TeamInvitation.deleteMany({ teamId: { $regex: /^qa-bug10-registration-/ } });
            await Registration.collection.deleteMany({ id: { $regex: /^qa-bug10-/ } });
            await Team.deleteMany({ $or: [{ id: { $in: fixtureTeams } }, { id: { $regex: /^qa-bug10-registration-/ } }] });
            await Notification.deleteMany({ userId: { $in: allFixtureUserIds } });
            await User.deleteMany({ id: { $regex: /^qa-bug10-/ } });
            await Session.deleteMany({ userId: { $regex: /^qa-bug10-/ } });
            for (const id of fixtureUsers) delete tokens[id];
            for (let index = 0; index < statuses.length; index += 1) delete tokens[`qa-bug10-joiner-${index}`];
        }
    });
    await test('team registration and a concurrent squad join cannot persist mismatched rosters', async () => {
        const fixtureIds = [];
        try {
            for (let index = 0; index < 3; index += 1) {
                const eventId = `qa-team-reg-race-event-${index}`;
                const teamId = `qa-team-reg-race-team-${index}`;
                const leaderId = `qa-team-reg-race-leader-${index}`;
                const teammateId = `qa-team-reg-race-teammate-${index}`;
                const joinerId = `qa-team-reg-race-joiner-${index}`;
                fixtureIds.push(eventId, teamId, leaderId, teammateId, joinerId);
                await createStudentFixture(leaderId);
                await createStudentFixture(teammateId);
                await createStudentFixture(joinerId);
                await User.updateOne({ id: leaderId }, { $set: { teamId } });
                await User.updateOne({ id: teammateId }, { $set: { teamId } });
                await Hackathon.create({
                    id: eventId,
                    name: 'Disposable registration race fixture',
                    status: 'registration_open',
                    registrationStart: new Date(Date.now() - 60000),
                    registrationEnd: new Date(Date.now() + 86400000),
                    startDate: new Date(Date.now() + 86400000),
                    teamSizeMin: 1,
                    teamSizeMax: 4,
                    entryType: 'free',
                    participationType: 'team'
                });
                await Team.create({ id: teamId, name: 'Race fixture', hackathonId: eventId, leaderId, memberIds: [leaderId, teammateId], status: 'forming' });
                const placeholderId = `qa-team-reg-race-placeholder-${index}`;
                await Registration.create({ id: placeholderId, hackathonId: eventId, userId: teammateId, type: 'solo', status: 'awaiting_payment_proof', paymentStatus: 'pending_proof' });

                const [registrationResponse, joinResponse] = await Promise.all([
                    call(`/hackathons/${eventId}/register`, leaderId, { type: 'team', teamId }),
                    call('/teams/join', joinerId, { teamCode: teamId })
                ]);
                const [team, registration] = await Promise.all([
                    Team.findOne({ id: teamId }).lean(),
                    Registration.findOne({ hackathonId: eventId, teamId }).lean()
                ]);

                if (registrationResponse.status === 200) {
                    assert.ok(team.isLocked, 'successful registration must leave the squad locked');
                    assert.notEqual(joinResponse.status, 200, 'a join must not commit after registration locks the squad');
                    assert.equal(await Registration.exists({ id: placeholderId }), null, 'successful registration should clear its unsubmitted solo placeholder');
                    assert.deepEqual(
                        [...new Set(team.memberIds)].sort(),
                        registration.rosterMembers.map(member => member.userId).sort(),
                        'the saved registration roster must equal the final squad roster'
                    );
                } else {
                    assert.equal(registrationResponse.status, 409, `unexpected registration status ${registrationResponse.status}`);
                    assert.equal(registration, null, 'a roster conflict must not leave a partial registration');
                    assert.ok(await Registration.exists({ id: placeholderId }), 'a rejected registration must preserve the existing placeholder');
                    assert.equal(joinResponse.status, 200, 'the join that won the roster race should remain committed');
                    assert.equal(team.isLocked, false, 'a rejected registration must not leave a stale roster lock');
                    assert.deepEqual([...new Set(team.memberIds)].sort(), [leaderId, teammateId, joinerId].sort());
                }
            }
        } finally {
            await Registration.deleteMany({ hackathonId: { $in: fixtureIds.filter(id => id.includes('-event-')) } });
            await Hackathon.deleteMany({ id: { $in: fixtureIds.filter(id => id.includes('-event-')) } });
            await Team.deleteMany({ id: { $in: fixtureIds.filter(id => id.includes('-team-')) } });
            await User.deleteMany({ id: { $in: fixtureIds.filter(id => id.includes('-leader-') || id.includes('-teammate-') || id.includes('-joiner-')) } });
            await Session.deleteMany({ userId: { $in: fixtureIds.filter(id => id.includes('-leader-') || id.includes('-teammate-') || id.includes('-joiner-')) } });
            for (const id of fixtureIds) delete tokens[id];
        }
    });
    await test('team registration and payment-proof submission cannot both consume a solo placeholder', async () => {
        const eventId = 'qa-team-proof-race-event';
        const teamId = 'qa-team-proof-race-team';
        const leaderId = 'qa-team-proof-race-leader';
        const placeholderId = 'qa-team-proof-race-placeholder';
        await createStudentFixture(leaderId);
        await User.updateOne({ id: leaderId }, { $set: { teamId } });
        try {
            await Hackathon.create({
                id: eventId,
                name: 'Disposable payment-proof race fixture',
                status: 'registration_open',
                registrationStart: new Date(Date.now() - 60000),
                registrationEnd: new Date(Date.now() + 86400000),
                startDate: new Date(Date.now() + 86400000),
                entryType: 'paid',
                fee: 100,
                participationType: 'team'
            });
            await Team.create({ id: teamId, name: 'Proof race fixture', hackathonId: eventId, leaderId, memberIds: [leaderId], status: 'forming' });
            const placeholder = await Registration.create({
                id: placeholderId,
                hackathonId: eventId,
                userId: leaderId,
                teamId,
                type: 'solo',
                entryType: 'paid',
                feeAmount: 100,
                status: 'awaiting_payment_proof',
                paymentStatus: 'pending_proof'
            });

            const [registrationResult, proofResult] = await Promise.allSettled([
                mongoose.connection.transaction(async (session) => {
                    const activeProof = await Registration.exists({
                        hackathonId: eventId,
                        userId: { $in: [leaderId] },
                        type: 'solo',
                        $or: [
                            { paymentStatus: { $in: ['verified', 'payment_under_review'] } },
                            { transactionReference: { $exists: true, $nin: [null, ''] } },
                            { paymentProofUrl: { $exists: true, $nin: [null, ''] } }
                        ]
                    }).session(session);
                    if (activeProof) throw new Error('Payment proof became active.');
                    const locked = await Team.findOneAndUpdate({
                        id: teamId,
                        leaderId,
                        isLocked: { $ne: true },
                        memberIds: { $all: [leaderId], $size: 1 }
                    }, { $set: { isLocked: true, lockedForHackathonId: eventId, hackathonId: eventId } }, { session, returnDocument: 'after' });
                    assert.ok(locked);
                    await Registration.deleteMany({
                        _id: placeholder._id,
                        type: 'solo',
                        paymentStatus: { $in: ['pending_proof', 'not_required'] },
                        $and: [
                            { $or: [{ transactionReference: { $exists: false } }, { transactionReference: null }, { transactionReference: '' }] },
                            { $or: [{ paymentProofUrl: { $exists: false } }, { paymentProofUrl: null }, { paymentProofUrl: '' }] }
                        ]
                    }, { session });
                    await Registration.create([{
                        id: 'qa-team-proof-race-team-registration',
                        hackathonId: eventId,
                        userId: leaderId,
                        teamId,
                        type: 'team',
                        entryType: 'paid',
                        feeAmount: 100,
                        status: 'awaiting_payment_proof',
                        paymentStatus: 'pending_proof',
                        rosterMembers: [{ userId: leaderId, role: 'leader' }]
                    }], { session });
                }),
                Registration.findOneAndUpdate({
                    _id: placeholder._id,
                    entryType: 'paid',
                    paymentStatus: { $in: ['pending_proof', 'rejected'] }
                }, { $set: {
                    transactionReference: 'QA-RACE-UTR-0001',
                    paymentProofUrl: '/api/student/registrations/qa/receipt/file',
                    paymentStatus: 'payment_under_review',
                    status: 'payment_under_review'
                } }, { returnDocument: 'after' })
            ]);

            const [team, teamRegistration, persistedPlaceholder] = await Promise.all([
                Team.findOne({ id: teamId }).lean(),
                Registration.findOne({ id: 'qa-team-proof-race-team-registration' }).lean(),
                Registration.findById(placeholder._id).lean()
            ]);
            const proofWon = proofResult.status === 'fulfilled' && proofResult.value !== null;
            if (proofWon) {
                assert.equal(registrationResult.status, 'rejected', 'team registration must abort if proof submission commits');
                assert.equal(team.isLocked, false, 'a failed team registration must not leave a stale lock');
                assert.equal(teamRegistration, null, 'a failed team registration must not persist a partial registration');
                assert.equal(persistedPlaceholder.paymentStatus, 'payment_under_review');
            } else {
                assert.equal(registrationResult.status, 'fulfilled', 'team registration should consume an unchanged placeholder');
                assert.ok(team.isLocked);
                assert.ok(teamRegistration);
                assert.equal(persistedPlaceholder, null, 'the proof route must not update a placeholder removed by registration');
            }
        } finally {
            await Registration.deleteMany({ hackathonId: eventId });
            await Team.deleteMany({ id: teamId });
            await Hackathon.deleteMany({ id: eventId });
            await User.deleteMany({ id: leaderId });
            await Session.deleteMany({ userId: leaderId });
            delete tokens[leaderId];
        }
    });
    await test('invitation details are pending-recipient-only and return safe display fields', async () => {
        assert.equal((await call('/teams/invitations/invite-for-joiner')).status, 401);
        assert.equal((await call('/teams/invitations/invite-for-joiner', 'mentor')).status, 403);
        const detail = await call('/teams/invitations/invite-for-joiner', 'joiner-teamcode');
        assert.equal(detail.status, 200);
        assert.deepEqual(detail.data, {
            invitation: { id: 'invite-for-joiner', status: 'pending', createdAt: (await TeamInvitation.findOne({ id: 'invite-for-joiner' })).createdAt.toISOString() },
            team: { id: 'team-a', name: 'Assigned squad' },
            sender: { id: 'student', name: 'student', profilePicture: null }
        });
        assert.equal(detail.headers.get('cache-control')?.includes('no-store'), true);
        for (const otherUser of ['student', 'outsider', 'joiner-code']) {
            assert.equal((await call('/teams/invitations/invite-for-joiner', otherUser)).status, 404);
        }
        assert.equal((await call('/teams/invitations/no-such-invite', 'joiner-teamcode')).status, 404);
        assert.equal((await call('/teams/invitations/invite-expired', 'joiner-code')).status, 404);
        assert.equal((await call('/teams/invitations/invite-for-outsider', 'outsider')).status, 200);
    });
    await test('public announcements exclude inactive, targeted and future records', async () => {
        const r = await call('/announcements'); assert.equal(r.status, 200);
        assert.deepEqual(r.data.map(row => row.id).sort(), ['announcement-active','announcement-legacy-public'].sort());
        assert.equal(r.data.some(row=>row.id==='announcement-legacy-unknown-audience'),false);
        assert.equal((await call('/admin/announcements','student')).status, 403);
        const adminRows=(await call('/admin/announcements','admin')).data;
        assert.ok(adminRows.some(row => row.id === 'announcement-inactive'));
        const legacyUnknownAudience=adminRows.find(row=>row.id==='announcement-legacy-unknown-audience');
        assert.ok(legacyUnknownAudience,'admins can still find legacy announcements hidden from public display');
        assert.equal(legacyUnknownAudience.targetAudience,undefined,'missing audience remains visibly unset for administrative cleanup');
    });
    await test('mentor dashboard restricts squads and redacts sensitive roster fields', async () => {
        await ProjectTask.create([
            { id: 'task-current-event', teamId: 'team-a', hackathonId: 'event', title: 'Current event task', description: 'Assigned work', createdBy: 'student' },
            { id: 'task-other-event', teamId: 'team-a', hackathonId: 'former-event', title: 'Former event task', description: 'Out-of-scope work', createdBy: 'student' },
            { id: 'task-legacy-unscoped', teamId: 'team-a', title: 'Legacy unscoped task', description: 'Cannot prove event ownership', createdBy: 'student' }
        ]);
        const createdTask = await call('/teams/team-a/tasks','student',{title:'Created task',teamId:'team-b',hackathonId:'former-event'});
        assert.equal(createdTask.status,200);
        assert.equal(createdTask.data.teamId,'team-a');
        assert.equal(createdTask.data.hackathonId,'event');
        await ProjectTask.create({ id: 'task-other-team', teamId: 'team-b', hackathonId: 'event', title: 'Other team task', createdBy: 'student' });
        assert.equal((await call('/teams/team-a/tasks/task-other-team','student',undefined,'DELETE')).status,404);
        assert.ok(await ProjectTask.exists({ id: 'task-other-team', teamId: 'team-b' }));
        const r=await call('/mentor/dashboard','mentor'); assert.equal(r.status,200); assert.deepEqual(r.data.teams.map(t=>t.id),['team-a']); assert.equal(r.data.teams[0].adminNote,undefined); assert.equal(r.data.teams[0].members[0].email,undefined); assert.equal(r.data.metrics.assignedSquads,1);
        assert.deepEqual(r.data.teams[0].tasks.map(task => task.id).sort(), ['task-current-event',createdTask.data.id].sort());
        assert.equal(JSON.stringify(r.data).includes('Out-of-scope work'),false);
        assert.equal(JSON.stringify(r.data).includes('Cannot prove event ownership'),false);
        assert.deepEqual((await call('/mentor/dashboard','other-mentor')).data.teams,[]);
    });
    await test('guidance validates membership and input while rejecting mass assignment', async () => {
        assert.equal((await call('/mentor/requests','student',{topic:{$ne:null},description:'help'})).status,400);
        const r=await call('/mentor/requests','student',{topic:'Build help',description:'Please inspect the deployment.',teamId:'team-b',mentorId:'other-mentor',status:'resolved',priority:'high'});assert.equal(r.status,201);requestId=r.data.id;assert.equal(r.data.teamId,'team-a');assert.equal(r.data.status,'pending');assert.equal(r.data.mentorId,undefined);
        assert.equal(await Notification.countDocuments({userId:'mentor',referenceId:requestId}),1);assert.equal(await Notification.countDocuments({userId:'other-mentor',referenceId:requestId}),0);
    });
    await test('guidance history and claims enforce squad and assignment isolation', async () => {
        assert.equal((await call('/teams/team-a/mentor-requests','outsider')).status,403);
        assert.equal((await call('/teams/team-a/mentor-requests','judge')).status,403);
        assert.deepEqual((await call('/mentor/requests/all','other-mentor')).data,[]);
        assert.equal((await call(`/mentor/requests/${requestId}/accept`,'other-mentor',{})).status,403);
        assert.equal((await call(`/mentor/requests/${requestId}/accept`,'student',{})).status,403);
        assert.equal((await MentorRequest.findOne({id:requestId}).lean()).status,'pending');
        assert.equal((await call(`/mentor/requests/${requestId}/resolve`,'student',{})).status,403);
        assert.equal((await call(`/mentor/requests/${requestId}/accept`,'mentor',{meetLink:'javascript:alert(1)'})).status,400);
    });
    await test('parallel request claims have exactly one winner', async () => {
        const rows=await Promise.all([call(`/mentor/requests/${requestId}/accept`,'mentor',{}),call(`/mentor/requests/${requestId}/accept`,'mentor',{})]);assert.deepEqual(rows.map(r=>r.status).sort(),[200,409]);
    });
    await test('guidance supports response history, resolution and student reopening', async () => {
        assert.equal((await call(`/mentor/requests/${requestId}/resolve`,'mentor',{})).status,400);
        assert.equal((await call(`/mentor/requests/${requestId}/respond`,'mentor',{message:'Check the event environment configuration.'})).status,200);
        assert.equal((await call(`/mentor/requests/${requestId}/resolve`,'mentor',{})).status,200);
        const history=(await call('/teams/team-a/mentor-requests','student')).data[0];assert.equal(history.responses.length,1);assert.equal(history.status,'resolved');
        assert.equal((await call(`/mentor/requests/${requestId}/respond`,'mentor',{message:'Late'})).status,409);
        assert.equal((await call(`/mentor/requests/${requestId}/reopen`,'outsider',{})).status,403);
        assert.equal((await call(`/mentor/requests/${requestId}/reopen`,'student',{})).status,200);
    });
    await test('private mentor notes cannot be read by other roles or mentors', async () => {
        const r=await call('/mentor/teams/team-a/notes','mentor',{notes:'Private diagnostic context'});assert.equal(r.status,201);
        assert.equal((await call('/mentor/teams/team-a/notes','mentor')).data.length,1);
        for(const user of ['student','judge','admin','other-mentor']) assert.equal((await call('/mentor/teams/team-a/notes',user)).status,403);
        assert.equal(JSON.stringify((await call('/mentor/dashboard','mentor')).data).includes('Private diagnostic context'),false);
    });
    await test('notification mark-read is owner-scoped and persists on reload', async () => {
        const notificationId = 'mentor-notification-readback';
        await Notification.create({ id: notificationId, userId: 'mentor', title: 'Readback fixture', message: 'Synthetic local notification.', isRead: false });
        assert.equal((await call(`/notifications/${notificationId}/read`, 'other-mentor', {}, 'PATCH')).status, 404);
        assert.equal((await Notification.findOne({ id: notificationId })).isRead, false);
        const response = await call(`/notifications/${notificationId}/read`, 'mentor', {}, 'PATCH');
        assert.equal(response.status, 200);
        assert.equal(response.data.notification.isRead, true);
        const refreshed = (await call('/notifications', 'mentor')).data.find(row => row.id === notificationId);
        assert.equal(refreshed.isRead, true);
        assert.equal((await Notification.findOne({ id: notificationId })).isRead, true);
    });
    await test('dedicated guidance queue, claim, respond with meetLink, and isolated mentor notes endpoints', async () => {
        const q = await call('/mentor/guidance/queue', 'mentor');
        assert.equal(q.status, 200);
        assert.ok(Array.isArray(q.data));
        assert.equal((await call('/mentor/guidance/queue', 'student')).status, 403);
        assert.equal((await call('/mentor/guidance/queue', 'judge')).status, 403);

        const req2 = await call('/mentor/requests', 'student', { topic: 'SOS guidance link test', description: 'Need google meet room', priority: 'urgent' });
        assert.equal(req2.status, 201);
        const req2Id = req2.data.id;

        const claimRes = await call(`/mentor/guidance/${req2Id}/claim`, 'mentor', { meetLink: 'https://meet.google.com/abc-defg-hij' });
        assert.equal(claimRes.status, 200);
        assert.equal(claimRes.data.status, 'accepted');
        assert.equal(claimRes.data.meetLink, 'https://meet.google.com/abc-defg-hij');

        const respRes = await call(`/mentor/guidance/${req2Id}/respond`, 'mentor', { notes: 'Joining call now with guidance notes.', meetLink: 'https://meet.google.com/xyz-uvw-rst' });
        assert.equal(respRes.status, 200);
        assert.equal(respRes.data.meetLink, 'https://meet.google.com/xyz-uvw-rst');
        assert.ok(respRes.data.responses.some(r => r.message === 'Joining call now with guidance notes.'));

        const noteRes = await call('/mentor/notes', 'mentor', { teamId: 'team-a', notes: 'Private isolated session notes test' });
        assert.equal(noteRes.status, 201);
        assert.equal((await call('/mentor/notes', 'student', { teamId: 'team-a', notes: 'forbidden' })).status, 403);
        assert.equal((await call('/mentor/notes', 'judge', { teamId: 'team-a', notes: 'forbidden' })).status, 403);
    });
    await test('conversation ownership, stale team membership and support auto-healing are enforced', async () => {
        await Conversation.create({id:'private-conversation',type:'direct',participantIds:['student','mentor']});
        await Conversation.create({id:'team-admin-chat',type:'team',teamId:'team-a',participantIds:['student','removed','outsider']});
        await Message.create({id:'private-message',conversationId:'private-conversation',senderId:'student',message:'Private fixture'});
        await Message.create({id:'team-message',conversationId:'team-admin-chat',senderId:'student',message:'Current member message'});
        await SupportTicket.create({id:'private-support',userId:'student',subject:'Private ticket',description:'team-b text does not grant ownership',status:'open',conversationId:'support-not-created'});
        for (const route of ['/conversations/private-conversation','/conversations/private-conversation/messages','/conversations/support-not-created','/conversations/support-not-created/messages']) assert.equal((await call(route,'outsider')).status,403);
        for (const route of ['/conversations/team-admin-chat','/conversations/team-admin-chat/messages']) assert.equal((await call(route,'outsider')).status,403);
        assert.equal((await call('/conversations/team-admin-chat/messages','outsider',{message:'stale access'},'POST')).status,403);
        assert.equal((await call('/conversations/team-admin-chat/messages','student')).status,200);
        assert.equal((await call('/conversations/team-admin-chat/messages','removed')).status,200);
        assert.equal((await call('/conversations/team-admin-chat/messages','admin')).status,200);
        await Conversation.create({id:'attachment-check-chat',type:'direct',participantIds:['student','mentor']});
        const messageCount = await Message.countDocuments({conversationId:'attachment-check-chat'});
        for (const attachments of ['https://example.invalid/file.pdf', {}, [null], ['javascript:alert(1)'], ['http://example.invalid/file.pdf'], ['https://user:pass@example.invalid/file.pdf'], [`https://example.invalid/${'a'.repeat(2048)}`], Array.from({length:6},(_,i)=>`https://example.invalid/${i}.pdf`)]) {
            assert.equal((await call('/conversations/attachment-check-chat/messages','student',{message:'invalid attachment fixture',attachments})).status,400);
            assert.equal(await Message.countDocuments({conversationId:'attachment-check-chat'}),messageCount);
        }
        const acceptedAttachmentMessage = await call('/conversations/attachment-check-chat/messages','student',{message:'valid HTTPS attachment reference',attachments:['https://files.example.invalid/qa.pdf']});
        assert.equal(acceptedAttachmentMessage.status,201);
        const persistedAttachmentMessage = await Message.findOne({conversationId:'attachment-check-chat'}).lean();
        assert.deepEqual(persistedAttachmentMessage.attachments,['https://files.example.invalid/qa.pdf'],JSON.stringify({response:acceptedAttachmentMessage.data,persisted:persistedAttachmentMessage}));
        assert.deepEqual(acceptedAttachmentMessage.data.attachments,['https://files.example.invalid/qa.pdf']);
        assert.equal((await call('/conversations/attachment-check-chat/messages','outsider',{message:'unauthorized attachment',attachments:['https://files.example.invalid/private.pdf']})).status,403);
        assert.equal(await Message.countDocuments({conversationId:'attachment-check-chat'}),messageCount + 1);
        assert.equal(await Conversation.countDocuments({id:'support-not-created'}),0);
        assert.equal((await call('/conversations/private-conversation','student')).status,200);
        const list=await call('/conversations','outsider');assert.equal(list.status,200);assert.equal(list.data.some(c=>c.id==='support-not-created'),false);assert.equal(list.data.some(c=>c.id==='team-admin-chat'),false);
    });
    await test('websocket private rooms authenticate and deny another squad channel', async () => {
        const socket = socketClient(base.replace('/api',''), {auth:{token:tokens.outsider},transports:['websocket'],forceNew:true,reconnection:false,timeout:3000});
        try {
            await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('connect_error',reject);});
            const denied=await socket.timeout(3000).emitWithAck('conversation:join','private-conversation');assert.equal(denied.allowed,false);
            const staleTeamDenied=await socket.timeout(3000).emitWithAck('conversation:join','team-admin-chat');assert.equal(staleTeamDenied.allowed,false);
        } finally { socket.disconnect(); }
        const memberSocket = socketClient(base.replace('/api',''), {auth:{token:tokens.student},transports:['websocket'],forceNew:true,reconnection:false,timeout:3000});
        try {
            await new Promise((resolve,reject)=>{memberSocket.once('connect',resolve);memberSocket.once('connect_error',reject);});
            assert.equal((await memberSocket.timeout(3000).emitWithAck('conversation:join','team-admin-chat')).allowed,true);
        } finally { memberSocket.disconnect(); }
        const removedSocket = socketClient(base.replace('/api',''), {auth:{token:tokens.removed},transports:['websocket'],forceNew:true,reconnection:false,timeout:3000});
        try {
            await new Promise((resolve,reject)=>{removedSocket.once('connect',resolve);removedSocket.once('connect_error',reject);});
            assert.equal((await removedSocket.timeout(3000).emitWithAck('conversation:join','team-admin-chat')).allowed,true);
            assert.equal((await call('/teams/team-a/kick','student',{userId:'removed'})).status,200);
            let receivedAfterRemoval = false;
            const messagePromise = new Promise(resolve => { const timer=setTimeout(()=>resolve(false),400); removedSocket.once('message:new',()=>{clearTimeout(timer);resolve(true);}); });
            assert.equal((await call('/conversations/team-admin-chat/messages','admin',{message:'After membership removal'},'POST')).status,201);
            receivedAfterRemoval = await messagePromise;
            assert.equal(receivedAfterRemoval,false);
            assert.equal((await removedSocket.timeout(3000).emitWithAck('conversation:join','team-admin-chat')).allowed,false);
            assert.equal((await call('/conversations/team-admin-chat/messages','removed')).status,403);
        } finally { removedSocket.disconnect(); }
        const invalid=socketClient(base.replace('/api',''),{auth:{token:'invalid-fixture'},transports:['websocket'],forceNew:true,reconnection:false,timeout:3000});
        try { const error=await new Promise(resolve=>invalid.once('connect_error',resolve));assert.equal(error.message,'Unauthorized'); } finally { invalid.disconnect(); }

        await Conversation.create({id:'session-revoke-chat',type:'direct',participantIds:['other-mentor','student']});
        const revokedSessionSocket = socketClient(base.replace('/api',''),{auth:{token:tokens['other-mentor']},transports:['websocket'],forceNew:true,reconnection:false,timeout:3000});
        try {
            await new Promise((resolve,reject)=>{revokedSessionSocket.once('connect',resolve);revokedSessionSocket.once('connect_error',reject);});
            assert.equal((await revokedSessionSocket.timeout(3000).emitWithAck('conversation:join','session-revoke-chat')).allowed,true);
            const disconnected = new Promise(resolve=>revokedSessionSocket.once('disconnect',resolve));
            assert.equal((await call('/auth/sessions/revoke','other-mentor',{},'POST')).status,200);
            await Promise.race([disconnected,new Promise((_,reject)=>setTimeout(()=>reject(new Error('revoked session socket was not disconnected')),3000))]);
            assert.equal(revokedSessionSocket.connected,false);
            assert.equal((await call('/auth/me','other-mentor')).status,401);
            let receivedAfterRevocation = false;
            const revokedMessagePromise = new Promise(resolve=>{const timer=setTimeout(()=>resolve(false),400);revokedSessionSocket.once('message:new',()=>{clearTimeout(timer);resolve(true);});});
            assert.equal((await call('/conversations/session-revoke-chat/messages','student',{message:'After session revocation'},'POST')).status,201);
            receivedAfterRevocation = await revokedMessagePromise;
            assert.equal(receivedAfterRevocation,false);
            const revokedReconnect = socketClient(base.replace('/api',''),{auth:{token:tokens['other-mentor']},transports:['websocket'],forceNew:true,reconnection:false,timeout:3000});
            try { const error=await new Promise(resolve=>revokedReconnect.once('connect_error',resolve));assert.equal(error.message,'Unauthorized'); } finally { revokedReconnect.disconnect(); }
        } finally { revokedSessionSocket.disconnect(); }
    });
    await test('password reset disconnects every active socket and blocks stale reconnects', async () => {
        await Conversation.create({id:'password-reset-chat',type:'direct',participantIds:['reset-user','student']});
        const sockets = ['reset-user', 'reset-user'].map(() => socketClient(base.replace('/api',''),{auth:{token:tokens['reset-user']},transports:['websocket'],forceNew:true,reconnection:false,timeout:3000}));
        try {
            const connected = sockets.map(socket=>new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('connect_error',reject);}));
            await Promise.all(connected);
            for (const socket of sockets) {
                assert.equal((await socket.timeout(3000).emitWithAck('conversation:join','password-reset-chat')).allowed,true);
            }
            await PasswordResetToken.create({userId:'reset-user',tokenHash:await bcrypt.hash('local-reset-token',5),expiresAt:new Date(Date.now()+600000)});
            const disconnects = sockets.map(socket=>new Promise(resolve=>socket.once('disconnect',resolve)));
            const reset = await call('/auth/reset-password',undefined,{userId:'reset-user',token:'local-reset-token',newPassword:'LocalOnlyNewPassword42!'});
            assert.equal(reset.status,200);
            await Promise.all(disconnects);
            assert.ok(sockets.every(socket=>!socket.connected));
            assert.equal((await call('/auth/me','reset-user')).status,401);
            let received = false;
            const messagePromise = new Promise(resolve=>{const timer=setTimeout(()=>resolve(false),400);sockets[0].once('message:new',()=>{clearTimeout(timer);resolve(true);});});
            assert.equal((await call('/conversations/password-reset-chat/messages','student',{message:'after password reset'},'POST')).status,201);
            received = await messagePromise;
            assert.equal(received,false);
            const reconnect = socketClient(base.replace('/api',''),{auth:{token:tokens['reset-user']},transports:['websocket'],forceNew:true,reconnection:false,timeout:3000});
            try { const error=await new Promise(resolve=>reconnect.once('connect_error',resolve));assert.equal(error.message,'Unauthorized'); } finally { reconnect.disconnect(); }
        } finally { sockets.forEach(socket=>socket.disconnect()); }
    });
    await test('team leave evicts only the former member from active team room', async () => {
        await Team.create({id:'team-voluntary-leave',name:'Disposable leave room',leaderId:'student',memberIds:['student','removed'],isSubmitted:false});
        await User.updateOne({id:'removed'},{$set:{teamId:'team-voluntary-leave'}});
        await Conversation.create({id:'team-voluntary-leave-chat',type:'team',teamId:'team-voluntary-leave',participantIds:[]});
        const formerMember = socketClient(base.replace('/api',''),{auth:{token:tokens.removed},transports:['websocket'],forceNew:true,reconnection:false,timeout:3000});
        const currentMember = socketClient(base.replace('/api',''),{auth:{token:tokens.student},transports:['websocket'],forceNew:true,reconnection:false,timeout:3000});
        try {
            for (const socket of [formerMember,currentMember]) await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('connect_error',reject);});
            assert.equal((await formerMember.timeout(3000).emitWithAck('conversation:join','team-voluntary-leave-chat')).allowed,true);
            assert.equal((await currentMember.timeout(3000).emitWithAck('conversation:join','team-voluntary-leave-chat')).allowed,true);
            const formerMessage = new Promise(resolve=>{const timer=setTimeout(()=>resolve(false),400);formerMember.once('message:new',()=>{clearTimeout(timer);resolve(true);});});
            const currentMessage = new Promise(resolve=>{const timer=setTimeout(()=>resolve(false),400);currentMember.once('message:new',()=>{clearTimeout(timer);resolve(true);});});
            assert.equal((await call('/teams/leave','removed',{},'POST')).status,200);
            assert.equal((await currentMember.timeout(3000).emitWithAck('conversation:join','team-voluntary-leave-chat')).allowed,true);
            assert.equal((await formerMember.timeout(3000).emitWithAck('conversation:join','team-voluntary-leave-chat')).allowed,false);
            assert.equal((await call('/conversations/team-voluntary-leave-chat/messages','removed',{message:'stale member'},'POST')).status,403);
            assert.equal((await call('/conversations/team-voluntary-leave-chat/messages','student',{message:'current member remains'},'POST')).status,201);
            assert.equal(await formerMessage,false);
            assert.equal(await currentMessage,true);
        } finally { formerMember.disconnect();currentMember.disconnect(); }
    });
    await test('admin deletion of disposable local user disconnects sockets and invalidates sessions', async () => {
        await Conversation.create({id:'account-delete-chat',type:'direct',participantIds:['delete-user','student']});
        const socket = socketClient(base.replace('/api',''),{auth:{token:tokens['delete-user']},transports:['websocket'],forceNew:true,reconnection:false,timeout:3000});
        try {
            await new Promise((resolve,reject)=>{socket.once('connect',resolve);socket.once('connect_error',reject);});
            assert.equal((await socket.timeout(3000).emitWithAck('conversation:join','account-delete-chat')).allowed,true);
            const disconnected = new Promise(resolve=>socket.once('disconnect',resolve));
            const deletion = await call('/admin/users/delete-user','admin',undefined,'DELETE');
            assert.equal(deletion.status,200);
            await disconnected;
            assert.equal(socket.connected,false);
            assert.equal((await call('/auth/me','delete-user')).status,401);
            const reconnect = socketClient(base.replace('/api',''),{auth:{token:tokens['delete-user']},transports:['websocket'],forceNew:true,reconnection:false,timeout:3000});
            try { const error=await new Promise(resolve=>reconnect.once('connect_error',resolve));assert.equal(error.message,'Unauthorized'); } finally { reconnect.disconnect(); }
        } finally { socket.disconnect(); }
    });
    await test('judge queues and detail enforce assigned submission scope', async () => {
        assert.deepEqual((await call('/submissions','judge')).data.map(s=>s.id),['sub-a']);
        assert.equal((await call('/judge/submissions/sub-b','judge')).status,403);
        const r=await call('/judge/submissions/sub-a','judge');assert.equal(r.status,200);assert.equal(r.data.rubric.criteria.length,2);assert.equal(r.data.evaluation,null);
    });
    await test('all legacy evaluation write paths enforce assignment', async () => {
        for(const route of ['/evaluations','/evaluations/team-b']) assert.equal((await call(route,'judge',{submissionId:'sub-b',scores,status:'draft'})).status,403);
    });
    await test('backend rejects invalid scores and mandatory final feedback', async () => {
        for(const badScores of [[{criteriaId:'innovation',score:-1}],[{criteriaId:'innovation',score:11}],[{criteriaId:'innovation',score:'8'}],[{criteriaId:'innovation',score:8},{criteriaId:'innovation',score:8}],[{criteriaId:'unknown',score:8}]]) assert.equal((await call('/judge/submissions/sub-a/evaluation','judge',{scores:badScores,status:'draft'},'PUT')).status,400);
        assert.equal((await call('/judge/submissions/sub-a/evaluation','judge',{scores,status:'submitted'},'PUT')).status,400);
        assert.equal((await call('/judge/submissions/sub-a/evaluation','judge',{scores:[scores[0]],comments:'Incomplete',status:'submitted'},'PUT')).status,400);
    });
    await test('draft persists, resumes and calculates weighted score on server', async () => {
        const r=await call('/judge/submissions/sub-a/evaluation','judge',{scores,status:'draft',totalScore:9999,judgeId:'other-judge',assignmentId:'jb',comments:'Useful feedback'},'PUT');assert.equal(r.status,200);assert.equal(r.data.totalScore,68);assert.equal(r.data.judgeId,'judge');assert.equal(r.data.assignmentId,'ja');evaluationId=r.data.id;
        assert.equal((await call('/judge/submissions/sub-a','judge')).data.evaluation.id,evaluationId);assert.deepEqual((await call('/evaluations','other-judge')).data,[]);
    });
    await test('parallel final submission has one winner and locks every save route', async () => {
        const payload={scores,status:'submitted',comments:'Clear architecture and a useful prototype.'};
        const responses=await Promise.all([call('/judge/submissions/sub-a/evaluation','judge',payload,'PUT'),call('/judge/submissions/sub-a/evaluation','judge',payload,'PUT')]);assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
        for(const route of ['/evaluations','/evaluations/team-a']) assert.equal((await call(route,'judge',{...payload,submissionId:'sub-a'})).status,409);
        assert.equal(await Evaluation.countDocuments({assignmentId:'ja',judgeId:'judge'}),1);assert.equal((await call('/judge/dashboard','judge')).data.metrics.submittedEvaluations,1);
    });
    await test('reopening requires administrator, reason and emits audit record', async () => {
        assert.equal((await call(`/admin/evaluations/${evaluationId}/reopen`,'judge',{reason:'Review'})).status,403);
        assert.equal((await call(`/admin/evaluations/${evaluationId}/reopen`,'admin',{})).status,400);
        assert.equal((await call(`/admin/evaluations/${evaluationId}/reopen`,'admin',{reason:'Correct the feedback after review.'})).status,200);
        assert.equal((await call('/judge/submissions/sub-a/evaluation','judge',{scores,status:'submitted',comments:'Corrected feedback'},'PUT')).status,200);
        assert.equal(await ActivityLog.countDocuments({action:'EVALUATION_REOPENED',entityId:evaluationId}),1);
    });
    await test('legacy submitted evaluations remain locked and visible to their assigned judge', async () => {
        await Evaluation.create({id:'legacy-final',judgeId:'other-judge',teamId:'team-b',hackathonId:'event',scores,totalScore:68,status:'submitted'});
        const r=await call('/judge/submissions/sub-b','other-judge');assert.equal(r.status,200);assert.equal(r.data.evaluation.id,'legacy-final');
        assert.equal((await call('/judge/submissions/sub-b/evaluation','other-judge',{scores,status:'draft'},'PUT')).status,409);
        assert.equal((await call('/evaluations','other-judge')).data.length,1);
    });
    await test('assignment configuration forbids role spoofing and validates event ownership', async () => {
        assert.equal((await call('/admin/mentor-assignments','student',{mentorId:'student',hackathonId:'event',teamId:'team-a'})).status,403);
        assert.equal((await call('/admin/mentor-assignments','admin',{mentorId:'student',hackathonId:'event',teamId:'team-a'})).status,400);
        assert.equal((await call('/admin/mentor-assignments','admin',{mentorId:'other-mentor',hackathonId:'event',teamId:'team-b'})).status,201);
    });
    await test('event rubric configuration is administrator-only and immutable after grading starts', async () => {
        const body={criteria:[{name:'Only criterion',maxScore:5,weight:100}],roundingDecimals:1,mandatoryFeedback:false};
        assert.equal((await call('/admin/hackathons/event/rubric','judge',body,'PUT')).status,403);
        assert.equal((await call('/admin/hackathons/event/rubric','admin',body,'PUT')).status,409);
        await Hackathon.create({id:'ungraded',name:'Ungraded event'});
        assert.equal((await call('/admin/hackathons/ungraded/rubric','admin',{criteria:[{name:'Invalid',maxScore:10,weight:50}]},'PUT')).status,400);
        const r=await call('/admin/hackathons/ungraded/rubric','admin',body,'PUT');assert.equal(r.status,200);assert.equal(r.data.roundingDecimals,1);assert.equal(r.data.mandatoryFeedback,false);assert.equal(r.data.criteria[0].weight,100);
    });
    await test('revoked assignments immediately block both reads and writes', async () => {
        await MentorAssignment.updateOne({id:'ma'},{$set:{status:'reassigned'}});
        assert.equal((await call('/mentor/teams/team-a/notes','mentor')).status,403);
        assert.deepEqual((await call('/mentor/dashboard','mentor')).data.teams,[]);
        await JudgeAssignment.updateOne({id:'ja'},{$set:{status:'reassigned'}});
        assert.equal((await call('/judge/submissions/sub-a','judge')).status,403);assert.deepEqual((await call('/evaluations','judge')).data,[]);
    });
    await test('session expiry, revocation and account disabling apply on subsequent requests', async () => {
        await Session.updateOne({userId:'judge'},{$set:{expiresAt:new Date(0)}});assert.equal((await call('/judge/dashboard','judge')).status,401);
        await Session.updateOne({userId:'mentor'},{$set:{revokedAt:new Date()}});assert.equal((await call('/mentor/dashboard','mentor')).status,401);
        await User.updateOne({id:'other-judge'},{$set:{accountStatus:'disabled'}});assert.equal((await call('/judge/dashboard','other-judge')).status,403);
    });
    await test('CORS excludes attacker origins and role endpoints obey maintenance', async () => {
        const r=await call('/judge/dashboard',undefined,undefined,'GET',{Origin:'https://attacker.example.invalid'});assert.equal(r.headers.get('access-control-allow-origin'),null);
        setSystemSettings({maintenanceMode:true});assert.equal((await call('/mentor/dashboard','other-mentor')).status,503);assert.equal((await call('/judge/dashboard','admin')).status,200);
        await Session.updateOne({userId:'admin'},{$set:{expiresAt:new Date(0)}});assert.equal((await call('/hackathons','admin')).status,503);setSystemSettings({maintenanceMode:false});
    });
} finally {
    await new Promise(resolve=>httpServer.close(resolve));
    await mongoose.disconnect();
    await mongod.stop();
    await new Promise(resolve=>firebaseAuthEmulatorStub.close(resolve));
}
