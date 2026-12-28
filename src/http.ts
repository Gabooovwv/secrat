import { header, type RequestLike, type Classification } from "./classify.js";
import type { AccessDecision, SecurityAction } from "./policy.js";
import type { createSecurity } from "./security.js";
import type { LoginResult } from "./index.js";

export type Route = "page" | "login" | "registration";

function assertRoute(route: Route) {
  if (route !== "page" && route !== "login" && route !== "registration") {
    throw new TypeError("Unknown Secrat route");
  }
}

interface Hooks {
  page(request: RequestLike, label?: string, match?: Classification): void;
  collectBrowser(request: RequestLike): number;
  recordLogin(request: RequestLike, result: LoginResult, match?: Classification): void;
  checkRegistration(request: RequestLike): boolean;
}

export interface NodeResponse {
  statusCode: number;
  getHeader?(name: string): string | number | string[] | undefined;
  once(event: "finish" | "close", listener: () => void): unknown;
  setHeader(name: string, value: string): unknown;
  end(): unknown;
}

function resultFor(status: number): LoginResult {
  if (status >= 200 && status < 300) return "success";
  if (status >= 400 && status < 500) return "failure";
  return "unknown";
}

function isPage(request: RequestLike) {
  // Next.js can remove RSC and prefetch headers before invoking the proxy.
  // Document navigations still differ from the router's background fetches.
  const destination = header(request, "sec-fetch-dest");
  return request.method === "GET" &&
    (!destination || destination === "document" || destination === "iframe" || destination === "frame") &&
    !/\btext\/x-component\b/i.test(header(request, "accept")) &&
    !header(request, "next-router-prefetch") &&
    !header(request, "rsc") &&
    !/prefetch/i.test(header(request, "purpose") + header(request, "sec-purpose"));
}

export interface Guard {
  checkAccess(request: RequestLike, action: SecurityAction, label?: string): AccessDecision;
  inspect: ReturnType<typeof createSecurity>["inspect"];
  apiError(): void;
}

export function rejection(decision: AccessDecision) {
  return new Response(null, {
    status: decision.status,
    headers: decision.status === 429 ? { "Retry-After": String(decision.retryAfter) } : {},
  });
}

export function rejectNode(response: NodeResponse, decision: AccessDecision) {
  response.statusCode = decision.status;
  if (decision.status === 429) response.setHeader("Retry-After", String(decision.retryAfter));
  response.end();
}

export function inspectNode(guard: Guard | undefined, label: string | undefined, response: NodeResponse) {
  if (guard && label && response.getHeader) {
    response.once("finish", () => guard.inspect(label, name => response.getHeader!(name)));
  }
}

export function adapters(hooks: Hooks, guard?: Guard) {
  function collect(request: Request): Response {
    const decision = guard?.checkAccess(request, "collect");
    if (decision && !decision.allowed) return rejection(decision);
    const status = hooks.collectBrowser(request);
    return new Response(null, { status, headers: status === 405 ? { Allow: "POST" } : {} });
  }

  /** Wrap a Fetch API handler without consuming or copying its request or response body. */
  function wrap<R extends Request, A extends unknown[]>(
    route: Route,
    handler: (request: R, ...args: A) => Response | Promise<Response>,
    label?: string,
  ) {
    assertRoute(route);
    return async (request: R, ...args: A): Promise<Response> => {
      const decision = guard?.checkAccess(request, route, label);
      if (decision && !decision.allowed) return rejection(decision);
      if (!decision && route === "registration" && !hooks.checkRegistration(request)) {
        return new Response(null, { status: 403 });
      }
      if (route === "page" && isPage(request)) hooks.page(request, label, decision);
      let result: LoginResult = "unknown";
      try {
        const response = await handler(request, ...args);
        if (route === "login") result = resultFor(response.status);
        if (label) guard?.inspect(label, name => response.headers.get(name));
        return response;
      } finally {
        if (route === "login") hooks.recordLogin(request, result, decision);
      }
    };
  }

  function middleware(route: Route | "collect", label?: string) {
    if (route !== "collect") assertRoute(route);
    return (request: RequestLike, response: NodeResponse, next: () => void): void => {
      const decision = guard?.checkAccess(request, route, label);
      if (decision && !decision.allowed) return rejectNode(response, decision);
      if (route === "collect") {
        response.statusCode = hooks.collectBrowser(request);
        if (response.statusCode === 405) response.setHeader("Allow", "POST");
        response.end();
        return;
      }
      if (!decision && route === "registration" && !hooks.checkRegistration(request)) {
        response.statusCode = 403;
        response.end();
        return;
      }
      inspectNode(guard, label, response);
      if (route === "page" && isPage(request)) hooks.page(request, label, decision);
      if (route === "login") {
        let recorded = false;
        const record = (result: LoginResult) => {
          if (recorded) return;
          recorded = true;
          hooks.recordLogin(request, result, decision);
        };
        response.once("finish", () => record(resultFor(response.statusCode)));
        response.once("close", () => record("unknown"));
      }
      next();
    };
  }

  return { collect, wrap, middleware };
}
