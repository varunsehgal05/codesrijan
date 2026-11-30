import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import axios from "axios";

export const Route = createFileRoute("/auth/forgot-password")({
    component: ForgotPasswordPage,
});

function ForgotPasswordPage() {
    const [email, setEmail] = useState("");
    const [submitted, setSubmitted] = useState(false);
    const [loading, setLoading] = useState(false);
    const navigate = useNavigate();

    const [directResetInfo, setDirectResetInfo] = useState<{ token: string; uid: string } | null>(null);
    const API_URL = (import.meta.env.VITE_API_URL ? (import.meta.env.VITE_API_URL.endsWith('/api') ? import.meta.env.VITE_API_URL : import.meta.env.VITE_API_URL + '/api') : 'https://codesrijan-api-6tfr.onrender.com/api');

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!email) return;
        setLoading(true);
        try {
            const res = await axios.post(`${API_URL}/auth/forgot-password`, { email });
            if (res.data?.resetToken && res.data?.userId) {
                setDirectResetInfo({ token: res.data.resetToken, uid: res.data.userId });
            }
            setSubmitted(true);
        } catch (err) {
            console.error(err);
            setSubmitted(true); // Always show success to prevent enumeration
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
                    <span className="material-symbols-outlined text-pure-white">lock_reset</span>
                </div>

                <div className="p-8">
                    <h1 className="font-display-lg text-3xl font-black uppercase text-stark-black mb-2">System Recovery</h1>
                    <p className="text-on-surface-variant mb-8 font-mono text-sm leading-relaxed">
                        Initialize password reset sequence. A securely encrypted retrieval hook will be dispatched to your coordinates.
                    </p>

                    {submitted ? (
                        <div className="bg-blue-50 p-6 border-2 border-electric-blue space-y-4">
                            <h3 className="text-electric-blue font-bold uppercase mb-2">Transmission Dispatched</h3>
                            <p className="text-sm text-stark-black">If your identity exists in our matrices, you will receive an encrypted transmission shortly containing the recovery sequence.</p>
                            
                            {directResetInfo && (
                                <div className="pt-2 border-t border-electric-blue/30">
                                    <p className="text-xs font-mono text-amber-700 font-bold mb-2">[DIRECT RECOVERY KEY GENERATED]</p>
                                    <button
                                        onClick={() => navigate({ to: '/auth/reset-password', search: { token: directResetInfo.token, uid: directResetInfo.uid } })}
                                        className="w-full font-mono text-xs uppercase px-4 py-3 bg-electric-blue text-pure-white font-black hover:bg-deep-navy transition-colors cursor-pointer"
                                    >
                                        Proceed to Reset Password Now &rarr;
                                    </button>
                                </div>
                            )}

                            <button
                                onClick={() => navigate({ to: '/login' })}
                                className="mt-4 font-mono text-sm uppercase px-4 py-2.5 bg-stark-black text-pure-white font-bold hover:bg-electric-blue transition-colors cursor-pointer"
                            >
                                Return to Gateway
                            </button>
                        </div>
                    ) : (
                        <form onSubmit={handleSubmit} className="space-y-6">
                            <div className="space-y-2">
                                <label className="block font-label-bold text-sm uppercase tracking-wider text-stark-black">Target Email Address</label>
                                <input
                                    type="email"
                                    required
                                    className="w-full bg-pure-white brutal-border p-3 font-mono text-sm text-stark-black placeholder:text-zinc-400 focus:border-electric-blue focus:outline-none transition-colors"
                                    placeholder="operative@domain.com"
                                    value={email}
                                    onChange={(e) => setEmail(e.target.value)}
                                />
                            </div>

                            <button
                                type="submit"
                                disabled={loading || !email}
                                className="w-full bg-electric-blue text-pure-white font-black uppercase tracking-widest py-4 brutal-border brutal-shadow-sm hover:bg-deep-navy transition-all disabled:opacity-50 cursor-pointer"
                            >
                                {loading ? 'Transmitting...' : 'Initialize Sequence'}
                            </button>
                            <button
                                type="button"
                                onClick={() => navigate({ to: '/login' })}
                                className="w-full mt-2 text-on-surface-variant font-mono text-sm uppercase hover:text-electric-blue transition-colors cursor-pointer"
                            >
                                Abort / Return
                            </button>
                        </form>
                    )}
                </div>
            </div>
        </div>
    );
}
