// Cloud client. If VITE_API_URL is set at build time, plans come from the
// Step Functions pipeline (CP-SAT solver + 200 simulated nights in parallel).
// Without it, or if the call fails, the app plans locally in the browser.

import type { Metrics, Plan, Weather } from '../../engine/types';

export const API_URL: string = (import.meta as unknown as { env: Record<string, string> }).env?.VITE_API_URL ?? '';

export interface CloudPlanRequest {
  scenarioSeed: number;
  heaterBudget: number;
  kanaat: Record<string, boolean>;
  city: string;
  date: string;
  nights: number;
}

export interface NightSummary {
  label: string;
  nights: number;
  avg: Partial<Record<keyof Metrics, number>>;
  /** Share of nights with no bujurg above 30 cold minutes. */
  pNoColdElder: number;
}

export interface CloudPlanResult {
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  plan?: Plan;
  weather?: Weather;
  summaries?: NightSummary[];
  solveMs?: number;
  /** Which planner won in simulation: 'heuristic' or 'cpsat'. */
  winner?: string;
  error?: string;
}

async function http<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

export async function fetchWeather(city: string, date: string): Promise<Weather | null> {
  if (!API_URL) return null;
  try {
    return await http<Weather>(`/weather?city=${encodeURIComponent(city)}&date=${date}`);
  } catch {
    return null;
  }
}

export async function cloudPlan(req: CloudPlanRequest, onTick: (s: string) => void): Promise<CloudPlanResult | null> {
  if (!API_URL) return null;
  try {
    const { planId } = await http<{ planId: string }>('/plans', { method: 'POST', body: JSON.stringify(req) });
    const t0 = Date.now();
    while (Date.now() - t0 < 120_000) {
      await new Promise((r) => setTimeout(r, 1500));
      const r = await http<CloudPlanResult>(`/plans/${planId}`);
      onTick(`Cloud: ${r.status.toLowerCase()} · ${Math.round((Date.now() - t0) / 1000)} s`);
      if (r.status !== 'RUNNING') return r;
    }
    return null;
  } catch (e) {
    onTick(`Cloud nahi mila (${(e as Error).message.slice(0, 60)}); local plan bana rahe hain`);
    return null;
  }
}
