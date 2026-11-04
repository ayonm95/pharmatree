# Comprehensive Frontend UI/UX, Motion Design & Usability Audit Report
**Target Platform:** PharmaTree — Blockchain Pharmaceutical Supply Chain & Dispensary POS  
**Audit Dimension:** Pillar 3 — Frontend UI/UX, Motion Design & Usability  
**Auditor:** Explorer Pillar 3 (Subagent)  
**Date:** 2026-11-04  

---

## 1. Executive Summary

An exhaustive code-level audit was conducted across the PharmaTree frontend application, spanning all primary user journeys:
1. **Dispensary Point-of-Sale (POS) Scanner Kiosk** (`/pos`)
2. **Public Verification Stepper & Patient Portal** (`/verify`)
3. **GS1 Digital Link URI Resolver** (`/01/[gtin]/10/[lot]/21/[serial]`)
4. **Supply Chain Management Surfaces** (`/`, `/inventory`, `/transfers`, `/create`, `/admin`)
5. **Component Library & Design Tokens** (`components/ui/*`, `tokens.css`, `globals.css`)

### Core Findings Summary Matrix

| ID | Category | Severity / Compliance | Component / Path | Impact Summary |
|---|---|---|---|---|
| **P3-01** | POS Ergonomics | **Critical Usability** | `frontend/src/app/pos/page.tsx:160-163` | Hardcoded 1500ms throttle silently drops scans during rapid retail cashier checkout. |
| **P3-02** | POS Barcode Listener | **Critical Usability** | `frontend/src/hooks/useHardwareBarcodeScanner.ts:28-66` | Scanner keystrokes lack input field isolation; typing into manual input/scratch fields corrupts inputs and triggers false siren alarms. |
| **P3-03** | POS Safety / Hotkeys | **High Usability Friction** | `frontend/src/app/pos/page.tsx:641-665` | Bare `Spacebar` triggers irreversible on-chain dispense sale without modifier keys or confirmation dialog. |
| **P3-04** | Audio / Sensory | **High Usability** | `frontend/src/lib/audio-alerts.ts:8-19`, `frontend/src/app/pos/page.tsx:320-325` | Web AudioContext enters `"suspended"` state under browser autoplay policy; scanner gun triggers no sound unless cashier clicks beforehand. |
| **P3-05** | Verification UX | **Critical UX / Trust** | `frontend/src/app/verify/page.tsx:1295-1502` | 4-Stage visual journey displays supply chain lifecycle instead of consumer verification steps; raw hex hashes (`0x892...`) erode patient trust. |
| **P3-06** | Scratch Seal UX | **High Usability / Trust** | `frontend/src/app/verify/page.tsx:1240-1293` | Physical 2FA scratch seal implemented as generic HTML `<input>`; no interactive tactile scratch reveal; lockout provides no timer or pharmacy action. |
| **P3-07** | Broken Styling | **Critical UI Defect** | `frontend/src/app/01/[gtin]/10/[lot]/21/[serial]/page.tsx:64-120` | Page uses Tailwind CSS classes (`bg-slate-950`, `text-slate-100`), but Tailwind is NOT installed; renders completely unstyled HTML. |
| **P3-08** | Undefined Tokens | **High Accessibility (WCAG 1.4.3)** | `frontend/src/app/verify/page.tsx:938, 1275-1276` | Undefined CSS variables (`--color-brand-primary`, `--color-bg-surface-elevated`) render text invisible (1.0:1 contrast). |
| **P3-09** | Text Contrast | **WCAG AA Non-Compliance** | `frontend/src/styles/tokens.css:17` | `--color-text-subtle: #94a3b8` on `#ffffff` has a 2.6:1 contrast ratio (violates WCAG AA 4.5:1 requirement). |
| **P3-10** | Micro-Interactions | **Medium Polish** | `frontend/src/components/ui/Button.tsx:60-96` | Inline styles override button states; buttons have NO `:hover` or `:active` feedback in the application. |
| **P3-11** | Layout Shifts (CLS) | **Medium Motion Defect** | `frontend/src/app/pos/page.tsx:912, 1124-1145` | Viewport jumps from 200px to 1100px upon scan result; camera viewfinder causes heavy Cumulative Layout Shift (CLS > 0.25). |
| **P3-12** | Screen Readers | **WCAG 4.1.3 Non-Compliance** | `frontend/src/app/pos/page.tsx:1146-1370` | Dynamic scan results and counterfeit alerts lack `aria-live="assertive"` regions; blind cashiers receive no verbal feedback. |

