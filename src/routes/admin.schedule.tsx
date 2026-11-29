import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import axios from "axios";
import { API_BASE } from "../lib/utils";

export const Route = createFileRoute("/admin/schedule")({ component: AdminSchedule });

type ScheduleItem = {
  id: string;
  hackathonId?: string;
  hackathonName?: string;
  title: string;
  description?: string;
  startDate: string;
  endDate?: string;
  status?: string;
  location?: string;
};

function formatIst(value?: string) {
  if (!value) return 'Date not set';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Date unavailable'
    : date.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' }) + ' IST';
}

function AdminSchedule() {
  const [items, setItems] = useState<ScheduleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    axios.get(`${API_BASE}/timeline`)
      .then(({ data }) => { if (active) setItems(Array.isArray(data) ? data : []); })
      .catch(() => { if (active) setError(true); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  return (
    <div className="flex flex-col gap-6 w-full max-w-5xl mx-auto p-4 md:p-8">
      <header className="bg-white p-6 brutal-border brutal-shadow flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-display-lg text-2xl uppercase text-stark-black">Event schedule</h1>
          <p className="mt-2 font-mono text-xs text-zinc-600">Live milestones from published hackathon schedules, displayed in IST.</p>
        </div>
        <Link to="/admin/hackathons" className="w-fit border-2 border-black bg-electric-blue px-4 py-2 font-bold uppercase text-white">Manage hackathon dates</Link>
      </header>

      {loading ? <div role="status" className="bg-white border-2 border-black p-8 text-center font-mono">Loading schedule…</div>
        : error ? <div role="alert" className="bg-amber-50 border-2 border-amber-800 p-6 font-mono text-sm">The live schedule could not be loaded. Try again later or update event dates in Hackathon Management.</div>
        : items.length === 0 ? <div className="bg-white border-2 border-black p-8 text-center font-mono">No schedule milestones are available yet. Add event dates in Hackathon Management.</div>
        : <ol className="space-y-3">
          {items.map(item => (
            <li key={item.id} className="bg-white border-2 border-black p-5 shadow-[4px_4px_0px_0px_rgba(0,0,0,1)]">
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-mono text-[10px] font-bold uppercase text-electric-blue">{item.hackathonName || 'Platform event'} · {item.status || 'scheduled'}</p>
                  <h2 className="mt-1 font-display-lg text-lg uppercase break-words">{item.title}</h2>
                  {item.description && <p className="mt-2 text-sm text-zinc-700">{item.description}</p>}
                  {item.location && <p className="mt-2 font-mono text-xs text-zinc-600">Location: {item.location}</p>}
                </div>
                <time className="shrink-0 font-mono text-xs text-zinc-700">{formatIst(item.startDate)}</time>
              </div>
            </li>
          ))}
        </ol>}
    </div>
  );
}
