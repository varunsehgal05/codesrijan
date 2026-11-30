import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import axios from "axios";
import { useAppStore } from "../lib/store";
import { getRegistrationWindowState } from "../lib/registrationWindow";

export const Route = createFileRoute("/")({
  component: Page14,
  head: () => ({
    meta: [
      { title: "Home | CodeSrijan" },
    ],
    links: [{ rel: "canonical", href: "/" }],
  }),
});

async function getWithColdStartRetry<T>(url: string, signal: AbortSignal) {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (signal.aborted) throw new DOMException("Request aborted", "AbortError");
    try {
      return await axios.get<T>(url, { signal, timeout: 15000 });
    } catch (error: any) {
      lastError = error;
      if (signal.aborted || error?.code === "ERR_CANCELED") throw error;
      const status = error?.response?.status;
      const retryable = status == null || status === 429 || status === 502 || status === 503 || status === 504;
      if (!retryable || attempt === 2) break;
      await new Promise(resolve => setTimeout(resolve, 700 * (2 ** attempt)));
    }
  }
  throw lastError;
}

const HOME_CACHE_KEY = "codesrijan_home_cache_v1";
const HOME_CACHE_TTL_MS = 1000 * 60 * 60 * 24;

interface HomeCachePayload {
  stats?: {
    hackersCount: number;
    projectsCount: number;
    registrationsCount: number;
    collegesCount: number;
  };
  featuredEvent?: any;
  problems?: any[];
  cachedAt: number;
}