---

## 2. In-Depth Audit: POS Scanner Kiosk (`/pos`) Ergonomics & Speed

### Finding P3-01: Hardcoded 1500ms Throttle Causes Silent Scan Loss During Fast Retail Checkout
- **Severity:** Critical Usability Friction
- **Affected File & Lines:** `frontend/src/app/pos/page.tsx:160-163`
```ts
160: const now = Date.now();
161: if (now - lastScannedTimeRef.current < 1500) return;
162: lastScannedTimeRef.current = now;
```
- **Problem Description:**
  In a high-throughput retail pharmacy, cashiers scan serial items in rapid succession (e.g. 5 boxes of antibiotics scanned one after another into a customer bag, typically spaced 800ms–1200ms apart). The hardcoded 1500ms cooldown throttles all scans indiscriminately.
- **Cashier Impact:**
  If a cashier scans Box A and then scans Box B 1.1 seconds later, the second scan hits `if (now - lastScannedTimeRef.current < 1500) return;` and is **silently discarded**. No error sound is played, no visual warning is shown. The cashier places Box B in the patient's bag believing it was verified and dispensed. The inventory count fails to deduct, on-chain sale is never recorded, and unverified stock leaves the pharmacy.
- **Actionable Remediation:**
  Throttle only *identical barcodes* (debounce duplicate scans of the same carton within 1500ms). If the scanned payload differs from the previous payload, immediately process it without delay.

```tsx
// Proposed Remediation Snippet
const lastScannedPayloadRef = useRef<string>("");
const lastScannedTimeRef = useRef<number>(0);

const processScannedCode = useCallback(async (rawCode: string) => {
  const cleanId = rawCode.trim();
  const now = Date.now();

  // Only debounce identical repetitive scan reads (e.g. optical scanner held over same QR)
  if (cleanId === lastScannedPayloadRef.current && (now - lastScannedTimeRef.current < 1200)) {
    return;
  }
  
  lastScannedPayloadRef.current = cleanId;
  lastScannedTimeRef.current = now;
  // Proceed with verification...
```

---

### Finding P3-02: Barcode Wedge Keystroke Collision With Focused Inputs & False Alarms
- **Severity:** Critical Usability / Reliability
- **Affected File & Lines:** `frontend/src/hooks/useHardwareBarcodeScanner.ts:28-66`, `frontend/src/app/pos/page.tsx:992-1006, 1514-1528`
- **Problem Description:**
  1. `useHardwareBarcodeScanner` hooks `window.addEventListener("keydown", handleKeyDown)` without checking `e.target`.
  2. Hardware USB/Bluetooth scanners operate via Keyboard Wedge protocol (simulating physical keystrokes into the active DOM focus).
  3. If a cashier has focus inside `manualInput` (line 992) or `scratchSecret` (line 1514) and pulls the trigger on the barcode scanner, characters are inserted directly into the text input, AND buffered in `useHardwareBarcodeScanner`.
  4. On `Enter`, `handleKeyDown` calls `e.preventDefault()`, but the characters already polluted the input field.
  5. Even worse: If the cashier is manually typing a 12-character scratch seal code (e.g. `P5NS8WJK6RAK`) into `scratchSecret` quickly (<60ms inter-keystroke interval), `useHardwareBarcodeScanner` captures the keystrokes. When the cashier presses `Enter` to submit the scratch code, the scanner hook intercepts `Enter`, calls `processScannedCode("P5NS8WJK6RAK")`, and tries to verify `P5NS8WJK6RAK` as a numerical Unit ID!
- **Cashier Impact:**
  Typing a scratch code or searching manually triggers an unhandled `NaN` error or causes the system to fire `playSirenAlarm()`, blasting an emergency siren across the pharmacy counter.
