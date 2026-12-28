"use client";

import { useEffect } from "react";
import { startTracking } from "secrat/browser";

export function Tracker() {
  useEffect(() => startTracking({ trackInitial: false }), []);
  return null;
}
