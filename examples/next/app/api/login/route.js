import { after } from "next/server";
import { monitor } from "../../../monitor";

// Substitute the real login handler in your app. Secrat observes the HTTP outcome.
const login = monitor.wrap("login", request =>
  new Response(null, { status: request.headers.get("x-demo-scenario") === "success" ? 204 : 401 })
);

export async function POST(request) {
  const response = await login(request);
  after(() => monitor.flush());
  return response;
}
