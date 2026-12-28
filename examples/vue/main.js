import { createApp, ref } from "vue/dist/vue.esm-bundler.js";
import { createRouter, createWebHistory } from "vue-router";
import { secratPlugin } from "secrat/vue";
import { actions, simulate } from "../shared/actions.js";

const Home = {
  setup() {
    const busy = ref(false);
    const result = ref("Choose a scenario to see the result.");
    async function run(id) {
      busy.value = true;
      result.value = await simulate(id);
      busy.value = false;
    }
    return { actions, busy, result, run };
  },
  template: `
    <h1>Test your integration</h1>
    <p>The server counts the first page view. Follow the link to send a browser view.</p>
    <router-link to="/about">Test navigation →</router-link>
    <section>
      <h2>Authentication</h2>
      <p>These simulations use no passwords and create no accounts.</p>
      <div class="actions">
        <button v-for="action in actions" :key="action.id" :disabled="busy" @click="run(action.id)">
          {{ action.label }}
        </button>
      </div>
      <output>{{ busy ? "Sending…" : result }}</output>
    </section>
  `,
};

const About = {
  template: `
    <h1>Client-side navigation</h1>
    <p>Check your connected project for a browser page view. Only the server talks to Secrat.</p>
    <router-link to="/">← Back to scenarios</router-link>
  `,
};

const router = createRouter({
  history: createWebHistory(),
  routes: [{ path: "/", component: Home }, { path: "/about", component: About }],
});
const app = createApp({
  template: `
    <main>
      <header><strong>secrat</strong><span>Vue</span></header>
      <router-view />
    </main>
  `,
});
app.use(router);
app.use(secratPlugin({ trackInitial: false }));
app.mount("secrat-app");
