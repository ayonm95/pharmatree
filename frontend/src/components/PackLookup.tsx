"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { parsePackCode } from "@/lib/chain/ids";

export function PackLookup({ initial = "" }: { initial?: string }) {
  const router = useRouter();
  const [input, setInput] = useState(initial);
  const [invalid, setInvalid] = useState(false);

  return (
    <form
      className="field"
      onSubmit={(e) => {
        e.preventDefault();
        const code = parsePackCode(input);
        setInvalid(!code);
        if (code) router.push(`/verify?code=${code}`);
      }}
    >
      <label htmlFor="verify-code" className="field-label">Pack code or scanned link</label>
      <div className="inline-form">
        <input
          id="verify-code"
          className="input font-mono"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="0x…"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={invalid}
          aria-describedby={invalid ? "verify-error" : undefined}
        />
        <Button type="submit">Check pack</Button>
      </div>
      {invalid && <p id="verify-error" role="alert" className="error-text">That is not a pack code. It starts with 0x and has 64 characters after it.</p>}
    </form>
  );
}
