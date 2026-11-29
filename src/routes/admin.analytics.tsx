import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import axios from "axios";
import { useAppStore } from "../lib/store";
import { API_BASE } from "../lib/utils";

export const Route = createFileRoute("/admin/analytics")({
  component: AdminAnalytics,
});

function AdminAnalytics() {
  const { users, teams, hackathons } = useAppStore();
  const [stats, setStats] = useState<{ userCount: number; teamCount: number; messageCount: number; hackathonCount: number } | null>(null);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let active = true;
    const token = localStorage.getItem('codesrijan_auth_token');
    axios.get(`${API_BASE}/admin/analytics`, { headers: { Authorization: `Bearer ${token}` } })
      .then(({ data }) => { if (active && data?.stats) setStats(data.stats); })
      .catch(() => { if (active) setLoadError(true); });
    return () => { active = false; };
  }, []);

  const metrics = [
    { label: 'Total Operatives', value: stats?.userCount, fallback: users.length, color: 'text-stark-black' },
    { label: 'Deployed Squads', value: stats?.teamCount, fallback: teams.length, color: 'text-electric-blue' },
    { label: 'Hackathons', value: stats?.hackathonCount, fallback: hackathons.length, color: 'text-stark-black' },
    { label: 'Messages', value: stats?.messageCount, fallback: null, color: 'text-electric-blue' },
  ];

  return (
    <div className="flex flex-col gap-6 w-full max-w-7xl mx-auto">
      <div className="bg-pure-white p-6 brutal-border brutal-shadow">
        <h2 className="font-display-lg text-headline-xl uppercase text-stark-black tracking-tight leading-none bg-[#00FF00] px-2 py-1 inline-block transform -skew-x-6">
          GLOBAL ANALYTICS HUD
        </h2>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-6">
        {metrics.map(metric => (
          <div key={metric.label} className="bg-pure-white p-6 md:p-8 brutal-border brutal-shadow flex flex-col justify-between min-h-[160px]">
            <span className="font-label-bold uppercase text-text-muted">{metric.label}</span>
            <span className={`font-display-lg text-5xl md:text-[60px] leading-none ${metric.color}`}>
              {metric.value ?? (loadError ? metric.fallback ?? '—' : '…')}
            </span>
          </div>
        ))}
      </div>

      <div role="status" className="bg-stark-black p-6 md:p-8 brutal-border brutal-shadow font-code-snippet text-white text-center">
        {loadError ? '> LIVE ANALYTICS UNAVAILABLE. SHOWING AVAILABLE LOCAL COUNTS.' : stats ? '> METRICS LOADED FROM THE ADMIN ANALYTICS API.' : '> LOADING LIVE ANALYTICS...'}
      </div>
    </div>
  );
}
