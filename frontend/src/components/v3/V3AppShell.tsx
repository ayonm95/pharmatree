"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Menu, Plus, Volume2, VolumeX, Wallet, KeyRound } from "lucide-react";
import { Sidebar } from "@/components/wallet/Sidebar";
import { MobileNavDrawer } from "@/components/wallet/MobileNavDrawer";
import { NetworkSyncBar } from "@/components/ui/NetworkSyncBar";
import { Button } from "@/components/ui/Button";
import { useChainData } from "@/hooks/useChainData";
import { formatAddress } from "@/lib/format";
import { playClickSound } from "@/lib/audio-alerts";
import {
  getStoredTenantKey,
  setStoredTenantKey,
} from "./v3Client";

interface V3AppShellProps {
  activeMode: "pack" | "ship" | "receive" | "pos" | "qa";
  badgeLabel: string;
  children: React.ReactNode;
  soundEnabled: boolean;
  onToggleSound: () => void;
  busy?: boolean;
  actorAddress?: string;
  onActorChange?: (addr: string) => void;
}

export function V3AppShell({
  activeMode,
  badgeLabel,
  children,
  soundEnabled,
  onToggleSound,
  busy = false,
  actorAddress,
  onActorChange,
}: V3AppShellProps) {
  const { account, connected, role, isAdmin, loading: chainLoading, connectWallet } = useChainData();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [showTenantBar, setShowTenantBar] = useState(false);
  const [tenantKeyInput, setTenantKeyInput] = useState("");
  const [hasTenantKey, setHasTenantKey] = useState(false);
  const [audioSuspended, setAudioSuspended] = useState(false);

  useEffect(() => {
    const existing = getStoredTenantKey();
    setTenantKeyInput(existing);
    setHasTenantKey(Boolean(existing.trim()));

    if (typeof window !== "undefined") {
      const win = window as any;
      const AudioContextClass = win.AudioContext || win.webkitAudioContext;
      if (AudioContextClass) {
        if (!win.__pharmaAudioCtx) {
          try {
            win.__pharmaAudioCtx = new AudioContextClass();
          } catch {
            // ignore
          }
        }
        if (win.__pharmaAudioCtx && win.__pharmaAudioCtx.state === "suspended") {
          setAudioSuspended(true);
        }
      }
    }
  }, []);

  useEffect(() => {
    if (connected && account && onActorChange) {
      onActorChange(account);
    }
  }, [connected, account, onActorChange]);

  const handleEnableAudio = async () => {
    try {
      const win = window as any;
      if (win.__pharmaAudioCtx && win.__pharmaAudioCtx.state === "suspended") {
        await win.__pharmaAudioCtx.resume();
      }
      playClickSound();
    } catch {
      // ignore
    }
    setAudioSuspended(false);
  };

  const canCreate = Boolean(account) && (role.manufacturer || isAdmin);
  const showQaLink = Boolean(account) && role.qa;

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", backgroundColor: "var(--color-bg-page)" }}>
      <NetworkSyncBar active={Boolean(busy || chainLoading)} />
      <header
        style={{
          height: "64px",
          borderBottom: "1px solid var(--color-border-default)",
          backgroundColor: "var(--color-bg-surface)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "0 var(--space-4)",
          position: "sticky",
          top: 0,
          zIndex: "var(--z-sticky)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
          <button
            type="button"
            className="mobile-nav-toggle"
            onClick={() => setMobileNavOpen(true)}
            aria-label="Open menu"
            style={{
              minWidth: "44px",
              minHeight: "44px",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              background: "none",
              border: "1px solid var(--color-border-default)",
              borderRadius: "var(--radius-control)",
              cursor: "pointer",
              color: "var(--color-text-main)",
            }}
          >
            <Menu size={20} />
          </button>
          <Link href="/" style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", textDecoration: "none" }}>
            <div
              style={{
                width: "32px",
                height: "32px",
                borderRadius: "var(--radius-control)",
                backgroundColor: "var(--color-primary)",
                color: "#fff",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
              aria-hidden="true"
            >
              <Plus size={18} strokeWidth={3} />
            </div>
            <span style={{ fontSize: "var(--text-base)", fontWeight: 800, letterSpacing: "-0.02em", color: "var(--color-text-main)" }}>
              PHARMATREE
            </span>
          </Link>
          <span
            style={{
              backgroundColor: "var(--color-primary-subtle)",
              color: "var(--color-primary)",
              border: "1px solid var(--color-primary-border)",
              fontSize: "var(--text-xs)",
              padding: "2px 8px",
              borderRadius: "var(--radius-pill)",
              fontWeight: 700,
              textTransform: "uppercase",
              letterSpacing: "0.05em",
            }}
          >
            {badgeLabel}
          </span>
          <button
            type="button"
            onClick={() => setShowTenantBar((v) => !v)}
            data-testid="v3-tenant-key-toggle"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "4px",
              backgroundColor: "var(--color-bg-subtle)",
              color: "var(--color-text-main)",
              border: "1px solid var(--color-border-default)",
              fontSize: "var(--text-xs)",
              padding: "4px 10px",
              borderRadius: "var(--radius-pill)",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            <KeyRound size={13} aria-hidden="true" />
            <span>{hasTenantKey ? "Tenant Key Set" : "Set Tenant Key"}</span>
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
          {actorAddress && (
            <span
              style={{
                fontSize: "var(--text-xs)",
                fontFamily: "var(--font-mono)",
                color: "var(--color-text-muted)",
              }}
            >
              Actor: {formatAddress(actorAddress)}
            </span>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              playClickSound();
              onToggleSound();
            }}
            icon={soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
            aria-label={soundEnabled ? "Audio ON - Mute audio alerts" : "Muted - Unmute audio alerts"}
          >
            {soundEnabled ? "Audio ON" : "Muted"}
          </Button>
          <Button
            variant={connected ? "outline" : "primary"}
            size="sm"
            onClick={() => void connectWallet()}
            loading={chainLoading}
            icon={<Wallet size={16} />}
          >
            {connected ? formatAddress(account) : "Connect Wallet"}
          </Button>
        </div>
      </header>

      {showTenantBar && (
        <div
          style={{
            borderBottom: "1px solid var(--color-border-default)",
            backgroundColor: "var(--color-bg-subtle)",
            padding: "var(--space-3) var(--space-4)",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "var(--space-3)",
          }}
        >
          <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)", fontWeight: 600 }}>
            Operator Auth Key (X-Tenant-Key in sessionStorage):
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", flex: "1 1 320px", maxWidth: "520px" }}>
            <input
              type="password"
              value={tenantKeyInput}
              onChange={(e) => setTenantKeyInput(e.target.value)}
              placeholder="Paste tenant API key..."
              aria-label="Operator Tenant API Key"
              style={{
                flex: 1,
                height: "36px",
                padding: "0 var(--space-3)",
                borderRadius: "var(--radius-control)",
                border: "1px solid var(--color-border-default)",
                backgroundColor: "var(--color-bg-surface)",
                color: "var(--color-text-main)",
                fontSize: "var(--text-xs)",
              }}
            />
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setStoredTenantKey(tenantKeyInput);
                setHasTenantKey(Boolean(tenantKeyInput.trim()));
                setShowTenantBar(false);
              }}
            >
              Save Key
            </Button>
          </div>
        </div>
      )}

      <div style={{ display: "flex", flex: 1 }}>
        <Sidebar activeMode={activeMode} canCreateUnit={canCreate} showQaLink={showQaLink} />
        <MobileNavDrawer
          isOpen={mobileNavOpen}
          onClose={() => setMobileNavOpen(false)}
          activeMode={activeMode}
          canCreateUnit={canCreate}
          showQaLink={showQaLink}
        />
        <main
          id="main-content"
          style={{
            flex: 1,
            padding: "var(--space-6) var(--space-4)",
            maxWidth: "1280px",
            margin: "0 auto",
            width: "100%",
            display: "flex",
            flexDirection: "column",
            gap: "var(--space-6)",
          }}
        >
          {soundEnabled && audioSuspended && (
            <div
              role="status"
              aria-live="polite"
              data-testid="audio-alert-banner"
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "var(--space-3) var(--space-4)",
                backgroundColor: "var(--color-primary-subtle)",
                border: "1px solid var(--color-primary-border)",
                borderRadius: "var(--radius-control)",
                fontSize: "var(--text-sm)",
                color: "var(--color-text-main)",
                gap: "var(--space-3)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                <Volume2 size={18} style={{ color: "var(--color-primary)", flexShrink: 0 }} />
                <span>
                  <strong>Audio Alerts Suspended:</strong> Click to unlock audible scan &amp; mismatch alarms.
                </span>
              </div>
              <Button type="button" size="sm" variant="secondary" onClick={handleEnableAudio}>
                Enable Audio Alerts
              </Button>
            </div>
          )}
          {children}
        </main>
      </div>
    </div>
  );
}
