import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { verifyMessage, Wallet } from 'ethers';

export type LedgerEventType =
  | 'GENESIS'
  | 'BORROWER_REGISTERED'
  | 'LENDER_REGISTERED'
  | 'AUDITOR_REGISTERED'
  | 'LOAN_APPLIED'
  | 'LOAN_APPLICATION_UPDATED'
  | 'AI_RISK_ASSESSED'
  | 'LOAN_APPROVED'
  | 'LOAN_REJECTED'
  | 'LOAN_DISBURSED'
  | 'LOAN_COMPLETED'
  | 'REPAYMENT_COMPLETED'
  | 'REPAYMENT_FAILED'
  | 'PAYMENT_REFUNDED'
  | 'PAYMENT_REVERSED'
  | 'REPAYMENT_SCHEDULE_UPDATED'
  | 'CREDIT_SCORE_UPDATED'
  | 'MANDATE_AUTHORIZED'
  | 'DISPUTE_SUBMITTED'
  | 'DISPUTE_RESOLVED'
  | 'IPFS_AGREEMENT_ANCHORED'
  | 'SIGNATURE_CONSENT_RECORDED';

export interface LedgerBlock {
  blockIndex: number;
  txId: string;
  loanId: string;
  eventType: LedgerEventType;
  actorDid: string;
  timestamp: string;
  payloadJson: string;
  previousHash: string;
  currentHash: string;
  signature: string;
}

export interface TamperMismatch {
  blockIndex: number;
  txId: string;
  loanId: string;
  eventType: string;
  issue: 'HASH_MISMATCH' | 'PREVIOUS_HASH_BROKEN' | 'SIGNATURE_INVALID';
  storedHash: string;
  recalculatedHash: string;
  expectedPreviousHash?: string;
  actualPreviousHash?: string;
}

export interface BlockVerificationDetail {
  blockIndex: number;
  txId: string;
  loanId: string;
  eventType: string;
  hashValid: boolean;
  linkValid: boolean;
  signatureValid: boolean;
  verified: boolean;
  storedHash: string;
  recalculatedHash: string;
}

export interface ChainVerificationResult {
  valid: boolean;
  checkedBlocks: number;
  verifiedCount: number;
  failedCount: number;
  verifiedAt: string;
  headHash: string;
  validatorAddress: string;
  mismatches: TamperMismatch[];
  blockStatuses: BlockVerificationDetail[];
}

const VALIDATOR_KEY = crypto
  .createHash('sha256')
  .update(process.env.JWT_SECRET || 'fintrust-ledger-validator-node-key')
  .digest('hex');
const validatorWallet = new Wallet(`0x${VALIDATOR_KEY}`);

export const VALIDATOR_ADDRESS = validatorWallet.address;

export function computeBlockHash(params: {
  blockIndex: number;
  txId: string;
  loanId: string;
  eventType: string;
  actorDid: string;
  timestamp: string;
  payloadJson: string;
  previousHash: string;
}): string {
  const preimage = [
    String(params.blockIndex),
    params.txId,
    params.loanId,
    params.eventType,
    params.actorDid,
    params.timestamp,
    params.payloadJson,
    params.previousHash,
  ].join('|');
  return '0x' + crypto.createHash('sha256').update(preimage).digest('hex');
}

export async function signBlockHash(blockHash: string): Promise<string> {
  return validatorWallet.signMessage(blockHash);
}

export function verifyBlockSignature(blockHash: string, signature: string): boolean {
  try {
    const recovered = verifyMessage(blockHash, signature);
    return recovered.toLowerCase() === validatorWallet.address.toLowerCase();
  } catch {
    return false;
  }
}

export function verifyLedgerChain(blocks: LedgerBlock[]): ChainVerificationResult {
  const sorted = [...blocks].sort((a, b) => a.blockIndex - b.blockIndex);
  const mismatches: TamperMismatch[] = [];
  const blockStatuses: BlockVerificationDetail[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const block = sorted[i];
    const recalculated = computeBlockHash({
      blockIndex: block.blockIndex,
      txId: block.txId,
      loanId: block.loanId,
      eventType: block.eventType,
      actorDid: block.actorDid,
      timestamp: block.timestamp,
      payloadJson: block.payloadJson,
      previousHash: block.previousHash,
    });

    const hashValid = recalculated === block.currentHash;
    if (!hashValid) {
      mismatches.push({
        blockIndex: block.blockIndex,
        txId: block.txId,
        loanId: block.loanId,
        eventType: block.eventType,
        issue: 'HASH_MISMATCH',
        storedHash: block.currentHash,
        recalculatedHash: recalculated,
      });
    }

    let linkValid = true;
    if (i > 0) {
      const prev = sorted[i - 1];
      if (block.previousHash !== prev.currentHash) {
        linkValid = false;
        mismatches.push({
          blockIndex: block.blockIndex,
          txId: block.txId,
          loanId: block.loanId,
          eventType: block.eventType,
          issue: 'PREVIOUS_HASH_BROKEN',
          storedHash: block.currentHash,
          recalculatedHash: recalculated,
          expectedPreviousHash: prev.currentHash,
          actualPreviousHash: block.previousHash,
        });
      }
    }

    const signatureValid = verifyBlockSignature(recalculated, block.signature);
    if (!signatureValid && hashValid) {
      mismatches.push({
        blockIndex: block.blockIndex,
        txId: block.txId,
        loanId: block.loanId,
        eventType: block.eventType,
        issue: 'SIGNATURE_INVALID',
        storedHash: block.currentHash,
        recalculatedHash: recalculated,
      });
    }

    blockStatuses.push({
      blockIndex: block.blockIndex,
      txId: block.txId,
      loanId: block.loanId,
      eventType: block.eventType,
      hashValid,
      linkValid,
      signatureValid,
      verified: hashValid && linkValid && signatureValid,
      storedHash: block.currentHash,
      recalculatedHash: recalculated,
    });
  }

  const headHash = sorted.length > 0 ? sorted[sorted.length - 1].currentHash : '0x0';
  const verifiedCount = blockStatuses.filter((b) => b.verified).length;
  const failedCount = blockStatuses.length - verifiedCount;

  return {
    valid: mismatches.length === 0,
    checkedBlocks: sorted.length,
    verifiedCount,
    failedCount,
    verifiedAt: new Date().toISOString(),
    headHash,
    validatorAddress: validatorWallet.address,
    mismatches,
    blockStatuses,
  };
}
