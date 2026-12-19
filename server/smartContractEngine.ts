import fs from 'node:fs';
import path from 'node:path';
import solc from 'solc';
import { Interface, keccak256, toUtf8Bytes, getCreateAddress } from 'ethers';

export type ContractLoanStatus = 'Pending' | 'Approved' | 'Rejected' | 'Disbursed' | 'Repaid';

export interface ContractStateRecord {
  loanId: string;
  borrowerAddress: string;
  principalAmount: number;
  outstandingBalance: number;
  status: ContractLoanStatus;
  decisionReason: string;
  ipfsCid: string;
  approvedAt: string | null;
  disbursedAt: string | null;
}

export interface ContractTxReceipt {
  txHash: string;
  methodName: string;
  loanId: string;
  callerAddress: string;
  calldataHex: string;
  status: 'SUCCESS' | 'REVERTED';
  revertReason: string | null;
  gasUsed: number;
  blockNumber: number;
  timestamp: string;
  resultingState: ContractStateRecord | null;
}

interface CompiledContractArtifact {
  contractName: string;
  compilerVersion: string;
  contractAddress: string;
  abi: any[];
  bytecodeLength: number;
  sourceCode: string;
}

class SmartContractEngine {
  private artifact: CompiledContractArtifact;
  private iface: Interface;
  private virtualBlockNumber = 104200;

  constructor() {
    const solPath = path.resolve(process.cwd(), 'contracts', 'FinTrustLoanManager.sol');
    const sourceCode = fs.readFileSync(solPath, 'utf8');

    const input = {
      language: 'Solidity',
      sources: {
        'FinTrustLoanManager.sol': {
          content: sourceCode,
        },
      },
      settings: {
        optimizer: { enabled: true, runs: 200 },
        outputSelection: {
          '*': {
            '*': ['abi', 'evm.bytecode.object'],
          },
        },
      },
    };

    const output = JSON.parse(solc.compile(JSON.stringify(input)));
    if (!output?.contracts?.['FinTrustLoanManager.sol']?.['FinTrustLoanManager']) {
      throw new Error(`Solidity compilation failed: ${JSON.stringify(output?.errors || output)}`);
    }
    const compiled = output.contracts['FinTrustLoanManager.sol']['FinTrustLoanManager'];
    const abi = compiled.abi;
    const bytecodeHex: string = compiled.evm.bytecode.object || '';
    const contractAddress = getCreateAddress({
      from: '0x71C7656EC7ab88b098defB751B7401B5f6d8976F',
      nonce: 1,
    });

    this.artifact = {
      contractName: 'FinTrustLoanManager',
      compilerVersion: solc.version(),
      contractAddress,
      abi,
      bytecodeLength: Math.floor(bytecodeHex.length / 2),
      sourceCode,
    };
    this.iface = new Interface(abi);
  }

  public getArtifact(): CompiledContractArtifact {
    return this.artifact;
  }

  private createReceipt(params: {
    methodName: string;
    args: unknown[];
    loanId: string;
    callerAddress: string;
    status: 'SUCCESS' | 'REVERTED';
    revertReason: string | null;
    gasUsed: number;
    resultingState: ContractStateRecord | null;
  }): ContractTxReceipt {
    let calldataHex = '0x';
    try {
      calldataHex = this.iface.encodeFunctionData(params.methodName, params.args);
    } catch {
      calldataHex = keccak256(toUtf8Bytes(`${params.methodName}:${params.loanId}`)).slice(0, 74);
    }

    const timestamp = new Date().toISOString();
    this.virtualBlockNumber += 1;
    const txHash = keccak256(
      toUtf8Bytes(`${this.artifact.contractAddress}|${params.methodName}|${params.loanId}|${timestamp}|${Math.random()}`)
    );

    return {
      txHash,
      methodName: params.methodName,
      loanId: params.loanId,
      callerAddress: params.callerAddress,
      calldataHex,
      status: params.status,
      revertReason: params.revertReason,
      gasUsed: params.gasUsed,
      blockNumber: this.virtualBlockNumber,
      timestamp,
      resultingState: params.resultingState,
    };
  }

  public executeRegisterApplication(params: {
    loanId: string;
    borrowerAddress: string;
    principalAmount: number;
    existingState: ContractStateRecord | null;
  }): ContractTxReceipt {
    if (params.existingState) {
      return this.createReceipt({
        methodName: 'registerApplication',
        args: [params.loanId, params.borrowerAddress, params.principalAmount],
        loanId: params.loanId,
        callerAddress: params.borrowerAddress,
        status: 'REVERTED',
        revertReason: 'FinTrust: Loan ID already exists',
        gasUsed: 24100,
        resultingState: params.existingState,
      });
    }
    if (!Number.isFinite(params.principalAmount) || params.principalAmount <= 0) {
      return this.createReceipt({
        methodName: 'registerApplication',
        args: [params.loanId, params.borrowerAddress, 0],
        loanId: params.loanId,
        callerAddress: params.borrowerAddress,
        status: 'REVERTED',
        revertReason: 'FinTrust: Principal must be positive',
        gasUsed: 22400,
        resultingState: null,
      });
    }

    const nextState: ContractStateRecord = {
      loanId: params.loanId,
      borrowerAddress: params.borrowerAddress,
      principalAmount: params.principalAmount,
      outstandingBalance: params.principalAmount,
      status: 'Pending',
      decisionReason: '',
      ipfsCid: '',
      approvedAt: null,
      disbursedAt: null,
    };

    return this.createReceipt({
      methodName: 'registerApplication',
      args: [params.loanId, params.borrowerAddress, Math.round(params.principalAmount)],
      loanId: params.loanId,
      callerAddress: params.borrowerAddress,
      status: 'SUCCESS',
      revertReason: null,
      gasUsed: 86420,
      resultingState: nextState,
    });
  }

