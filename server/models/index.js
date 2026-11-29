import mongoose from 'mongoose';

// 1. Users Collection
const userSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    name: String,
    handle: { type: String, lowercase: true, trim: true },
    phone: String,
    mobile: String,
    email: { type: String, unique: true },
    passwordHash: String,
    role: { type: String, enum: ['student', 'judge', 'mentor', 'admin'], default: 'student' },
    profileImage: String,
    college: String,
    branch: String,
    year: String,
    bio: String,
    skills: [String],
    techStack: [String],
    github: String,
    linkedin: String,
    portfolio: String,

    // Epic 5 Auth Overhaul
    accountStatus: { type: String, enum: ['pending_verification', 'active', 'suspended', 'disabled'], default: 'pending_verification' },
    isTest: { type: Boolean, default: false, index: true },
    emailVerified: { type: Boolean, default: false },
    emailVerifiedAt: Date,
    recruitmentStatus: { type: String, enum: ['looking_for_team', 'open_to_invites', 'in_team', 'not_available'], default: 'looking_for_team' },
    lastLoginAt: Date,
    teamId: String, // Quick reference
    activeRegistrationReservationId: String,
    activeRegistrationReservationExpiresAt: Date,
    
    // Admin / Staff Assignments (Judges & Mentors)
    assignedHackathons: [String],
    assignedCategories: [String],
    assignedTeams: [String],

    // Firebase Cloud Messaging Push Tokens
    fcmTokens: { type: [String], default: [] },

    // Social & Specialization Attributes
    specialization: { type: String, default: 'Fullstack' },
    friends: { type: [String], default: [] },
    teamLeaveCooldownUntil: { type: Date, default: null }
}, { timestamps: true, toJSON: { transform: (_doc, ret) => { delete ret.passwordHash; return ret; } } });

// 2. Hackathons Collection
const hackathonSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    name: String,
    slug: String,
    description: String,
    theme: String,
    banner: String,
    bannerUrl: String,
    problemStatements: [mongoose.Schema.Types.Mixed],
    certificateTemplateUrl: String,
    logo: String,
    venue: String,
    startDate: Date,
    endDate: Date,
    registrationStart: Date,
    registrationEnd: Date,
    submissionDeadline: Date,
    evaluationDeadline: Date,
    evaluationPolicy: { roundingDecimals: { type: Number, default: 2 }, mandatoryFeedback: { type: Boolean, default: true } },
    resultDate: Date,
    teamSizeMin: Number,
    teamSizeMax: Number,
    status: { type: String, enum: ['draft', 'registration_open', 'registration_closed', 'active', 'upcoming', 'submission_open', 'evaluation', 'completed', 'cancelled', 'archived'], default: 'draft' },

    // Eligibility
    eligibleColleges: [String],
    eligibleBranches: [String],
    eligibleAcademicYears: [String],
    eligibilityRules: String,

    // Detailed Rules
    hackathonRules: String,
    submissionRules: String,
    codeOfConduct: String,

    // Paid Entry & Registration Configuration
    entryType: { type: String, enum: ['free', 'paid'], default: 'free' },
    participationType: { type: String, enum: ['solo', 'team', 'both'], default: 'both' },
    fee: { type: Number, default: 0 },
    feeBasis: { type: String, enum: ['per_team', 'per_participant'], default: 'per_team' },
    currency: { type: String, default: 'INR' },
    upiId: String,
    payeeName: String,
    qrImageUrl: String,
    paymentInstructions: String,
    capacity: Number,

    // Hackathon Format, Amenities & Problem Statement Control
    mode: { type: String, enum: ['offline', 'online', 'hybrid'], default: 'online' },
    amenities: [String],
    problemRevealMode: { type: String, enum: ['immediate', 'manual', 'at_start'], default: 'manual' },
    problemStatementsRevealed: { type: Boolean, default: false },
    institutionName: String,
    coordinatorEmail: String,
    coordinatorName: String,
    coordinatorPhone: String,

    createdBy: String,
    isTest: { type: Boolean, default: false, index: true },
    isArchived: { type: Boolean, default: false, index: true }
}, { timestamps: true });

