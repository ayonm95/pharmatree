"use client";

import React from "react";
import Link from "next/link";
import {
  LayoutDashboard,
  PackagePlus,
  ShieldCheck,
  ArrowLeftRight,
  Package,
  PackageCheck,
  Truck,
  ClipboardCheck,
  Scan,
} from "lucide-react";

export interface NavItem {
  key: "overview" | "create" | "admin" | "transfers" | "inventory" | "pack" | "ship" | "receive" | "pos" | "qa";
  label: string;
  href: string;
  icon: React.ComponentType<{ size?: number; "aria-hidden"?: boolean | "true" | "false" }>;
  badge?: number;
}

interface SidebarProps {
  activeMode: string;
  canCreateUnit: boolean;
  showQaLink?: boolean;
  isRoleLoading?: boolean;
  pendingTransfersCount?: number;
}

export function Sidebar({ activeMode, canCreateUnit, showQaLink = false, isRoleLoading = false }: SidebarProps) {
  const showCreateLink = canCreateUnit || activeMode === "create";
  const showCreateSkeleton = !showCreateLink && isRoleLoading;

  const navItems: NavItem[] = [
    { key: "overview", label: "Overview", href: "/", icon: LayoutDashboard },
    ...(showCreateLink
      ? [{ key: "create" as const, label: "Create Unit", href: "/create", icon: PackagePlus }]
      : []),
    { key: "admin", label: "Admin", href: "/admin", icon: ShieldCheck },
    { key: "transfers", label: "Transfers", href: "/transfers", icon: ArrowLeftRight },
    { key: "inventory", label: "Inventory", href: "/inventory", icon: Package },
    { key: "pack", label: "Pack Boxes", href: "/pack", icon: PackageCheck },
    { key: "ship", label: "Ship Boxes", href: "/ship", icon: Truck },
    { key: "receive", label: "Receive Boxes", href: "/receive", icon: ClipboardCheck },
    { key: "pos", label: "POS Scanner", href: "/pos", icon: Scan },
    ...(showQaLink || activeMode === "qa"
      ? [{ key: "qa" as const, label: "QA", href: "/qa", icon: ShieldCheck }]
      : []),
  ];

  return (
    <aside
      className="desktop-sidebar"
      style={{
        width: "240px",
        flexShrink: 0,
        backgroundColor: "var(--color-bg-surface)",
        borderRight: "1px solid var(--color-border-default)",
        padding: "var(--space-6) var(--space-4)",
        display: "flex",
        flexDirection: "column",
        gap: "var(--space-2)",
      }}
      aria-label="Main Navigation"
    >
      <nav style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
        {navItems.map((item) => {
          const isActive = activeMode === item.key;
          const Icon = item.icon;

          return (
            <React.Fragment key={item.key}>
              <Link
                href={item.href}
                className={item.key === "create" ? "fade-in" : undefined}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "var(--space-3)",
                  padding: "var(--space-3) var(--space-4)",
                  minHeight: "44px",
                  borderRadius: "var(--radius-control)",
                  fontFamily: "var(--font-sans)",
                  fontSize: "var(--text-sm)",
                  fontWeight: isActive ? 600 : 500,
                  color: isActive ? "var(--color-primary-fg)" : "var(--color-text-main)",
                  backgroundColor: isActive ? "var(--color-primary)" : "transparent",
                  transition: "var(--transition-all-safe)",
                  textDecoration: "none",
                }}
                aria-current={isActive ? "page" : undefined}
              >
                <Icon size={18} aria-hidden={true} />
                <span>{item.label}</span>
              </Link>
              {item.key === "overview" && showCreateSkeleton && (
                <div
                  aria-hidden="true"
                  className="skeleton-pulse"
                  style={{
                    height: "44px",
                    borderRadius: "var(--radius-control)",
                    opacity: 0.65,
                  }}
                />
              )}
            </React.Fragment>
          );
        })}
      </nav>
    </aside>
  );
}
