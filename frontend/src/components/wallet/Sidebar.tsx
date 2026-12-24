import React from "react";
import Link from "next/link";
import { CopyableHash } from "@/components/ui/CopyableHash";
import { Logo } from "@/components/ui/Logo";
import { CHAIN_NAME, CONTRACT_ADDRESS } from "@/lib/chain/config";
import type { NavItem, NavKey } from "./nav";

interface NavLinksProps {
  items: NavItem[];
  active: NavKey;
  pending: number;
  onNavigate?: () => void;
}

export function NavLinks({ items, active, pending, onNavigate }: NavLinksProps) {
  return (
    <nav className="nav" aria-label="Main">
      {items.map(({ key, label, href, icon: Icon }) => (
        <Link key={key} href={href} className="nav-link" aria-current={key === active ? "page" : undefined} onClick={onNavigate}>
          <Icon size={20} aria-hidden="true" />
          {label}
          {key === "transfers" && pending > 0 && (
            <span className="nav-count" aria-label={`${pending} to accept`}>{pending}</span>
          )}
        </Link>
      ))}
    </nav>
  );
}

export function ContractNote() {
  return (
    <div className="rail-foot">
      <span>Contract on {CHAIN_NAME}</span>
      <CopyableHash hash={CONTRACT_ADDRESS} />
    </div>
  );
}

export function Sidebar(props: NavLinksProps) {
  return (
    <aside className="rail">
      <Logo />
      <NavLinks {...props} />
      <ContractNote />
    </aside>
  );
}
