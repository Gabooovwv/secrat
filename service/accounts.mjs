import { randomBytes, createHash, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { readFile } from "node:fs/promises";

export const digest = value => createHash("sha256").update(value).digest();
export const token = () => randomBytes(32).toString("base64url");
const derive = promisify(scrypt);

export function credentials({ email, password }) {
  if (typeof email !== "string" || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof password !== "string" || password.length < 12 || password.length > 256) return null;
  return { email: email.toLowerCase(), password };
}

async function hash(password, salt) {
  return derive(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
}

export async function register(db, { email, password }) {
  const salt = randomBytes(16).toString("hex");
  const key = await hash(password, salt);
  const { rows } = await db.query(
    `INSERT INTO accounts (email, password_hash) VALUES ($1,$2)
     ON CONFLICT DO NOTHING RETURNING id, email`, [email, `${salt}:${key.toString("hex")}`]);
  return rows[0];
}

export async function login(db, { email, password }) {
  const { rows: [account] } = await db.query("SELECT id, email, password_hash FROM accounts WHERE email=$1", [email]);
  const [salt, expected] = account?.password_hash.split(":") ?? ["", ""];
  const actual = await hash(password, salt);
  if (account && timingSafeEqual(actual, Buffer.from(expected, "hex"))) {
    return { id: account.id, email: account.email };
  }
}

export async function initialize(pool, bootstrap) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    // Serialize first-run schema creation and administrator bootstrap across replicas.
    await db.query("SELECT pg_advisory_xact_lock(731309)");
    await db.query(await readFile(new URL("./schema.sql", import.meta.url), "utf8"));
    if (!(await db.query("SELECT 1 FROM accounts LIMIT 1")).rowCount) {
      const admin = credentials(bootstrap);
      if (!admin) throw new Error("First start requires SECRAT_ADMIN_EMAIL and a 12–256 character SECRAT_ADMIN_PASSWORD");
      await register(db, admin);
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

export async function createSession(db, accountId) {
  const session = token();
  await db.query("DELETE FROM sessions WHERE expires_at <= now()");
  await db.query("INSERT INTO sessions (digest,account_id) VALUES ($1,$2)", [digest(session), accountId]);
  return session;
}

export async function sessionAccount(db, cookie) {
  const session = /(?:^|;\s*)secrat_session=([\w-]{43})(?:;|$)/.exec(cookie ?? "")?.[1];
  if (!session) return;
  const { rows } = await db.query(
    `SELECT a.id, a.email, s.digest FROM sessions s JOIN accounts a ON a.id=s.account_id
     WHERE s.digest=$1 AND s.expires_at > now()`, [digest(session)]);
  return rows[0];
}
