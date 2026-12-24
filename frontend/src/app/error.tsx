"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/Button";
import { Logo } from "@/components/ui/Logo";

export default function ErrorBoundary({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("[PharmaTree App Error Caught]:", error);
  }, [error]);

  return (
    <main id="main-content" className="message-page">
      <Logo />
      <h1>This page stopped working</h1>
      <p>Nothing on the ledger has changed. Reload the page to carry on.</p>
      <p className="font-mono small">{error.digest ? `Reference ${error.digest}` : error.message}</p>
      <Button size="lg" onClick={reset}>Reload the page</Button>
    </main>
  );
}
