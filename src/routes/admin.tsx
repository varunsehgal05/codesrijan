import { useEffect, useState } from "react";
import { createFileRoute, Outlet, Link, useRouterState, useNavigate } from "@tanstack/react-router";
import { useAppStore } from "../lib/store";
import { toast } from "react-hot-toast";
export const Route = createFileRoute("/admin")({
    component: AdminLayout,
});

const ADMIN_LINKS = [
    { label: "Dashboard", path: "/admin", icon: "dashboard" },
    { label: "Platform Health", path: "/admin/health", icon: "health_and_safety" },
    { label: "Operations Hub", path: "/admin/operations", icon: "tune" },
    { label: "Payment Review", path: "/admin/payments", icon: "receipt_long" },
    { label: "Analytics", path: "/admin/analytics", icon: "monitoring" },
    { label: "Hackathons", path: "/admin/hackathons", icon: "event" },
    { label: "Event Schedule", path: "/admin/schedule", icon: "calendar_month" },
    { label: "Gallery", path: "/admin/gallery", icon: "photo_library" },
    { label: "Participants", path: "/admin/users", icon: "person" },
    { label: "Teams", path: "/admin/teams", icon: "groups" },
    { label: "Problems", path: "/admin/problems", icon: "extension" },
    { label: "Submissions", path: "/admin/submissions", icon: "upload_file" },
    { label: "Judges", path: "/admin/judges", icon: "gavel" },
    { label: "Evaluations", path: "/admin/evaluations", icon: "assessment" },
    { label: "Mentors", path: "/admin/mentors", icon: "school" },
    { label: "Announcements", path: "/admin/announcements", icon: "campaign" },
    { label: "Leaderboard", path: "/admin/leaderboard", icon: "leaderboard" },
    { label: "Certificates", path: "/admin/certificates", icon: "workspace_premium" },
    { label: "Recruitment", path: "/admin/recruitment", icon: "work" },
    { label: "Support", path: "/admin/support", icon: "support_agent" },
    { label: "Sponsors", path: "/admin/sponsors", icon: "payments" },
    { label: "Activity Logs", path: "/admin/logs", icon: "history" },
    { label: "Settings", path: "/admin/settings", icon: "settings" },
];

function AdminLayout() {
    const activeRoute = useRouterState({ select: (s) => s.location.pathname });
    const { currentUser, isLoaded, logout } = useAppStore();
    const navigate = useNavigate();
    const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
    useEffect(() => {
        const token = typeof localStorage !== 'undefined' ? localStorage.getItem('codesrijan_auth_token') : null;
        if (isLoaded) {
            if (token && !currentUser) return;
            if (!currentUser || currentUser.role !== 'admin') {
                void navigate({ to: '/dashboard', replace: true });
            }
        }
    }, [isLoaded, currentUser, navigate]);

    if (!isLoaded) {
        return (
            <div className="min-h-screen bg-stark-black flex flex-col items-center justify-center p-8">
                <div className="w-16 h-16 border-4 border-pure-white border-t-error rounded-full animate-spin mb-4"></div>
                <h1 className="font-display-lg text-error text-2xl uppercase tracking-widest animate-pulse">VERIFYING ADMIN CLEARANCE...</h1>
            </div>
        );
    }

    if (!currentUser || currentUser.role !== 'admin') {
        return null;
    }

    return (
        <div className="min-h-[calc(100vh-65px)] bg-background text-on-background flex flex-col md:flex-row font-body-md overflow-x-hidden">
            <div className="md:hidden flex items-center justify-between bg-stark-black text-pure-white border-b-2 border-electric-blue p-3">
                <span className="font-label-bold uppercase tracking-wide">Admin Console</span>
                <button type="button" aria-controls="admin-navigation" aria-expanded={mobileMenuOpen} onClick={() => setMobileMenuOpen(open => !open)} className="flex items-center gap-2 border-2 border-white px-3 py-2 font-bold uppercase text-xs">
                    <span className="material-symbols-outlined" aria-hidden="true">{mobileMenuOpen ? 'close' : 'menu'}</span>
                    {mobileMenuOpen ? 'Close menu' : 'Menu'}
                </button>
            </div>
            {mobileMenuOpen && <button type="button" aria-label="Close admin navigation" onClick={() => setMobileMenuOpen(false)} className="fixed inset-0 top-16 z-30 bg-black/60 md:hidden" />}
            {/* Sidebar Navigation */}
            <aside id="admin-navigation" className={`${mobileMenuOpen ? 'flex fixed inset-y-16 left-0 z-40 w-[min(20rem,88vw)] shadow-2xl' : 'hidden'} md:flex md:static md:z-auto md:w-64 md:shadow-none bg-stark-black text-pure-white border-r-4 border-electric-blue flex-col md:self-stretch shrink-0`}>
                <div className="flex flex-col h-full md:sticky md:top-[62px] md:h-[calc(100vh-62px)]">
                <div className="p-5 border-b-2 border-electric-blue shrink-0 flex items-center gap-3">
                    <img src="/codesrijan-icon.png" alt="CodeSrijan Logo" className="w-8 h-8 object-contain bg-white rounded-xs p-1" />
                    <h1 className="font-headline-md text-headline-md italic tracking-tighter">
                        <span className="text-electric-blue">ADMIN</span> COMMAND
                    </h1>
                </div>

                <div className="flex-1 overflow-y-auto w-full py-4 px-3 flex flex-col gap-2 custom-scrollbar">
                    {ADMIN_LINKS.map(link => {
                        const isActive = activeRoute === link.path || (link.path !== '/admin' && activeRoute.startsWith(link.path));
                        return (
                            <Link key={link.path} to={link.path} onClick={() => setMobileMenuOpen(false)} className={`flex items-center gap-3 px-4 py-3 font-label-md transition-all brutal-border ${isActive ? 'bg-electric-blue text-pure-white translate-x-2 brutal-shadow' : 'bg-stark-black text-pure-white hover:bg-electric-blue/20 hover:translate-x-1'}`}>
                                <span className="material-symbols-outlined">{link.icon}</span>
                                {link.label}
                            </Link>
                        )
                    })}
                </div>

                <div className="p-4 border-t-2 border-electric-blue shrink-0 flex flex-col gap-2">
                    <button
                        type="button"
                        onClick={() => {
                            logout();
                            toast.success("Admin session terminated.");
                            navigate({ to: "/login" });
                        }}
                        className="flex justify-center items-center gap-2 w-full text-center bg-destructive text-pure-white px-4 py-3 font-label-bold text-label-bold brutal-border brutal-shadow-hover transition-all uppercase hover:-translate-y-0.5 cursor-pointer"
                    >
                        <span className="material-symbols-outlined font-bold">logout</span>
                        Exit Terminal
                    </button>
                    <Link
                        to="/dashboard"
                        className="flex justify-center items-center gap-1.5 w-full text-center bg-zinc-900 text-zinc-300 hover:text-white px-3 py-2 text-xs font-label-bold brutal-border hover:bg-zinc-800 transition-all uppercase"
                    >
                        <span className="material-symbols-outlined text-sm">home</span>
                        Return To Platform
                    </Link>
                </div>
                </div>
            </aside>

            {/* Main Content Area */}
            <main className="flex-grow flex-1 bg-surface-container-lowest bg-pattern relative z-0 min-w-0 overflow-x-hidden">
                <Outlet key={activeRoute} />
            </main>
        </div>
    );
}
