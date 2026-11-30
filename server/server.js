import express from 'express';
import mongoose from 'mongoose';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import bcrypt from 'bcryptjs';
import dns from 'dns';
import crypto from 'crypto';
import net from 'net';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '.env') });
// Preserve default system DNS on Windows
try {
    if (process.env.USE_GOOGLE_DNS === 'true') {
        dns.setServers(['8.8.8.8', '8.8.4.4']);
    }
} catch (e) {}

import { createServer } from 'http';
import { Server } from 'socket.io';
import swaggerJsdoc from 'swagger-jsdoc';
import swaggerUi from 'swagger-ui-express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';

const app = express();
app.set('trust proxy', 1);

const swaggerOptions = {
    swaggerDefinition: {
        openapi: '3.0.0',
        info: {
            title: 'CodeSrijan API',
            version: '1.0.0',
            description: 'API Documentation for CodeSrijan Hackathon Platform',
        },
        components: {
            securitySchemes: {
                bearerAuth: {
                    type: 'http',
                    scheme: 'bearer',
                    bearerFormat: 'JWT',
                }
            }
        },
        security: [{ bearerAuth: [] }]
    },
    apis: ['./server.js'],
};
const swaggerDocs = swaggerJsdoc(swaggerOptions);
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerDocs));
export const PRODUCTION_ORIGIN = 'https://codesrijan-nine.vercel.app';

// Local development origins allowed strictly in non-production environments
export const LOCAL_DEV_ORIGINS = [
    'http://localhost:5173',
    'http://localhost:3000',
    'http://localhost:4173'
];

// Project-specific preview regex: matches ONLY codesrijan project preview deployments
// (e.g. https://codesrijan-nine.vercel.app, https://codesrijan-git-*.vercel.app, https://codesrijan-*.vercel.app)
// Strictly rejects arbitrary Vercel apps (e.g. https://attacker.vercel.app, https://malicious.vercel.app)
export const CODESRIJAN_PROJECT_PREVIEW_REGEX = /^https:\/\/codesrijan(?:-[a-z0-9-]+)?\.vercel\.app$/i;

export function isOriginAllowed(origin) {
    if (!origin || typeof origin !== 'string') return false;

    // 1. Exact canonical production frontend
    if (origin === PRODUCTION_ORIGIN) return true;

    // 2. Explicitly configured FRONTEND_URL if provided
    if (process.env.FRONTEND_URL) {
        const cleanFrontendUrl = process.env.FRONTEND_URL.replace(/\/$/, '');
        if (origin === cleanFrontendUrl) return true;
    }

    // 3. Project-specific preview deployments on Vercel strictly scoped to codesrijan
    if (CODESRIJAN_PROJECT_PREVIEW_REGEX.test(origin)) return true;

    // 4. Local development origins ONLY allowed in non-production environments
    const isProduction = process.env.NODE_ENV === 'production';
    if (!isProduction && LOCAL_DEV_ORIGINS.includes(origin)) {
        return true;
    }

    return false;
}

const httpServer = createServer(app);
const io = new Server(httpServer, {
    cors: {
        origin: (origin, callback) => {
            if (!origin || isOriginAllowed(origin)) {
                return callback(null, true);
            }
            return callback(new Error('Blocked by CORS policy'));
        },
        methods: ["GET", "POST"],
        credentials: true
    }
});

// Apply the same verified-account authentication used by HTTP routes.
io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    if (typeof token !== 'string' || !token) return next(new Error('Unauthorized'));
    const req = { headers: { authorization: 'Bearer ' + token } };
    const res = { status() { return this; }, json() { next(new Error('Unauthorized')); } };
    requireAuth(req, res, () => { socket.data.user = req.user; next(); });
});
io.on('connection', (socket) => {
    if (socket.data?.user?.id) {
        socket.join('user:' + socket.data.user.id);
    }
    const authorize = async (conversationId) => {
        if (typeof conversationId !== 'string') return false;
        // Recheck account/session validity when subscribing or emitting.
        const user = await new Promise(resolve => {
            const req = { headers: { authorization: 'Bearer ' + socket.handshake.auth.token } };
            requireAuth(req, { status() { return this; }, json() { resolve(null); } }, () => resolve(req.user));
        });
        if (!user) return false;
        const conv = await Conversation.findOne({ id: conversationId });
        if (!conv) return false;
        return canAccessConversation(user, conv);
    };
    socket.on('conversation:join', async (conversationId, ack) => {
        try { const allowed = await authorize(conversationId); if (allowed) await socket.join(conversationId); if (typeof ack === 'function') ack({ allowed: !!allowed }); } catch { if (typeof ack === 'function') ack({ allowed: false }); }
    });
    socket.on('conversation:leave', (conversationId) => { if (typeof conversationId === 'string') socket.leave(conversationId); });
    for (const event of ['typing:start', 'typing:stop']) socket.on(event, async (data) => {
        try {
            if (await authorize(data?.conversationId)) socket.to(data.conversationId).emit(event, { conversationId: data.conversationId, userId: socket.data.user.id, name: socket.data.user.name });
        } catch { /* fail closed */ }
    });
});

app.use(cors({
    origin: (origin, callback) => {
        // Missing origin (same-origin, curl, server-to-server) receives safe handling without CORS headers
        if (!origin) {
            return callback(null, true);
        }
        if (isOriginAllowed(origin)) {
            return callback(null, true);
        }
        // Disallow untrusted origin cleanly without setting Access-Control-Allow-Origin
        return callback(null, false);
    },
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']
}));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Firebase App Check controlled rollout middleware
import { verifyAppCheck } from './middleware/appCheck.js';
import { sendPushNotification } from './services/fcm.js';
app.use(verifyAppCheck);

// --- Schemas (Imported from modular directory) ---
import { User, Team, ProblemStatement, Hackathon, Registration, Submission, Project, Evaluation, TeamJoinRequest, TeamInvitation, RecruitmentProfile, Certificate, ProjectTask, MentorRequest } from './models/index.js';
import { Announcement, CalendarEvent, Sponsor, ActivityLog, SystemSetting, Conversation, Message, SupportTicket, Notification } from './models/secondary.js';
import { FAQ, Gallery, MentorSession, MentorAssignment, JudgeAssignment, EvaluationCriteria } from './models/tertiary.js';
import { installRolePortals } from './role-portals.js';
import { Session, EmailVerification, PasswordResetToken, SecurityEvent } from './models/auth.js';
import { requireAuth, requireRole, resolveOptionalUser } from './middleware/auth.js';
import { sendVerificationEmail, sendWelcomeEmail, sendPasswordResetEmail, sendPaymentReviewNotification, sendPaymentRejectionEmail, sendPaymentApprovalEmail, sendTeammateJoinedEmail, sendTeamLeaderNewMemberEmail, sendRoleAssignmentEmail, sendHostEventNotificationEmail } from './services/email.js';
import { validatePaymentProofFile, uploadProofToGridFS, deleteGridFSProof, getGridFSProofStream, getStorageStats } from './services/storage.js';
import { createCertificateVerificationRateLimiter } from './services/certificateRateLimit.js';
import { validateCertificateFileData } from './services/certificateFile.js';
import { areProblemStatementsReleased } from './services/problemRelease.js';
export { areProblemStatementsReleased } from './services/problemRelease.js';
import { handleAIChat, handleAIFallback } from './services/srijanbot.js';
import { detectProhibitedContent, handleContentModerationIncident } from './services/moderation.js';

async function getQaDataAncestry() {
    const events = await Hackathon.find({ $or: [{ isTest: true }, { id: { $regex: /^qa[-_]/i } }] }).select('id _id').lean();
    const eventIds = events.map(event => event.id).filter(Boolean);
    const eventRefs = [...eventIds, ...events.map(event => event._id).filter(Boolean)];
    const eventReferenceFilter = eventRefs.length ? { $in: eventRefs } : { $in: [] };
    const [teamIds, projectIds, registrationIds] = await Promise.all([
        Team.collection.distinct('id', { $or: [
            { isTest: true }, { id: /^(team-test-|qa[-_])/i },
            { hackathonId: eventReferenceFilter }, { lockedForHackathonId: eventReferenceFilter },
            { hackathonId: /^qa[-_]/i }, { lockedForHackathonId: /^qa[-_]/i }
        ] }),
        Project.collection.distinct('id', { $or: [{ hackathonId: eventReferenceFilter }, { hackathonId: /^qa[-_]/i }, { id: /^(project-test-|qa[-_])/i }] }),
        Registration.collection.distinct('id', { $or: [{ isTest: true }, { hackathonId: eventReferenceFilter }, { hackathonId: /^qa[-_]/i }, { id: /^qa[-_]/i }] })
    ]);
    const allTestTeamIds = [...new Set(teamIds.filter(Boolean).map(String))];
    const submissionIds = await Submission.collection.distinct('id', { $or: [
        { isTest: true }, { hackathonId: eventReferenceFilter }, { hackathonId: /^qa[-_]/i },
        ...(allTestTeamIds.length ? [{ teamId: { $in: allTestTeamIds } }] : [])
    ] });
    return { eventIds, eventRefs, teamIds: allTestTeamIds, projectIds, registrationIds, submissionIds };
}

const MONGO_URI = process.env.MONGO_URI;

async function reserveUserTeam(userId, teamId, session) {
    const now = new Date();
    return User.updateOne({
        id: userId,
        $and: [
            { $or: [{ teamId: { $exists: false } }, { teamId: null }, { teamId: '' }] },
            { $or: [
                { activeRegistrationReservationExpiresAt: { $exists: false } },
                { activeRegistrationReservationExpiresAt: null },
                { activeRegistrationReservationExpiresAt: { $lte: now } }
            ] }
        ]
    }, { $set: { teamId } }, session ? { session } : {});
}

function isMongoTransactionUnavailable(error) {
    return error?.code === 20 || error?.code === 303 || error?.codeName === 'TransactionNumbersNotSupported' || /transaction numbers are only allowed/i.test(error?.message || '');
}

async function canAccessConversation(user, conversation) {
    if (!user || !conversation) return false;
    if (user.role === 'admin') return true;
    if (conversation.type === 'support') {
        const ticket = await SupportTicket.findOne({ conversationId: conversation.id }).select('userId').lean();
        return ticket ? ticket.userId === user.id : Boolean(conversation.participantIds?.includes(user.id));
    }
    if (conversation.type === 'team' && conversation.teamId) {
        return Boolean(await Team.exists({ id: conversation.teamId, memberIds: user.id }));
    }
    if (conversation.participantIds?.includes(user.id)) return true;
    return Boolean(conversation.teamId && await Team.exists({ id: conversation.teamId, memberIds: user.id }));
}

async function evictTeamMemberFromChat(userId, teamId) {
    const conversations = await Conversation.find({ teamId, type: 'team' }).select('id').lean();
    await Promise.all(conversations.map(conversation => io.in(`user:${userId}`).socketsLeave(conversation.id)));
}

function disconnectUserSockets(userId) {
    if (userId) return io.in(`user:${userId}`).disconnectSockets(true);
}

function validateConversationAttachments(value) {
    if (value === undefined) return { valid: true, attachments: [] };
    if (!Array.isArray(value) || value.length > 5) return { valid: false };
    const attachments = [];
    for (const entry of value) {
        if (typeof entry !== 'string' || !entry.trim() || entry.length > 2048) return { valid: false };
        try {
            const url = new URL(entry.trim());
            if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return { valid: false };
            attachments.push(url.href);
        } catch {
            return { valid: false };
        }
    }
    return { valid: true, attachments };
}

/**
 * Immutable server-side audit logging helper for administrative actions (Feature 7).
 * Extracts caller identity strictly from validated session, records timestamp, IP, and target.
 */
export function resolveClientIp(req) {
    const cfHeader = req?.headers?.['cf-connecting-ip'];
    const cfCandidate = Array.isArray(cfHeader) ? cfHeader[0] : cfHeader;
    if (typeof cfCandidate === 'string') {
        const trimmed = cfCandidate.trim();
        if (net.isIP(trimmed) !== 0) {
            return trimmed;
        }
    }
    const expressIp = typeof req?.ip === 'string' ? req.ip.trim() : '';
    if (expressIp && net.isIP(expressIp) !== 0) {
        return expressIp;
    }
    const socketIp = typeof req?.socket?.remoteAddress === 'string' ? req.socket.remoteAddress.trim() : '';
    if (socketIp && net.isIP(socketIp) !== 0) {
        return socketIp;
    }
    return '127.0.0.1';
}

export async function logAdminActivity(req, { action, entityType, entityId, description }) {
    try {
        if (!req?.user) return null;
        const ipAddress = resolveClientIp(req);
        const userAgent = req.headers?.['user-agent'] || 'unknown';
        const log = await ActivityLog.create({
            id: `log-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
            userId: req.user.email || req.user.id || 'admin',
            role: req.user.role || 'admin',
            action: String(action || 'UNKNOWN_ACTION').toUpperCase(),
            entityType: String(entityType || 'SYSTEM').toUpperCase(),
            entityId: String(entityId || ''),
            description: String(description || ''),
            ipAddress,
            userAgent
        });
        return log;
    } catch (err) {
        console.error('[AUDIT LOG ERROR]', err.message);
        return null;
    }
}

// Connect to MongoDB with bounded connection pool and resilient timeouts (Zero-Budget M0 Policy)
const connectMongo = async () => {
    const opts = {
        dbName: process.env.MONGO_DB_NAME || 'codesrijan',
        maxPoolSize: 10,
        serverSelectionTimeoutMS: 15000,
        socketTimeoutMS: 45000
    };
    if (!MONGO_URI) throw new Error('MONGO_URI must be explicitly configured.');
    await mongoose.connect(MONGO_URI, opts);
};

connectMongo().then(async () => {
    console.log('MongoDB Connected to keyspace', mongoose.connection.name);
    // Seed only in non-production environments when explicitly enabled via ALLOW_STARTUP_SEED=true.
    if (process.env.NODE_ENV !== 'production' && process.env.ALLOW_STARTUP_SEED === 'true') {
        for (const account of [
            { email: 'admin@codesrijan.com', id: 'root-admin-01', name: 'CodeSrijan Administrator', role: 'admin', password: process.env.SEED_ADMIN_PASSWORD },
            { email: 'student@codesrijan.com', id: 'test-student-01', name: 'Vanguard Hacker', role: 'student', password: process.env.SEED_STUDENT_PASSWORD },
            { email: 'judge@codesrijan.com', id: 'canonical-judge-01', name: 'Dr. Aryan Verma (Chief Judge)', role: 'judge', password: process.env.SEED_JUDGE_PASSWORD },
            { email: 'mentor@codesrijan.com', id: 'canonical-mentor-01', name: 'Vikram Malhotra (Lead Mentor)', role: 'mentor', password: process.env.SEED_MENTOR_PASSWORD }
        ]) {
            const { password, ...identity } = account;
            if (!password) continue;
            const existing = await User.findOne({ email: identity.email });
            if (!existing) {
                await User.create({ ...identity, passwordHash: await bcrypt.hash(password, 12), accountStatus: 'active', emailVerified: true });
                console.log(`[SYSTEM] Seeded canonical ${identity.role}: ${identity.email}`);
            }
        }
    }

    const defaultSponsorIds = ["sp-1", "sp-2", "sp-3", "sp-4", "sp-5"];
    const existingDefaults = await Sponsor.countDocuments({ id: { $in: defaultSponsorIds } });
    
    if (process.env.NODE_ENV !== 'production' && existingDefaults < 5) {
        // Only insert missing default sponsors in non-production without overwriting customized ones.
        const existingDocs = await Sponsor.find({ id: { $in: defaultSponsorIds } }, { id: 1 }).lean();
        const existingSet = new Set(existingDocs.map((s) => s.id));
        const defaultSponsors = [
            { id: "sp-1", name: "Google Cloud", tier: "Title Sponsor", logo: "/logos/google-cloud.svg", description: "Providing AI & Cloud Computing infrastructure for hackathon projects.", website: "https://cloud.google.com", isPublished: true, order: 1 },
            { id: "sp-2", name: "Vercel", tier: "Platinum", logo: "/logos/vercel.svg", description: "Empowering developers to build and deploy web applications instantly.", website: "https://vercel.com", isPublished: true, order: 2 },
            { id: "sp-3", name: "Firebase", tier: "Gold", logo: "/logos/firebase.svg", description: "Realtime backend identity & database infrastructure.", website: "https://firebase.google.com", isPublished: true, order: 3 },
            { id: "sp-4", name: "GitHub", tier: "Gold", logo: "/logos/github.svg", description: "The premier developer platform for version control & collaboration.", website: "https://github.com", isPublished: true, order: 4 },
            { id: "sp-5", name: "Intel", tier: "Hardware Partner", logo: "/logos/intel.svg", description: "Sponsoring high-performance computing hardware prizes.", website: "https://intel.com", isPublished: true, order: 5 }
        ].filter((s) => !existingSet.has(s.id));
        if (defaultSponsors.length > 0) {
            await Sponsor.insertMany(defaultSponsors);
            console.log("[SYSTEM] Missing Default Corporate Sponsors seeded.");
        }
    }

    try {
        const settings = await SystemSetting.find();
        settings.forEach(s => {
            if (s.key) globalSystemSettings[s.key] = s.value;
        });
        console.log("[SYSTEM] Global settings synced. Maintenance mode:", globalSystemSettings.maintenanceMode);
    } catch (e) {}
}).catch(err => console.error(err));

// --- Global System Status & Maintenance Protocol ---
const globalSystemSettings = {
    maintenanceMode: false,
    registrationEnabled: true,
    submissionEnabled: true,
    chatEnabled: true,
    recruitmentEnabled: true,
    leaderboardVisible: true
};

export const getSystemSettings = () => globalSystemSettings;
export const setSystemSettings = (newSettings) => {
    Object.assign(globalSystemSettings, newSettings);
};

// Global Maintenance Mode Guard Middleware (Affects students & visitors, never administrators)
app.use(async (req, res, next) => {
    if (globalSystemSettings.maintenanceMode === true) {
        const path = req.path;
        // Bypassed endpoints
        if (
            path.startsWith('/api/admin') ||
            path.startsWith('/api/auth') ||
            path === '/api/system/status' ||
            path === '/api/settings/public' ||
            path === '/health' ||
            path === '/api/health' ||
            path === '/api/ready' ||
            path === '/api/version'
        ) {
            return next();
        }

        // Check if admin is authenticated (Admin bypass)
        if (req.headers.authorization) {
            const authRequest = { headers: req.headers };
            const user = await new Promise(resolve => requireAuth(authRequest, { status() { return this; }, json() { resolve(null); } }, () => resolve(authRequest.user)));
            if (user?.role === 'admin') return next();
        }

        return res.status(503).json({
            error: "Platform in Maintenance Mode",
            maintenance: true,
            message: "CodeSrijan is undergoing scheduled system upgrades. Regular operative access is temporarily paused."
        });
    }
    next();
});

// Public System Status Endpoint
app.get('/api/system/status', (req, res) => {
    res.json({
        success: true,
        maintenanceMode: globalSystemSettings.maintenanceMode === true,
        settings: globalSystemSettings
    });
});
app.get('/api/settings/public', (req, res) => {
    res.json({
        success: true,
        maintenanceMode: globalSystemSettings.maintenanceMode === true,
        settings: globalSystemSettings
    });
});

// Standard express-rate-limit middleware using validated CF-Connecting-IP / req.ip + IPv6 /56 normalization
const getRateLimitKey = (req) => ipKeyGenerator(resolveClientIp(req), 56);

const authRateLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: getRateLimitKey,
    validate: { xForwardedForHeader: false, keyGeneratorIpFallback: false },
    message: {
        success: false,
        message: 'Too many authentication requests. Please wait a moment and try again.'
    }
});
const hostRequestRateLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: getRateLimitKey,
    validate: { xForwardedForHeader: false, keyGeneratorIpFallback: false },
    message: {
        success: false,
        message: 'Too many host-event requests. Please wait a moment and try again.'
    }
});
const authReadRateLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 300,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: getRateLimitKey,
    validate: { xForwardedForHeader: false, keyGeneratorIpFallback: false },
    message: {
        success: false,
        message: 'Too many session verification requests. Please wait a moment and try again.'
    }
});
app.use('/api/auth', (req, res, next) => {
    if (req.method === 'GET' && req.path === '/me') {
        return authReadRateLimiter(req, res, next);
    }
    return authRateLimiter(req, res, next);
});
app.use('/api/hackathons/host-request', hostRequestRateLimiter);

// Public Unauthenticated Health, Readiness & Version Probes for Render & Vercel
app.get(['/health', '/api/health'], (req, res) => {
    const isDbConnected = mongoose.connection.readyState === 1;
    const uptimeSec = Math.floor(process.uptime());
    
    res.status(isDbConnected ? 200 : 503).json({
        status: isDbConnected ? 'healthy' : 'degraded',
        service: 'codesrijan-api',
        timestamp: new Date().toISOString(),
        uptime: uptimeSec,
        database: {
            connected: isDbConnected,
            readyState: mongoose.connection.readyState,
            name: mongoose.connection.name || 'codesrijan'
        },
        version: '1.0.0'
    });
});

app.get('/api/ready', (req, res) => {
    const isDbConnected = mongoose.connection.readyState === 1;
    res.status(isDbConnected ? 200 : 503).json({
        ready: isDbConnected,
        database: isDbConnected ? 'connected' : 'disconnected',
        timestamp: new Date().toISOString()
    });
});

const SERVER_BOOT_TIME = new Date().toISOString();
app.get('/api/version', (req, res) => {
    const isDbConnected = mongoose.connection.readyState === 1;
    res.json({
        service: 'codesrijan-api',
        environment: process.env.NODE_ENV || 'production',
        commit: process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || 'unknown',
        startedAt: SERVER_BOOT_TIME,
        database: isDbConnected ? 'connected' : 'disconnected'
    });
});

// Push Notification (FCM) Endpoints
app.post('/api/notifications/fcm-token', requireAuth, async (req, res) => {
    try {
        const { token } = req.body;
        if (!token || typeof token !== 'string') {
            return res.status(400).json({ success: false, message: 'Valid FCM token string is required.' });
        }
        await User.updateOne(
            { id: req.user.id },
            { $addToSet: { fcmTokens: token.trim() } }
        );
        res.json({ success: true, message: 'FCM token registered successfully.' });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Failed to register push token.' });
    }
});

app.delete('/api/notifications/fcm-token', requireAuth, async (req, res) => {
    try {
        const { token } = req.body;
        if (!token || typeof token !== 'string') {
            return res.status(400).json({ success: false, message: 'Valid FCM token string is required.' });
        }
        await User.updateOne(
            { id: req.user.id },
            { $pull: { fcmTokens: token.trim() } }
        );
        res.json({ success: true, message: 'FCM token deregistered successfully.' });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Failed to deregister push token.' });
    }
});

app.post('/api/notifications/test-self-push', requireAuth, async (req, res) => {
    try {
        const user = await User.findOne({ id: req.user.id }).lean();
        if (!user || !user.fcmTokens || user.fcmTokens.length === 0) {
            return res.status(400).json({ success: false, message: 'No registered push tokens found for current user.' });
        }
        const result = await sendPushNotification(user.fcmTokens, {
            title: 'CodeSrijan Test Notification',
            body: 'Push notifications are successfully linked to your account.',
            data: { url: '/dashboard', type: 'test' }
        });
        if (result.staleTokens && result.staleTokens.length > 0) {
            await User.updateOne(
                { id: req.user.id },
                { $pull: { fcmTokens: { $in: result.staleTokens } } }
            );
        }
        res.json({ success: true, result });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// --- Routes ---

// --- AUTHENTICATION & SECURITY (EPIC 5) ---
// Durable resend limits survive code replacement and pending-account recovery.
const rotateVerification = async (userId, tokenHash) => {
    const now = new Date();
    const current = await EmailVerification.findOne({ userId, usedAt: null }).sort({ createdAt: -1 });
    const fail = (retryAfter = 60) => { const error = new Error('Verification locked or resend limit reached. Please wait before requesting another code.'); error.status = 429; error.retryAfter = retryAfter; throw error; };
    if (!current) fail();
    if (current.lockedUntil > now) fail(Math.ceil((current.lockedUntil - now) / 1000));
    if (current.lastResendAt && now - current.lastResendAt < 60000) fail(Math.ceil((60000 - (now - current.lastResendAt)) / 1000));
    const windowStart = current.resendWindowStartedAt || current.createdAt;
    const freshWindow = now - windowStart >= 3600000;
    if (!freshWindow && current.resendCount >= 5) fail(Math.ceil((3600000 - (now - windowStart)) / 1000));
    const update = await EmailVerification.findOneAndUpdate({ _id: current._id, tokenHash: current.tokenHash, usedAt: null, lastResendAt: current.lastResendAt || null, lockedUntil: current.lockedUntil || null, attempts: current.attempts }, { $set: {
        tokenHash, expiresAt: new Date(now.getTime() + 15 * 60000), lastResendAt: now,
        resendCount: freshWindow ? 1 : (current.resendCount || 0) + 1, resendWindowStartedAt: freshWindow ? now : windowStart,
        ...(current.lockedUntil && current.lockedUntil <= now ? { attempts: 0, lockedUntil: null } : {})
    } }, { returnDocument: 'after' });
    if (!update) fail();
};

app.post('/api/auth/register', async (req, res) => {
    try {
        const { name, email, password, college, branch, year, handle } = req.body;
        const cleanHandle = handle ? String(handle).trim().replace(/^@/, '').toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_-]/g, '') : String(name || '').trim().toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_-]/g, '');
        
        // Strict input validation
        if (!name || !String(name).trim()) {
            return res.status(400).json({ message: "Full name is required." });
        }
        if (!email || !String(email).trim()) {
            return res.status(400).json({ message: "Email address is required." });
        }
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(String(email).trim())) {
            return res.status(400).json({ message: "Valid email address format is required." });
        }
        if (!password || typeof password !== 'string') {
            return res.status(400).json({ message: "Password is required." });
        }
        if (password.length < 8) {
            return res.status(400).json({ message: "Password must be at least 8 characters long." });
        }

        const normalizedEmail = String(email).toLowerCase().trim();
        const existing = await User.findOne({ email: normalizedEmail });

        if (existing) {
            if (existing.accountStatus === 'pending_verification') {
                // Pending account recovery: re-hash password, update academic profile, and re-issue fresh OTP
                existing.passwordHash = await bcrypt.hash(String(password), 10);
                existing.name = String(name).trim();
                if (college) existing.college = college;
                if (branch) existing.branch = branch;
                if (year) existing.year = year;

                // Generate cryptographically secure 6-digit OTP
                const code = crypto.randomInt(100000, 1000000).toString();
                const tokenHash = await bcrypt.hash(code, 10);

                await rotateVerification(existing.id, tokenHash);
                await existing.save();

                const sendResult = await sendVerificationEmail(normalizedEmail, code);
                if (!sendResult.success) {
                    console.warn(`[REGISTRATION] Account updated for ${normalizedEmail}, but email dispatch failed: ${sendResult.error}`);
                    return res.status(200).json({
                        message: "Account details updated. Email delivery encountered a temporary issue. You may request a resend.",
                        userId: existing.id,
                        emailDeliveryStatus: "failed",
                        emailDispatchFailed: true
                    });
                }

                return res.status(200).json({
                    message: "Verification passkey dispatched.",
                    userId: existing.id,
                    emailDeliveryStatus: "dispatched"
                });
            } else {
                return res.status(400).json({ message: "An active account with this email already exists. Please proceed to login." });
            }
        }

        const passwordHash = await bcrypt.hash(String(password), 10);

        // Public registration always provisions a student.
        const user = new User({
            id: `usr-${Date.now()}`,
            name: String(name).trim(),
            email: normalizedEmail,
            passwordHash,
            role: 'student',
            handle: cleanHandle,
            college: college || '',
            branch: branch || '',
            year: year || '',
            accountStatus: 'pending_verification'
        });
        await user.save();

        // Cryptographically secure 6-digit OTP
        const code = crypto.randomInt(100000, 1000000).toString();
        const tokenHash = await bcrypt.hash(code, 10);

        await EmailVerification.deleteMany({ userId: user.id });
        const verification = new EmailVerification({
            userId: user.id,
            tokenHash,
            expiresAt: new Date(Date.now() + 15 * 60000), // 15 mins
            attempts: 0,
            maxAttempts: 5,
            lastResendAt: new Date(),
            resendCount: 1
        });
        await verification.save();

        // Dispatch Verification Email via Resend HTTPS API
        const sendResult = await sendVerificationEmail(normalizedEmail, code);
        if (!sendResult.success) {
            console.warn(`[REGISTRATION] Account created for ${normalizedEmail}, but email dispatch failed: ${sendResult.error}`);
            return res.status(201).json({
                message: "Account created, but verification email could not be delivered immediately. Please use Resend Code on the next screen.",
                userId: user.id,
                emailDeliveryStatus: "failed",
                emailDispatchFailed: true
            });
        }

        res.status(201).json({
            message: "Account created. Verification passkey dispatched to your email.",
            userId: user.id,
            emailDeliveryStatus: "dispatched"
        });
    } catch (e) {
        console.error('[REGISTRATION ERROR]', e);
        res.status(e.status || 500).json({ message: e.status ? e.message : "Registration failed", ...(e.status === 429 ? { retryAfter: e.retryAfter } : {}) });
    }
});

app.put('/api/users/profile', requireAuth, async (req, res) => {
    try {
        const {
            name, handle, college, branch, year, bio, techStack,
            skills, specialization, github, linkedin, portfolio,
            phone, mobile, recruitmentStatus
        } = req.body;

        for (const [field, value] of [['GitHub', req.body.github], ['LinkedIn', req.body.linkedin], ['Portfolio', req.body.portfolio]]) {
            if (typeof value !== 'string' || !value.trim()) continue;
            let parsed;
            try { parsed = new URL(value.trim()); } catch { return res.status(400).json({ message: `${field} URL must be a valid absolute HTTP or HTTPS URL.` }); }
            if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
                return res.status(400).json({ message: `${field} URL must be a valid absolute HTTP or HTTPS URL.` });
            }
        }

        const updateFields = {};
        if (typeof name === 'string' && name.trim()) updateFields.name = name.trim();
        if (typeof handle === 'string' && handle.trim()) {
            const clean = handle.trim().replace(/^@/, '').toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_-]/g, '');
            if (clean) updateFields.handle = clean;
        }
        if (typeof college === 'string') updateFields.college = college.trim();
        if (typeof branch === 'string') updateFields.branch = branch.trim();
        if (typeof year === 'string') updateFields.year = year.trim();
        if (typeof bio === 'string') updateFields.bio = bio.trim();
        if (Array.isArray(techStack)) updateFields.techStack = techStack;
        if (Array.isArray(skills)) updateFields.skills = skills;
        if (typeof specialization === 'string') updateFields.specialization = specialization.trim();
        if (typeof github === 'string') updateFields.github = github.trim();
        if (typeof linkedin === 'string') updateFields.linkedin = linkedin.trim();
        if (typeof portfolio === 'string') updateFields.portfolio = portfolio.trim();
        if (typeof phone === 'string' || typeof mobile === 'string') {
            const ph = (phone || mobile || '').trim();
            updateFields.phone = ph;
            updateFields.mobile = ph;
        }
        if (['looking_for_team', 'open_to_invites', 'in_team', 'not_available'].includes(recruitmentStatus)) {
            updateFields.recruitmentStatus = recruitmentStatus;
        }

        const user = await User.findOneAndUpdate(
            { id: req.user.id },
            { $set: updateFields },
            { returnDocument: 'after' }
        );
        res.json(user);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/auth/resend-otp', async (req, res) => {
    try {
        const { userId, email } = req.body;
        const query = userId ? { id: userId } : { email: String(email).toLowerCase().trim() };
        const user = await User.findOne(query);
        
        // Generic response to mitigate email enumeration attacks
        if (!user) {
            return res.json({ 
                message: "If an unverified account exists for this identity, a fresh verification passkey has been dispatched." 
            });
        }

        if (user.accountStatus === 'active') {
            return res.status(400).json({ message: "Account is already verified and active. Please proceed to login." });
        }

        if (user.accountStatus !== 'pending_verification') return res.status(403).json({ message: 'Account is not eligible for verification.' });
        const code = crypto.randomInt(100000, 1000000).toString();
        const tokenHash = await bcrypt.hash(code, 10);
        await rotateVerification(user.id, tokenHash);

        // Dispatch via Resend HTTPS
        const sendResult = await sendVerificationEmail(user.email, code);
        if (!sendResult.success) {
            return res.status(200).json({ 
                message: "New verification code generated, but email delivery encountered an issue. Please try again shortly.",
                userId: user.id,
                emailDispatchFailed: true,
                emailDeliveryStatus: "failed"
            });
        }

        return res.json({ 
            message: "New 6-digit verification passkey dispatched to your email.", 
            userId: user.id,
            emailDeliveryStatus: "dispatched"
        });
    } catch (e) {
        console.error('[RESEND OTP ERROR]', e);
        return res.status(e.status || 500).json({ message: e.status ? e.message : "Failed to re-transmit verification code.", ...(e.status === 429 ? { retryAfter: e.retryAfter } : {}) });
    }
});

app.post(['/api/auth/verify-email', '/api/auth/otp/verify'], async (req, res) => {
    try {
        let { userId, email, code } = req.body;
        if (!userId && email) {
            const u = await User.findOne({ email: String(email).toLowerCase().trim() });
            if (u) userId = u.id;
        }
        if (!userId || !code) {
            return res.status(400).json({ message: "User ID and 6-digit verification code are required." });
        }

        const verification = await EmailVerification.findOne({ userId, usedAt: null }).sort({ createdAt: -1 });
        if (!verification) {
            return res.status(400).json({ message: "No active verification request found. Please request a new code." });
        }

        // Check expiration
        if (verification.expiresAt < new Date()) {
            return res.status(400).json({ message: "Verification passkey has expired. Please request a fresh code." });
        }

        // Check if session is locked
        if (verification.lockedUntil && verification.lockedUntil > new Date()) {
            const remainingLockSeconds = Math.ceil((verification.lockedUntil.getTime() - Date.now()) / 1000);
            return res.status(429).json({ 
                message: `Too many failed attempts. Verification locked for ${remainingLockSeconds} seconds.`,
                locked: true,
                retryAfter: remainingLockSeconds
            });
        }

        const normalizedCode = String(code).trim();
        const isValid = await bcrypt.compare(normalizedCode, verification.tokenHash);

        const eligible = { _id: verification._id, tokenHash: verification.tokenHash, usedAt: null, expiresAt: { $gt: new Date() }, attempts: { $lt: verification.maxAttempts }, $or: [{ lockedUntil: null }, { lockedUntil: { $lte: new Date() } }] };
        if (!isValid) {
            const failed = await EmailVerification.findOneAndUpdate(eligible, { $inc: { attempts: 1 } }, { returnDocument: 'after' });
            if (!failed || failed.attempts >= failed.maxAttempts) {
                await EmailVerification.updateOne({ _id: verification._id, tokenHash: verification.tokenHash, usedAt: null, attempts: { $gte: verification.maxAttempts } }, { $set: { lockedUntil: new Date(Date.now() + 10 * 60000) } });
                return res.status(429).json({ message: 'Maximum verification attempts exceeded. Request a new code after lockout.', locked: true, retryAfter: 600 });
            }
            return res.status(400).json({ message: 'Invalid verification code.', remainingAttempts: failed.maxAttempts - failed.attempts });
        }
        const consumed = await EmailVerification.findOneAndUpdate(eligible, { $set: { usedAt: new Date() } }, { returnDocument: 'after' });
        if (!consumed) return res.status(400).json({ message: 'Verification request was consumed, replaced, or locked. Please request a new code.' });

        const updatedUser = await User.findOneAndUpdate({ id: userId, accountStatus: 'pending_verification' }, {
            accountStatus: 'active',
            emailVerified: true,
            emailVerifiedAt: new Date()
        }, { returnDocument: 'after' });

        if (!updatedUser) {
            return res.status(404).json({ message: "User identity not found." });
        }

        // Dispatch Welcome Email asynchronously
        sendWelcomeEmail(updatedUser.email, updatedUser.name, updatedUser.role).catch(() => {});

        const sessionToken = crypto.randomBytes(32).toString('hex');
        const sessionTokenHash = crypto.createHash('sha256').update(sessionToken).digest('hex');
        const session = new Session({
            userId: updatedUser.id,
            sessionTokenHash,
            expiresAt: new Date(Date.now() + 24 * 60 * 60000)
        });
        await session.save();

        res.json({ 
            message: "Email verified successfully.",
            token: sessionToken,
            user: {
                id: updatedUser.id,
                name: updatedUser.name,
                email: updatedUser.email,
                role: updatedUser.role
            }
        });
    } catch (e) {
        console.error('[VERIFY EMAIL ERROR]', e);
        res.status(500).json({ message: "Verification failed." });
    }
});

app.post('/api/auth/login', async (req, res) => {
    try {
        const { email, password } = req.body;
        const normalizedEmail = String(email).toLowerCase();



        const user = await User.findOne({ email: normalizedEmail });
        if (!user) return res.status(401).json({ message: "Invalid matrix passkey or identity." });

        if (user.accountStatus === 'pending_verification') {
            return res.status(401).json({ message: "Please verify your email before logging in.", needsVerification: true, userId: user.id });
        }
        if (user.accountStatus === 'suspended') return res.status(403).json({ message: "Your CodeSrijan account is currently suspended. Please contact support." });
        if (user.accountStatus === 'disabled') return res.status(403).json({ message: "This CodeSrijan account is currently disabled." });

        if (!user.passwordHash || typeof password !== 'string') return res.status(401).json({ message: 'Invalid matrix passkey or identity.' });
        if (user.passwordHash) {
            const isValid = await bcrypt.compare(String(password), user.passwordHash);
            if (!isValid) return res.status(401).json({ message: "Invalid matrix passkey or identity." });
        }

        // Create Session Token mock
        const sessionToken = crypto.randomBytes(32).toString('hex');
        const sessionTokenHash = crypto.createHash('sha256').update(sessionToken).digest('hex');
        const session = new Session({
            userId: user.id,
            sessionTokenHash,
            expiresAt: new Date(Date.now() + 24 * 60 * 60000)
        });
        await session.save();

        // Return token and user
        res.json({ token: sessionToken, user });
    } catch (e) {
        res.status(500).json({ message: "Server fault during login." });
    }
});

app.get('/api/auth/me', requireAuth, (req, res) => {
    // Session verified via middleware - yield validated user context
    res.json({ user: req.user });
});

app.post('/api/auth/sessions/revoke', requireAuth, async (req, res) => {
    try {
        await Session.updateMany({ userId: req.user.id }, { revokedAt: new Date() });
        await disconnectUserSockets(req.user.id);
        res.json({ message: "All sessions terminated. Identity sealed." });
    } catch (e) {
        res.status(500).json({ message: "Failed to revoke sessions." });
    }
});

app.post('/api/auth/forgot-password', async (req, res) => {
    try {
        const { email } = req.body;
        const normalizedEmail = String(email).toLowerCase().trim();
        const user = await User.findOne({ email: normalizedEmail });

        if (!user) {
            // Silently succeed to prevent email enumeration
            return res.json({ message: "If an account exists, a reset instruction has been dispatched." });
        }

        // Clean up previous tokens
        await PasswordResetToken.deleteMany({ userId: user.id });

        // Generate reset token
        const resetTokenRaw = crypto.randomBytes(32).toString('hex');
        const tokenHash = await bcrypt.hash(resetTokenRaw, 5);

        const resetToken = new PasswordResetToken({
            userId: user.id,
            tokenHash,
            expiresAt: new Date(Date.now() + 60 * 60000) // 1 Hour
        });
        await resetToken.save();

        const frontendHost = process.env.FRONTEND_URL || 'https://codesrijan-nine.vercel.app';
        const resetLink = `${frontendHost}/auth/reset-password?token=${resetTokenRaw}&uid=${user.id}`;

        // Dispatch Email asynchronously via Resend HTTPS
        sendPasswordResetEmail(normalizedEmail, resetLink)
            .then(() => console.log(`[SECURE COMMS] Password reset email dispatched for ${normalizedEmail.split('@')[0].slice(0, 2)}***`))
            .catch(err => console.warn(`[RESEND FAULT] Password reset email failed: ${err.message}`));

        res.json({
            message: "If an account exists, a reset instruction has been dispatched."
        });
    } catch (e) {
        console.error('[FORGOT PASSWORD ERROR]', e);
        res.status(500).json({ message: "Reset initiation failed." });
    }
});

app.post('/api/auth/reset-password', async (req, res) => {
    try {
        const { userId, token, newPassword } = req.body;

        const resetRecord = await PasswordResetToken.findOne({ userId, usedAt: null }).sort({ createdAt: -1 });
        if (!resetRecord || resetRecord.expiresAt < new Date()) {
            return res.status(400).json({ message: "Invalid or expired reset token." });
        }

        const isValid = await bcrypt.compare(String(token), resetRecord.tokenHash);
        if (!isValid) return res.status(400).json({ message: "Invalid token payload." });

        const newPasswordHash = await bcrypt.hash(String(newPassword), 10);

        // Update user in Mongo
        const user = await User.findOneAndUpdate({ id: userId }, { passwordHash: newPasswordHash }, { returnDocument: 'after' });

        // Also update in Firebase Auth if available
        if (user?.email) {
            try {
                const { firebaseAdminApp } = await import('./middleware/auth.js');
                const { getAuth: getFbAuth } = await import('firebase-admin/auth');
                if (firebaseAdminApp) {
                    const fbAuth = getFbAuth(firebaseAdminApp);
                    const fbUser = await fbAuth.getUserByEmail(user.email).catch(() => null);
                    if (fbUser) {
                        await fbAuth.updateUser(fbUser.uid, { password: String(newPassword) });
                        console.log(`[FIREBASE SYNC] Updated password for Firebase user ${user.email}`);
                    }
                }
            } catch (fbErr) {
                console.warn('[FIREBASE SYNC WARNING]', fbErr.message);
            }
        }

        // Burn token
        resetRecord.usedAt = new Date();
        await resetRecord.save();

        // Revoke all existing sessions for security
        await Session.updateMany({ userId, revokedAt: null }, { revokedAt: new Date() });
        await disconnectUserSockets(userId);

        res.json({ message: "Password updated successfully. All previous sessions revoked." });
    } catch (e) {
        console.error('[RESET PASSWORD ERROR]', e);
        res.status(500).json({ message: "Reset operation failed.", error: e.message });
    }
});

// HACKATHONS (Public Catalog + Authenticated Admin Access)
export function registrationWindowState(startValue, endValue, now = new Date()) {
    if (startValue === undefined || startValue === null || endValue === undefined || endValue === null) return 'invalid';
    const start = new Date(startValue);
    const end = new Date(endValue);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start > end) return 'invalid';
    if (now < start) return 'not_started';
    if (now >= end) return 'closed';
    return 'open';
}

export function hackathonRegistrationState(hackathon, now = new Date()) {
    if (!hackathon) return 'invalid';
    const status = typeof hackathon.status === 'string' ? hackathon.status.toLowerCase().trim() : '';
    const isLegacyDemo = hackathon.id === 'hack-demo-2';
    const eventEnd = hackathon.endDate == null ? null : new Date(hackathon.endDate);
    if (eventEnd && Number.isFinite(eventEnd.getTime()) && now >= eventEnd) return 'closed';
    if (!isLegacyDemo && !['registration_open', 'active', 'upcoming'].includes(status)) return 'status_closed';
    return isLegacyDemo
        ? registrationWindowState(new Date(0), new Date('2100-01-01T00:00:00.000Z'), now)
        : registrationWindowState(hackathon.registrationStart, hackathon.registrationEnd, now);
}

export function hackathonLifecycleState(hackathon, now = new Date()) {
    if (!hackathon) return 'invalid';
    const status = typeof hackathon.status === 'string' ? hackathon.status.toLowerCase().trim() : '';
    if (hackathon.isArchived === true || status === 'archived') return 'archived';
    if (status === 'draft') return 'draft';
    if (status === 'cancelled' || status === 'canceled') return 'cancelled';
    if (status === 'completed') return 'completed';

    const start = hackathon.startDate == null ? null : new Date(hackathon.startDate);
    const end = hackathon.endDate == null ? null : new Date(hackathon.endDate);
    const startTime = start && Number.isFinite(start.getTime()) ? start.getTime() : null;
    const endTime = end && Number.isFinite(end.getTime()) ? end.getTime() : null;
    const nowTime = now instanceof Date ? now.getTime() : new Date(now).getTime();
    if (!Number.isFinite(nowTime) || startTime === null || endTime === null || endTime <= startTime) return 'invalid';
    if (endTime !== null && nowTime >= endTime) return 'completed';
    if (startTime !== null && nowTime >= startTime) return 'in_progress';
    return 'upcoming';
}

export function hackathonOperationsPhase(hackathon, now = new Date()) {
    if (!hackathon) return 'invalid';
    const nowTime = now instanceof Date ? now.getTime() : new Date(now).getTime();
    if (!Number.isFinite(nowTime)) return 'invalid';

    const endDate = hackathon.endDate == null ? null : new Date(hackathon.endDate);
    const endTime = endDate && Number.isFinite(endDate.getTime()) ? endDate.getTime() : null;
    if (endTime !== null && nowTime >= endTime) return 'concluded';

    const submissionDeadline = hackathon.submissionDeadline == null ? null : new Date(hackathon.submissionDeadline);
    const submissionTime = submissionDeadline && Number.isFinite(submissionDeadline.getTime()) ? submissionDeadline.getTime() : null;
    if (submissionTime !== null && nowTime >= submissionTime) return 'evaluating';

    const startDate = hackathon.startDate == null ? null : new Date(hackathon.startDate);
    const startTime = startDate && Number.isFinite(startDate.getTime()) ? startDate.getTime() : null;
    if (startTime !== null && nowTime >= startTime) return 'hacking';

    const registrationDeadlineValue = hackathon.registrationEnd ?? hackathon.registrationDeadline;
    const registrationDeadline = registrationDeadlineValue == null ? null : new Date(registrationDeadlineValue);
    const registrationTime = registrationDeadline && Number.isFinite(registrationDeadline.getTime()) ? registrationDeadline.getTime() : null;
    if (registrationTime !== null && nowTime >= registrationTime) return 'registration_closed';

    return 'registration_open';
}

export function hackathonRegistrationCutoff(hackathon) {
    if (!hackathon) return null;
    const registrationEnd = hackathon.registrationEnd == null ? null : new Date(hackathon.registrationEnd);
    const eventEnd = hackathon.endDate == null ? null : new Date(hackathon.endDate);
    const registrationEndTime = registrationEnd && Number.isFinite(registrationEnd.getTime()) ? registrationEnd.getTime() : null;
    const eventEndTime = eventEnd && Number.isFinite(eventEnd.getTime()) ? eventEnd.getTime() : null;
    if (registrationEndTime === null) return eventEndTime === null ? null : new Date(eventEndTime);
    if (eventEndTime === null) return new Date(registrationEndTime);
    return new Date(Math.min(registrationEndTime, eventEndTime));
}

async function getPublicProblemStatements(query = {}) {
    const problems = await ProblemStatement.find({
        ...query,
        isPublished: true,
        isLocked: { $ne: true }
    }).lean();
    const eventIds = [...new Set(problems.map(problem => problem.hackathonId).filter(Boolean))];
    const events = eventIds.length
        ? await Hackathon.find({ id: { $in: eventIds } }).select('id status isArchived problemRevealMode problemStatementsRevealed startDate').lean()
        : [];
    const releasedEventIds = new Set(events.filter(event => areProblemStatementsReleased(event)).map(event => event.id));
    return problems.filter(problem => !problem.hackathonId || releasedEventIds.has(problem.hackathonId));
}

export function resolveRegistrationPricing(hackathon) {
    const fee = hackathon?.fee;
    const entryType = hackathon?.entryType;
    const feeBasis = hackathon?.feeBasis || 'per_team';
    const currency = hackathon?.currency || 'INR';
    if (typeof fee !== 'number' || !Number.isFinite(fee) || fee < 0) {
        return { status: 'unavailable', reason: 'fee_missing_or_invalid' };
    }
    if (fee === 0) {
        return entryType === 'free'
            ? { status: 'free', amount: 0, feeBasis, currency }
            : { status: 'unavailable', reason: 'zero_fee_requires_explicit_free_type' };
    }
    if (entryType != null && !['paid', 'free'].includes(entryType)) {
        return { status: 'unavailable', reason: 'entry_type_invalid' };
    }
    if (currency !== 'INR') return { status: 'unavailable', reason: 'currency_missing_or_unsupported' };
    if (!['per_team', 'per_participant'].includes(feeBasis)) {
        return { status: 'unavailable', reason: 'fee_basis_missing_or_invalid' };
    }
    return { status: 'paid', amount: fee, feeBasis, currency };
}

const PUBLIC_HACKATHON_FIELDS = [
    'id', 'name', 'slug', 'description', 'theme', 'banner', 'bannerUrl', 'logo', 'venue',
    'startDate', 'endDate', 'registrationStart', 'registrationEnd', 'submissionDeadline',
    'teamSizeMin', 'teamSizeMax', 'status', 'entryType', 'participationType', 'fee',
    'feeBasis', 'currency', 'upiId', 'payeeName', 'qrImageUrl', 'paymentInstructions',
    'capacity', 'mode', 'amenities', 'problemRevealMode', 'problemStatementsRevealed', 'eligibleColleges',
    'eligibleBranches', 'eligibleAcademicYears', 'eligibilityRules', 'hackathonRules',
    'submissionRules', 'codeOfConduct', 'resultDate', 'evaluationDeadline'
];

function toPublicHackathon(hackathon, now = new Date()) {
    const source = typeof hackathon?.toObject === 'function' ? hackathon.toObject() : hackathon;
    const publicEvent = Object.fromEntries(PUBLIC_HACKATHON_FIELDS
        .filter((field) => source?.[field] !== undefined)
        .map((field) => [field, source[field]]));
    return {
        ...publicEvent,
        lifecycleState: hackathonLifecycleState(source, now),
        registrationWindowState: hackathonRegistrationState(source, now),
        registrationCutoff: hackathonRegistrationCutoff(source)
    };
}

app.get('/api/hackathons', async (req, res) => {
    try {
        // The response varies by role; prevent intermediaries from reusing an admin payload.
        res.setHeader('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
        const optionalUser = await resolveOptionalUser(req);
        const isAdmin = optionalUser?.role === 'admin';

        const filter = {};
        // CRITICAL VISIBILITY POLICY:
        // Authenticated administrators view the complete catalog (including drafts and archived records).
        // Public guests and participants view all active, upcoming, open-registration, in-progress, and concluded arenas.
        // Only draft and explicitly archived events are suppressed from public view.
        if (!isAdmin) {
            filter.status = { $nin: ['archived', 'draft'] };
            filter.isArchived = { $ne: true };
        }

        const hackathons = await Hackathon.find(filter).sort({ createdAt: -1 });
        if (isAdmin) return res.json(hackathons);
        const now = new Date();
        res.json(hackathons.map((event) => toPublicHackathon(event, now)));
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// Dedicated Administrator Catalog endpoint (guarantees unfiltered access for console management)
app.get('/api/admin/hackathons', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const hackathons = await Hackathon.find({}).sort({ createdAt: -1 });
        const now = new Date();
        res.json(hackathons.map((hackathon) => {
            const source = typeof hackathon?.toObject === 'function' ? hackathon.toObject() : hackathon;
            return {
                ...source,
                lifecycleState: hackathonLifecycleState(source, now),
                registrationWindowState: hackathonRegistrationState(source, now)
            };
        }));
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});
app.post('/api/hackathons', requireAuth, async (req, res) => {
    try {
        const isAdmin = req.user.role === 'admin';
        // Generate native ID
        // Only an authenticated administrator may provision a test event marker.
        const isExplicitTest = isAdmin && req.body.isTest === true;

        const hackathonId = isAdmin && typeof req.body.id === 'string' ? req.body.id : `hack-${Date.now()}`;
        const revealMode = req.body.problemRevealMode || 'manual';
        const isImmediate = revealMode === 'immediate';

        const hackathonData = {
            ...req.body,
            id: hackathonId,
            status: isAdmin ? (req.body.status || 'draft') : 'draft',
            mode: req.body.mode || 'online',
            amenities: Array.isArray(req.body.amenities) ? req.body.amenities : [],
            problemRevealMode: revealMode,
            problemStatementsRevealed: isImmediate,
            entryType: req.body.entryType || 'free',
            fee: req.body.entryType === 'paid' ? (Number(req.body.fee) || 0) : 0,
            feeBasis: req.body.feeBasis || 'per_team',
            currency: 'INR',
            upiId: req.body.upiId,
            payeeName: req.body.payeeName,
            qrImageUrl: req.body.qrImageUrl,
            paymentInstructions: req.body.paymentInstructions,
            institutionName: req.body.institutionName,
            coordinatorEmail: req.body.coordinatorEmail || req.user.email,
            coordinatorName: req.body.coordinatorName || req.user.name,
            coordinatorPhone: req.body.coordinatorPhone,
            createdBy: req.user.id,
            isTest: isExplicitTest
        };

        // Server-side validation
        if (!hackathonData.name || !hackathonData.registrationStart || !hackathonData.registrationEnd) {
            return res.status(400).json({ message: "Bad Request: Missing critical dates or nomenclature." });
        }

        const hackathon = new Hackathon(hackathonData);
        await hackathon.save();

        // Create linked problem statements if provided in the hosting request
        if (Array.isArray(req.body.problemStatements) && req.body.problemStatements.length > 0) {
            for (let i = 0; i < req.body.problemStatements.length; i++) {
                const ps = req.body.problemStatements[i];
                if (ps && ps.title) {
                    await ProblemStatement.create({
                        id: `ps-${Date.now()}-${i}-${Math.random().toString(36).substr(2, 4)}`,
                        hackathonId: hackathon.id,
                        title: ps.title,
                        slug: ps.slug || ps.title.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
                        domain: ps.track || ps.domain || 'General',
                        difficulty: ps.difficulty || 'medium',
                        description: ps.description || ps.title,
                        fullDescription: ps.fullDescription || ps.description || ps.title,
                        requirements: Array.isArray(ps.requirements) ? ps.requirements : (ps.requirements ? [ps.requirements] : []),
                        pdfUrl: ps.attachmentUrl || ps.pdfUrl,
                        attachmentUrl: ps.attachmentUrl || ps.pdfUrl,
                        isPublished: isImmediate,
                        isLocked: !isImmediate,
                        createdBy: req.user.id
                    }).catch(err => console.error("Problem statement creation fault:", err));
                }
            }
        }

        // Notify admins and CodeSrijan email if created as a proposal by student/organizer
        if (!isAdmin) {
            const adminUsers = await User.find({ role: 'admin' });
            for (const adm of adminUsers) {
                await Notification.create({
                    id: `notif-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
                    userId: adm.id,
                    type: 'system',
                    title: 'New Hackathon Proposal Submitted',
                    message: `Coordinator ${hackathonData.coordinatorName || req.user.name} from "${hackathonData.institutionName || 'Campus'}" submitted "${hackathonData.name}" (${hackathonData.mode.toUpperCase()}).`,
                    referenceType: 'hackathon',
                    referenceId: hackathon.id,
                    isRead: false
                }).catch(() => {});
            }
            sendHostEventNotificationEmail(hackathon, req.user).catch((err) => {
                console.error('Host event email notification failed:', err?.message || err);
            });
        }

        res.json(hackathon);
    } catch (e) {
        res.status(500).json({ message: "Failed to create hackathon: " + e.message });
    }
});