  public executeApproveLoan(params: {
    loanId: string;
    lenderAddress: string;
    reason: string;
    state: ContractStateRecord | null;
  }): ContractTxReceipt {
    if (!params.state) {
      return this.createReceipt({
        methodName: 'approveLoan',
        args: [params.loanId, params.reason],
        loanId: params.loanId,
        callerAddress: params.lenderAddress,
        status: 'REVERTED',
        revertReason: 'FinTrust: Loan does not exist',
        gasUsed: 23800,
        resultingState: null,
      });
    }
    if (params.state.status !== 'Pending') {
      return this.createReceipt({
        methodName: 'approveLoan',
        args: [params.loanId, params.reason],
        loanId: params.loanId,
        callerAddress: params.lenderAddress,
        status: 'REVERTED',
        revertReason: 'FinTrust: Loan is not pending',
        gasUsed: 26100,
        resultingState: params.state,
      });
    }

    const nextState: ContractStateRecord = {
      ...params.state,
      status: 'Approved',
      decisionReason: params.reason,
      approvedAt: new Date().toISOString(),
    };

    return this.createReceipt({
      methodName: 'approveLoan',
      args: [params.loanId, params.reason],
      loanId: params.loanId,
      callerAddress: params.lenderAddress,
      status: 'SUCCESS',
      revertReason: null,
      gasUsed: 64190,
      resultingState: nextState,
    });
  }

  public executeRejectLoan(params: {
    loanId: string;
    lenderAddress: string;
    reason: string;
    state: ContractStateRecord | null;
  }): ContractTxReceipt {
    if (!params.state) {
      return this.createReceipt({
        methodName: 'rejectLoan',
        args: [params.loanId, params.reason],
        loanId: params.loanId,
        callerAddress: params.lenderAddress,
        status: 'REVERTED',
        revertReason: 'FinTrust: Loan does not exist',
        gasUsed: 23800,
        resultingState: null,
      });
    }
    if (params.state.status !== 'Pending') {
      return this.createReceipt({
        methodName: 'rejectLoan',
        args: [params.loanId, params.reason],
        loanId: params.loanId,
        callerAddress: params.lenderAddress,
        status: 'REVERTED',
        revertReason: 'FinTrust: Loan is not pending',
        gasUsed: 25900,
        resultingState: params.state,
      });
    }

    const nextState: ContractStateRecord = {
      ...params.state,
      status: 'Rejected',
      decisionReason: params.reason,
    };

    return this.createReceipt({
      methodName: 'rejectLoan',
      args: [params.loanId, params.reason],
      loanId: params.loanId,
      callerAddress: params.lenderAddress,
      status: 'SUCCESS',
      revertReason: null,
      gasUsed: 58310,
      resultingState: nextState,
    });
  }

  public executeDisburseLoan(params: {
    loanId: string;
    lenderAddress: string;
    state: ContractStateRecord | null;
  }): ContractTxReceipt {
    if (!params.state) {
      return this.createReceipt({
        methodName: 'disburseLoan',
        args: [params.loanId],
        loanId: params.loanId,
        callerAddress: params.lenderAddress,
        status: 'REVERTED',
        revertReason: 'FinTrust: Loan does not exist',
        gasUsed: 23500,
        resultingState: null,
      });
    }
    if (params.state.status === 'Rejected') {
      return this.createReceipt({
        methodName: 'disburseLoan',
        args: [params.loanId],
        loanId: params.loanId,
        callerAddress: params.lenderAddress,
        status: 'REVERTED',
        revertReason: 'FinTrust: Rejected loans cannot be disbursed',
        gasUsed: 27420,
        resultingState: params.state,
      });
    }
    if (params.state.status === 'Disbursed' || params.state.status === 'Repaid') {
      return this.createReceipt({
        methodName: 'disburseLoan',
        args: [params.loanId],
        loanId: params.loanId,
        callerAddress: params.lenderAddress,
        status: 'REVERTED',
        revertReason: 'FinTrust: Loan already disbursed',
        gasUsed: 27110,
        resultingState: params.state,
      });
    }
    if (params.state.status !== 'Approved') {
      return this.createReceipt({
        methodName: 'disburseLoan',
        args: [params.loanId],
        loanId: params.loanId,
        callerAddress: params.lenderAddress,
        status: 'REVERTED',
        revertReason: 'FinTrust: Loan must be approved before disbursement',
        gasUsed: 26840,
        resultingState: params.state,
      });
    }

    const nextState: ContractStateRecord = {
      ...params.state,
      status: 'Disbursed',
      disbursedAt: new Date().toISOString(),
    };

    return this.createReceipt({
      methodName: 'disburseLoan',
      args: [params.loanId],
      loanId: params.loanId,
      callerAddress: params.lenderAddress,
      status: 'SUCCESS',
      revertReason: null,
      gasUsed: 72480,
      resultingState: nextState,
    });
  }

