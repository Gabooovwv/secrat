import "server-only";
import { createSecrat } from "secrat";

export const monitor = createSecrat({
  endpoint: process.env.SECRAT_ENDPOINT,
  apiKey: process.env.SECRAT_API_KEY,
});
