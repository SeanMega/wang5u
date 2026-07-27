"use client";

import { useEffect } from "react";

export function PwaRegister() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;

    let registration: ServiceWorkerRegistration | undefined;
    let cancelled = false;

    const register = async () => {
      try {
        registration = await navigator.serviceWorker.register("/sw.js", {
          scope: "/",
          updateViaCache: "none",
        });
      } catch {
        // The application remains fully usable when service workers are blocked.
      }
    };

    const refreshRegistration = () => {
      if (!cancelled && document.visibilityState === "visible" && navigator.onLine) {
        void registration?.update();
      }
    };

    if (document.readyState === "complete") {
      void register();
    } else {
      window.addEventListener("load", register, { once: true });
    }
    document.addEventListener("visibilitychange", refreshRegistration);
    window.addEventListener("online", refreshRegistration);

    return () => {
      cancelled = true;
      window.removeEventListener("load", register);
      document.removeEventListener("visibilitychange", refreshRegistration);
      window.removeEventListener("online", refreshRegistration);
    };
  }, []);

  return null;
}
