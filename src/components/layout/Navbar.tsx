import { roleHome } from '../../lib/role-home';
import { Link, useRouterState } from "@tanstack/react-router";
import { useAppStore } from "../../lib/store";
import { useEffect, useState } from "react";
import { Menu, X } from "lucide-react";
import { NotificationBell } from "../NotificationBell";

export function Navbar() {
    const { currentUser, isLoaded, logout } = useAppStore();
    const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
    const pathname = useRouterState({ select: (state) => state.location.pathname });

    useEffect(() => {
        setIsMobileMenuOpen(false);
    }, [pathname]);

    useEffect(() => {
        if (!isMobileMenuOpen) return;
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key === "Escape") setIsMobileMenuOpen(false);
        };
        window.addEventListener("keydown", closeOnEscape);
        return () => window.removeEventListener("keydown", closeOnEscape);
    }, [isMobileMenuOpen]);

    const toggleMobileMenu = () => setIsMobileMenuOpen(!isMobileMenuOpen);

    const renderNavLinks = (isMobile = false) => {
        const linkClasses = isMobile 
            ? "block text-ink-black dark:text-surface-bright text-lg py-2 font-bold" 
            : "text-ink-black dark:text-surface-bright hover:text-electric-blue hover:-translate-y-0.5 transition-transform duration-200 whitespace-nowrap font-bold flex items-center gap-1";
        
        const activeClasses = isMobile ? "text-electric-blue font-bold" : "text-electric-blue border-b-2 border-electric-blue pb-1";

        if (!isLoaded) return null;

        if (currentUser) {
            const isJudge = currentUser.role === 'judge';
            const isMentor = currentUser.role === 'mentor';
            const isAdmin = currentUser.role === 'admin';
            const isStudent = !isJudge && !isMentor && !isAdmin;

            return (
                <>
                    <Link to="/hackathons" className={linkClasses} activeProps={{ className: activeClasses }} onClick={() => isMobile && toggleMobileMenu()}>
                        <span className="material-symbols-outlined text-sm">trophy</span> Hackathons
                    </Link>
                    {(isStudent || isAdmin) && (
                        <Link to="/problems" className={linkClasses} activeProps={{ className: activeClasses }} onClick={() => isMobile && toggleMobileMenu()}>
                            Problems
                        </Link>
                    )}
                    {isStudent && (
                        <Link to="/recruitment" className={linkClasses} activeProps={{ className: activeClasses }} onClick={() => isMobile && toggleMobileMenu()}>
                            Recruitment
                        </Link>
                    )}
                    {isStudent && (
                        <Link to="/sponsors" className={linkClasses} activeProps={{ className: activeClasses }} onClick={() => isMobile && toggleMobileMenu()}>
                            Sponsors
                        </Link>
                    )}
                    {(isStudent || isAdmin || isJudge) && (
                        <Link to="/leaderboard" className={linkClasses} activeProps={{ className: activeClasses }} onClick={() => isMobile && toggleMobileMenu()}>
                            Leaderboard
                        </Link>
                    )}
                    <Link to="/announcements" className={linkClasses} activeProps={{ className: activeClasses }} onClick={() => isMobile && toggleMobileMenu()}>
                        Announcements
                    </Link>
                    <Link to="/chat" className={linkClasses} activeProps={{ className: activeClasses }} onClick={() => isMobile && toggleMobileMenu()}>
                        Comms
                    </Link>
                    <Link to="/support" className={linkClasses} activeProps={{ className: activeClasses }} onClick={() => isMobile && toggleMobileMenu()}>
                        Help &amp; Support
                    </Link>
                </>
            );
        }
        
        return (
            <>
                <Link to="/hackathons" className={linkClasses} activeProps={{ className: activeClasses }} onClick={() => isMobile && toggleMobileMenu()}>
                    <span className="material-symbols-outlined text-sm">trophy</span> Hackathons Hub
                </Link>
                <Link to="/sponsors" className={linkClasses} activeProps={{ className: activeClasses }} onClick={() => isMobile && toggleMobileMenu()}>Sponsors</Link>
                <Link to="/host-event" className={linkClasses} activeProps={{ className: activeClasses }} onClick={() => isMobile && toggleMobileMenu()}>Host Event</Link>
                <Link to="/about" className={linkClasses} activeProps={{ className: activeClasses }} onClick={() => isMobile && toggleMobileMenu()}>About Platform</Link>
            </>
        );
    };

    return (
        <nav className="w-full sticky top-0 z-50 bg-surface dark:bg-ink-black border-b-2 border-ink-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]">
            <div className="flex justify-between items-center px-4 xl:px-6 py-3 max-w-[1500px] mx-auto overflow-x-visible">
                {/* Logo */}
                <Link to="/" className="flex items-center gap-2.5 shrink-0 group">
                    <img
                        src="/codesrijan-icon.png"
                        alt="CodeSrijan Logo"
                        className="w-8 h-8 sm:w-9 sm:h-9 object-contain group-hover:scale-105 transition-transform"
                    />
                    <span className="font-display-lg text-headline-md font-extrabold text-ink-black dark:text-surface-bright tracking-tight">
                        Code<span className="text-electric-blue">Srijan</span>
                    </span>
                </Link>

                {/* Desktop Nav Links */}
                <div className="hidden xl:flex gap-2.5 xl:gap-4 2xl:gap-5 items-center font-button-text text-sm mx-2 flex-nowrap shrink whitespace-nowrap">
                    {!isLoaded ? (
                        <div className="flex gap-4 animate-pulse">
                            <div className="w-20 h-6 bg-gray-200 dark:bg-gray-700 rounded"></div>
                            <div className="w-24 h-6 bg-gray-200 dark:bg-gray-700 rounded"></div>
                            <div className="w-28 h-6 bg-gray-200 dark:bg-gray-700 rounded"></div>
                        </div>
                    ) : renderNavLinks()}
                </div>

                {/* Desktop Buttons */}
                <div className="hidden xl:flex shrink-0 gap-2 xl:gap-3 pr-1 items-center">
                    {!isLoaded ? (
                        <div className="flex gap-4 animate-pulse">
                            <div className="w-24 h-12 bg-gray-200 dark:bg-gray-700"></div>
                            <div className="w-32 h-12 bg-gray-200 dark:bg-gray-700"></div>
                        </div>
                    ) : currentUser ? (
                        <>
                            {currentUser.role === 'admin' && (
                                <Link to="/admin" className="bg-electric-blue text-pure-white font-button-text text-button-text px-4 py-2 lg:px-5 lg:py-2.5 brutal-border brutal-shadow brutal-hover brutal-active transition-all duration-200 flex items-center gap-1.5 whitespace-nowrap">
                                    <span className="material-symbols-outlined text-[18px]">shield_person</span>
                                    Admin Panel
                                </Link>
                            )}
                            {currentUser.role === 'judge' && (
                                <Link to="/judge-command-center" className="bg-[#FFD700] text-stark-black font-button-text px-4 py-2 lg:px-5 lg:py-2.5 brutal-border shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:-translate-y-0.5 transition-all flex items-center gap-1.5 whitespace-nowrap font-black">
                                    <span className="material-symbols-outlined text-[18px]">gavel</span>
                                    Judge Portal
                                </Link>
                            )}
                            {currentUser.role === 'mentor' && (
                                <Link to="/mentor-command-center" className="bg-emerald-400 text-stark-black font-button-text px-4 py-2 lg:px-5 lg:py-2.5 brutal-border shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:-translate-y-0.5 transition-all flex items-center gap-1.5 whitespace-nowrap font-black">
                                    <span className="material-symbols-outlined text-[18px]">psychology</span>
                                    Mentor Hub
                                </Link>
                            )}
                            <NotificationBell />
                            {/* Workspace is strictly for students forming squads and submitting payloads */}
                            {currentUser.role !== 'admin' && currentUser.role !== 'judge' && currentUser.role !== 'mentor' && (
                                <Link to="/workspace" className="bg-surface-container-highest hover:bg-electric-blue hover:text-white text-ink-black dark:text-surface-bright font-button-text text-button-text px-3 py-2 lg:px-4 lg:py-2.5 brutal-border brutal-shadow brutal-hover brutal-active transition-all duration-200 flex items-center gap-1.5 whitespace-nowrap" title="Operative Workspace">
                                    <span className="material-symbols-outlined text-[18px]">terminal</span>
                                    Workspace
                                </Link>
                            )}
                            {/* Dashboard button for students and admins; Logout button for judges and mentors */}
                            {currentUser.role !== 'judge' && currentUser.role !== 'mentor' ? (
                                <Link to="/dashboard" className="bg-ink-black text-surface-bright font-button-text text-button-text px-4 py-2 lg:px-5 lg:py-2.5 brutal-border brutal-shadow brutal-hover brutal-active transition-all duration-200 whitespace-nowrap">
                                    Go to Dashboard
                                </Link>
                            ) : (
                                <button
                                    onClick={logout}
                                    className="border-2 border-black bg-white hover:bg-black hover:text-white text-black font-button-text px-3 py-2 lg:px-4 lg:py-2.5 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:-translate-y-0.5 transition-all flex items-center gap-1.5 font-bold whitespace-nowrap cursor-pointer"
                                    title="Sign out of verified session"
                                >
                                    <span className="material-symbols-outlined text-[18px]">logout</span>
                                    Logout
                                </button>
                            )}
                        </>
                    ) : (
                        <>
                            <Link to="/login" className="bg-surface text-ink-black font-button-text text-button-text px-4 py-2 lg:px-6 lg:py-3 border-2 border-ink-black transition-all duration-200 hover:-translate-y-1 hover:shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] whitespace-nowrap">
                                Login
                            </Link>
                            <Link to="/register" className="bg-electric-blue text-on-primary font-button-text text-button-text px-4 py-2 lg:px-6 lg:py-3 brutal-border brutal-shadow brutal-hover brutal-active transition-all duration-200 whitespace-nowrap">
                                Register Now
                            </Link>
                        </>
                    )}
                </div>

                {/* Mobile Hamburger Button */}
                <div className="xl:hidden flex items-center ml-auto">
                    <button onClick={toggleMobileMenu} className="p-2 text-ink-black dark:text-surface-bright focus:outline-none focus-visible:ring-2 focus-visible:ring-electric-blue" aria-label="Toggle Navigation Menu" aria-expanded={isMobileMenuOpen} aria-controls="mobile-navigation-menu">
                        {isMobileMenuOpen ? <X size={28} /> : <Menu size={28} />}
                    </button>
                </div>
            </div>

            {/* Mobile Menu Overlay */}
            {isMobileMenuOpen && (
                <div id="mobile-navigation-menu" className="xl:hidden absolute top-full left-0 w-full bg-surface dark:bg-ink-black border-b-2 border-ink-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] flex flex-col px-6 py-6 gap-2" aria-label="Mobile navigation">
                    {renderNavLinks(true)}
                    <div className="flex flex-col gap-4 mt-4 pt-4 border-t-2 border-ink-black">
                        {currentUser ? (
                            <>
                                {currentUser.role === 'admin' && (
                                    <Link to="/admin" onClick={toggleMobileMenu} className="bg-electric-blue text-pure-white font-button-text text-button-text px-4 py-3 brutal-border brutal-shadow text-center flex justify-center items-center gap-2">
                                        <span className="material-symbols-outlined text-[18px]">shield_person</span>
                                        Admin Panel
                                    </Link>
                                )}
                                {currentUser.role === 'judge' && (
                                    <Link to="/judge-command-center" onClick={toggleMobileMenu} className="bg-[#FFD700] text-stark-black font-button-text px-4 py-3 brutal-border brutal-shadow text-center flex justify-center items-center gap-2 font-black">
                                        <span className="material-symbols-outlined text-[18px]">gavel</span>
                                        Judge Portal
                                    </Link>
                                )}
                                {currentUser.role === 'mentor' && (
                                    <Link to="/mentor-command-center" onClick={toggleMobileMenu} className="bg-emerald-400 text-stark-black font-button-text px-4 py-3 brutal-border brutal-shadow text-center flex justify-center items-center gap-2 font-black">
                                        <span className="material-symbols-outlined text-[18px]">psychology</span>
                                        Mentor Hub
                                    </Link>
                                )}
                                {currentUser.role !== 'admin' && currentUser.role !== 'judge' && currentUser.role !== 'mentor' && (
                                    <Link to="/workspace" onClick={toggleMobileMenu} className="bg-surface-container-highest hover:bg-electric-blue hover:text-white text-ink-black dark:text-surface-bright font-button-text text-button-text px-4 py-3 brutal-border brutal-shadow text-center flex justify-center items-center gap-2">
                                        <span className="material-symbols-outlined text-[18px]">terminal</span>
                                        Workspace HUD
                                    </Link>
                                )}
                                {currentUser.role !== 'judge' && currentUser.role !== 'mentor' ? (
                                    <Link to="/dashboard" onClick={toggleMobileMenu} className="bg-ink-black text-surface-bright font-button-text text-button-text px-4 py-3 brutal-border brutal-shadow text-center">
                                        Go to Dashboard
                                    </Link>
                                ) : (
                                    <button onClick={() => { logout(); toggleMobileMenu(); }} className="border-2 border-black bg-white hover:bg-black hover:text-white text-black font-button-text px-4 py-3 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] text-center font-bold flex items-center justify-center gap-2">
                                        <span className="material-symbols-outlined text-[18px]">logout</span>
                                        Logout
                                    </button>
                                )}
                            </>
                        ) : (
                            <>
                                <Link to="/login" onClick={toggleMobileMenu} className="bg-surface text-ink-black font-button-text text-button-text px-4 py-3 border-2 border-ink-black text-center">
                                    Login
                                </Link>
                                <Link to="/register" onClick={toggleMobileMenu} className="bg-electric-blue text-on-primary font-button-text text-button-text px-4 py-3 brutal-border brutal-shadow text-center">
                                    Register Now
                                </Link>
                            </>
                        )}
                    </div>
                </div>
            )}
        </nav>
    );
}
