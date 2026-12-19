// SPDX-License-Identifier: MIT
pragma solidity >=0.8.20 <0.10.0;

/**
 * @title FinTrustLoanManager
 * @notice Enforces deterministic lifecycle invariants for FinTrust smart loans.
 */
contract FinTrustLoanManager {
    enum LoanStatus {
        Pending,
        Approved,
        Rejected,
        Disbursed,
        Repaid
    }

    struct LoanRecord {
        string loanId;
        address borrower;
        uint256 principalAmount;
        uint256 outstandingBalance;
        LoanStatus status;
        bool exists;
        uint256 approvedAt;
        uint256 disbursedAt;
        string decisionReason;
        string ipfsCid;
    }

    address public admin;
    mapping(address => bool) public authorizedLenders;
    mapping(string => LoanRecord) private loans;

    event LoanRegistered(string indexed loanId, address indexed borrower, uint256 amount);
    event LoanApproved(string indexed loanId, address indexed lender, uint256 amount, string reason);
    event LoanRejected(string indexed loanId, address indexed lender, string reason);
    event LoanDisbursed(string indexed loanId, address indexed borrower, uint256 amount);
    event RepaymentRecorded(string indexed loanId, address indexed borrower, uint256 amount, uint256 remainingBalance);
    event AgreementAnchored(string indexed loanId, string ipfsCid);

    modifier onlyAuthorizedLender() {
        require(authorizedLenders[msg.sender] || msg.sender == admin, "FinTrust: Caller is not an authorized lender");
        _;
    }

    constructor() {
        admin = msg.sender;
        authorizedLenders[msg.sender] = true;
    }

    function authorizeLender(address lender) external {
        require(msg.sender == admin, "FinTrust: Only admin can authorize lenders");
        authorizedLenders[lender] = true;
    }

    function registerApplication(string calldata loanId, address borrower, uint256 principalAmount) external {
        require(!loans[loanId].exists, "FinTrust: Loan ID already exists");
        require(principalAmount > 0, "FinTrust: Principal must be positive");

        loans[loanId] = LoanRecord({
            loanId: loanId,
            borrower: borrower,
            principalAmount: principalAmount,
            outstandingBalance: principalAmount,
            status: LoanStatus.Pending,
            exists: true,
            approvedAt: 0,
            disbursedAt: 0,
            decisionReason: "",
            ipfsCid: ""
        });

        emit LoanRegistered(loanId, borrower, principalAmount);
    }

    function approveLoan(string calldata loanId, string calldata reason) external onlyAuthorizedLender {
        LoanRecord storage loan = loans[loanId];
        require(loan.exists, "FinTrust: Loan does not exist");
        require(loan.status == LoanStatus.Pending, "FinTrust: Loan is not pending");

        loan.status = LoanStatus.Approved;
        loan.approvedAt = block.timestamp;
        loan.decisionReason = reason;

        emit LoanApproved(loanId, msg.sender, loan.principalAmount, reason);
    }

    function rejectLoan(string calldata loanId, string calldata reason) external onlyAuthorizedLender {
        LoanRecord storage loan = loans[loanId];
        require(loan.exists, "FinTrust: Loan does not exist");
        require(loan.status == LoanStatus.Pending, "FinTrust: Loan is not pending");

        loan.status = LoanStatus.Rejected;
        loan.decisionReason = reason;

        emit LoanRejected(loanId, msg.sender, reason);
    }

    function disburseLoan(string calldata loanId) external onlyAuthorizedLender {
        LoanRecord storage loan = loans[loanId];
        require(loan.exists, "FinTrust: Loan does not exist");
        require(loan.status != LoanStatus.Rejected, "FinTrust: Rejected loans cannot be disbursed");
        require(loan.status != LoanStatus.Disbursed && loan.status != LoanStatus.Repaid, "FinTrust: Loan already disbursed");
        require(loan.status == LoanStatus.Approved, "FinTrust: Loan must be approved before disbursement");

        loan.status = LoanStatus.Disbursed;
        loan.disbursedAt = block.timestamp;

        emit LoanDisbursed(loanId, loan.borrower, loan.principalAmount);
    }

    function recordRepayment(string calldata loanId, uint256 amount) external {
        LoanRecord storage loan = loans[loanId];
        require(loan.exists, "FinTrust: Loan does not exist");
        require(loan.status == LoanStatus.Disbursed, "FinTrust: Loan has not been disbursed");
        require(amount > 0, "FinTrust: Repayment amount must be greater than zero");
        require(amount <= loan.outstandingBalance, "FinTrust: Repayment exceeds outstanding balance");

        loan.outstandingBalance -= amount;
        if (loan.outstandingBalance == 0) {
            loan.status = LoanStatus.Repaid;
        }

        emit RepaymentRecorded(loanId, loan.borrower, amount, loan.outstandingBalance);
    }

    function anchorAgreementCid(string calldata loanId, string calldata ipfsCid) external onlyAuthorizedLender {
        LoanRecord storage loan = loans[loanId];
        require(loan.exists, "FinTrust: Loan does not exist");
        loan.ipfsCid = ipfsCid;
        emit AgreementAnchored(loanId, ipfsCid);
    }

    function getLoan(string calldata loanId) external view returns (LoanRecord memory) {
        require(loans[loanId].exists, "FinTrust: Loan does not exist");
        return loans[loanId];
    }
}
