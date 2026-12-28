import { header, type RequestLike } from "./classify.js";
import type { LoginResult } from "./index.js";

export type Route = "page" | "login" | "registration";

function assertRoute(route: Route) {
  if (route !== "page" && route !== "login" && route !== "registration") {
    throw new TypeError("Unknown Secrat route");
  }
}

interface Hooks {
  page(request: RequestLike, label?: string): void;
  collectBrowser(request: RequestLike): number;
  recordLogin(request: RequestLike, result: LoginResult): void;
  checkRegistration(request: RequestLike): boolean;
}

export interface NodeResponse {
  statusCode: number;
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

export function adapters(hooks: Hooks) {
  function collect(request: Request): Response {
    const status = hooks.collectBrowser(request);
    return new Response(null, { status, headers: status === 405 ? { Allow: "POST" } : {} });
  }

  /** Wrap a Fetch API handler without consuming or copying its request or response body. */
  function wrap<R extends Request, A extends unknown[]>(
    route: Route,
    handler: (request: R, ...args: A) => Response | Promise<Response>,
    pageLabel?: string,
  ) {
    assertRoute(route);
    return async (request: R, ...args: A): Promise<Response> => {
      if (route === "registration" && !hooks.checkRegistration(request)) {
        return new Response(null, { status: 403 });
      }
      if (route === "page" && isPage(request)) hooks.page(request, pageLabel);
      if (route !== "login") return handler(request, ...args);

      let result: LoginResult = "unknown";
      try {
        const response = await handler(request, ...args);
        result = resultFor(response.status);
        return response;
      } finally {
        hooks.recordLogin(request, result);
      }
    };
  }

  /** Mount on the corresponding route, before application handlers. */
  function middleware(route: Route | "collect", pageLabel?: string) {
    if (route !== "collect") assertRoute(route);
    return (request: RequestLike, response: NodeResponse, next: () => void): void => {
      if (route === "collect") {
        response.statusCode = hooks.collectBrowser(request);
        if (response.statusCode === 405) response.setHeader("Allow", "POST");
        response.end();
        return;
      }
      if (route === "registration" && !hooks.checkRegistration(request)) {
        response.statusCode = 403;
        response.end();
        return;
      }
      if (route === "page" && isPage(request)) hooks.page(request, pageLabel);
      if (route === "login") {
        let recorded = false;
        const record = (result: LoginResult) => {
          if (recorded) return;
          recorded = true;
          hooks.recordLogin(request, result);
        };
        response.once("finish", () => record(resultFor(response.statusCode)));
        response.once("close", () => record("unknown"));
      }
      next();
    };
  }

  return { collect, wrap, middleware };
}
