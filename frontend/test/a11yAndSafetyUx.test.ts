import { describe, it, expect } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";
import {
  AudioAlertBanner as PosAudioAlertBanner,
  CameraViewfinderContainer,
  LockoutCountdownTimer as PosLockoutCountdownTimer,
} from "../src/app/pos/page";
import {
  AudioAlertBanner as VerifyAudioAlertBanner,
  LockoutCountdownTimer as VerifyLockoutCountdownTimer,
} from "../src/app/verify/page";

describe("Milestone M6: Safety-Critical UI & A11y Remediation", () => {
  describe("Feature 22: Audio Alert Unlock Banner", () => {
    it("should render POS audio alert banner with role='status' and aria-live='polite'", () => {
      const html = renderToString(
        React.createElement(PosAudioAlertBanner, {
          onEnable: () => {},
        })
      );
      expect(html).toContain('role="status"');
      expect(html).toContain('aria-live="polite"');
      expect(html).toContain("Enable Audio Alerts");
      expect(html).toContain("Audio Alerts Suspended");
      expect(html).toContain("Modern browsers require user interaction");
    });

    it("should render Verify audio alert banner with role='status' and aria-live='polite'", () => {
      const html = renderToString(
        React.createElement(VerifyAudioAlertBanner, {
          onEnable: () => {},
        })
      );
      expect(html).toContain('role="status"');
      expect(html).toContain('aria-live="polite"');
      expect(html).toContain("Enable Audio Alerts");
      expect(html).toContain("Audio Alerts Suspended");
      expect(html).toContain("Modern browsers require user interaction");
    });
  });

  describe("Feature 23: Camera Viewfinder Aspect Ratio & CLS Hardening", () => {
    it("should render camera viewfinder container with 4:3 aspect ratio and fixed bounds", () => {
      const html = renderToString(
        React.createElement(CameraViewfinderContainer, {}, [
          React.createElement("div", { id: "test-child", key: "child" }, "Optical Stream"),
        ])
      );
      expect(html).toMatch(/aspect-ratio:4\s*\/\s*3/);
      expect(html).toContain("min-height:280px");
      expect(html).toContain("max-height:360px");
      expect(html).toContain("test-child");
    });

    it("should include overflow hidden and relative positioning to prevent video reflow", () => {
      const html = renderToString(React.createElement(CameraViewfinderContainer));
      expect(html).toContain("overflow:hidden");
      expect(html).toContain("position:relative");
    });
  });

  describe("Feature 24: Live Lockout Countdown Timer", () => {
    it("should render POS lockout countdown timer with role='timer' and aria-live='polite'", () => {
      const futureTime = new Date(Date.now() + 3500 * 1000).toISOString(); // ~58 mins remaining
      const html = renderToString(
        React.createElement(PosLockoutCountdownTimer, {
          lockedUntil: futureTime,
        })
      );
      expect(html).toContain('role="timer"');
      expect(html).toContain('aria-live="polite"');
      expect(html).toContain("Lockout expires in:");
      expect(html).toMatch(/00h [45][0-9]m/);
    });

    it("should render Verify lockout countdown timer with role='timer' and aria-live='polite'", () => {
      const futureTime = new Date(Date.now() + 7200 * 1000).toISOString();
      const html = renderToString(
        React.createElement(VerifyLockoutCountdownTimer, {
          lockedUntil: futureTime,
        })
      );
      expect(html).toContain('role="timer"');
      expect(html).toContain('aria-live="polite"');
      expect(html).toContain("Lockout expires in:");
      expect(html).toMatch(/0[12]h [0-5][0-9]m/); // ~2 hours remaining
    });

    it("should render default 24h cooldown when lockedUntil is not explicitly provided", () => {
      const html = renderToString(React.createElement(PosLockoutCountdownTimer));
      expect(html).toContain('role="timer"');
      expect(html).toContain("Lockout expires in: 24h 00m 00s");
    });

    it("should display expired message when lockedUntil has passed", () => {
      const pastTime = new Date(Date.now() - 5000).toISOString();
      const html = renderToString(
        React.createElement(PosLockoutCountdownTimer, {
          lockedUntil: pastTime,
        })
      );
      expect(html).toContain('role="timer"');
      expect(html).toContain("Lockout cooldown expired. Ready for re-verification.");
    });
  });
});