app.post('/api/hackathons/host-request', async (req, res) => {
    try {
        const viewer = await resolveOptionalUser(req);
        const coordinatorEmail = String(req.body?.coordinatorEmail || viewer?.email || '').trim();
        if (!req.body?.name || !req.body?.registrationStart || !req.body?.registrationEnd || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(coordinatorEmail)) {
            return res.status(400).json({ message: "Missing required event name, dates, or valid coordinator email." });
        }

        const teamSizeMin = Number(req.body?.teamSizeMin ?? 1);
        const teamSizeMax = Number(req.body?.teamSizeMax ?? 4);
        if (!Number.isFinite(teamSizeMin) || !Number.isFinite(teamSizeMax) || teamSizeMin < 1 || teamSizeMax < teamSizeMin) {
            return res.status(400).json({ message: "Squad min operatives must be at least 1 and cannot exceed max operatives." });
        }

        if (req.body?.entryType === 'paid') {
            if (!Number(req.body?.fee) || Number(req.body.fee) <= 0 || !String(req.body?.upiId || '').trim() || !String(req.body?.qrImageUrl || '').trim()) {
                return res.status(400).json({ message: "Paid hackathons require a positive fee, merchant UPI ID, and uploaded UPI QR code." });
            }
        }

        const hackathonId = `hack-${Date.now()}`;
        const revealMode = req.body.problemRevealMode || 'manual';
        const isImmediate = revealMode === 'immediate';
        const hackathonData = {
            ...req.body,
            id: hackathonId,
            status: 'draft',
            mode: req.body.mode || 'online',
            amenities: Array.isArray(req.body.amenities) ? req.body.amenities : [],
            problemRevealMode: revealMode,
            problemStatementsRevealed: isImmediate,
            entryType: req.body.entryType || 'free',
            fee: req.body.entryType === 'paid' ? (Number(req.body.fee) || 0) : 0,
            feeBasis: req.body.feeBasis || 'per_team',
            currency: 'INR',
            institutionName: req.body.institutionName,
            coordinatorEmail,
            coordinatorName: req.body.coordinatorName || viewer?.name || 'Event Coordinator',
            coordinatorPhone: req.body.coordinatorPhone,
            createdBy: viewer?.id || 'public-host-request',
            isTest: false
        };

        const hackathon = new Hackathon(hackathonData);
        await hackathon.save();

        if (Array.isArray(req.body.problemStatements) && req.body.problemStatements.length > 0) {
            for (let i = 0; i < req.body.problemStatements.length; i++) {
                const ps = req.body.problemStatements[i];
                if (ps && ps.title) {
                    await ProblemStatement.create({
                        id: `ps-${Date.now()}-${i}-${Math.random().toString(36).substr(2, 4)}`,
                        hackathonId: hackathon.id,
                        title: ps.title,
                        slug: ps.slug || ps.title.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
                        domain: ps.track || ps.domain || 'General',
                        difficulty: ps.difficulty || 'medium',
                        description: ps.description || ps.title,
                        fullDescription: ps.fullDescription || ps.description || ps.title,
                        requirements: Array.isArray(ps.requirements) ? ps.requirements : (ps.requirements ? [ps.requirements] : []),
                        pdfUrl: ps.attachmentUrl || ps.pdfUrl,
                        attachmentUrl: ps.attachmentUrl || ps.pdfUrl,
                        isPublished: isImmediate,
                        isLocked: !isImmediate,
                        createdBy: viewer?.id || 'public-host-request'
                    }).catch(err => console.error("Problem statement creation fault:", err));
                }
            }
        }

        const adminUsers = await User.find({ role: 'admin' });
        for (const adm of adminUsers) {
            await Notification.create({
                id: `notif-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
                userId: adm.id,
                type: 'system',
                title: 'New Hackathon Proposal Submitted',
                message: `Coordinator ${hackathonData.coordinatorName} from "${hackathonData.institutionName || 'Campus'}" submitted "${hackathonData.name}" (${hackathonData.mode.toUpperCase()}).`,
                referenceType: 'hackathon',
                referenceId: hackathon.id,
                isRead: false
            }).catch(() => {});
        }

        // Dispatch notification email asynchronously so SMTP latency never blocks or times out the HTTP response.
        sendHostEventNotificationEmail(hackathon, viewer || {
            name: hackathonData.coordinatorName,
            email: coordinatorEmail
        }).then((result) => {
            if (!result?.success) {
                console.error("Host request email delivery failed:", result?.error || 'Unknown email failure');
            }
        }).catch((err) => {
            console.error("Host request email dispatch failed:", err?.message || err);
        });

        res.status(201).json({ ...hackathon.toObject(), emailQueued: true });
    } catch (e) {
        res.status(500).json({ message: "Failed to submit host request: " + e.message });
    }
});

app.get('/api/hackathons/active', async (req, res) => {
    // Means the event is running now; upcoming/registration events are exposed separately.
    const now = new Date();
    const candidates = await Hackathon.find({ status: { $nin: ['draft', 'cancelled', 'canceled', 'archived'] }, isArchived: { $ne: true }, isTest: { $ne: true } })
        .sort({ startDate: 1, createdAt: -1 })
        .lean();
    const hackathon = candidates.find((event) => hackathonLifecycleState(event, now) === 'in_progress');
    if (!hackathon) return res.status(404).json({ message: "No active hackathon is currently available." });
    res.json(toPublicHackathon(hackathon, now));
});

app.get('/api/hackathons/featured', async (_req, res) => {
    const now = new Date();
    const candidates = await Hackathon.find({ status: { $nin: ['draft', 'cancelled', 'canceled', 'archived'] }, isArchived: { $ne: true }, isTest: { $ne: true } })
        .sort({ startDate: 1, createdAt: -1 })
        .lean();
    const featured = candidates.find((event) => ['upcoming', 'in_progress'].includes(hackathonLifecycleState(event, now)) && hackathonRegistrationState(event, now) === 'open')
        || candidates.find((event) => hackathonLifecycleState(event, now) === 'upcoming' && hackathonRegistrationState(event, now) === 'not_started')
        || candidates[candidates.length - 1];
    if (!featured) return res.status(204).send();
    res.json(toPublicHackathon(featured, now));
});

app.get('/api/hackathons/:id', async (req, res) => {
    // The response varies by role; prevent intermediaries from reusing an admin payload.
    res.setHeader('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
    const hackathon = await Hackathon.findOne({ id: req.params.id });
    if (!hackathon) return res.status(404).json({ message: "No hackathons have been created yet or matching ID not found." });
    const viewer = await resolveOptionalUser(req);
    const isAdmin = viewer?.role === 'admin';
    if (hackathon.status === 'draft' && !isAdmin) return res.status(403).json({ message: "Access forbidden." });
    res.json(isAdmin ? hackathon : toPublicHackathon(hackathon, new Date()));
});

app.put('/api/hackathons/:id', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const dataToUpdate = { ...req.body };
        delete dataToUpdate._id;
        delete dataToUpdate.id;
        const hackathon = await Hackathon.findOneAndUpdate({ id: req.params.id }, dataToUpdate, { returnDocument: 'after' });
        if (!hackathon) return res.status(404).json({ message: "Hackathon not found." });
        res.json(hackathon);
    } catch (e) {
        res.status(500).json({ message: "Failed to update hackathon: " + e.message });
    }
});

app.delete('/api/hackathons/:id', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        await Hackathon.findOneAndDelete({ id: req.params.id });
        res.json({ message: "Hackathon deleted successfully." });
    } catch (e) {
        res.status(500).json({ message: "Failed to delete: " + e.message });
    }
});

// State Machine Handlers
const changeHackathonState = async (id, userId, newState, validPreviousStates, res) => {
    try {
        const hackathon = await Hackathon.findOne({ id });
        if (!hackathon) return res.status(404).json({ message: "Hackathon not found." });

        hackathon.status = newState;
        await hackathon.save();

        res.json(hackathon);
    } catch (e) {
        res.status(500).json({ message: "Failed to change state: " + e.message });
    }
};

app.post('/api/hackathons/:id/publish', requireAuth, requireRole(['admin']), (req, res) =>
    changeHackathonState(req.params.id, req.user.id, 'registration_open', null, res)
);
app.post('/api/hackathons/:id/unpublish', requireAuth, requireRole(['admin']), (req, res) =>
    changeHackathonState(req.params.id, req.user.id, 'draft', null, res)
);
app.post('/api/hackathons/:id/open-registration', requireAuth, requireRole(['admin']), (req, res) =>
    changeHackathonState(req.params.id, req.user.id, 'registration_open', null, res)
);
app.post('/api/hackathons/:id/close-registration', requireAuth, requireRole(['admin']), (req, res) =>
    changeHackathonState(req.params.id, req.user.id, 'registration_closed', null, res)
);
app.post('/api/hackathons/:id/open-submissions', requireAuth, requireRole(['admin']), (req, res) =>
    changeHackathonState(req.params.id, req.user.id, 'submission_open', null, res)
);
app.post('/api/hackathons/:id/close-submissions', requireAuth, requireRole(['admin']), (req, res) =>
    changeHackathonState(req.params.id, req.user.id, 'evaluation', null, res)
);
app.post('/api/hackathons/:id/complete', requireAuth, requireRole(['admin']), (req, res) =>
    changeHackathonState(req.params.id, req.user.id, 'completed', null, res)
);

// --- PROBLEM STATEMENT REVEAL DIRECTIVES (ADMIN CONTROLS) ---
app.patch('/api/admin/hackathons/:id/reveal-problems', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const hackathon = await Hackathon.findOneAndUpdate(
            { id: req.params.id },
            { problemStatementsRevealed: true },
            { returnDocument: 'after' }
        );
        if (!hackathon) return res.status(404).json({ message: "Hackathon not found." });

        await ProblemStatement.updateMany(
            { hackathonId: req.params.id },
            { isPublished: true, isLocked: false }
        );

        // Notify participants
        const regs = await Registration.find({ hackathonId: req.params.id });
        const userIds = Array.from(new Set(regs.map(r => r.userId)));
        for (const uid of userIds) {
            await Notification.create({
                id: `notif-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
                userId: uid,
                type: 'system',
                title: '🚨 PROBLEM STATEMENTS UNLOCKED!',
                message: `The problem statements for "${hackathon.name}" have been officially revealed by administrators. Choose your track now!`,
                referenceType: 'hackathon',
                referenceId: hackathon.id,
                isRead: false
            }).catch(() => {});
        }

        await logAdminActivity(req, {
            action: 'REVEAL_PROBLEMS',
            entityType: 'HACKATHON',
            entityId: hackathon.id,
            description: `Revealed problem statements for hackathon "${hackathon.name || hackathon.id}"`
        });

        res.json({ success: true, hackathon, message: "Problem statements successfully revealed to all participants." });
    } catch (e) {
        res.status(500).json({ message: "Failed to reveal problem statements: " + e.message });
    }
});

app.patch('/api/admin/hackathons/:id/hide-problems', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const hackathon = await Hackathon.findOneAndUpdate(
            { id: req.params.id },
            { problemStatementsRevealed: false },
            { returnDocument: 'after' }
        );
        if (!hackathon) return res.status(404).json({ message: "Hackathon not found." });

        await ProblemStatement.updateMany(
            { hackathonId: req.params.id },
            { isPublished: false, isLocked: true }
        );

        await logAdminActivity(req, {
            action: 'HIDE_PROBLEMS',
            entityType: 'HACKATHON',
            entityId: hackathon.id,
            description: `Classified and hid problem statements for hackathon "${hackathon.name || hackathon.id}"`
        });

        res.json({ success: true, hackathon, message: "Problem statements classified and locked." });
    } catch (e) {
        res.status(500).json({ message: "Failed to hide problem statements: " + e.message });
    }
});

