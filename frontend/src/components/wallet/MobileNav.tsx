"use client";

import React, { useEffect, useRef } from "react";
import Link from "next/link";
import { Menu, X } from "lucide-react";
import { Logo } from "@/components/ui/Logo";
import { ContractNote, NavLinks } from "./Sidebar";
import type { NavItem, NavKey } from "./nav";

interface TabBarProps {
  items: NavItem[];
  active: NavKey;
  pending: number;
  onOpenMenu: () => void;
}

const PRIMARY: NavKey[] = ["overview", "inventory", "transfers", "pos"];

/** Phone navigation: the four daily screens, and a menu for the rest. */
export function TabBar({ items, active, pending, onOpenMenu }: TabBarProps) {
  return (
    <nav className="tabbar" aria-label="Main">
      {items.filter((item) => PRIMARY.includes(item.key)).map(({ key, label, href, icon: Icon }) => (
        <Link key={key} href={href} className="tabbar-item" aria-current={key === active ? "page" : undefined}>
          <Icon size={22} aria-hidden="true" />
          {label}
          {key === "transfers" && pending > 0 && <span className="nav-count" aria-label={`${pending} to accept`}>{pending}</span>}
        </Link>
      ))}
      <button type="button" className="tabbar-item" onClick={onOpenMenu} aria-haspopup="dialog">
        <Menu size={22} aria-hidden="true" />
        More
      </button>
    </nav>
  );
}

interface MobileNavDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  items: NavItem[];
  active: NavKey;
  pending: number;
}

export function MobileNavDrawer({ isOpen, onClose, items, active, pending }: MobileNavDrawerProps) {
  const drawerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const opener = document.activeElement as HTMLElement | null;
    drawerRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key !== "Tab") return;
      const stops = drawerRef.current!.querySelectorAll<HTMLElement>("a, button");
      const [first, last] = [stops[0], stops[stops.length - 1]];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === drawerRef.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = "";
      opener?.focus();
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="drawer-layer" role="presentation" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={drawerRef} className="drawer" role="dialog" aria-modal="true" aria-label="Menu" tabIndex={-1}>
        <div className="row-between">
          <Logo />
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close menu">
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <NavLinks items={items} active={active} pending={pending} onNavigate={onClose} />
        <ContractNote />
      </div>
    </div>
  );
}
