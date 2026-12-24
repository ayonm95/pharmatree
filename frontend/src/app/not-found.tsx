import Link from "next/link";
import { Logo } from "@/components/ui/Logo";
import { buttonClass } from "@/components/ui/Button";

export default function NotFound() {
  return (
    <main id="main-content" className="message-page">
      <Logo />
      <h1>There is no page here</h1>
      <p>The link may be old or mistyped. If you were checking a medicine pack, enter its code again.</p>
      <Link href="/verify" className={buttonClass("primary", "lg")}>Check a pack</Link>
    </main>
  );
}
