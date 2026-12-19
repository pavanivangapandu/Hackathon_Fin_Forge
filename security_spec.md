# FinTrust Firestore Security Specification

## 1. Data Invariants
- Every document in `users/{userId}`, `userProfiles/{userId}`, and `identityVerifications/{userId}` is strictly owned by `request.auth.uid == userId`.
- Users cannot self-assign `role: "admin"` on `users/{userId}` creation or escalate `role` on updates.
- `loanApplications/{loanId}` requires `borrowerId == request.auth.uid` on creation and starts strictly in `status == "Pending"`.
- Borrowers can only read/list their own `loanApplications`, `loanDocuments`, `repayments`, `notifications`, and `loginActivity`.
- Lenders (verified via `users/{uid}.data.role == 'lender'`) and Admins (verified via `admins/{uid}` or verified runtime owner email) have scoped read/review access without exposing private PII updates to unauthorized users.
- Document IDs must match `^[a-zA-Z0-9_-]+$` and all strings have explicit `.size()` bounds.

## 2. Dirty Dozen Attack Payloads (Must Return PERMISSION_DENIED)
1. Unauthenticated read on `/users/{uid}`.
2. Self-registration creating `/users/{uid}` with `role: "admin"`.
3. User A reading or writing `/userProfiles/{userB}`.
4. User A reading or writing `/identityVerifications/{userB}`.
5. User A updating `/users/{userA}` to inject `role: "lender"` or `"admin"`.
6. User A creating `/loanApplications/{id}` with `borrowerId: userB`.
7. User A creating `/loanApplications/{id}` directly with `status: "Disbursed"`.
8. Unbounded string payload (`> 500` chars) in `fullName` or document ID.
9. Shadow field injection (`isAdmin: true`) on `userProfiles` or `users`.
10. Blanket `list` query on `loanDocuments` without `uid == request.auth.uid`.
11. User A deleting or modifying another user's `repayments/{id}`.
12. User A writing `notifications` for `uid: userB`.