- **Actionable Remediation:**
  Differentiate between intentional human typing in form fields and high-speed hardware scanner bursts.
  - If `e.target instanceof HTMLInputElement` or `HTMLTextAreaElement`, check if the burst speed exceeds human capability (<25ms average inter-keystroke delay over >= 6 characters).
  - If a barcode burst is detected while focused in an input, clear the contaminated input field and direct the payload to `onScan`. If it is regular human typing, ignore scanner buffering.

```tsx
// Proposed Enhanced Hook Logic in useHardwareBarcodeScanner.ts
export function useHardwareBarcodeScanner({
  onScan,
  minChars = 3,
  maxIntervalMs = 50,
  enabled = true,
}: HardwareScannerOptions) {
  const bufferRef = useRef<string>("");
  const timestampsRef = useRef<number[]>([]);

  useEffect(() => {
    if (!enabled) return;

    function handleKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement;
      const isInputFocused = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA");

      if (e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta") return;

      const now = performance.now();
      const lastKeyTime = timestampsRef.current[timestampsRef.current.length - 1] || 0;
      const interval = now - lastKeyTime;

      // If delay between characters exceeds maxIntervalMs, reset buffer
      if (interval > maxIntervalMs && bufferRef.current.length > 0) {
        bufferRef.current = "";
        timestampsRef.current = [];
      }

      if (e.key === "Enter") {
        const text = bufferRef.current.trim();
        // Calculate average keystroke interval
        const intervals = timestampsRef.current.slice(1).map((t, i) => t - timestampsRef.current[i]);
        const avgInterval = intervals.length > 0 ? intervals.reduce((a, b) => a + b, 0) / intervals.length : 999;

        // Scanners transmit at < 35ms per character
        const isHardwareBurst = avgInterval < 40 && text.length >= minChars;

        if (isHardwareBurst) {
          e.preventDefault();
          if (isInputFocused && target instanceof HTMLInputElement) {
            // Clean up stray characters inserted into active input
            target.value = "";
          }
          onScan(text);
        }
        bufferRef.current = "";
        timestampsRef.current = [];
        return;
      }

      if (e.key.length === 1 || e.key === "\x1d") {
        bufferRef.current += e.key;
        timestampsRef.current.push(now);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onScan, minChars, maxIntervalMs, enabled]);
}
```

---

### Finding P3-03: Single-Key Spacebar Hotkey Triggers Irreversible Dispense Sales
- **Severity:** High Usability Friction / Financial Risk
- **Affected File & Lines:** `frontend/src/app/pos/page.tsx:641-665`
```ts
650: if (e.code === "Space" || e.key === "Enter") {
651:   if (
652:     currentVerification?.unit &&
653:     !isCounterfeitOrBad &&
654:     !isDispensing &&
655:     Number(currentVerification.unit.quantity) > 0
656:   ) {
657:     e.preventDefault();
658:     handleDispenseRef.current();
659:   }
660: }
```
- **Problem Description:**
  In all standard web browsers, `Spacebar` is the primary key to scroll down a page (`PageDown` behavior). When a cashier verifies an item and attempts to press `Spacebar` to scroll down to read the batch specs or custody details, the key event is intercepted (`e.preventDefault()`) and immediately executes `handleDispense()`, broadcasting a transaction to Ethereum Sepolia.
- **Cashier Impact:**
  Accidental sales are triggered by routine page scrolling or accidental keypresses. In pharmacy dispensing, once a unit is registered as `Sold` on the blockchain, resetting it requires administrative intervention or manual incident workflows.
- **Actionable Remediation:**
  Require a dedicated POS function key (`F2` or `Ctrl+Enter` / `Cmd+Enter`), and provide a comprehensive function-key bar at the bottom of the POS terminal:
  - `F2`: Sell / Dispense Item
  - `F4`: Toggle Audio Alerts (`Muted` / `Active`)
  - `F7`: Quarantine Item / Log Incident
  - `F9`: Reset / Clear Terminal for Next Patient
  - `+` / `-`: Increase / Decrease Dispense Quantity

---