// REGISTRATIONS & PAID HACKATHON WORKFLOW
app.post('/api/hackathons/:id/register', requireAuth, requireRole(['student']), async (req, res) => {
    let requiresMongoTransaction = false;
    try {
        const hackathonId = req.params.id;
        const userId = req.user.id;
        const { college, branch, year, type = 'team', teamId } = req.body;

        // 1. Verify Hackathon Exists and is accepting registrations
        const hackathon = await Hackathon.findOne({ id: hackathonId });
        if (!hackathon) return res.status(404).json({ message: "Hackathon not found." });

        // Resolve authoritative pricing before any registration or team-lock side effects.
        // A stale entryType must never turn a configured positive fee into free entry.
        const pricing = resolveRegistrationPricing(hackathon);
        if (pricing.status === 'unavailable') {
            return res.status(409).json({ message: "Event fee configuration is incomplete or inconsistent. Contact the event organizer before registering." });
        }
        const configuredFee = pricing.amount;
        const configuredFeeBasis = pricing.feeBasis;
        const configuredCurrency = pricing.currency;

        const now = new Date();
        const windowState = hackathonRegistrationState(hackathon, now);
        if (windowState === 'status_closed') {
            return res.status(403).json({ message: `Registration is currently closed for this event (Status: ${hackathon.status}).` });
        }

        // 2. Validate Time Window
        if (windowState === 'invalid') {
            return res.status(403).json({ message: "Registration schedule is missing or invalid. Contact the event organizer." });
        }
        if (windowState === 'not_started') return res.status(403).json({ message: "Registration window has not started yet." });
        if (windowState === 'closed') return res.status(403).json({ message: "Registration deadline has passed." });

        // 3. User Activation Pre-Check
        if (req.user.accountStatus !== 'active' || !req.user.emailVerified) {
            return res.status(403).json({ message: "Your identity matrix is unverified. Validate email to unlock registrations." });
        }

        // 4. Check for Existing Registration & 1 Active Hackathon Limit
        // Enforce restriction if previous hackathon withdrawal is recorded
        const withdrawalReg = await Registration.findOne({
            $or: [
                { userId: req.user.id },
                { 'rosterMembers.userId': req.user.id },
                ...(req.user.teamId ? [{ teamId: req.user.teamId }] : [])
            ],
            $or: [
                { status: 'withdrawn' },
                { refundRequested: true }
            ]
        }).sort({ updatedAt: -1 });

        if (withdrawalReg) {
            const withEvent = await Hackathon.findOne({ id: withdrawalReg.hackathonId });
            return res.status(403).json({ 
                message: `Your withdrawal from "${withEvent?.name || withdrawalReg.hackathonId}" is on record. Under event protocol, you cannot enroll in another hackathon while your withdrawal is active or pending clearance.` 
            });
        }

        const existingReg = await Registration.findOne({ hackathonId, userId });
        if (existingReg) {
            return res.status(409).json({ message: "Duplicate record: This operative is already registered for this event.", registration: existingReg });
        }

        // Enforce 1 active hackathon at a time limit
        const activeOtherReg = await Registration.findOne({
            hackathonId: { $ne: hackathonId },
            $or: [
                { userId: req.user.id },
                { 'rosterMembers.userId': req.user.id },
                ...(req.user.teamId ? [{ teamId: req.user.teamId }] : [])
            ],
            status: { $in: ['registered', 'confirmed', 'active', 'payment_under_review', 'verified', 'awaiting_payment_proof'] }
        });
        if (activeOtherReg) {
            const otherHack = await Hackathon.findOne({ id: activeOtherReg.hackathonId });
            return res.status(400).json({ 
                message: `You can only participate in 1 hackathon at a time. Currently registered for "${otherHack?.name || activeOtherReg.hackathonId}". Complete or withdraw from that hackathon first.` 
            });
        }

        // If operative is enlisted in a squad, they cannot register solo; only squad leader can register squad
        if (req.user.teamId && type !== 'team') {
            return res.status(403).json({ message: "Operative is enlisted in a squad. Only the designated Squad Leader is authorized to register the squad for this event." });
        }

        // 5. Handle Team vs Solo Registration
        let targetTeam = null;
        let targetTeamRosterIds = [];
        let rosterMembers = [];
        const isPaid = pricing.status === 'paid';
        let feeAmount = 0;
        const feeBasis = configuredFeeBasis;

        if (type === 'team') {
            const resolvedTeamId = teamId || req.user.teamId;
            if (!resolvedTeamId) {
                return res.status(400).json({ message: "Team ID required for team registration. Create or join a squad first." });
            }

            targetTeam = await Team.findOne({ id: resolvedTeamId });
            if (!targetTeam) return res.status(404).json({ message: "Designated squad not found." });

            if (targetTeam.leaderId !== userId) {
                return res.status(403).json({ message: "Only the squad leader is authorized to register the squad for this hackathon." });
            }

            // Check min/max team size constraints (allow solo operatives / 1-member squads)
            const allMemberIds = [...new Set([targetTeam.leaderId, ...(targetTeam.memberIds || [])])];
            targetTeamRosterIds = allMemberIds;
            const totalMembers = allMemberIds.length;
            const minSize = Math.min(hackathon.teamSizeMin ?? 1, 1);
            const maxSize = hackathon.teamSizeMax || 6;
            if (totalMembers < minSize) {
                return res.status(400).json({ message: `Squad size must be at least ${minSize} operatives (Current: ${totalMembers}).` });
            }
            if (totalMembers > maxSize) {
                return res.status(400).json({ message: `Squad size exceeds hackathon maximum of ${maxSize} operatives (Current: ${totalMembers}).` });
            }

            // Verify all squad members are active and verified
            const memberDocs = await User.find({ id: { $in: allMemberIds } });
            if (memberDocs.length !== allMemberIds.length) {
                return res.status(400).json({ message: 'Squad roster contains missing accounts. Reconcile the roster before registering.' });
            }
            
            for (const m of memberDocs) {
                if (m.accountStatus !== 'active' || !m.emailVerified) {
                    return res.status(403).json({ message: `Squad member ${m.name || m.email} has an unverified identity. All members must verify email before hackathon registration.` });
                }
                rosterMembers.push({
                    userId: m.id,
                    name: m.name || 'Operative',
                    email: m.email,
                    college: m.college || college,
                    role: m.id === targetTeam.leaderId ? 'leader' : 'member'
                });
            }

            // Calculate Authoritative Backend Fee
            if (isPaid) {
                if (feeBasis === 'per_participant') {
                    feeAmount = configuredFee * totalMembers;
                } else {
                    feeAmount = configuredFee;
                }
            }

            const isEventTest = Boolean(hackathon.isTest || (hackathonId && hackathonId.startsWith('qa-')));
            // Guard: Ensure no squad member has an active submitted or verified solo registration with financial proof
            const activeMemberSolo = await Registration.findOne({
                hackathonId,
                userId: { $in: allMemberIds },
                type: 'solo',
                $or: [
                    { paymentStatus: { $in: ['verified', 'payment_under_review'] } },
                    { transactionReference: { $exists: true, $nin: [null, ''] } },
                    { paymentProofUrl: { $exists: true, $nin: [null, ''] } }
                ]
            });
            if (activeMemberSolo) {
                return res.status(409).json({ 
                    message: "A squad member already has a verified or submitted solo registration with active payment proof for this event. Reconcile existing registrations before squad entry." 
                });
            }

        } else {
            // Solo Registration
            rosterMembers = [{
                userId: req.user.id,
                name: req.user.name,
                email: req.user.email,
                college: college || req.user.college,
                role: 'solo'
            }];

            if (isPaid) {
                feeAmount = configuredFee;
            }
        }

        const isEventTest = Boolean(hackathon.isTest || (hackathonId && hackathonId.startsWith('qa-')));

        // Determine Initial Statuses
        const status = isPaid ? 'awaiting_payment_proof' : 'registered';
        const paymentStatus = isPaid ? 'pending_proof' : 'not_required';

        // 6. Create Registration Document
        const registration = new Registration({
            id: `reg-${Date.now()}`,
            hackathonId,
            userId,
            registrationNumber: `REG-${Math.floor(100000 + Math.random() * 900000)}`,
            college: college || req.user.college,
            branch: branch || req.user.branch,
            year: year || req.user.year,
            type,
            teamId: targetTeam ? targetTeam.id : undefined,
            rosterLocked: targetTeam ? true : false,
            rosterMembers,
            entryType: isPaid ? 'paid' : 'free',
            feeAmount,
            feeBasis,
            currency: configuredCurrency,
            paymentStatus,
            status,
            verifiedAt: isPaid ? undefined : new Date(),
            isTest: isEventTest
        });

        if (type === 'solo') {
            requiresMongoTransaction = true;
            // The reservation and registration are in separate collections.
            // Commit them in one Mongo transaction so an expired/replaced
            // lease can never be followed by a stale registration write.
            const registrationReservationId = crypto.randomUUID();
            let leaseConflict = false;
            try {
                await mongoose.connection.transaction(async (session) => {
                    const now = new Date();
                    const reservation = await User.updateOne({
                        id: userId,
                        $and: [
                            { $or: [{ teamId: { $exists: false } }, { teamId: null }, { teamId: '' }] },
                            { $or: [
                                { activeRegistrationReservationExpiresAt: { $exists: false } },
                                { activeRegistrationReservationExpiresAt: null },
                                { activeRegistrationReservationExpiresAt: { $lte: now } }
                            ] }
                        ]
                    }, { $set: {
                        activeRegistrationReservationId: registrationReservationId,
                        activeRegistrationReservationExpiresAt: new Date(now.getTime() + 2 * 60 * 1000)
                    } }, { session });
                    if (reservation.modifiedCount !== 1) {
                        leaseConflict = true;
                        const error = new Error('Registration lease or squad membership changed.');
                        error.code = 'REGISTRATION_LEASE_CONFLICT';
                        throw error;
                    }

                    // The earlier eligibility check can be stale while this
                    // request waits for the user's reservation document.
                    const duplicate = await Registration.exists({ hackathonId, userId }).session(session);
                    if (duplicate) {
                        const error = new Error('Duplicate registration.');
                        error.code = 11000;
                        throw error;
                    }
                    await registration.save({ session });

                    // Recheck the fenced owner at the transaction's final
                    // application write boundary. If the lease expired while
                    // persistence was delayed, abort the whole transaction.
                    const stillOwnsLease = await User.exists({
                        id: userId,
                        activeRegistrationReservationId: registrationReservationId,
                        activeRegistrationReservationExpiresAt: { $gt: new Date() },
                        $or: [{ teamId: { $exists: false } }, { teamId: null }, { teamId: '' }]
                    }).session(session);
                    if (!stillOwnsLease) {
                        leaseConflict = true;
                        const error = new Error('Registration lease expired or was replaced before commit.');
                        error.code = 'REGISTRATION_LEASE_CONFLICT';
                        throw error;
                    }
                });
            } finally {
                // This token-scoped cleanup cannot clear a later owner's lease.
                await User.updateOne({ id: userId, activeRegistrationReservationId: registrationReservationId }, {
                    $unset: { activeRegistrationReservationId: '', activeRegistrationReservationExpiresAt: '' }
                }).catch(() => {});
            }
            if (leaseConflict) return res.status(409).json({ message: "Your squad membership changed or a registration is already in progress. Reload and try again." });
        } else if (targetTeam) {
            // Lock the exact roster and create its registration atomically.
            // A join that commits after the initial roster read changes the
            // Team document and makes this compare-and-set fail; a join that
            // starts after this lock cannot pass its isLocked predicate.
            requiresMongoTransaction = true;
            let teamLockConflict = false;
            try {
                await mongoose.connection.transaction(async (session) => {
                    const activeMemberSolo = await Registration.exists({
                        hackathonId,
                        userId: { $in: targetTeamRosterIds },
                        type: 'solo',
                        $or: [
                            { paymentStatus: { $in: ['verified', 'payment_under_review'] } },
                            { transactionReference: { $exists: true, $nin: [null, ''] } },
                            { paymentProofUrl: { $exists: true, $nin: [null, ''] } }
                        ]
                    }).session(session);
                    if (activeMemberSolo) {
                        const error = new Error('A squad member has an active solo registration.');
                        error.code = 'TEAM_REGISTRATION_ACTIVE_SOLO';
                        throw error;
                    }
                    const lockedTeam = await Team.findOneAndUpdate({
                        id: targetTeam.id,
                        leaderId: targetTeam.leaderId,
                        isLocked: { $ne: true },
                        memberIds: { $all: targetTeamRosterIds, $size: targetTeamRosterIds.length }
                    }, { $set: {
                        isLocked: true,
                        lockedForHackathonId: hackathonId,
                        hackathonId,
                        ...(isEventTest ? { isTest: true } : {})
                    } }, { returnDocument: 'after', session });
                    if (!lockedTeam) {
                        teamLockConflict = true;
                        const error = new Error('Squad roster changed before registration.');
                        error.code = 'TEAM_REGISTRATION_ROSTER_CONFLICT';
                        throw error;
                    }
                    // Delete only genuine, unsubmitted solo placeholders after
                    // the lock succeeds, with the registration write itself.
                    await Registration.deleteMany({
                        hackathonId,
                        userId: { $in: targetTeamRosterIds },
                        type: 'solo',
                        paymentStatus: { $in: ['pending_proof', 'not_required'] },
                        status: { $nin: ['verified', 'payment_under_review'] },
                        $and: [
                            { $or: [{ transactionReference: { $exists: false } }, { transactionReference: null }, { transactionReference: '' }] },
                            { $or: [{ paymentProofUrl: { $exists: false } }, { paymentProofUrl: null }, { paymentProofUrl: '' }] }
                        ]
                    }, { session });
                    const duplicate = await Registration.exists({ hackathonId, userId }).session(session);
                    if (duplicate) {
                        const error = new Error('Duplicate registration.');
                        error.code = 11000;
                        throw error;
                    }
                    await registration.save({ session });
                });
            } catch (error) {
                if (isMongoTransactionUnavailable(error)) {
                    return res.status(503).json({ message: "Team registration is temporarily unavailable because the database does not support the required transaction." });
                }
                if (error.code === 'TEAM_REGISTRATION_ROSTER_CONFLICT' || teamLockConflict) {
                    return res.status(409).json({ message: "The squad roster changed during registration. Reload and try again." });
                }
                if (error.code === 'TEAM_REGISTRATION_ACTIVE_SOLO') {
                    return res.status(409).json({ message: "A squad member has an active solo registration. Reconcile that registration before registering the squad." });
                }
                throw error;
            }
        } else {
            await registration.save();
        }
        res.json({ success: true, registration });
    } catch (e) {
        if (requiresMongoTransaction && isMongoTransactionUnavailable(e)) {
            return res.status(503).json({ message: "Solo registration is temporarily unavailable because the database does not support the required transaction." });
        }
        if (e.code === 'REGISTRATION_LEASE_CONFLICT') {
            return res.status(409).json({ message: "Your squad membership changed or a registration is already in progress. Reload and try again." });
        }
        if (e.code === 11000) {
            return res.status(409).json({ message: "Duplicate record: This operative is already registered for this event." });
        }
        res.status(500).json({ message: "Registration failed.", error: e.message });
    }
});

// SUBMIT PAYMENT PROOF (UTR & GRIDFS PRIVATE RECEIPT ATTACHMENT)
app.post('/api/hackathons/:id/payment-proof', requireAuth, requireRole(['student']), async (req, res) => {
    let uploadedFileId = null;
    try {
        const hackathonId = req.params.id;
        const userId = req.user.id;
        const { transactionReference, paymentProofUrl } = req.body;

        // 1. Validate Transaction Reference / UTR format
        if (!transactionReference || typeof transactionReference !== 'string') {
            return res.status(400).json({ message: "Transaction reference / UTR is required." });
        }
        const cleanUtr = transactionReference.trim();
        if (cleanUtr.length < 6 || cleanUtr.length > 64) {
            return res.status(400).json({ message: "Transaction reference / UTR must be between 6 and 64 characters." });
        }
        if (!/^[A-Za-z0-9_\-\.]+$/.test(cleanUtr)) {
            return res.status(400).json({ message: "Transaction reference / UTR contains invalid characters." });
        }

        // 2. Validate Payment Proof Attachment Format and Magic Bytes
        if (!paymentProofUrl || typeof paymentProofUrl !== 'string') {
            return res.status(400).json({ message: "Payment proof attachment (screenshot or receipt image) is required." });
        }

        if (!paymentProofUrl.startsWith('data:')) {
            return res.status(400).json({ message: "Payment proof must be a valid image data URI (JPEG, PNG, WebP)." });
        }

        const validatedProof = validatePaymentProofFile(paymentProofUrl);
        if (!validatedProof.valid) {
            return res.status(validatedProof.statusCode || 400).json({ message: validatedProof.error });
        }

        // 3. Locate Registration for this hackathon and student/team BEFORE storage mutation
        let registration = await Registration.findOne({
            hackathonId,
            $or: [
                { userId },
                { 'rosterMembers.userId': userId },
                ...(req.user.teamId ? [{ teamId: req.user.teamId }] : [])
            ]
        });

        if (!registration) {
            return res.status(404).json({ message: "No registration record found for this hackathon. Please enroll first." });
        }

        if (registration.paymentStatus === 'verified' || registration.status === 'registered') {
            return res.status(400).json({ message: "This registration has already been verified and confirmed as paid." });
        }

        if (registration.paymentStatus === 'payment_under_review') {
            return res.status(400).json({ message: "Payment proof has already been submitted and is currently awaiting administrator review." });
        }

        // 4. Duplicate Transaction Detection
        const dupUtr = await Registration.findOne({
            transactionReference: cleanUtr,
            id: { $ne: registration.id }
        });
        if (dupUtr) {
            return res.status(409).json({ message: "Duplicate transaction reference: This UTR has already been submitted for another registration." });
        }

        // 5. Stream validated image into private MongoDB GridFS storage
        const gridfsUpload = await uploadProofToGridFS({
            buffer: validatedProof.buffer,
            mimeType: validatedProof.mimeType,
            extension: validatedProof.extension,
            registrationId: registration.id,
            userId
        });

        if (!gridfsUpload.success) {
            return res.status(gridfsUpload.statusCode || 503).json({
                error: 'PAYMENT_STORAGE_UNAVAILABLE',
                message: gridfsUpload.error || 'Payment proof upload service is currently unavailable. Your registration has not been marked as under review; please retry later.'
            });
        }

        uploadedFileId = gridfsUpload.fileId;
        const relativeReceiptUrl = `/api/student/registrations/${registration.id}/receipt/file`;

        // 6. Atomically claim state transition and persist GridFS metadata
        const updatedRegistration = await Registration.findOneAndUpdate({
            _id: registration._id,
            entryType: 'paid',
            paymentStatus: { $in: ['pending_proof', 'rejected'] }
        }, {
            $set: {
                transactionReference: cleanUtr,
                paymentProofUrl: relativeReceiptUrl,
                storageProvider: 'gridfs',
                storagePath: gridfsUpload.storagePath,
                storageBucket: gridfsUpload.storageBucket,
                proofMimeType: gridfsUpload.mimeType,
                proofSizeBytes: gridfsUpload.sizeBytes,
                paymentSubmittedAt: new Date(),
                paymentStatus: 'payment_under_review',
                status: 'payment_under_review',
                paymentNotificationStatus: 'pending',
                paymentNotificationAttemptedAt: new Date()
            },
            $push: { reviewHistory: {
                status: 'payment_under_review', reason: 'Proof submitted by operative', timestamp: new Date()
            } }
        }, { returnDocument: 'after', runValidators: true });

        if (!updatedRegistration) {
            // State transition failed (race condition or invalid status) - clean up orphan GridFS object!
            console.warn(`[GRIDFS] State transition failed for registration ${registration.id}; cleaning up orphan object ${uploadedFileId}.`);
            await deleteGridFSProof(uploadedFileId);
            uploadedFileId = null;
            return res.status(409).json({ message: 'Payment submission already processed or registration is not awaiting payment.' });
        }

        registration = updatedRegistration;

        // 7. Dispatch Notification (Queue is already durable; notification failure does not roll back registration)
        try {
            const event = await Hackathon.findOne({ id: hackathonId });
            const team = registration.teamId ? await Team.findOne({ id: registration.teamId }) : null;
            const result = await sendPaymentReviewNotification(registration, event?.name || hackathonId, team?.name || 'Solo registration');
            registration.paymentNotificationStatus = result?.success ? 'sent' : 'failed';
            await Registration.updateOne({ _id: registration._id, paymentSubmittedAt: registration.paymentSubmittedAt }, {
                $set: { paymentNotificationStatus: registration.paymentNotificationStatus }
            });
        } catch {
            registration.paymentNotificationStatus = 'failed';
            await Registration.updateOne({ _id: registration._id, paymentSubmittedAt: registration.paymentSubmittedAt }, {
                $set: { paymentNotificationStatus: 'failed' }
            }).catch(() => {});
            console.warn('[PAYMENT NOTIFICATION] Delivery or outcome recording failed; submission remains in review queue.');
        }

        // 8. Record System Activity Log
        try {
            const activity = new ActivityLog({
                id: `act-${Date.now()}`,
                type: 'payment_submitted',
                title: 'Payment Proof Submitted',
                description: `Operative ${req.user.name || req.user.email} submitted UTR ${cleanUtr} for event ${hackathonId}.`,
                timestamp: new Date()
            });
            await activity.save();
        } catch (logErr) {}

        res.json({
            success: true,
            message: "Payment proof submitted successfully. Operative status: payment_under_review",
            registration
        });
    } catch (err) {
        // If an unexpected error occurred after GridFS upload, clean up orphan file
        if (uploadedFileId) {
            console.warn(`[GRIDFS] Exception during submission; cleaning up orphan file ${uploadedFileId}:`, err.message);
            await deleteGridFSProof(uploadedFileId).catch(() => {});
        }
        res.status(500).json({ message: "Failed to submit payment proof.", error: err.message });
    }
});

