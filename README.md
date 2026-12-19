# FinTrust — AI-Powered & Blockchain-Audited Smart Lending Platform

FinTrust is a full-stack digital lending platform connecting borrowers, institutional lenders, and compliance auditors across five integrated trust layers:

1. **AI/ML Credit Risk Assessment (`server/mlEngine.ts` + `ml_model/train_reference.py`)**: Trains an in-process 15-tree Random Forest classifier (Gini impurity CART estimators) on a 1,200-sample synthetic non-sensitive financial dataset with an 80/20 stratified split, live confusion matrix evaluation, feature importances, and human-readable risk explanations.
2. **Tamper-Evident Blockchain Ledger (`server/blockchainEngine.ts`)**: Append-only SHA-256 hash-linked ledger persisted in SQLite (`data/fintrust.db`), with ECDSA block signatures and an Auditor tamper-detection simulator.
3. **Solidity Smart Contract (`contracts/FinTrustLoanManager.sol` + `server/smartContractEngine.ts`)**: Compiled on boot with `solc` (`^0.8.20`) and executed with `ethers` ABI encoding to enforce approval-before-disbursement, single-disbursement, and repayment-balance invariants, including a 6-scenario verification test suite.
4. **Digital Identity & RBAC (`server/identityEngine.ts`)**: Scrypt-salted password hashing, HMAC-SHA256 JWT sessions held in React memory, Role-Based Access Control (`borrower`, `lender`, `admin`), Ethereum-compatible DIDs, and ECDSA-signed W3C-style Verifiable Credentials.
5. **Decentralized IPFS Storage (`server/ipfsEngine.ts`)**: Generates PDF loan agreements via `pdfkit`, computes authentic IPFS CIDv1 (`bafkrei...`) identifiers, stores content-addressed blocks locally in `data/ipfs_blocks/`, and supports optional pinning to **Pinata IPFS** when `PINATA_JWT` is configured.

## Quick Start

```bash
npm install
npm run dev
```

The server listens on `http://localhost:3000`.

## Environment Variables (`.env.example`)

- `JWT_SECRET` — Optional 32+ character signing key for JWTs (auto-generated securely in memory if omitted).
- `PINATA_JWT` — Optional Pinata API JWT to pin generated/uploaded loan agreement PDFs to Pinata's IPFS network. Without this credential, FinTrust transparently uses its local content-addressed CIDv1 IPFS blockstore (`data/ipfs_blocks/`).
- `PINATA_GATEWAY` — Optional custom Pinata gateway URL.

## Seeded Demo Accounts

| Role | Name | Email | Password |
| :--- | :--- | :--- | :--- |
| Institutional Lender | Meera Nair | `meera.lender@fintrust.demo` | `Lender@2026` |
| Compliance Auditor / Admin | Arvind Kulkarni | `arvind.auditor@fintrust.demo` | `Auditor@2026` |
| Sample Borrower | Ananya Verma | `ananya.demo@fintrust.demo` | `Borrower@2026` |

## Complete End-to-End Hackathon Demo Journey

1. Open **Create Identity** (`/register`) to register a fresh Borrower account (starts `INCOMPLETE`, zero prefilled personal data).
2. Complete the 4-step **Profile Wizard**, **Digital Identity & Demo KYC** (Aadhaar/PAN demo validation, OCR document upload, WebAuthn passkey or 6-digit MFA PIN, and handwritten signature upload + explicit signer consent).
3. Open **Apply for Loan**, upload employment-specific verification documents (validated via multimodal OCR), and submit to score the application with the Random Forest model and record `LOAN_APPLIED` + `AI_RISK_ASSESSED` blocks.
4. Inspect the prediction, feature drivers, and 3×3 Confusion Matrix in **AI Risk Engine**.
5. Sign in as Lender (**Meera Nair**), open **Approval & Review**, inspect borrower documents and uploaded signature, approve the loan, click **Disburse via Smart Contract**, and click **Generate Signed Confirmation PDF** (embedding the borrower's actual uploaded signature and anchoring the CIDv1 PDF to IPFS).
6. Sign back in as the Borrower, download the signed loan confirmation PDF, open **Loan Repayment**, and submit a repayment (updates outstanding balance on the smart contract and ledger).
7. Sign in as Auditor (**Arvind Kulkarni**), open **Blockchain Explorer**, click **Modify Test Record**, and click **Verify Blockchain** to demonstrate cryptographic tamper detection.