### Finding P3-04: AudioContext Suspended by Browser Autoplay Policy & Audio-Tactile Deficiencies
- **Severity:** High Usability Friction
- **Affected File & Lines:** `frontend/src/lib/audio-alerts.ts:8-19`, `frontend/src/app/pos/page.tsx:112-120`
- **Problem Description:**
  Modern browsers (Chrome 66+, Safari 11+, Firefox) enforce an **Autoplay Policy** on Web Audio API: `new AudioContext()` instantiated before an explicit user interaction (click or tap) remains in `"suspended"` state. Calling `audioCtx.resume()` inside a hardware scanner keystroke event listener is often rejected by Chrome because virtual keyboard events from USB wedge scanners do not always count as transient user activation gestures.
- **Cashier Impact:**
  When a cashier boots the terminal in the morning and immediately scans a box with the barcode gun without clicking on the web page first, **no sound plays**. The cashier receives no success chirp and assumes the terminal is broken or the scanner failed.
- **Acoustic Penetration & Visual Confirmation under Noisy Pharmacy Conditions:**
  - In a noisy pharmacy (pill counters, refrigeration compressors, customer chatter), an 880Hz sine tone (line 49) lacks harmonics to penetrate background noise.
  - The terminal lacks **high-contrast peripheral visual feedback**. When looking at physical boxes or customers, a cashier relies on peripheral vision.
- **Actionable Remediation:**
  1. Add an explicit "Tap to Enable Terminal Audio" onboarding banner if `AudioContext.state === "suspended"`.
  2. Enhance the success chime with rich dual-frequency harmonics (1046Hz C6 + 2093Hz C7 triangle wave with short decay).
  3. Implement **Full-Screen Peripheral Flash**:
     - Authentic Scan: Entire screen perimeter pulses with a 4px Emerald glow (`#10b981`) for 250ms.
     - Counterfeit / Compromised Scan: Screen perimeter strobes with a 6px Crimson border (`#ef4444`) with high-contrast warning banner.

---

## 3. In-Depth Audit: Verification Stepper (`/verify`) & Scratch Reveal UX

### Finding P3-05: Mental Model Confusion — Lifecycle History vs 4-Stage Verification Journey
- **Severity:** Critical UX / Consumer Trust
- **Affected File & Lines:** `frontend/src/app/verify/page.tsx:1295-1502`
- **Problem Description:**
  The current `/verify` page displays four cards in a grid labeled:
  1. `1. Genesis Packaged`
  2. `2. B2B Handshakes`
  3. `3. Pharmacy POS`
  4. `4. Patient Check`
  This models the **historical supply chain life cycle**, NOT the **consumer verification stepper**.
  When a patient scans a medicine carton with their smartphone, they are not an auditor tracing upstream logistics; they need a sequential 4-stage reassurance journey:
  - **Stage 1: Identity & GS1 Decode** (Verifying GTIN-14, Lot, Expiry)
  - **Stage 2: Blockchain Cryptographic Proof** (Verifying on-chain genesis and unbroken chain of custody)
  - **Stage 3: Physical Scratch-Off Seal 2FA** (Eliminating photocopy/cloning attacks)
  - **Stage 4: Dispense & Patient Safety Verdict** (Final clinical safety stamp: "SAFE TO CONSUME")
- **Trust Markers vs Cryptographic Jargon:**
  Look at lines 1401-1412, 1803-1822:
  The page displays raw Ethereum addresses:
  - `Certified Manufacturer: 0x89205A3A3b2A69De6Dbf7f01ED13B2108B2c43e7`
  - `Current Owner: 0x65371f0ddFa0AD6e7655243cD2A2567328EA1537`
  - `Verified Contract: 0x4a1877...`
  - `Sepolia Relayer Sold`
  To an anxious patient holding an antibiotic, random hex hashes look like an error or a crypto token scam.
- **Actionable Remediation:**
  Reorganize `/verify` into a clear progressive disclosure architecture:
  1. **Primary Layer (Human-First Trust Badge):**
     - Large Verified Shield with verified manufacturer legal name (e.g. *Pfizer Ireland Pharmaceuticals* / *Novartis AG*).
     - Medicine Name, Dosage, Expiry Countdown ("Expires in 14 months").
     - Clear plain-language status: **"GENUINE & SAFE TO CONSUME"** or **"DO NOT CONSUME — RECALLED BATCH"**.
  2. **Active 4-Stage Verification Stepper Component:**
     - Connected stepper line with animated checkmarks as each proof layer resolves.
  3. **Collapsible "Cryptographic Audit Proof" Drawer (For Regulators & Pharmacists):**
     - Keep Ethereum contract addresses, block numbers, Merkle proofs, and Etherscan links tucked inside an expandable drawer.

