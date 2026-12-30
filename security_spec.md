# Security Specification — World Quant Brain Firestore Rules

## 1. Data Invariants
1. Every document lives strictly under `/users/{userId}/...` and belongs solely to the authenticated, email-verified user whose `request.auth.uid == userId`.
2. `ownerId` is immutable and MUST equal `request.auth.uid` on create and remain unchanged on update.
3. All document IDs (`userId`, `alphaId`, `evaluationId`, `eventId`) match `^[a-zA-Z0-9_\-]+$` and are `<= 128` chars.
4. `evaluations` and `events` are strictly append-only (no `update` or non-owner `delete`; owner may delete only during explicit workspace reset).
5. `alphas` once in terminal state `RETIRED` cannot be updated.
6. Every timestamp (`createdAt`, `updatedAt`) uses server `request.time`.
7. All arrays (`checks`, `dates`, `values`) have hard upper bounds (`<= 40` for `checks`, `<= 3000` for `dates`/`values`) and type guards.
8. Zero blanket reads; every `allow get`, `allow list`, `allow create`, `allow update`, `allow delete` enforces `isOwner(userId)` AND `resource.data.ownerId == request.auth.uid`.

## 2. Dirty Dozen Attack Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated read of `/users/u1/alphas/a1`.
2. Cross-user read: `u2` reading `/users/u1/alphas/a1`.
3. Identity spoofing on create: `u1` creating Alpha with `ownerId: "u2"`.
4. Unverified email write: `email_verified: false` attempting `create`.
5. Shadow/ghost field injection: adding `isAdmin: true` to Alpha create payload.
6. Oversized expression poisoning: `expression` length 1500 (`> 1000`).
7. Invalid status enum: `status: "APPROVED_AUTO"`.
8. Oversized ID poisoning: `alphaId` with 200 chars or spaces.
9. Updating immutable `createdAt` or `ownerId` on Alpha.
10. Updating an Alpha whose existing status is `RETIRED`.
11. Mutating an append-only `evaluation` document (`update`).
12. Fake client timestamp: `createdAt` != `request.time`.