// GET CURRENT USER'S HACKATHON REGISTRATION (STUDENT)
app.get('/api/hackathons/:id/my-registration', requireAuth, async (req, res) => {
    try {
        const registration = await Registration.findOne({
            hackathonId: req.params.id,
            $or: [
                { userId: req.user.id },
                { 'rosterMembers.userId': req.user.id },
                ...(req.user.teamId ? [{ teamId: req.user.teamId }] : [])
            ]
        });
        if (!registration) return res.status(404).json({ message: "Registration not found." });
        res.json(registration);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// REQUEST PAYMENT REFUND / CANCEL CLEARANCE
app.post('/api/hackathons/:id/request-refund', requireAuth, requireRole(['student']), async (req, res) => {
    try {
        const { reason, refundUpi } = req.body;
        const hackathonId = req.params.id;

        const reg = await Registration.findOne({
            hackathonId,
            $or: [
                { userId: req.user.id },
                { 'rosterMembers.userId': req.user.id },
                ...(req.user.teamId ? [{ teamId: req.user.teamId }] : [])
            ]
        });

        if (!reg) {
            return res.status(404).json({ message: "Registration clearance record not located." });
        }

        const hackathon = await Hackathon.findOne({ id: hackathonId });
        if (hackathon && (hackathon.status === 'live' || hackathon.status === 'active' || hackathon.status === 'completed')) {
            return res.status(400).json({ message: "Hackathon is active or concluded. Refunds cannot be requested after arena commencement." });
        }

        reg.refundRequested = true;
        reg.refundReason = reason || 'Participant requested registration refund';
        reg.refundUpi = refundUpi || '';
        reg.refundRequestedAt = new Date();
        await reg.save();

        // Audit Log
        const ipAddress = req.ip || req.socket?.remoteAddress || '127.0.0.1';
        await ActivityLog.create({
            id: `log-ref-${Date.now()}`,
            userId: req.user.email,
            role: 'student',
            action: 'REFUND_REQUESTED',
            entityType: 'PAYMENT',
            entityId: reg.id,
            description: `Refund requested by ${req.user.name} (${req.user.email}) for Hackathon ${hackathonId}. Reason: "${reason || 'None provided'}". UPI: ${refundUpi || 'None'}`,
            ipAddress,
            userAgent: req.headers?.['user-agent'] || 'unknown'
        });

        // Notify Admins
        const admins = await User.find({ role: 'admin' }).lean();
        for (const admin of admins) {
            await Notification.create({
                id: `notif-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
                userId: admin.id,
                type: 'admin_message',
                title: '💸 Refund Request Submitted',
                message: `${req.user.name} (${req.user.email}) requested a fee refund for hackathon "${hackathon?.name || hackathonId}". Reason: ${reason || 'N/A'}.`,
                referenceType: 'registration',
                referenceId: reg.id,
                isRead: false
            }).catch(() => {});
        }

        res.json({ message: "Refund request logged for administrator review.", registration: reg });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// LEAVE / WITHDRAW FROM HACKATHON
app.post('/api/hackathons/:id/leave', requireAuth, requireRole(['student', 'admin']), async (req, res) => {
    try {
        const hackathonId = req.params.id;
        const { reason, refundUpi } = req.body || {};
        const hackathon = await Hackathon.findOne({ id: hackathonId });

        if (hackathon && req.user.role !== 'admin') {
            const hasStarted = (hackathon.status === 'live' || hackathon.status === 'active' || hackathon.status === 'ongoing' || hackathon.status === 'submission_open' || hackathon.status === 'completed') || 
                               (hackathon.startDate && new Date() >= new Date(hackathon.startDate));
            if (hasStarted) {
                return res.status(403).json({ message: "Tournament has already commenced. Operatives cannot abandon an active hackathon arena." });
            }
        }

        const reg = await Registration.findOne({
            hackathonId,
            $or: [
                { userId: req.user.id },
                { 'rosterMembers.userId': req.user.id },
                ...(req.user.teamId ? [{ teamId: req.user.teamId }] : [])
            ]
        });

        if (!reg) {
            return res.status(404).json({ message: "No active enrollment found for this event." });
        }

        // Check if registration belongs to a squad: Only Squad Leader can withdraw!
        const resolvedTeamId = reg.teamId || req.user.teamId;
        if (resolvedTeamId) {
            const team = await Team.findOne({ id: resolvedTeamId });
            if (team && team.leaderId !== req.user.id && req.user.role !== 'admin') {
                return res.status(403).json({ message: "Clearance Denied: Only the Squad Leader is authorized to withdraw the squad from this hackathon." });
            }
        }

        // Check if event was paid or fee was recorded: automatically convert to refund request for Admin
        const isPaid = (reg.feeAmount && reg.feeAmount > 0) || reg.paymentStatus === 'verified' || reg.paymentStatus === 'payment_under_review' || reg.paymentStatus === 'pending_verification';
        if (isPaid) {
            reg.status = 'withdrawn';
            reg.refundRequested = true;
            reg.refundReason = reason || 'Squad Leader withdrew squad from hackathon arena.';
            reg.refundUpi = refundUpi || reg.paymentDetails?.upiId || '';
            reg.refundRequestedAt = new Date();
            await reg.save();

            // Notify all admins of the squad withdrawal & refund claim
            const admins = await User.find({ role: 'admin' });
            for (const admin of admins) {
                await Notification.create({
                    id: `notif-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
                    userId: admin.id,
                    type: 'admin_message',
                    title: '💸 Squad Withdrawal & Refund Request',
                    message: `Squad Leader ${req.user.name} withdrew from "${hackathon?.name || hackathonId}". Refund amount: ₹${reg.feeAmount}. Reason: ${reg.refundReason}`,
                    referenceType: 'registration',
                    referenceId: reg.id,
                    isRead: false
                }).catch(() => {});
            }
        } else {
            // Free event: delete registration
            await Registration.deleteOne({ id: reg.id });
        }

        // Unlock squad so operatives can manage their roster or dissolve squad
        if (resolvedTeamId) {
            const team = await Team.findOne({ id: resolvedTeamId });
            if (team) {
                team.isLocked = false;
                team.hackathonId = null;
                await team.save();
            }
        }

        res.json({ 
            message: isPaid 
                ? "Squad withdrawn successfully. Refund claim routed to Admin payment ledger." 
                : "Squad withdrawn successfully from hackathon.",
            isRefund: isPaid
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// FRIEND SYSTEM: TOGGLE FRIEND STATUS
app.post('/api/users/:id/friend', requireAuth, async (req, res) => {
    try {
        const targetUserId = req.params.id;
        if (targetUserId === req.user.id) {
            return res.status(400).json({ message: "You cannot add yourself as a comrade." });
        }
        const targetUser = await User.findOne({ id: targetUserId });
        if (!targetUser) return res.status(404).json({ message: "Operative not found." });

        const currentUser = await User.findOne({ id: req.user.id });
        const currentFriends = Array.isArray(currentUser.friends) ? currentUser.friends : [];
        const isFriend = currentFriends.includes(targetUserId);

        if (isFriend) {
            await User.updateOne({ id: req.user.id }, { $pull: { friends: targetUserId } });
            await User.updateOne({ id: targetUserId }, { $pull: { friends: req.user.id } });
            const updatedTarget = await User.findOne({ id: targetUserId });
            res.json({ message: "Removed from network comrades.", isFriend: false, friendCount: (updatedTarget.friends || []).length });
        } else {
            await User.updateOne({ id: req.user.id }, { $addToSet: { friends: targetUserId } });
            await User.updateOne({ id: targetUserId }, { $addToSet: { friends: req.user.id } });
            
            const comradeNotif = await Notification.create({
                id: `notif-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
                userId: targetUserId,
                type: 'team_invite',
                title: 'New Network Comrade',
                message: `${currentUser.name || 'An operative'} added you to their hackathon network comrades.`,
                referenceType: 'user',
                referenceId: currentUser.id,
                isRead: false
            }).catch(() => null);
            if (comradeNotif) {
                io.to('user:' + targetUserId).emit('notification:new', comradeNotif);
            }
            io.to('user:' + targetUserId).emit('friend:update', { friendId: currentUser.id, action: 'added' });

            const updatedTarget = await User.findOne({ id: targetUserId });
            res.json({ message: "Added to network comrades!", isFriend: true, friendCount: (updatedTarget.friends || []).length });
        }
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// OPERATIVE PUBLIC PROFILE / DOSSIER
app.get('/api/users/:id/profile', requireAuth, async (req, res) => {
    try {
        const user = await User.findOne({ id: req.params.id }).lean();
        if (!user) return res.status(404).json({ message: "Operative dossier not found." });

        let squad = null;
        if (user.teamId) {
            squad = await Team.findOne({ id: user.teamId }).lean();
        }

        const friendCount = Array.isArray(user.friends) ? user.friends.length : 0;
        const isFriend = Array.isArray(user.friends) && user.friends.includes(req.user.id);

        const isAdmin = req.user.role === 'admin';
        let adminTelemetry = null;
        if (isAdmin) {
            const regs = await Registration.find({ userId: user.id }).lean();
            adminTelemetry = {
                phone: user.phone || 'N/A',
                isBanned: !!user.isBanned,
                status: user.status || (user.isBanned ? 'banned' : 'active'),
                createdAt: user.createdAt,
                registrations: regs.map(r => ({
                    hackathonId: r.hackathonId,
                    status: r.status,
                    paymentStatus: r.paymentStatus,
                    feeAmount: r.feeAmount
                }))
            };
        }

        res.json({
            id: user.id,
            name: user.name,
            ...(isAdmin || req.user.id === user.id ? { email: user.email } : {}),
            role: user.role,
            college: user.college || 'Academic Institution Unspecified',
            branch: user.branch || 'Engineering / Technology',
            year: user.year || 'Undergraduate',
            specialization: user.specialization || 'Fullstack',
            skills: (user.skills && user.skills.length > 0) ? user.skills : ['Fullstack Development', 'Problem Solving', 'React', 'Git'],
            bio: user.bio || 'Operative geared for competitive rapid prototyping and software engineering challenges.',
            avatarUrl: user.profileImage || user.avatarUrl,
            githubUrl: user.github || user.githubUrl || '',
            portfolioUrl: user.portfolio || user.portfolioUrl || '',
            friendCount,
            isFriend,
            team: squad ? { id: squad.id, name: squad.name, memberCount: squad.memberIds?.length || 0 } : null,
            adminTelemetry
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/hackathons/:id/registration', requireAuth, async (req, res) => {
    const registration = await Registration.findOne({ userId: req.user.id, hackathonId: req.params.id });
    if (!registration) return res.status(404).json({ message: "Registration not found." });
    res.json(registration);
});

// RETRY REJECTED PAYMENT PROOF
app.post('/api/hackathons/:id/retry-payment', requireAuth, requireRole(['student']), async (req, res) => {
    try {
        const registration = await Registration.findOne({
            hackathonId: req.params.id,
            userId: req.user.id,
            paymentStatus: 'rejected'
        });
        if (!registration) {
            return res.status(404).json({ message: "No rejected registration found eligible for payment retry." });
        }
        registration.paymentStatus = 'pending_proof';
        registration.status = 'awaiting_payment_proof';
        await registration.save();
        res.json({ success: true, message: "Registration reset to awaiting_payment_proof", registration });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// --- ADMIN PAYMENT REVIEW QUEUE ROUTES ---
app.get('/api/admin/payments', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const statusFilter = req.query.status;
        const query = {
            $or: [
                { entryType: 'paid' },
                { paymentStatus: { $in: ['payment_under_review', 'verified', 'rejected', 'pending_proof'] } }
            ]
        };

        if (statusFilter && statusFilter !== 'all') {
            query.paymentStatus = statusFilter;
        }

        const registrations = await Registration.find(query).sort({ paymentSubmittedAt: -1, createdAt: -1 });

        // Enrich with Hackathon and Team names, tagging test records
        const enriched = await Promise.all(registrations.map(async (reg) => {
            const obj = reg.toObject();
            const h = reg.hackathonId ? await Hackathon.findOne({ id: reg.hackathonId }).select('name fee currency upiId isTest') : null;
            if (h) {
                obj.hackathonName = h.name || reg.hackathonId;
            } else if (reg.hackathonId) {
                obj.hackathonName = reg.hackathonId;
            }
            if (reg.teamId) {
                const t = await Team.findOne({ id: reg.teamId }).select('name leaderId memberIds isTest');
                obj.teamName = t ? t.name : reg.teamId;
            }
            obj.isTest = Boolean(reg.isTest || (h && h.isTest) || (reg.hackathonId && reg.hackathonId.startsWith('qa-')));
            return obj;
        }));

        const prodFilter = { isTest: { $ne: true } };
        const pendingCount = await Registration.countDocuments({ paymentStatus: 'payment_under_review', ...prodFilter });
        const verifiedCount = await Registration.countDocuments({ paymentStatus: 'verified', ...prodFilter });
        const rejectedCount = await Registration.countDocuments({ paymentStatus: 'rejected', ...prodFilter });
        const pendingProofCount = await Registration.countDocuments({ paymentStatus: 'pending_proof', ...prodFilter });
        const testCount = await Registration.countDocuments({ isTest: true });

        res.json({
            registrations: enriched,
            summary: {
                total: enriched.length,
                pendingCount,
                verifiedCount,
                rejectedCount,
                pendingProofCount,
                testCount
            }
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/admin/payments/:registrationId/review', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const { decision, reason, noteOnly, reAudit } = req.body;
        const now = new Date();

        // 1. Audit Note edit only (no status toggle)
        if (noteOnly) {
            if (!reason?.trim()) return res.status(400).json({ message: 'Audit note text is required.' });
            const registration = await Registration.findOneAndUpdate(
                { id: req.params.registrationId },
                {
                    $set: { reviewReason: reason.trim() },
                    $push: { reviewHistory: { status: 'note_updated', reason: reason.trim(), reviewedBy: req.user.email, timestamp: now } }
                },
                { returnDocument: 'after' }
            );
            if (!registration) return res.status(404).json({ message: "Registration not found." });
            await logAdminActivity(req, {
                action: 'UPDATE_PAYMENT_NOTE',
                entityType: 'REGISTRATION',
                entityId: registration.id,
                description: `Updated audit note for registration ${registration.id}: ${reason.trim().substring(0, 100)}`
            });
            return res.json({ success: true, registration, message: "Audit note updated." });
        }

        if (decision !== 'approve' && decision !== 'reject') {
            return res.status(400).json({ message: "Invalid decision. Must be 'approve' or 'reject'." });
        }

        if (reason != null && typeof reason !== 'string') return res.status(400).json({ message: 'Review reason must be text.' });
        if (decision === 'reject' && !reason?.trim()) return res.status(400).json({ message: 'A rejection reason is strictly required when declining payment.' });

        const paymentStatus = decision === 'approve' ? 'verified' : 'rejected';
        const reviewReason = reason?.trim() || (decision === 'approve' ? 'Payment verified by administrator' : 'Payment declined by administrator');

        const existing = await Registration.findOne({ id: req.params.registrationId });
        if (!existing) return res.status(404).json({ message: "Registration not found." });
        const hasFinalDecision = ['verified', 'rejected'].includes(existing.paymentStatus);
        if (hasFinalDecision && (reAudit !== true || existing.paymentStatus === paymentStatus)) {
            return res.status(409).json({ message: "This payment has a final decision. A different decision requires an explicit re-audit." });
        }
        if (!hasFinalDecision && reAudit === true) {
            return res.status(409).json({ message: "A re-audit is only available after a final payment decision." });
        }
        if (hasFinalDecision && !reason?.trim()) {
            return res.status(400).json({ message: "A reason is required to re-audit a final payment decision." });
        }

        const registration = await Registration.findOneAndUpdate(
            { id: req.params.registrationId, paymentStatus: existing.paymentStatus ?? null },
            {
                $set: {
                    paymentStatus,
                    status: decision === 'approve' ? 'registered' : 'rejected',
                    reviewedBy: req.user.email,
                    reviewedAt: now,
                    reviewReason,
                    ...(decision === 'approve' ? { verifiedAt: now } : {})
                },
                $push: {
                    reviewHistory: { status: paymentStatus, reason: reviewReason, reviewedBy: req.user.email, timestamp: now }
                }
            },
            { returnDocument: 'after' }
        );
        if (!registration) {
            return res.status(409).json({ message: "This payment was reviewed by another administrator. Refresh the queue." });
        }

        // Retrieve User, Hackathon, and Team context for communication
        const [user, hackathon, team] = await Promise.all([
            User.findOne({ id: registration.userId }),
            Hackathon.findOne({ id: registration.hackathonId }),
            registration.teamId ? Team.findOne({ id: registration.teamId }) : null
        ]);

        const eventName = hackathon?.name || hackathon?.title || registration.hackathonId;
        const teamName = team?.name || registration.teamName || '';
        const userEmail = user?.email || (registration.rosterMembers?.find(m => m.userId === registration.userId)?.email) || (registration.rosterMembers?.[0]?.email);
        const userName = user?.name || registration.rosterMembers?.[0]?.name || 'Operative';

        // Collect all squad members to notify
        const memberIdsToNotify = Array.from(new Set([
            registration.userId,
            ...(registration.rosterMembers?.map(m => m.userId) || []),
            ...(team?.memberIds || []),
            team?.leaderId
        ])).filter(Boolean);

        if (decision === 'reject') {
            // A rejection (including an approved-payment re-audit) does not release the squad roster.
            // The registration remains eligible for payment retry, so members stay bound until retry or withdrawal.
            // 1. Dispatch Email with Rejection Reason
            if (userEmail) {
                const retryUrl = `${process.env.FRONTEND_URL || 'https://codesrijan-nine.vercel.app'}/payment`;
                sendPaymentRejectionEmail(userEmail, {
                    name: userName,
                    eventName,
                    teamName,
                    reason: reviewReason,
                    transactionReference: registration.transactionReference,
                    feeAmount: registration.feeAmount,
                    currency: registration.currency || 'INR',
                    retryUrl
                }).catch(err => console.error('[PAYMENT REJECTION EMAIL DISPATCH FAULT]', err?.message || err));
            }

            // 2. Dispatch In-App Notification with Rejection Reason to User & Roster
            for (const uid of memberIdsToNotify) {
                try {
                    await Notification.create({
                        id: 'notif-' + Date.now().toString() + '-' + Math.random().toString(36).substring(2, 7),
                        userId: uid,
                        type: 'payment_rejected',
                        title: 'Payment Verification Declined',
                        message: `Payment of ${registration.currency || 'INR'} ${registration.feeAmount || ''} for "${eventName}" was declined by administrator. Reason: ${reviewReason}`,
                        referenceType: 'registration',
                        referenceId: registration.id,
                        rejectionReason: reviewReason,
                        isRead: false
                    });
                } catch (ne) {
                    console.error('[NOTIF CREATION FAULT]', ne.message);
                }
            }
        } else {
            // Decision is 'approve'
            // If tied to team, update squad status to active/locked
            if (registration.teamId) {
                await Team.findOneAndUpdate({ id: registration.teamId }, { status: 'active', isLocked: true });
            }

            // 1. Dispatch Approval Email
            if (userEmail) {
                sendPaymentApprovalEmail(userEmail, {
                    name: userName,
                    eventName,
                    teamName,
                    transactionReference: registration.transactionReference,
                    feeAmount: registration.feeAmount,
                    currency: registration.currency || 'INR'
                }).catch(err => console.error('[PAYMENT APPROVAL EMAIL DISPATCH FAULT]', err?.message || err));
            }

            // 2. Dispatch In-App Notification to User & Roster
            for (const uid of memberIdsToNotify) {
                try {
                    await Notification.create({
                        id: 'notif-' + Date.now().toString() + '-' + Math.random().toString(36).substring(2, 7),
                        userId: uid,
                        type: 'payment_approved',
                        title: 'Payment Verified & Approved',
                        message: `Payment for "${eventName}" has been verified and cleared by Administrator. Squad clearance granted.`,
                        referenceType: 'registration',
                        referenceId: registration.id,
                        isRead: false
                    });
                } catch (ne) {
                    console.error('[NOTIF CREATION FAULT]', ne.message);
                }
            }
        }

        await logAdminActivity(req, {
            action: hasFinalDecision ? 'REAUDIT_PAYMENT' : decision === 'approve' ? 'APPROVE_PAYMENT' : 'REJECT_PAYMENT',
            entityType: 'REGISTRATION',
            entityId: registration.id,
            description: `${decision.toUpperCase()} payment for registration ${registration.id}. Reason: ${reviewReason.substring(0, 100)}`
        });

        res.json({ success: true, decision, registration });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ADMIN PROTECTED RECEIPT ACCESS
app.get('/api/admin/payments/:registrationId/receipt', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const registration = await Registration.findOne({ id: req.params.registrationId });
        if (!registration) return res.status(404).json({ message: "Registration not found." });
        if (!registration.paymentProofUrl) return res.status(404).json({ message: "No payment receipt on file." });

        res.json({
            registrationId: registration.id,
            transactionReference: registration.transactionReference,
            paymentProofUrl: registration.paymentProofUrl,
            storageProvider: registration.storageProvider || 'direct',
            storagePath: registration.storagePath || null,
            storageBucket: registration.storageBucket || null,
            proofMimeType: registration.proofMimeType || null,
            proofSizeBytes: registration.proofSizeBytes || null,
            submittedAt: registration.paymentSubmittedAt
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// STUDENT PROTECTED RECEIPT ACCESS (Strict Owner Clearance)
app.get('/api/student/registrations/:registrationId/receipt', requireAuth, async (req, res) => {
    try {
        const registration = await Registration.findOne({ id: req.params.registrationId });
        if (!registration) return res.status(404).json({ message: "Registration not found." });

        const isOwner = registration.userId === req.user.id ||
            registration.rosterMembers?.some(m => m.userId === req.user.id) ||
            req.user.role === 'admin';

        if (!isOwner) {
            return res.status(403).json({ message: "Forbidden: You are not authorized to view another student's payment proof." });
        }

        if (!registration.paymentProofUrl) return res.status(404).json({ message: "No payment receipt on file." });

        res.json({
            registrationId: registration.id,
            transactionReference: registration.transactionReference,
            paymentProofUrl: registration.paymentProofUrl,
            storageProvider: registration.storageProvider || 'direct',
            storagePath: registration.storagePath || null,
            storageBucket: registration.storageBucket || null,
            proofMimeType: registration.proofMimeType || null,
            proofSizeBytes: registration.proofSizeBytes || null,
            submittedAt: registration.paymentSubmittedAt
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// STREAM RECEIPT BINARY OBJECT FROM GRIDFS
async function streamReceiptFile(registration, res) {
    if (!registration.paymentProofUrl) {
        return res.status(404).json({ message: "No payment receipt on file." });
    }

    if (registration.storageProvider === 'gridfs' && registration.storagePath) {
        const { found, file, stream } = await getGridFSProofStream(registration.storagePath);
        if (!found) {
            return res.status(404).json({ message: "Payment proof binary file not found in storage." });
        }

        // A valid GridFS ID alone is not sufficient: only stream the object
        // originally stored for this registration, never another record's file.
        if (String(file.metadata?.registrationId || '') !== String(registration.id)) {
            stream.destroy();
            return res.status(404).json({ message: "Payment proof binary file not found in storage." });
        }

        const mime = file.metadata?.contentType || file.metadata?.mimeType || file.contentType || registration.proofMimeType || 'image/jpeg';
        const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';

        res.setHeader('Content-Type', mime);
        if (file.length) res.setHeader('Content-Length', file.length);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Content-Security-Policy', "default-src 'none'");
        res.setHeader('Content-Disposition', `inline; filename="receipt-${registration.id}.${ext}"`);

        stream.on('error', (streamErr) => {
            console.error('[GRIDFS STREAM ERROR]', streamErr.message);
            if (!res.headersSent) {
                res.status(500).json({ message: "Failed to stream proof file." });
            }
        });

        return stream.pipe(res);
    }

    if (registration.storageProvider === 'gridfs') {
        return res.status(404).json({ message: "Payment proof binary file not found in storage." });
    }

    // Fallback for legacy direct data URIs
    if (registration.paymentProofUrl.startsWith('data:')) {
        const matches = registration.paymentProofUrl.match(/^data:([^;]+);base64,(.+)$/);
        if (matches) {
            const mime = matches[1];
            const buffer = Buffer.from(matches[2], 'base64');
            res.setHeader('Content-Type', mime);
            res.setHeader('Content-Length', buffer.length);
            res.setHeader('X-Content-Type-Options', 'nosniff');
            res.setHeader('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
            res.setHeader('Referrer-Policy', 'no-referrer');
            res.setHeader('Content-Security-Policy', "default-src 'none'");
            return res.send(buffer);
        }
    }

    return res.status(404).json({ message: "Payment proof binary storage is unavailable for this record." });
}

// ADMIN PROTECTED RECEIPT FILE STREAMING
app.get('/api/admin/payments/:registrationId/receipt/file', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const registration = await Registration.findOne({ id: req.params.registrationId });
        if (!registration) return res.status(404).json({ message: "Registration not found." });
        return await streamReceiptFile(registration, res);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// STUDENT PROTECTED RECEIPT FILE STREAMING (Strict Owner / Team Member / Admin Clearance)
app.get('/api/student/registrations/:registrationId/receipt/file', requireAuth, async (req, res) => {
    try {
        const registration = await Registration.findOne({ id: req.params.registrationId });
        if (!registration) return res.status(404).json({ message: "Registration not found." });

        const isOwner = registration.userId === req.user.id ||
            registration.rosterMembers?.some(m => m.userId === req.user.id) ||
            req.user.role === 'admin';

        if (!isOwner) {
            return res.status(403).json({ message: "Forbidden: You are not authorized to view another student's payment proof." });
        }

        return await streamReceiptFile(registration, res);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/hackathons/:id/registration', requireAuth, async (req, res) => {
    await Registration.findOneAndDelete({ userId: req.user.id, hackathonId: req.params.id });
    res.json({ message: "Registration voided successfully." });
});

app.get('/api/student/registrations', requireAuth, async (req, res) => {
    const registrations = await Registration.find({ userId: req.user.id });
    res.json(registrations);
});

// PROBLEM STATEMENTS
// --- ADMIN MANAGEMENT ROUTES ---

app.get('/api/admin/problems', requireAuth, requireRole(['admin']), async (req, res) => {
    const problems = await ProblemStatement.find().sort({ createdAt: -1 });
    res.json(problems);
});

app.post('/api/admin/problems', requireAuth, requireRole(['admin']), async (req, res) => {
    // Generate organic ID mapped to standard slug structure
    const problem = new ProblemStatement({
        ...req.body,
        id: `prob-${Date.now()}`,
        isPublished: false,
        isLocked: false,
        createdBy: req.user.id
    });
    await problem.save();
    res.json(problem);
});

app.get('/api/admin/problems/:id', requireAuth, requireRole(['admin']), async (req, res) => {
    const problem = await ProblemStatement.findOne({ id: req.params.id });
    if (!problem) return res.status(404).json({ message: "Problem matrix not located." });
    res.json(problem);
});

app.put('/api/admin/problems/:id', requireAuth, requireRole(['admin']), async (req, res) => {
    const data = { ...req.body };
    delete data.isPublished;
    delete data.isLocked; // Force usage of specific PATCH routes for business critical flags!

    const problem = await ProblemStatement.findOneAndUpdate({ id: req.params.id }, data, { returnDocument: 'after' });
    if (!problem) return res.status(404).json({ message: "Problem matrix not located." });
    res.json(problem);
});

app.delete('/api/admin/problems/:id', requireAuth, requireRole(['admin']), async (req, res) => {
    await ProblemStatement.findOneAndDelete({ id: req.params.id });
    res.json({ message: "Problem statement eradicated from the mainframe." });
});

app.patch('/api/admin/problems/:id/publish', requireAuth, requireRole(['admin']), async (req, res) => {
    const { isPublished } = req.body;
    const problem = await ProblemStatement.findOneAndUpdate({ id: req.params.id }, { isPublished }, { returnDocument: 'after' });
    res.json(problem);
});

app.patch('/api/admin/problems/:id/lock', requireAuth, requireRole(['admin']), async (req, res) => {
    const { isLocked } = req.body;
    const problem = await ProblemStatement.findOneAndUpdate({ id: req.params.id }, { isLocked }, { returnDocument: 'after' });
    res.json(problem);
});


// --- STUDENT ROUTES ---
app.get('/api/problems', async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
        const viewer = await resolveOptionalUser(req);
        const isAdmin = viewer?.role === 'admin';
        const problems = isAdmin
            ? await ProblemStatement.find({}).lean()
            : await getPublicProblemStatements();
        res.json(problems);
    } catch (err) {
        res.status(500).json({ message: 'Unable to load public problem statements.' });
    }
});

app.get('/api/hackathons/:id/problems', async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
        const viewer = await resolveOptionalUser(req);
        const isAdmin = viewer?.role === 'admin';

        const hackathon = await Hackathon.findOne({ id: req.params.id });
        if (!hackathon) return res.status(404).json({ message: 'Hackathon not found.' });
        if (!isAdmin && !areProblemStatementsReleased(hackathon)) {
            return res.json([]);
        }
        const filter = { hackathonId: req.params.id };
        if (!isAdmin) {
            filter.isPublished = true;
            filter.isLocked = { $ne: true };
        }
        const problems = await ProblemStatement.find(filter);
        res.json(problems);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/problems/:id', async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
        const viewer = await resolveOptionalUser(req);
        const isAdmin = viewer?.role === 'admin';
        const problem = await ProblemStatement.findOne({ id: req.params.id }).lean();
        if (!problem) return res.status(404).json({ message: "Problem missing or invalid ID." });
        if (isAdmin) return res.json(problem);
        if (!problem.isPublished || problem.isLocked === true) return res.status(404).json({ message: "Problem missing or invalid ID." });
        if (problem.hackathonId) {
            const hackathon = await Hackathon.findOne({ id: problem.hackathonId })
                .select('id status isArchived problemRevealMode problemStatementsRevealed startDate').lean();
            if (!hackathon || !areProblemStatementsReleased(hackathon)) {
                return res.status(404).json({ message: "Problem missing or invalid ID." });
            }
        }
        return res.json(problem);
    } catch (err) {
        return res.status(500).json({ message: "Unable to load problem statement." });
    }
});

// --- USER DIRECTORY (ADMIN FULL, AUTHENTICATED STUDENTS SANITIZED DIRECTORY) ---
app.get('/api/users', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
    if (req.user && req.user.role === 'admin') {
        const users = await User.find().select('-passwordHash');
        return res.json(users);
    }
    // Return only public recruitment fields. Emails, friend edges, account
    // flags, and personal cooldown timestamps are private account data.
    const users = await User.find({ role: 'student' })
        .select('id name role college branch year specialization bio techStack skills githubUrl linkedinUrl profilePicture teamId')
        .lean();
    res.json(users);
});

app.get('/api/users/search', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
    const q = String(req.query.q || '').trim();
    if (q.length < 2) return res.json([]);
    
    const currentUserId = req.user ? req.user.id : null;
    
    const query = {
        $and: [
            {
                $or: [
                    { name: { $regex: q, $options: 'i' } },
                    ...(req.user?.role === 'admin' ? [{ email: { $regex: q, $options: 'i' } }] : []),
                    { id: { $regex: q, $options: 'i' } }
                ]
            }
        ]
    };
    
    if (currentUserId) {
        query.$and.push({ id: { $ne: currentUserId } });
    }

    const projection = req.user?.role === 'admin'
        ? 'id name email role college branch skills githubUrl linkedinUrl profilePicture'
        : 'id name role college branch skills githubUrl linkedinUrl profilePicture';
    const users = await User.find(query).select(projection).limit(20);
    res.json(users);
});

app.get('/api/users/:id', requireAuth, async (req, res) => {
    const user = await User.findOne({ id: req.params.id })
        .select('id name role college branch skills githubUrl linkedinUrl profilePicture');
    if (!user) return res.status(404).json({ message: "User not found." });
    res.json(user);
});

// TEAMS
app.get('/api/teams', requireAuth, async (req, res) => {
    const projection = req.user.role === 'admin' ? '' : '-adminNote';
    const teams = await Team.find().select(projection);
    res.json(teams);
});
app.post('/api/teams', requireAuth, requireRole(['student', 'admin']), async (req, res) => {
    if (req.user.teamLeaveCooldownUntil && new Date(req.user.teamLeaveCooldownUntil) > new Date()) {
        const diffMs = new Date(req.user.teamLeaveCooldownUntil).getTime() - Date.now();
        const hrs = Math.floor(diffMs / (3600 * 1000));
        const mins = Math.ceil((diffMs % (3600 * 1000)) / (60 * 1000));
        return res.status(403).json({ 
            message: `12-hour squad departure cooldown active. You voluntarily left a squad and cannot create or join a team for another ${hrs}h ${mins}m.`,
            cooldownUntil: req.user.teamLeaveCooldownUntil
        });
    }
    // Only logged-in students (and admins for testing) can create teams, and they become the leader automatically.
    if (req.user.teamId) {
        const previousResult = await Team.findOne({ id: req.user.teamId, leaderId: req.user.id, memberIds: req.user.id });
        if (previousResult) return res.json(previousResult);
        return res.status(403).json({ message: "You are already in a team." });
    }
    const teamId = `t-${crypto.randomUUID()}`;
    let team;
    try {
        await mongoose.connection.transaction(async (session) => {
            const reservation = await reserveUserTeam(req.user.id, teamId, session);
            if (reservation.modifiedCount !== 1) {
                const error = new Error('Squad membership changed.');
                error.code = 'TEAM_MEMBERSHIP_CONFLICT';
                throw error;
            }
            const priorRosterMembership = await Team.exists({ memberIds: req.user.id }).session(session);
            if (priorRosterMembership) {
                const error = new Error('Existing squad roster membership found.');
                error.code = 'TEAM_MEMBERSHIP_CONFLICT';
                throw error;
            }
            team = new Team({
                ...req.body, // { name: string, description: string }
                id: teamId,
                leaderId: req.user.id,
                memberIds: [req.user.id], // Auto-assign as member 1
                isTest: req.user.role === 'admin' && req.body.isTest === true
            });
            await team.save({ session });
        });
    } catch (error) {
        if (isMongoTransactionUnavailable(error)) return res.status(503).json({ message: "Squad creation is temporarily unavailable because the database does not support the required transaction." });
        if (error.code === 'TEAM_MEMBERSHIP_CONFLICT') return res.status(409).json({ message: "Your squad membership changed. Reload and try again." });
        throw error;
    }
    res.json(team);
});
app.post('/api/teams/join', requireAuth, requireRole(['student', 'admin']), async (req, res) => {
    if (req.user.teamLeaveCooldownUntil && new Date(req.user.teamLeaveCooldownUntil) > new Date()) {
        const diffMs = new Date(req.user.teamLeaveCooldownUntil).getTime() - Date.now();
        const hrs = Math.floor(diffMs / (3600 * 1000));
        const mins = Math.ceil((diffMs % (3600 * 1000)) / (60 * 1000));
        return res.status(403).json({ 
            message: `12-hour squad departure cooldown active. You voluntarily left a squad and cannot create or join a team for another ${hrs}h ${mins}m.`,
            cooldownUntil: req.user.teamLeaveCooldownUntil
        });
    }
    const teamCode = [req.body?.teamCode, req.body?.teamId, req.body?.code]
        .find(value => typeof value === 'string' && value.trim())?.trim();
    if (!teamCode) return res.status(400).json({ message: "Enter a squad invite code or team ID." });
    if (req.user.teamId) {
        if (req.user.teamId === teamCode) {
            const existingMembership = await Team.findOne({ id: teamCode, memberIds: req.user.id });
            if (existingMembership) return res.json(existingMembership);
            return res.status(409).json({ message: "Your squad membership is inconsistent and needs administrator reconciliation." });
        }
        return res.status(403).json({ message: "You are already in a team." });
    }
    const team = await Team.findOne({ id: teamCode });
    if (!team) {
        return res.status(404).json({ message: "Invalid Squad Code." });
    }
    const activeTeamReg = await Registration.findOne({
        teamId: team.id,
        status: { $in: ['registered', 'confirmed', 'active', 'payment_under_review', 'verified', 'awaiting_payment_proof'] }
    });
    if (team.isLocked || activeTeamReg) {
        return res.status(403).json({ message: "Squad roster is locked for an active hackathon registration. Direct join is blocked." });
    }
    const activeUserReg = await Registration.findOne({
        $or: [{ userId: req.user.id }, { 'rosterMembers.userId': req.user.id }],
        status: { $in: ['registered', 'confirmed', 'active', 'payment_under_review', 'verified', 'awaiting_payment_proof'] }
    });
    if (activeUserReg) {
        return res.status(403).json({ message: "You are actively participating in a hackathon and cannot join another squad." });
    }
    const hackathon = await Hackathon.findOne({ id: team.hackathonId });
    const maxAllowed = hackathon ? hackathon.maxTeamSize || hackathon.teamSizeMax || 4 : 4;
    
    if (team.memberIds.length >= maxAllowed) {
        return res.status(403).json({ message: `Squad is at maximum capacity (${maxAllowed} members).` });
    }
    const membership = await Team.exists({ memberIds: req.user.id });
    if (membership) return res.status(409).json({ message: "You are already assigned to a squad." });
    let joinedTeam;
    try {
        await mongoose.connection.transaction(async (session) => {
            const reservation = await reserveUserTeam(req.user.id, team.id, session);
            if (reservation.modifiedCount !== 1) {
                const error = new Error('Squad membership changed.');
                error.code = 'TEAM_MEMBERSHIP_CONFLICT';
                throw error;
            }
            const registrationAfterReservation = await Registration.exists({
                $or: [{ userId: req.user.id }, { 'rosterMembers.userId': req.user.id }],
                status: { $in: ['registered', 'confirmed', 'active', 'payment_under_review', 'verified', 'awaiting_payment_proof'] }
            }).session(session);
            if (registrationAfterReservation) {
                const error = new Error('Active registration blocks team membership.');
                error.code = 'TEAM_ACTIVE_REGISTRATION';
                throw error;
            }
            const existingRosterMembership = await Team.exists({ memberIds: req.user.id }).session(session);
            if (existingRosterMembership) {
                const error = new Error('Existing squad roster membership found.');
                error.code = 'TEAM_MEMBERSHIP_CONFLICT';
                throw error;
            }
            joinedTeam = await Team.findOneAndUpdate({
                id: team.id,
                isLocked: { $ne: true },
                memberIds: { $ne: req.user.id },
                $expr: { $lt: [{ $size: { $ifNull: ['$memberIds', []] } }, maxAllowed] }
            }, { $addToSet: { memberIds: req.user.id } }, { returnDocument: 'after', session });
            if (!joinedTeam) {
                const error = new Error('Squad roster changed or reached capacity.');
                error.code = 'TEAM_ROSTER_CONFLICT';
                throw error;
            }
        });
    } catch (error) {
        if (isMongoTransactionUnavailable(error)) return res.status(503).json({ message: "Squad joining is temporarily unavailable because the database does not support the required transaction." });
        if (error.code === 'TEAM_MEMBERSHIP_CONFLICT') return res.status(409).json({ message: "Your squad membership changed. Reload and try again." });
        if (error.code === 'TEAM_ACTIVE_REGISTRATION') return res.status(403).json({ message: "You are actively participating in a hackathon and cannot join another squad." });
        if (error.code === 'TEAM_ROSTER_CONFLICT') return res.status(409).json({ message: "The squad roster changed or reached capacity. Reload and try again." });
        throw error;
    }
    res.json(joinedTeam);
});

app.post('/api/teams/leave', requireAuth, requireRole(['student']), async (req, res) => {
    if (!req.user.teamId) return res.status(400).json({ message: "You are not currently enlisted in a squad." });

    const team = await Team.findOne({ id: req.user.teamId });
    if (!team) return res.status(404).json({ message: "Squad matrix missing." });
    if (team.isLocked) return res.status(403).json({ message: 'Squad roster is locked for an active hackathon registration.' });

    if (team.leaderId === req.user.id) {
        if (team.memberIds.length > 1) {
            return res.status(403).json({ message: "Command Protocol: Leaders cannot abandon squads while operatives remain. Transfer command or dissolve manually." });
        } else {
            // Dissolve totally empty squad
            await Team.findOneAndDelete({ id: team.id });
        }
    } else {
        await Team.findOneAndUpdate({ id: team.id }, { $pull: { memberIds: req.user.id } });
    }

    await evictTeamMemberFromChat(req.user.id, team.id);

    const cooldownUntil = new Date(Date.now() + 12 * 60 * 60 * 1000);
    await User.findOneAndUpdate({ id: req.user.id }, { $unset: { teamId: "" }, $set: { teamLeaveCooldownUntil: cooldownUntil } });
    res.json({ message: "Successfully departed squad operations. 12-hour re-enlistment cooldown applied.", cooldownUntil });
});

app.delete('/api/teams/:id', requireAuth, requireRole(['student', 'admin']), async (req, res) => {
    const team = await Team.findOne({ id: req.params.id });
    if (!team) return res.status(404).json({ message: "Squad matrix missing." });
    
    const activeTeamReg = await Registration.findOne({
        teamId: team.id,
        status: { $in: ['registered', 'confirmed', 'active', 'payment_under_review', 'verified', 'awaiting_payment_proof'] }
    });
    if (team.isLocked || activeTeamReg) {
        return res.status(403).json({ message: "Cannot dissolve squad while participating in an active hackathon. Withdraw from the hackathon first." });
    }

    if (team.leaderId !== req.user.id && req.user.role !== 'admin') {
        return res.status(403).json({ message: "Security Action Blocked: Only leaders possess authorization to dissolve the squad." });
    }

    await User.updateMany({ id: { $in: team.memberIds } }, { $unset: { teamId: "" } });
    await Team.findOneAndDelete({ id: team.id });
    await Promise.all([...new Set([team.leaderId, ...(team.memberIds || [])])].map(userId => evictTeamMemberFromChat(userId, team.id)));
    res.json({ message: "Squad completely dissolved across the network." });
});

app.post('/api/teams/:id/transfer', requireAuth, requireRole(['student']), async (req, res) => {
    const { newLeaderId } = req.body;
    const team = await Team.findOne({ id: req.params.id });
    if (!team) return res.status(404).json({ message: "Squad matrix missing." });
    if (team.isLocked) return res.status(403).json({ message: 'Squad roster is locked for an active hackathon registration.' });
    if (team.leaderId !== req.user.id) return res.status(403).json({ message: "Only leaders can transfer command." });
    if (!team.memberIds.includes(newLeaderId)) return res.status(400).json({ message: "New leader must be a member." });

    team.leaderId = newLeaderId;
    await team.save();
    res.json({ message: "Command transferred.", team });
});

app.post('/api/teams/:id/lock', requireAuth, requireRole(['student', 'admin']), async (req, res) => {
    const { locked } = req.body;
    const team = await Team.findOne({ id: req.params.id });
    if (!team) return res.status(404).json({ message: "Squad matrix missing." });
    if (team.leaderId !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ message: "Only leaders or admins can lock the squad." });

    team.recruitmentOpen = !locked;
    await team.save();
    res.json({ message: locked ? "Squad Locked" : "Squad Unlocked", team });
});

app.put('/api/teams/:id/links', requireAuth, requireRole(['student']), async (req, res) => {
    const { githubLink, figmaLink, demoLink } = req.body;
    const team = await Team.findOne({ id: req.params.id });
    if (!team) return res.status(404).json({ message: "Squad matrix missing." });
    if (!team.memberIds.includes(req.user.id)) return res.status(403).json({ message: "Not authorized." });
    if (team.isSubmitted) return res.status(403).json({ message: "Cannot edit links after submission." });

    team.githubLink = githubLink;
    team.figmaLink = figmaLink;
    team.demoLink = demoLink;
    await team.save();
    res.json(team);
});

app.post('/api/teams/:id/submit', requireAuth, requireRole(['student', 'admin']), async (req, res) => {
    try {
        const team = await Team.findOne({ id: req.params.id });
        if (!team) return res.status(404).json({ message: "Squad matrix missing." });
        if (team.leaderId !== req.user.id && req.user.role !== 'admin') {
            return res.status(403).json({ message: "Command Directive: Only squad leaders can trigger payload transmission." });
        }

        // Check if submission already exists: Allow Leader to update deliverables before deadline
        const existingSubmission = await Submission.findOne({ teamId: team.id });
        if (existingSubmission) {
            // Check hackathon submission deadline
            if (team.hackathonId) {
                const hackathon = await Hackathon.findOne({ id: team.hackathonId });
                if (hackathon) {
                    const now = new Date();
                    if (hackathon.startDate && new Date(hackathon.startDate) > now && ["upcoming", "scheduled", "draft"].includes(hackathon.status)) {
                        return res.status(400).json({
                            message: `Submissions are locked. The hackathon tournament has not officially commenced yet (Commencing ${new Date(hackathon.startDate).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST).`
                        });
                    }
                    if (hackathon.status === "upcoming") {
                        return res.status(400).json({
                            message: "Submissions are locked. The hackathon tournament has not officially commenced yet."
                        });
                    }
                    if (hackathon.status === 'evaluation' || hackathon.status === 'completed') {
                        return res.status(403).json({ message: "Submissions for this hackathon are officially closed." });
                    }
                    if (hackathon.submissionDeadline && new Date() > new Date(hackathon.submissionDeadline)) {
                        return res.status(403).json({ message: "Submission deadline has elapsed. Late submissions are not accepted." });
                    }
                }
            }

            const { description, technologies, githubLink, figmaLink, demoLink, demoVideoUrl } = req.body || {};
            existingSubmission.description = description || existingSubmission.description;
            if (technologies) {
                existingSubmission.technologies = Array.isArray(technologies) ? technologies : (typeof technologies === 'string' ? technologies.split(',').map(s => s.trim()).filter(Boolean) : existingSubmission.technologies);
            }
            if (githubLink) existingSubmission.githubUrl = githubLink;
            if (figmaLink) existingSubmission.figmaUrl = figmaLink;
            if (demoLink) existingSubmission.liveDemoUrl = demoLink;
            if (demoVideoUrl) existingSubmission.demoVideoUrl = demoVideoUrl;
            existingSubmission.updatedAt = new Date();
            await existingSubmission.save();

            team.isSubmitted = true;
            team.status = 'submitted';
            if (githubLink) team.githubLink = githubLink;
            if (figmaLink) team.figmaLink = figmaLink;
            if (demoLink) team.demoLink = demoLink;
            if (description) team.description = description;
            await team.save();

            return res.json({ 
                message: "Squad project payload updated and secured in evaluation ledger.", 
                team, 
                submission: existingSubmission 
            });
        }

        // Check hackathon submission deadline
        if (team.hackathonId) {
            const hackathon = await Hackathon.findOne({ id: team.hackathonId });
            if (hackathon) {
                if (hackathon.status === 'evaluation' || hackathon.status === 'completed') {
                    return res.status(403).json({ message: "Submissions for this hackathon are officially closed." });
                }
                if (hackathon.submissionDeadline && new Date() > new Date(hackathon.submissionDeadline)) {
                    return res.status(403).json({ message: "Submission deadline has elapsed. Late submissions are not accepted." });
                }
            }
        }

        const { description, technologies, githubLink, figmaLink, demoLink, demoVideoUrl } = req.body || {};

        // Atomic update on team to prevent concurrent race conditions
        const updatedTeam = await Team.findOneAndUpdate(
            { id: team.id, isSubmitted: { $ne: true } },
            {
                $set: {
                    isSubmitted: true,
                    status: 'submitted',
                    githubLink: githubLink || team.githubLink,
                    figmaLink: figmaLink || team.figmaLink,
                    demoLink: demoLink || team.demoLink,
                    description: description || team.description
                }
            },
            { returnDocument: 'after' }
        );

        if (!updatedTeam) {
            return res.status(409).json({ message: "Payload already submitted concurrently." });
        }

        const submission = new Submission({
            id: `sub-${Date.now()}`,
            teamId: team.id,
            hackathonId: team.hackathonId,
            projectId: team.problemStatementId || team.problemId,
            submittedBy: req.user.id,
            version: 1,
            projectTitle: team.name,
            description: description || team.description || "Final submission",
            technologies: Array.isArray(technologies) ? technologies : (typeof technologies === 'string' ? technologies.split(',').map(s => s.trim()).filter(Boolean) : []),
            githubUrl: githubLink || team.githubLink || team.repositoryUrl,
            figmaUrl: figmaLink || team.figmaLink,
            liveDemoUrl: demoLink || team.demoLink || team.demoUrl,
            demoVideoUrl: demoVideoUrl || "",
            status: 'locked',
            lockedAt: new Date(),
            submittedAt: new Date()
        });
        await submission.save();

        res.json({ message: "Final submission successful.", team: updatedTeam, submission });
    } catch (e) {
        console.error("Submission processing error:", e);
        res.status(500).json({ message: "Failed to process project submission: " + e.message });
    }
});

app.get('/api/teams/:id/submission', requireAuth, async (req, res) => {
    try {
        const team = await Team.findOne({ id: req.params.id });
        if (!team) return res.status(404).json({ message: "Squad matrix missing." });
        if (req.user.role !== 'admin' && !team.memberIds?.includes(req.user.id)) {
            return res.status(403).json({ message: "Access denied." });
        }
        const submission = await Submission.findOne({ teamId: team.id });
        if (!submission) return res.status(404).json({ message: "No submission recorded for squad." });
        res.json(submission);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// Admin Team Management
app.get('/api/admin/submissions', requireAuth, requireRole(['admin']), async (req, res) => {
    const submissions = await Submission.find().sort({ submittedAt: -1 });
    res.json(submissions);
});

app.patch('/api/admin/submissions/:id/:action', requireAuth, requireRole(['admin']), async (req, res) => {
    const { action } = req.params;
    const isLocked = action === 'lock';
    const submission = await Submission.findOneAndUpdate({ id: req.params.id }, { isLocked }, { returnDocument: 'after' });
    if (!submission) return res.status(404).json({ message: "Submission not found." });
    res.json(submission);
});

app.post('/api/admin/teams/:id/disqualify', requireAuth, requireRole(['admin']), async (req, res) => {
    const { reason, notify = true } = req.body;
    if (!reason || reason.trim() === '') return res.status(400).json({ message: "Reason is required for disqualification." });

    const team = await Team.findOneAndUpdate({ id: req.params.id }, { status: 'disqualified', adminNote: `Disqualified: ${reason.trim()}` }, { returnDocument: 'after' });
    if (!team) return res.status(404).json({ message: "Squad missing." });
    
    // Log DQ
    const dqLog = new Message({ id: `dq-${Date.now()}`, content: reason, authorId: req.user.id, teamId: team.id });
    await dqLog.save();

    // Dispatch In-App Notification to all squad members
    if (notify) {
        const members = Array.from(new Set([team.leaderId, ...(team.memberIds || [])])).filter(Boolean);
        for (const uid of members) {
            try {
                await Notification.create({
                    id: 'notif-' + Date.now().toString() + '-' + Math.random().toString(36).substring(2, 7),
                    userId: uid,
                    type: 'team_disqualified',
                    title: 'Squad Disqualified',
                    message: `Your squad "${team.name}" was disqualified by administration. Reason: ${reason.trim()}`,
                    referenceType: 'team',
                    referenceId: team.id,
                    rejectionReason: reason.trim(),
                    isRead: false
                });
            } catch (ne) {
                console.error('[NOTIF CREATION FAULT]', ne.message);
            }
        }
    }

    res.json({ message: "Squad Disqualified", team });
    await logAdminActivity(req, {
        action: 'DISQUALIFY_TEAM',
        entityType: 'TEAM',
        entityId: team.id,
        description: `Disqualified squad "${team.name}". Reason: ${reason.trim()}`
    });
});

app.post('/api/admin/teams/:id/undo-disqualify', requireAuth, requireRole(['admin']), async (req, res) => {
    const team = await Team.findOneAndUpdate({ id: req.params.id }, { status: 'active' }, { returnDocument: 'after' });
    if (!team) return res.status(404).json({ message: "Squad missing." });

    // Notify members of reinstatement
    const members = Array.from(new Set([team.leaderId, ...(team.memberIds || [])])).filter(Boolean);
    for (const uid of members) {
        try {
            await Notification.create({
                id: 'notif-' + Date.now().toString() + '-' + Math.random().toString(36).substring(2, 7),
                userId: uid,
                type: 'team_updated',
                title: 'Squad Reinstated',
                message: `Your squad "${team.name}" has been restored to active hackathon standing.`,
                referenceType: 'team',
                referenceId: team.id,
                isRead: false
            });
        } catch (ne) {}
    }

    await logAdminActivity(req, {
        action: 'REINSTATE_TEAM',
        entityType: 'TEAM',
        entityId: team.id,
        description: `Reinstated squad "${team.name}" to active status.`
    });

    res.json({ message: "Squad Restored", team });
});

app.post('/api/admin/teams/:id/ban', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const { reason = "Violating platform integrity rules." } = req.body;
        const team = await Team.findOneAndUpdate(
            { id: req.params.id }, 
            { status: 'disqualified', isLocked: true, adminNote: `BANNED: ${reason.trim()}` }, 
            { returnDocument: 'after' }
        );
        if (!team) return res.status(404).json({ message: "Squad missing." });

        // Dispatch In-App Notification to all squad members
        const members = Array.from(new Set([team.leaderId, ...(team.memberIds || [])])).filter(Boolean);
        for (const uid of members) {
            try {
                await Notification.create({
                    id: 'notif-' + Date.now().toString() + '-' + Math.random().toString(36).substring(2, 7),
                    userId: uid,
                    type: 'team_disqualified',
                    title: 'Squad Banned from Hackathon',
                    message: `Your squad "${team.name}" was BANNED by administration. Reason: ${reason.trim()}`,
                    referenceType: 'team',
                    referenceId: team.id,
                    rejectionReason: reason.trim(),
                    isRead: false
                });
            } catch (ne) {}
        }

        await logAdminActivity(req, {
            action: 'BAN_TEAM',
            entityType: 'TEAM',
            entityId: team.id,
            description: `Banned squad "${team.name}". Reason: ${reason.trim()}`
        });

        res.json({ message: `Squad "${team.name}" banned successfully.`, team });
    } catch (e) {
        res.status(500).json({ message: "Failed to ban squad." });
    }
});

app.post('/api/admin/teams/:id/verify', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const team = await Team.findOneAndUpdate({ id: req.params.id }, { status: 'verified', isLocked: true }, { returnDocument: 'after' });
        if (!team) return res.status(404).json({ message: "Squad missing." });

        // Notify squad members of official verified status
        const members = Array.from(new Set([team.leaderId, ...(team.memberIds || [])])).filter(Boolean);
        for (const uid of members) {
            try {
                await Notification.create({
                    id: 'notif-' + Date.now().toString() + '-' + Math.random().toString(36).substring(2, 7),
                    userId: uid,
                    type: 'team_updated',
                    title: 'Squad Officially Verified',
                    message: `Congratulations! Squad "${team.name}" has been officially verified and cleared by Hackathon Administration.`,
                    referenceType: 'team',
                    referenceId: team.id,
                    isRead: false
                });
            } catch (ne) {}
        }

        res.json({ message: "Squad Verified & Cleared", team });
    } catch (e) {
        res.status(500).json({ message: "Failed to verify squad." });
    }
});

app.post('/api/admin/teams/:id/notify', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const { message, title, type } = req.body;
        if (!message || !message.trim()) return res.status(400).json({ message: "Notification message is required." });

        const team = await Team.findOne({ id: req.params.id });
        if (!team) return res.status(404).json({ message: "Squad missing." });

        const members = Array.from(new Set([team.leaderId, ...(team.memberIds || [])])).filter(Boolean);
        for (const uid of members) {
            try {
                await Notification.create({
                    id: 'notif-' + Date.now().toString() + '-' + Math.random().toString(36).substring(2, 7),
                    userId: uid,
                    type: type || 'admin_message',
                    title: title || 'Admin Transmission',
                    message: message.trim(),
                    referenceType: 'team',
                    referenceId: team.id,
                    isRead: false
                });
            } catch (ne) {}
        }

        res.json({ success: true, count: members.length });
    } catch (e) {
        res.status(500).json({ message: "Failed to dispatch notification." });
    }
});

app.post('/api/admin/teams', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const team = new Team({ ...req.body, id: `team-${Date.now()}` });
        await team.save();
        res.json(team);
    } catch (e) {
        res.status(500).json({ message: "Failed to construct squad." });
    }
});

app.put('/api/admin/teams/:id', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const team = await Team.findOneAndUpdate({ id: req.params.id }, req.body, { returnDocument: 'after' });
        if (!team) return res.status(404).json({ message: "Squad not found." });

        // Dispatch notification to squad members
        const members = Array.from(new Set([team.leaderId, ...(team.memberIds || [])])).filter(Boolean);
        const notifyMsg = req.body.notifyMessage?.trim() || `Your squad "${team.name}" details were updated by administration. Status: ${team.status?.toUpperCase() || 'ACTIVE'}.`;
        for (const uid of members) {
            try {
                await Notification.create({
                    id: 'notif-' + Date.now().toString() + '-' + Math.random().toString(36).substring(2, 7),
                    userId: uid,
                    type: 'team_updated',
                    title: 'Squad Parameters Updated',
                    message: notifyMsg,
                    referenceType: 'team',
                    referenceId: team.id,
                    isRead: false
                });
            } catch (ne) {}
        }

        res.json(team);
    } catch (e) {
        res.status(500).json({ message: "Failed to update squad parameters." });
    }
});

app.patch('/api/teams/:id/points', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const { bonusPoints, penaltyPoints } = req.body;
        const team = await Team.findOne({ id: req.params.id });
        if (!team) return res.status(404).json({ message: "Squad matrix missing." });

        if (bonusPoints !== undefined) {
            team.bonusPoints = Number(bonusPoints);
        }
        if (penaltyPoints !== undefined) {
            team.penaltyPoints = Number(penaltyPoints);
        }
        
        await team.save();
        res.json({ message: "Squad points modified successfully.", team });
    } catch (e) {
        res.status(500).json({ message: "Failed to modify squad points.", error: e.message });
    }
});

app.post('/api/teams/:id/invite', requireAuth, requireRole(['student']), async (req, res) => {
    try {
        const team = await Team.findOne({ id: req.params.id });
        if (!team || team.leaderId !== req.user.id) {
            return res.status(403).json({ message: "Only squad leaders can transmit invitations." });
        }
        const activeTeamReg = await Registration.findOne({
            teamId: team.id,
            status: { $in: ['registered', 'confirmed', 'active', 'payment_under_review', 'verified', 'awaiting_payment_proof'] }
        });
        if (team.isLocked || activeTeamReg) {
            return res.status(403).json({ message: "Squad roster is locked for an active hackathon registration. No new invitations can be dispatched." });
        }

        const { receiverId, email } = req.body;
        const targetIdentifier = receiverId || email;
        if (!targetIdentifier) return res.status(400).json({ message: "Receiver ID or email is required." });

        const receiver = await User.findOne(
            targetIdentifier.includes('@') ? { email: targetIdentifier } : { id: targetIdentifier }
        );
        if (!receiver) return res.status(404).json({ message: "Operative not found." });
        if (receiver.teamId) return res.status(400).json({ message: "Operative is already aligned with a squad." });

        const receiverInHackathon = await Registration.findOne({
            $or: [
                { userId: receiver.id },
                ...(receiver.teamId ? [{ teamId: receiver.teamId }] : [])
            ],
            status: { $in: ['registered', 'confirmed', 'active', 'payment_under_review', 'verified', 'awaiting_payment_proof'] }
        });
        if (receiverInHackathon) {
            return res.status(400).json({ message: "Operative is actively participating in a hackathon and cannot join another squad." });
        }

        const existingInvite = await TeamInvitation.findOne({ teamId: team.id, receiverId: receiver.id, status: 'pending' });
        if (existingInvite) return res.status(400).json({ message: "Invitation already dispatched." });

        const invite = new TeamInvitation({
            id: `inv-${Date.now()}`,
            teamId: team.id,
            senderId: req.user.id,
            receiverId: receiver.id
        });
        await invite.save();
        
        const notification = new Notification({
            id: `notif-${Date.now()}`,
            userId: receiver.id,
            title: 'Squad Invitation',
            message: `You have been invited to join the squad (${team.name}).`,
            type: 'team_invite',
            relatedId: invite.id
        });
        await notification.save();
        io.to('user:' + receiver.id).emit('notification:new', notification);
        io.to('user:' + receiver.id).emit('team:invite_received', invite);

        res.json(invite);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});
app.post('/api/teams/accept-invite/:inviteId', requireAuth, requireRole(['student']), async (req, res) => {
    let team;
    let teammate;
    try {
        const invite = await TeamInvitation.findOne({ id: req.params.inviteId, receiverId: req.user.id });
        if (!invite) return res.status(404).json({ message: "Invite not found or expired." });

        // A committed acceptance can be replayed only when all durable records agree.
        if (invite.status === 'accepted') {
            const [acceptedTeam, acceptedUser] = await Promise.all([
                Team.findOne({ id: invite.teamId, memberIds: req.user.id }),
                User.findOne({ id: req.user.id, teamId: invite.teamId })
            ]);
            if (acceptedTeam && acceptedUser) return res.json(acceptedTeam);
            return res.status(409).json({ message: "This invitation was accepted, but membership needs administrator reconciliation." });
        }
        if (invite.status !== 'pending') return res.status(404).json({ message: "Invite not found or expired." });

        let joinedTeam;
        try {
            await mongoose.connection.transaction(async (session) => {
                const pendingInvite = await TeamInvitation.findOne({ id: invite.id, receiverId: req.user.id, status: 'pending' }).session(session);
                if (!pendingInvite || pendingInvite.teamId !== invite.teamId) {
                    const error = new Error('Invitation is no longer pending.');
                    error.code = 'INVITE_CONFLICT';
                    throw error;
                }
                teammate = await User.findOne({ id: req.user.id }).session(session);
                if (!teammate) {
                    const error = new Error('Invitee account not found.');
                    error.code = 'INVITEE_MISSING';
                    throw error;
                }
                if (teammate.teamLeaveCooldownUntil && new Date(teammate.teamLeaveCooldownUntil) > new Date()) {
                    const error = new Error('Team departure cooldown is active.');
                    error.code = 'INVITE_COOLDOWN';
                    throw error;
                }
                if (teammate.teamId || await Team.exists({ memberIds: req.user.id }).session(session)) {
                    const error = new Error('Invitee already belongs to a squad.');
                    error.code = 'INVITEE_ASSIGNED';
                    throw error;
                }
                const activeUserReg = await Registration.exists({
                    $or: [{ userId: req.user.id }, { 'rosterMembers.userId': req.user.id }],
                    status: { $in: ['registered', 'confirmed', 'active', 'payment_under_review', 'verified', 'awaiting_payment_proof'] }
                }).session(session);
                if (activeUserReg) {
                    const error = new Error('Invitee is registered for an active event.');
                    error.code = 'INVITEE_ACTIVE_REGISTRATION';
                    throw error;
                }
                const currentTeam = await Team.findOne({ id: invite.teamId }).session(session);
                if (!currentTeam) {
                    const error = new Error('Invitation team no longer exists.');
                    error.code = 'INVITE_TEAM_MISSING';
                    throw error;
                }
                const activeTeamReg = await Registration.exists({
                    teamId: currentTeam.id,
                    status: { $in: ['registered', 'confirmed', 'active', 'payment_under_review', 'verified', 'awaiting_payment_proof'] }
                }).session(session);
                if (currentTeam.isLocked || activeTeamReg) {
                    const error = new Error('Squad roster is locked for an active event.');
                    error.code = 'INVITE_TEAM_LOCKED';
                    throw error;
                }
                const hackathon = currentTeam.hackathonId ? await Hackathon.findOne({ id: currentTeam.hackathonId }).session(session) : null;
                const maxAllowed = hackathon ? hackathon.maxTeamSize || hackathon.teamSizeMax || 4 : 4;
                if ((currentTeam.memberIds || []).length >= maxAllowed) {
                    const error = new Error(`Squad capacity reached (${maxAllowed} members).`);
                    error.code = 'INVITE_TEAM_FULL';
                    throw error;
                }
                const reservation = await reserveUserTeam(req.user.id, currentTeam.id, session);
                if (reservation.modifiedCount !== 1) {
                    const error = new Error('Invitee membership changed.');
                    error.code = 'INVITEE_ASSIGNED';
                    throw error;
                }
                joinedTeam = await Team.findOneAndUpdate({
                    id: currentTeam.id,
                    isLocked: { $ne: true },
                    memberIds: { $ne: req.user.id },
                    $expr: { $lt: [{ $size: { $ifNull: ['$memberIds', []] } }, maxAllowed] }
                }, { $addToSet: { memberIds: req.user.id } }, { returnDocument: 'after', session });
                if (!joinedTeam) {
                    const error = new Error('The squad roster changed or reached capacity.');
                    error.code = 'INVITE_TEAM_CONFLICT';
                    throw error;
                }
                const acceptedInvite = await TeamInvitation.findOneAndUpdate(
                    { id: invite.id, receiverId: req.user.id, teamId: currentTeam.id, status: 'pending' },
                    { $set: { status: 'accepted', respondedAt: new Date() } },
                    { returnDocument: 'after', session }
                );
                if (!acceptedInvite) {
                    const error = new Error('Invitation is no longer pending.');
                    error.code = 'INVITE_CONFLICT';
                    throw error;
                }
            });
        } catch (error) {
            if (isMongoTransactionUnavailable(error)) return res.status(503).json({ message: "Invitation acceptance is unavailable because the database does not support the required transaction." });
            if (error.code === 'INVITE_CONFLICT') return res.status(409).json({ message: "This invitation is no longer available." });
            if (error.code === 'INVITEE_MISSING' || error.code === 'INVITE_TEAM_MISSING') return res.status(404).json({ message: "Invitee or team no longer exists." });
            if (error.code === 'INVITE_COOLDOWN') return res.status(403).json({ message: error.message });
            if (error.code === 'INVITEE_ASSIGNED') return res.status(409).json({ message: "You are already assigned to a squad. Leave it before accepting another invitation." });
            if (error.code === 'INVITEE_ACTIVE_REGISTRATION') return res.status(409).json({ message: "You are already registered for an active event and cannot join another squad." });
            if (error.code === 'INVITE_TEAM_LOCKED') return res.status(403).json({ message: "Squad roster is locked for an active hackathon registration. Invitations cannot be accepted." });
            if (error.code === 'INVITE_TEAM_FULL' || error.code === 'INVITE_TEAM_CONFLICT') return res.status(409).json({ message: error.message });

            // A transaction may commit while its acknowledgment is lost. Report
            // success only if invitation, user, and roster now agree durably.
            const [persistedInvite, persistedTeam, persistedUser] = await Promise.all([
                TeamInvitation.findOne({ id: invite.id, receiverId: req.user.id }).lean(),
                Team.findOne({ id: invite.teamId, memberIds: req.user.id }).lean(),
                User.findOne({ id: req.user.id, teamId: invite.teamId }).lean()
            ]);
            if (persistedInvite?.teamId === invite.teamId && persistedInvite.status === 'accepted' && persistedTeam && persistedUser) {
                joinedTeam = persistedTeam;
                teammate = persistedUser;
            } else if (persistedInvite?.status === 'accepted') {
                console.error('[INVITE ACCEPT RECONCILIATION REQUIRED]', invite.id, req.user.id);
                return res.status(500).json({ message: "Invitation acceptance needs administrator reconciliation." });
            } else {
                throw error;
            }
        }
        team = joinedTeam;
    } catch (error) {
        return res.status(500).json({ error: error.message });
    }

    // Dispatches: Teammate receives email AND in-app notification; Leader receives email only
    try {
        const leaderUser = await User.findOne({ id: team.leaderId }).lean();
        const teammateUser = teammate || await User.findOne({ id: req.user.id }).lean();

        // 1. Teammate Email & Notification
        if (teammateUser?.email) {
            sendTeammateJoinedEmail(teammateUser.email, teammateUser.name || 'Operative', team.name, leaderUser?.name || 'Squad Leader').catch(() => {});
        }
        await Notification.create({
            id: `notif-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
            userId: req.user.id,
            title: `Joined Squad: ${team.name}`,
            message: `You have successfully joined squad ${team.name} led by ${leaderUser?.name || 'Squad Leader'}.`,
            type: 'team_updated',
            referenceType: 'team',
            referenceId: team.id,
            isRead: false
        }).catch(() => {});

        // 2. Squad Leader Email ONLY
        if (leaderUser?.email) {
            sendTeamLeaderNewMemberEmail(leaderUser.email, leaderUser.name || 'Squad Leader', team.name, teammateUser?.name || 'Operative', teammateUser?.email || '').catch(() => {});
        }
    } catch (notifErr) {
        console.error('[TEAM JOIN NOTIF ERROR]', notifErr.message);
    }

    res.json(team);
});
app.get('/api/teams/invitations/me', requireAuth, requireRole(['student']), async (req, res) => {
    const invites = await TeamInvitation.find({ receiverId: req.user.id, status: 'pending' });
    res.json(invites);
});
app.get('/api/teams/invitations/:inviteId', requireAuth, requireRole(['student']), async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
    const invitation = await TeamInvitation.findOne({
        id: req.params.inviteId,
        receiverId: req.user.id,
        status: 'pending'
    }).select('id teamId senderId status createdAt').lean();
    if (!invitation) return res.status(404).json({ message: 'Invitation not found or expired.' });

    const [team, sender] = await Promise.all([
        Team.findOne({ id: invitation.teamId }).select('id name').lean(),
        User.findOne({ id: invitation.senderId }).select('id name profilePicture').lean()
    ]);
    if (!team || !sender) return res.status(404).json({ message: 'Invitation not found or expired.' });

    res.json({
        invitation: { id: invitation.id, status: invitation.status, createdAt: invitation.createdAt },
        team: { id: team.id, name: team.name },
        sender: { id: sender.id, name: sender.name, profilePicture: sender.profilePicture || null }
    });
});

app.post('/api/teams/:id/select-problem', requireAuth, requireRole(['student']), async (req, res) => {
    const { problemId } = req.body;
    const team = await Team.findOne({ id: req.params.id });

    if (!team) return res.status(404).json({ message: "Squad not found in mainframe." });
    if (team.leaderId !== req.user.id) return res.status(403).json({ message: "Squad directive: Only leaders can select the project vector." });
    if (team.isSubmitted) return res.status(403).json({ message: "Payload already deployed. Architecture locked." });

    const [problem] = await getPublicProblemStatements({ id: problemId });
    if (!problem) return res.status(404).json({ message: "Valid published matrix not located." });
    
    if (problem.hackathonId && problem.hackathonId !== team.hackathonId) {
        return res.status(403).json({ message: "Problem does not belong to this hackathon." });
    }

    team.problemId = problem.id;
    await team.save();
    res.json(team);
});

// SQUAD RECRUITMENT AND MANAGEMENT (EPIC 4/5)
app.post('/api/teams/:id/request', requireAuth, requireRole(['student', 'admin']), async (req, res) => {
    try {
        const team = await Team.findOne({ id: req.params.id });
        if (!team) return res.status(404).json({ message: "Squad not found." });
        if (req.user.teamId) return res.status(400).json({ message: "You are already bound to a squad." });
        if (team.memberIds.length >= 4) return res.status(403).json({ message: "Squad slots full." });

        const activeTeamReg = await Registration.findOne({
            teamId: team.id,
            status: { $in: ['registered', 'confirmed', 'active', 'payment_under_review', 'verified', 'awaiting_payment_proof'] }
        });
        if (team.isLocked || activeTeamReg) {
            return res.status(403).json({ message: "Cannot request to join: This squad is actively participating in a hackathon with locked rosters." });
        }

        const activeUserReg = await Registration.findOne({
            userId: req.user.id,
            status: { $in: ['registered', 'confirmed', 'active', 'payment_under_review', 'verified', 'awaiting_payment_proof'] }
        });
        if (activeUserReg) {
            return res.status(403).json({ message: "Cannot request to join: You are actively participating in a hackathon." });
        }

        const existing = await TeamJoinRequest.findOne({ teamId: team.id, userId: req.user.id, status: 'pending' });
        if (existing) return res.status(400).json({ message: "Join signature already deployed." });

        const reqData = new TeamJoinRequest({
            id: `tjr-${Date.now()}`,
            teamId: team.id,
            userId: req.user.id,
            status: 'pending'
        });
        await reqData.save();

        const notification = new Notification({
            id: `notif-${Date.now()}`,
            userId: team.leaderId,
            title: 'New Join Request',
            message: `${req.user.name || 'A user'} wants to join your squad (${team.name}).`,
            type: 'join_request',
            relatedId: reqData.id
        });
        await notification.save();

        res.json(reqData);
    } catch (e) { res.status(500).json({ error: e.message }) }
});

app.get('/api/teams/requests/me', requireAuth, requireRole(['student', 'admin']), async (req, res) => {
    if (!req.user.teamId) return res.json([]);
    const team = await Team.findOne({ id: req.user.teamId });
    if (!team || team.leaderId !== req.user.id) return res.json([]);

    const requests = await TeamJoinRequest.find({ teamId: team.id, status: 'pending' });
    res.json(requests);
});

app.post('/api/teams/requests/:id/:action', requireAuth, requireRole(['student', 'admin']), async (req, res) => {
    try {
        const { action } = req.params; // 'accept' | 'reject'
        if (action !== 'accept' && action !== 'reject') return res.status(400).json({ message: "Action must be accept or reject." });

        const request = await TeamJoinRequest.findOne({ id: req.params.id });
        if (!request) return res.status(404).json({ message: "Join signature not found." });

        const team = await Team.findOne({ id: request.teamId });
        if (!team || team.leaderId !== req.user.id) return res.status(403).json({ message: "Squad Leader clearance required." });

        if (action === 'accept' && request.status === 'approved') {
            const [approvedTeam, approvedUser] = await Promise.all([
                Team.findOne({ id: request.teamId, memberIds: request.userId }),
                User.findOne({ id: request.userId, teamId: request.teamId })
            ]);
            if (approvedTeam && approvedUser) return res.json({ message: "Signature accepted.", team: approvedTeam });
            return res.status(409).json({ message: "This request is approved, but membership needs administrator reconciliation." });
        }
        if (request.status !== 'pending') return res.status(404).json({ message: "Join signature not found." });

        if (action === 'accept') {
            let joinedTeam;
            let student;
            try {
                await mongoose.connection.transaction(async (session) => {
                    const pendingRequest = await TeamJoinRequest.findOne({ id: request.id, status: 'pending' }).session(session);
                    if (!pendingRequest || pendingRequest.userId !== request.userId || pendingRequest.teamId !== request.teamId) {
                        const error = new Error('Join request is no longer pending.');
                        error.code = 'JOIN_REQUEST_CONFLICT';
                        throw error;
                    }
                    const currentTeam = await Team.findOne({ id: request.teamId }).session(session);
                    if (!currentTeam || currentTeam.leaderId !== req.user.id) {
                        const error = new Error('Team authorization changed.');
                        error.code = 'JOIN_REQUEST_FORBIDDEN';
                        throw error;
                    }
                    const hackathon = currentTeam.hackathonId ? await Hackathon.findOne({ id: currentTeam.hackathonId }).session(session) : null;
                    const maxAllowed = hackathon ? hackathon.maxTeamSize || hackathon.teamSizeMax || 4 : 4;
                    const activeTeamReg = await Registration.exists({
                        teamId: currentTeam.id,
                        status: { $in: ['registered', 'confirmed', 'active', 'payment_under_review', 'verified', 'awaiting_payment_proof'] }
                    }).session(session);
                    if (currentTeam.isLocked || activeTeamReg) {
                        const error = new Error('The squad roster is locked for an active event.');
                        error.code = 'JOIN_REQUEST_TEAM_LOCKED';
                        throw error;
                    }
                    if ((currentTeam.memberIds || []).length >= maxAllowed) {
                        const error = new Error(`Squad capacity reached (${maxAllowed} members).`);
                        error.code = 'JOIN_REQUEST_TEAM_FULL';
                        throw error;
                    }

                    student = await User.findOne({ id: request.userId }).session(session);
                    if (!student) {
                        const error = new Error('Operative account not found.');
                        error.code = 'JOIN_REQUEST_USER_MISSING';
                        throw error;
                    }
                    if (student.teamLeaveCooldownUntil && new Date(student.teamLeaveCooldownUntil) > new Date()) {
                        const error = new Error('Operative team departure cooldown is active.');
                        error.code = 'JOIN_REQUEST_COOLDOWN';
                        throw error;
                    }
                    if (student.teamId || await Team.exists({ memberIds: request.userId }).session(session)) {
                        const error = new Error('Operative already aligned with another squad.');
                        error.code = 'JOIN_REQUEST_USER_ASSIGNED';
                        throw error;
                    }
                    const activeUserReg = await Registration.exists({
                        $or: [{ userId: request.userId }, { 'rosterMembers.userId': request.userId }],
                        status: { $in: ['registered', 'confirmed', 'active', 'payment_under_review', 'verified', 'awaiting_payment_proof'] }
                    }).session(session);
                    if (activeUserReg) {
                        const error = new Error('Operative is actively participating in a hackathon.');
                        error.code = 'JOIN_REQUEST_ACTIVE_REGISTRATION';
                        throw error;
                    }

                    const reservation = await reserveUserTeam(request.userId, currentTeam.id, session);
                    if (reservation.modifiedCount !== 1) {
                        const error = new Error('Operative membership changed.');
                        error.code = 'JOIN_REQUEST_MEMBERSHIP_CONFLICT';
                        throw error;
                    }
                    joinedTeam = await Team.findOneAndUpdate({
                        id: currentTeam.id,
                        leaderId: req.user.id,
                        isLocked: { $ne: true },
                        memberIds: { $ne: request.userId },
                        $expr: { $lt: [{ $size: { $ifNull: ['$memberIds', []] } }, maxAllowed] }
                    }, { $addToSet: { memberIds: request.userId } }, { returnDocument: 'after', session });
                    if (!joinedTeam) {
                        const error = new Error('The squad roster changed or reached capacity.');
                        error.code = 'JOIN_REQUEST_TEAM_CONFLICT';
                        throw error;
                    }
                    const approvedRequest = await TeamJoinRequest.findOneAndUpdate(
                        { id: request.id, userId: request.userId, teamId: currentTeam.id, status: 'pending' },
                        { $set: { status: 'approved', respondedAt: new Date() } },
                        { returnDocument: 'after', session }
                    );
                    if (!approvedRequest) {
                        const error = new Error('Join request is no longer pending.');
                        error.code = 'JOIN_REQUEST_CONFLICT';
                        throw error;
                    }
                });
            } catch (error) {
                if (isMongoTransactionUnavailable(error)) return res.status(503).json({ message: "Join-request approval is temporarily unavailable because the database does not support the required transaction." });
                if (error.code === 'JOIN_REQUEST_CONFLICT') return res.status(409).json({ message: "This join request is no longer available." });
                if (error.code === 'JOIN_REQUEST_FORBIDDEN') return res.status(403).json({ message: "Squad Leader clearance required." });
                if (error.code === 'JOIN_REQUEST_TEAM_LOCKED') return res.status(403).json({ message: "Cannot approve: this squad is actively participating in an event with a locked roster." });
                if (error.code === 'JOIN_REQUEST_TEAM_FULL') return res.status(403).json({ message: error.message });
                if (error.code === 'JOIN_REQUEST_USER_MISSING') return res.status(404).json({ message: "Operative account not found." });
                if (error.code === 'JOIN_REQUEST_COOLDOWN') return res.status(403).json({ message: error.message });
                if (error.code === 'JOIN_REQUEST_USER_ASSIGNED') return res.status(400).json({ message: "Operative already aligned with another squad." });
                if (error.code === 'JOIN_REQUEST_ACTIVE_REGISTRATION') return res.status(403).json({ message: "Operative is actively participating in a hackathon." });
                if (error.code === 'JOIN_REQUEST_MEMBERSHIP_CONFLICT' || error.code === 'JOIN_REQUEST_TEAM_CONFLICT') return res.status(409).json({ message: "The squad roster changed. Reload the request and try again." });

                // A transaction commit acknowledgment can be lost after all
                // three writes persist. Treat that outcome as success only
                // when this request still identifies the same user and team
                // and the durable membership plus terminal status agree.
                const [persistedRequest, persistedTeam, persistedUser] = await Promise.all([
                    TeamJoinRequest.findOne({ id: request.id }).lean(),
                    Team.findOne({ id: request.teamId, memberIds: request.userId }).lean(),
                    User.findOne({ id: request.userId, teamId: request.teamId }).lean()
                ]);
                if (persistedRequest?.userId === request.userId && persistedRequest?.teamId === request.teamId && persistedRequest.status === 'approved' && persistedTeam && persistedUser) {
                    return res.json({ message: "Signature accepted.", team: persistedTeam });
                }
                throw error;
            }
            
            // Dispatches: Teammate receives email AND in-app notification; Leader receives email only
            try {
                const leaderUser = req.user;
                if (student?.email) {
                    sendTeammateJoinedEmail(student.email, student.name || 'Operative', team.name, leaderUser?.name || 'Squad Leader').catch(() => {});
                }
                const notification = new Notification({
                    id: `notif-${Date.now()}`,
                    userId: request.userId,
                    title: `Join Request Accepted: ${team.name}`,
                    message: `You have been accepted into the squad (${team.name}) led by ${leaderUser?.name || 'Squad Leader'}.`,
                    type: 'team_updated',
                    referenceType: 'team',
                    referenceId: team.id
                });
                await notification.save().catch(() => {});

                if (leaderUser?.email) {
                    sendTeamLeaderNewMemberEmail(leaderUser.email, leaderUser.name || 'Squad Leader', team.name, student.name || 'Operative', student.email || '').catch(() => {});
                }
            } catch (notifErr) {
                console.error('[REQUEST ACCEPT NOTIF ERROR]', notifErr.message);
            }
        } else {
            const rejectedRequest = await TeamJoinRequest.findOneAndUpdate(
                { id: request.id, status: 'pending' },
                { $set: { status: 'rejected', respondedAt: new Date() } },
                { returnDocument: 'after' }
            );
            if (!rejectedRequest) return res.status(409).json({ message: "This join request is no longer available." });

            const notification = new Notification({
                id: `notif-${Date.now()}`,
                userId: request.userId,
                title: 'Join Request Rejected',
                message: `Your request to join the squad (${team.name}) was rejected.`,
                type: 'system',
                relatedId: team.id
            });
            await notification.save();
        }
        res.json({ message: `Signature ${action}ed.` });
    } catch (e) { res.status(500).json({ error: e.message }) }
});

// NOTIFICATION CENTER ENDPOINTS
app.get('/api/notifications', requireAuth, async (req, res) => {
    try {
        const notifs = await Notification.find({ userId: req.user.id }).sort({ createdAt: -1 }).limit(100);
        res.json(notifs);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.patch('/api/notifications/:id/read', requireAuth, async (req, res) => {
    try {
        const notif = await Notification.findOneAndUpdate(
            { id: req.params.id, userId: req.user.id },
            { $set: { isRead: true } },
            { returnDocument: 'after' }
        );
        if (!notif) return res.status(404).json({ message: "Notification not found." });
        res.json({ success: true, notification: notif });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.patch('/api/notifications/read-all', requireAuth, async (req, res) => {
    try {
        await Notification.updateMany(
            { userId: req.user.id, isRead: false },
            { $set: { isRead: true } }
        );
        res.json({ success: true, message: "All notifications marked as read." });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.delete('/api/notifications/:id', requireAuth, async (req, res) => {
    try {
        const result = await Notification.findOneAndDelete({ id: req.params.id, userId: req.user.id });
        if (!result) return res.status(404).json({ message: "Notification not found." });
        res.json({ success: true, message: "Notification deleted." });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/notifications/clear-selected', requireAuth, async (req, res) => {
    try {
        const { ids } = req.body;
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ message: "Array of notification IDs is required." });
        }
        const result = await Notification.deleteMany({ id: { $in: ids }, userId: req.user.id });
        res.json({ success: true, deletedCount: result.deletedCount });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.delete('/api/notifications', requireAuth, async (req, res) => {
    try {
        const result = await Notification.deleteMany({ userId: req.user.id });
        res.json({ success: true, deletedCount: result.deletedCount });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/teams/:id/kick', requireAuth, requireRole(['student', 'admin']), async (req, res) => {
    try {
        const { userId } = req.body;
        const team = await Team.findOne({ id: req.params.id });
        if (!team || team.leaderId !== req.user.id) return res.status(403).json({ message: "Squad Leader clearance required." });
        if (team.leaderId === userId) return res.status(403).json({ message: "System Error: Cannot purge designated Leader." });
        if (team.isLocked) {
            return res.status(403).json({ message: "Squad roster is locked for an active hackathon registration. Operatives cannot be removed." });
        }

        team.memberIds = team.memberIds.filter(id => id !== userId);
        await team.save();
        await User.findOneAndUpdate({ id: userId }, { teamId: null, teamLeaveCooldownUntil: null });
        await evictTeamMemberFromChat(userId, team.id);

        // Dispatch official expulsion notification to the removed operative
        const kickNotification = new Notification({
            id: `notif-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
            userId: userId,
            title: 'Squad Expulsion Notice',
            message: `You have been removed from squad "${team.name}" by the Squad Leader.`,
            type: 'warning',
            referenceType: 'team',
            referenceId: team.id,
            isRead: false,
            read: false,
            createdAt: new Date()
        });
        await kickNotification.save();
        io.to('user:' + userId).emit('notification:new', kickNotification);
        io.to('user:' + userId).emit('team:kicked', { teamId: team.id });

        res.json({ message: "Operative purged from squad.", notification: kickNotification });
    } catch (e) { res.status(500).json({ error: e.message }) }
});
// SUBMISSIONS & WORKSPACE
app.post('/api/teams/:id/problem', requireAuth, requireRole(['student']), async (req, res) => {
    const { problemId } = req.body;
    const uid = req.user.id || req.user._id;
    const team = await Team.findOneAndUpdate({
        id: req.params.id,
        $or: [
            { leaderId: req.user.id },
            { leaderId: String(req.user._id || '') },
            { leaderId: req.user.email },
            { memberIds: req.user.id }
        ]
    }, { problemStatementId: problemId, problemId }, { returnDocument: 'after' });
    if (!team) return res.status(403).json({ message: "Only team leaders can select a problem statement." });
    res.json(team);
});



app.post('/api/submissions', requireAuth, requireRole(['student']), async (req, res) => {
    const { teamId, repositoryUrl, demoUrl, description, projectTitle } = req.body;
    const team = await Team.findOne({ id: teamId, memberIds: req.user.id });
    if (!team) return res.status(403).json({ message: "Not a core member of this team." });

    if (team.leaderId !== req.user.id) {
        return res.status(403).json({ message: "Only the squad leader can submit the final project." });
    }

    const isSafeExternalUrl = value => {
        if (value == null || value === '') return true;
        if (typeof value !== 'string' || value.length > 2048) return false;
        try {
            const parsed = new URL(value);
            return parsed.protocol === 'https:' || parsed.protocol === 'http:';
        } catch {
            return false;
        }
    };
    if (!isSafeExternalUrl(repositoryUrl) || !isSafeExternalUrl(demoUrl)) {
        return res.status(400).json({ message: "Submission links must be valid HTTP or HTTPS URLs." });
    }

    // Epic D: Final Submission Lock
    if (team.isSubmitted || team.status === 'submitted') {
        return res.status(403).json({ message: "Project stream is LOCKED. Final submission has already been recorded for evaluation." });
    }

    // Check hackathon submission deadline
    if (team.hackathonId) {
        const hackathon = await Hackathon.findOne({ id: team.hackathonId });
        if (hackathon) {
            if (hackathon.status === 'evaluation' || hackathon.status === 'completed') {
                return res.status(403).json({ message: "Submissions for this hackathon are officially closed." });
            }
            if (hackathon.submissionDeadline && new Date() > new Date(hackathon.submissionDeadline)) {
                return res.status(403).json({ message: "Submission deadline has elapsed. Late submissions are not accepted." });
            }
        }
    }

    // Claim the final submission transition atomically before creating its record.
    const claimedTeam = await Team.findOneAndUpdate(
        { id: team.id, leaderId: req.user.id, memberIds: req.user.id, isSubmitted: { $ne: true }, status: { $ne: 'submitted' } },
        { $set: { isSubmitted: true, status: 'submitted', repositoryUrl, demoUrl } },
        { returnDocument: 'after' }
    );
    if (!claimedTeam) {
        return res.status(409).json({ message: "Project submission has already been recorded." });
    }

    try {
        const submission = await Submission.create({
            id: `sub-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            teamId,
            hackathonId: team.hackathonId,
            projectId: (await Project.findOne({ teamId: team.id, hackathonId: team.hackathonId }))?.id,
            submittedBy: req.user.id,
            projectTitle,
            description,
            githubUrl: repositoryUrl,
            liveDemoUrl: demoUrl,
            submittedAt: new Date(),
            status: 'submitted'
        });
        return res.json(submission);
    } catch (error) {
        // Restore the prior state if the record write fails; only undo this claim.
        await Team.updateOne(
            { id: team.id, isSubmitted: true, status: 'submitted', repositoryUrl, demoUrl },
            { $set: { isSubmitted: false, status: team.status || 'active', repositoryUrl: team.repositoryUrl || '', demoUrl: team.demoUrl || '' } }
        ).catch(() => {});
        console.error('[SUBMISSION] Failed to create final submission record.', error);
        return res.status(500).json({ message: "Failed to create project submission." });
    }
});

// ADMIN TEST CASE: SEED / RUN TEST SUBMISSION FLOW
app.post('/api/admin/submissions/test-submission', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const testSquadId = req.body.teamId || `team-test-${Date.now().toString(36)}`;
        let team = await Team.findOne({ id: testSquadId });
        if (team && team.isTest !== true) {
            return res.status(409).json({ message: "Test submissions can only be attached to a team explicitly marked as test data." });
        }
        if (!team) {
            team = await Team.create({
                id: testSquadId,
                name: req.body.teamName || `Quantum Codex [Test Squad]`,
                leaderId: req.user.id,
                memberIds: [req.user.id],
                hackathonId: req.body.hackathonId || 'hack-default',
                status: 'submitted',
                isSubmitted: true,
                repositoryUrl: req.body.githubUrl || "https://github.com/codesrijan/quantum-codex-test",
                demoUrl: req.body.liveDemoUrl || "https://quantum-codex.vercel.app",
                isTest: true
            });
        }

        const submissionId = `sub-test-${Date.now().toString(36)}`;
        const testSub = await Submission.create({
            id: submissionId,
            hackathonId: team.hackathonId || 'hack-default',
            teamId: team.id,
            submittedBy: req.user.id,
            version: 1,
            projectTitle: req.body.projectTitle || "Project Vanguard: Resilient Mesh Operating Network",
            description: req.body.description || "Zero-trust peer-to-peer communication framework operating over mesh topologies with offline payload validation.",
            solution: "Autonomous packet routing with local cryptographic ledger synchronization.",
            technologies: ["TypeScript", "Rust", "WebRTC", "TanStack", "Node.js"],
            githubUrl: req.body.githubUrl || "https://github.com/codesrijan/project-vanguard-mesh",
            liveDemoUrl: req.body.liveDemoUrl || "https://vanguard-mesh-demo.vercel.app",
            figmaUrl: "https://figma.com/@codesrijan/vanguard-spec",
            demoVideoUrl: "https://youtu.be/vanguard-test-demo",
            submittedAt: new Date(),
            status: 'submitted',
            isTest: true
        });

        res.json({
            success: true,
            message: `Test submission [${submissionId}] successfully generated for squad "${team.name}".`,
            submission: testSub,
            team
        });
    } catch (e) {
        console.error("Test submission generator error:", e);
        res.status(500).json({ message: "Failed to generate test submission: " + e.message });
    }
});

installRolePortals(app, logAdminActivity);

// --- DIRECT MENTOR GUIDANCE & NOTES RESILIENCE ---
app.get('/api/mentor/teams/:id/notes', requireAuth, requireRole(['mentor', 'admin']), async (req, res) => {
    try {
        const notes = await MentorSession.find({
            teamId: req.params.id,
            title: 'Private mentor note'
        }).sort({ createdAt: -1 }).lean();
        res.json(notes || []);
    } catch (e) {
        res.status(500).json({ message: "Failed to fetch squad notes: " + e.message });
    }
});

app.post('/api/mentor/teams/:id/notes', requireAuth, requireRole(['mentor', 'admin']), async (req, res) => {
    try {
        const team = await Team.findOne({ id: req.params.id }).lean();
        if (!team) return res.status(404).json({ message: "Squad not found." });
        const noteText = typeof req.body.notes === 'string' ? req.body.notes.trim() : '';
        if (!noteText || noteText.length > 5000) {
            return res.status(400).json({ message: "Note must be between 1 and 5000 characters." });
        }
        const noteId = `note-${crypto.randomUUID()}`;
        const newNote = await MentorSession.create({
            id: noteId,
            mentorId: req.user.id,
            teamId: team.id,
            hackathonId: team.hackathonId || '',
            title: 'Private mentor note',
            notes: noteText,
            status: 'completed'
        });
        res.status(201).json(newNote);
    } catch (e) {
        res.status(500).json({ message: "Failed to save private note: " + e.message });
    }
});

app.post('/api/mentor/requests/:id/respond', requireAuth, requireRole(['mentor', 'admin']), async (req, res) => {
    try {
        const request = await MentorRequest.findOne({ id: req.params.id });
        if (!request) return res.status(404).json({ message: "Guidance request not found." });
        const msg = req.body.message ?? req.body.notes ?? '';
        if (!msg || typeof msg !== 'string' || !msg.trim()) {
            return res.status(400).json({ message: "Response message is required." });
        }
        const respItem = {
            id: `resp-${crypto.randomUUID()}`,
            authorId: req.user.id,
            message: msg.trim(),
            createdAt: new Date()
        };
        request.responses = request.responses || [];
        request.responses.push(respItem);
        request.status = 'accepted';
        request.mentorId = request.mentorId || req.user.id;
        request.acceptedAt = request.acceptedAt || new Date();
        if (req.body.meetLink && /^https:\/\//i.test(req.body.meetLink)) {
            request.meetLink = req.body.meetLink;
        }
        await request.save();
        res.json(request);
    } catch (e) {
        res.status(500).json({ message: "Failed to post guidance response: " + e.message });
    }
});

app.post('/api/mentor/requests/:id/resolve', requireAuth, requireRole(['mentor', 'admin']), async (req, res) => {
    try {
        const request = await MentorRequest.findOne({ id: req.params.id });
        if (!request) return res.status(404).json({ message: "Guidance request not found." });
        request.status = 'resolved';
        request.resolvedAt = new Date();
        request.resolvedBy = req.user.id;
        await request.save();
        res.json(request);
    } catch (e) {
        res.status(500).json({ message: "Failed to resolve guidance request: " + e.message });
    }
});

app.post('/api/mentor/requests/:id/reopen', requireAuth, requireRole(['mentor', 'admin', 'student']), async (req, res) => {
    try {
        const request = await MentorRequest.findOne({ id: req.params.id });
        if (!request) return res.status(404).json({ message: "Guidance request not found." });
        if (request.status !== 'resolved') {
            return res.status(409).json({ message: "Only resolved requests can be reopened." });
        }
        request.status = 'accepted';
        request.reopenedAt = new Date();
        request.reopenedBy = req.user.id;
        await request.save();
        res.json(request);
    } catch (e) {
        res.status(500).json({ message: "Failed to reopen guidance request: " + e.message });
    }
});

// --- DIRECT ADMIN ROLE ASSIGNMENTS & RUBRIC RESILIENCE ---
app.get('/api/admin/judge-assignments', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const rows = await JudgeAssignment.find().lean();
        res.json(rows || []);
    } catch (e) {
        res.status(500).json({ message: "Failed to fetch judge assignments: " + e.message });
    }
});

app.post('/api/admin/judge-assignments', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const { judgeId, hackathonId, projectId, teamId } = req.body || {};
        const targetProjectId = projectId || teamId;
        if (!judgeId || !hackathonId || !targetProjectId) {
            return res.status(400).json({ message: "judgeId, hackathonId, and projectId are required." });
        }
        const id = `judge-assignment-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
        const row = await JudgeAssignment.create({
            id,
            judgeId,
            hackathonId,
            projectId: targetProjectId,
            teamId: teamId || targetProjectId,
            assignedBy: req.user.id,
            status: 'assigned',
            assignedAt: new Date()
        });
        res.status(201).json(row);
    } catch (e) {
        res.status(500).json({ message: "Failed to create judge assignment: " + e.message });
    }
});

app.delete('/api/admin/judge-assignments/:id', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const row = await JudgeAssignment.findOneAndUpdate(
            { id: req.params.id },
            { $set: { status: 'reassigned' } },
            { returnDocument: 'after' }
        );
        res.json(row || { message: "Assignment deleted." });
    } catch (e) {
        res.status(500).json({ message: "Failed to delete judge assignment: " + e.message });
    }
});

app.get('/api/admin/mentor-assignments', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const rows = await MentorAssignment.find().lean();
        res.json(rows || []);
    } catch (e) {
        res.status(500).json({ message: "Failed to fetch mentor assignments: " + e.message });
    }
});

app.post('/api/admin/mentor-assignments', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const { mentorId, hackathonId, teamId } = req.body || {};
        if (!mentorId || !hackathonId || !teamId) {
            return res.status(400).json({ message: "mentorId, hackathonId, and teamId are required." });
        }
        const id = `mentor-assignment-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
        const row = await MentorAssignment.create({
            id,
            mentorId,
            hackathonId,
            teamId,
            assignedBy: req.user.id,
            status: 'assigned',
            assignedAt: new Date()
        });
        res.status(201).json(row);
    } catch (e) {
        res.status(500).json({ message: "Failed to create mentor assignment: " + e.message });
    }
});

app.delete('/api/admin/mentor-assignments/:id', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const row = await MentorAssignment.findOneAndUpdate(
            { id: req.params.id },
            { $set: { status: 'reassigned' } },
            { returnDocument: 'after' }
        );
        res.json(row || { message: "Assignment deleted." });
    } catch (e) {
        res.status(500).json({ message: "Failed to delete mentor assignment: " + e.message });
    }
});

app.get('/api/admin/hackathons/:id/rubric', requireAuth, requireRole(['admin', 'judge']), async (req, res) => {
    try {
        const criteria = await EvaluationCriteria.find({ hackathonId: req.params.id, isActive: true }).sort({ order: 1 }).lean();
        if (criteria.length) {
            return res.json({ criteria, roundingDecimals: 2, mandatoryFeedback: true });
        }
        const defaults = [
            { id: `crit-${req.params.id}-tech`, hackathonId: req.params.id, name: "Technical Execution & Architecture", minScore: 0, maxScore: 30, weight: 30, order: 0, isActive: true },
            { id: `crit-${req.params.id}-inno`, hackathonId: req.params.id, name: "Innovation & Originality", minScore: 0, maxScore: 30, weight: 30, order: 1, isActive: true },
            { id: `crit-${req.params.id}-impact`, hackathonId: req.params.id, name: "Practical Impact & Real-World Usability", minScore: 0, maxScore: 20, weight: 20, order: 2, isActive: true },
            { id: `crit-${req.params.id}-pitch`, hackathonId: req.params.id, name: "Presentation & Delivery", minScore: 0, maxScore: 20, weight: 20, order: 3, isActive: true }
        ];
        res.json({ criteria: defaults, roundingDecimals: 2, mandatoryFeedback: true });
    } catch (e) {
        res.status(500).json({ message: "Failed to fetch rubric: " + e.message });
    }
});

app.put('/api/admin/hackathons/:id/rubric', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const { criteria } = req.body || {};
        if (!Array.isArray(criteria) || !criteria.length) {
            return res.status(400).json({ message: "Criteria array is required." });
        }
        await EvaluationCriteria.deleteMany({ hackathonId: req.params.id });
        const saved = await EvaluationCriteria.insertMany(criteria.map((c, i) => ({
            id: c.id || `crit-${Date.now()}-${i}`,
            hackathonId: req.params.id,
            name: c.name,
            description: c.description || '',
            minScore: c.minScore ?? 0,
            maxScore: c.maxScore || 10,
            weight: c.weight || (100 / criteria.length),
            order: i,
            isActive: true
        })));
        res.json({ criteria: saved, roundingDecimals: 2, mandatoryFeedback: true });
    } catch (e) {
        res.status(500).json({ message: "Failed to update rubric: " + e.message });
    }
});

// --- DIRECT COMPOSITE ROLE PORTAL DASHBOARDS ---
app.get('/api/judge/dashboard', requireAuth, requireRole(['judge', 'admin']), async (req, res) => {
    try {
        const [submissions, assignments, evaluations, teams, hackathons] = await Promise.all([
            Submission.find().sort({ createdAt: -1 }).lean(),
            JudgeAssignment.find(req.user.role === 'admin' ? {} : { judgeId: req.user.id, status: { $ne: 'reassigned' } }).lean(),
            Evaluation.find(req.user.role === 'admin' ? {} : { judgeId: req.user.id }).lean(),
            Team.find().select('-adminNote').lean(),
            Hackathon.find().select('id name title evaluationDeadline').lean()
        ]);
        const submittedSubs = submissions.filter(s => s.status === 'submitted' || s.status === 'locked');
        const drafts = evaluations.filter(e => e.status === 'draft').length;
        const submitted = evaluations.filter(e => e.status === 'submitted').length;
        res.json({
            submissions: submittedSubs.length ? submittedSubs : submissions,
            assignments,
            evaluations,
            teams,
            hackathons,
            metrics: {
                totalAssigned: assignments.length || submittedSubs.length,
                pendingEvaluations: Math.max(0, (assignments.length || submittedSubs.length) - submitted),
                draftEvaluations: drafts,
                submittedEvaluations: submitted
            }
        });
    } catch (e) {
        res.status(500).json({ message: "Failed to load judge dashboard: " + e.message });
    }
});

app.get('/api/mentor/dashboard', requireAuth, requireRole(['mentor', 'admin']), async (req, res) => {
    try {
        const [teams, requests, sessions, assignments, hackathons] = await Promise.all([
            Team.find().select('-adminNote').lean(),
            MentorRequest.find().sort({ createdAt: -1 }).lean(),
            MentorSession.find(req.user.role === 'admin' ? {} : { mentorId: req.user.id }).lean(),
            MentorAssignment.find(req.user.role === 'admin' ? {} : { mentorId: req.user.id, status: { $ne: 'reassigned' } }).lean(),
            Hackathon.find().select('id name title').lean()
        ]);
        const openRequests = requests.filter(r => ['pending', 'accepted'].includes(r.status)).length;
        const pendingRequests = requests.filter(r => r.status === 'pending').length;
        const resolvedRequests = requests.filter(r => r.status === 'resolved').length;
        res.json({
            teams,
            requests,
            sessions,
            assignments,
            hackathons,
            metrics: {
                assignedSquads: assignments.length || teams.length,
                openRequests,
                pendingRequests,
                resolvedRequests,
                unreadNotifications: 0
            }
        });
    } catch (e) {
        res.status(500).json({ message: "Failed to load mentor dashboard: " + e.message });
    }
});

// EVALUATIONS (JUDGE/ADMIN)
app.post('/api/evaluations', requireAuth, requireRole(['judge', 'admin']), async (req, res) => {
    try {
        const { submissionId, teamId, projectId, scores, comments, strengths, improvements, status = 'draft', totalScore } = req.body || {};
        let submission = null;
        if (submissionId) submission = await Submission.findOne({ id: submissionId }).lean();
        if (!submission && teamId) submission = await Submission.findOne({ teamId }).lean();
        if (!submission && projectId) submission = await Submission.findOne({ projectId }).lean();

        const targetTeamId = submission?.teamId || teamId;
        const targetHackathonId = submission?.hackathonId || req.body.hackathonId;
        const targetProjectId = submission?.projectId || projectId || targetTeamId;
        const targetSubId = submission?.id || submissionId;

        let existing = await Evaluation.findOne({
            judgeId: req.user.id,
            $or: [
                ...(targetSubId ? [{ submissionId: targetSubId }] : []),
                ...(targetTeamId ? [{ teamId: targetTeamId }] : [])
            ]
        });

        if (existing && existing.status === 'submitted' && status !== 'draft') {
            return res.status(409).json({ message: "Evaluation is submitted and locked. An administrator must reopen it." });
        }

        const calculatedScore = totalScore ?? (Array.isArray(scores) ? scores.reduce((sum, s) => sum + (Number(s.score) || 0), 0) : 0);
        const evalId = existing?.id || `evl-${Date.now()}`;

        const payload = {
            id: evalId,
            judgeId: req.user.id,
            submissionId: targetSubId,
            teamId: targetTeamId,
            projectId: targetProjectId,
            hackathonId: targetHackathonId,
            scores: Array.isArray(scores) ? scores : [],
            totalScore: calculatedScore,
            comments: comments || '',
            strengths: strengths || '',
            improvements: improvements || '',
            status: status === 'submitted' ? 'submitted' : 'draft',
            submittedAt: status === 'submitted' ? new Date() : null,
            updatedAt: new Date()
        };

        const result = await Evaluation.findOneAndUpdate(
            { id: evalId },
            { $set: payload, $setOnInsert: { createdAt: new Date() } },
            { upsert: true, returnDocument: 'after' }
        );
        res.json(result);
    } catch (e) {
        res.status(500).json({ message: "Failed to save evaluation: " + e.message });
    }
});

app.put('/api/judge/submissions/:id/evaluation', requireAuth, requireRole(['judge', 'admin']), async (req, res) => {
    try {
        const submission = await Submission.findOne({ id: req.params.id }).lean() || await Submission.findOne({ teamId: req.params.id }).lean();
        const { scores, comments, strengths, improvements, status = 'draft', totalScore } = req.body || {};
        const targetTeamId = submission?.teamId || req.params.id;
        const targetSubId = submission?.id || req.params.id;

        let existing = await Evaluation.findOne({
            judgeId: req.user.id,
            $or: [
                { submissionId: targetSubId },
                { teamId: targetTeamId }
            ]
        });

        if (existing && existing.status === 'submitted') {
            return res.status(409).json({ message: "Evaluation is submitted and locked. An administrator must reopen it." });
        }

        const calculatedScore = totalScore ?? (Array.isArray(scores) ? scores.reduce((sum, s) => sum + (Number(s.score) || 0), 0) : 0);
        const evalId = existing?.id || `evl-${Date.now()}`;

        const payload = {
            id: evalId,
            judgeId: req.user.id,
            submissionId: targetSubId,
            teamId: targetTeamId,
            projectId: submission?.projectId || targetTeamId,
            hackathonId: submission?.hackathonId,
            scores: Array.isArray(scores) ? scores : [],
            totalScore: calculatedScore,
            comments: comments || '',
            strengths: strengths || '',
            improvements: improvements || '',
            status: status === 'submitted' ? 'submitted' : 'draft',
            submittedAt: status === 'submitted' ? new Date() : null,
            updatedAt: new Date()
        };

        const result = await Evaluation.findOneAndUpdate(
            { id: evalId },
            { $set: payload, $setOnInsert: { createdAt: new Date() } },
            { upsert: true, returnDocument: 'after' }
        );
        res.json(result);
    } catch (e) {
        res.status(500).json({ message: "Failed to update evaluation: " + e.message });
    }
});



// CERTIFICATES 
function validateCertificateTemplateUrl(value) {
    if (typeof value !== 'string' || value.length === 0) {
        return { valid: false, message: 'Certificate template must be a valid HTTPS URL or supported certificate data URI.' };
    }

    if (value.startsWith('data:application/pdf;base64,')) {
        if (value.length > 14 * 1024 * 1024) return { valid: false, message: 'Certificate template exceeds the 10 MB limit.' };
        const encoded = value.slice('data:application/pdf;base64,'.length);
        if (!encoded || encoded.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
            return { valid: false, message: 'Certificate PDF template data is invalid.' };
        }
        const bytes = Buffer.from(encoded, 'base64');
        if (bytes.length === 0 || bytes.length > 10 * 1024 * 1024 || bytes.toString('base64') !== encoded || !bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
            return { valid: false, message: 'Certificate PDF template data is invalid or exceeds the 10 MB limit.' };
        }
        return { valid: true };
    }

    if (value.startsWith('data:')) {
        if (value.length > 14 * 1024 * 1024) return { valid: false, message: 'Certificate template exceeds the 10 MB limit.' };
        const result = validateCertificateFileData(value);
        return result.valid ? { valid: true } : { valid: false, message: result.message };
    }

    try {
        if (value.length > 2048) throw new Error('template URL too long');
        const url = new URL(value);
        if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) throw new Error('invalid template URL');
        return { valid: true };
    } catch {
        return { valid: false, message: 'Certificate template must be a valid HTTPS URL without embedded credentials.' };
    }
}

app.post('/api/certificates/generate', requireAuth, async (req, res) => {
    // Allow users to request their own certificate if team is submitted
    if (!req.user.teamId) return res.status(403).json({ message: "No team assigned." });

    const team = await Team.findOne({ id: req.user.teamId });
    if (!team || !team.isSubmitted) return res.status(403).json({ message: "Certificate generation locked pending project submission." });

    // Check if one already exists
    let cert = await Certificate.findOne({ userId: req.user.id, teamId: team.id });
    if (!cert) {
        const certId = `CS-${Math.random().toString(36).substring(2, 6).toUpperCase()}-${Date.now().toString().slice(-4)}`;
        cert = new Certificate({
            id: certId,
            userId: req.user.id,
            userName: req.user.name,
            teamId: team.id,
            hackathonId: team.hackathonId || 'hack-1',
            type: 'participation'
        });
        await cert.save();
    }
    res.json(cert);
});

const certificateVerificationRateLimiter = createCertificateVerificationRateLimiter();
app.get('/api/certificates/verify/:id', certificateVerificationRateLimiter, async (req, res) => {
    try {
        const identifier = req.params.id?.trim();
        if (!identifier || identifier.length > 128) {
            return res.status(400).json({ valid: false, status: 'invalid', message: 'Invalid certificate identifier.' });
        }

        const cert = await Certificate.findOne({
            $or: [{ id: identifier }, { 'metadata.verificationCode': identifier }]
        }).lean();
        if (!cert) {
            return res.status(404).json({ valid: false, status: 'invalid', message: 'Certificate could not be verified.' });
        }

        if (cert.status === 'revoked') {
            return res.json({ valid: false, certificateId: cert.id, status: 'revoked' });
        }

        return res.json({
            valid: true,
            certificateId: cert.id,
            recipientName: cert.userName || null,
            certificateTitle: cert.metadata?.title || cert.type || 'Participation Certificate',
            eventName: cert.metadata?.eventName || null,
            issuedBy: 'CodeSrijan',
            issuedAt: cert.issueDate || cert.createdAt || null,
            status: 'valid'
        });
    } catch {
        console.error('[CERTIFICATE VERIFY] Lookup failed.');
        return res.status(500).json({ valid: false, status: 'error', message: 'Certificate verification is temporarily unavailable.' });
    }
});

// Retrieve authenticated user's certificates
app.get('/api/certificates/my', requireAuth, async (req, res) => {
    try {
        const certs = await Certificate.find({ userId: req.user.id }).sort({ createdAt: -1 });
        res.json(certs.map(cert => ({
            id: cert.id,
            userId: cert.userId,
            userName: cert.userName,
            teamId: cert.teamId,
            hackathonId: cert.hackathonId,
            type: cert.type,
            issuedBy: cert.issuedBy,
            status: cert.status,
            issueDate: cert.issueDate,
            createdAt: cert.createdAt,
            metadata: {
                title: cert.metadata?.title,
                verificationCode: cert.metadata?.verificationCode,
                eventName: cert.metadata?.eventName,
                teamName: cert.metadata?.teamName,
                // The certificate page downloads this owner-authorized file directly.
                fileUrl: cert.metadata?.fileUrl
            }
        })));
    } catch (e) {
        res.status(500).json({ message: "Failed to retrieve certificates." });
    }
});

// Admin upload and issue certificate
app.post('/api/admin/certificates/upload', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const { recipientType, userId, teamId, hackathonId, title, type, fileData, notes } = req.body;
        const validatedFile = validateCertificateFileData(fileData);
        if (!validatedFile.valid) return res.status(validatedFile.status).json({ message: validatedFile.message });
        const safeFileData = `data:${validatedFile.mimeType};base64,${validatedFile.buffer.toString('base64')}`;

        let targetUsers = [];
        if (recipientType === 'user' && userId) {
            const u = await User.findOne({ id: userId });
            if (u) targetUsers.push(u);
        } else if (recipientType === 'team' && teamId) {
            const t = await Team.findOne({ id: teamId });
            if (t && Array.isArray(t.memberIds)) {
                targetUsers = await User.find({ id: { $in: t.memberIds } });
            }
        } else if (hackathonId) {
            const regs = await Registration.find({ hackathonId });
            const uids = regs.map(r => r.userId);
            targetUsers = await User.find({ id: { $in: uids } });
        } else if (userId) {
            const u = await User.findOne({ id: userId });
            if (u) targetUsers.push(u);
        }

        if (targetUsers.length === 0) {
            return res.status(400).json({ message: "No valid recipient users found for certificate dispatch." });
        }

        const issued = [];
        for (const u of targetUsers) {
            const certId = `CS-CERT-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).substring(2, 5).toUpperCase()}`;
            const cert = await Certificate.create({
                id: certId,
                userId: u.id,
                userName: u.name,
                teamId: u.teamId || teamId || '',
                hackathonId: hackathonId || 'hack-1',
                type: type || 'participation',
                issuedBy: req.user.name || 'Administrator',
                issueDate: new Date(),
                metadata: {
                    title: title || 'Official Certificate of Recognition',
                    verificationCode: certId,
                    fileUrl: safeFileData,
                    notes: notes || '',
                    recipientEmail: u.email
                }
            });
            issued.push(cert);

            // Notify user
            await Notification.create({
                id: `notif-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
                userId: u.id,
                type: 'system',
                title: '📜 CERTIFICATE RECEIVED!',
                message: `An official certificate "${title || 'Certificate of Recognition'}" has been uploaded and awarded to you by administration.`,
                referenceType: 'certificate',
                referenceId: certId,
                isRead: false
            }).catch(() => {});
        }

        res.json({
            success: true,
            count: issued.length,
            issued: issued.map(cert => ({ id: cert.id, userId: cert.userId, userName: cert.userName }))
        });
    } catch (e) {
        res.status(500).json({ message: e.message || "Failed to upload certificate." });
    }
});

// Admin to Team Group Chat channel creation & lookup
app.post('/api/conversations/admin-team/:teamId', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const team = await Team.findOne({ id: req.params.teamId });
        if (!team) return res.status(404).json({ message: "Squad not found." });

        const convId = `conv-adm-team-${team.id}`;
        let conv = await Conversation.findOne({ id: convId });

        const allParticipants = Array.from(new Set([req.user.id, ...(team.memberIds || [])]));

        if (!conv) {
            conv = await Conversation.create({
                id: convId,
                type: 'team',
                title: `[ADMIN DISPATCH] Squad: ${team.name}`,
                teamId: team.id,
                participantIds: allParticipants,
                lastMessage: `Official admin communication channel opened with squad "${team.name}".`,
                lastMessageAt: new Date(),
                lastMessageSenderId: req.user.id
            });

            await Message.create({
                id: `msg-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
                conversationId: convId,
                senderId: req.user.id,
                message: `[ADMIN DISPATCH] Official communication link established between CodeSrijan Administration and squad "${team.name}". Team operatives may transmit inquiries directly in this channel.`,
                createdAt: new Date()
            });
        } else {
            conv.participantIds = allParticipants;
            await conv.save();
        }

        res.json(conv);
    } catch (e) {
        res.status(500).json({ message: e.message || "Failed to establish team comms." });
    }
});


// RECRUITMENT
app.get('/api/recruitment', requireAuth, async (req, res) => {
    // Only return visible profiles
    const profiles = await RecruitmentProfile.find({ isVisible: true });
    res.json(profiles);
});
app.post('/api/recruitment', requireAuth, requireRole(['student']), async (req, res) => {
    const profile = await RecruitmentProfile.findOneAndUpdate(
        { userId: req.user.id },
        { ...req.body, userId: req.user.id },
        { upsert: true, returnDocument: 'after' }
    );
    res.json(profile);
});

// PROBLEMS
app.post('/api/problems', requireAuth, requireRole(['admin']), async (req, res) => {
    const problem = new ProblemStatement(req.body);
    await problem.save();
    res.json(problem);
});

// USERS
app.patch('/api/users/:id', requireAuth, requireRole(['admin']), async (req, res) => {
    const user = await User.findOneAndUpdate({ id: req.params.id }, req.body, { returnDocument: 'after' });
    res.json(user);
});



// TIMELINE (EVENTS & HACKATHON SCHEDULES)
app.get('/api/timeline', async (req, res) => {
    try {
        const { hackathonId } = req.query;

        // 1. Fetch any explicit CalendarEvent entries
        const calendarEvents = await CalendarEvent.find(hackathonId ? { hackathonId } : {}).lean();

        // 2. Fetch active Hackathons
        const hackathonFilter = { isArchived: { $ne: true } };
        if (hackathonId) {
            hackathonFilter.id = hackathonId;
        }
        const hackathons = await Hackathon.find(hackathonFilter).sort({ startDate: 1 }).lean();

        const now = new Date();
        const scheduleMilestones = [];

        // Build 10 canonical milestones for each hackathon derived from actual database records
        for (const h of hackathons) {
            const hStart = new Date(h.startDate || h.hackathonStart || (Date.now() + 86400000));
            const hEnd = new Date(h.endDate || h.hackathonEnd || (hStart.getTime() + 24 * 3600000));
            const regStart = new Date(h.registrationStart || (hStart.getTime() - 14 * 86400000));
            const regEnd = new Date(h.registrationEnd || h.startDate || (hStart.getTime() - 2 * 3600000));
            const subDeadline = new Date(h.submissionDeadline || (hEnd.getTime() - 2 * 3600000));
            const evalDeadline = new Date(h.evaluationDeadline || (hEnd.getTime() - 3600000));
            const resultDate = new Date(h.resultDate || hEnd);

            const hackDuration = Math.max(3600000, subDeadline.getTime() - hStart.getTime());
            const venueLocation = h.venue || (h.mode === 'offline' ? 'Main Campus Auditorium' : 'CodeSrijan Virtual Arena & Stage');
            const meetUrl = (h.mode === 'online' || !h.venue) ? 'https://meet.google.com/codesrijan-hackathon' : undefined;

            const milestones = [
                {
                    phaseKey: 'registration',
                    phaseNumber: 1,
                    title: 'Registration Window',
                    category: 'Registration',
                    description: 'Individual and squad enrollment opens. Operatives register, submit credentials, and claim tournament entry.',
                    startDate: regStart,
                    endDate: regEnd,
                    location: 'Online Portal',
                    meetingUrl: undefined,
                    icon: 'app_registration'
                },
                {
                    phaseKey: 'team_formation',
                    phaseNumber: 2,
                    title: 'Team Formation & Roster Lock',
                    category: 'Teams',
                    description: 'Assemble your squad, recruit specialists across Frontend, Backend, AI/ML, and Cybersecurity via the Recruitment Directorate.',
                    startDate: regStart,
                    endDate: new Date(Math.min(regEnd.getTime(), hStart.getTime())),
                    location: 'Squad Directorate',
                    meetingUrl: undefined,
                    icon: 'group_add'
                },
                {
                    phaseKey: 'opening_ceremony',
                    phaseNumber: 3,
                    title: 'Opening Ceremony & Keynote Briefing',
                    category: 'Kickoff',
                    description: 'Official tournament kickoff, keynote presentations, problem directives briefing, and matrix initialization.',
                    startDate: hStart,
                    endDate: new Date(hStart.getTime() + 60 * 60 * 1000),
                    location: venueLocation,
                    meetingUrl: meetUrl,
                    icon: 'campaign'
                },
                {
                    phaseKey: 'hacking_begins',
                    phaseNumber: 4,
                    title: 'Hacking Begins & Git Repositories Live',
                    category: 'Development',
                    description: '48-hour development sprint commences. Git repositories active, APIs accessible, and workspace Kanban unlocked.',
                    startDate: new Date(hStart.getTime() + 60 * 60 * 1000),
                    endDate: subDeadline,
                    location: venueLocation,
                    meetingUrl: meetUrl,
                    icon: 'terminal'
                },
                {
                    phaseKey: 'checkpoint_1',
                    phaseNumber: 5,
                    title: 'Checkpoint 1: Idea Validation & Architecture Review',
                    category: 'Mentorship',
                    description: 'Initial mentor consultation. Review system architecture, domain problem alignment, and technology stack.',
                    startDate: new Date(hStart.getTime() + Math.max(3600000, hackDuration * 0.25)),
                    endDate: new Date(hStart.getTime() + Math.max(3600000, hackDuration * 0.25) + 2 * 3600000),
                    location: 'Mentor Command Center & Discord',
                    meetingUrl: meetUrl,
                    icon: 'verified'
                },
                {
                    phaseKey: 'checkpoint_2',
                    phaseNumber: 6,
                    title: 'Checkpoint 2: Prototype Validation & Mentor Sync',
                    category: 'Mentorship',
                    description: 'Core prototype review, mid-sprint testing, SOS mentorship tickets, and feature freeze advisory.',
                    startDate: new Date(hStart.getTime() + Math.max(7200000, hackDuration * 0.65)),
                    endDate: new Date(hStart.getTime() + Math.max(7200000, hackDuration * 0.65) + 2 * 3600000),
                    location: 'Mentor Command Center & Discord',
                    meetingUrl: meetUrl,
                    icon: 'support_agent'
                },
                {
                    phaseKey: 'submission_deadline',
                    phaseNumber: 7,
                    title: 'Submission Deadline & Code Freeze',
                    category: 'Submission',
                    description: 'Final payload submission. GitHub repository URL, demo video, Figma links, and documentation locked in vault.',
                    startDate: new Date(subDeadline.getTime() - 2 * 3600000),
                    endDate: subDeadline,
                    location: 'Workspace Submission Vault',
                    meetingUrl: undefined,
                    icon: 'lock_clock'
                },
                {
                    phaseKey: 'pitch_round',
                    phaseNumber: 8,
                    title: 'Pitch Round & Technical Demonstrations',
                    category: 'Presentation',
                    description: 'Squad live project presentations, architecture demonstrations, and live Q&A with industry judges.',
                    startDate: subDeadline,
                    endDate: new Date(subDeadline.getTime() + Math.min(2 * 3600000, Math.max(3600000, (hEnd.getTime() - subDeadline.getTime()) * 0.5))),
                    location: venueLocation,
                    meetingUrl: meetUrl,
                    icon: 'present_to_all'
                },
                {
                    phaseKey: 'judging',
                    phaseNumber: 9,
                    title: 'Judging & Rubric Evaluation',
                    category: 'Evaluation',
                    description: 'Comprehensive evaluation across 4-part weighted rubrics: Innovation (30%), Execution (30%), Feasibility (20%), and Presentation (20%).',
                    startDate: new Date(subDeadline.getTime() + 30 * 60 * 1000),
                    endDate: evalDeadline,
                    location: 'Judge Command Center',
                    meetingUrl: undefined,
                    icon: 'gavel'
                },
                {
                    phaseKey: 'grand_finale',
                    phaseNumber: 10,
                    title: 'Grand Finale & Award Ceremony',
                    category: 'Finale',
                    description: 'Final results declaration, prize announcements, closing remarks, and tamper-proof certificate distribution.',
                    startDate: new Date(hEnd.getTime() - 60 * 60 * 1000),
                    endDate: resultDate,
                    location: venueLocation,
                    meetingUrl: meetUrl,
                    icon: 'emoji_events'
                }
            ];

            // Determine statuses & active phase
            let hasActivePhase = false;
            for (const m of milestones) {
                if (now > m.endDate) {
                    m.status = 'completed';
                } else if (now >= m.startDate && now <= m.endDate) {
                    m.status = 'ongoing';
                    if (!hasActivePhase) {
                        m.isCurrentPhase = true;
                        hasActivePhase = true;
                    }
                } else {
                    m.status = 'upcoming';
                }
            }

            // If no phase is strictly ongoing, mark the next upcoming phase as current, or the last if all completed
            if (!hasActivePhase) {
                const nextPhase = milestones.find(m => m.status === 'upcoming');
                if (nextPhase) {
                    nextPhase.isCurrentPhase = true;
                } else if (milestones.length > 0) {
                    milestones[milestones.length - 1].isCurrentPhase = true;
                }
            }

            for (const m of milestones) {
                scheduleMilestones.push({
                    id: `${h.id}-${m.phaseKey}`,
                    hackathonId: h.id,
                    hackathonName: h.name,
                    hackathonMode: h.mode,
                    entryType: h.entryType,
                    ...m
                });
            }
        }

        // Merge any custom CalendarEvent entries
        for (const ce of calendarEvents) {
            if (!scheduleMilestones.some(sm => sm.id === ce.id)) {
                const ceStart = new Date(ce.startDate);
                const ceEnd = new Date(ce.endDate || ce.startDate);
                const status = now > ceEnd ? 'completed' : (now >= ceStart ? 'ongoing' : 'upcoming');
                scheduleMilestones.push({
                    id: ce.id || `custom-${Date.now()}-${Math.random()}`,
                    hackathonId: ce.hackathonId || 'global',
                    hackathonName: ce.hackathonId ? (hackathons.find(h => h.id === ce.hackathonId)?.name || 'Custom Event') : 'Global Milestone',
                    phaseKey: ce.type || 'announcement',
                    phaseNumber: 0,
                    title: ce.title,
                    category: ce.type || 'Event',
                    description: ce.description || '',
                    startDate: ceStart,
                    endDate: ceEnd,
                    location: ce.location || 'Online',
                    meetingUrl: ce.meetingUrl,
                    icon: 'event',
                    status,
                    isCurrentPhase: status === 'ongoing'
                });
            }
        }

        // Sort chronologically
        scheduleMilestones.sort((a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime());

        res.json(scheduleMilestones);
    } catch (err) {
        console.error('Failed to generate timeline:', err);
        res.status(500).json({ message: 'Internal server error generating timeline' });
    }
});
app.post('/api/timeline', requireAuth, requireRole(['admin']), async (req, res) => {
    const item = new CalendarEvent(req.body);
    await item.save();
    res.json(item);
});

// SPONSORS
app.get('/api/sponsors', async (req, res) => {
    const items = await Sponsor.find({ isPublished: true }).sort('order');
    res.json(items);
});
app.post('/api/sponsors', requireAuth, requireRole(['admin']), async (req, res) => {
    const item = new Sponsor(req.body);
    await item.save();
    res.json(item);
});

// GALLERY
app.get('/api/gallery', async (req, res) => {
    const items = await Gallery.find();
    res.json(items);
});
app.post('/api/gallery', requireAuth, requireRole(['admin']), async (req, res) => {
    const item = new Gallery(req.body);
    await item.save();
    res.json(item);
});

// FAQs
app.get('/api/faqs', async (req, res) => {
    const items = await FAQ.find({ isPublished: true }).sort('order');
    res.json(items);
});
app.post('/api/faqs', requireAuth, requireRole(['admin']), async (req, res) => {
    const item = new FAQ(req.body);
    await item.save();
    res.json(item);
});

// PUBLIC LANDING PAGE STATS
app.get('/api/search', async (req, res) => {
    const q = (req.query.q || '').toString().trim().slice(0, 100);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
    if (!q) return res.json({ teams: [], users: [], problems: [] });
    try {
        const search = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const teamRes = await Team.find({ name: { $regex: search, $options: 'i' } }).select('id name hackathonId').limit(10).lean();
        const userRes = await User.find({ name: { $regex: search, $options: 'i' }, accountStatus: 'active' }).select('id name role profileImage').limit(10).lean();
        const publicProblems = await getPublicProblemStatements({ title: { $regex: search, $options: 'i' } });
        const probRes = publicProblems.slice(0, 10).map(({ id, title, description }) => ({ id, title, description }));
        res.json({ teams: teamRes, users: userRes, problems: probRes });
    } catch (err) {
        res.status(500).json({ message: "Search index failure." });
    }
});

let publicStatsCache = { data: null, expiresAt: 0 };

app.get('/api/public/stats', async (req, res) => {
    if (publicStatsCache.data && Date.now() < publicStatsCache.expiresAt) {
        return res.json(publicStatsCache.data);
    }
    const [testUserIds, qaData] = await Promise.all([User.distinct('id', { isTest: true }), getQaDataAncestry()]);
    const { eventIds: testHackathonIds, teamIds: testTeamIds, projectIds: testProjectIds, registrationIds: testRegistrationIds } = qaData;
    const productionStudentFilter = { role: 'student', isTest: { $ne: true } };
    const hackersCount = await User.countDocuments(productionStudentFilter);
    // A legacy QA submission can lack its own marker; its test Team remains the source of truth.
    const projectsCount = await Project.countDocuments({
        teamId: { $nin: testTeamIds },
        id: { $nin: testProjectIds },
        hackathonId: { $nin: testHackathonIds, $not: /^qa[-_]/i }
    });
    const registrationsCount = await Registration.countDocuments({
        isTest: { $ne: true },
        id: { $nin: testRegistrationIds },
        userId: { $nin: testUserIds },
        teamId: { $nin: testTeamIds },
        hackathonId: { $nin: testHackathonIds, $not: /^qa[-_]/i }
    });
    // Count actual student colleges, excluding blank and duplicate names.
    const colleges = await User.distinct('college', { ...productionStudentFilter, college: { $type: 'string' } });
    const collegesCount = new Set(colleges.map(college => college.trim().toLowerCase()).filter(Boolean)).size;

    // Select a current registration/in-progress event, never one with stale status after its dates.
    const now = new Date();
    const lifecycleCandidates = await Hackathon.find({
        status: { $nin: ['draft', 'cancelled', 'canceled', 'archived'] },
        isTest: { $ne: true },
        isArchived: { $ne: true },
        id: { $not: /^qa[-_]/i }
    }).select({ _id: 0, id: 1, name: 1, category: 1, slug: 1, theme: 1, venue: 1, status: 1, startDate: 1, endDate: 1, registrationStart: 1, registrationEnd: 1, isArchived: 1 }).sort({ startDate: 1, createdAt: -1 }).lean();
    const activeHackathon = lifecycleCandidates.find((event) => hackathonLifecycleState(event, now) === 'in_progress');
    const featuredRegistrationEvent = lifecycleCandidates.find((event) => ['upcoming', 'in_progress'].includes(hackathonLifecycleState(event, now)) && hackathonRegistrationState(event, now) === 'open')
        || lifecycleCandidates.find((event) => hackathonLifecycleState(event, now) === 'upcoming' && hackathonRegistrationState(event, now) === 'not_started');

    const payload = {
        hackersCount: hackersCount || 0,
        projectsCount: projectsCount || 0,
        registrationsCount: registrationsCount || 0,
        collegesCount: collegesCount,
        activeHackathon: activeHackathon ? toPublicHackathon(activeHackathon, now) : null,
        featuredRegistrationEvent: featuredRegistrationEvent ? toPublicHackathon(featuredRegistrationEvent, now) : null
    };
    publicStatsCache = { data: payload, expiresAt: Date.now() + 20_000 };
    res.json(payload);
});

// ANNOUNCEMENTS
app.get('/api/announcements', async (req, res) => {
    try {
        const announcements = await Announcement.find({
            isActive: { $ne: false },
            targetAudience: 'everyone',
            $or: [{ publishAt: null }, { publishAt: { $lte: new Date() } }]
        }).sort({ createdAt: -1 });
        res.json(announcements);
    } catch (e) {
        res.status(500).json({ message: "Failed to fetch announcements." });
    }
});

app.post('/api/announcements', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const { title, content, type, targetAudience } = req.body;
        const newAnn = new Announcement({
            id: `ann-${Date.now()}`,
            title,
            content,
            type: type || 'announcement',
            targetAudience: targetAudience || 'everyone',
            publishedBy: req.user.id,
            isPinned: false
        });
        await newAnn.save();
        res.json(newAnn);
    } catch (e) {
        res.status(500).json({ message: "Failed to broadcast announcement." });
    }
});

// ADMIN USERS CRUD
app.get('/api/admin/users', requireAuth, requireRole(['admin']), async (_req, res) => {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0, must-revalidate');
    const users = await User.find().select('-passwordHash').lean();
    res.json(users);
});

app.post('/api/admin/users', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const { id, name, email, role, password, teamId } = req.body;
        const existing = await User.findOne({ email });
        if (existing) return res.status(400).json({ message: "Email already registered." });

        if (typeof password !== 'string' || password.length < 12) return res.status(400).json({ message: 'An explicit password of at least 12 characters is required.' });
        const passwordHash = await bcrypt.hash(password, 12);
        const newUser = new User({
            id: id || `u-${Date.now()}`,
            name, email, role, passwordHash, teamId,
            accountStatus: 'active',
            emailVerified: true
        });
        await newUser.save();
        res.json(newUser);
    } catch (e) {
        res.status(500).json({ message: "Failed to force add user." });
    }
});

app.put('/api/admin/users/:id', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const { name, role, status, teamId } = req.body;
        const existing = await User.findOne({ id: req.params.id }).lean();
        const oldRole = existing?.role;

        // Map status cleanly to real mongo enums if necessary, or just save generic strings
        const updated = await User.findOneAndUpdate(
            { id: req.params.id },
            { name, role, accountStatus: status === 'Active' ? 'active' : 'suspended', teamId },
            { returnDocument: 'after' }
        );

        // When a user is assigned a mentor, judge, or admin role (or role has changed), dispatch notification email
        if (updated && updated.email && role && role !== oldRole && ['mentor', 'judge', 'admin'].includes(role)) {
            sendRoleAssignmentEmail(updated.email, updated.name || updated.email, role, req.user?.name || 'CodeSrijan Administrator')
                .catch(err => console.error('[ROLE EMAIL DISPATCH ERROR]', err.message));
        }

        res.json(updated);
    } catch (e) {
        res.status(500).json({ message: "Failed to modify user profile." });
    }
});

app.delete('/api/admin/users/:id', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const targetId = req.params.id;
        const user = await User.findOne({ $or: [{ id: targetId }, { email: targetId }] });
        if (!user) {
            return res.status(404).json({ message: "Operative identity not found in database matrix." });
        }

        // 1. Delete user record permanently from MongoDB database
        await User.deleteOne({ _id: user._id });

        // 2. Clear related auth sessions and verifications
        await Session.deleteMany({ userId: user.id });
        await EmailVerification.deleteMany({ userId: user.id });
        await disconnectUserSockets(user.id);

        // 3. Remove user from Firebase Auth if initialized
        try {
            const { firebaseAdminApp } = await import('./middleware/auth.js');
            const { getAuth } = await import('firebase-admin/auth');
            if (firebaseAdminApp) {
                const firebaseAuth = getAuth(firebaseAdminApp);
                const fbUser = await firebaseAuth.getUserByEmail(user.email).catch(() => null);
                if (fbUser) {
                    await firebaseAuth.deleteUser(fbUser.uid);
                    console.log(`[FIREBASE ADMIN] Permanently deleted Firebase account for ${user.email}`);
                }
            }
        } catch (fbErr) {
            console.warn('[FIREBASE ADMIN] Warning on Firebase user purge:', fbErr.message);
        }

        console.log(`[ADMIN DELETE] Permanently purged user identity ${user.email} (${user.id})`);
        res.json({ message: `SUCCESS: Account ${user.email} permanently deleted from database.`, id: targetId });
    } catch (e) {
        console.error("Permanent user deletion failed:", e);
        res.status(500).json({ message: `Permanent account deletion failed: ${e.message}` });
    }
});

