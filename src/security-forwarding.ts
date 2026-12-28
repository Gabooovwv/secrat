import { createQueue, eventId } from "./forwarding.js";
import type { SecurityAlert } from "./alerts.js";
import type { AccessDecision } from "./policy.js";
import type { AuditRecord, SecurityOptions } from "./security.js";

export type HeaderResult = "ok" | "missing" | "unexpected";
export type DeliveryChannel = "callback" | "webhook";

// Keep the security stream independent of the v1 traffic queue. The allowlists
// here deliberately omit account IDs, raw headers, limit keys and destinations.
export function securityForwarding(config: SecurityOptions, endpoint: string | undefined,
  apiKey: string | undefined, now: () => number) {
  const { forward = true, forwardActorIds = false, mode = "monitor" } = config;
  if (typeof forward !== "boolean" || typeof forwardActorIds !== "boolean") {
    throw new TypeError("Expected boolean security forwarding options");
  }
  if (!forward || !endpoint) return;
  const queue = createQueue(endpoint, apiKey, "/v1/security", (event: object) => ({ id: eventId(), ...event }));
  const time = () => new Date(now()).toISOString();

  function decision(value: AccessDecision) {
    const { timestamp, action, visitor, agent, identity, status, wouldAllow, retryAfter, score, reasons } = value;
    queue.enqueue({ type: "decision", timestamp, mode, action, visitor, agent, identity, status,
      wouldAllow, retryAfter, score, reasons });
  }

  function audit({ timestamp, action, actorId, outcome }: AuditRecord) {
    queue.enqueue({ type: "audit", timestamp, action, outcome, ...(forwardActorIds ? { actorId } : {}) });
  }

  function header(label: string, name: string, result: HeaderResult) {
    queue.enqueue({ type: "header", timestamp: time(), label, name, result });
  }

  // Incidents are scoped to this monitor, even when several producers share one project.
  // Recovery carries the opening ID. It can arrive before an opening batch is retried.
  const incidents = new WeakMap<SecurityAlert, string>();
  function transition(alert: SecurityAlert, opening: SecurityAlert) {
    const { timestamp, state, rule, observed, baseline, threshold, samples } = alert;
    try {
      if (state === "open") incidents.set(opening, eventId());
      const incidentId = incidents.get(opening);
      if (!incidentId) return;
      incidents.set(alert, incidentId);
      queue.enqueue({ type: "alert", timestamp, incidentId, rule, state, observed, baseline, threshold, samples });
    } catch {
      // Failure to allocate an ID must not affect the local alert or the host action.
    }
  }

  function delivery(alert: SecurityAlert, channel: DeliveryChannel, sent: boolean, attempts: number) {
    const incidentId = incidents.get(alert);
    if (!incidentId) return;
    queue.enqueue({ type: "delivery", timestamp: time(), incidentId, state: alert.state, channel, sent, attempts });
  }
  return { decision, audit, header, transition, delivery, flush: queue.flush, report: queue.deliveryReport };
}

export type SecuritySink = ReturnType<typeof securityForwarding>;
