"use client";
import { useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { postFunnel, trackPostFunnel } from "@/lib/metrics/postFunnelClient";

const subscribeNothing = () => () => {};
const savedBoard = () => { try { return sessionStorage.getItem("mju-find:deferred-login-board"); } catch { return null; } };

export function DeferredLoginForm({ action, children, callbackUrl, backLabel }: { action: (data: FormData) => Promise<void>; children: React.ReactNode; callbackUrl?: string; backLabel: string }) {
  const saved = useSyncExternalStore(subscribeNothing, savedBoard, () => null);
  const path = callbackUrl?.split("?")[0];
  const selected = path === "/lost/new" ? "lost" : path === "/found/new" ? "found" : saved;
  const board = selected === "lost" || selected === "found" ? selected : null;
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  return <>
    <form className="w-full" action={action} onSubmit={async event => {
      if (submitting.current) { event.preventDefault(); return; }
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      submitting.current = true;
      setPending(true);
      if (board) await trackPostFunnel(postFunnel(board, false), "login_start");
      try { await action(data); } finally { submitting.current = false; setPending(false); }
    }}>{board && <input type="hidden" name="draftReturn" value={`/${board}/new`} />}<fieldset disabled={pending}>{children}</fieldset></form>
    {board && <Link href={`/${board}/new`} className="text-sm text-primary underline">{backLabel}</Link>}
  </>;
}
