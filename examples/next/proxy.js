import { NextResponse } from "next/server";
import { monitor } from "./monitor";

const track = monitor.wrap("page", () => NextResponse.next());

export async function proxy(request, event) {
  const response = await track(request);
  event.waitUntil(monitor.flush());
  return response;
}

export const config = { matcher: ["/", "/about"] };