// --- FEATURE 7: TELEMETRY & AUDIT TRAIL ---
app.get('/api/admin/logs', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 100));
        const logs = await ActivityLog.find().sort({ createdAt: -1 }).limit(limit);
        res.json(logs);
    } catch (e) {
        res.status(500).json({ message: "Failed to fetch audit log trail." });
    }
});

// --- FEATURE 1: PLATFORM HEALTH DASHBOARD TELEMETRY ---
app.get('/api/admin/health', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const now = new Date();
        const storageStats = await getStorageStats();
        const isDbConnected = mongoose.connection.readyState === 1;

        const [
            pendingPaymentReviews,
            activeSupportTickets,
            resolvedSupportTickets,
            activeHackathons,
            totalRegistrations,
            totalSquads,
            totalUsers,
            totalSubmissions
        ] = await Promise.all([
            Registration.countDocuments({
                paymentStatus: { $in: ['under_review', 'pending_verification', 'payment_under_review'] }
            }).catch(() => 0),
            SupportTicket.countDocuments({
                status: { $regex: /^\s*(open|in[\s_-]+progress)\s*$/i }
            }).catch(() => 0),
            SupportTicket.countDocuments({
                status: { $regex: /^\s*(resolved|closed)\s*$/i }
            }).catch(() => 0),
            Hackathon.countDocuments({
                $or: [{ status: 'active' }, { isPublished: true }]
            }).catch(() => 0),
            Registration.countDocuments().catch(() => 0),
            Team.countDocuments().catch(() => 0),
            User.countDocuments().catch(() => 0),
            Submission.countDocuments().catch(() => 0)
        ]);

        res.json({
            status: isDbConnected ? 'operational' : 'degraded',
            serverTime: now.toISOString(),
            services: {
                backend: {
                    status: 'operational',
                    uptimeSeconds: Math.floor(process.uptime()),
                    memoryUsage: process.memoryUsage(),
                    nodeVersion: process.version,
                    environment: process.env.NODE_ENV || 'development'
                },
                database: {
                    status: isDbConnected ? 'operational' : 'disconnected',
                    readyState: mongoose.connection.readyState,
                    databaseName: mongoose.connection?.name || 'codesrijan'
                },
                storage: storageStats,
                emailRelay: {
                    status: process.env.GOOGLE_APPS_SCRIPT_URL ? 'configured' : 'not_configured',
                    provider: 'Google Apps Script Relay'
                }
            },
            operationalMetrics: {
                pendingPaymentReviews,
                activeSupportTickets,
                resolvedSupportTickets,
                activeHackathons,
                totalRegistrations,
                totalSquads,
                totalUsers,
                totalSubmissions
            }
        });
    } catch (err) {
        console.error('[ADMIN HEALTH TELEMETRY ERROR]', err.message);
        res.status(500).json({ status: 'error', error: err.message });
    }
});