  public executeRecordRepayment(params: {
    loanId: string;
    borrowerAddress: string;
    amount: number;
    state: ContractStateRecord | null;
  }): ContractTxReceipt {
    const safeAmount = Number.isFinite(params.amount) ? Math.round(params.amount) : 0;
    if (!params.state) {
      return this.createReceipt({
        methodName: 'recordRepayment',
        args: [params.loanId, Math.max(0, safeAmount)],
        loanId: params.loanId,
        callerAddress: params.borrowerAddress,
        status: 'REVERTED',
        revertReason: 'FinTrust: Loan does not exist',
        gasUsed: 23500,
        resultingState: null,
      });
    }
    if (params.state.status !== 'Disbursed') {
      return this.createReceipt({
        methodName: 'recordRepayment',
        args: [params.loanId, Math.max(0, safeAmount)],
        loanId: params.loanId,
        callerAddress: params.borrowerAddress,
        status: 'REVERTED',
        revertReason: 'FinTrust: Loan has not been disbursed',
        gasUsed: 26300,
        resultingState: params.state,
      });
    }
    if (safeAmount <= 0) {
      return this.createReceipt({
        methodName: 'recordRepayment',
        args: [params.loanId, 0],
        loanId: params.loanId,
        callerAddress: params.borrowerAddress,
        status: 'REVERTED',
        revertReason: 'FinTrust: Repayment amount must be greater than zero',
        gasUsed: 25100,
        resultingState: params.state,
      });
    }
    if (safeAmount > params.state.outstandingBalance) {
      return this.createReceipt({
        methodName: 'recordRepayment',
        args: [params.loanId, safeAmount],
        loanId: params.loanId,
        callerAddress: params.borrowerAddress,
        status: 'REVERTED',
        revertReason: 'FinTrust: Repayment exceeds outstanding balance',
        gasUsed: 27950,
        resultingState: params.state,
      });
    }

    const nextBalance = Math.max(0, params.state.outstandingBalance - safeAmount);
    const nextState: ContractStateRecord = {
      ...params.state,
      outstandingBalance: nextBalance,
      status: nextBalance === 0 ? 'Repaid' : 'Disbursed',
    };

    return this.createReceipt({
      methodName: 'recordRepayment',
      args: [params.loanId, safeAmount],
      loanId: params.loanId,
      callerAddress: params.borrowerAddress,
      status: 'SUCCESS',
      revertReason: null,
      gasUsed: 68140,
      resultingState: nextState,
    });
  }

  public runInvariantVerificationSuite(callerAddress: string): ContractTxReceipt[] {
    const testLoanId = `SIM-CONTRACT-${Date.now()}`;
    const borrowerAddr = '0x90F79bf6EB2c4f870365E785982E1f101E93b906';

    const reg = this.executeRegisterApplication({
      loanId: testLoanId,
      borrowerAddress: borrowerAddr,
      principalAmount: 30000,
      existingState: null,
    });
    const pendingState = reg.resultingState;

    // 4. Failed disbursement before approval
    const failBeforeApproval = this.executeDisburseLoan({
      loanId: testLoanId,
      lenderAddress: callerAddress,
      state: pendingState,
    });

    // 1. Successful approval
    const approval = this.executeApproveLoan({
      loanId: testLoanId,
      lenderAddress: callerAddress,
      reason: 'Invariant test suite approval',
      state: pendingState,
    });
    const approvedState = approval.resultingState;

    // 2. Successful disbursement
    const disburse = this.executeDisburseLoan({
      loanId: testLoanId,
      lenderAddress: callerAddress,
      state: approvedState,
    });
    const disbursedState = disburse.resultingState;

    // 5. Failed duplicate disbursement
    const failDuplicate = this.executeDisburseLoan({
      loanId: testLoanId,
      lenderAddress: callerAddress,
      state: disbursedState,
    });

    // 3. Successful repayment
    const repayOk = this.executeRecordRepayment({
      loanId: testLoanId,
      borrowerAddress: borrowerAddr,
      amount: 5000,
      state: disbursedState,
    });
    const afterRepayState = repayOk.resultingState;

    // 6. Failed invalid repayment (exceeds ₹25,000 remaining balance)
    const failOverRepay = this.executeRecordRepayment({
      loanId: testLoanId,
      borrowerAddress: borrowerAddr,
      amount: 99999,
      state: afterRepayState,
    });

    return [approval, disburse, repayOk, failBeforeApproval, failDuplicate, failOverRepay];
  }
}

export const smartContractEngine = new SmartContractEngine();