// 3. Registrations Collection
const registrationSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    hackathonId: { type: String, required: true },
    userId: { type: String, required: true },
    registrationNumber: String,
    college: String,
    branch: String,
    year: String,

    // Paid Hackathons & Squad Roster Binding
    type: { type: String, enum: ['solo', 'team'], default: 'solo' },
    teamId: String,
    rosterLocked: { type: Boolean, default: false },
    rosterMembers: [{
        userId: String,
        name: String,
        email: String,
        college: String,
        role: String
    }],
    entryType: { type: String, enum: ['free', 'paid'], default: 'free' },
    feeAmount: { type: Number, default: 0 },
    feeBasis: { type: String, default: 'per_team' },
    currency: { type: String, default: 'INR' },
    paymentStatus: {
        type: String,
        enum: ['not_required', 'pending_proof', 'payment_under_review', 'verified', 'rejected'],
        default: 'not_required'
    },
    transactionReference: { type: String, index: true },
    paymentProofUrl: String,
    storageProvider: { type: String, enum: ['gridfs', 'firebase', 'direct', 'none', 'unprovisioned'], default: 'none' },
    storagePath: String,
    storageBucket: String,
    proofMimeType: String,
    proofSizeBytes: Number,
    paymentSubmittedAt: Date,
    paymentNotificationStatus: { type: String, enum: ['pending', 'sent', 'failed'] },
    paymentNotificationAttemptedAt: Date,
    reviewReason: String,
    reviewedBy: String,
    reviewedAt: Date,
    reviewHistory: [{
        status: String,
        reason: String,
        reviewedBy: String,
        timestamp: { type: Date, default: Date.now }
    }],

    status: {
        type: String,
        enum: ['draft', 'roster_locked', 'awaiting_payment_proof', 'payment_under_review', 'registered', 'rejected', 'withdrawn'],
        default: 'registered'
    },
    refundRequested: { type: Boolean, default: false },
    refundReason: String,
    refundUpi: String,
    refundRequestedAt: Date,
    verifiedAt: Date,
    isTest: { type: Boolean, default: false, index: true }
}, { timestamps: true });

// Prevent generic registration duplication at Database Level
registrationSchema.index({ hackathonId: 1, userId: 1 }, { unique: true });

// 4. Problem Statements Collection
const problemStatementSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    hackathonId: String,
    title: String,
    slug: String,
    description: String,
    fullDescription: String,
    domain: String,
    difficulty: String,
    tags: [String],
    requirements: [String],
    constraints: [String],
    resources: [String],
    pdfUrl: String,
    attachmentUrl: String,
    organization: String,
    isPublished: Boolean,
    isLocked: Boolean,
    createdBy: String
}, { timestamps: true });

// 5. Teams Collection
const teamSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    hackathonId: String,
    name: String,
    slug: String,
    logo: String,
    description: String,
    leaderId: String,
    memberIds: [String],
    problemStatementId: String,
    problemId: String,
    maxMembers: Number,
    recruitmentOpen: Boolean,
    status: { type: String, enum: ['forming', 'active', 'verified', 'submitted', 'disqualified', 'completed'], default: 'forming' },
    adminNote: { type: String, default: '' },
    isLocked: { type: Boolean, default: false },
    lockedForHackathonId: String,
    // Backwards compat fields for current frontend
    repositoryUrl: String,
    demoUrl: String,
    githubLink: String,
    figmaLink: String,
    demoLink: String,
    isSubmitted: { type: Boolean, default: false },
    bonusPoints: { type: Number, default: 0 },
    penaltyPoints: { type: Number, default: 0 },
    isTest: { type: Boolean, default: false, index: true }
}, { timestamps: true });

// 6. Team Invitations Collection
const teamInvitationSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    teamId: String,
    senderId: String,
    receiverId: String,
    message: String,
    status: { type: String, enum: ['pending', 'accepted', 'rejected', 'cancelled', 'expired'], default: 'pending' },
    respondedAt: Date
}, { timestamps: true });