// --- FEATURE 2: HACKATHON OPERATIONS DASHBOARD ---
app.get('/api/admin/hackathon-operations', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const now = new Date();
        const hackathons = await Hackathon.find().sort({ startDate: -1 });

        const operationsData = await Promise.all(hackathons.map(async (h) => {
            const [
                totalRegistrations,
                verifiedRegistrations,
                pendingPaymentBacklog,
                activeSquads,
                disqualifiedSquads,
                submissionsCount
            ] = await Promise.all([
                Registration.countDocuments({ hackathonId: h.id }).catch(() => 0),
                Registration.countDocuments({ hackathonId: h.id, paymentStatus: 'verified' }).catch(() => 0),
                Registration.countDocuments({
                    hackathonId: h.id,
                    paymentStatus: { $in: ['under_review', 'pending_verification', 'payment_under_review'] }
                }).catch(() => 0),
                Team.countDocuments({ hackathonId: h.id, status: { $ne: 'disqualified' } }).catch(() => 0),
                Team.countDocuments({ hackathonId: h.id, status: 'disqualified' }).catch(() => 0),
                Submission.countDocuments({ hackathonId: h.id }).catch(() => 0)
            ]);

            const phase = hackathonOperationsPhase(h, now);

            return {
                id: h.id,
                name: h.name || h.title || 'Untitled Hackathon',
                status: h.status || 'draft',
                isPaid: Boolean(h.fee && h.fee > 0),
                fee: h.fee || 0,
                currency: h.currency || 'INR',
                phase,
                problemStatementsRevealed: Boolean(h.problemStatementsRevealed),
                startDate: h.startDate,
                endDate: h.endDate,
                registrationDeadline: h.registrationDeadline,
                submissionDeadline: h.submissionDeadline,
                serverTime: now.toISOString(),
                metrics: {
                    totalRegistrations,
                    verifiedRegistrations,
                    pendingPaymentBacklog,
                    activeSquads,
                    disqualifiedSquads,
                    submissionsCount
                }
            };
        }));

        res.json({
            serverTime: now.toISOString(),
            totalHackathons: operationsData.length,
            operations: operationsData
        });
    } catch (err) {
        console.error('[HACKATHON OPERATIONS ERROR]', err.message);
        res.status(500).json({ message: "Failed to load hackathon operations data: " + err.message });
    }
});

