import { after } from "next/server";
import { monitor } from "../../../monitor";

export function POST(request) {
  const response = monitor.collect(request);
  after(() => monitor.flush());
  return response;
}