// 7. Team Join Requests Collection
const teamJoinRequestSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    teamId: String,
    userId: String,
    message: String,
    status: { type: String, enum: ['pending', 'approved', 'rejected', 'cancelled'], default: 'pending' },
    respondedAt: Date
}, { timestamps: true });

// 8. Projects Collection
const projectSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    hackathonId: String,
    teamId: String,
    problemStatementId: String,
    name: String,
    slug: String,
    shortDescription: String,
    description: String,
    solution: String,
    features: [String],
    technologies: [String],
    futureScope: String,
    challenges: String,
    aiUsage: String,
    githubUrl: String,
    liveDemoUrl: String,
    figmaUrl: String,
    status: { type: String, enum: ['draft', 'in_progress', 'ready_for_submission', 'submitted', 'under_evaluation', 'evaluated'], default: 'draft' },
    progress: Number
}, { timestamps: true });

// 9. Submissions Collection
const submissionSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    hackathonId: String,
    projectId: String,
    teamId: String,
    submittedBy: String,
    version: Number,
    projectTitle: String,
    description: String,
    solution: String,
    features: [String],
    technologies: [String],
    githubUrl: String,
    liveDemoUrl: String,
    figmaUrl: String,
    demoVideoUrl: String,
    presentationUrl: String,
    documentationUrl: String,
    screenshots: [String],
    zipUrl: String,
    aiUsage: String,
    futureScope: String,
    isTest: { type: Boolean, default: false, index: true },
    status: { type: String, enum: ['draft', 'ready', 'submitted', 'locked', 'withdrawn'], default: 'submitted' },
    submittedAt: Date,
    lockedAt: Date
}, { timestamps: true });

// 10. Evaluations Collection
const evaluationSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    hackathonId: String,
    teamId: String,
    judgeId: String,
    assignmentId: String,
    submissionId: String,
    projectId: String,
    submittedAt: Date,
    reopenedAt: Date,
    reopenedBy: String,
    reopenReason: String,
    rubricSnapshot: [{ criteriaId: String, name: String, minScore: Number, maxScore: Number, weight: Number }],
    scores: [{ criteriaId: String, score: Number }],
    totalScore: Number,
    comments: String,
    strengths: String,
    improvements: String,
    status: { type: String, enum: ['draft', 'submitted'], default: 'submitted' }
}, { timestamps: true });

// 11. Recruitment Profiles Collection
const recruitmentProfileSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    userId: String,
    hackathonId: String,
    headline: String,
    bio: String,
    skills: [String],
    techStack: [String],
    experience: String,
    preferredRoles: [String],
    preferredDomains: [String],
    availability: String,
    lookingFor: String,
    portfolio: String,
    github: String,
    linkedin: String,
    isVisible: { type: Boolean, default: true }
}, { timestamps: true });

// 12. Certificates Collection
const certificateSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    userId: String,
    userName: String,
    teamId: String,
    hackathonId: String,
    type: { type: String, enum: ['participation', 'winner', 'runner_up', 'special_mention'], default: 'participation' },
    issuedBy: String,
    status: { type: String, default: 'valid' },
    issueDate: { type: Date, default: Date.now },
    metadata: Object
}, { timestamps: true });


// Epic 4: Project Tasks
const projectTaskSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    teamId: String,
    hackathonId: String,
    title: String,
    description: String,
    status: { type: String, enum: ['todo', 'in-progress', 'review', 'completed'], default: 'todo' },
    assignedTo: String, // userId
    createdBy: String,
    priority: { type: String, enum: ['low', 'medium', 'high', 'critical'], default: 'medium' }
}, { timestamps: true });

// 13. Settings Collection
const settingSchema = new mongoose.Schema({
    key: { type: String, unique: true },
    value: mongoose.Schema.Types.Mixed,
    description: String,
    updatedBy: String
}, { timestamps: true });

// 14. Conversations and Messages (Chat)
const conversationSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    type: { type: String, enum: ['direct', 'group', 'team', 'support'], default: 'direct' },
    participantIds: [String],
    teamId: String,
    hackathonId: String,
    lastMessageAt: Date,
    title: String
}, { timestamps: true });

const messageSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    conversationId: String,
    senderId: String,
    message: String,
    messageType: { type: String, default: 'text' },
    attachments: { type: [String], default: [] },
    readBy: [String]
}, { timestamps: true });