// CSV EXPORT FOR HACKATHON ROSTERS (Feature 2)
app.get('/api/admin/hackathons/:id/export-csv', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const hackathon = await Hackathon.findOne({ id: req.params.id });
        if (!hackathon) return res.status(404).json({ message: "Hackathon not found." });

        const registrations = await Registration.find({ hackathonId: req.params.id }).sort({ createdAt: -1 });
        const teams = await Team.find({ hackathonId: req.params.id });
        const teamMap = new Map(teams.map(t => [t.id, t]));
        const leaderIds = [...new Set(registrations.map(registration => {
            const team = registration.teamId ? teamMap.get(registration.teamId) : null;
            return team?.leaderId || registration.userId;
        }).filter(Boolean))];
        const leaders = await User.find({ id: { $in: leaderIds } }).select('id name email').lean();
        const leaderMap = new Map(leaders.map(user => [user.id, user]));

        // Sanitize string to prevent Excel / Google Sheets formula injection
        const sanitizeCsvCell = (val) => {
            if (val == null) return '""';
            let str = String(val).replace(/"/g, '""');
            if (/^[=+\-@\t\r]/.test(str)) {
                str = `'${str}`;
            }
            return `"${str}"`;
        };

        const headers = [
            'Registration ID',
            'Squad Name',
            'Leader Name',
            'Leader Email',
            'Member Count',
            'Payment Status',
            'Fee Amount',
            'Transaction Ref',
            'Registration Status',
            'Created At'
        ];

        const rows = registrations.map(r => {
            const team = r.teamId ? teamMap.get(r.teamId) : null;
            const leader = leaderMap.get(team?.leaderId || r.userId);
            const memberCount = team ? (team.memberIds?.length || 1) : (r.rosterMembers?.length || 1);
            return [
                sanitizeCsvCell(r.id),
                sanitizeCsvCell(team?.name || r.teamName || 'Solo / Unassigned'),
                sanitizeCsvCell(leader?.name || 'Unknown'),
                sanitizeCsvCell(leader?.email || ''),
                sanitizeCsvCell(memberCount),
                sanitizeCsvCell(r.paymentStatus || 'free'),
                sanitizeCsvCell(r.feeAmount || 0),
                sanitizeCsvCell(r.transactionReference || 'N/A'),
                sanitizeCsvCell(r.status || 'pending'),
                sanitizeCsvCell(r.createdAt ? new Date(r.createdAt).toISOString() : '')
            ].join(',');
        });

        const csvContent = [headers.map(sanitizeCsvCell).join(','), ...rows].join('\r\n');

        await logAdminActivity(req, {
            action: 'EXPORT_HACKATHON_CSV',
            entityType: 'HACKATHON',
            entityId: hackathon.id,
            description: `Exported roster CSV for hackathon "${hackathon.name || hackathon.id}" (${registrations.length} registrations)`
        });

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="hackathon-${hackathon.id}-roster.csv"`);
        res.status(200).send(csvContent);
    } catch (err) {
        console.error('[CSV EXPORT ERROR]', err.message);
        res.status(500).json({ message: "Failed to generate CSV export: " + err.message });
    }
});

app.get('/api/admin/settings', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const settings = await SystemSetting.find();
        res.json(settings);
    } catch (e) {
        res.status(500).json({ message: "Failed to fetch system configurations." });
    }
});

app.post('/api/admin/settings', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const { key, value, description } = req.body;
        const result = await SystemSetting.findOneAndUpdate(
            { key },
            { value, description, updatedBy: req.user.id },
            { returnDocument: 'after', upsert: true }
        );
        globalSystemSettings[key] = value;
        res.json(result);
    } catch (e) {
        res.status(500).json({ message: "Failed to update configuration parameter." });
    }
});

// SRIJANBOT CONTEXT-AWARE AI CHAT ENGINE
app.post('/api/ai/chat', (req, res) => handleAIChat(req, res));

// --- EPIC 4: SQUAD WORKSPACE KANBAN ---
app.get('/api/teams/:id/tasks', requireAuth, async (req, res) => {
    const team = await Team.findOne({ id: req.params.id });
    if (!team) return res.status(404).json({ message: "Squad matrix missing." });
    if (req.user.role !== 'admin' && !team.memberIds.includes(req.user.id)) {
        return res.status(403).json({ message: "Intruder Alert: Not authorized to view external squad workspace." });
    }
    const tasks = await ProjectTask.find({ teamId: req.params.id });
    res.json(tasks);
});

app.post('/api/teams/:id/tasks', requireAuth, requireRole(['student', 'admin']), async (req, res) => {
    const team = await Team.findOne({ id: req.params.id });
    if (!team || (!team.memberIds.includes(req.user.id) && team.leaderId !== req.user.id && req.user.role !== 'admin')) return res.status(403).json({ message: "Access Denied." });
    // Tasks remain editable for sprint task management

    const task = new ProjectTask({
        ...req.body,
        id: `tsk-${Date.now()}`,
        teamId: team.id,
        hackathonId: team.hackathonId,
        createdBy: req.user.id
    });
    await task.save();
    res.json(task);
});

const handleTaskUpdate = async (req, res) => {
    const team = await Team.findOne({ id: req.params.id });
    if (!team || (!team.memberIds.includes(req.user.id) && team.leaderId !== req.user.id && req.user.role !== 'admin')) return res.status(403).json({ message: "Access Denied." });
    // Tasks remain editable for sprint task management

    const task = await ProjectTask.findOneAndUpdate(
        { id: req.params.taskId, teamId: team.id },
        {
            title: req.body.title,
            description: req.body.description,
            priority: req.body.priority,
            assignedTo: req.body.assignedTo,
            dueDate: req.body.dueDate,
            status: req.body.status || 'todo'
        },
        { returnDocument: 'after' }
    );
    if (!task) return res.status(404).json({ message: "Task Node missing." });
    res.json(task);
};
app.put('/api/teams/:id/tasks/:taskId', requireAuth, requireRole(['student', 'admin']), handleTaskUpdate);
app.patch('/api/teams/:id/tasks/:taskId', requireAuth, requireRole(['student', 'admin']), handleTaskUpdate);

app.put('/api/teams/:id/tasks/:taskId/status', requireAuth, requireRole(['student', 'admin']), async (req, res) => {
    const team = await Team.findOne({ id: req.params.id });
    if (!team || (!team.memberIds.includes(req.user.id) && team.leaderId !== req.user.id && req.user.role !== 'admin')) return res.status(403).json({ message: "Access Denied." });
    // Tasks remain editable for sprint task management

    const task = await ProjectTask.findOneAndUpdate(
        { id: req.params.taskId, teamId: team.id },
        { status: req.body.status },
        { returnDocument: 'after' }
    );
    res.json(task);
});

app.delete('/api/teams/:id/tasks/:taskId', requireAuth, requireRole(['student', 'admin']), async (req, res) => {
    const team = await Team.findOne({ id: req.params.id });
    if (!team || (!team.memberIds.includes(req.user.id) && team.leaderId !== req.user.id && req.user.role !== 'admin')) return res.status(403).json({ message: "Access Denied." });
    // Tasks remain editable for sprint task management

    const task = await ProjectTask.findOne({ id: req.params.taskId, teamId: team.id });
    if (!task) return res.status(404).json({ message: "Task Node missing." });

    if (task.createdBy !== req.user.id && team.leaderId !== req.user.id && req.user.role !== 'admin') {
        return res.status(403).json({ message: "Unauthorized delete action." });
    }

    await ProjectTask.findOneAndDelete({ id: req.params.taskId });
    res.json({ message: "Task eradicated." });
});

// Admin Submissions Route
app.get('/api/admin/submissions', requireAuth, requireRole(['admin']), async (req, res) => {
    const submissions = await Submission.find().sort({ createdAt: -1 });
    res.json(submissions);
});

// Admin Analytics Route
app.get('/api/admin/analytics', requireAuth, requireRole(['admin']), async (req, res) => {
    const { eventIds: testHackathonIds, teamIds: testTeamIds, submissionIds: testSubmissionIds } = await getQaDataAncestry();
    const prodFilter = {
        isTest: { $ne: true },
        id: { $nin: testTeamIds, $not: /^(team-test-|qa[-_])/i },
        hackathonId: { $nin: testHackathonIds, $not: /^qa[-_]/i },
        lockedForHackathonId: { $nin: testHackathonIds, $not: /^qa[-_]/i }
    };
    const prodUserFilter = { isTest: { $ne: true } };
    const [userCount, teamCount, messageCount, hackathonCount, users, teams, submissions] = await Promise.all([
        User.countDocuments(prodUserFilter),
        Team.countDocuments(prodFilter),
        Message.countDocuments(),
        Hackathon.countDocuments({ isTest: { $ne: true }, id: { $nin: testHackathonIds, $not: /^qa[-_]/i } }),
        User.find(prodUserFilter).select('-passwordHash').limit(50),
        Team.find(prodFilter).limit(50),
        Submission.find({
            isTest: { $ne: true }, id: { $nin: testSubmissionIds }, teamId: { $nin: testTeamIds },
            hackathonId: { $nin: testHackathonIds, $not: /^qa[-_]/i }
        }).sort({ createdAt: -1 }).limit(20)
    ]);
    
    res.json({
        stats: { userCount, teamCount, messageCount, hackathonCount },
        stream: { users, teams, submissions }
    });
});

// Admin Support Routes
// Admin Settings Routes
app.get('/api/admin/settings', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const settings = await mongoose.model('Setting').find();
        res.json(settings);
    } catch (e) {
        res.status(500).json({ message: "Failed to fetch settings" });
    }
});

app.post('/api/admin/settings', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const { key, value, description } = req.body;
        let setting = await mongoose.model('Setting').findOne({ key });
        if (setting) {
            setting.value = value;
            if (description) setting.description = description;
            setting.updatedBy = req.user.id;
            await setting.save();
        } else {
            setting = new (mongoose.model('Setting'))({ key, value, description, updatedBy: req.user.id });
            await setting.save();
        }
        res.json(setting);
    } catch (e) {
        res.status(500).json({ message: "Failed to update setting" });
    }
});

app.patch('/api/admin/submissions/:id/unlock', requireAuth, requireRole(['admin']), async (req, res) => {
    const submission = await Submission.findOneAndUpdate({ id: req.params.id }, { status: 'submitted', lockedAt: null }, { returnDocument: 'after' });
    if (submission) {
        await Team.findOneAndUpdate({ id: submission.teamId }, { isSubmitted: false });
    }
    res.json(submission);
});

app.patch('/api/admin/submissions/:id/lock', requireAuth, requireRole(['admin']), async (req, res) => {
    const submission = await Submission.findOneAndUpdate({ id: req.params.id }, { status: 'locked', lockedAt: new Date() }, { returnDocument: 'after' });
    if (submission) {
        await Team.findOneAndUpdate({ id: submission.teamId }, { isSubmitted: true });
    }
    res.json(submission);
});

app.put('/api/teams/:id/links', requireAuth, requireRole(['student']), async (req, res) => {
    const team = await Team.findOne({ id: req.params.id });
    if (!team || !team.memberIds.includes(req.user.id)) return res.status(403).json({ message: "Access Denied." });
    // Tasks remain editable for sprint task management

    team.githubLink = req.body.githubLink !== undefined ? req.body.githubLink : team.githubLink;
    team.figmaLink = req.body.figmaLink !== undefined ? req.body.figmaLink : team.figmaLink;
    team.demoLink = req.body.demoLink !== undefined ? req.body.demoLink : team.demoLink;

    await team.save();
    res.json(team);
});

// ==========================================
// EPIC 5: JUDGE & EVALUATION ENGINE
// ==========================================




// GET Submissions Queue (Only returns teams that have transmitted payload)


// GET Evaluations for leaderboard parsing


// POST Formulate a final score


// ==========================================
// EPIC 4: CONVERSATIONS & CHAT (REST API)
// ==========================================

app.get('/api/conversations', requireAuth, async (req, res) => {
    try {
        const userId = req.user.id;
        const userTeams = await Team.find({ memberIds: userId });
        const teamIds = userTeams.map(t => t.id);

        for (const team of userTeams) {
            const existing = await Conversation.findOne({ teamId: team.id, type: 'team' });
            if (!existing) {
                await Conversation.create({
                    id: 'conv-' + Date.now().toString() + '-' + team.id.substring(0, 5),
                    type: 'team',
                    teamId: team.id,
                    hackathonId: team.hackathonId,
                    participantIds: [] // Entire team can access via teamId
                });
            }
        }
        
        // Auto-heal / synchronize all active support tickets and SOS requests
        const activeCondition = {
            status: { $regex: /^\s*(open|in[\s_-]+progress)\s*$/i }
        };
        const ticketQuery = req.user.role === 'admin'
            ? activeCondition
            : {
                $or: [
                    { userId: req.user.id }
                ],
                ...activeCondition
            };

        const activeTickets = await SupportTicket.find(ticketQuery);
        for (const tk of activeTickets) {
            const cid = tk.conversationId || ('conv-sup-' + tk.id);
            if (!tk.conversationId) {
                tk.conversationId = cid;
                await tk.save().catch(() => {});
            }
            let convObj = await Conversation.findOne({ id: cid });
            if (!convObj) {
                convObj = await Conversation.create({
                    id: cid,
                    type: 'support',
                    participantIds: [tk.userId],
                    teamId: tk.teamId || undefined
                }).catch(() => {});
            }
            const msgExists = await Message.exists({ conversationId: cid });
            if (!msgExists) {
                await Message.create({
                    id: 'msg-' + Date.now().toString(),
                    conversationId: cid,
                    senderId: tk.userId,
                    message: tk.description || tk.subject
                }).catch(() => {});
            }
        }

        let query;
        if (req.user.role === 'admin') {
            query = {
                $or: [
                    { participantIds: userId },
                    { teamId: { $in: teamIds } },
                    { type: 'support' }
                ]
            };
        } else {
            // Non-admin student: ONLY see direct/team chats AND their own explicitly filed support tickets
            const userSupportConvIds = activeTickets.filter(t => t.userId === req.user.id).map(t => t.conversationId).filter(Boolean);
            query = {
                $or: [
                    { participantIds: userId, type: { $nin: ['support', 'team'] } },
                    { teamId: { $in: teamIds }, type: 'team' },
                    ...(userSupportConvIds.length > 0 ? [{ id: { $in: userSupportConvIds }, type: 'support' }] : [])
                ]
            };
        }

        const conversations = await Conversation.find(query).sort({ updatedAt: -1 }).lean();
        const conversationIds = conversations.map(conv => conv.id).filter(Boolean);
        const directUserIds = conversations
            .filter(conv => conv.type === 'direct')
            .map(conv => conv.participantIds?.find(id => id !== userId))
            .filter(Boolean);
        const conversationTeamIds = [...new Set(conversations.filter(conv => conv.type === 'team').map(conv => conv.teamId).filter(Boolean))];

        // Hydrate related records in batches rather than issuing user/team/ticket/message
        // queries once per conversation. Keep the response fields compatible with Comms.
        const [teamsForConversations, ticketsForConversations, latestMessages] = await Promise.all([
            conversationTeamIds.length
                ? Team.find({ id: { $in: conversationTeamIds } }).select('id name memberIds').lean()
                : [],
            conversationIds.length
                ? SupportTicket.find({ conversationId: { $in: conversationIds } }).lean()
                : [],
            conversationIds.length
                ? Message.aggregate([
                    { $match: { conversationId: { $in: conversationIds } } },
                    { $sort: { createdAt: -1 } },
                    { $group: {
                        _id: '$conversationId',
                        message: { $first: '$message' },
                        createdAt: { $first: '$createdAt' },
                        senderId: { $first: '$senderId' }
                    } }
                ])
                : []
        ]);
        const ticketByConversation = new Map();
        for (const ticket of ticketsForConversations) {
            if (!ticketByConversation.has(ticket.conversationId)) ticketByConversation.set(ticket.conversationId, ticket);
        }
        const relatedUserIds = [...new Set([
            ...directUserIds,
            ...ticketsForConversations.map(ticket => ticket.userId).filter(Boolean)
        ])];
        const relatedUsers = relatedUserIds.length
            ? await User.find({ id: { $in: relatedUserIds } }).select('id name role').lean()
            : [];
        const usersById = new Map(relatedUsers.map(user => [user.id, user]));
        const teamsById = new Map(teamsForConversations.map(team => [team.id, team]));
        const latestMessageByConversation = new Map(latestMessages.map(message => [message._id, message]));

        const enrichedConversations = conversations.map(conv => {
            const convObj = { ...conv };
            if (conv.type === 'direct') {
                const otherUserId = conv.participantIds?.find(id => id !== userId);
                const otherUser = usersById.get(otherUserId);
                convObj.targetName = otherUser ? otherUser.name : 'Unknown User';
                convObj.targetRole = otherUser ? (otherUser.role.charAt(0).toUpperCase() + otherUser.role.slice(1)) : '';
            } else if (conv.type === 'team') {
                const team = teamsById.get(conv.teamId);
                convObj.targetName = team ? team.name : 'Unknown Team';
                convObj.targetRole = team ? `${(team.memberIds || []).length} members` : '';
            } else if (conv.type === 'support') {
                const ticket = ticketByConversation.get(conv.id);
                if (ticket) {
                    const ticketUser = usersById.get(ticket.userId);
                    const userName = ticketUser ? ticketUser.name : (ticket.userId || 'Hacker');
                    convObj.targetName = req.user.role === 'admin'
                        ? `[SUPPORT] ${userName} - ${ticket.subject || 'Ticket'}`
                        : `[SUPPORT TICKET] ${ticket.subject || 'Admin Support'}`;
                    convObj.targetRole = req.user.role === 'admin'
                        ? `Support Ticket #${ticket.id.substring(0,8)} · ${String(ticket.priority || '').toUpperCase()} · ${String(ticket.status || '').toUpperCase()}`
                        : `Official Support Ticket #${ticket.id.substring(0,8)} · Status: ${String(ticket.status || '').toUpperCase()}`;
                    convObj.supportTicket = ticket;
                } else {
                    convObj.targetName = '[SUPPORT] Admin Support';
                    convObj.targetRole = 'Official Support Channel';
                    convObj.supportTicket = null;
                }
            }

            const lastMsg = latestMessageByConversation.get(conv.id);
            if (lastMsg) {
                convObj.lastMessage = lastMsg.message;
                convObj.lastMessageAt = lastMsg.createdAt;
                convObj.lastMessageSenderId = lastMsg.senderId;
            }
            return convObj;
        });
        
        res.json(enrichedConversations);
    } catch (err) {
        res.status(500).json({ message: "Failed to load conversations.", error: err.message });
    }
});