function readHomeCache(): HomeCachePayload | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(HOME_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as HomeCachePayload;
    if (!parsed || typeof parsed.cachedAt !== "number" || Date.now() - parsed.cachedAt > HOME_CACHE_TTL_MS) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeHomeCache(patch: Partial<HomeCachePayload>) {
  try {
    if (typeof localStorage === "undefined") return;
    const existing = readHomeCache() || { cachedAt: Date.now() };
    localStorage.setItem(HOME_CACHE_KEY, JSON.stringify({ ...existing, ...patch, cachedAt: Date.now() }));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function pickFallbackHackathon(list: any[]): any | null {
  const candidates = (Array.isArray(list) ? list : []).filter(
    (event) => event && !event.isArchived && !event.isTest && !["draft", "cancelled", "canceled", "archived"].includes(String(event.status || "").toLowerCase())
  );
  if (candidates.length === 0) return null;
  const open = candidates.find((event) => getRegistrationWindowState(event) === "open");
  if (open) return open;
  const upcoming = candidates.find((event) => getRegistrationWindowState(event) === "not_started");
  if (upcoming) return upcoming;
  return candidates.sort((a, b) => new Date(b.startDate || 0).getTime() - new Date(a.startDate || 0).getTime())[0];
}

function Page14() {
  const { currentUser } = useAppStore();
  const [stats, setStats] = useState({
    hackersCount: null as number | null,
    projectsCount: null as number | null,
    registrationsCount: null as number | null,
    collegesCount: null as number | null,
  });

  const [statsError, setStatsError] = useState(false);
  const [statsRefresh, setStatsRefresh] = useState(0);
  const [eventError, setEventError] = useState(false);
  const [eventRefresh, setEventRefresh] = useState(0);
  const [eventSlow, setEventSlow] = useState(false);
  const [featuredEvent, setFeaturedEvent] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [timeLeft, setTimeLeft] = useState("Loading...");
  const [problems, setProblems] = useState<any[]>([]);
  const API_URL = (import.meta.env.VITE_API_URL ? (import.meta.env.VITE_API_URL.endsWith('/api') ? import.meta.env.VITE_API_URL : import.meta.env.VITE_API_URL + '/api') : 'https://codesrijan-api-6tfr.onrender.com/api');
  const BASE = API_URL.endsWith('/api') ? API_URL : `${API_URL}/api`;

  useEffect(() => {
    const cached = readHomeCache();
    if (!cached) return;
    if (cached.stats) setStats(cached.stats);
    if (cached.featuredEvent) {
      setFeaturedEvent(cached.featuredEvent);
      setLoading(false);
    }
    if (Array.isArray(cached.problems) && cached.problems.length > 0) {
      setProblems(cached.problems);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const loadStats = async () => {
      try {
        const { data } = await getWithColdStartRetry<any>(`${BASE}/public/stats`, controller.signal);
        const counts = {
          hackersCount: data?.hackersCount,
          projectsCount: data?.projectsCount,
          registrationsCount: data?.registrationsCount,
          collegesCount: data?.collegesCount,
        };
        if (!Object.values(counts).every(value => Number.isSafeInteger(value) && value >= 0)) {
          throw new Error("Invalid public statistics response");
        }
        if (!controller.signal.aborted) {
          setStats(prev => ({ ...prev, ...counts }));
          setStatsError(false);
          writeHomeCache({ stats: counts });
          const statsEvent = data?.featuredRegistrationEvent || data?.activeHackathon;
          if (statsEvent) {
            setFeaturedEvent((prev: any) => prev || statsEvent);
          }
        }
      } catch {
        if (!controller.signal.aborted) setStatsError(true);
      }
    };
    void loadStats();
    const interval = setInterval(() => void loadStats(), 60000);
    return () => {
      controller.abort();
      clearInterval(interval);
    };
  }, [BASE, statsRefresh]);

  const formatCount = (value: number | null) =>
    value === null ? (statsError ? "—" : "…") : value.toLocaleString();

  useEffect(() => {
    const controller = new AbortController();
    const wakeNotice = setTimeout(() => setEventSlow(true), 3500);
    setLoading(prev => prev && !featuredEvent);
    setEventError(false);
    setEventSlow(false);

    const resolveEvent = async () => {
      try {
        const res = await getWithColdStartRetry<any>(`${BASE}/hackathons/featured`, controller.signal);
        if (res.status !== 204 && res.data && typeof res.data === 'object' && res.data.id) {
          return res.data;
        }
      } catch (error: any) {
        if (controller.signal.aborted) throw error;
        if (error?.response?.status !== 404) throw error;
      }
      const listRes = await getWithColdStartRetry<any[]>(`${BASE}/hackathons`, controller.signal);
      return pickFallbackHackathon(listRes.data);
    };

    resolveEvent()
      .then(async resolvedEvent => {
        if (controller.signal.aborted) return;
        if (resolvedEvent) {
          setFeaturedEvent(resolvedEvent);
          writeHomeCache({ featuredEvent: resolvedEvent });
          try {
            const pr = await getWithColdStartRetry<any>(`${BASE}/hackathons/${resolvedEvent.id}/problems`, controller.signal);
            if (!controller.signal.aborted) {
              const topProblems = (pr.data || []).slice(0, 3);
              setProblems(topProblems);
              writeHomeCache({ problems: topProblems });
            }
          } catch {
            // The event countdown remains available when optional problem previews are unavailable.
          }
        } else {
          setFeaturedEvent(null);
        }
      })
      .catch((error: any) => {
        if (controller.signal.aborted) return;
        if (error?.response?.status === 404) setFeaturedEvent(null);
        else setEventError(true);
      })
      .finally(() => {
        clearTimeout(wakeNotice);
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      clearTimeout(wakeNotice);
      controller.abort();
    };
  }, [BASE, eventRefresh]);

  useEffect(() => {
    if (eventError && !featuredEvent) setTimeLeft("SERVER WAKING UP");
  }, [eventError, featuredEvent]);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const registrationState = featuredEvent?.registrationWindowState || (featuredEvent ? getRegistrationWindowState(featuredEvent) : undefined);
    const isAcceptingRegistrations = registrationState === 'open';
    const isUpcomingRegistration = registrationState === 'not_started';
    const eventEndMs = featuredEvent?.endDate ? new Date(featuredEvent.endDate).getTime() : NaN;
    const countdownTarget = isAcceptingRegistrations
      ? (featuredEvent?.registrationCutoff || featuredEvent?.registrationEnd)
      : isUpcomingRegistration
        ? featuredEvent?.registrationStart
        : (Number.isFinite(eventEndMs) && eventEndMs > Date.now() ? featuredEvent.endDate : null);

    const updateCountdown = () => {
      if (!countdownTarget) {
        setTimeLeft(featuredEvent ? "EVENT CONCLUDED" : "--:--:--");
        return;
      }
      const end = new Date(countdownTarget).getTime();
      const dis = end - Date.now();
      if (dis < 0) {
        setTimeLeft("ACCESS CONCLUDED");
      } else {
        const d = Math.floor(dis / (1000 * 60 * 60 * 24));
        const h = Math.floor((dis % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
        const m = Math.floor((dis % (1000 * 60 * 60)) / (1000 * 60));
        const s = Math.floor((dis % (1000 * 60)) / 1000);
        setTimeLeft(`${d}d ${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`);
      }
    };

    updateCountdown();
    if (countdownTarget) {
      timer = setInterval(updateCountdown, 1000);
    }
    return () => {
      if (timer) clearInterval(timer);
    };
  }, [featuredEvent]);

  return (
    <div className="min-h-screen bg-background text-on-background">
      {/*TopNavBar Refactored to Root*/}
      {/*Hero Section*/}
      <section className="relative min-h-[819px] flex items-center justify-center pt-section-gap pb-section-gap overflow-hidden bg-surface-container-lowest">
        <div className="absolute inset-0 opacity-10 pointer-events-none" style={{ backgroundImage: "radial-gradient(#000 1px, transparent 1px)", backgroundSize: "20px 20px" }}></div>
        <div className="w-full max-w-[1200px] mx-auto px-4 sm:px-gutter relative z-10 grid md:grid-cols-2 gap-12 items-center">
          <div className="flex flex-col gap-6 min-w-0">
            <div className="inline-flex items-center gap-2.5 bg-deep-navy text-pure-white px-4 py-1.5 font-label-bold text-label-bold w-max max-w-full brutal-border transform -rotate-2">
              <img src="/codesrijan-icon.png" alt="CodeSrijan Logo" className="w-5 h-5 object-contain" />
              <span>The Ultimate Developer Hackathon</span>
            </div>
            <h1 className="font-display-lg text-display-lg text-stark-black uppercase leading-none">
              Build.<br />
              <span className="text-electric-blue">Break.</span><br />
              Innovate.
            </h1>
            <p className="font-body-lg text-body-lg text-on-surface-variant max-w-md">
              Join CodeSrijan for 48 hours of intense coding, networking, and building the future. Ready to make your mark?
            </p>
            <div className="flex flex-wrap gap-4 mt-4">
              <Link to={currentUser ? "/dashboard" : "/register"} className="bg-electric-blue text-pure-white font-label-bold text-label-bold px-6 py-4 md:px-8 brutal-border brutal-shadow brutal-shadow-hover transition-all duration-200 text-base md:text-lg flex items-center justify-center gap-2 hover:-translate-y-1 flex-1 min-w-[200px]">
                Start Building <span className="material-symbols-outlined font-bold">arrow_forward</span>
              </Link>
              <Link to="/timeline" className="bg-surface-container text-stark-black font-label-bold text-label-bold px-6 py-4 md:px-8 brutal-border brutal-shadow brutal-shadow-hover transition-all duration-200 text-base md:text-lg flex items-center justify-center gap-2 hover:-translate-y-1 flex-1 min-w-[200px]">
                View Schedule
              </Link>
            </div>
          </div>
          <div className="relative hidden md:block">
            <div className="absolute inset-0 bg-primary-fixed-dim transform rotate-6 brutal-border"></div>
            <div className="relative bg-pure-white p-card-padding brutal-border brutal-shadow-lg transform -rotate-3 z-10 h-full flex flex-col justify-between min-h-[400px]">
              <div className="flex justify-between items-start border-b-2 border-stark-black pb-4 mb-4">
                <div>
                  <p className="font-label-bold text-label-bold text-on-surface-variant">
                    {featuredEvent?.registrationWindowState === 'open'
                      ? 'Registration Closes In'
                      : featuredEvent?.registrationWindowState === 'not_started' ? 'Registration Opens In' : 'Next Event In'}
                  </p>
                  <h3 className="font-headline-lg text-headline-lg text-deep-navy">
                    {loading ? "Loading schedule..." : timeLeft}
                  </h3>
                </div>
                <span className="material-symbols-outlined text-4xl text-electric-blue">timer</span>
              </div>
              <div className="flex-grow flex items-center justify-center">
                <img className="w-full h-auto max-h-[250px] object-contain" data-alt="A stylized, flat-design illustration of a diverse group of young developers working intensely around a cluttered table with laptops. The illustration uses bold black outlines and a vibrant palette of deep navy, electric blue, and crisp white to match a modern, high-energy hackathon aesthetic." src="https://lh3.googleusercontent.com/aida-public/AB6AXuAThiZ96bZmCOUnYVfaHFYmG-a3Q5QOog8xaZK_2znm1IrHVlMO_f2YYhyS5a6pk3aGFIxSG2OmmL16G9WCGfnWJA899_CMjVgBT5dpHd_OY3sqkVlaVo_6Q6KEB9ElyI-m6pO92rmtDlpdkaT2CS9vxzJdGnCGVURSL6Xhgw_NWXA65CM9FUIxCcORGwLDHu7I03rhwOQK_rEaysg4jSZ-86pgLK6_63PDtXWvA4FCCge5Uw34MKA6" />
              </div>
              <div className="mt-4 pt-4 border-t-2 border-stark-black flex justify-between items-center">
                <span className="font-label-bold text-label-bold bg-secondary-fixed text-on-secondary-fixed px-3 py-1 rounded-full">
                  {(featuredEvent?.category || featuredEvent?.slug || featuredEvent?.theme || 'General Innovation').replace(/^#/, '')}
                </span>
                <span className="font-label-bold text-label-bold text-stark-black">{featuredEvent?.venue || 'Online & Offline'}</span>
              </div>
              {(eventError || eventSlow) && (
                <p role="status" className="mt-3 border-t-2 border-black pt-3 text-sm font-mono">
                  {loading ? "Event service is waking up. Retrying automatically." : "Event details are unavailable right now."}
                  <button type="button" onClick={() => setEventRefresh(value => value + 1)} className="ml-2 underline font-bold">Retry now</button>
                </p>
              )}
            </div>
          </div>
        </div>
      </section>
      {/*Ticker*/}
      <div className="ticker-wrap font-headline-lg text-headline-lg uppercase italic tracking-wider">
        <div className="ticker">
          BIGGEST HACKATHON • STUDENT RUN • BIGGEST HACKATHON • STUDENT RUN • BIGGEST HACKATHON • STUDENT RUN • BIGGEST HACKATHON • STUDENT RUN • BIGGEST HACKATHON • STUDENT RUN •
        </div>
      </div>
      {/*Stats Section*/}
      <section className="py-section-gap bg-surface-container px-gutter">
        <div className="max-w-[1200px] mx-auto">
          <h2 className="font-headline-xl text-headline-xl text-center text-stark-black mb-12 uppercase">The Impact</h2>
          <p role="status" className="text-center font-mono text-sm mb-6">
            {statsError ? "Live counts are unavailable. Previously loaded counts may be out of date." : "Live platform counts · refreshed every minute"}
            {statsError && <button type="button" onClick={() => setStatsRefresh(value => value + 1)} className="ml-2 underline font-bold">Retry</button>}
          </p>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-6">
            {/*Stat 1*/}
            <div className="bg-pure-white p-6 brutal-border brutal-shadow text-center hover:-translate-y-2 transition-transform duration-300">
              <span className="material-symbols-outlined text-4xl text-electric-blue mb-4 block" style={{ fontVariationSettings: "'FILL' 1" }}>groups</span>
              <h3 className="font-display-lg text-display-lg text-stark-black leading-none mb-2">{formatCount(stats.hackersCount)}</h3>
              <p className="font-label-bold text-label-bold text-on-surface-variant uppercase">Hackers</p>
            </div>
            {/*Stat 2*/}
            <div className="bg-pure-white p-6 brutal-border brutal-shadow text-center hover:-translate-y-2 transition-transform duration-300">
              <span className="material-symbols-outlined text-4xl text-electric-blue mb-4 block" style={{ fontVariationSettings: "'FILL' 1" }}>rocket_launch</span>
              <h3 className="font-display-lg text-display-lg text-stark-black leading-none mb-2">{formatCount(stats.projectsCount)}</h3>
              <p className="font-label-bold text-label-bold text-on-surface-variant uppercase">Projects</p>
            </div>
            {/*Stat 3*/}
            <div className="bg-pure-white p-6 brutal-border brutal-shadow text-center hover:-translate-y-2 transition-transform duration-300">
              <span className="material-symbols-outlined text-4xl text-electric-blue mb-4 block" style={{ fontVariationSettings: "'FILL' 1" }}>assignment</span>
              <h3 className="font-display-lg text-display-lg text-stark-black leading-none mb-2">{formatCount(stats.registrationsCount)}</h3>
              <p className="font-label-bold text-label-bold text-on-surface-variant uppercase">Registrations</p>
            </div>
            {/*Stat 4*/}
            <div className="bg-pure-white p-6 brutal-border brutal-shadow text-center hover:-translate-y-2 transition-transform duration-300">
              <span className="material-symbols-outlined text-4xl text-electric-blue mb-4 block" style={{ fontVariationSettings: "'FILL' 1" }}>school</span>
              <h3 className="font-display-lg text-display-lg text-stark-black leading-none mb-2">{formatCount(stats.collegesCount)}</h3>
              <p className="font-label-bold text-label-bold text-on-surface-variant uppercase">Colleges</p>
            </div>
          </div>
        </div>
      </section>

      {/* Problems Highlight */}
      {problems.length > 0 && (
        <section className="py-section-gap bg-stark-black px-gutter border-t-4 border-electric-blue">
          <div className="max-w-[1200px] mx-auto text-pure-white">
            <div className="flex justify-between items-end mb-12 border-b-2 border-surface-variant pb-4">
              <div>
                <h2 className="font-display-lg text-4xl uppercase text-pure-white mb-2">Live Objective Matrices</h2>
                <p className="font-mono text-electric-blue uppercase tracking-widest text-sm">Top 3 published targets for the active assignment</p>
              </div>
              <Link to="/problems" className="hidden md:flex bg-electric-blue text-pure-white px-6 py-3 font-label-bold uppercase border-2 border-transparent brutal-hover hover:-translate-y-1 items-center gap-2">
                ALL DIRECTIVES <span className="material-symbols-outlined text-sm">open_in_new</span>
              </Link>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
              {problems.map(prob => (
                <div key={prob.id} className="bg-pure-white border-4 border-stark-black p-6 hover:border-electric-blue hover:-translate-y-1 transition-all duration-200 brutal-shadow flex flex-col justify-between group">
                  <div>
                    <span className="inline-block bg-electric-blue text-pure-white px-2.5 py-1 text-xs font-mono font-bold uppercase mb-4 tracking-wider">{prob.domain || prob.category}</span>
                    <h3 className="font-headline-sm uppercase text-stark-black font-black mb-3 line-clamp-2 leading-tight tracking-tight text-xl">{prob.title}</h3>
                    <p className="font-mono text-xs sm:text-sm text-zinc-800 font-medium line-clamp-3 mb-6 leading-relaxed">{prob.description}</p>
                  </div>
                  <Link to="/problems" className="font-label-bold text-electric-blue hover:text-stark-black uppercase text-sm flex items-center gap-2 group/link w-fit font-bold tracking-wider">
                    EXPLORE PARAMETERS <span className="material-symbols-outlined transition-transform group-hover/link:translate-x-1">arrow_forward</span>
                  </Link>
                </div>
              ))}
            </div>

            <Link to="/problems" className="md:hidden mt-8 w-full bg-electric-blue text-pure-white px-6 py-4 font-label-bold uppercase border-2 border-transparent brutal-hover text-center block">
              VIEW ALL DIRECTIVES
            </Link>
          </div>
        </section>
      )}

      {/*Footer*/}
    </div>
  );
}
