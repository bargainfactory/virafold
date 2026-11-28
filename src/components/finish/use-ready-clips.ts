"use client";

import { useCallback, useEffect, useState } from "react";

/** A finished video the finishing tools can work on (subset of /api/clips rows). */
export interface ReadyClip {
  id: string;
  title: string;
  kind?: string;
  status: string;
  lang?: string | null;
  orient?: string | null;
  hasPlan?: boolean;
  fileV?: number | string | null;
}

/** The signed-in user's finished videos, newest first, plus a reload(). */
export function useReadyClips(): { clips: ReadyClip[]; loading: boolean; reload: () => void } {
  const [clips, setClips] = useState<ReadyClip[]>([]);
  const [loading, setLoading] = useState(true);
  const reload = useCallback(() => {
    fetch("/api/clips")
      .then((r) => (r.ok ? r.json() : { clips: [] }))
      .then((d) => setClips(((d.clips ?? []) as ReadyClip[]).filter((c) => c.status === "ready")))
      .catch(() => setClips([]))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    reload();
  }, [reload]);
  return { clips, loading, reload };
}

export interface SideJobView {
  id: string;
  kind: string;
  clipId: string | null;
  status: "queued" | "running" | "done" | "failed";
  progress: { done?: number; total?: number; note?: string } | null;
  input: Record<string, unknown>;
  result: Record<string, unknown> | null;
  error: string | null;
  createdAt: string;
}

/** Jobs of one kind for the signed-in user; polls every 5 s while any is open. */
export function useSideJobs(kind: string): { jobs: SideJobView[]; reload: () => void } {
  const [jobs, setJobs] = useState<SideJobView[]>([]);
  const reload = useCallback(() => {
    fetch(`/api/side-jobs?kind=${encodeURIComponent(kind)}`)
      .then((r) => (r.ok ? r.json() : { jobs: [] }))
      .then((d) => setJobs(d.jobs ?? []))
      .catch(() => {});
  }, [kind]);
  useEffect(() => {
    reload();
  }, [reload]);
  const open = jobs.some((j) => j.status === "queued" || j.status === "running");
  useEffect(() => {
    if (!open) return;
    const id = setInterval(reload, 5000);
    return () => clearInterval(id);
  }, [open, reload]);
  return { jobs, reload };
}