app.get('/api/conversations/:id', requireAuth, async (req, res) => {
    try {
        const convId = req.params.id;
        let conv = await Conversation.findOne({ id: convId });

        if (!conv) {
            const ticket = await SupportTicket.findOne({
                $or: [{ conversationId: convId }, { id: convId }]
            });
            if (ticket) {
                if (req.user.role !== 'admin' && ticket.userId !== req.user.id) return res.status(403).json({ message: 'Access Denied.' });
                const targetId = ticket.conversationId || convId;
                conv = await Conversation.findOne({ id: targetId });
                if (!conv) {
                    conv = await Conversation.create({
                        id: targetId,
                        type: 'support',
                        participantIds: [ticket.userId, req.user.id]
                    }).catch(() => {});
                }
                const msgExists = await Message.exists({ conversationId: targetId });
                if (!msgExists) {
                    await Message.create({
                        id: 'msg-' + Date.now().toString(),
                        conversationId: targetId,
                        senderId: ticket.userId,
                        message: ticket.description || ticket.subject
                    }).catch(() => {});
                }
            }
        }

        if (!conv) return res.status(404).json({ message: "Conversation not found." });

        if (!await canAccessConversation(req.user, conv)) return res.status(403).json({ message: 'Access Denied.' });
        const convObj = conv.toObject();
        if (conv.type === 'direct') {
            const otherUserId = conv.participantIds.find(id => id !== req.user.id);
            const otherUser = await User.findOne({ id: otherUserId });
            convObj.targetName = otherUser ? otherUser.name : 'Unknown User';
            convObj.targetRole = otherUser ? (otherUser.role.charAt(0).toUpperCase() + otherUser.role.slice(1)) : '';
        } else if (conv.type === 'team') {
            const team = await Team.findOne({ id: conv.teamId });
            convObj.targetName = team ? team.name : 'Unknown Team';
            convObj.targetRole = team ? `${team.memberIds.length} members` : '';
        } else if (conv.type === 'support') {
            const ticket = await SupportTicket.findOne({ conversationId: conv.id });
            if (ticket) {
                const ticketUser = await User.findOne({ id: ticket.userId });
                const userName = ticketUser ? ticketUser.name : (ticket.userId || 'Hacker');
                convObj.targetName = req.user.role === 'admin' 
                    ? `[SUPPORT] ${userName} - ${ticket.subject || 'Ticket'}` 
                    : `[SUPPORT TICKET] ${ticket.subject || 'Admin Support'}`;
                convObj.targetRole = `Support Ticket #${ticket.id.substring(0,8)} · Status: ${ticket.status?.toUpperCase() || 'OPEN'}`;
                convObj.supportTicket = ticket;
            } else {
                convObj.targetName = '[SUPPORT] Admin Support';
                convObj.targetRole = 'Official Support Channel';
            }
        }

        const lastMsg = await Message.findOne({ conversationId: conv.id }).sort({ createdAt: -1 });
        if (lastMsg) {
            convObj.lastMessage = lastMsg.message;
            convObj.lastMessageAt = lastMsg.createdAt;
            convObj.lastMessageSenderId = lastMsg.senderId;
        }

        res.json(convObj);
    } catch (err) {
        res.status(500).json({ message: "Failed to retrieve conversation." });
    }
});

app.post('/api/conversations/direct', requireAuth, async (req, res) => {
    try {
        const { targetUserId } = req.body;
        const userId = req.user.id;

        if (targetUserId === userId) return res.status(400).json({ message: "Cannot create conversation with yourself." });

        const targetUser = await User.findOne({ id: targetUserId });
        if (!targetUser) return res.status(404).json({ message: "Target operative not found." });

        let conv = await Conversation.findOne({
            type: 'direct',
            participantIds: { $all: [userId, targetUserId] }
        });

        if (!conv) {
            conv = await Conversation.create({
                id: 'conv-' + Date.now().toString(),
                type: 'direct',
                participantIds: [userId, targetUserId]
            });
        }
        res.json(conv);
    } catch (err) {
        res.status(500).json({ message: "Failed to initialize direct transmission." });
    }
});

app.get('/api/conversations/:id/messages', requireAuth, async (req, res) => {
    try {
        const convId = req.params.id;
        let conv = await Conversation.findOne({ id: convId });

        if (!conv) {
            const ticket = await SupportTicket.findOne({
                $or: [{ conversationId: convId }, { id: convId }]
            });
            if (ticket) {
                if (req.user.role !== 'admin' && ticket.userId !== req.user.id) return res.status(403).json({ message: 'Access Denied.' });
                const targetId = ticket.conversationId || convId;
                conv = await Conversation.findOne({ id: targetId });
                if (!conv) {
                    conv = await Conversation.create({
                        id: targetId,
                        type: 'support',
                        participantIds: [ticket.userId, req.user.id]
                    }).catch(() => {});
                }
                const msgExists = await Message.exists({ conversationId: targetId });
                if (!msgExists) {
                    await Message.create({
                        id: 'msg-' + Date.now().toString(),
                        conversationId: targetId,
                        senderId: ticket.userId,
                        message: ticket.description || ticket.subject
                    }).catch(() => {});
                }
            }
        }

        if (!conv) return res.status(404).json({ message: "Conversation missing." });

        if (!await canAccessConversation(req.user, conv)) return res.status(403).json({ message: 'Access Denied: You do not have clearance for this channel.' });

        const messages = await Message.find({ conversationId: conv.id || convId }).sort({ createdAt: 1 });
        res.json(messages);
    } catch (err) {
        res.status(500).json({ message: "Failed to load messages." });
    }
});

app.post('/api/conversations/:id/messages', requireAuth, async (req, res) => {
    try {
        const { message, attachments, replyTo } = req.body;
        if (!message || typeof message !== 'string' || !message.trim()) {
            return res.status(400).json({ message: "Message content cannot be blank." });
        }
        const attachmentResult = validateConversationAttachments(attachments);
        if (!attachmentResult.valid) {
            return res.status(400).json({ message: 'Attachments must be up to five HTTPS links of at most 2048 characters each.' });
        }
        const convId = req.params.id;
        
        const conv = await Conversation.findOne({ id: convId });
        if (!conv) return res.status(404).json({ message: "Conversation missing." });

        if (!await canAccessConversation(req.user, conv)) return res.status(403).json({ message: 'Access Denied.' });

        // 18+ Content Moderation Guard for Admin/Support Transmissions
        const modCheck = detectProhibitedContent(message);
        if (modCheck.flagged) {
            const isAdminOrSupportChat = conv.type === 'support' || conv.type === 'admin' || conv.id.includes('sup-') || conv.id.includes('admin') || (conv.participantIds && conv.participantIds.some(pid => pid.includes('admin')));
            if (isAdminOrSupportChat || req.user.role !== 'admin') {
                handleContentModerationIncident({
                    req,
                    channel: `Admin / Support Channel (${conv.id})`,
                    message,
                    conversationId: conv.id,
                    flaggedTerms: modCheck.matchedTerms
                }).catch(() => {});
            }
        }

        const newMsg = await Message.create({
            id: 'msg-' + Date.now().toString(),
            conversationId: convId,
            senderId: req.user.id,
            message,
            attachments: attachmentResult.attachments,
            replyTo
        });

        conv.lastMessageId = newMsg.id;
        conv.lastMessageAt = new Date();
        await conv.save();

        // Broadcast realtime event
        io.to(convId).emit('message:new', newMsg);

        // Notify conversation participants
        try {
            const recipients = new Set((conv.participantIds || []).filter(id => id !== req.user.id));
            if (conv.teamId) {
                const team = await Team.findOne({ id: conv.teamId });
                if (team) {
                    if (team.leaderId && team.leaderId !== req.user.id) recipients.add(team.leaderId);
                    (team.memberIds || []).forEach(m => { if (m && m !== req.user.id) recipients.add(m); });
                }
            }
            const snippet = message.length > 75 ? message.slice(0, 72) + '...' : message;
            for (const uid of recipients) {
                await Notification.create({
                    id: 'notif-' + Date.now().toString() + '-' + Math.random().toString(36).substring(2, 7),
                    userId: uid,
                    type: 'chat_message',
                    title: `Message from ${req.user.name || 'Teammate'}`,
                    message: snippet,
                    referenceType: 'conversation',
                    referenceId: convId,
                    isRead: false
                });
            }
        } catch (err) {
            console.error('[CHAT NOTIF CREATION ERROR]', err.message);
        }

        res.status(201).json(newMsg);
    } catch (err) {
        res.status(500).json({ message: "Failed to transmit message." });
    }
});
// --- SUPPORT TICKETS (Feature 3) ---
app.post('/api/support', requireAuth, async (req, res) => {
    try {
        // Enforce role separation: Admins cannot create student tickets through student interface
        if (req.user.role === 'admin') {
            return res.status(403).json({
                message: "Administrators cannot create student tickets through the student-facing support interface. Please manage tickets from the Admin Console."
            });
        }

        // Spam Prevention: Rate-limit to max 5 tickets per 15 minutes per user
        const fifteenMinsAgo = new Date(Date.now() - 15 * 60 * 1000);
        const recentTicketsCount = await SupportTicket.countDocuments({
            userId: req.user.id,
            createdAt: { $gte: fifteenMinsAgo }
        });
        if (recentTicketsCount >= 5) {
            return res.status(429).json({
                message: "Rate limit exceeded. You may submit up to 5 tickets every 15 minutes."
            });
        }

        // Input validation and sanitization
        const subject = String(req.body.subject || '').trim();
        if (!subject || subject.length < 3) {
            return res.status(400).json({ message: "Subject must be at least 3 characters long." });
        }
        if (subject.length > 150) {
            return res.status(400).json({ message: "Subject must not exceed 150 characters." });
        }

        const description = String(req.body.description || req.body.message || '').trim();
        if (!description || description.length < 5) {
            return res.status(400).json({ message: "Description must be at least 5 characters long." });
        }
        if (description.length > 3000) {
            return res.status(400).json({ message: "Description must not exceed 3000 characters." });
        }

        const rawCategory = String(req.body.category || 'general').trim().toLowerCase();
        const allowedCategories = new Set([
            'general', 'payment', 'squad', 'support', 'system',
            'bug_report', 'feature_request', 'feedback'
        ]);
        const category = allowedCategories.has(rawCategory) ? rawCategory : 'general';

        const rawPriority = String(req.body.priority || 'medium').trim().toLowerCase();
        const allowedPriorities = new Set(['low', 'medium', 'normal', 'high', 'urgent']);
        const priority = allowedPriorities.has(rawPriority) ? (rawPriority === 'medium' ? 'normal' : rawPriority) : 'normal';

        const affectedPage = req.body.affectedPage ? String(req.body.affectedPage).trim().substring(0, 100) : '';

        const ticketId = 'tkt-' + Date.now().toString();
        const convId = 'conv-sup-' + ticketId;

        const ticket = await SupportTicket.create({
            id: ticketId,
            userId: req.user.id,
            subject,
            category,
            priority,
            description,
            affectedPage,
            status: 'open',
            conversationId: convId
        });
        
        // Create matching support conversation
        const conv = await Conversation.create({
            id: convId,
            type: 'support',
            participantIds: [req.user.id] // Admin query catches it via type: 'support'
        });
        
        // Auto-post the first message from the student's description
        const newMsg = await Message.create({
            id: 'msg-' + Date.now().toString(),
            conversationId: conv.id,
            senderId: req.user.id,
            message: `[Ticket Created] ${description}`
        });
        conv.lastMessageId = newMsg.id;
        await conv.save();

        // Notify admins about new support ticket
        const admins = await User.find({ role: 'admin' });
        for (const admin of admins) {
            await Notification.create({
                id: 'notif-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7),
                userId: admin.id,
                title: `🎫 New Support Ticket: ${subject}`,
                message: `${req.user.name || 'User'} created ticket [${ticketId}]: ${description}`,
                type: 'support',
                relatedId: ticketId,
                isRead: false
            }).catch(() => {});
        }

        res.status(201).json(ticket);
    } catch (e) {
        res.status(500).json({ message: "Failed to create support ticket: " + e.message });
    }
});

export const isTicketStatusActive = (status) => {
    if (!status || typeof status !== 'string') return false;
    const trimmed = status.trim().toLowerCase();
    if (!trimmed) return false;
    const normalized = trimmed.replace(/[\s-]+/g, '_');
    return normalized === 'open' || normalized === 'in_progress';
};

app.get('/api/support', requireAuth, async (req, res) => {
    try {
        const { includeClosed } = req.query;
        const activeCondition = {
            status: { $regex: /^\s*(open|in[\s_-]+progress)\s*$/i }
        };
        let query = {};
        if (req.user.role === 'admin') {
            query = includeClosed === 'true' ? {} : activeCondition;
        } else {
            query = includeClosed === 'true' 
                ? { userId: req.user.id } 
                : { userId: req.user.id, ...activeCondition };
        }
        const tickets = await SupportTicket.find(query).sort({ createdAt: -1 });
        res.json(tickets);
    } catch (e) {
        res.status(500).json({ message: "Failed to load support tickets." });
    }
});

app.get('/api/admin/support', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const { activeOnly } = req.query;
        const activeCondition = {
            status: { $regex: /^\s*(open|in[\s_-]+progress)\s*$/i }
        };
        const query = activeOnly === 'true' ? activeCondition : {};
        const tickets = await SupportTicket.find(query).sort({ createdAt: -1 });
        res.json(tickets);
    } catch (e) {
        res.status(500).json({ message: "Failed to load admin support tickets." });
    }
});

app.patch('/api/support/:id/status', requireAuth, async (req, res) => {
    try {
        const { status } = req.body;
        const ticket = await SupportTicket.findOne({ id: req.params.id });
        if (!ticket) return res.status(404).json({ message: "Ticket missing" });
        if (req.user.role !== 'admin' && ticket.userId !== req.user.id) {
            return res.status(403).json({ message: "Unauthorized" });
        }
        ticket.status = status;
        await ticket.save();
        res.json(ticket);
    } catch (e) {
        res.status(500).json({ message: "Error updating status" });
    }
});

app.patch('/api/admin/support/:id/status', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const { status } = req.body;
        if (!status || typeof status !== 'string') return res.status(400).json({ message: "Status is required." });
        const normalized = status.trim().toLowerCase().replace(/[\s-]+/g, '_');
        const validStatuses = new Set(['open', 'in_progress', 'resolved', 'closed']);
        if (!validStatuses.has(normalized)) {
            return res.status(400).json({ message: "Invalid ticket status. Allowed values: open, in_progress, resolved, closed." });
        }

        const updateData = { status: normalized };
        if (normalized === 'resolved' || normalized === 'closed') {
            updateData.resolvedAt = new Date();
        }

        const ticket = await SupportTicket.findOneAndUpdate(
            { id: req.params.id }, 
            updateData,
            { returnDocument: 'after' }
        );
        if (!ticket) return res.status(404).json({ message: "Ticket missing." });

        await logAdminActivity(req, {
            action: 'UPDATE_SUPPORT_STATUS',
            entityType: 'SUPPORT_TICKET',
            entityId: ticket.id,
            description: `Updated support ticket ${ticket.id} status to ${normalized}`
        });

        res.json(ticket);
    } catch (e) {
        res.status(500).json({ message: "Failed to update ticket status: " + e.message });
    }
});

app.post('/api/admin/support/:id/clone', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const sourceTicket = await SupportTicket.findOne({ id: req.params.id });
        if (!sourceTicket) return res.status(404).json({ message: "Ticket missing." });

        const clonedId = 'tkt-' + Date.now().toString();
        const convId = 'conv-sup-' + clonedId;

        const clonedTicket = await SupportTicket.create({
            id: clonedId,
            userId: sourceTicket.userId,
            subject: `[CLONED] ${sourceTicket.subject}`,
            category: sourceTicket.category,
            description: sourceTicket.description,
            priority: sourceTicket.priority,
            status: 'open',
            conversationId: convId
        });

        await Conversation.create({
            id: convId,
            type: 'support',
            participantIds: [sourceTicket.userId]
        });

        res.status(201).json(clonedTicket);
    } catch (e) {
        res.status(500).json({ message: "Failed to clone support ticket." });
    }
});

app.delete('/api/admin/support/:id', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const targetId = req.params.id;
        const ticket = await SupportTicket.findOne({ $or: [{ id: targetId }, { _id: mongoose.Types.ObjectId.isValid(targetId) ? targetId : null }] });
        if (!ticket) return res.status(404).json({ message: "Ticket missing." });

        await SupportTicket.deleteOne({ _id: ticket._id });
        if (ticket.conversationId) {
            await Conversation.deleteOne({ id: ticket.conversationId });
            await Message.deleteMany({ conversationId: ticket.conversationId });
        }
        res.json({ message: "Support ticket permanently removed.", id: targetId });
    } catch (e) {
        res.status(500).json({ message: "Failed to remove ticket." });
    }
});

// --- SETTINGS (ADMIN) ---
app.get('/api/admin/settings', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const settings = await Setting.find();
        res.json(settings);
    } catch (e) {
        res.status(500).json({ message: "Failed to fetch settings." });
    }
});

app.post('/api/admin/settings', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const { key, value, description } = req.body;
        const setting = await Setting.findOneAndUpdate(
            { key },
            { value, description, updatedBy: req.user.id },
            { returnDocument: 'after', upsert: true }
        );
        res.json(setting);
    } catch (e) {
        res.status(500).json({ message: "Failed to update setting." });
    }
});
// (Duplicate AI Chat Route Removed)

// --- ANNOUNCEMENTS ---
app.get('/api/admin/announcements', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const announcements = await Announcement.find().sort({ createdAt: -1 }).lean();
        res.json(announcements);
    } catch (e) {
        res.status(500).json({ message: "Failed to fetch announcements." });
    }
});

app.post('/api/admin/announcements', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const newAnnouncement = new Announcement({
            id: `ann-${Date.now()}`,
            ...req.body,
            authorId: req.user.id
        });
        await newAnnouncement.save();
        res.status(201).json(newAnnouncement);
    } catch (e) {
        res.status(500).json({ message: "Failed to create announcement." });
    }
});

app.put('/api/admin/announcements/:id', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const announcement = await Announcement.findOneAndUpdate({ id: req.params.id }, req.body, { returnDocument: 'after' });
        res.json(announcement);
    } catch (e) {
        res.status(500).json({ message: "Failed to update announcement." });
    }
});

app.delete('/api/admin/announcements/:id', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        await Announcement.findOneAndDelete({ id: req.params.id });
        res.json({ message: "Announcement deleted." });
    } catch (e) {
        res.status(500).json({ message: "Failed to delete announcement." });
    }
});

// --- SPONSORS ---
app.get('/api/sponsors', async (req, res) => {
    try {
        const sponsors = await Sponsor.find({ isPublished: true }).sort({ order: 1 });
        res.json(sponsors);
    } catch (e) { res.json([]); }
});
app.get('/api/admin/sponsors', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const sponsors = await Sponsor.find().sort({ order: 1 });
        res.json(sponsors);
    } catch (e) { res.status(500).json({ message: "Error" }); }
});
app.post('/api/admin/sponsors', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const sp = new Sponsor({ id: `sp-${Date.now()}`, ...req.body });
        await sp.save();
        res.json(sp);
    } catch (e) { res.status(500).json({ message: "Error" }); }
});
app.delete('/api/admin/sponsors/:id', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        await Sponsor.findOneAndDelete({ id: req.params.id });
        res.json({ message: "Deleted" });
    } catch (e) { res.status(500).json({ message: "Error" }); }
});

// --- CERTIFICATES ---
app.get('/api/admin/certificates', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const certs = await Certificate.find().sort({ createdAt: -1 });
        res.json(certs);
    } catch (e) { res.status(500).json({ message: "Error" }); }
});

app.post('/api/admin/certificates/issue', requireAuth, requireRole(['admin']), async (req, res) => {
    try {
        const { hackathonId, templateUrl, target, teamId, type } = req.body;
        if (!hackathonId) return res.status(400).json({ message: "Hackathon ID is required." });

        if (templateUrl) {
            const template = validateCertificateTemplateUrl(templateUrl);
            if (!template.valid) return res.status(400).json({ message: template.message });
        }

        const hackathon = await Hackathon.findOne({ id: hackathonId });
        if (!hackathon) return res.status(404).json({ message: "Hackathon not found." });

        // Update template on hackathon if provided
        if (templateUrl) {
            hackathon.certificateTemplateUrl = templateUrl;
            await hackathon.save();
        }

        let targetTeams = [];
        if (target === 'team' && teamId) {
            const team = await Team.findOne({ id: teamId });
            if (team) targetTeams = [team];
        } else {
            targetTeams = await Team.find({ hackathonId, status: { $ne: 'disqualified' } });
            if (targetTeams.length === 0) {
                targetTeams = await Team.find({ hackathonId });
            }
        }

        const issuedCertificates = [];
        for (const team of targetTeams) {
            const memberIds = Array.isArray(team.memberIds) ? team.memberIds : [];
            for (const uid of memberIds) {
                const user = await User.findOne({ id: uid });
                const certId = `cert-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
                const verificationCode = `CS-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).substr(2, 4).toUpperCase()}`;

                const cert = await Certificate.create({
                    id: certId,
                    userId: uid,
                    userName: user?.name || 'Operative',
                    teamId: team.id,
                    hackathonId: hackathon.id,
                    type: type || 'participation',
                    issuedBy: req.user.name || 'Administrator',
                    issueDate: new Date(),
                    metadata: {
                        verificationCode,
                        certificateTemplateUrl: templateUrl || hackathon.certificateTemplateUrl || '',
                        eventName: hackathon.name,
                        teamName: team.name,
                        recipientEmail: user?.email || ''
                    }
                });

                issuedCertificates.push(cert);

                // Dispatch in-app notification
                await Notification.create({
                    id: `notif-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`,
                    userId: uid,
                    type: 'system',
                    title: '📜 CERTIFICATE OF ACHIEVEMENT ISSUED!',
                    message: `Official ${type?.toUpperCase() || 'PARTICIPATION'} certificate awarded for "${hackathon.name}". Verification Hash: ${verificationCode}`,
                    referenceType: 'certificate',
                    referenceId: certId,
                    isRead: false
                }).catch(() => {});
            }
        }

        res.json({
            success: true,
            message: `Successfully generated and issued ${issuedCertificates.length} certificate(s) across ${targetTeams.length} squad(s).`,
            count: issuedCertificates.length,
            certificates: issuedCertificates
        });
    } catch (e) {
        console.error("Certificate generation error:", e);
        res.status(500).json({ message: "Failed to issue certificates: " + e.message });
    }
});

app.post('/api/admin/certificates/batch', requireAuth, requireRole(['admin']), async (req, res) => {
    return res.status(501).json({ message: "Batch certificate generation is not implemented. Use the certificate issue workflow." });
});

// --- NOTIFICATIONS ---
app.get('/api/notifications', requireAuth, async (req, res) => {
    const notes = await Notification.find({ userId: req.user.id }).sort({ createdAt: -1 }).limit(50);
    res.json(notes);
});

app.patch('/api/notifications/:id/read', requireAuth, async (req, res) => {
    await Notification.findOneAndUpdate({ id: req.params.id, userId: req.user.id }, { isRead: true });
    res.json({ success: true });
});

app.patch('/api/notifications/read-all', requireAuth, async (req, res) => {
    try {
        await Notification.updateMany({ userId: req.user.id, isRead: false }, { $set: { isRead: true } });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// --- MENTOR REQUESTS ---










// --- PUBLIC GALLERY ---
app.get('/api/gallery/projects', async (req, res) => {
    try {
        // Find teams that have submitted
        const teams = await Team.find({ isSubmitted: true }).sort({ createdAt: -1 }).limit(50);
        const galleryProjects = [];

        for (const team of teams) {
            // Public showcase titles follow the same release rules as the problem catalog.
            const problemId = team.problemStatementId || team.problemId;
            const candidate = problemId
                ? await ProblemStatement.findOne({ id: problemId, isPublished: true, isLocked: { $ne: true } }).select('id title hackathonId').lean()
                : null;
            let problem = null;
            if (candidate && !candidate.hackathonId) {
                problem = candidate;
            } else if (candidate && candidate.hackathonId === team.hackathonId) {
                const event = await Hackathon.findOne({ id: candidate.hackathonId }).select('status isArchived problemRevealMode problemStatementsRevealed startDate').lean();
                if (event && areProblemStatementsReleased(event)) problem = candidate;
            }
            galleryProjects.push({
                teamId: team.id,
                teamName: team.name,
                problemTitle: problem?.title || 'Open Innovation',
                description: team.description || 'Awesome project built at CodeSrijan.',
                githubLink: team.githubLink || team.repositoryUrl,
                demoLink: team.demoLink || team.demoUrl,
                figmaLink: team.figmaLink,
                computedScore: (team.isSubmitted ? 8000 : 2000) + ((team.name || '').length * 100) // Dummy logic for highlight
            });
        }
        res.json(galleryProjects);
    } catch (e) { res.status(500).json({ message: "Failed to fetch gallery projects." }); }
});

// --- PUBLIC LEADERBOARD ---
app.get('/api/leaderboard', async (req, res) => {
    try {
        const { hackathonId, includeAll } = req.query;

        // 1. Identify non-test genuine hackathons
        let hackathonQuery = {
            isTest: { $ne: true },
            id: { $not: /^qa[-_]/i }
        };
        if (hackathonId) {
            hackathonQuery.id = hackathonId;
        }
        const genuineHackathons = await Hackathon.find(hackathonQuery).select('id name status startDate endDate').lean();
        const genuineHackathonIds = new Set(genuineHackathons.map(h => h.id));
        const qaData = await getQaDataAncestry();
        const testHackathonIds = new Set([...qaData.eventIds, ...qaData.eventRefs.map(String)]);
        const testTeamIds = new Set(qaData.teamIds);

        // 3. Query candidate teams (include all joined teams if requested, or submitted teams)
        const teamFilter = { isTest: { $ne: true } };
        if (hackathonId) {
            teamFilter.$or = [
                { hackathonId },
                { lockedForHackathonId: hackathonId }
            ];
        }

        const candidateTeams = await Team.find(teamFilter).lean();

        // Filter out teams that only belong to QA registrations/events and lack genuine registrations
        const eligibleTeams = candidateTeams.filter(t => {
            const hasQaEventRef = (t.hackathonId && /^qa[-_]/i.test(t.hackathonId)) ||
                                  (t.lockedForHackathonId && /^qa[-_]/i.test(t.lockedForHackathonId)) ||
                                  testHackathonIds.has(String(t.hackathonId || '')) || testHackathonIds.has(String(t.lockedForHackathonId || ''));
            const isLinkedToQaReg = testTeamIds.has(String(t.id));

            if (hasQaEventRef || isLinkedToQaReg) {
                return false;
            }
            return true;
        });

        // 4. Query evaluations
        const evals = await Evaluation.find({
            $or: [
                { hackathonId: { $in: Array.from(genuineHackathonIds) } },
                { hackathonId: { $exists: false } },
                { hackathonId: null }
            ]
        }).lean();

        const genuineEvals = evals.filter(e => !e.hackathonId || genuineHackathonIds.has(e.hackathonId));

        const leaderboardData = eligibleTeams.map((t) => {
            const teamEvals = genuineEvals.filter(e => e.projectId === t.id || e.teamId === t.id);
            const evalScore = teamEvals.reduce((acc, cur) => acc + (cur.totalScore || 0), 0);
            
            let aggregatedScores = {};
            teamEvals.forEach(e => {
                (e.scores || []).forEach(sc => {
                    if (!aggregatedScores[sc.criteriaId]) {
                        aggregatedScores[sc.criteriaId] = { score: 0 };
                    }
                    aggregatedScores[sc.criteriaId].score += sc.score;
                });
            });

            const bonusPoints = Number(t.bonusPoints) || 0;
            const penaltyPoints = Number(t.penaltyPoints) || 0;
            const totalScore = evalScore + bonusPoints - penaltyPoints;

            return {
                id: t.id,
                name: t.name,
                hackathonId: t.hackathonId || t.lockedForHackathonId || null,
                status: t.status || 'forming',
                memberIds: t.memberIds || [],
                memberCount: (t.memberIds || []).length,
                isSubmitted: !!t.isSubmitted,
                bonusPoints,
                penaltyPoints,
                evalScore,
                totalScore,
                isScored: teamEvals.length > 0,
                scores: Object.entries(aggregatedScores).map(([criteriaId, data]) => ({
                    criteriaId,
                    score: data.score
                }))
            };
        });

        // Sort descending: scored teams by totalScore desc, then submitted, then active
        leaderboardData.sort((a, b) => {
            if (b.totalScore !== a.totalScore) return b.totalScore - a.totalScore;
            if (b.isScored !== a.isScored) return b.isScored ? 1 : -1;
            return (b.memberCount || 0) - (a.memberCount || 0);
        });

        // If includeAll === 'true' or hackathonId specified, return all joined teams; otherwise if scored teams exist return them, or fallback to all eligible
        if (includeAll === 'true' || hackathonId) {
            return res.json(leaderboardData);
        }

        const scoredOnly = leaderboardData.filter(t => t.isScored);
        res.json(scoredOnly.length > 0 ? scoredOnly : leaderboardData);
    } catch (e) {
        res.status(500).json({ message: "Leaderboard error" });
    }
});

// START
const PORT = process.env.PORT || 5001;
const isMain = process.argv[1] && (process.argv[1].endsWith('server.js') || process.argv[1].endsWith('server.cjs'));
if (isMain) {
    httpServer.listen(PORT, () => console.log(`Server & WebSockets running on port ${PORT}`));
}

export { app, httpServer };
