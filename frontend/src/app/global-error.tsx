"use client";

import { useEffect } from "react";
import "./globals.css";

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("[PharmaTree Critical Root Error Caught]:", error);
  }, [error]);

  return (
    <html lang="en">
      <body>
        <main className="message-page">
          <h1>PharmaTree could not start</h1>
          <p>Nothing on the ledger has changed. Reload to try again.</p>
          <p className="font-mono small">{error.digest ? `Reference ${error.digest}` : error.message}</p>
          <button type="button" className="btn btn-primary btn-lg" onClick={reset}>Reload</button>
        </main>
      </body>
    </html>
  );
}
