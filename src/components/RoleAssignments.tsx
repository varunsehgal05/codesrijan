import { useEffect, useState } from "react";
import axios from "axios";
import { API_BASE } from "../lib/utils";
import { useAppStore } from "../lib/store";
import { InfoTooltip } from "./ui/InfoTooltip";
type Assignment = {
  id: string;
  mentorId?: string;
  judgeId?: string;
  hackathonId: string;
  teamId?: string;
  projectId?: string;
  status?: string;
};
export function RoleAssignments({ kind }: { kind: "mentor" | "judge" }) {
  const { users, hackathons, teams } = useAppStore();
  const [rows, setRows] = useState<Assignment[]>([]),
    [staff, setStaff] = useState(""),
    [event, setEvent] = useState(""),
    [target, setTarget] = useState("");
  const [submissions, setSubmissions] = useState<
    { projectId: string; hackathonId: string; projectTitle?: string }[]
  >([]);
  const [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const endpoint = API_BASE + "/admin/" + kind + "-assignments";
  const headers = () => ({
    Authorization: "Bearer " + localStorage.getItem("codesrijan_auth_token"),
  });
  async function load() {
    setLoading(true);
    try {
      const r = await axios.get(endpoint, { headers: headers() });
      setRows(Array.isArray(r.data) ? r.data : []);
      setError("");
    } catch (err) {
      setRows([]);
      if (axios.isAxiosError(err)) {
        const status = err.response?.status;
        if (status === 401 || status === 403) {
          setError("Unauthorized: please sign in with an Admin account to view assignments.");
        } else if (!err.response) {
          setError("Network error: unable to reach the backend API. Click Refresh to retry.");
        } else {
          setError(err.response.data?.message || `Server error (HTTP ${status}) loading assignments.`);
        }
      } else {
        setError("Unexpected error loading assignments.");
      }
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
    if (kind === "judge") {
      void axios
        .get(API_BASE + "/admin/submissions", { headers: headers() })
        .then((r) => {
          const list = Array.isArray(r.data) ? r.data : r.data.submissions || [];
          if (list.length > 0) {
            setSubmissions(list);
          } else {
            const submittedTeams = teams.filter((t: any) => t.isSubmitted || t.status === 'submitted');
            setSubmissions(submittedTeams.map((t: any) => ({
              projectId: t.problemStatementId || t.id,
              hackathonId: t.hackathonId,
              projectTitle: t.name
            })));
          }
        })
        .catch(() => {
          const submittedTeams = teams.filter((t: any) => t.isSubmitted || t.status === 'submitted');
          setSubmissions(submittedTeams.map((t: any) => ({
            projectId: t.problemStatementId || t.id,
            hackathonId: t.hackathonId,
            projectTitle: t.name
          })));
        });
    }
  }, [kind, teams]);
  async function assign(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await axios.post(
        endpoint,
        {
          [kind + "Id"]: staff,
          hackathonId: event,
          [kind === "mentor" ? "teamId" : "projectId"]: target,
        },
        { headers: headers() },
      );
      await load();
      setTarget("");
    } catch (e) {
      setError(
        axios.isAxiosError(e)
          ? e.response?.data?.message || "Assignment failed."
          : "Assignment failed.",
      );
    } finally {
      setBusy(false);
    }
  }
  async function remove(id: string) {
    setBusy(true);
    try {
      await axios.delete(endpoint + "/" + encodeURIComponent(id), { headers: headers() });
      await load();
    } catch {
      setError("Unable to remove assignment.");
    } finally {
      setBusy(false);
    }
  }
  const activeRows = rows.filter((r) => r.status !== "reassigned");
  const isMentor = kind === "mentor";
  const helpText = isMentor
    ? "Assign a mentor to a specific hackathon squad so they can see the team in their Mentor Command Center, answer questions, and track progress."
    : "Assign a judge to a submitted hackathon project so it appears in their Judge Command Center for rubric scoring.";

  const resolveTargetName = (row: Assignment) => {
    if (isMentor) {
      const team = teams.find((t) => t.id === row.teamId);
      return team?.name || row.teamId || "Squad";
    }
    const sub = submissions.find((s) => s.projectId === row.projectId);
    const team = teams.find((t) => t.id === row.projectId || t.problemStatementId === row.projectId);
    return sub?.projectTitle || team?.name || row.projectId || "Project";
  };

  return (
    <section
      className="border-2 border-stark-black bg-pure-white p-5 sm:p-6 space-y-5 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]"
      aria-label={kind + " assignments"}
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-stark-black pb-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-electric-blue text-xl">
              {isMentor ? "assignment_ind" : "gavel"}
            </span>
            <h2 className="font-display-lg text-lg sm:text-xl font-black uppercase text-stark-black">
              {isMentor ? "Mentor-to-Squad Assignments" : "Judge-to-Project Assignments"}
            </h2>
            <InfoTooltip
              title={isMentor ? "Mentor Assignments" : "Judge Assignments"}
              text={helpText}
            />
          </div>
          <p className="text-xs text-zinc-600 mt-1">
            {isMentor
              ? "Pair a mentor with a team in a specific hackathon so they can guide the squad."
              : "Pair a judge with a submitted project so they can evaluate and score it."}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={busy || loading}
          className="px-3 py-1.5 bg-surface-container hover:bg-zinc-200 text-stark-black border-2 border-stark-black font-mono text-xs font-bold uppercase flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <span className="material-symbols-outlined text-sm">refresh</span>
          Refresh
        </button>
      </div>

      {error && (
        <p role="alert" className="bg-rose-50 border-2 border-rose-600 text-rose-800 px-3 py-2 text-xs font-bold">
          {error}
        </p>
      )}

      {loading ? (
        <p role="status" className="text-xs font-mono text-zinc-600">Loading assignments…</p>
      ) : (
        <>
          <form onSubmit={assign} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end bg-surface-container p-4 border-2 border-stark-black">
            <label htmlFor={`${kind}-assign-staff`} className="md:col-span-3 space-y-1 block">
              <span className="text-[11px] font-black uppercase text-stark-black block">
                1. {isMentor ? "Select Mentor" : "Select Judge"}
              </span>
              <select
                id={`${kind}-assign-staff`}
                name="staffId"
                required
                value={staff}
                onChange={(e) => setStaff(e.target.value)}
                className="w-full bg-pure-white border-2 border-stark-black p-2.5 text-xs font-bold focus:border-electric-blue outline-none"
              >
                <option value="">Choose {kind}…</option>
                {users
                  .filter((u) => u.role === kind)
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
              </select>
            </label>

            <label htmlFor={`${kind}-assign-event`} className="md:col-span-4 space-y-1 block">
              <span className="text-[11px] font-black uppercase text-stark-black block">
                2. Select Hackathon
              </span>
              <select
                id={`${kind}-assign-event`}
                name="hackathonId"
                required
                value={event}
                onChange={(e) => {
                  setEvent(e.target.value);
                  setTarget("");
                }}
                className="w-full bg-pure-white border-2 border-stark-black p-2.5 text-xs font-bold focus:border-electric-blue outline-none"
              >
                <option value="">Choose hackathon…</option>
                {hackathons.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name}
                  </option>
                ))}
              </select>
            </label>

            <label htmlFor={`${kind}-assign-target`} className="md:col-span-3 space-y-1 block">
              <span className="text-[11px] font-black uppercase text-stark-black block">
                3. {isMentor ? "Select Squad" : "Select Project"}
              </span>
              <select
                id={`${kind}-assign-target`}
                name="targetId"
                required
                disabled={!event}
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                className="w-full bg-pure-white border-2 border-stark-black p-2.5 text-xs font-bold focus:border-electric-blue outline-none disabled:opacity-50"
              >
                <option value="">
                  {!event ? "Pick a hackathon first…" : `Choose ${isMentor ? "squad" : "project"}…`}
                </option>
                {isMentor
                  ? teams
                      .filter((t) => t.hackathonId === event)
                      .map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))
                  : (submissions.length > 0
                      ? submissions
                      : teams.filter((t: any) => t.isSubmitted || t.status === 'submitted').map((t: any) => ({
                          projectId: t.problemStatementId || t.id,
                          hackathonId: t.hackathonId,
                          projectTitle: t.name
                        }))
                    )
                      .filter((s: any) => !event || s.hackathonId === event)
                      .map((s: any) => {
                        const val = s.projectId || s.id || s.teamId;
                        const label = s.projectTitle || s.name || val;
                        return (
                          <option key={val} value={val}>
                            {label}
                          </option>
                        );
                      })}
              </select>
            </label>

            <div className="md:col-span-2">
              <button
                type="submit"
                disabled={busy}
                className="w-full border-2 border-stark-black bg-electric-blue hover:bg-stark-black text-pure-white font-black uppercase text-xs px-4 py-2.5 shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] transition-colors cursor-pointer disabled:opacity-50"
              >
                {busy ? "Saving…" : "Assign"}
              </button>
            </div>
          </form>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-mono font-bold uppercase text-zinc-600">
                Active Assignments ({activeRows.length})
              </span>
            </div>
            {activeRows.length === 0 ? (
              <p className="text-xs font-mono text-zinc-500 bg-surface-container p-3 border border-dashed border-zinc-400">
                No active {kind} assignments yet. Use the 3-step form above to assign one.
              </p>
            ) : (
              <ul className="divide-y divide-zinc-200 border-2 border-stark-black bg-pure-white">
                {activeRows.map((r) => {
                  const staffName = users.find((u) => u.id === (r.mentorId || r.judgeId))?.name || "Staff";
                  const targetName = resolveTargetName(r);
                  const eventName = hackathons.find((h) => h.id === r.hackathonId)?.name || r.hackathonId;
                  return (
                    <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs hover:bg-surface-container/60">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-black text-stark-black">{staffName}</span>
                        <span className="text-zinc-400">→</span>
                        <span className="font-bold bg-[#00E5FF]/20 border border-stark-black px-2 py-0.5 text-stark-black">
                          {targetName}
                        </span>
                        <span className="text-zinc-500 font-mono text-[11px]">({eventName})</span>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void remove(r.id)}
                        className="px-2.5 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-600 font-bold uppercase text-[11px] cursor-pointer disabled:opacity-50"
                      >
                        Remove
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}
