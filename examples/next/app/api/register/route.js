import { after } from "next/server";
import { monitor } from "../../../monitor";

// Only allowed requests reach this handler. No account is created in the demo.
const register = monitor.wrap("registration", () => new Response(null, { status: 204 }));

export async function POST(request) {
  const visitor = request.headers.get("x-demo-scenario") === "ai"
    ? new Request(request.url, { method: "POST", headers: { "user-agent": "GPTBot" } })
    : request;
  const response = await register(visitor);
  after(() => monitor.flush());
  return response;
}
