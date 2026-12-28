import "@angular/compiler";
import { Component, provideZonelessChangeDetection, signal } from "@angular/core";
import { bootstrapApplication } from "@angular/platform-browser";
import { provideRouter, RouterLink, RouterOutlet } from "@angular/router";
import { provideSecratTracking } from "secrat/angular";
import { actions, simulate } from "../shared/actions.js";

@Component({
  imports: [RouterLink],
  template: `
    <h1>Test your integration</h1>
    <p>The server counts the first page view. Follow the link to send a browser view.</p>
    <a routerLink="/about">Test navigation →</a>
    <section>
      <h2>Authentication</h2>
      <p>These simulations use no passwords and create no accounts.</p>
      <div class="actions">
        @for (action of actions; track action.id) {
          <button [disabled]="busy()" (click)="run(action.id)">{{ action.label }}</button>
        }
      </div>
      <output>{{ busy() ? "Sending…" : result() }}</output>
    </section>
  `,
})
class Home {
  actions = actions;
  busy = signal(false);
  result = signal("Choose a scenario to see the result.");

  async run(id: string) {
    this.busy.set(true);
    this.result.set(await simulate(id));
    this.busy.set(false);
  }
}

@Component({
  imports: [RouterLink],
  template: `
    <h1>Client-side navigation</h1>
    <p>Check your connected project for a browser page view. Only the server talks to Secrat.</p>
    <a routerLink="/">← Back to scenarios</a>
  `,
})
class About {}

@Component({
  selector: "secrat-app",
  imports: [RouterOutlet],
  template: `
    <main>
      <header><strong>secrat</strong><span>Angular</span></header>
      <router-outlet />
    </main>
  `,
})
class App {}

bootstrapApplication(App, {
  providers: [
    provideZonelessChangeDetection(),
    provideRouter([{ path: "", component: Home }, { path: "about", component: About }]),
    provideSecratTracking({ trackInitial: false }),
  ],
});
