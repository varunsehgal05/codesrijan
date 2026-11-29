import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import axios from "axios";
import { API_BASE, getAuthHeaders } from "../lib/utils";
import { useAppStore } from "../lib/store";

export const Route = createFileRoute("/invite/$token")({
  component: TeamInviteComponent,
});

interface InviteDetails {
  id: string;
  team?: { id: string; name: string };
  teamName?: string;
  sender?: { name?: string; handle?: string };
  senderName?: string;
}

function TeamInviteComponent() {
  const { token } = Route.useParams();
  const navigate = useNavigate();
  const { currentUser, isLoaded, refetchData } = useAppStore();
  const [invite, setInvite] = useState<InviteDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [accepting, setAccepting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!isLoaded) return;
    if (!currentUser || currentUser.role !== "student") {
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    axios.get(`${API_BASE}/teams/invitations/${encodeURIComponent(token)}`, {
      ...getAuthHeaders(),
      signal: controller.signal,
    }).then(response => {
      if (!controller.signal.aborted) setInvite(response.data);
    }).catch((cause: unknown) => {
      if (controller.signal.aborted) return;
      setError(axios.isAxiosError(cause) && cause.response?.status === 404
        ? "This invitation is invalid, expired, or belongs to another account."
        : "The invitation could not be loaded. Please try again.");
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [currentUser?.id, currentUser?.role, isLoaded, token]);

  const accept = async () => {
    if (!invite || accepting) return;
    setAccepting(true);
    setError("");
    try {
      await axios.post(`${API_BASE}/teams/accept-invite/${encodeURIComponent(invite.id)}`, {}, getAuthHeaders());
      await refetchData();
      await navigate({ to: "/workspace", replace: true });
    } catch (cause: unknown) {
      setError(axios.isAxiosError(cause)
        ? cause.response?.data?.message || "This invitation could not be accepted."
        : "This invitation could not be accepted.");
    } finally {
      setAccepting(false);
    }
  };

  const teamName = invite?.team?.name || invite?.teamName || "Squad invitation";
  const senderName = invite?.sender?.name || invite?.sender?.handle || invite?.senderName || "A squad leader";

  return (
    <main className="min-h-screen bg-stark-black bg-pattern flex items-center justify-center p-6">
      <section className="w-full max-w-2xl bg-pure-white border-4 border-stark-black shadow-[8px_8px_0_#000]">
        <header className="bg-electric-blue border-b-4 border-stark-black p-4 text-center text-white font-bold uppercase tracking-widest">
          Squad invitation
        </header>
        <div className="p-8 md:p-12 text-center">
          {loading ? (
            <p role="status" className="font-mono">Checking invitation…</p>
          ) : !isLoaded ? (
            <p role="status" className="font-mono">Checking your session…</p>
          ) : !currentUser || currentUser.role !== "student" ? (
            <>
              <h1 className="text-3xl font-black uppercase">Sign in to view this invitation</h1>
              <p className="mt-4 text-zinc-700">Use the student account that received this invitation, then reopen this link.</p>
              <Link to="/login" className="inline-block mt-6 border-2 border-black bg-electric-blue px-6 py-3 font-bold text-white">SIGN IN</Link>
            </>
          ) : invite ? (
            <>
              <h1 className="text-3xl md:text-5xl font-black uppercase">You’re invited</h1>
              <p className="mt-4 text-zinc-700">{senderName} invited you to join:</p>
              <h2 className="mt-3 text-2xl font-black uppercase text-electric-blue">{teamName}</h2>
              {error && <p role="alert" className="mt-5 border-2 border-red-700 bg-red-50 p-3 text-red-800">{error}</p>}
              <div className="mt-8 flex flex-col sm:flex-row justify-center gap-3">
                <Link to="/team" className="border-2 border-black px-6 py-3 font-bold">DECLINE / RETURN</Link>
                <button type="button" disabled={accepting} onClick={() => void accept()} className="border-2 border-black bg-electric-blue px-6 py-3 font-bold text-white disabled:opacity-60">
                  {accepting ? "ACCEPTING…" : "ACCEPT INVITATION"}
                </button>
              </div>
            </>
          ) : (
            <>
              <h1 className="text-3xl font-black uppercase">Invitation unavailable</h1>
              <p role="alert" className="mt-4 text-zinc-700">{error || "This invitation is invalid, expired, or belongs to another account."}</p>
              <Link to="/team" className="inline-block mt-6 border-2 border-black bg-white px-6 py-3 font-bold">GO TO SQUAD PAGE</Link>
            </>
          )}
        </div>
      </section>
    </main>
  );
}