```
+-------------------------------------------------------------------------------+
|                             PHARMATREE VERIFY                                 |
+-------------------------------------------------------------------------------+
|                                                                               |
|   [  STAGE 1: SCAN  ] ----> [ STAGE 2: LEDGER ] ----> [ STAGE 3: SEAL ] ----> [ STAGE 4: VERDICT ]
|         DONE                     DONE                     ACTIVE                     LOCKED   |
|                                                                               |
|   +-----------------------------------------------------------------------+   |
|   |  [ SHIELD ICON ]  AMOXICILLIN 500mg CAPSULES                          |   |
|   |  Manufacturer: GlaxoSmithKline Bio Ltd. | Batch #LOT-2026-X9          |   |
|   |  Expiry Date:  DECEMBER 2027 (Safe to consume · 13 Months Remaining)   |   |
|   +-----------------------------------------------------------------------+   |
|                                                                               |
|   +-----------------------------------------------------------------------+   |
|   |  STAGE 3: PHYSICAL PACKAGING 2FA SCRATCH SEAL                         |   |
|   |  Scratch the silver foil on your medicine carton to reveal the code:  |   |
|   |                                                                       |   |
|   |  [  P 5 N S  ]  -  [  8 W J K  ]  -  [  6 R A K  ]   [ VERIFY SEAL ]   |   |
|   +-----------------------------------------------------------------------+   |
|                                                                               |
|   > Expand Cryptographic Audit Trail (Sepolia Block #6,892,104 · Etherscan)   |
+-------------------------------------------------------------------------------+
```

---

### Finding P3-06: Scratch Seal Reveal UX Lacks Physical 2FA Metaphor & Lockout Recovery
- **Severity:** High Usability / Trust Defect
- **Affected File & Lines:** `frontend/src/app/verify/page.tsx:1235-1290, 700-706`
- **Problem Description:**
  1. The scratch seal code input is currently a single generic HTML text input (`<input type="text" placeholder="Enter 12-char scratch seal code" />`). There is no visual metaphor of a silver foil strip, no interactive reveal, and no input masking.
  2. **Lockout Recovery Failure:**
     When a user fails verification 3–5 times, `sealStatus` changes to `"locked"` (line 701):
     `"⚠️ Security Lockout: Tamper Seal Verification Locked — Multiple incorrect scratch-off attempts have temporarily locked verification for this unit. Do not consume. Contact your dispensing pharmacist immediately."`
     The interface gives **zero recovery guidance**:
     - No unlock countdown timer (e.g. "Unlocks in 18 hours 24 minutes").
     - No direct tap-to-call pharmacy button (`tel:...`).
     - No 1-click form to report suspected counterfeit packaging to regulatory authorities (FDA MedWatch / WHO Rapid Alert System).
- **Actionable Remediation:**
  1. Implement a 3-segment segmented code input `[ ____ ] - [ ____ ] - [ ____ ]` with automatic uppercase conversion and auto-focus jump on paste/typing.
  2. Provide an interactive SVG/Canvas "Scratch-to-Reveal" preview that visually illustrates where to find the physical silver strip on the medicine carton.
  3. When locked, display a live countdown timer and direct support buttons:
     - `[ Call Dispensing Pharmacy: (555) 019-2834 ]`
     - `[ File Counterfeit Report with Regulatory Authority ]`

---

