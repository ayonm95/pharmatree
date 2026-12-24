import Link from "next/link";

/** Pharmacy cross drawn as five packs on a sheet, one of them already dispensed. */
export function LogoMark() {
  return (
    <svg viewBox="0 0 30 30" aria-hidden="true" fill="var(--color-primary)">
      <circle cx="15" cy="5" r="4.4" />
      <circle cx="5" cy="15" r="4.4" />
      <circle cx="15" cy="15" r="4.4" />
      <circle cx="25" cy="15" r="3.5" fill="none" stroke="var(--color-primary)" strokeWidth="1.8" />
      <circle cx="15" cy="25" r="4.4" />
    </svg>
  );
}

export function Logo() {
  return (
    <Link href="/" className="logo">
      <LogoMark />
      PharmaTree
    </Link>
  );
}
