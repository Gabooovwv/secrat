"use client";

import Link from "next/link";
import { useState } from "react";
import { actions, simulate } from "../../shared/actions";

export default function Home() {
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(id) {
    setBusy(true);
    setResult(await simulate(id));
    setBusy(false);
  }
  return (
    <>
      <h1>Test your integration</h1>
      <p>The server counts the first page view. Follow the link to send a browser view.</p>
      <Link href="/about">Test navigation →</Link>
      <section>
        <h2>Authentication</h2>
        <p>These simulations use no passwords and create no accounts.</p>
        <div className="actions">
          {actions.map(({ id, label }) => (
            <button key={id} disabled={busy} onClick={() => run(id)}>{label}</button>
          ))}
        </div>
        <output>{busy ? "Sending…" : result || "Choose a scenario to see the result."}</output>
      </section>
    </>
  );
}