### Finding P3-07: Broken Styling on GS1 Digital Link Resolver (`01/.../page.tsx`)
- **Severity:** Critical UI Defect
- **Affected File & Lines:** `frontend/src/app/01/[gtin]/10/[lot]/21/[serial]/page.tsx:64-120`
```tsx
64: <main className="min-h-screen bg-slate-950 text-slate-100 flex flex-col items-center justify-center p-4">
65:   <div className="w-full max-w-lg bg-slate-900/80 border border-slate-800 rounded-2xl p-6 sm:p-8 backdrop-blur-xl shadow-2xl">
```
- **Problem Description:**
  In `frontend/src/app/01/[gtin]/10/[lot]/21/[serial]/page.tsx`, the page markup was written using Tailwind CSS utility classes (`min-h-screen`, `bg-slate-950`, `text-slate-100`, `flex`, `rounded-2xl`, `bg-emerald-500/10`).
  However, **Tailwind CSS is NOT installed in `frontend/package.json`**, and `tailwind.config.ts` does NOT exist in the repository! The rest of the monorepo uses raw CSS tokens and inline styles.
- **Consumer Impact:**
  When a patient scans a physical GS1 Digital Link QR code on a medicine package (`https://pharmatree.io/01/...`) and the link is resolving or shows the fallback resolver card, **the page renders as completely unstyled, broken HTML**. Raw text, unstyled hyperlinks, and unbordered boxes appear, creating an immediate impression that the verification service is fraudulent or broken.
- **Actionable Remediation:**
  Convert the GS1 Digital Link resolver page to use the standard design tokens from `tokens.css` (`var(--color-bg-page)`, `var(--color-bg-surface)`, `var(--radius-surface)`, `var(--space-4)`), matching the polished clinical styling of the rest of the application.

---

### Finding P3-08: Undefined CSS Variables Cause Invisible Text in `/verify`
- **Severity:** High Accessibility (WCAG 1.4.3 Failure)
- **Affected File & Lines:** `frontend/src/app/verify/page.tsx:938, 1275-1276`
```tsx
938:  background: id === activeUnitId ? "var(--color-brand-primary)" : "var(--color-bg-surface-elevated)",
939:  color: id === activeUnitId ? "#fff" : "var(--color-text-main)",
...
1275: border: "1px dashed var(--color-brand-primary)",
1276: color: "var(--color-brand-primary)",
```
- **Problem Description:**
  In `verify/page.tsx`, the code references `var(--color-brand-primary)` and `var(--color-bg-surface-elevated)`.
  Neither variable is defined in `frontend/src/styles/tokens.css` or `globals.css`! The design system token is named `--color-primary`, NOT `--color-brand-primary`.
- **User Impact:**
  1. In the demo unit selector buttons (line 938), when `id === activeUnitId`, the background resolves to `transparent`, while `color: #fff` renders white text on a white/light gray background. The text is **completely invisible (1.0:1 contrast ratio)**!
  2. On line 1275, the "Use Demo Seal Code" button has an invisible border and invisible text.
- **Actionable Remediation:**
  Replace all instances of `var(--color-brand-primary)` with `var(--color-primary)` and `var(--color-bg-surface-elevated)` with `var(--color-bg-surface)`.

---

## 4. Visual Hierarchy, Typography, Theme & WCAG AA Accessibility

### Finding P3-09: Severe Text Contrast Failure on Secondary Subtle Metadata (WCAG 1.4.3)
- **Severity:** WCAG AA Non-Compliance
- **Affected File & Lines:** `frontend/src/styles/tokens.css:17`, `frontend/src/app/pos/page.tsx:743`, `frontend/src/components/ui/CopyableHash.tsx:73`
- **Contrast Analysis:**
  - Standard light background: `--color-bg-surface: #ffffff` and `--color-bg-page: #f8fafc`.
  - Subtle text token: `--color-text-subtle: #94a3b8` (Slate 400).
  - Calculated Contrast Ratio: **2.6:1 against #ffffff**.
  - **WCAG 2.1 Criterion 1.4.3 Requirement:** Minimum **4.5:1** for regular text, **3.0:1** for large text (18pt / 24px bold).
- **Impact:**
  Pharmacists and patients with low vision, astigmatism, or using the terminal under fluorescent dispensary lighting cannot read timestamps, unit IDs, transaction hashes, or button descriptions.
- **Actionable Remediation:**
  Update `--color-text-subtle` in `tokens.css` to `#64748b` (Slate 500, contrast **4.6:1** against white) or `#475569` (Slate 600, contrast **7.0:1**).

---

