# Secrat

A Secrat a saját szervereden összesíti az oldalmegtekintéseket, naplózza a belépési kísérleteket, és a fiók létrehozása előtt ellenőrzi az AI-regisztráció szabályát. TypeScript-típusokkal, ESM és CommonJS formátumban érkezik. Kötelező futásidejű függősége nincs. Az Angular- és Vue-belépési pontok a fogadó alkalmazás saját `@angular/core` vagy `vue` csomagját használják.

**Alapból a felismert AI-k regisztrációját tiltja.** Az osztályozás becslés. Az azonosítóit elrejtő automatizált böngésző embernek tűnhet. A csomag a normál hitelesítést és a visszaélések elleni védelmet az alkalmazásra bízza.

## Kipróbálás

A forráskönyvtárban Node.js 18 vagy újabb verzióval futtasd a következőket.

```sh
npm ci
npm test
npm start
```

Nyisd meg a [helyi demót](http://127.0.0.1:4173). Válassz AI-ügynököt, próbálj regisztrálni, kapcsold be az **AI-regisztráció** opciót és ismételd meg a próbát. A naplóban mindkét döntést látni fogod. A demó valódi böngészős oldalmegtekintést mér, a többi műveletet szimulálja. Csak a helyi gépen figyel. A kapcsoló a demó szerverét állítja át.

A fogadó alkalmazás könyvtárában telepítsd a csomagot az npm-ről.

```sh
npm install secrat
```

## 1. Szerver

Hozz létre egy példányt a szerver indulásakor. Ugyanezt használd minden útvonalon. A `secrat` importot tartsd a szerveren, a böngészőben a `secrat/browser` modult használd.

```ts
// lib/monitor.ts
import { createSecrat } from "secrat"

export const monitor = createSecrat({
  allowAIRegistration: process.env.ALLOW_AI_REGISTRATION === "true",
  historyLimit: 200,
  onEvent(event) {
    console.info(JSON.stringify(event))
  },
})
```

### Express / Node

Az `app` a meglévő Express alkalmazásod, a `login`, `register` és `renderHtml` a saját útvonalkezelőid. A regisztrációs ellenőrzés minden fióklétrehozó művelet elé kerüljön.

```ts
import { monitor } from "./lib/monitor.js"

app.post("/api/secrat", monitor.middleware("collect"))
app.post("/api/login", monitor.middleware("login"), login)
app.post("/api/register", monitor.middleware("registration"), register)

// Csak a HTML-oldalakat kiszolgáló útvonalakon.
app.get(["/", "/pricing", "/account"], monitor.middleware("page"), renderHtml)
```

A `page` kezeli a közvetlen GET kéréseket, köztük a JavaScriptet nem futtató robotokat. Kihagyja a HEAD, az ismert előtöltési és az RSC kéréseket. A statikus fájlok és API-k útvonalaira ne tedd rá. Ha a szerver így méri a kezdeti betöltést, a böngészőben használd a `trackInitial: false` beállítást.

### Next.js App Router / Fetch API

Minden `POST` export külön fájlba kerül. A `login` és a `register` a saját, `Response` objektumot visszaadó függvényed.

```ts
// app/api/secrat/route.ts
import { monitor } from "@/lib/monitor"
export const POST = monitor.collect
```

```ts
// app/api/login/route.ts
import { monitor } from "@/lib/monitor"
import { login } from "@/lib/auth"
export const POST = monitor.wrap("login", login)
```

```ts
// app/api/register/route.ts
import { monitor } from "@/lib/monitor"
import { register } from "@/lib/auth"
export const POST = monitor.wrap("registration", register)
```

A JavaScript nélküli kérésekhez a [Next.js proxy](https://nextjs.org/docs/app/api-reference/file-conventions/proxy) szintjén is mérhetsz. Az alábbi Next.js 16 példa a felsorolt HTML-útvonalakra vonatkozik. Igazítsd a listát a saját oldalaidhoz. Ha már van proxyd, a meglévő kezelőt csomagold be.

```ts
// proxy.ts
import { NextResponse } from "next/server"
import { monitor } from "@/lib/monitor"

export const proxy = monitor.wrap("page", () => NextResponse.next())
export const config = { matcher: ["/", "/pricing", "/account/:path*"] }
```

Külön folyamatokban futó proxy, útvonalak és szerver nélküli függvények esetén közös naplóba továbbítsd az eseményeket. A memóriabeli számlálók példányonként külön élnek.

## 2. Böngésző

A gyökérkomponensben indítsd egyszer. A visszaadott függvény leállítja a figyelést. A példák feltételezik, hogy a szerver már méri az első HTML-kérést. Ha csak kliensoldali mérést használsz, hívd a `startTracking()` függvényt opciók nélkül. Ilyenkor a JavaScriptet kihagyó kliensek kimaradnak.

### React és Next.js

A `<TrafficMonitor />` komponenst egyszer helyezd el a fő elrendezésben.

```tsx
"use client"
import { useEffect } from "react"
import { startTracking } from "secrat/browser"

export function TrafficMonitor() {
  useEffect(() => startTracking({ trackInitial: false }), [])
  return null
}
```

### Angular

Angular 20 vagy újabb alkalmazásban a `provideSecratTracking` providert vedd fel az alkalmazás konfigurációjába. SSR esetén a szerveren hatástalan, a böngészős induláskor elindul.

```ts
// app.config.ts
import { ApplicationConfig } from "@angular/core"
import { provideRouter } from "@angular/router"
import { provideSecratTracking } from "secrat/angular"
import { routes } from "./app.routes"

export const appConfig: ApplicationConfig = {
  providers: [
    provideRouter(routes),
    provideSecratTracking({ trackInitial: false }),
  ],
}
```

### Vue

Vue 3 alkalmazásban a plugint egyszer telepítsd. Nuxt vagy más SSR esetén a gyökérkomponensben a `useSecratTracking()` composable-t használd, mert az a böngészős mount után indul.

```ts
// main.ts
import { createApp } from "vue"
import { secratPlugin } from "secrat/vue"
import App from "./App.vue"

createApp(App).use(secratPlugin({ trackInitial: false })).mount("#app")
```

```vue
<script setup lang="ts">
import { useSecratTracking } from "secrat/vue"

useSecratTracking({ trackInitial: false })
</script>
```

### Egyszerű JavaScript

```js
import { startTracking } from "secrat/browser"

const stop = startTracking({
  endpoint: "/api/secrat",
  trackInitial: true,
  hashRouting: false,
  onError: () => console.warn("Az oldalmegtekintés küldése sikertelen."),
})
// A figyelés leállításához hívd meg a stop() függvényt.
```

A kliens a `pushState`, `replaceState` és `popstate` útvonalváltozásait figyeli. Azonos útvonalon a keresési paraméterek változása nem növeli a számlálót. A `hashRouting: true` a töredékazonosító változását is figyeli. Szerveroldali renderelés során az indítás hatástalan.

## 3. Belépés és regisztráció

A `login` adapter a HTTP-válaszból becsül. A 2xx sikeres, a 4xx sikertelen, az átirányítás, az 5xx, a megszakított kapcsolat vagy a kivétel ismeretlen eredmény. Ha az API hibára is 200-at küld, többfaktoros belépést használ, vagy átirányít, a végleges eredménynél hívd meg a `recordLogin` metódust. Ugyanazt a próbálkozást csak egy helyen naplózd.

```ts
// A szerveroldali hitelesítés végén
if (user) {
  monitor.recordLogin(request, "success", user.internalId)
} else {
  monitor.recordLogin(request, "failure")
}
```

Az opcionális `accountId` értékeként csak belső, nem titkos azonosítót adj meg. A csomag 1–64 karakteres, angol betűkből, számokból, kötőjelből és aláhúzásból álló szöveget fogad el. Minden más formátumot kihagy a naplóból.

Ha nincs útvonaladaptered, a saját szerveroldali kódodban alkalmazd a szabályt az adatbázisba írás előtt. A `checkRegistration` minden hívása egy döntést naplóz.

```ts
if (!monitor.checkRegistration(request)) {
  return new Response(null, { status: 403 })
}
return register(request)
```

A `monitor.setAllowAIRegistration(true)` az aktuális példányon engedélyezi a felismert AI-k regisztrációját. A `false` visszakapcsolja a tiltást. A többi kategória és a már létező fiókok belépése változatlan. Az engedélyezett döntés után is futtass le minden szokásos ellenőrzést. Több szerver esetén közös konfigurációból frissítsd a szabályt minden példányon. A kapcsolót csak jogosult adminisztrátor érhesse el.

## 4. Jelentés és adatkezelés

```ts
const { traffic, logins, registrations, deliveryErrors } = monitor.report()
const recent = monitor.events()
const lastLogins = recent.filter(event => event.type === "login")
```

| Adat | Jelentés |
| --- | --- |
| `traffic` | Oldalmegtekintések száma összesen és az `ai`, `human`, `bot`, `unknown` kategóriákban. Egy látogató több megtekintést is adhat. |
| `logins` | Az összes belépési kísérlet, valamint a `success`, `failure`, `unknown` eredmények száma. |
| `registrations` | Az `allowed` és `blocked` döntések száma. A ténylegesen létrehozott fiókokat az alkalmazás ismeri. |
| `events()` | Alapból az utolsó 200 esemény, időrendben. A `historyLimit: 0` kikapcsolja a memóriabeli naplót. |
| `onEvent` | Opcionális függvény minden eseményhez. A `deliveryErrors` a jelzett szinkron vagy aszinkron továbbítási hibákat számolja. |

A helyi előzmények és számlálók újraindításkor törlődnek. Tartós naplóhoz kösd az `onEvent` függvényt a saját naplógyűjtődhöz. Az eseményküldés nem várja meg az aszinkron mentést, és nem próbálkozik újra. Ha garantált kézbesítés kell, a fogadó alkalmazásban gondoskodj a tartós sorba állításról. Az összesítést és az eseményeket csak védett adminisztrációs felületen tedd elérhetővé.

A böngésző üres POST kérést küld azonos eredetű végpontra, `x-secrat-view` jelzéssel. A csomag nem olvas űrlapmezőket, nem küld sütit, oldalútvonalat vagy hivatkozó URL-t, és nem naplóz nyers fejlécet, IP-címet, jelszót vagy tokent. A saját webszervered hozzáférési naplóit külön állítsd be. A belépési adatok kezelésénél lásd az [OWASP naplózási útmutatóját](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html).

A nyilvános gyűjtő kizárólag oldalmegtekintést fogad. A számlálók mesterségesen növelhetők, ezért állíts be forgalomkorlátot a végpontra. A belépések és regisztrációk eredményét kizárólag szerveroldali kód rögzíti.

## A felismerés korlátai

A `classify(request)` naplózás nélkül adja vissza a `visitor`, `signal` és az opcionális `agent` mezőt. Az AI-címke a kérést küldő ügynökre vonatkozik. A ChatGPT-ből egy linkre kattintó ember böngészője ettől még emberi forgalomként jelenhet meg.

A beépített szabályok többek között az [OpenAI](https://developers.openai.com/api/docs/bots), az [Anthropic](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler), a [Perplexity](https://docs.perplexity.ai/docs/resources/perplexity-crawlers) és a [Google](https://developers.google.com/crawling/docs/crawlers-fetchers/google-user-triggered-fetchers) ismert azonosítóit keresik. Az ismert általános robotok és a böngésző által jelzett WebDriver külön `bot` kategóriába kerülnek. A `human` böngészőre utaló jelet jelent. Hiányos információnál az eredmény `unknown`.

A `User-Agent` és a `Signature-Agent` fejléc önmagában hamisítható. A csomag aláírást nem ellenőriz. Ha a saját infrastruktúrád már [ellenőrizte az ügynököt](https://developers.openai.com/commerce/agent-access), a `createSecrat({ isAI: request => ... })` szinkron visszahívásban további kéréseket jelölhetsz AI-ként. Csak megbízható szerveroldali forrást használj ehhez.
