import Link from "next/link";

export default function NotFound() {
  return (
    <main
      style={{
        minHeight: "100vh",
        backgroundColor: "var(--color-bg-page, #f8fafc)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "24px",
        fontFamily: "var(--font-sans)",
      }}
    >
      <div
        style={{
          maxWidth: "480px",
          width: "100%",
          backgroundColor: "var(--color-bg-surface-elevated, #ffffff)",
          border: "1px solid var(--color-border-default, #e2e8f0)",
          borderRadius: "var(--radius-surface, 12px)",
          padding: "32px",
          textAlign: "center",
          boxShadow: "var(--shadow-md)",
        }}
      >
        <div
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            width: "48px",
            height: "48px",
            borderRadius: "var(--radius-pill, 9999px)",
            backgroundColor: "var(--color-danger-subtle, #fef2f2)",
            color: "var(--color-danger-fg, #b91c1c)",
            marginBottom: "16px",
            fontWeight: 700,
            fontSize: "20px",
          }}
        >
          !
        </div>
        <h1
          style={{
            fontSize: "var(--text-xl, 24px)",
            lineHeight: "var(--line-xl, 32px)",
            fontWeight: 700,
            color: "var(--color-text-main, #0f172a)",
            marginBottom: "8px",
          }}
        >
          Unit Not Found
        </h1>
        <p
          style={{
            fontSize: "var(--text-sm, 14px)",
            lineHeight: "var(--line-sm, 20px)",
            color: "var(--color-text-muted, #475569)",
            marginBottom: "24px",
          }}
        >
          The requested pharmaceutical identifier does not exist in the provenance registry or the barcode parameters are invalid.
        </p>
        <Link
          href="/verify"
          style={{
            display: "inline-block",
            backgroundColor: "var(--color-brand-primary, #0f766e)",
            color: "var(--color-primary-fg, #ffffff)",
            padding: "10px 20px",
            borderRadius: "var(--radius-control, 8px)",
            fontSize: "var(--text-sm, 14px)",
            fontWeight: 600,
            textDecoration: "none",
          }}
        >
          Return to Verification
        </Link>
      </div>
    </main>
  );
}
