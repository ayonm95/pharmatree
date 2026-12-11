# Security Policy — PharmaTree

## 1. Trust model

PharmaTree is a Sepolia testnet showcase. The contract `PharmaTreeV3` is the only authority: there is no server, database, API key or server-held private key. Users sign with their own wallets.

- **Admin**: one externally owned account holds `DEFAULT_ADMIN_ROLE` and can grant any role. Its key is the most sensitive item in the system; a multisig would be needed for real use.
- **Browser app**: builds transactions and reads events through a public RPC. A dishonest RPC could show false data; check important facts on Etherscan.

## 2. Threats and defences

| Threat | Defence |
|---|---|
| Unregistered pack code | Verify shows "Not found". |
| Copied QR code | The pack sells once; later scans show "Already sold". Nothing distinguishes a copy **before** that sale. |
| Selling or sending stock you do not hold | Contract checks the owner and role. |
| Taking someone else's delivery | Only the named receiver can confirm. |
| Sender changes a shipment before it is accepted | Cancelling bumps the nonce; the old confirmation fails. |
| Registering extra packs | Capped at the declared count. |
| Selling recalled or expired stock | Refused by the contract. |
| Partial multi-step action | Multicall is atomic: all steps or none. |

## 3. Known limitations

1. Testnet only; test ETH has no value.
2. Pack codes, holder addresses, quantities and movements are public on chain.
3. No scratch-off seal or GS1 serialisation.
4. The chain records what role holders submit. It cannot check what is inside a pack.
5. Anyone who sees an unsold pack's label can copy it.

---

## 4. Reporting a Vulnerability

If you discover a security vulnerability or design gap in PharmaTree:

1. **Do Not File a Public GitHub Issue**.
2. **Email the Security Contact**: Send details, proof-of-concept steps, and affected contract or page to:
   - Email: **ayonmoitra57@gmail.com** (or contact repository maintainers privately via GitHub Security Advisories).
3. **Response Timeline**:
   - Initial acknowledgement: within 24 hours.
   - Assessment and mitigation plan: within 72 hours.
   - Fix deployment: dependent on severity (critical issues within 24 hours).