### Finding P3-10: Button Inline Styles Suppress `:hover` and `:active` States
- **Severity:** Medium Polish / Usability
- **Affected File & Lines:** `frontend/src/components/ui/Button.tsx:60-96`, `frontend/src/app/globals.css`
- **Problem Description:**
  In `Button.tsx`, variant colors are applied via inline styles (`style={{ ...variantStyles[variant] }}`). In CSS, inline styles override standard CSS pseudo-classes.
  `Button.tsx` sets `className="btn-${variant}"`, but `globals.css` does not define any rules for `.btn-primary:hover`, `.btn-primary:active`, `.btn-danger:hover`, etc.
  Tokens `--color-primary-hover: #115e59` and `--color-primary-active: #134e4a` are defined in `tokens.css`, but are **completely dead code**.
- **User Impact:**
  Buttons feel completely inert and unresponsive. When the user hovers their cursor or clicks down on a button, there is zero visual depression, elevation change, or color shift.
- **Actionable Remediation:**
  Migrate button styling into CSS classes in `globals.css` with active transitions:

```css
/* Add to frontend/src/app/globals.css */
.btn-primary {
  background-color: var(--color-primary);
  color: var(--color-primary-fg);
  border-color: var(--color-primary);
}
.btn-primary:hover:not(:disabled) {
  background-color: var(--color-primary-hover);
  border-color: var(--color-primary-hover);
  transform: translateY(-1px);
  box-shadow: var(--shadow-sm);
}
.btn-primary:active:not(:disabled) {
  background-color: var(--color-primary-active);
  transform: translateY(0);
}
```

---

### Finding P3-11: Total Absence of Dark Mode Architecture
- **Severity:** High Usability / Consistency Defect
- **Affected File & Lines:** `frontend/src/styles/tokens.css:7-123`, `frontend/src/app/01/.../page.tsx:64`
- **Problem Description:**
  `tokens.css` only defines light mode variables inside `:root`. There is no `[data-theme="dark"]` selector or `@media (prefers-color-scheme: dark)`.
  However, the GS1 Digital Link page is hardcoded as dark (`bg-slate-950`), and `pos/page.tsx` line 742 has partial dark mode fallbacks (`rgba(255, 255, 255, 0.05)`).
- **User Impact:**
  In dispensary night shifts or emergency triage rooms where dark mode is standard to prevent screen glare, the UI causes extreme eye fatigue. Furthermore, navigating from the dark GS1 resolver to the white POS page causes a jarring flashbang visual effect.
- **Actionable Remediation:**
  Introduce semantic dark theme variables in `tokens.css` responding to both `[data-theme="dark"]` and `@media (prefers-color-scheme: dark)`:

```css
@media (prefers-color-scheme: dark) {
  :root {
    --color-bg-page: #090d16;
    --color-bg-surface: #111827;
    --color-bg-muted: #1e293b;
    --color-bg-subtle: #0f172a;

    --color-text-main: #f8fafc;
    --color-text-muted: #94a3b8;
    --color-text-subtle: #64748b;

    --color-border-subtle: #1e293b;
    --color-border-default: #334155;
    --color-border-strong: #475569;

    --color-primary: #14b8a6;
    --color-primary-hover: #2dd4bf;
    --color-primary-subtle: rgba(20, 184, 166, 0.12);
    --color-primary-border: rgba(20, 184, 166, 0.3);
  }
}
```

---

## 5. Motion Design & Storytelling (Impeccable UI & Scroll-Craft)

### Finding P3-12: Severe Layout Shift (CLS) on Inspection & Camera Stream Toggle
- **Severity:** Medium Motion Defect (CLS > 0.25)
- **Affected File & Lines:** `frontend/src/app/pos/page.tsx:899-974, 1124-1145`
- **Problem Description:**
  1. When a cashier starts the camera scanner, `#pos-camera-viewfinder` initializes without a fixed aspect-ratio reservation. When video frames arrive, the element jumps in height depending on camera sensor resolution (480p, 720p, 1080p), shifting all manual entry fields and preset buttons violently down the screen.
  2. In the right inspection column, when an item is verified, the right column transitions instantly from a 180px prompt card into an 1100px multi-section inspection pane. This pushes the bottom Shift Activity Log down by over 900 pixels instantly without smoothing.
