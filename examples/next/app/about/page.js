import Link from "next/link";

export default function About() {
  return (
    <>
      <h1>Client-side navigation</h1>
      <p>Check your connected project for a browser page view. Only the server talks to Secrat.</p>
      <Link href="/">← Back to scenarios</Link>
    </>
  );
}
