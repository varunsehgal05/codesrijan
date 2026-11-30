import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useAppStore, resolveUserTeam } from "../lib/store";
import { useEffect, useState, useMemo } from "react";
import axios from "axios";
import { toast } from "react-hot-toast";
import { SubmissionCountdown } from "../components/SubmissionCountdown";

export const Route = createFileRoute("/dashboard")({
    component: DashboardPage,
});

function DashboardPage() {
    const navigate = useNavigate();
    const { currentUser, teams, hackathons, users, registrations, isLoaded, logout, authError, teamsError, refetchData } = useAppStore();
    const [retryingConnection, setRetryingConnection] = useState(false);
    const [clientReady, setClientReady] = useState(false);
    const hasSessionToken = typeof window !== "undefined"
        && Boolean(localStorage.getItem("codesrijan_auth_token")?.trim());

    useEffect(() => setClientReady(true), []);

    const handleLogout = () => {
        logout();
        navigate({ to: '/login' });
    };

    const userTeam = resolveUserTeam(teams, currentUser);

    // Resolve targeted hackathon: Prioritize user's enrolled hackathon, then active event
    const activeEvent = useMemo(() => {
        const userRegistration = (registrations || []).find((r: any) => r.userId === currentUser?.id);
        const enrolledHackId = userTeam?.hackathonId || userRegistration?.hackathonId;
        if (enrolledHackId) {
            const enrolled = (hackathons || []).find(h => h.id === enrolledHackId);
            if (enrolled) return enrolled;
        }
        return (hackathons || []).find(h => h.status === 'active' || h.status === 'registration_open') || hackathons[0] || null;
    }, [hackathons, userTeam, registrations, currentUser]);

    const [teamRequests, setTeamRequests] = useState<any[]>([]);
    const [showDissolveModal, setShowDissolveModal] = useState(false);
    const [dissolving, setDissolving] = useState(false);
    const [kickTarget, setKickTarget] = useState<{ id: string; name: string } | null>(null);
    const [kicking, setKicking] = useState(false);

    const isInHackathon = !!(userTeam && (registrations || []).some((r: any) =>
        (r.teamId === userTeam.id || (r.userId === currentUser?.id && r.hackathonId === userTeam.hackathonId)) &&
        (!userTeam.hackathonId || r.hackathonId === userTeam.hackathonId) &&
        ['registered', 'confirmed', 'active', 'payment_under_review', 'verified', 'awaiting_payment_proof'].includes(r.status)
    ));

    useEffect(() => {
        if (currentUser?.id && userTeam?.leaderId === currentUser.id) {
            const token = localStorage.getItem("codesrijan_auth_token");
            if (!token) return;
            const API_URL = (import.meta.env.VITE_API_URL ? (import.meta.env.VITE_API_URL.endsWith('/api') ? import.meta.env.VITE_API_URL : import.meta.env.VITE_API_URL + '/api') : 'https://codesrijan-api-6tfr.onrender.com/api');
            const BASE = API_URL.endsWith('/api') ? API_URL : `${API_URL}/api`;
            axios.get(`${BASE}/teams/requests/me`, {
                headers: { Authorization: `Bearer ${token}` }
            }).then(r => setTeamRequests(r.data)).catch(() => null);
        }
    }, [userTeam, currentUser]);

    const handleKickUser = async (userId: string) => {
        setKicking(true);
        try {
            const token = localStorage.getItem("codesrijan_auth_token");
            const API_URL = (import.meta.env.VITE_API_URL ? (import.meta.env.VITE_API_URL.endsWith('/api') ? import.meta.env.VITE_API_URL : import.meta.env.VITE_API_URL + '/api') : 'https://codesrijan-api-6tfr.onrender.com/api');
            const BASE = API_URL.endsWith('/api') ? API_URL : `${API_URL}/api`;
            await axios.post(`${BASE}/teams/${userTeam?.id}/kick`, { userId }, {
                headers: { Authorization: `Bearer ${token}` }
            });
            toast.success("Operative purged from squad. Expulsion notice dispatched.");
            setKickTarget(null);
            window.location.reload();
        } catch (e: any) { 
            toast.error(e.response?.data?.message || "Failed to kick operative."); 
        } finally {
            setKicking(false);
        }
    };

    const handleLeaveTeam = async () => {
        if (!confirm("WARNING: Are you absolutely certain you want to abandon your active squad allocation?")) return;
        try {
            const token = localStorage.getItem("codesrijan_auth_token");
            const API_URL = (import.meta.env.VITE_API_URL ? (import.meta.env.VITE_API_URL.endsWith('/api') ? import.meta.env.VITE_API_URL : import.meta.env.VITE_API_URL + '/api') : 'https://codesrijan-api-6tfr.onrender.com/api');
            const BASE = API_URL.endsWith('/api') ? API_URL : `${API_URL}/api`;
            await axios.post(`${BASE}/teams/leave`, {}, {
                headers: { Authorization: `Bearer ${token}` }
            });
            window.location.reload();
        } catch (e: any) { toast.error(e.response?.data?.message || "Leave protocol denied."); }
    };

    const handleDissolveTeam = async () => {
        setDissolving(true);
        try {
            const token = localStorage.getItem("codesrijan_auth_token");
            const API_URL = (import.meta.env.VITE_API_URL ? (import.meta.env.VITE_API_URL.endsWith('/api') ? import.meta.env.VITE_API_URL : import.meta.env.VITE_API_URL + '/api') : 'https://codesrijan-api-6tfr.onrender.com/api');
            const BASE = API_URL.endsWith('/api') ? API_URL : `${API_URL}/api`;
            await axios.delete(`${BASE}/teams/${userTeam?.id}`, {
                headers: { Authorization: `Bearer ${token}` }
            });
            toast.success("Squad dissolved entirely. Roster reset.");
            setShowDissolveModal(false);
            window.location.reload();
        } catch (e: any) {
            toast.error(e.response?.data?.message || "Dissolve sequence interrupted.");
        } finally {
            setDissolving(false);
        }
    };

    const handleActionRequest = async (reqId: string, action: 'accept' | 'reject') => {
        try {
            const token = localStorage.getItem("codesrijan_auth_token");
            const API_URL = (import.meta.env.VITE_API_URL ? (import.meta.env.VITE_API_URL.endsWith('/api') ? import.meta.env.VITE_API_URL : import.meta.env.VITE_API_URL + '/api') : 'https://codesrijan-api-6tfr.onrender.com/api');
            const BASE = API_URL.endsWith('/api') ? API_URL : `${API_URL}/api`;
            await axios.post(`${BASE}/teams/requests/${reqId}/${action}`, {}, {
                headers: { Authorization: `Bearer ${token}` }
            });
            window.location.reload();
        } catch (e: any) { toast.error(e.response?.data?.message || "Failed to process request."); }
    };

    // Calculate Rank
    const rankedTeams = [...teams].map(t => ({
        ...t,
        computedScore: (t.isSubmitted ? 8000 : 2000) + ((t.name || '').length * 100)
    })).sort((a, b) => b.computedScore - a.computedScore);

    const myRank = rankedTeams.findIndex(t => t.id === userTeam?.id) + 1;

    if (!clientReady || !isLoaded || (!currentUser && hasSessionToken && !authError)) {
        return (
            <div className="min-h-screen bg-background flex flex-col items-center justify-center p-8">
                <div className="w-16 h-16 border-4 border-ink-black border-t-electric-blue rounded-full animate-spin mb-4"></div>
                <h1 className="font-display-lg text-2xl uppercase tracking-widest animate-pulse">VERIFYING IDENTITY...</h1>
            </div>
        );
    }

    if (!currentUser) {
        if (authError || hasSessionToken) {
            return (
                <main className="min-h-[60vh] flex items-center justify-center p-8">
                    <section role="alert" className="bg-white border-4 border-black p-8 max-w-lg w-full text-center shadow-[8px_8px_0_#000]">
                        <h1 className="font-display-lg text-3xl uppercase mb-3">SERVICE UNAVAILABLE</h1>
                        <p className="font-mono text-sm mb-6">{authError}</p>
                        <button
                            type="button"
                            disabled={retryingConnection}
                            onClick={async () => {
                                setRetryingConnection(true);
                                try { await refetchData(); } finally { setRetryingConnection(false); }
                            }}
                            className="bg-electric-blue text-white px-6 py-3 font-bold uppercase border-2 border-black disabled:opacity-60"
                        >
                            {retryingConnection ? "RETRYING…" : "TRY AGAIN"}
                        </button>
                    </section>
                </main>
            );
        }
        return (
            <div className="min-h-screen bg-background flex flex-col items-center justify-center p-8">
                <h1 className="font-display-lg text-4xl mb-4">ACCESS DENIED</h1>
                <p className="font-body-lg mb-8 text-zinc-600 font-medium">Authentication protocol bypassed. Please authenticate your identity.</p>
                <a href="/login" className="bg-electric-blue text-on-primary py-4 px-8 font-label-bold brutal-border brutal-shadow brutal-hover">LOGIN SYSTEM</a>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-background text-on-background flex flex-col">
            <main className="flex-grow max-w-[1200px] mx-auto px-margin-mobile md:px-margin-desktop py-12 space-y-12 w-full">

                {/* Welcome Header */}
                <section className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 border-b-4 border-ink-black pb-6">
                    <div>
                        <p className="font-mono text-xs uppercase font-bold text-zinc-600 mb-1 tracking-wider">Welcome Back,</p>
                        <h1 className="font-display-lg text-headline-lg uppercase text-ink-black">{currentUser.name}</h1>
                        <div className="flex items-center gap-3 sm:gap-4 mt-2 flex-wrap">
                            <p className="font-body-md flex items-center gap-2">
                                <span className="material-symbols-outlined text-electric-blue text-sm">badge</span>
                                Role: <span className="uppercase font-label-bold">{currentUser.role}</span>
                            </p>
                            <Link
                                to="/workspace"
                                className="bg-electric-blue text-black px-3.5 py-1 font-label-bold text-xs uppercase brutal-border hover:bg-black hover:text-white hover:-translate-y-0.5 transition-all flex items-center gap-1.5 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]"
                                title="Open Operative Workspace"
                            >
                                <span className="material-symbols-outlined text-xs">terminal</span> Workspace HUD
                            </Link>
                            <button
                                onClick={handleLogout}
                                className="bg-error text-white px-3 py-1 font-label-bold text-xs uppercase brutal-border hover:bg-stark-black hover:-translate-y-0.5 transition-all flex items-center gap-1 cursor-pointer"
                                title="Terminate Session"
                            >
                                <span className="material-symbols-outlined text-xs">logout</span> Logout
                            </button>
                        </div>
                    </div>
                </section>

                {/* Horizontal Hackathon Countdown Clock HUD Banner */}
                <SubmissionCountdown targetEvent={activeEvent} className="w-full" />

                {/* Feature 6: Operative Mission Readiness Checklist */}
                {currentUser.role === 'student' && (() => {
                    const userRegistration = (registrations || []).find((r: any) => r.userId === currentUser?.id);
                    const isProfileComplete = Boolean(currentUser?.bio || currentUser?.phone || (currentUser?.skills && currentUser.skills.length > 0) || currentUser?.github);
                    const hasSquad = Boolean(userTeam);
                    const isEnrolled = Boolean(userRegistration);
                    const isPaymentRequired = Boolean(userRegistration && userRegistration.feeAmount && userRegistration.feeAmount > 0);
                    const isPaymentVerified = !isPaymentRequired || userRegistration?.paymentStatus === 'verified' || userRegistration?.paymentStatus === 'free';
                    const hasTrack = Boolean(userTeam?.problemId);
                    const hasSubmitted = Boolean(userTeam?.isSubmitted);

                    const steps = [
                        {
                            id: 'profile',
                            title: 'Profile Intelligence',
                            done: isProfileComplete,
                            desc: 'Add bio, technical skills, or GitHub portfolio link.',
                            link: '/profile',
                            action: 'Edit Profile'
                        },
                        {
                            id: 'squad',
                            title: 'Squad Allocation',
                            done: hasSquad,
                            desc: hasSquad ? `Connected to squad "${userTeam?.name ?? ""}".` : 'Recruit teammates or join a 1-4 operative squad.',
                            link: '/recruitment',
                            action: 'Recruitment'
                        },
                        {
                            id: 'enrollment',
                            title: 'Hackathon Enrollment',
                            done: isEnrolled,
                            desc: isEnrolled ? 'Successfully registered for hackathon.' : 'Register your operative identity for active event.',
                            link: '/hackathons',
                            action: 'Catalog'
                        },
                        ...(isPaymentRequired ? [{
                            id: 'payment',
                            title: 'Payment Verification',
                            done: isPaymentVerified,
                            desc: userRegistration?.paymentStatus === 'payment_under_review' ? 'Proof submitted — awaiting admin approval.' : 'Submit transaction reference and payment screenshot.',
                            link: '/payment',
                            action: 'Verify Payment'
                        }] : []),
                        {
                            id: 'track',
                            title: 'Problem Statement Track',
                            done: hasTrack,
                            desc: hasTrack ? `Locked track: ${userTeam?.problemId ?? ""}` : (hasSquad ? 'Lock an active problem statement for your team.' : 'Requires active squad before track selection.'),
                            link: '/problems',
                            action: 'View Tracks'
                        },
                        {
                            id: 'submit',
                            title: 'Payload Submission',
                            done: hasSubmitted,
                            desc: hasSubmitted ? 'Final payload delivered successfully.' : 'Upload repository URL and project demo before deadline.',
                            link: '/workspace',
                            action: 'Workspace'
                        }
                    ];

                    const completedCount = steps.filter(s => s.done).length;
                    const allDone = completedCount === steps.length;

                    return (
                        <div className="bg-pure-white p-6 brutal-border shadow-[8px_8px_0px_0px_rgba(0,0,0,1)]">
                            <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 border-b-2 border-stark-black pb-4 mb-6">
                                <div>
                                    <div className="flex items-center gap-2">
                                        <h3 className="font-headline-md text-xl uppercase tracking-tight text-stark-black">
                                            OPERATIVE MISSION READINESS
                                        </h3>
                                        <span className={`px-2 py-0.5 text-xs font-label-bold uppercase ${allDone ? 'bg-success text-pure-white' : 'bg-warning text-stark-black'}`}>
                                            {allDone ? 'FULL CLEARANCE' : `${completedCount} / ${steps.length} COMPLETED`}
                                        </span>
                                    </div>
                                    <p className="font-code-snippet text-xs text-zinc-600 mt-1 font-bold">
                                        Complete each progression step to ensure hackathon eligibility and submission clearance.
                                    </p>
                                </div>
                                <div className="flex flex-col items-end gap-1 w-full md:w-56">
                                    <div className="flex justify-between w-full text-xs font-mono text-zinc-600 uppercase">
                                        <span>Checklist Progress</span>
                                        <span className="font-bold text-ink-black">{Math.round((completedCount / steps.length) * 100)}%</span>
                                    </div>
                                    <div className="w-full bg-surface-container h-3 brutal-border overflow-hidden">
                                        <div
                                            className="bg-electric-blue h-full transition-all duration-500"
                                            style={{ width: `${Math.round((completedCount / steps.length) * 100)}%` }}
                                        />
                                    </div>
                                </div>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                                {steps.map((step, index) => (
                                    <div
                                        key={step.id}
                                        className={`p-4 brutal-border flex flex-col justify-between ${step.done ? 'bg-surface-bright/50 border-stark-black' : 'bg-surface-container-lowest border-electric-blue'}`}
                                    >
                                        <div>
                                            <div className="flex justify-between items-center mb-1">
                                                <span className="font-label-bold text-xs uppercase text-stark-black">{index + 1}. {step.title}</span>
                                                <span className={`material-symbols-outlined text-sm ${step.done ? 'text-success' : 'text-zinc-400'}`}>
                                                    {step.done ? 'check_circle' : 'radio_button_unchecked'}
                                                </span>
                                            </div>
                                            <p className="font-code-snippet text-sm text-zinc-700 mb-3 font-medium">{step.desc}</p>
                                        </div>
                                        <Link
                                            to={step.link}
                                            className={`font-label-bold text-xs uppercase px-3 py-1.5 brutal-border text-center transition-all ${step.done ? 'bg-stark-black text-pure-white hover:bg-surface-variant' : 'bg-electric-blue text-pure-white hover:-translate-y-0.5 brutal-shadow-hover'}`}
                                        >
                                            {step.action} →
                                        </Link>
                                    </div>
                                ))}
                            </div>
                        </div>
                    );
                })()}

                {/* Dynamic HUD Grid */}
                <section className="grid grid-cols-1 md:grid-cols-12 gap-8">

                    {/* Mission Status (Team/Project) */}
                    {/* Mission Status (Team/Project) & Judge Portal */}
                    <div className="col-span-1 md:col-span-8 bg-surface-bright brutal-border brutal-shadow p-8 flex flex-col justify-between h-full">
                        {currentUser.role === 'judge' && (
                            <div className="mb-8 border-4 border-ink-black p-6 bg-[#ffeb3b] text-ink-black brutal-shadow">
                                <h3 className="font-display-md text-2xl uppercase mb-2 flex items-center gap-2"><span className="material-symbols-outlined text-3xl">policy</span> Judge Operations Center</h3>
                                <p className="font-body-md mb-4 font-bold">You possess rigorous grade authorization capability. Open the matrix to begin rendering judgments on locked payloads.</p>
                                <Link to="/judge-command-center" className="bg-ink-black text-pure-white w-full uppercase py-3 font-label-bold flex items-center justify-center gap-2 brutal-hover">
                                    <span className="material-symbols-outlined text-electric-blue">launch</span> ENTER JUDGE COMMAND CENTER
                                </Link>
                            </div>
                        )}
                        {currentUser.role === 'mentor' && (
                            <div className="mb-8 border-4 border-ink-black p-6 bg-[#00E5FF] text-stark-black brutal-shadow">
                                <h3 className="font-display-md text-2xl uppercase mb-2 flex items-center gap-2"><span className="material-symbols-outlined text-3xl">psychology</span> Mentor Guidance Hub</h3>
                                <p className="font-body-md mb-4 font-bold">Provide technical assistance, resolve SOS tickets, and hold mentoring sessions with assigned squads.</p>
                                <Link to="/mentor-command-center" className="bg-ink-black text-pure-white w-full uppercase py-3 font-label-bold flex items-center justify-center gap-2 brutal-hover">
                                    <span className="material-symbols-outlined text-electric-blue">launch</span> ENTER MENTOR COMMAND CENTER
                                </Link>
                            </div>
                        )}
                        <div>
                            <h2 className="font-headline-md uppercase mb-6 border-l-4 border-ink-black pl-3 flex items-center justify-between">
                                {currentUser.role === 'admin' ? 'Admin Governance Directorate' : 'Mission Status'}
                                {userTeam && <span className="text-xs bg-success text-on-primary px-2 py-1 font-label-bold">ACTIVE ALLIANCE</span>}
                            </h2>

                            {currentUser.role === 'admin' ? (
                                <div className="bg-surface-container-highest border-4 border-stark-black p-6 shadow-[6px_6px_0px_0px_#000000] space-y-6">
                                    <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 border-b-2 border-stark-black pb-4">
                                        <div>
                                            <span className="text-xs font-mono font-bold uppercase bg-electric-blue text-white px-2 py-0.5">
                                                EXECUTIVE OVERSIGHT
                                            </span>
                                            <h3 className="font-display-md text-xl uppercase mt-1">
                                                Hackathon Roster & Governance Center
                                            </h3>
                                        </div>
                                        <span className="text-xs font-mono font-bold bg-[#FFD700] text-black px-2 py-1 border border-black uppercase">
                                            ADMIN ACCESS // ZERO PARTICIPATION OVERHEAD
                                        </span>
                                    </div>

                                    {/* WHO AND HOW MUCH: Telemetry Grid */}
                                    <div>
                                        <h4 className="text-xs font-mono font-bold uppercase tracking-wider text-zinc-600 mb-2">
                                            1. Registrations & Financial Overview (Who & How Much)
                                        </h4>
                                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono">
                                            <div className="bg-pure-white p-3 border-2 border-black">
                                                <span className="text-xs text-zinc-600 uppercase block font-bold">Total Hackers</span>
                                                <strong className="text-xl text-stark-black">{(users || []).filter(u => u.role === 'student').length}</strong>
                                            </div>
                                            <div className="bg-pure-white p-3 border-2 border-black">
                                                <span className="text-xs text-zinc-600 uppercase block font-bold">Active Squads</span>
                                                <strong className="text-xl text-stark-black">{(teams || []).length}</strong>
                                            </div>
                                            <div className="bg-pure-white p-3 border-2 border-black">
                                                <span className="text-xs text-zinc-600 uppercase block font-bold">Revenue Settled</span>
                                                <strong className="text-xl text-emerald-600">
                                                    ₹{(registrations || []).reduce((acc: number, r: any) => (r.paymentStatus === 'verified' || r.status === 'registered') ? acc + (Number(r.feeAmount) || 0) : acc, 0)}
                                                </strong>
                                            </div>
                                            <div className="bg-pure-white p-3 border-2 border-black">
                                                <span className="text-xs text-zinc-600 uppercase block font-bold">Payment Audits</span>
                                                <strong className="text-xl text-amber-600">
                                                    {(registrations || []).filter((r: any) => r.paymentStatus === 'payment_under_review' || r.paymentStatus === 'under_review').length} Pending
                                                </strong>
                                            </div>
                                        </div>
                                    </div>

                                    {/* WHO TO BAN & DISQUALIFY: Enforcement Shortcuts */}
                                    <div>
                                        <h4 className="text-xs font-mono font-bold uppercase tracking-wider text-zinc-600 mb-2">
                                            2. Disciplinary & Governance Directives (Who to Ban & Disqualify)
                                        </h4>
                                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                            <Link
                                                to="/recruitment"
                                                className="p-3 bg-pure-white hover:bg-rose-600 hover:text-white border-2 border-black font-label-bold text-xs uppercase flex items-center justify-between transition-colors shadow-[2px_2px_0px_0px_#000]"
                                            >
                                                <span className="flex items-center gap-1.5">
                                                    <span className="material-symbols-outlined text-sm">gavel</span>
                                                    Disqualify Squads (DIQ)
                                                </span>
                                                <span>→</span>
                                            </Link>
                                            <Link
                                                to="/admin/users"
                                                className="p-3 bg-pure-white hover:bg-stark-black hover:text-white border-2 border-black font-label-bold text-xs uppercase flex items-center justify-between transition-colors shadow-[2px_2px_0px_0px_#000]"
                                            >
                                                <span className="flex items-center gap-1.5">
                                                    <span className="material-symbols-outlined text-sm">block</span>
                                                    Ban Operatives / Users
                                                </span>
                                                <span>→</span>
                                            </Link>
                                            <Link
                                                to="/admin/payments"
                                                className="p-3 bg-pure-white hover:bg-electric-blue hover:text-white border-2 border-black font-label-bold text-xs uppercase flex items-center justify-between transition-colors shadow-[2px_2px_0px_0px_#000]"
                                            >
                                                <span className="flex items-center gap-1.5">
                                                    <span className="material-symbols-outlined text-sm">payments</span>
                                                    Review Payment Proofs
                                                </span>
                                                <span>→</span>
                                            </Link>
                                        </div>
                                    </div>
                                </div>
                            ) : currentUser.role === 'mentor' ? (
                                <div className="bg-surface-container-highest border-4 border-stark-black p-6 shadow-[6px_6px_0px_0px_#000000] space-y-4">
                                    <span className="text-xs font-mono font-bold uppercase bg-electric-blue text-white px-2 py-0.5">
                                        OFFICIAL MENTOR
                                    </span>
                                    <h3 className="font-display-md text-xl uppercase">Mentor Guidance Directorate</h3>
                                    <p className="font-body-md text-zinc-600">You are registered as an official mentor. Oversee your assigned squads and answer technical guidance requests.</p>
                                    <Link to="/mentor-command-center" className="inline-block bg-electric-blue text-white px-4 py-2 font-bold uppercase brutal-border">
                                        Enter Mentor Command Center
                                    </Link>
                                </div>
                            ) : currentUser.role === 'judge' ? (
                                <div className="bg-surface-container-highest border-4 border-stark-black p-6 shadow-[6px_6px_0px_0px_#000000] space-y-4">
                                    <span className="text-xs font-mono font-bold uppercase bg-[#FFD700] text-black px-2 py-0.5">
                                        OFFICIAL JUDGE
                                    </span>
                                    <h3 className="font-display-md text-xl uppercase">Judge Evaluation Directorate</h3>
                                    <p className="font-body-md text-zinc-600">You are registered as an official judge. Review submissions and score according to the event rubric.</p>
                                    <Link to="/judge-command-center" className="inline-block bg-electric-blue text-white px-4 py-2 font-bold uppercase brutal-border">
                                        Enter Judge Command Center
                                    </Link>
                                </div>
                            ) : teamsError ? (
                                <section role="alert" className="bg-amber-100 border-4 border-black p-6 shadow-[6px_6px_0_#000]">
                                    <h3 className="font-label-bold text-xl uppercase mb-2">SQUAD DATA UNAVAILABLE</h3>
                                    <p className="font-mono text-sm mb-4">{teamsError} Your existing squad status is unknown until data loads.</p>
                                    <button
                                        type="button"
                                        disabled={retryingConnection}
                                        onClick={async () => {
                                            setRetryingConnection(true);
                                            try { await refetchData(); } finally { setRetryingConnection(false); }
                                        }}
                                        className="bg-electric-blue text-white px-5 py-3 font-bold uppercase border-2 border-black disabled:opacity-60"
                                    >
                                        {retryingConnection ? "RETRYING…" : "RETRY SQUAD LOAD"}
                                    </button>
                                </section>
                            ) : !isLoaded || (currentUser?.teamId && !userTeam && !teamsError) ? (
                                <div className="bg-surface p-6 border-2 border-stark-black font-mono text-xs uppercase tracking-widest text-zinc-600">
                                    SYNCING SQUAD ALLOCATION...
                                </div>
                            ) : !userTeam ? (
                                <div className="space-y-4">
                                    {Boolean((currentUser as any)?.teamLeaveCooldownUntil && new Date((currentUser as any).teamLeaveCooldownUntil).getTime() > Date.now()) && (
                                        <div className="bg-amber-100 border-4 border-black p-4 text-black brutal-shadow">
                                            <div className="flex items-center gap-2 mb-1">
                                                <span className="material-symbols-outlined text-amber-600">timer</span>
                                                <span className="font-bold text-xs uppercase bg-amber-500 text-black px-2 py-0.5 border border-black">
                                                    12-HOUR SQUAD DEPARTURE COOLDOWN ACTIVE
                                                </span>
                                            </div>
                                            <p className="font-mono text-xs text-zinc-800">
                                                You voluntarily departed your squad. You cannot form or join another squad until {new Date((currentUser as any).teamLeaveCooldownUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. (Operatives kicked by leaders experience zero cooldown).
                                            </p>
                                        </div>
                                    )}
                                    <div className="bg-error text-on-primary p-6 brutal-border">
                                    <span className="material-symbols-outlined text-4xl mb-2">warning</span>
                                    <h3 className="font-label-bold text-xl uppercase mb-2">LONE WOLF DETECTED</h3>
                                    <p className="font-body-md mb-6">You have not joined a squad yet. You cannot access the project workspace or submit to the hackathon without a team.</p>
                                    <a href="/recruitment" className="bg-white text-ink-black py-3 px-6 font-label-bold text-center block brutal-hover hover:-translate-y-1">ACCESS RECRUITMENT MARKETPLACE</a>
                                    </div>
                                </div>
                            ) : (
                                <div className="space-y-6">
                                    <div className="bg-surface p-4 border-2 border-electric-blue">
                                        <p className="font-mono text-xs uppercase font-bold text-zinc-600 mb-1 tracking-wider">Squad Designation</p>
                                        <h3 className="font-headline-sm uppercase text-electric-blue">{userTeam.name}</h3>
                                        <p className="font-body-sm mt-2"><span className="font-bold">{(userTeam.memberIds || userTeam.members || []).length}/4</span> Operatives connected.</p>
                                        {userTeam.leaderId !== currentUser.id && (
                                            <button onClick={handleLeaveTeam} className="mt-4 font-label-bold uppercase text-xs px-4 py-2 border-2 border-ink-black text-ink-black brutal-hover bg-pure-white transition-transform hover:-translate-y-1">ABANDON SQUAD</button>
                                        )}
                                    </div>

                                    <div className="bg-surface-container p-4 border-2 border-ink-black">
                                        <p className="font-mono text-xs uppercase font-bold text-zinc-600 mb-1 tracking-wider">Project Trajectory</p>
                                        {userTeam.problemId ? (
                                            <p className="font-label-bold">{userTeam.problemId} — <span className="text-success uppercase">Locked</span></p>
                                        ) : (
                                            <p className="font-label-bold text-error">PENDING PROBLEM STATEMENT SELECTION</p>
                                        )}
                                    </div>

                                    <div className="bg-surface-container p-4 border-2 border-ink-black flex items-center justify-between">
                                        <div>
                                            <p className="font-mono text-xs uppercase font-bold text-zinc-600 mb-1 tracking-wider">Submission Status</p>
                                            <p className={`font-label-bold uppercase ${userTeam.isSubmitted ? 'text-success' : 'text-error animate-pulse'}`}>
                                                {userTeam.isSubmitted ? 'FINAL PAYLOAD DELIVERED' : 'AWAITING UPLOAD'}
                                            </p>
                                        </div>
                                        {userTeam.isSubmitted && <span className="material-symbols-outlined text-success text-4xl">check_circle</span>}
                                    </div>

                                    <Link to="/workspace" className="mt-8 bg-electric-blue text-pure-white py-4 px-6 font-display-md text-xl text-center flex justify-center items-center gap-2 brutal-hover shadow-black drop-shadow-xl hover:-translate-y-1 w-full border-4 border-ink-black uppercase">
                                        ENTER KANBAN WORKSPACE <span className="material-symbols-outlined font-bold">arrow_forward</span>
                                    </Link>
                                </div>
                            )}
                        </div>

                        {userTeam && userTeam.leaderId === currentUser.id && (
                            <div className="mt-8 border-t-4 border-ink-black pt-8">
                                <h2 className="font-headline-md uppercase mb-4 text-ink-black flex items-center justify-between">
                                    Squad Management
                                </h2>
                                <div className="space-y-4">
                                    <div className="bg-error/20 p-4 border-2 border-error">
                                        <h3 className="font-label-bold uppercase text-error mb-2 border-b-2 border-error pb-1">Extreme Measures</h3>
                                        {isInHackathon ? (
                                            <div className="space-y-2">
                                                <button disabled className="bg-zinc-400 text-zinc-700 font-label-bold px-4 py-3 text-xs w-full uppercase block max-w-sm cursor-not-allowed border-2 border-zinc-600 opacity-80">
                                                    🔒 DISSOLVE SQUAD (LOCKED IN HACKATHON)
                                                </button>
                                                <p className="text-sm font-mono text-error font-bold leading-tight">
                                                    ⚠️ Squad is actively deployed in a hackathon arena. You must withdraw from the hackathon before dissolving the squad.
                                                </p>
                                            </div>
                                        ) : (
                                            <button onClick={() => setShowDissolveModal(true)} className="bg-error text-white font-label-bold px-4 py-3 text-xs brutal-hover w-full uppercase transition-transform hover:-translate-y-1 block max-w-sm cursor-pointer shadow-[3px_3px_0px_0px_#000000]">
                                                DISSOLVE SQUAD ENTIRELY
                                            </button>
                                        )}
                                    </div>

                                    {/* Members roster */}
                                    <div className="bg-surface p-4 border-2 border-ink-black">
                                        <h3 className="font-label-bold uppercase text-stark-black mb-2 border-b-2 border-ink-black pb-1">Operative Roster</h3>
                                        <div className="flex flex-col gap-2">
                                            {(userTeam.memberIds || userTeam.members || []).map((mId: string) => {
                                                const u = users.find(u => u.id === mId);
                                                return (
                                                    <div key={mId} className="flex justify-between items-center bg-white p-2 border border-ink-black">
                                                        <span className="font-label-bold uppercase">{u ? u.name : mId} {userTeam.leaderId === mId && <span className="text-electric-blue text-xs ml-2">(LEADER)</span>}</span>
                                                        {userTeam.leaderId !== mId && (
                                                            <button 
                                                                onClick={() => setKickTarget({ id: mId, name: u ? u.name : mId })} 
                                                                className="bg-error text-white font-label-bold px-3 py-1 text-xs brutal-hover cursor-pointer"
                                                            >
                                                                KICK
                                                            </button>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    </div>

                                    {/* Join requests */}
                                    {teamRequests.length > 0 && (
                                        <div className="bg-[#ffeb3b] p-4 border-2 border-ink-black brutal-shadow">
                                            <h3 className="font-label-bold uppercase text-ink-black mb-2 border-b-2 border-ink-black pb-1">Pending Join Signatures</h3>
                                            <div className="flex flex-col gap-2">
                                                {teamRequests.map(r => {
                                                    const u = users.find(u => u.id === r.userId);
                                                    return (
                                                        <div key={r.id} className="flex justify-between items-center bg-white p-2 border border-ink-black">
                                                            <span className="font-label-bold uppercase">{u ? u.name : r.userId} <span className="text-zinc-600 text-xs ml-2 font-mono font-bold">Wants to join</span></span>
                                                            <div className="flex gap-2">
                                                                <button onClick={() => handleActionRequest(r.id, 'accept')} className="bg-success text-white font-label-bold px-3 py-1 text-xs brutal-hover">ACCEPT</button>
                                                                <button onClick={() => handleActionRequest(r.id, 'reject')} className="bg-ink-black text-white font-label-bold px-3 py-1 text-xs brutal-hover">REJECT</button>
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}

                        {userTeam && (
                            <div className="mt-8">
                                <a href="/workspace" className="w-full bg-ink-black text-on-primary py-4 font-label-bold uppercase text-lg brutal-hover flex items-center justify-center gap-2 border-2 text-center brutal-active">
                                    <span className="material-symbols-outlined text-electric-blue">rocket_launch</span> Enter Workspace
                                </a>
                            </div>
                        )}
                    </div>

                    {/* Quick Stats & Notifications */}
                    <div className="col-span-1 md:col-span-4 flex flex-col gap-8 h-full">

                        {/* Global Rank or Role HUD */}
                        {currentUser.role === 'admin' ? (
                            <div className="bg-white brutal-border brutal-shadow p-6 flex flex-col items-center justify-center text-center">
                                <p className="font-mono text-xs uppercase font-bold text-zinc-600 mb-2 tracking-wider">ADMIN CONTROL TERMINAL</p>
                                <span className="material-symbols-outlined text-4xl text-electric-blue mb-2">admin_panel_settings</span>
                                <Link to="/admin" className="w-full bg-[#00E5FF] text-black font-label-bold py-2 px-3 border-2 border-black hover:-translate-y-0.5 uppercase text-xs">
                                    LAUNCH FULL ADMIN CONSOLE &rarr;
                                </Link>
                            </div>
                        ) : currentUser.role === 'mentor' ? (
                            <div className="bg-white brutal-border brutal-shadow p-6 flex flex-col items-center justify-center text-center">
                                <p className="font-mono text-xs uppercase font-bold text-zinc-600 mb-2 tracking-wider">MENTOR DESK</p>
                                <span className="material-symbols-outlined text-4xl text-[#00E5FF] mb-2">psychology</span>
                                <Link to="/mentor-command-center" className="w-full bg-electric-blue text-white font-label-bold py-2 px-3 border-2 border-black hover:-translate-y-0.5 uppercase text-xs">
                                    OPEN MENTOR COMMAND &rarr;
                                </Link>
                            </div>
                        ) : currentUser.role === 'judge' ? (
                            <div className="bg-white brutal-border brutal-shadow p-6 flex flex-col items-center justify-center text-center">
                                <p className="font-mono text-xs uppercase font-bold text-zinc-600 mb-2 tracking-wider">JUDGE DESK</p>
                                <span className="material-symbols-outlined text-4xl text-[#FFD700] mb-2">policy</span>
                                <Link to="/judge-command-center" className="w-full bg-[#FFD700] text-black font-label-bold py-2 px-3 border-2 border-black hover:-translate-y-0.5 uppercase text-xs">
                                    OPEN JUDGE COMMAND &rarr;
                                </Link>
                            </div>
                        ) : (
                            <div className="bg-white brutal-border brutal-shadow p-6 flex flex-col items-center justify-center text-center">
                                <p className="font-mono text-xs uppercase font-bold text-zinc-600 mb-4 tracking-wider">GLOBAL RANKING (LIVE)</p>
                                {userTeam ? (
                                    <>
                                        <div className="w-24 h-24 rounded-full border-4 border-ink-black bg-electric-blue text-on-primary flex items-center justify-center font-display-lg text-4xl mb-4 brutal-shadow animate-ping-slow">
                                            #{myRank > 0 ? myRank : '?'}
                                        </div>
                                        <a href="/leaderboard" className="font-label-bold text-electric-blue hover:underline">VIEW LEADERBOARD &rarr;</a>
                                    </>
                                ) : (
                                    <div className="text-zinc-500 font-label-bold mb-4 font-mono text-xl">N/A</div>
                                )}
                            </div>
                        )}

                        {/* Secure Comm Links */}
                        <div className="bg-surface-container-highest brutal-border brutal-shadow p-6 flex-grow">
                            <h2 className="font-label-bold uppercase mb-4 text-ink-black">Secure Comm Links</h2>
                            <ul className="space-y-3 font-label-bold uppercase">
                                <li><a href="/profile" className="flex items-center gap-2 p-3 bg-white border-2 border-ink-black hover:bg-electric-blue hover:text-white transition-colors brutal-hover"><span className="material-symbols-outlined text-sm">person</span> Personal Profile</a></li>
                                <li><a href="/certificates" className="flex items-center gap-2 p-3 bg-white border-2 border-ink-black hover:bg-electric-blue hover:text-white transition-colors brutal-hover"><span className="material-symbols-outlined text-sm">workspace_premium</span> Certificates</a></li>
                                <li><a href="/ai-assistant" className="flex items-center gap-2 p-3 bg-white border-2 border-ink-black hover:bg-electric-blue hover:text-white transition-colors brutal-hover"><span className="material-symbols-outlined text-sm">smart_toy</span> Oracle Support</a></li>
                                <li>
                                    <button
                                        onClick={handleLogout}
                                        className="w-full flex items-center gap-2 p-3 bg-error text-white border-2 border-ink-black hover:bg-stark-black transition-colors brutal-hover cursor-pointer uppercase font-label-bold"
                                    >
                                        <span className="material-symbols-outlined text-sm">logout</span> Terminate Session (Logout)
                                    </button>
                                </li>
                            </ul>
                        </div>
                    </div>
                </section>

            </main>

            {/* Hazardous Dissolve Squad Confirmation Modal */}
            {showDissolveModal && (
                <div 
                    onClick={(e) => { if (e.target === e.currentTarget && !dissolving) setShowDissolveModal(false); }}
                    className="fixed inset-0 bg-stark-black/85 z-[100] flex items-center justify-center p-4 backdrop-blur-xs font-mono"
                >
                    <div className="bg-pure-white brutal-border border-4 border-error shadow-[12px_12px_0px_0px_#FF0033] w-full max-w-lg p-6 sm:p-8 flex flex-col gap-5 relative">
                        {/* Hazard Banner */}
                        <div className="bg-error text-white p-3 brutal-border flex items-center gap-3">
                            <span className="material-symbols-outlined text-2xl animate-pulse">warning</span>
                            <div>
                                <h3 className="font-headline-md text-base sm:text-lg uppercase font-black tracking-tight">CRITICAL HAZARD: IRREVOCABLE DISSOLUTION</h3>
                                <p className="text-xs font-bold uppercase tracking-wider opacity-90">Squad Destruct Protocol</p>
                            </div>
                        </div>

                        <div className="space-y-3 text-xs leading-relaxed text-stark-black">
                            <p className="font-bold text-sm">
                                You are about to completely and permanently dissolve squad:
                            </p>
                            <div className="bg-zinc-100 border-2 border-stark-black p-3 font-black text-sm uppercase text-error tracking-wider flex items-center justify-between">
                                <span>{userTeam?.name || 'ACTIVE SQUAD'}</span>
                                <span className="bg-stark-black text-white text-xs px-2 py-0.5">ID: {userTeam?.id}</span>
                            </div>
                            <div className="bg-rose-50 border-2 border-error p-3.5 space-y-1.5 text-rose-900 font-bold text-sm">
                                <div className="flex items-start gap-1.5">
                                    <span className="text-error font-black">✕</span>
                                    <span>All {(userTeam?.memberIds || []).length || 1} operatives will be immediately ejected into free agent standing.</span>
                                </div>
                                <div className="flex items-start gap-1.5">
                                    <span className="text-error font-black">✕</span>
                                    <span>All task assignments, Kanban boards, and squad comms will be permanently erased.</span>
                                </div>
                                <div className="flex items-start gap-1.5">
                                    <span className="text-error font-black">✕</span>
                                    <span>Any hackathon tournament clearance tied exclusively to this squad code will evaporate.</span>
                                </div>
                            </div>
                        </div>

                        <div className="flex flex-col sm:flex-row justify-end gap-3 pt-3 border-t-2 border-stark-black">
                            <button
                                type="button"
                                onClick={() => setShowDissolveModal(false)}
                                disabled={dissolving}
                                className="px-5 py-3 border-2 border-stark-black font-label-bold uppercase bg-surface-bright hover:bg-zinc-200 text-xs cursor-pointer transition-all shadow-[2px_2px_0px_0px_#000000]"
                            >
                                ABORT / KEEP SQUAD
                            </button>
                            <button
                                type="button"
                                onClick={handleDissolveTeam}
                                disabled={dissolving}
                                className="px-6 py-3 border-2 border-stark-black font-label-bold uppercase bg-error text-white hover:bg-black text-xs cursor-pointer transition-all shadow-[4px_4px_0px_0px_#000000] flex items-center justify-center gap-2"
                            >
                                {dissolving ? (
                                    <>
                                        <span className="material-symbols-outlined text-sm animate-spin">sync</span>
                                        DISSOLVING...
                                    </>
                                ) : (
                                    <>
                                        <span className="material-symbols-outlined text-sm">delete_forever</span>
                                        CONFIRM DISSOLUTION
                                    </>
                                )}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Neo-Brutalist Expulsion / Kick Operative Confirmation Modal */}
            {kickTarget && (
                <div 
                    onClick={(e) => { if (e.target === e.currentTarget && !kicking) setKickTarget(null); }}
                    className="fixed inset-0 bg-stark-black/85 z-[100] flex items-center justify-center p-4 backdrop-blur-sm font-mono modal-backdrop-animate"
                >
                    <div className="bg-pure-white brutal-border border-4 border-error shadow-[10px_10px_0px_0px_#FF0033] w-full max-w-md p-6 sm:p-8 flex flex-col gap-5 relative modal-content-animate">
                        {/* Header Banner */}
                        <div className="bg-error text-white p-3 brutal-border flex items-center justify-between">
                            <div className="flex items-center gap-3">
                                <span className="material-symbols-outlined text-2xl animate-pulse">person_remove</span>
                                <div>
                                    <h3 className="font-headline-md text-base uppercase font-black tracking-tight">EXPULSION PROTOCOL // SQUAD PURGE</h3>
                                    <p className="text-xs font-bold uppercase tracking-wider opacity-90">Squad Member Removal</p>
                                </div>
                            </div>
                            <button
                                type="button"
                                disabled={kicking}
                                onClick={() => setKickTarget(null)}
                                className="p-1 hover:bg-black hover:text-white border border-white transition-colors cursor-pointer"
                                title="Close (Esc)"
                            >
                                <span className="material-symbols-outlined text-lg">close</span>
                            </button>
                        </div>

                        <div className="space-y-3 text-xs leading-relaxed text-stark-black">
                            <p className="font-bold text-sm">
                                Are you sure you want to kick this operative from your squad?
                            </p>
                            <div className="bg-zinc-100 border-2 border-stark-black p-3 font-black text-sm uppercase text-error tracking-wider flex items-center justify-between">
                                <span>{kickTarget.name}</span>
                                <span className="bg-stark-black text-white text-xs px-2 py-0.5">ID: {kickTarget.id}</span>
                            </div>
                            <div className="bg-rose-50 border-2 border-error p-3 space-y-1 text-rose-900 font-bold text-sm">
                                <p>• The operative will lose instant access to the squad workspace and deliverables.</p>
                                <p>• An official expulsion notification will be dispatched to their notification matrix.</p>
                            </div>
                        </div>

                        <div className="flex flex-col sm:flex-row justify-end gap-3 pt-3 border-t-2 border-stark-black">
                            <button
                                type="button"
                                onClick={() => setKickTarget(null)}
                                disabled={kicking}
                                className="px-5 py-2.5 border-2 border-stark-black font-label-bold uppercase bg-surface-bright hover:bg-zinc-200 text-xs cursor-pointer transition-all shadow-[2px_2px_0px_0px_#000000]"
                            >
                                CANCEL
                            </button>
                            <button
                                type="button"
                                onClick={() => handleKickUser(kickTarget.id)}
                                disabled={kicking}
                                className="px-6 py-2.5 border-2 border-stark-black font-label-bold uppercase bg-error text-white hover:bg-black text-xs cursor-pointer transition-all shadow-[4px_4px_0px_0px_#000000] flex items-center justify-center gap-2"
                            >
                                {kicking ? (
                                    <>
                                        <span className="material-symbols-outlined text-sm animate-spin">sync</span>
                                        PURGING...
                                    </>
                                ) : (
                                    <>
                                        <span className="material-symbols-outlined text-sm">person_remove</span>
                                        CONFIRM EXPULSION
                                    </>
                                )}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
