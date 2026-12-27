import { onMounted, onUnmounted, type Plugin } from "vue";
import { startTracking, type TrackingOptions } from "./browser.js";

export type { TrackingOptions } from "./browser.js";

/** Call from the root component setup. Safe during SSR. */
export function useSecratTracking(options: TrackingOptions = {}): void {
  let stop: (() => void) | undefined;
  onMounted(() => {
    stop = startTracking(options);
  });
  onUnmounted(() => {
    stop?.();
  });
}

/** Vue plugin for `app.use()`. Starts tracking in the browser. */
export function secratPlugin(options: TrackingOptions = {}): Plugin {
  return {
    install() {
      startTracking(options);
    },
  };
}
