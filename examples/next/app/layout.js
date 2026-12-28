import { Tracker } from "./tracker";
import "../../shared/style.css";

export const metadata = { title: "Secrat · Next.js example" };

export default function Layout({ children }) {
  return (
    <html lang="en">
      <body>
        <Tracker />
        <main>
          <header><strong>secrat</strong><span>Next.js</span></header>
          {children}
        </main>
      </body>
    </html>
  );
}
