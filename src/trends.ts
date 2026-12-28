import { agents, type AgentPurpose } from "./classify.js";
import type { SecratEvent } from "./index.js";

export function counters() {
  return {
    traffic: { total: 0, ai: 0, human: 0, bot: 0, unknown: 0 },
    logins: { total: 0, success: 0, failure: 0, unknown: 0 },
    registrations: { total: 0, allowed: 0, blocked: 0 },
  };
}

export function count(totals: ReturnType<typeof counters>, event: SecratEvent) {
  switch (event.type) {
    case "pageview":
      totals.traffic.total++;
      totals.traffic[event.visitor]++;
      break;
    case "login":
      totals.logins.total++;
      totals.logins[event.result]++;
      break;
    case "registration":
      totals.registrations.total++;
      totals.registrations[event.result]++;
  }
}

const limits = { hour: 24, day: 30, week: 12, month: 12 };
export type Period = keyof typeof limits;
const periods = Object.keys(limits) as Period[];
const day = 86_400_000;

// Consecutive UTC calendar units have consecutive indices, even for leap months.
function index(period: Period, date: Date) {
  switch (period) {
    case "hour": return Math.floor(date.getTime() / 3_600_000);
    case "day": return Math.floor(date.getTime() / day);
    case "week": return Math.floor((date.getTime() + 3 * day) / (7 * day)); // Monday
    case "month": return date.getUTCFullYear() * 12 + date.getUTCMonth();
  }
}

function boundary(period: Period, i: number) {
  switch (period) {
    case "hour": return i * 3_600_000;
    case "day": return i * day;
    case "week": return (i * 7 - 3) * day;
    case "month": return Date.UTC(Math.floor(i / 12), i % 12, 1);
  }
}

export interface AgentCounts {
  agent: string;
  provider: string;
  purpose: AgentPurpose;
  views: number;
  logins: number;
  registrations: number;
}

interface Slot {
  index: number;
  totals: ReturnType<typeof counters>;
  agents: Map<string, AgentCounts>;
}

export function createTrends(started: number) {
  const rings: Record<Period, Slot[]> = { hour: [], day: [], week: [], month: [] };

  function record(date: Date, event: SecratEvent) {
    for (const period of periods) {
      const i = index(period, date);
      const pos = i % limits[period];
      let slot = rings[period][pos];
      if (slot?.index !== i) {
        slot = { index: i, totals: counters(), agents: new Map() };
        rings[period][pos] = slot;
      }
      count(slot.totals, event);
      if (event.visitor !== "ai") continue;
      const agent = event.agent ?? "Unattributed";
      let row = slot.agents.get(agent);
      if (!row) {
        const [provider, purpose] = agents.get(agent) ?? ["Unknown", "unknown"];
        row = { agent, provider, purpose, views: 0, logins: 0, registrations: 0 };
        slot.agents.set(agent, row);
      }
      if (event.type === "pageview") row.views++;
      else if (event.type === "login") row.logins++;
      else row.registrations++;
    }
  }

  function read(period: Period, date: Date) {
    if (!periods.includes(period)) throw new TypeError("Invalid trend period");
    const last = index(period, date);
    const first = last - limits[period] + 1;
    const since = new Date(Math.max(started, boundary(period, first))).toISOString();
    const rows = new Map<string, AgentCounts>();
    const buckets = [];
    for (let i = first; i <= last; i++) {
      const slot = rings[period][i % limits[period]];
      const start = new Date(boundary(period, i)).toISOString();
      if (slot?.index !== i) {
        buckets.push({ start, ...counters() });
        continue;
      }
      const { traffic, logins, registrations } = slot.totals;
      buckets.push({ start, traffic: { ...traffic }, logins: { ...logins }, registrations: { ...registrations } });
      for (const row of slot.agents.values()) {
        const sum = rows.get(row.agent);
        if (!sum) rows.set(row.agent, { ...row });
        else {
          sum.views += row.views;
          sum.logins += row.logins;
          sum.registrations += row.registrations;
        }
      }
    }
    return { since, buckets, agents: [...rows.values()] };
  }

  return { record, read };
}
