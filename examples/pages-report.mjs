// Fixed, fictional data for public screenshots. Only the dashboard frontend runs.
const totals = [325, 264, 158, 191, 224, 309, 480, 718, 893, 1104, 912, 748,
  865, 990, 1196, 1410, 1272, 960, 730, 810, 1054, 847, 692, 439];
const ai = [82, 61, 43, 46, 70, 65, 92, 155, 201, 246, 187, 120,
  183, 197, 264, 371, 326, 202, 114, 136, 235, 141, 130, 89];
const sum = values => values.reduce((a, b) => a + b, 0);
const at = time => '2026-04-16T' + time + ':00.000Z';
const open = { incidentId: '4a209df1', timestamp: at('23:18'), rule: 'loginFailures',
  state: 'open', observed: 0.72, threshold: 0.6, baseline: null, samples: 50 };
const spike = { incidentId: '6efcf2b9', rule: 'ai', baseline: 76, threshold: 152, samples: 3 };

export const report = {
  traffic: { total: sum(totals), ai: sum(ai), human: sum(totals) - sum(ai) - 1095, bot: 822, unknown: 273 },
  logins: { total: 1248, success: 1164, failure: 78, unknown: 6 },
  registrations: { total: 316, allowed: 282, blocked: 34 },
  buckets: totals.map((total, i) => ({ total, ai: ai[i], start: at(String(i).padStart(2, '0') + ':00') })),
  agents: [
    { agent: 'GPTBot', views: 1836, logins: 12, registrations: 18 },
    { agent: 'ClaudeBot', views: 1227, logins: 11, registrations: 9 },
    { agent: 'ChatGPT-User', views: sum(ai) - 3063, logins: 5, registrations: 7 },
  ],
  events: [], lastEventAt: at('23:28'),
  security: {
    lastEventAt: at('23:28'), openCount: 1, open: [open],
    alerts: [open,
      { ...spike, state: 'recovered', timestamp: at('21:00'), observed: 106 },
      { ...spike, state: 'open', timestamp: at('20:00'), observed: 211 }],
    totals: { checked: 18470, denied: 62, wouldDeny: 41, limited: 28, peakScore: 85, recovered: 1, headerIssues: 3 },
    decisions: [], audit: [], headers: [], delivery: [{ channel: 'webhook', sent: 3, retries: 1, dropped: 0 }],
  },
};