// 15. Support Tickets
const supportTicketSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    userId: String,
    subject: String,
    category: String,
    description: String,
    priority: { type: String, enum: ['low', 'normal', 'medium', 'high', 'critical', 'urgent'], default: 'normal' },
    status: { type: String, enum: ['open', 'in_progress', 'waiting', 'resolved', 'closed'], default: 'open' },
    assignedTo: String,
    conversationId: String,
    resolvedAt: Date,
    affectedPage: String
}, { timestamps: true });

// 16. Notifications Collection
const notificationSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    userId: String,
    title: String,
    message: String,
    type: { type: String, default: 'system' }, // 'team_invite', 'join_request', 'system', 'evaluation', 'mentor', 'payment_rejected', 'payment_approved', 'team_updated', 'team_disqualified', 'chat_message', 'admin_message'
    relatedId: String,
    referenceType: String,
    referenceId: String,
    rejectionReason: String,
    metadata: mongoose.Schema.Types.Mixed,
    isRead: { type: Boolean, default: false }
}, { timestamps: true });

// 17. Mentor Requests Collection
const mentorRequestSchema = new mongoose.Schema({
    id: { type: String, unique: true },
    teamId: String,
    hackathonId: String,
    requestedBy: String,
    mentorId: String,
    topic: String,
    description: String,
    status: { type: String, enum: ['pending', 'accepted', 'resolved', 'cancelled'], default: 'pending' },
    meetLink: String,
    acceptedAt: Date,
    resolvedAt: Date,
    priority: { type: String, enum: ['low', 'medium', 'high', 'urgent'], default: 'medium' },
    responses: [{ id: String, authorId: String, message: String, createdAt: Date }]
}, { timestamps: true });

// Export logic (prevent overwrite if extremely frequent hot reloading)
export const User = mongoose.models.User || mongoose.model('User', userSchema);
export const Hackathon = mongoose.models.Hackathon || mongoose.model('Hackathon', hackathonSchema);
export const Registration = mongoose.models.Registration || mongoose.model('Registration', registrationSchema);
export const ProblemStatement = mongoose.models.ProblemStatement || mongoose.model('ProblemStatement', problemStatementSchema);
export const Team = mongoose.models.Team || mongoose.model('Team', teamSchema);
export const TeamInvitation = mongoose.models.TeamInvitation || mongoose.model('TeamInvitation', teamInvitationSchema);
export const TeamJoinRequest = mongoose.models.TeamJoinRequest || mongoose.model('TeamJoinRequest', teamJoinRequestSchema);
export const ProjectTask = mongoose.models.ProjectTask || mongoose.model('ProjectTask', projectTaskSchema);
export const Project = mongoose.models.Project || mongoose.model('Project', projectSchema);
export const Submission = mongoose.models.Submission || mongoose.model('Submission', submissionSchema);
export const Evaluation = mongoose.models.Evaluation || mongoose.model('Evaluation', evaluationSchema);
export const RecruitmentProfile = mongoose.models.RecruitmentProfile || mongoose.model('RecruitmentProfile', recruitmentProfileSchema);
export const Certificate = mongoose.models.Certificate || mongoose.model('Certificate', certificateSchema);
export const Setting = mongoose.models.Setting || mongoose.model('Setting', settingSchema);
export const Conversation = mongoose.models.Conversation || mongoose.model('Conversation', conversationSchema);
export const Message = mongoose.models.Message || mongoose.model('Message', messageSchema);
export const SupportTicket = mongoose.models.SupportTicket || mongoose.model('SupportTicket', supportTicketSchema);
export const Notification = mongoose.models.Notification || mongoose.model('Notification', notificationSchema);
export const MentorRequest = mongoose.models.MentorRequest || mongoose.model('MentorRequest', mentorRequestSchema);

export default {
    User, Hackathon, Registration, ProblemStatement, Team, TeamInvitation, TeamJoinRequest, Project, Submission, Evaluation, RecruitmentProfile, Certificate, Setting, Conversation, Message, SupportTicket, Notification, MentorRequest
};