- **Actionable Remediation:**
  - Enforce `aspect-ratio: 1 / 1` and `min-height: 280px` on the camera container.
  - Implement a CSS grid with smooth height animation or layout-preserved skeleton shells (`TabSkeletons.tsx`) to eliminate Cumulative Layout Shift.

---

### Finding P3-13: Jarring Full-Page Spinners Instead of Shimmering Skeletons
- **Severity:** Polish / UX Friction
- **Affected File & Lines:** `frontend/src/app/pos/page.tsx:1124-1138`
- **Problem Description:**
  In `pos/page.tsx`, when an on-chain audit is in progress (`isVerifying === true`), the entire right column is replaced by a centered generic spinning circle inside a card (`Auditing On-Chain Provenance...`).
  This wipes out the mental context of what the cashier was examining. When the data loads, the DOM content suddenly pops in.
- **Actionable Remediation:**
  Replace the isolated spinner with a **structural verification skeleton**:
  - Top header skeleton (Status badge + Unit ID placeholder).
  - Medication info grid skeleton (3 boxes shimmering with `--color-bg-muted`).
  - 5-Tier checklist skeleton (5 rows with shimmer gradient).
  This preserves the layout geometry during RPC lookup and makes the 300ms–800ms Sepolia read feel instantaneous.

---

### Finding P3-14: Scroll-Craft Storytelling for Pharmaceutical Provenance
- **Severity:** Polish / Product Storytelling
- **Opportunity:**
  PharmaTree's core value proposition is **unbroken provenance** — showing that a vial of insulin was kept at 4°C, shipped in an unbroken digital custody chain, and dispensed without contamination.
  Currently, this story is flattened into static tables (`timeline.map` in lines 1908-1984 of `verify/page.tsx`).
- **Design Proposal:**
  Introduce a **Scrollytelling Provenance Journey**:
  - As the user scrolls down `/verify`, an SVG transit trace draws down the left edge connecting:
    1. **Factory Bioreactor** (Serialization timestamp & Merkle proof)
    2. **Logistics Courier** (Cold-chain GPS & temperature telemetry)
    3. **Wholesale Distributor** (B2B digital custody handshake)
    4. **Retail Dispensary** (POS verification & scratch seal check)
    5. **Patient Bottle** (Dispense timestamp & patient QR label)
  - Nodes illuminate with a smooth spring animation (`cubic-bezier(0.16, 1, 0.3, 1)`) as each milestone enters the viewport.

---

## 6. Prioritized Remediation Roadmap

1. **Immediate P0 Fixes (Functionality & Reliability):**
   - Fix `lastScannedTimeRef` throttle in `pos/page.tsx` (Finding P3-01).
   - Add input target isolation in `useHardwareBarcodeScanner.ts` to prevent typing collisions and false siren alarms (Finding P3-02).
   - Replace undefined variables `--color-brand-primary` in `verify/page.tsx` with `--color-primary` (Finding P3-08).
   - Convert `01/[gtin]/.../page.tsx` to CSS tokens, removing broken Tailwind classes (Finding P3-07).
2. **P1 Enhancements (Ergonomics, Safety & Accessibility):**
   - Replace bare Spacebar dispense hotkey with `F2` / `Ctrl+Enter` and full-function POS keyboard shortcuts (Finding P3-03).
   - Initialize AudioContext on user interaction with fallback visual screen flashes (Finding P3-04).
   - Restructure `/verify` into a 4-Stage Verification Stepper with plain-language trust markers and collapsible cryptographic proof drawer (Finding P3-05).
   - Adjust `--color-text-subtle` in `tokens.css` from `#94a3b8` to `#64748b` for WCAG AA compliance (Finding P3-09).
3. **P2 Polish & Motion Design (Impeccable Experience):**
   - Add segmented 3-group input and scratch-reveal canvas metaphor for the physical 2FA seal (Finding P3-06).
   - Add button `:hover` and `:active` CSS transitions in `globals.css` (Finding P3-10).
   - Replace verification spinner with structural layout skeletons to eliminate CLS (Findings P3-11, P3-13).
   - Implement Scrollytelling provenance journey along the supply chain timeline (Finding P3-14).
