import React, { createContext, useContext, useState, useEffect } from "react";
import axios from 'axios';
import { io } from 'socket.io-client';

const API_URL = (import.meta.env.VITE_API_URL ? (import.meta.env.VITE_API_URL.endsWith('/api') ? import.meta.env.VITE_API_URL : import.meta.env.VITE_API_URL + '/api') : 'https://codesrijan-api-6tfr.onrender.com/api');
export const socket = io(API_URL.replace('/api', ''), { autoConnect: false, auth: (cb) => cb({ token: typeof localStorage === 'undefined' ? null : localStorage.getItem('codesrijan_auth_token') }) });

// Global API Interceptor for JWT Tokens
axios.defaults.timeout = 15000; // 15s max timeout to prevent hanging connections
axios.interceptors.request.use((config) => {
    const token = typeof localStorage !== 'undefined' ? localStorage.getItem("codesrijan_auth_token") : null;
    if (token) {
        config.headers = config.headers || {};
        config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
}, (error) => Promise.reject(error));

const withTransientGetRetry = async <T,>(request: () => Promise<T>, retries = 2): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
        try {
            return await request();
        } catch (error: any) {
            const status = error?.response?.status;
            const retryable = !axios.isCancel(error)
                && error?.code !== "ERR_CANCELED"
                && (axios.isAxiosError(error)
                    ? (!error.response || status === 429 || status >= 500)
                    : false);
            if (!retryable || attempt >= retries) throw error;
            await new Promise((resolve) => setTimeout(resolve, 400 * (2 ** attempt)));
        }
    }
};

// React StrictMode replays mount effects in development and during hydration.
// Share an in-flight session check so one replay cannot duplicate auth traffic.
const sessionBootstrapRequests = new Map<string, Promise<any>>();
const getSessionGeneration = () => typeof window !== "undefined"
    ? Number((window as any).__codesrijanSessionGeneration || 0)
    : 0;
const getSessionBootstrapRegistry = () => typeof window !== "undefined"
    ? (((window as any).__codesrijanSessionBootstrapRequests ??= sessionBootstrapRequests) as Map<string, Promise<any>>)
    : sessionBootstrapRequests;
