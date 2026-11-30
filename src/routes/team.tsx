import { createFileRoute } from "@tanstack/react-router";
import { useState, useEffect } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useAppStore, resolveUserTeam, type User } from "../lib/store";
import axios from "axios";
import { toast } from "react-hot-toast";

export const Route = createFileRoute("/team")({
  component: Page6,
});

function Page6() {
  const { currentUser, teams, users, hackathons, problems, createTeam, joinTeam, refetchData, isLoaded } = useAppStore();
  const navigate = useNavigate();
  const [newTeamName, setNewTeamName] = useState("");
  const [joinTeamId, setJoinTeamId] = useState("");
  const [selectedHackathon, setSelectedHackathon] = useState("");
  const [selectedProblem, setSelectedProblem] = useState("");
  const [joiningTeam, setJoiningTeam] = useState(false);

  const [invitations, setInvitations] = useState<any[]>([]);
  const [joinRequests, setJoinRequests] = useState<any[]>([]);

  const API_URL = (import.meta.env.VITE_API_URL ? (import.meta.env.VITE_API_URL.endsWith('/api') ? import.meta.env.VITE_API_URL : import.meta.env.VITE_API_URL + '/api') : 'https://codesrijan-api-6tfr.onrender.com/api');

  useEffect(() => {
    if (currentUser?.role === 'student' && !currentUser.teamId) {
      const token = localStorage.getItem("codesrijan_auth_token");
      axios.get(`${API_URL}/teams/invitations/me`, {
        headers: { Authorization: `Bearer ${token}` }
      })
        .then(res => setInvitations(res.data))
        .catch(err => console.error("Could not fetch invites", err));
    }
    if (currentUser?.role === 'student' && currentUser.teamId) {
      const token = localStorage.getItem("codesrijan_auth_token");
      axios.get(`${API_URL}/teams/requests/me`, {
        headers: { Authorization: `Bearer ${token}` }
      })
        .then(res => setJoinRequests(res.data))
        .catch(err => console.error("Could not fetch requests", err));
    }
  }, [currentUser, API_URL]);

  const currentTeam = resolveUserTeam(teams, currentUser) || null;
  const teamMembers = currentTeam ? (currentTeam.members || currentTeam.memberIds || []).map(userId => users.find(u => u.id === userId)).filter((member): member is User => member !== undefined) : [];

  const handleCreateTeam = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTeamName || !currentUser) return;
    if (!selectedHackathon) { toast("Select a hackathon to form a squad in."); return; }
    if (!selectedProblem) { toast("Select a problem statement."); return; }
    createTeam(newTeamName, currentUser.id, selectedHackathon, selectedProblem);
  };

  const handleJoinTeam = async (teamCode = joinTeamId) => {
    if (!teamCode.trim() || !currentUser || joiningTeam) return;
    setJoiningTeam(true);
    try {
      await joinTeam(teamCode);
      toast.success("You joined the squad.");
      navigate({ to: "/dashboard" });
    } catch (error: any) {
      toast.error(error.response?.data?.message || "Could not join that squad. Check the code and try again.");
    } finally {
      setJoiningTeam(false);
    }
  };

  const actOnInvite = async (inviteId: string) => {
    try {
      const token = localStorage.getItem("codesrijan_auth_token");
      await axios.post(`${API_URL}/teams/accept-invite/${inviteId}`, {}, {
        headers: { Authorization: `Bearer ${token}` }
      });
      window.location.reload();
    } catch (err) {
      console.error(err);
      toast.error("Failed to confirm invitation");
    }
  };

  const handleLeaveTeam = async () => {
    if(!window.confirm("Are you sure you want to leave the team?")) return;
    try {
      const token = localStorage.getItem("codesrijan_auth_token");
      await axios.post(`${API_URL}/teams/leave`, {}, {
        headers: { Authorization: `Bearer ${token}` }
      });
      await refetchData();
      window.location.reload();
    } catch (err: any) {
      toast.error(err.response?.data?.message || "Failed to leave");
    }
  };

  const handleTransfer = async (newLeaderId: string) => {
    if(!window.confirm("Transfer leadership?")) return;
    try {
      const token = localStorage.getItem("codesrijan_auth_token");
      await axios.post(`${API_URL}/teams/${currentTeam?.id}/transfer`, { newLeaderId }, {
        headers: { Authorization: `Bearer ${token}` }
      });
      await refetchData();
      window.location.reload();
    } catch (err: any) {
      toast.error(err.response?.data?.message || "Failed to transfer");
    }
  };

  const handleKickMember = async (memberId: string) => {
    if(!window.confirm("Are you sure you want to kick this member?")) return;
    try {
      const token = localStorage.getItem("codesrijan_auth_token");
      await axios.delete(`${API_URL}/teams/${currentTeam?.id}/members/${memberId}`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      toast.success("Member kicked");
      await refetchData();
    } catch (err: any) {
      toast.error(err.response?.data?.message || "Failed to kick member");
    }
  };

  const handleLock = async (locked: boolean) => {
    try {
      const token = localStorage.getItem("codesrijan_auth_token");
      await axios.post(`${API_URL}/teams/${currentTeam?.id}/lock`, { locked }, {
        headers: { Authorization: `Bearer ${token}` }
      });
      await refetchData();
      window.location.reload();
    } catch (err: any) {
      toast.error(err.response?.data?.message || "Failed to lock/unlock");
    }
  };

  const copyInvite = () => {
     if (!currentTeam?.id) return;
     navigator.clipboard.writeText(currentTeam.id);
     toast("Squad code copied. Share it with teammates to join.");
  };

  const actOnRequest = async (reqId: string, action: 'accept' | 'reject') => {
    try {
      const token = localStorage.getItem("codesrijan_auth_token");
      await axios.post(`${API_URL}/teams/requests/${reqId}/${action}`, {}, {
        headers: { Authorization: `Bearer ${token}` }
      });
      window.location.reload();
    } catch (err: any) {
      console.error(err);
      toast.error(err.response?.data?.message || `Failed to ${action} request`);
    }
  };

  useEffect(() => {
    if (isLoaded && !currentUser) {
      navigate({ to: "/login" });
    }
  }, [isLoaded, currentUser, navigate]);

  if (!isLoaded) {
    return (
      <main className="min-h-[60vh] flex items-center justify-center p-8">
        <div role="status" className="bg-white border-4 border-black p-6 font-mono font-bold uppercase shadow-[6px_6px_0_#000]">
          Loading squad access…
        </div>
      </main>
    );
  }

  if (!currentUser) {
    return (
      <main className="min-h-[60vh] flex items-center justify-center p-8 text-center">
        <div className="bg-pure-white p-8 brutal-border shadow-[8px_8px_0px_0px_rgba(0,0,0,1)] max-w-md">
          <h2 className="font-display-lg text-2xl uppercase text-stark-black">AUTHENTICATION REQUIRED</h2>
          <p className="font-code-snippet text-xs text-on-surface-variant mt-2 uppercase tracking-widest">
            Redirecting to login to access Squad Command…
          </p>
        </div>
      </main>
    );
  }

  return (
    <div className="min-h-screen bg-background text-on-background">
      {/*TopNavBar*/}
      <main className="flex-grow max-w-[1200px] mx-auto w-full px-margin-desktop py-12 flex flex-col gap-12">
        <div className="w-full mb-6">
          <button onClick={() => window.history.back()} className="flex items-center gap-2 font-label-bold text-ink-black hover:text-electric-blue transition-all group w-fit cursor-pointer">
            <span className="material-symbols-outlined transition-transform group-hover:-translate-x-1">arrow_back</span>
            GO BACK
          </button>
        </div>

        {!currentTeam ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            <div className="bg-surface p-8 neo-brutal-card">
              <h1 className="font-display-lg text-headline-lg text-ink-black mb-4">Create Team</h1>
              <form onSubmit={handleCreateTeam} className="flex flex-col gap-4">
                <input
                  type="text"
                  placeholder="Team Name"
                  required
                  value={newTeamName}
                  onChange={e => setNewTeamName(e.target.value)}
                  className="w-full bg-surface-bright py-4 px-4 font-code-snippet text-stark-black brutal-border brutal-shadow-hover focus:outline-none"
                />
                
                <select 
                   required
                   value={selectedHackathon} 
                   onChange={e => setSelectedHackathon(e.target.value)} 
                   className="w-full bg-surface-bright py-4 px-4 font-code-snippet text-stark-black brutal-border brutal-shadow-hover focus:outline-none"
                >
                    <option value="">Select Hackathon</option>
                    {hackathons.map((h: any) => (
                        <option key={h.id} value={h.id}>{h.title || h.name}</option>
                    ))}
                </select>

                <select 
                   required
                   value={selectedProblem} 
                   onChange={e => setSelectedProblem(e.target.value)} 
                   className="w-full bg-surface-bright py-4 px-4 font-code-snippet text-stark-black brutal-border brutal-shadow-hover focus:outline-none"
                >
                    <option value="">Select Problem Statement</option>
                    {problems.filter((p: any) => p.hackathonId === selectedHackathon || !p.hackathonId).map((p: any) => (
                        <option key={p.id} value={p.id}>{p.title}</option>
                    ))}
                </select>

                <button type="submit" className="bg-electric-blue text-on-primary font-headline-md px-6 py-4 border-2 border-ink-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] hover:-translate-y-1 hover:-translate-x-1 hover:shadow-[6px_6px_0px_0px_rgba(0,0,0,1)] mt-2">
                  CREATE SQUAD
                </button>
              </form>
            </div>

            {/* Join Team */}
            <div className="bg-surface p-8 neo-brutal-card">
              <h1 className="font-display-lg text-headline-lg text-ink-black mb-4">Join Team</h1>
              <form onSubmit={e => { e.preventDefault(); void handleJoinTeam(); }} className="flex flex-col gap-4">
                <input
                  type="text"
                  placeholder="Team Invite Code (e.g. t-12345)"
                  required
                  value={joinTeamId}
                  onChange={e => setJoinTeamId(e.target.value)}
                  className="w-full bg-surface-bright py-4 px-4 font-code-snippet text-stark-black brutal-border brutal-shadow-hover focus:outline-none"
                />
                <button type="submit" disabled={joiningTeam} className="bg-ink-black text-pure-white font-headline-md px-6 py-4 border-2 border-ink-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] hover:-translate-y-1 hover:-translate-x-1 hover:shadow-[6px_6px_0px_0px_rgba(0,0,0,1)] mt-2 disabled:opacity-60 disabled:cursor-wait">
                  {joiningTeam ? "JOINING SQUAD…" : "JOIN WITH CODE"}
                </button>
              </form>
              <div className="mt-8 border-t-2 border-ink-black pt-6">
                <h2 className="font-headline-md text-ink-black mb-4 uppercase">Public Teams Directory</h2>
                <div className="flex flex-col gap-4 max-h-64 overflow-y-auto pr-2">
                  {teams.length === 0 ? (
                     <p className="font-mono text-zinc-500 uppercase tracking-widest text-xs">No public teams available</p>
                  ) : (
                     teams.map(team => (
                        <div key={team.id} className="p-4 border-2 border-ink-black bg-white shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] flex justify-between items-center">
                           <div>
                             <span className="font-bold uppercase text-electric-blue">{team.name}</span>
                             <span className="text-xs ml-2 text-text-muted">({(team.members || team.memberIds || []).length} members)</span>
                           </div>
                           <button type="button" disabled={joiningTeam} onClick={() => void handleJoinTeam(team.id)} className="bg-electric-blue text-white font-bold text-xs px-3 py-1 border-2 border-ink-black hover:-translate-y-0.5 disabled:opacity-60">REQUEST JOIN</button>
                        </div>
                     ))
                  )}
                </div>
              </div>
            </div>

            {/* Invitations Panel */}
            <div className="bg-surface p-8 neo-brutal-card md:col-span-2 border-dashed">
              <h1 className="font-display-lg text-headline-lg text-ink-black mb-4">Pending Interventions</h1>
              {invitations.length === 0 ? (
                <p className="font-mono text-zinc-500 uppercase tracking-widest text-sm">NO INCOMING SQUAD REQUESTS DETECTED</p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {invitations.map((inv: any) => (
                    <div key={inv.id} className="bg-white p-4 border-2 border-ink-black shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] flex flex-col justify-between">
                      <span className="font-label-bold text-electric-blue text-sm uppercase">SQUAD: {inv.teamId}</span>
                      <span className="font-mono text-zinc-500 text-xs mb-4">SENDER: {inv.senderId}</span>
                      <button onClick={() => actOnInvite(inv.id)} className="w-full bg-electric-blue py-2 font-bold uppercase text-black hover:bg-black hover:text-white border-2 border-transparent transition-colors">
                        ACCEPT DISPATCH
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <>
            <header className="bg-surface p-8 neo-brutal-card flex flex-col md:flex-row justify-between items-start md:items-center gap-6">
              <div>
                <div className="flex items-center gap-3 flex-wrap mb-2">
                  <h1 className="font-display-lg text-display-lg text-ink-black">{currentTeam.name}</h1>
                  {currentTeam.status === 'verified' && (
                    <span className="px-3 py-1 bg-emerald-500 text-white font-bold text-xs uppercase border-2 border-ink-black shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] flex items-center gap-1">
                      <span className="material-symbols-outlined text-sm">verified</span>OFFICIALLY VERIFIED
                    </span>
                  )}
                  {currentTeam.status === 'active' && (
                    <span className="px-3 py-1 bg-electric-blue text-white font-bold text-xs uppercase border-2 border-ink-black shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] flex items-center gap-1">
                      <span className="material-symbols-outlined text-sm">bolt</span>ACTIVE SQUAD
                    </span>
                  )}
                  {currentTeam.status === 'disqualified' && (
                    <span className="px-3 py-1 bg-error text-white font-bold text-xs uppercase border-2 border-ink-black shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] flex items-center gap-1">
                      <span className="material-symbols-outlined text-sm">gavel</span>DISQUALIFIED
                    </span>
                  )}
                  {(!currentTeam.status || currentTeam.status === 'forming') && (
                    <span className="px-3 py-1 bg-amber-400 text-stark-black font-bold text-xs uppercase border-2 border-ink-black shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] flex items-center gap-1">
                      <span className="material-symbols-outlined text-sm">group_add</span>FORMING
                    </span>
                  )}
                  {currentTeam.status === 'submitted' && (
                    <span className="px-3 py-1 bg-purple-600 text-white font-bold text-xs uppercase border-2 border-ink-black shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] flex items-center gap-1">
                      <span className="material-symbols-outlined text-sm">task_alt</span>SUBMITTED
                    </span>
                  )}
                </div>
                <p className="font-body-lg text-body-lg text-text-muted">
                  Team ID: <span className="font-code-snippet text-electric-blue">{currentTeam.id}</span>
                  {(currentTeam.bonusPoints !== undefined || currentTeam.penaltyPoints !== undefined) && (
                    <span className="ml-4 font-mono text-xs font-bold bg-surface-container px-2 py-0.5 border border-ink-black">
                      Score: {(currentTeam.bonusPoints || 0) - (currentTeam.penaltyPoints || 0)} pts
                    </span>
                  )}
                </p>
                {currentTeam.adminNote && (
                  <div className="mt-3 p-3 bg-amber-50 border-l-4 border-amber-500 text-xs text-amber-900 font-mono">
                    <span className="font-bold">ADMIN ANNOUNCEMENT:</span> {currentTeam.adminNote}
                  </div>
                )}
                <div className="mt-4 flex gap-4 flex-wrap">
                  <button onClick={handleLeaveTeam} className="px-4 py-2 bg-error text-white font-bold text-sm uppercase hover:bg-black transition-colors border-2 border-ink-black shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
                    {currentTeam.leaderId === currentUser?.id && (currentTeam.members || currentTeam.memberIds || []).length === 1 ? 'DISBAND SQUAD' : 'LEAVE SQUAD'}
                  </button>
                  {currentTeam.leaderId === currentUser?.id && (
                     <button onClick={copyInvite} className="px-4 py-2 bg-electric-blue text-black font-bold text-sm uppercase hover:bg-black hover:text-white transition-colors border-2 border-ink-black shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
                        COPY SQUAD CODE
                     </button>
                  )}
                </div>
              </div>
              <div className="flex flex-col gap-2 text-right">
                <span className="font-label-caps text-label-caps text-electric-blue">Active Challenge</span>
                <a className="font-headline-md text-headline-md text-ink-black hover:text-electric-blue underline decoration-2 underline-offset-4" href="/problems">
                  {currentTeam.problemId || "No challenge selected yet"}
                </a>
              </div>
            </header>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-gutter">
              <div className="flex flex-col gap-gutter lg:col-span-1">
                <section className="bg-surface p-6 neo-brutal-card">
                  <h2 className="font-headline-lg text-headline-lg text-ink-black mb-6">Roster</h2>
                  <div className="flex flex-col gap-4">
                    {teamMembers.map(member => (
                      <div key={member?.id} className="flex items-center gap-4 p-4 border-2 border-ink-black bg-surface-bright shadow-[2px_2px_0px_0px_rgba(0,0,0,1)]">
                        <div className="w-12 h-12 rounded-full border-2 border-ink-black flex items-center justify-center bg-electric-blue text-white font-bold text-xl uppercase">
                          {(member?.name || "?").charAt(0)}
                        </div>
                        <div className="flex-grow">
                          <div className="font-headline-md text-body-lg font-bold">{member?.name}</div>
                          <div className="font-label-caps text-label-caps text-text-muted">{currentTeam.leaderId === member?.id ? "Team Leader" : "Member"}</div>
                        </div>
                        {currentTeam.leaderId === currentUser?.id && currentTeam.leaderId !== member?.id && (
                          <button onClick={() => handleKickMember(member?.id)} className="bg-error text-white font-bold text-xs px-3 py-1 border-2 border-ink-black hover:-translate-y-0.5 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] mr-2">KICK</button>
                        )}
                        <div className="w-3 h-3 rounded-full bg-electric-blue border border-ink-black" title="Online"></div>
                      </div>
                    ))}
                  </div>
                </section>
                {currentTeam.leaderId === currentUser?.id && (
                  <section className="bg-surface p-6 neo-brutal-card border-dashed">
                    <h2 className="font-headline-md text-ink-black mb-4 uppercase">Pending Join Requests</h2>
                    {joinRequests.length === 0 ? (
                      <p className="font-mono text-zinc-500 uppercase text-xs">No pending requests</p>
                    ) : (
                      <div className="flex flex-col gap-4">
                        {joinRequests.map(req => {
                           const reqUser = users.find(u => u.id === req.userId);
                           return (
                            <div key={req.id} className="p-4 border-2 border-ink-black bg-white shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] flex flex-col gap-2">
                              <span className="font-label-bold text-electric-blue text-sm uppercase">Hacker: {reqUser?.name || req.userId}</span>
                              <div className="flex gap-2 mt-2">
                                <button onClick={() => actOnRequest(req.id, 'accept')} className="flex-1 bg-electric-blue text-black font-bold text-xs py-2 border-2 border-transparent hover:border-black transition-all">ACCEPT</button>
                                <button onClick={() => actOnRequest(req.id, 'reject')} className="flex-1 bg-error text-white font-bold text-xs py-2 border-2 border-transparent hover:border-black transition-all">REJECT</button>
                              </div>
                            </div>
                           );
                        })}
                      </div>
                    )}
                  </section>
                )}
              </div>

              <div className="lg:col-span-2">
                <section className="bg-surface p-6 neo-brutal-card h-full flex flex-col justify-center items-center text-center">
                  <span className="material-symbols-outlined text-6xl text-ink-black mb-4">rocket_launch</span>
                  <h2 className="font-headline-lg text-headline-lg text-ink-black">Ready to build?</h2>
                  <p className="font-body-lg text-text-muted mt-2 mb-6 max-w-sm">Hop into the mission control workspace to start assigning tasks and tracking chat!</p>
                  <a href="/workspace" className="bg-electric-blue text-on-primary font-headline-md px-8 py-4 border-2 border-ink-black shadow-[4px_4px_0px_0px_rgba(0,0,0,1)] hover:-translate-y-1 hover:-translate-x-1 hover:shadow-[6px_6px_0px_0px_rgba(0,0,0,1)] transition-all">
                    ENTER WORKSPACE
                  </a>
                </section>
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
