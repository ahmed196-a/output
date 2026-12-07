"use client";

import { useEffect, useState } from "react";
import { Recording } from "@/types/recording";
import { useAuthStore } from "@/store/auth-store";

export function useRecordingsQuery() {
  const [data, setData] = useState<Recording[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  const user = useAuthStore((state) => state.user);
  const hydrated = useAuthStore((state) => state.hydrated);

  useEffect(() => {
    if (!hydrated) return;

    async function fetchRecordings() {
      setIsLoading(true);
      setError(null);

      if (!user?.id) {
        setData([]);
        setIsLoading(false);
        return;
      }

      try {
        const res = await fetch("/api/recordings", { credentials: "include" });
        if (!res.ok) {
          throw new Error("Failed to fetch recordings");
        }
        const rows: Recording[] = await res.json();
        setData(Array.isArray(rows) ? rows : []);
      } catch (err: any) {
        setError(err instanceof Error ? err : new Error("Failed to load recordings"));
      } finally {
        setIsLoading(false);
      }
    }

    fetchRecordings();
  }, [hydrated, user]);

  return { data, isLoading, error };
}