const advanceSessionGeneration = () => {
    if (typeof window !== "undefined") (window as any).__codesrijanSessionGeneration = getSessionGeneration() + 1;
    getSessionBootstrapRegistry().clear();
};
const getSessionBootstrap = (token: string) => {
    // Keep a browser-wide registry as well: hydration can briefly load the
    // provider from separate client chunks, which would otherwise duplicate
    // the same bootstrap despite each module having its own Map.
    const registry = getSessionBootstrapRegistry();
    const requestKey = `${getSessionGeneration()}:${token}`;
    const existing = registry.get(requestKey);
    if (existing) return existing;

    const request = withTransientGetRetry(() => axios.get(`${API_URL}/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
        timeout: 8000
    }));
    registry.set(requestKey, request);
    // Keep the settled result for this token. StrictMode and hydration can
    // replay the mount effect after the request settles; clearing immediately
    // would turn that replay into another auth request (and race token cleanup).
    if (registry.size > 8) {
        const oldestToken = registry.keys().next().value;
        if (oldestToken && oldestToken !== requestKey) registry.delete(oldestToken);
    }
    return request;
};

const USER_CACHE_KEY = "codesrijan_user";
export const getCachedUser = (): User | null => {
    try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(USER_CACHE_KEY) : null;
        if (!raw) return null;
        return JSON.parse(raw);
    } catch {
        return null;
    }
};
export const setCachedUser = (user: User | null) => {
    try {
        if (typeof localStorage === 'undefined') return;
        if (user) {
            localStorage.setItem(USER_CACHE_KEY, JSON.stringify(user));
        } else {
            localStorage.removeItem(USER_CACHE_KEY);
        }
    } catch {}
};

const CACHE_KEY = "codesrijan_platform_cache_v2";

export const getCachedState = (): any => {
    try {
        if (typeof localStorage === 'undefined') return {};
        const raw = localStorage.getItem(CACHE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        if (Date.now() - (parsed._cachedAt || 0) < 1000 * 60 * 30) { // 30 min cache
            return parsed;
        }
    } catch {
        // Ignore cache read errors
    }
    return {};
};

export const persistCache = (data: any) => {
    try {
        if (typeof localStorage === 'undefined') return;
        const raw = localStorage.getItem(CACHE_KEY);
        const previous = raw ? JSON.parse(raw) : {};
        const toSave = { ...previous };
        for (const key of ['users', 'teams', 'problems', 'hackathons']) {
            if (Object.prototype.hasOwnProperty.call(data, key)) toSave[key] = data[key];
        }
        toSave._cachedAt = Date.now();
        localStorage.setItem(CACHE_KEY, JSON.stringify(toSave));
    } catch {
        // Ignore storage quotas
    }
};

export type Role = "student" | "admin" | "judge" | "mentor";

export interface User {
    id: string;
    name: string;
    email: string;
    password?: string; // Optional field for transport primarily
    role: Role;
    teamId?: string;
    college?: string;
    branch?: string;
    year?: string;
    handle?: string;
    profileImage?: string;
    phone?: string;
    mobile?: string;
    github?: string;
    linkedin?: string;
    portfolio?: string;
    bio?: string;
    skills?: string[];
    techStack?: string[];
    assignedHackathons?: string[];
    assignedCategories?: string[];
    assignedTeams?: string[];
    accountStatus?: string;
    emailVerified?: boolean;
    _id?: string;
}

interface EmailVerificationResult {
    message: string;
    token: string;
    user: User;
}

export interface Team {
    id: string;
    name: string;
    leaderId: string;
    hackathonId?: string;
    problemId?: string;
    problemStatementId?: string;
    repositoryUrl?: string;
    demoUrl?: string;
    githubLink?: string;
    figmaLink?: string;
    demoLink?: string;
    isSubmitted?: boolean;
    members?: string[]; // Legacy compatibility 
    memberIds: string[]; // Native MongoDB property
    description?: string;
    status?: 'forming' | 'active' | 'verified' | 'submitted' | 'disqualified' | 'completed';
    maxMembers?: number;
    points?: number;
    bonusPoints?: number;
    penaltyPoints?: number;
    adminNote?: string;
    conversationId?: string;
    isTest?: boolean;
    isLocked?: boolean;
}

export function resolveUserTeam(teams: Team[] | undefined | null, currentUser: User | undefined | null): Team | undefined {
    if (!currentUser || !Array.isArray(teams)) return undefined;
    const uid = currentUser.id || currentUser._id;
    return teams.find(t => 
        Boolean(t) && (
            (currentUser.teamId && t.id === currentUser.teamId) || 
            (uid && t.leaderId === uid) || 
            (currentUser.teamId && (t as any)._id === currentUser.teamId) ||
            (Array.isArray(t.memberIds) && Boolean(uid) && t.memberIds.includes(uid!)) ||
            (Array.isArray(t.members) && Boolean(uid) && t.members.includes(uid!))
        )
    );
}

export interface Problem {
    id: string;
    title: string;
    slug?: string;
    category?: string;
    difficulty?: string;
    sponsor?: string;
    description: string;
    fullDescription?: string;
    domain?: string;
    hackathonId?: string;
    requirements?: string[];
    constraints?: string[];
    resources?: string[];
    prizePool?: number;
    pdfUrl?: string;
    isPublished?: boolean;
    isLocked?: boolean;
}

export interface Hackathon {
    id: string;
    name: string;
    title?: string;
    slug?: string;
    description: string;
    theme?: string;
    banner?: string;
    logo?: string;
    venue?: string;
    mode?: string;
    startDate: string;
    endDate: string;
    registrationStart?: string;
    registrationEnd?: string;
    submissionDeadline: string;
    evaluationDeadline?: string;
    resultDate?: string;
    status: string;
    entryType?: 'free' | 'paid';
    fee?: number;
    feeBasis?: string;
    currency?: string;
    upiId?: string;
    payeeName?: string;
    qrImageUrl?: string;
    paymentInstructions?: string;
    capacity?: number;
    teamSizeMin?: number;
    teamSizeMax?: number;
    problemRevealMode?: string;
    problemStatementsRevealed?: boolean;
    tagline?: string;
    isTest?: boolean;
    certificateTemplateUrl?: string;
}

export interface ChatMessage {
    id: string;
    teamId: string;
    authorId: string;
    authorName: string;
    content: string;
    timestamp: number;
}

interface StoreState {
    currentUser: User | null;
    users: User[];
    teams: Team[];
    problems: Problem[];
    hackathons: Hackathon[];
    chatMessages: ChatMessage[];
    registrations: any[];
    tasks: any[];
    evaluations: any[];
    isLoaded: boolean;
    authError: string | null;
    teamsError: string | null;
}

interface StoreContextType extends StoreState {
    login: (email: string, password?: string) => Promise<any>;
    register: (user: User) => Promise<any>;
    verifyEmail: (userId: string, code: string) => Promise<EmailVerificationResult>;
    logout: () => void;
    createTeam: (name: string, leaderId: string, hackathonId: string, problemStatementId: string) => void;
    joinTeam: (teamCode: string) => Promise<void>;
    assignProblem: (teamId: string, problemId: string) => void;
    submitProject: (teamId: string, repositoryUrl: string, demoUrl: string) => void;
    addChatMessage: (msg: Omit<ChatMessage, "id" | "timestamp">) => void;
    refetchData: (knownUser?: User) => Promise<void>;
}

const AppStoreContext = createContext<StoreContextType | null>(null);

export function AppStoreProvider({ children }: { children: React.ReactNode }) {
    const [state, setState] = useState<StoreState>(() => {
        return {
            currentUser: null,
            users: [],
            teams: [],
            problems: [],
            hackathons: [],
            chatMessages: [],
            registrations: [],
            tasks: [],
            evaluations: [],
            isLoaded: false,
            authError: null,
            teamsError: null,
        };
    });

    useEffect(() => {
        const cachedUser = typeof window !== 'undefined' ? getCachedUser() : null;
        const rawToken = typeof localStorage !== 'undefined' ? localStorage.getItem("codesrijan_auth_token") : null;
        const storedToken = (rawToken && rawToken.trim() && rawToken !== 'null' && rawToken !== 'undefined') ? rawToken.trim() : null;
        const lightweightRole = cachedUser?.role === "judge" || cachedUser?.role === "mentor";
        const shouldReadCachedPlatform = typeof window !== 'undefined' && !lightweightRole && (!storedToken || Boolean(cachedUser));
        const cachedPlatform = shouldReadCachedPlatform ? getCachedState() : {};

        setState(prev => ({
            ...prev,
            currentUser: storedToken ? cachedUser : null,
            users: storedToken && !lightweightRole && Array.isArray(cachedPlatform.users) ? cachedPlatform.users : [],
            teams: storedToken && Array.isArray(cachedPlatform.teams) ? cachedPlatform.teams : [],
            problems: Array.isArray(cachedPlatform.problems) ? cachedPlatform.problems : prev.problems,
            hackathons: Array.isArray(cachedPlatform.hackathons) ? cachedPlatform.hackathons : prev.hackathons,
            isLoaded: storedToken ? !!cachedUser : true
        }));

    }, []);

    useEffect(() => {
        if (state.currentUser?.id) socket.connect();
        else socket.disconnect();
        return () => { socket.disconnect(); };
    }, [state.currentUser?.id]);

    useEffect(() => {
        if (state.currentUser?.teamId) {
            socket.emit('join_team', state.currentUser.teamId);
        }

        const handleReceive = (msg: ChatMessage) => {
            setState(prev => {
                const isDuplicate = prev.chatMessages.some((m: ChatMessage) => m.id === msg.id);
                if (isDuplicate) return prev;
                return { ...prev, chatMessages: [...prev.chatMessages, msg] };
            });
        };

        socket.on('receive_message', handleReceive);

        const handleFriendUpdate = () => {
            void refetchData();
        };
        socket.on('user:friends_updated', handleFriendUpdate);
        socket.on('friend:update', handleFriendUpdate);
        socket.on('team:invite_received', handleFriendUpdate);
        socket.on('team:kicked', handleFriendUpdate);

        return () => {
            socket.off('receive_message', handleReceive);
            socket.off('user:friends_updated', handleFriendUpdate);
            socket.off('friend:update', handleFriendUpdate);
            socket.off('team:invite_received', handleFriendUpdate);
            socket.off('team:kicked', handleFriendUpdate);
        };
    }, [state.currentUser?.teamId]);

    const refetchData = async (knownUser?: User) => {
        const requestGeneration = getSessionGeneration();
        let requestToken: string | null = null;
        try {
            const rawToken = typeof localStorage !== 'undefined' ? localStorage.getItem("codesrijan_auth_token") : null;
            const token = (rawToken && rawToken.trim() && rawToken !== 'null' && rawToken !== 'undefined') ? rawToken.trim() : null;
            requestToken = token;
            const isRequestCurrent = () => getSessionGeneration() === requestGeneration
                && (typeof localStorage === 'undefined'
                    ? token === null
                    : (localStorage.getItem("codesrijan_auth_token")?.trim() || null) === token);
            const authHeader = token ? { headers: { Authorization: `Bearer ${token}` }, timeout: 6000 } : { timeout: 6000 };

            // A guard retry with no cached identity must resolve the session
            // before loading any dashboard collections. This avoids delaying
            // role recovery on unrelated endpoints and prevents a Judge or
            // Mentor retry from requesting the global user directory.
            if (token && !knownUser && !state.currentUser) {
                try {
                    const meRes = await withTransientGetRetry(() => axios.get(`${API_URL}/auth/me`, authHeader));
                    if (!isRequestCurrent()) return;
                    const recoveredUser = meRes.data?.user as User | undefined;
                    if (!recoveredUser) throw new Error("Session response did not include a user.");

                    setCachedUser(recoveredUser);
                    setState(prev => isRequestCurrent()
                        ? { ...prev, currentUser: recoveredUser, isLoaded: true, authError: null, teamsError: null }
                        : prev);
                    void refetchData(recoveredUser);
                    return;
                } catch (error: any) {
                    if (!isRequestCurrent()) return;
                    if (error?.response?.status === 401 || error?.response?.status === 403) {
                        localStorage.removeItem("codesrijan_auth_token");
                        advanceSessionGeneration();
                        const nextGeneration = getSessionGeneration();
                        setCachedUser(null);
                        setState(prev => getSessionGeneration() === nextGeneration && !localStorage.getItem("codesrijan_auth_token")
                            ? { ...prev, currentUser: null, isLoaded: true, authError: null, teamsError: null }
                            : prev);
                        return;
                    }
                    setState(prev => isRequestCurrent()
                        ? { ...prev, currentUser: null, isLoaded: true, authError: "We couldn't verify your session because the service is temporarily unavailable. Retry the connection." }
                        : prev);
                    return;
                }
            }

            // Fire main core endpoints in parallel for maximum performance with auth token
            const roleForSync = knownUser?.role ?? state.currentUser?.role;
            const loadUsers = Boolean(token && roleForSync !== "judge" && roleForSync !== "mentor");
            const [meRes, usersRes, teamsRes, problemsRes, hackathonsRes] = await Promise.allSettled([
                knownUser ? Promise.resolve({ data: { user: knownUser } }) : token ? withTransientGetRetry(() => axios.get(`${API_URL}/auth/me`, authHeader)) : Promise.reject(new Error("No token")),
                loadUsers ? withTransientGetRetry(() => axios.get(`${API_URL}/users`, authHeader)) : Promise.resolve({ data: [] }),
                token ? withTransientGetRetry(() => axios.get(`${API_URL}/teams`, authHeader)) : Promise.reject(new Error("No token")),
                withTransientGetRetry(() => axios.get(`${API_URL}/problems`, authHeader)),
                withTransientGetRetry(() => axios.get(`${API_URL}/hackathons`, authHeader))
            ]);

            let nextUser = null;
            let sessionIsValid = Boolean(token);
            if (meRes.status === 'fulfilled' && meRes.value.data?.user) {
                nextUser = meRes.value.data.user;
            } else if (meRes.status === 'rejected' && token) {
                const err = meRes.reason;
                if (err?.response?.status === 401 || err?.response?.status === 403) {
                    sessionIsValid = false;
                }
            }
            const authError = token && meRes.status === 'rejected'
                && meRes.reason?.response?.status !== 401
                && meRes.reason?.response?.status !== 403
                ? "We couldn't verify your session because the service is temporarily unavailable. Retry the connection." : null;

            const usersData = usersRes.status === 'fulfilled' && Array.isArray(usersRes.value.data) ? usersRes.value.data : undefined;
            const teamsData = teamsRes.status === 'fulfilled' && Array.isArray(teamsRes.value.data) ? teamsRes.value.data : undefined;
            const problemsData = problemsRes.status === 'fulfilled' && Array.isArray(problemsRes.value.data) ? problemsRes.value.data : undefined;
            const hackathonsData = hackathonsRes.status === 'fulfilled' && Array.isArray(hackathonsRes.value.data) ? hackathonsRes.value.data : undefined;

            // Secondary role-specific parallel fetches
            const secondaryPromises: Promise<any>[] = [];
            const resolvedTeamForTasks = resolveUserTeam(teamsData, nextUser);
            const taskTeamId = nextUser?.teamId || resolvedTeamForTasks?.id;

            // Team tasks
            if (taskTeamId && token) {
                secondaryPromises.push(
                    axios.get(`${API_URL}/teams/${taskTeamId}/tasks`, authHeader).catch(() => ({ data: [] }))
                );
            } else {
                secondaryPromises.push(Promise.resolve({ data: [] }));
            }

            // Student registrations
            if (token && nextUser?.role === 'student') {
                secondaryPromises.push(
                    axios.get(`${API_URL}/student/registrations`, authHeader).catch(() => ({ data: [] }))
                );
            } else {
                secondaryPromises.push(Promise.resolve({ data: [] }));
            }

            // Admin evaluations
            if (token && nextUser?.role === 'admin') {
                secondaryPromises.push(
                    axios.get(`${API_URL}/evaluations`, authHeader).catch(() => ({ data: [] }))
                );
            } else {
                secondaryPromises.push(Promise.resolve({ data: [] }));
            }

            const [tasksRes, regRes, evalRes] = await Promise.all(secondaryPromises);

            // A newer login/logout may have happened while any of the core or
            // role-specific requests were pending. Never let an older sync
            // repopulate cache or replace the newer account's state.
            if (!isRequestCurrent()) return;

            if (meRes.status === 'fulfilled' && nextUser) {
                setCachedUser(nextUser);
            } else if (token && !sessionIsValid) {
                localStorage.removeItem("codesrijan_auth_token");
                setCachedUser(null);
            }

            const tokenNow = typeof localStorage !== 'undefined'
                ? localStorage.getItem("codesrijan_auth_token")?.trim()
                : null;
            const aSessionStartedAfterPublicRefresh = !token && Boolean(tokenNow && tokenNow !== "null" && tokenNow !== "undefined");

            if ((nextUser?.role ?? roleForSync) !== "judge" && (nextUser?.role ?? roleForSync) !== "mentor") {
                persistCache({
                    ...(sessionIsValid ? {} : { users: [], teams: [] }),
                    ...(sessionIsValid && usersData !== undefined ? { users: usersData } : {}),
                    ...(sessionIsValid && teamsData !== undefined ? { teams: teamsData } : {}),
                    ...(problemsData !== undefined ? { problems: problemsData } : {}),
                    ...(hackathonsData !== undefined ? { hackathons: hackathonsData } : {})
                });
            }

            setState(prev => {
                // React may defer this updater until after a session change.
                if (getSessionGeneration() !== requestGeneration
                    || (typeof localStorage !== 'undefined'
                        && (localStorage.getItem("codesrijan_auth_token")?.trim() || null) !== (sessionIsValid ? token : null))) {
                    return prev;
                }
                // A public sync may have started before browser storage became
                // available during hydration. It must not mark an in-flight
                // authenticated bootstrap as complete or replace its errors.
                if (aSessionStartedAfterPublicRefresh) {
                    return {
                        ...prev,
                        problems: problemsData ?? prev.problems,
                        hackathons: hackathonsData ?? prev.hackathons,
                    };
                }
                const finalTeams = sessionIsValid ? (teamsData ?? prev.teams) : [];
                let syncUser = nextUser ? nextUser : (sessionIsValid ? prev.currentUser : null);
                if (syncUser) {
                    const resolvedTeam = resolveUserTeam(finalTeams, syncUser);
                    if (resolvedTeam && (!syncUser.teamId || syncUser.teamId !== resolvedTeam.id)) {
                        syncUser = { ...syncUser, teamId: resolvedTeam.id };
                        setCachedUser(syncUser);
                    }
                }

                return {
                    ...prev,
                    users: sessionIsValid ? (usersData ?? prev.users) : [],
                    teams: finalTeams,
                    problems: problemsData ?? prev.problems,
                    hackathons: hackathonsData ?? prev.hackathons,
                    registrations: sessionIsValid ? (regRes.data || prev.registrations) : [],
                    tasks: sessionIsValid ? (tasksRes.data || prev.tasks) : [],
                    evaluations: sessionIsValid ? (evalRes.data || prev.evaluations) : [],
                    currentUser: syncUser,
                    isLoaded: true,
                    // A tokenless background/public refresh must not erase a
                    // session error set by the bootstrap request that failed.
                    authError: token ? authError : prev.authError,
                    teamsError: token && teamsRes.status === 'rejected'
                        ? "Squad data is temporarily unavailable. Retry before changing squad details."
                        : null,
                };
            });
        } catch (e) {
            const currentToken = typeof localStorage !== 'undefined'
                ? (localStorage.getItem("codesrijan_auth_token")?.trim() || null)
                : null;
            if (getSessionGeneration() !== requestGeneration || currentToken !== requestToken) return;
            console.warn("Failed to complete background sync from Node API", e);
            setState(prev => ({
                ...prev,
                isLoaded: true,
                authError: prev.currentUser ? prev.authError : "We couldn't verify your session because the service is temporarily unavailable. Retry the connection.",
            }));
        }
    };

    // Initialize state mapping
    useEffect(() => {
        const rawToken = typeof localStorage !== 'undefined' ? localStorage.getItem("codesrijan_auth_token") : null;
        const storedToken = (rawToken && rawToken.trim() && rawToken !== 'null' && rawToken !== 'undefined') ? rawToken.trim() : null;

        if (storedToken) {
            const loadWithToken = async () => {
                const requestGeneration = getSessionGeneration();
                const isBootstrapRequestCurrent = () => getSessionGeneration() === requestGeneration
                    && localStorage.getItem("codesrijan_auth_token")?.trim() === storedToken;
                try {
                    const meRes = await getSessionBootstrap(storedToken);

                    // Ignore a late response after logout or account switch.
                    if (!isBootstrapRequestCurrent()) return;

                    const user = meRes.data.user;
                    setCachedUser(user);
                    // Set user & mark loaded immediately for instant UI render
                    setState(prev => isBootstrapRequestCurrent()
                        ? ({ ...prev, currentUser: user, isLoaded: true, authError: null, teamsError: null })
                        : prev);
                    
                    // Fetch auxiliary collections asynchronously in background
                    void refetchData(user);
                } catch (e: any) {
                    // A stale request must never clear or overwrite a newer session.
                    if (!isBootstrapRequestCurrent()) return;
                    if (e.response?.status === 401 || e.response?.status === 403) {
                        // Stale or expired token - purge quietly without alarming console error
                        localStorage.removeItem("codesrijan_auth_token");
                        advanceSessionGeneration();
                        setCachedUser(null);
                        setState(prev => getSessionGeneration() === requestGeneration + 1
                            && !localStorage.getItem("codesrijan_auth_token")
                            ? ({ ...prev, currentUser: null, isLoaded: true, authError: null, teamsError: null })
                            : prev);
                    } else {
                        console.warn("Network error verifying session, server might be spinning up. Keeping token intact.");
                        // CRITICAL: Always mark loaded so UI unblocks and never freezes indefinitely
                        setState(prev => isBootstrapRequestCurrent() ? ({
                            ...prev,
                            isLoaded: true,
                            authError: "We couldn't verify your session because the service is temporarily unavailable. Retry the connection.",
                        }) : prev);
                    }
                }
            };
            void loadWithToken();
        } else {
            // Fresh unauthenticated visitor - clear any malformed token and load public state
            localStorage.removeItem("codesrijan_auth_token");
            setCachedUser(null);
            setState(prev => ({ ...prev, currentUser: null, isLoaded: true, authError: null, teamsError: null }));
            void refetchData();
        }
    }, []);

    // Realtime Chat synchronization
    useEffect(() => {
        const handleReceiveMsg = (data: any) => {
            setState(prev => {
                // Prevent duplicate insertions
                if (prev.chatMessages.find(m => m.id === data.id)) return prev;
                return { ...prev, chatMessages: [...prev.chatMessages, data] };
            });
        };

        socket.on('receive_message', handleReceiveMsg);

        if (state.currentUser?.teamId) {
            socket.emit('join_team', state.currentUser.teamId);
        }

        return () => {
            socket.off('receive_message', handleReceiveMsg);
        };
    }, [state.currentUser?.teamId]);

    const login = async (email: string, password?: string) => {
        try {
            // Attempt Firebase Auth sign-in if password provided
            if (password) {
                try {
                    const { getAuth, signInWithEmailAndPassword } = await import("firebase/auth");
                    const firebaseApp = (await import("./firebase")).default;
                    if (!firebaseApp) throw new Error('Firebase sign-in is not configured.');
                    const auth = getAuth(firebaseApp);
                    const userCredential = await signInWithEmailAndPassword(auth, email, password);
                    const idToken = await userCredential.user.getIdToken();
                    
                    advanceSessionGeneration();
                    localStorage.setItem("codesrijan_auth_token", idToken);
                    const meRes = await axios.get(`${API_URL}/auth/me`, {
                        headers: { Authorization: `Bearer ${idToken}` },
                        timeout: 8000
                    });

                    const u = meRes.data.user;
                    setCachedUser(u);
                    setState(prev => ({ ...prev, currentUser: u, authError: null, teamsError: null }));
                    socket.disconnect().connect();
                    await refetchData(u);
                    return u;
                } catch (fbErr: any) {
                    console.warn("Firebase Client Auth bypass/fallback to Express API:", fbErr.message);
                }
            }

            const res = await axios.post(`${API_URL}/auth/login`, { email, password });

            if (res.data.needsVerification) {
                throw new Error(JSON.stringify({ type: "verification_required", userId: res.data.userId }));
            }

            const { user: u, token } = res.data;
            setCachedUser(u);
            setState(prev => ({ ...prev, currentUser: u, authError: null, teamsError: null }));
            advanceSessionGeneration();
            localStorage.setItem("codesrijan_auth_token", token);
            socket.disconnect().connect();
            await refetchData(u);
            return u;
        } catch (e: any) {
            console.error("Login failed", e.response?.status || "network error");
            if (e.message && e.message.includes("verification_required")) throw e;
            const serverMessage = e.response?.data?.message;
            if (typeof serverMessage === "string" && serverMessage.trim()) {
                throw new Error(serverMessage);
            }
            if (e.request && !e.response) {
                throw new Error("Unable to reach the authentication service. Check your connection and try again.");
            }
            throw new Error("Unable to sign in. Please try again.");
        }
    };

    const register = async (user: User) => {
        try {
            const res = await axios.post(`${API_URL}/auth/register`, user);
            return res.data;
        } catch (e: any) {
            console.error("Register Error:", e);
            throw new Error(e.response?.data?.message || "Registration failed. Server unavailable.");
        }
    };

    const verifyEmail = async (userId: string, code: string) => {
        try {
            const res = await axios.post<EmailVerificationResult>(`${API_URL}/auth/verify-email`, { userId, code });
            const { user: u, token } = res.data;
            if (u && token) {
                setCachedUser(u);
                setState(prev => ({ ...prev, currentUser: u, authError: null, teamsError: null }));
                advanceSessionGeneration();
                localStorage.setItem("codesrijan_auth_token", token);
                socket.disconnect().connect();
                await refetchData();
            }
            return res.data;
        } catch (e: any) {
            throw new Error(e.response?.data?.message || "Verification failed");
        }
    };

    const logout = () => {
        try {
            socket.disconnect();
        } catch {}
        setCachedUser(null);
        setState(prev => ({
            ...prev,
            currentUser: null,
            users: [],
            teams: [],
            registrations: [],
            tasks: [],
            evaluations: [],
            isLoaded: true,
            authError: null,
            teamsError: null,
        }));
        try {
            localStorage.removeItem("codesrijan_auth_token");
            advanceSessionGeneration();
            localStorage.removeItem("codesrijan_user");
            localStorage.removeItem("codesrijan_cached_user");
            sessionStorage.clear();
        } catch {}
        if (typeof window !== 'undefined') {
            window.location.replace('/login');
        }
    };

    const createTeam = async (name: string, leaderId: string, hackathonId: string, problemStatementId: string) => {
        try {
            const token = localStorage.getItem("codesrijan_auth_token");
            const payload = {
                name,
                leaderId,
                hackathonId,
                problemStatementId,
                description: "",
                recruitmentOpen: true
            };
            await axios.post(`${API_URL}/teams`, payload, {
                headers: { Authorization: `Bearer ${token}` }
            });
            await refetchData();
        } catch (e: any) {
            console.error("Create Team Error:", e.response?.data || e);
            throw e;
        }
    };

    const sendInvite = async (teamId: string, receiverId: string) => {
        try {
            await axios.post(`${API_URL}/teams/${teamId}/invite`, { receiverId });
            // For now, silently succeed
        } catch (e) {
            console.error("Send Invite Error:", e);
        }
    };

    const joinTeam = async (teamCode: string) => {
        try {
            const rawToken = typeof localStorage !== 'undefined' ? localStorage.getItem("codesrijan_auth_token") : null;
            const token = rawToken?.trim();
            await axios.post(`${API_URL}/teams/join`, { teamCode: teamCode.trim() }, {
                headers: token ? { Authorization: `Bearer ${token}` } : {}
            });
            await refetchData();
            const meRes = await axios.get(`${API_URL}/auth/me`, {
                headers: token ? { Authorization: `Bearer ${token}` } : {}
            });
            setState(prev => ({ ...prev, currentUser: meRes.data.user, authError: null, teamsError: null }));
        } catch (e: any) {
            console.error("Join Team Error:", e.response?.data || e);
            throw e;
        }
    };

    const assignProblem = async (teamId: string, problemId: string) => {
        try {
            const rawToken = typeof localStorage !== 'undefined' ? localStorage.getItem("codesrijan_auth_token") : null;
            const token = rawToken?.trim();
            const headers = token ? { Authorization: `Bearer ${token}` } : {};
            await axios.post(`${API_URL}/teams/${teamId}/problem`, { problemId }, { headers });
            setState(prev => ({
                ...prev,
                teams: prev.teams.map(t => t.id === teamId ? { ...t, problemId, problemStatementId: problemId } : t)
            }));
            await refetchData();
        } catch (e: any) {
            console.error("Assign Problem Error:", e);
            throw e;
        }
    };

    const submitProject = async (teamId: string, repositoryUrl: string, demoUrl: string) => {
        try {
            const rawToken = typeof localStorage !== 'undefined' ? localStorage.getItem("codesrijan_auth_token") : null;
            const token = rawToken?.trim();
            const headers = token ? { Authorization: `Bearer ${token}` } : {};
            // Include placeholder description and title for now 
            await axios.post(`${API_URL}/submissions`, { teamId, repositoryUrl, demoUrl, description: "Final submission", projectTitle: "Hackathon Entry" }, { headers });
            await refetchData();
        } catch (e) { console.error("Submit Project Error:", e); }
    };

    const addChatMessage = (msg: Omit<ChatMessage, "id" | "timestamp">) => {
        const newMsg = {
            ...msg,
            id: `msg-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
            timestamp: Date.now()
        };
        socket.emit('send_message', newMsg);
    };

    return (
        <AppStoreContext.Provider value={{
            ...state,
            login, register, verifyEmail, logout,
            createTeam, joinTeam, assignProblem, submitProject, addChatMessage,
            refetchData
        }}>
            {children}
        </AppStoreContext.Provider>
    );
}

export function useAppStore() {
    const ctx = useContext(AppStoreContext);
    if (!ctx) throw new Error("useAppStore must be within AppStoreProvider");
    return ctx;
}

export const useStore = useAppStore;

