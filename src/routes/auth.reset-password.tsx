import { createFileRoute, Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import axios from "axios";

export const Route = createFileRoute("/auth/reset-password")({
    component: ResetPasswordPage,
});

function ResetPasswordPage() {
    const [password, setPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [error, setError] = useState("");
    const [success, setSuccess] = useState(false);
    const [loading, setLoading] = useState(false);
    const navigate = useNavigate();

    // Extract token and uid from URL query params
    const search: any = useSearch({ strict: false });
    const token = search.token;
    const uid = search.uid;

    const API_URL = (import.meta.env.VITE_API_URL ? (import.meta.env.VITE_API_URL.endsWith('/api') ? import.meta.env.VITE_API_URL : import.meta.env.VITE_API_URL + '/api') : 'https://codesrijan-api-6tfr.onrender.com/api');

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!token || !uid) {
            setError("Invalid reset link. Token missing.");
            return;
        }
        if (password !== confirmPassword) {
            setError("Passwords do not match.");
            return;
        }

        setLoading(true);
        setError("");

        try {
            await axios.post(`${API_URL}/auth/reset-password`, {
                userId: uid,
                token,
                newPassword: password
            });
            setSuccess(true);
        } catch (err: any) {
            console.error(err);
            setError(err.response?.data?.message || "Failed to reset password. The link might be expired.");
        } finally {
            setLoading(false);
        }
    };

    return (
        <div className="min-h-screen bg-surface-container-lowest bg-pattern flex items-center justify-center p-6 relative overflow-hidden">
            <div className="absolute top-0 right-1/4 w-[600px] h-[300px] bg-electric-blue opacity-10 transform rotate-12 blur-3xl pointer-events-none"></div>

            <div className="w-full max-w-md bg-pure-white brutal-border brutal-shadow-lg relative z-10 flex flex-col">
                <div className="bg-electric-blue border-b-2 border-stark-black p-6 flex justify-between items-center">
                    <Link to="/login" className="font-headline-md italic uppercase text-pure-white flex items-center gap-2.5 hover:-translate-x-1 transition-transform">
                        <span className="material-symbols-outlined">arrow_back</span>
                        <img src="/codesrijan-icon.png" alt="CodeSrijan Logo" className="w-6 h-6 object-contain bg-white rounded-xs p-0.5" />
                        CodeSrijan Auth
                    </Link>
                    <span className="material-symbols-outlined text-pure-white">key</span>
                </div>

                <div className="p-8">
                    <h1 className="font-display-lg text-3xl font-black uppercase text-stark-black mb-2">Cryptographic Override</h1>
                    <p className="text-on-surface-variant mb-8 font-mono text-sm leading-relaxed">
                        Input your new authentication passkey to secure your identity.
                    </p>

                    {!token || !uid ? (
                        <div className="bg-amber-50 p-6 border-2 border-amber-600 space-y-4">
                            <h3 className="text-amber-800 font-bold uppercase">Invalid or Missing Reset Link</h3>
                            <p className="text-sm text-stark-black">
                                This page requires a valid password reset link from your recovery email. Request a new reset link to continue.
                            </p>
                            <div className="flex flex-col gap-3 pt-2">
                                <button
                                    type="button"
                                    onClick={() => navigate({ to: '/auth/forgot-password' })}
                                    className="w-full font-mono text-xs uppercase px-4 py-3 bg-electric-blue text-pure-white font-black brutal-border hover:bg-deep-navy transition-colors cursor-pointer"
                                >
                                    Request New Reset Link &rarr;
                                </button>
                                <button
                                    type="button"
                                    onClick={() => navigate({ to: '/login' })}
                                    className="w-full font-mono text-xs uppercase px-4 py-2.5 bg-pure-white text-stark-black font-bold brutal-border hover:bg-zinc-100 transition-colors cursor-pointer"
                                >
                                    Back to Login
                                </button>
                            </div>
                        </div>
                    ) : success ? (
                        <div className="bg-emerald-50 p-6 border-2 border-emerald-600">
                            <h3 className="text-emerald-700 font-bold uppercase mb-2">Override Successful</h3>
                            <p className="text-sm text-stark-black">Your passkey has been mutated successfully. All existing sessions have been terminated for security.</p>
                            <button
                                onClick={() => navigate({ to: '/login' })}
                                className="mt-6 font-mono text-sm uppercase px-4 py-2.5 bg-stark-black text-pure-white font-bold hover:bg-electric-blue transition-colors cursor-pointer"
                            >
                                Re-Engage Login
                            </button>
                        </div>
                    ) : (
                        <form onSubmit={handleSubmit} className="space-y-6">
                            <div className="space-y-2">
                                <label className="block font-label-bold text-sm uppercase tracking-wider text-stark-black">New Passkey</label>
                                <input
                                    type="password"
                                    required
                                    className="w-full bg-pure-white brutal-border p-3 font-mono text-sm text-stark-black placeholder:text-zinc-400 focus:border-electric-blue focus:outline-none transition-colors"
                                    placeholder="********"
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                />
                            </div>

                            <div className="space-y-2">
                                <label className="block font-label-bold text-sm uppercase tracking-wider text-stark-black">Confirm Passkey</label>
                                <input
                                    type="password"
                                    required
                                    className="w-full bg-pure-white brutal-border p-3 font-mono text-sm text-stark-black placeholder:text-zinc-400 focus:border-electric-blue focus:outline-none transition-colors"
                                    placeholder="********"
                                    value={confirmPassword}
                                    onChange={(e) => setConfirmPassword(e.target.value)}
                                />
                            </div>

                            {error && (
                                <div className="bg-error text-pure-white brutal-border p-3 font-mono text-sm">
                                    [ERROR] {error}
                                </div>
                            )}

                            <button
                                type="submit"
                                disabled={loading || !password}
                                className="w-full bg-electric-blue text-pure-white font-black uppercase tracking-widest py-4 brutal-border brutal-shadow-sm hover:bg-deep-navy transition-all disabled:opacity-50 cursor-pointer"
                            >
                                {loading ? 'Re-encrypting...' : 'Confirm Override'}
                            </button>
                        </form>
                    )}
                </div>
            </div>
        </div>
    );
}
