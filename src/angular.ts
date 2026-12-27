import {
  DestroyRef,
  inject,
  makeEnvironmentProviders,
  provideAppInitializer,
  type EnvironmentProviders,
} from "@angular/core";
import { startTracking, type TrackingOptions } from "./browser.js";

export type { TrackingOptions } from "./browser.js";

/** Register once in the application providers. Safe during SSR. */
export function provideSecratTracking(options: TrackingOptions = {}): EnvironmentProviders {
  return makeEnvironmentProviders([
    provideAppInitializer(() => {
      inject(DestroyRef).onDestroy(startTracking(options));
    }),
  ]);
}
