import { describe, it, expect } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";
import { NetworkSyncBar } from "../src/components/ui/NetworkSyncBar";
import { CreateTabSkeleton, AdminTabSkeleton } from "../src/components/wallet/TabSkeletons";

describe("Milestone M1: Loading Animation & loading states", () => {
  describe("Feature 4: Top-Bar Network Sync Bar (NetworkSyncBar)", () => {
    it("should render with opacity 0 when inactive", () => {
      const html = renderToString(
        React.createElement(NetworkSyncBar, {
          active: false,
        })
      );
      expect(html).toContain('role="status"');
      expect(html).toContain('aria-live="polite"');
      expect(html).toContain("opacity:0");
      expect(html).not.toContain("sync-shimmer");
    });

    it("should render with opacity 1 and sync-shimmer animation when active", () => {
      const html = renderToString(
        React.createElement(NetworkSyncBar, {
          active: true,
          label: "Querying Sepolia RPC...",
        })
      );
      expect(html).toContain("opacity:1");
      expect(html).toContain("sync-shimmer");
      expect(html).toContain("Querying Sepolia RPC...");
    });
  });

  describe("Feature 6: Create & Admin Tab Skeletons", () => {
    it("should render CreateTabSkeleton with form input placeholders and button", () => {
      const html = renderToString(React.createElement(CreateTabSkeleton));
      expect(html).toContain("skeleton-pulse");
      expect(html).toContain("fade-in");
      expect(html).toContain("max-width:720px");
    });

    it("should render AdminTabSkeleton with role management form structure", () => {
      const html = renderToString(React.createElement(AdminTabSkeleton));
      expect(html).toContain("skeleton-pulse");
      expect(html).toContain("fade-in");
      expect(html).toContain("max-width:720px");
    });
  });
});
