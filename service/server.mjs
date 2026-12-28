import pg from "pg";
import { initialize } from "./accounts.mjs";
import { createApp } from "./app.mjs";

const env = process.env;
const pool = new pg.Pool({ connectionTimeoutMillis: 5000, statement_timeout: 10_000 });
pool.on("error", error => console.error("Secrat database connection lost", error.code));
const app = createApp(pool, {
  origin: env.SECRAT_ORIGIN ?? "http://127.0.0.1:4180",
  registration: env.SECRAT_REGISTRATION === "true",
});

try {
  await initialize(pool, { email: env.SECRAT_ADMIN_EMAIL, password: env.SECRAT_ADMIN_PASSWORD });
  app.listen(Number(env.PORT ?? 4180), env.HOST ?? "127.0.0.1", () => console.log("Secrat service ready"));
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.once(signal, () => app.close(() => pool.end()));
  }
} catch (error) {
  await pool.end();
  throw error;
}
