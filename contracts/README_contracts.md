# SafeFi Smart Contracts

## PremiumPool accounting on BSC Testnet

The [Pools page](https://safefi.net/#pools) uses the [pilot pool](https://testnet.bscscan.com/address/0x31E78650D330A51f4979a22b6d11d696EAD65A65) and [TestUSDC](https://testnet.bscscan.com/address/0xA6DD768593300d443cEd0f2d57dc534adFCE5EcE) on chain 97. All amounts use six decimals. These are mock assets.

- **Total premiums collected** counts gross fees from approved adapters. Only these fees follow the five-way split.
- **Founding reserve deposits** counts all owner deposits through `depositFoundingReserve`. The full deposit goes to protection.
- **Current pool balance** reads `TestUSDC.balanceOf(pool)`. Claims, withdrawals, direct transfers and deployed yield can change this amount independently of both lifetime counters.

The immutable pilot combined the two inflows in `totalPremiumsReceivedUSD` and emitted `PremiumReceived` for both. The website reconciles the complete inflow events with that counter at a finalized block. The initial six receipts in `src/pool-checkpoint.json` reconcile at block 150009749. In TestUSDC, 1.02 premiums + 2.997 founding deposits - 0.999 claim funding = 3.018 held. The separate mock TestUSDT payout route has its own funding.

The scheduled pool sync saves verified history separately from claims. When the event history cannot be reconciled, the UI withholds the split and still reports independently verified cash. To recover a prolonged gap after a counter change, backfill finalized `PremiumReceived` logs from the last verified block using an archival provider, verify the block hash and the sum against the on-chain counter, then update the checkpoint.

### Source for the next deployment

`SafeFiPremiumPool.sol` v1.1 adds `totalFoundingReserveDepositsUSD`, `FoundingReserveDeposited`, and `getPoolAccounting()` returning premiums, deposits and current cash in that order. Only `receivePremium` increments `totalPremiumsReceivedUSD`. A reserve report also emits `PoolAccountingReport`. This source has not been deployed to the pilot address. An independent deployment starts with empty counters. Any transition requires a separately tested migration of the router, permissions and reserve integrations.

## Earlier testnet addresses (historical reference only)

| Contract | Address | Purpose |
|----------|---------|---------|
| SafeFiSFI | `0xE75b54E53109D76896fbb0142F3e0ECd29347953` | SFI stablecoin — 1 SFI = 1 USDC always |
| SafeFiPremiumPool | `0x17cAB26591a68E9af52B23BE0533839Eb209C422` | 5-vault premium distribution |
| SafeFiClaimEngine | `0x2Be43Bd667401cbD31Cd154340DbE5F9285000Cd` | Automated claim processing |
| SafeFiClaimStore | `0x832bfa5c582604c2ab53649986dc3f1066ccd4ee` | On-chain claim registry |
| SafeFiTeamAccountability | `0x832bfa5c582604c2ab53649986dc3f1066ccd4ee` | Culprit blacklist enforcement |
| TestUSDC | `0x64544969ed7EBf5f083679233325356EbE738930` | Test USDC for reserve backing |

> Verify all contracts on [BscScan Testnet](https://testnet.bscscan.com)

---

## Contract Descriptions

### SafeFiSFI.sol
The SFI token contract. SFI is a 100% USDC-backed stablecoin minted only when a claim is approved. Victims receive SFI automatically and can redeem 1:1 for USDC at any time. No algorithmic mechanism — pure USDC backing.

### SafeFiPremiumPool.sol
Receives micro-premiums (0.1–0.2%) from partner token transfers and automatically distributes them across 5 isolated vaults:
- Protection Reserve — 60%
- Operational Pool — 15%
- Yield Vault — 10% (deployed to Aave V3 / Compound V3)
- Ecosystem Pool — 10%
- Recovery Fund — 5%

### SafeFiClaimEngine.sol
The core claim processing contract. Executes a 3-step on-chain process:
1. `submitIncident()` — registers exploit event with type and loss amount
2. `submitData()` — provides oracle metrics and proof data
3. `submitParties()` — registers victim list with pro-rata balances, triggers payout

### SafeFiClaimStore.sol
Permanent on-chain registry of all claims. Stores claim status, victim data, payout amounts, and exploit details. Fully auditable and immutable.

### SafeFiEligibility.sol
Validates victim eligibility before payout. Checks holder status, balance at time of exploit, and position type (holder / staker / LP provider).

### SafeFiBEP20Adapter.sol
Adapter contract for BEP20 (BNB Chain) partner tokens. Wraps the standard transfer() function to deduct the micro-premium and route it to SafeFiPremiumPool. No changes required to existing token contracts.

### SafeFiERC20Adapter.sol
Adapter contract for ERC20 (Ethereum) partner tokens. Same functionality as BEP20Adapter for Ethereum-based tokens.

### SafeFiTeamAccountability.sol
Permanent blacklist contract. Culprit wallets identified in approved claims are blacklisted on-chain, preventing future participation across all SafeFi partner tokens.

### TestUSDC.sol
Test USDC token for testnet use only. Allows minting for development and testing purposes. Will be replaced by real USDC on mainnet.

---

## Architecture

```
Partner Token Transfer
        │
        │ 0.1–0.2% micro-premium
        ▼
SafeFiBEP20Adapter / SafeFiERC20Adapter
        │
        ▼
SafeFiPremiumPool ──► 5 isolated USDC vaults
        │
        │ Exploit detected by Oracle Monitor
        ▼
SafeFiClaimEngine
  ├── SafeFiClaimStore    (registry)
  ├── SafeFiEligibility   (victim validation)
  └── Payout execution
        │
        ▼
SafeFiSFI ──► Victim wallets (1 SFI = 1 USDC)
        │
SafeFiTeamAccountability ──► Culprit blacklisted
```

---

## Audit Status

| Item | Status |
|------|--------|
| Testnet deployment | ✅ Complete |
| End-to-end claim test | ✅ Verified on-chain |
| Smart contract audit | 🔄 Planned — Certik/Hacken pre-mainnet |
| Mainnet deployment | 🔄 Post-audit only |

---

## Verified On-Chain Claim Test

A full end-to-end claim lifecycle has been tested and verified:

- **Transaction:** `0x8a20cd5d34d6f372e46e89a865a1f820ee63dda5ad61ec56afd9b633c7e77b8d`
- **Block:** `94544014` on BNB Chain Testnet
- **Result:** Claim #4 approved — 10 on-chain events fired
- **SFI minted:** 1,000,000 SFI sent to victim wallet
- **Culprit:** Blacklisted in SafeFiTeamAccountability

---

*SafeFi Tech Solutions Ltd — Nigeria*
*Platform: https://safefi-platform.netlify.app*
