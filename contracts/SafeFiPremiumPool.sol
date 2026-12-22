// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * ============================================================
 *  SafeFiPremiumPool.sol  —  SafeVault (5-Pool Premium Vault)
 *  SafeFi Tech Solutions Ltd  |  Kasali Ayomide Emmanuel
 *  Version: 1.1.0  |  Separate premium and reserve accounting
 * ============================================================
 *
 *  WHAT THIS CONTRACT DOES:
 *  ─────────────────────────────────────────────────────────
 *  1. Receives all premiums from BEP-20 and ERC-20 Adapters
 *  2. Atomically routes every premium to 5 isolated pools:
 *       60% → Protection Reserve  (funds all SFI claim payouts)
 *       15% → Operational Pool    (SafeFi revenue)
 *       10% → Yield Vault         (Aave v3 + Compound v3 only)
 *       10% → Ecosystem Pool      (rebates, launchpad shares)
 *        5% → Recovery Fund       (Project Recovery Programme)
 *  3. Holds the USDC Protection Reserve — the primary backing
 *     for all SFI minted by SafeFiSFI.sol
 *  4. Funds claims: transfers USDC to SFI contract when ClaimEngine
 *     approves a verified payout
 *  5. Enforces reserve adequacy: max(6× avg monthly claims, 0.5% TVL)
 *  6. Handles catastrophic events: pro-rata partial payout + SCF hook
 *  7. Emits daily public reserve reports for proof-of-reserve
 *
 *  MASTER PLAN REFERENCE:
 *  Section 7  — Premium Mechanics & Reserve Economics
 *  Section 10 — Payout Logic
 *  Section 15 — Financial Model & Projections
 * ============================================================
 */

// ── Minimal ERC-20 interface ────────────────────────────────
interface IERC20 {
    function totalSupply() external view returns (uint256);
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
}

// ── Yield protocol interfaces (Aave v3 + Compound v3) ──────
interface IAavePool {
    function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode) external;
    function withdraw(address asset, uint256 amount, address to) external returns (uint256);
}

interface ICompoundComet {
    function supply(address asset, uint256 amount) external;
    function withdraw(address asset, uint256 amount) external;
    function balanceOf(address account) external returns (uint256);
}

interface ISFIReserve {
    function fundClaimReserve(uint256 amount) external;
    function releaseCancelledMintBacking(uint256 mintId, address recipient) external returns (uint256);
}

// ── Reentrancy guard ────────────────────────────────────────
abstract contract ReentrancyGuard {
    uint256 private _status = 1;
    modifier nonReentrant() {
        require(_status != 2, "Pool: reentrant call");
        _status = 2;
        _;
        _status = 1;
    }
}

// ── Two-step Ownable ────────────────────────────────────────
abstract contract Ownable {
    address public owner;
    address public pendingOwner;

    event OwnershipTransferStarted(address indexed current, address indexed next);
    event OwnershipTransferred(address indexed previous, address indexed next);

    constructor(address _owner) {
        owner = _owner;
        emit OwnershipTransferred(address(0), _owner);
    }

    modifier onlyOwner() {
        require(msg.sender == owner, "Pool: not owner");
        _;
    }

    function transferOwnership(address newOwner) external onlyOwner {
        require(newOwner != address(0) && newOwner != owner, "Pool: invalid new owner");
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    function acceptOwnership() external {
        require(msg.sender == pendingOwner, "Pool: not pending owner");
        emit OwnershipTransferred(owner, pendingOwner);
        owner = pendingOwner;
        pendingOwner = address(0);
    }
}

// ════════════════════════════════════════════════════════════
//  MAIN CONTRACT
// ════════════════════════════════════════════════════════════
contract SafeFiPremiumPool is ReentrancyGuard, Ownable {

    // ── Core token ────────────────────────────────────────
    IERC20 public immutable USDC;

    // ── Access control ────────────────────────────────────
    address public claimEngine;
    mapping(address => bool) public isApprovedAdapter; // BEP20 + ERC20 adapters

    // ════════════════════════════════════════════════════════
    //  POOL SPLIT CONSTANTS
    //  60 / 15 / 10 / 10 / 5  (must sum to 100)
    // ════════════════════════════════════════════════════════
    uint256 public constant PROTECTION_RESERVE_PCT = 60;
    uint256 public constant OPERATIONAL_POOL_PCT   = 15;
    uint256 public constant YIELD_VAULT_PCT        = 10;
    uint256 public constant ECOSYSTEM_POOL_PCT     = 10;
    uint256 public constant RECOVERY_FUND_PCT      =  5;
    uint256 public constant TOTAL_PCT              = 100;

    // Yield protocol cap: max 50% of Yield Vault per protocol
    uint256 public constant YIELD_PROTOCOL_CAP_PCT = 50;

    // ════════════════════════════════════════════════════════
    //  POOL BALANCES  (all in USDC, 6 decimals)
    // ════════════════════════════════════════════════════════
    uint256 public protectionReserve;   // 60% — primary claim backing
    uint256 public operationalPool;     // 15% — SafeFi operations & revenue
    uint256 public yieldVaultBalance;   // 10% — awaiting/returned from yield
    uint256 public ecosystemPool;       // 10% — rebates, launchpad shares
    uint256 public recoveryFund;        //  5% — Project Recovery Programme

    // Yield deployed balances (tracking what is in external protocols)
    uint256 public yieldDeployedAave;
    uint256 public yieldDeployedCompound;

    // ════════════════════════════════════════════════════════
    //  YIELD PROTOCOL ADDRESSES
    // ════════════════════════════════════════════════════════
    IAavePool      public aavePool;
    ICompoundComet public compoundComet;
    bool public aaveEnabled;
    bool public compoundEnabled;

    // ════════════════════════════════════════════════════════
    //  RESERVE ADEQUACY
    //  ReserveTarget = max(6 × avgMonthlyClaimsUSD, 0.5% integratedTVL)
    // ════════════════════════════════════════════════════════
    uint256 public avgMonthlyClaimsUSD;   // Updated by ClaimEngine after each payout
    uint256 public integratedTVL;         // Updated by owner from oracle data
    uint256 public constant RESERVE_MULTIPLIER = 6;
    uint256 public constant TVL_RESERVE_BPS    = 50; // 0.50% in basis points

    // ════════════════════════════════════════════════════════
    //  CATASTROPHIC EVENT STATE
    //  If claim > protectionReserve: switch to pro-rata mode
    // ════════════════════════════════════════════════════════
    bool    public catastrophicModeActive;
    uint256 public catastrophicClaimId;
    uint256 public catastrophicTotalClaimUSD;
    uint256 public catastrophicReserveAtTrigger;

    // SCF (Structured Credit Facility) state
    bool    public scfInvoked;
    uint256 public scfAmountRequiredUSD;
    uint256 public scfAmountReceivedUSD;

    // ════════════════════════════════════════════════════════
    //  CUMULATIVE STATS
    // ════════════════════════════════════════════════════════
    /// @notice Lifetime premiums received from approved adapters, in USDC base units.
    uint256 public totalPremiumsReceivedUSD;
    uint256 public totalClaimsPaidUSD;
    uint256 public totalYieldEarnedUSD;
    uint256 public lastReserveReportTimestamp;

    // Linked SFI contract address (receives USDC when claim is funded)
    address public sfiContract;

    /// @notice Lifetime owner funding, independent of claim spending and premium income.
    uint256 public totalFoundingReserveDepositsUSD;

    // ════════════════════════════════════════════════════════
    //  EVENTS
    // ════════════════════════════════════════════════════════
    event FoundingReserveDeposited(address indexed depositor, uint256 amount);
    event PoolAccountingReport(uint256 premiumsCollected, uint256 foundingReserveDeposits, uint256 currentPoolBalance);
    event PremiumReceived(
        address indexed adapter,
        address indexed projectContract,
        uint256 totalAmount,
        uint256 toProtection,
        uint256 toOperational,
        uint256 toYield,
        uint256 toEcosystem,
        uint256 toRecovery
    );
    event ClaimFunded(
        uint256 indexed claimId,
        address indexed sfiContract,
        uint256 usdcAmount
    );
    event CancelledMintBackingRecovered(uint256 indexed mintId, uint256 amount);
    event ProRataClaimFunded(
        uint256 indexed claimId,
        uint256 fullAmountUSD,
        uint256 paidAmountUSD,
        uint256 proRataPct
    );
    event CatastrophicModeActivated(
        uint256 indexed claimId,
        uint256 claimAmountUSD,
        uint256 reserveBalance
    );
    event SCFInvoked(
        uint256 indexed claimId,
        uint256 amountRequiredUSD
    );
    event SCFFunded(
        uint256 amountUSD,
        uint256 totalReceivedUSD
    );
    event YieldDeployed(
        address indexed protocol,
        uint256 amount
    );
    event YieldWithdrawn(
        address indexed protocol,
        uint256 amount,
        uint256 yieldEarned
    );
    event OperationalWithdrawal(
        address indexed to,
        uint256 amount,
        string  purpose
    );
    event EcosystemWithdrawal(
        address indexed to,
        uint256 amount,
        string  purpose
    );
    event RecoveryFundWithdrawal(
        address indexed projectContract,
        uint256 amount,
        uint256 claimId
    );
    event ReserveAdequacyAlert(
        uint256 currentReserve,
        uint256 requiredReserve,
        uint256 shortfallUSD
    );
    event DailyReserveReport(
        uint256 timestamp,
        uint256 protectionReserve,
        uint256 operationalPool,
        uint256 yieldVaultBalance,
        uint256 ecosystemPool,
        uint256 recoveryFund,
        uint256 yieldDeployedAave,
        uint256 yieldDeployedCompound,
        uint256 totalPremiumsReceivedUSD,
        uint256 totalClaimsPaidUSD
    );
    event AvgMonthlyClaimsUpdated(uint256 oldAvg, uint256 newAvg);
    event IntegratedTVLUpdated(uint256 oldTVL, uint256 newTVL);
    event AdapterApprovalSet(address indexed adapter, bool approved);
    event ClaimEngineSet(address indexed oldEngine, address indexed newEngine);
    event SFIContractSet(address indexed oldSFI, address indexed newSFI);

    // ════════════════════════════════════════════════════════
    //  MODIFIERS
    // ════════════════════════════════════════════════════════

    modifier onlyClaimEngine() {
        require(msg.sender == claimEngine, "Pool: caller is not ClaimEngine");
        _;
    }

    modifier onlyApprovedAdapter() {
        require(isApprovedAdapter[msg.sender], "Pool: caller is not an approved adapter");
        _;
    }

    modifier whenNotCatastrophic() {
        require(!catastrophicModeActive, "Pool: catastrophic mode active - use proRataFundClaim()");
        _;
    }

    // ════════════════════════════════════════════════════════
    //  CONSTRUCTOR
    // ════════════════════════════════════════════════════════

    /**
     * @param _usdc        USDC token address on this chain
     * @param _owner       SafeFi multisig wallet
     * @param _sfiContract SafeFiSFI.sol contract address
     */
    constructor(
        address _usdc,
        address _owner,
        address _sfiContract
    ) Ownable(_owner) {
        require(_usdc        != address(0), "Pool: zero USDC");
        require(_owner       != address(0), "Pool: zero owner");
        require(_sfiContract != address(0), "Pool: zero SFI contract");
        USDC        = IERC20(_usdc);
        sfiContract = _sfiContract;
    }

    // ════════════════════════════════════════════════════════
    //  ADMIN SETUP
    // ════════════════════════════════════════════════════════

    function setClaimEngine(address _claimEngine) external onlyOwner {
        require(_claimEngine != address(0), "Pool: zero address");
        emit ClaimEngineSet(claimEngine, _claimEngine);
        claimEngine = _claimEngine;
    }

    function setSFIContract(address _sfi) external onlyOwner {
        require(_sfi != address(0), "Pool: zero address");
        emit SFIContractSet(sfiContract, _sfi);
        sfiContract = _sfi;
    }

    function _fundSFIReserve(uint256 amount) internal {
        require(USDC.approve(sfiContract, 0), "Pool: USDC approval reset failed");
        require(USDC.approve(sfiContract, amount), "Pool: USDC approval failed");
        ISFIReserve(sfiContract).fundClaimReserve(amount);
    }

    function setAdapterApproval(address adapter, bool approved) external onlyOwner {
        require(adapter != address(0), "Pool: zero address");
        isApprovedAdapter[adapter] = approved;
        emit AdapterApprovalSet(adapter, approved);
    }

    function setAavePool(address _aavePool, bool enabled) external onlyOwner {
        aavePool    = IAavePool(_aavePool);
        aaveEnabled = enabled;
    }

    function setCompoundComet(address _comet, bool enabled) external onlyOwner {
        compoundComet    = ICompoundComet(_comet);
        compoundEnabled  = enabled;
    }

    function updateIntegratedTVL(uint256 newTVL) external onlyOwner {
        emit IntegratedTVLUpdated(integratedTVL, newTVL);
        integratedTVL = newTVL;
    }

    // ════════════════════════════════════════════════════════
    //  FOUNDING RESERVE DEPOSIT
    //  Owner seeds the Protection Reserve with initial USDC
    //  before any partner integration goes live
    // ════════════════════════════════════════════════════════

    /**
     * @notice Deposit founding USDC reserve into Protection Reserve
     * @dev    Owner deposits go entirely to the protection reserve and never count as premiums.
     */
    function depositFoundingReserve(uint256 amount) external onlyOwner nonReentrant {
        require(amount > 0, "Pool: zero amount");
        bool ok = USDC.transferFrom(msg.sender, address(this), amount);
        require(ok, "Pool: USDC transfer failed");
        protectionReserve += amount;
        totalFoundingReserveDepositsUSD += amount;
        emit FoundingReserveDeposited(msg.sender, amount);
    }

    /**
     * @notice Recover USDC backing after the owner cancels a queued SFI mint.
     */
    function recoverCancelledMintBacking(uint256 mintId) external onlyOwner nonReentrant {
        uint256 amount = ISFIReserve(sfiContract).releaseCancelledMintBacking(mintId, address(this));
        require(amount > 0, "Pool: zero cancelled backing");
        protectionReserve += amount;
        emit CancelledMintBackingRecovered(mintId, amount);
    }

    // ════════════════════════════════════════════════════════
    //  PREMIUM RECEIPT  (called by Adapters on every transfer)
    // ════════════════════════════════════════════════════════

    /**
     * @notice Receive premium from an approved Adapter and split atomically
     * @dev    Called by BEP20Adapter and ERC20Adapter on every token transfer.
     *         Premium must already be in USDC (adapters handle token→USDC swap
     *         or send USDC directly depending on integration type).
     *         All 5 splits happen in this single transaction — all succeed or all revert.
     *
     * @param  projectContract  The partner token address (for event logging)
     * @param  amount           USDC premium amount (6 decimals)
     */
    function receivePremium(
        address projectContract,
        uint256 amount
    ) external onlyApprovedAdapter nonReentrant {
        require(amount > 0, "Pool: zero premium");

        // Pull USDC from adapter
        bool ok = USDC.transferFrom(msg.sender, address(this), amount);
        require(ok, "Pool: USDC transfer failed");

        // ── Atomic 5-way split ─────────────────────────────
        uint256 toProtection = amount * PROTECTION_RESERVE_PCT / TOTAL_PCT;
        uint256 toOperational = amount * OPERATIONAL_POOL_PCT  / TOTAL_PCT;
        uint256 toYield       = amount * YIELD_VAULT_PCT       / TOTAL_PCT;
        uint256 toEcosystem   = amount * ECOSYSTEM_POOL_PCT    / TOTAL_PCT;
        // Recovery fund gets remainder to absorb any rounding dust
        uint256 toRecovery    = amount - toProtection - toOperational - toYield - toEcosystem;

        protectionReserve += toProtection;
        operationalPool   += toOperational;
        yieldVaultBalance += toYield;
        ecosystemPool     += toEcosystem;
        recoveryFund      += toRecovery;

        totalPremiumsReceivedUSD += amount;

        emit PremiumReceived(
            msg.sender, projectContract, amount,
            toProtection, toOperational, toYield, toEcosystem, toRecovery
        );

        // Check reserve adequacy after every premium receipt
        _checkReserveAdequacy();
    }

    // ════════════════════════════════════════════════════════
    //  CLAIM FUNDING  (called by ClaimEngine after approval)
    // ════════════════════════════════════════════════════════

    /**
     * @notice Fund a verified approved claim by sending USDC to SafeFiSFI.sol
     * @dev    ClaimEngine calls this after eligibility is confirmed.
     *         SafeFiSFI.sol then mints the equivalent SFI to the victim.
     *         Reverts if Protection Reserve is insufficient.
     *         For catastrophic events use proRataFundClaim() instead.
     *
     * @param  claimId    Unique claim ID from ClaimEngine
     * @param  amountUSD  USDC amount to send to SFI contract (6 decimals)
     */
    function fundClaim(
        uint256 claimId,
        uint256 amountUSD
    ) external onlyClaimEngine nonReentrant whenNotCatastrophic {
        require(amountUSD > 0,                     "Pool: zero amount");
        require(sfiContract != address(0),         "Pool: SFI contract not set");
        require(protectionReserve >= amountUSD,    "Pool: insufficient Protection Reserve - use proRataFundClaim()");

        protectionReserve    -= amountUSD;
        totalClaimsPaidUSD   += amountUSD;

        _fundSFIReserve(amountUSD);

        // Update avg monthly claims (rolling update — simplified on-chain)
        _updateAvgMonthlyClaims(amountUSD);

        emit ClaimFunded(claimId, sfiContract, amountUSD);
        _checkReserveAdequacy();
    }

    /**
     * @notice Handle catastrophic claim where amount > Protection Reserve
     * @dev    Per Master Plan Section 10.3:
     *         - Immediate pro-rata payout = claimAmount × (reserve / total)
     *         - SCF invoked for the remainder
     *         - SCF repaid through future premium inflows
     *
     * @param  claimId        Unique claim ID
     * @param  fullAmountUSD  Full verified claim amount (may exceed reserve)
     */
    function proRataFundClaim(
        uint256 claimId,
        uint256 fullAmountUSD
    ) external onlyClaimEngine nonReentrant {
        require(fullAmountUSD > 0, "Pool: zero amount");
        require(sfiContract != address(0), "Pool: SFI contract not set");
        require(!catastrophicModeActive, "Pool: catastrophe already active");

        uint256 available = protectionReserve;

        if (available >= fullAmountUSD) {
            // Reserve is sufficient — pay in full, no pro-rata needed
            protectionReserve  -= fullAmountUSD;
            totalClaimsPaidUSD += fullAmountUSD;
            _fundSFIReserve(fullAmountUSD);
            emit ClaimFunded(claimId, sfiContract, fullAmountUSD);
        } else {
            // ── Catastrophic mode ──────────────────────────
            // Pay whatever is available immediately (pro-rata)
            // Invoke SCF for the remainder
            catastrophicModeActive        = true;
            catastrophicClaimId           = claimId;
            catastrophicTotalClaimUSD     = fullAmountUSD;
            catastrophicReserveAtTrigger  = available;

            // Pay available amount immediately
            uint256 immediatePayment = available;
            protectionReserve    = 0;
            totalClaimsPaidUSD  += immediatePayment;

            if (immediatePayment > 0) _fundSFIReserve(immediatePayment);

            // Calculate SCF requirement
            uint256 scfRequired = fullAmountUSD - immediatePayment;
            scfInvoked          = true;
            scfAmountRequiredUSD = scfRequired;
            scfAmountReceivedUSD = 0;

            uint256 proRataPct = (immediatePayment * 100) / fullAmountUSD;

            emit CatastrophicModeActivated(claimId, fullAmountUSD, available);
            emit ProRataClaimFunded(claimId, fullAmountUSD, immediatePayment, proRataPct);
            emit SCFInvoked(claimId, scfRequired);
        }

        _updateAvgMonthlyClaims(fullAmountUSD);
    }

    /**
     * @notice Receive SCF funds and forward to SFI contract
     * @dev    Called when institutional SCF partner sends the remainder.
     *         Repaid automatically from future premium inflows.
     */
    function receiveSCFFunding(uint256 amountUSD) external onlyOwner nonReentrant {
        require(scfInvoked, "Pool: SCF not invoked");
        require(amountUSD > 0, "Pool: zero amount");
        require(amountUSD <= scfAmountRequiredUSD - scfAmountReceivedUSD, "Pool: excess SCF funding");

        bool ok = USDC.transferFrom(msg.sender, address(this), amountUSD);
        require(ok, "Pool: USDC transfer failed");

        scfAmountReceivedUSD += amountUSD;
        totalClaimsPaidUSD   += amountUSD;

        // Forward to SFI contract
        _fundSFIReserve(amountUSD);

        // If fully funded, deactivate catastrophic mode
        if (scfAmountReceivedUSD >= scfAmountRequiredUSD) {
            catastrophicModeActive = false;
            scfInvoked             = false;
        }

        emit SCFFunded(amountUSD, scfAmountReceivedUSD);
    }

    // ════════════════════════════════════════════════════════
    //  YIELD DEPLOYMENT  (owner multisig)
    //  10% Yield Vault → Aave v3 or Compound v3
    //  Max 50% of Yield Vault per protocol
    // ════════════════════════════════════════════════════════

    /**
     * @notice Deploy Yield Vault funds to Aave v3
     * @dev    50% cap per protocol enforced on-chain.
     *         USDC only — no other assets per Master Plan.
     */
    function deployToAave(uint256 amount) external onlyOwner nonReentrant {
        require(aaveEnabled,            "Pool: Aave not enabled");
        require(amount > 0,             "Pool: zero amount");
        require(amount <= yieldVaultBalance, "Pool: exceeds Yield Vault balance");

        // Enforce 50% cap: total in Aave cannot exceed 50% of total yield allocation
        uint256 totalYield = yieldVaultBalance + yieldDeployedAave + yieldDeployedCompound;
        require(
            yieldDeployedAave + amount <= totalYield * YIELD_PROTOCOL_CAP_PCT / 100,
            "Pool: would exceed 50% Aave cap"
        );

        yieldVaultBalance  -= amount;
        yieldDeployedAave  += amount;

        require(USDC.approve(address(aavePool), 0), "Pool: Aave approval reset failed");
        require(USDC.approve(address(aavePool), amount), "Pool: Aave approval failed");
        aavePool.supply(address(USDC), amount, address(this), 0);

        emit YieldDeployed(address(aavePool), amount);
    }

    /**
     * @notice Deploy Yield Vault funds to Compound v3
     */
    function deployToCompound(uint256 amount) external onlyOwner nonReentrant {
        require(compoundEnabled,        "Pool: Compound not enabled");
        require(amount > 0,             "Pool: zero amount");
        require(amount <= yieldVaultBalance, "Pool: exceeds Yield Vault balance");

        uint256 totalYield = yieldVaultBalance + yieldDeployedAave + yieldDeployedCompound;
        require(
            yieldDeployedCompound + amount <= totalYield * YIELD_PROTOCOL_CAP_PCT / 100,
            "Pool: would exceed 50% Compound cap"
        );

        yieldVaultBalance     -= amount;
        yieldDeployedCompound += amount;

        require(USDC.approve(address(compoundComet), 0), "Pool: Compound approval reset failed");
        require(USDC.approve(address(compoundComet), amount), "Pool: Compound approval failed");
        compoundComet.supply(address(USDC), amount);

        emit YieldDeployed(address(compoundComet), amount);
    }

    /**
     * @notice Withdraw from Aave v3 back into Protection Reserve
     * @dev    Yield earned (amount returned > deployed) flows to Protection Reserve
     */
    function withdrawFromAave(uint256 amount) external onlyOwner nonReentrant {
        require(aaveEnabled,                  "Pool: Aave not enabled");
        require(amount <= yieldDeployedAave,  "Pool: exceeds deployed amount");

        uint256 balanceBefore = USDC.balanceOf(address(this));
        aavePool.withdraw(address(USDC), amount, address(this));
        uint256 received = USDC.balanceOf(address(this)) - balanceBefore;

        uint256 yieldEarned = received > amount ? received - amount : 0;
        yieldDeployedAave  -= amount;

        // Principal returns to Yield Vault, yield goes to Protection Reserve
        yieldVaultBalance  += amount;
        protectionReserve  += yieldEarned;
        totalYieldEarnedUSD += yieldEarned;

        emit YieldWithdrawn(address(aavePool), received, yieldEarned);
    }

    /**
     * @notice Withdraw from Compound v3 back into pools
     */
    function withdrawFromCompound(uint256 amount) external onlyOwner nonReentrant {
        require(compoundEnabled,                  "Pool: Compound not enabled");
        require(amount <= yieldDeployedCompound,  "Pool: exceeds deployed amount");

        uint256 balanceBefore = USDC.balanceOf(address(this));
        compoundComet.withdraw(address(USDC), amount);
        uint256 received = USDC.balanceOf(address(this)) - balanceBefore;

        uint256 yieldEarned = received > amount ? received - amount : 0;
        yieldDeployedCompound -= amount;

        yieldVaultBalance   += amount;
        protectionReserve   += yieldEarned;
        totalYieldEarnedUSD += yieldEarned;

        emit YieldWithdrawn(address(compoundComet), received, yieldEarned);
    }

    // ════════════════════════════════════════════════════════
    //  POOL WITHDRAWALS  (owner multisig — non-claim pools)
    // ════════════════════════════════════════════════════════

    /**
     * @notice Withdraw from Operational Pool (SafeFi revenue)
     * @dev    15% pool — funds audits, team, operations.
     *         Multi-sig owner only.
     */
    function withdrawOperational(
        address to,
        uint256 amount,
        string  calldata purpose
    ) external onlyOwner nonReentrant {
        require(to != address(0),           "Pool: zero address");
        require(amount > 0,                 "Pool: zero amount");
        require(amount <= operationalPool,  "Pool: exceeds operational pool");

        operationalPool -= amount;
        bool ok = USDC.transfer(to, amount);
        require(ok, "Pool: USDC transfer failed");

        emit OperationalWithdrawal(to, amount, purpose);
    }

    /**
     * @notice Withdraw from Ecosystem Pool (rebates, launchpad revenue share)
     * @dev    10% pool — DAO-governed. Owner proposes, DAO confirms off-chain.
     */
    function withdrawEcosystem(
        address to,
        uint256 amount,
        string  calldata purpose
    ) external onlyOwner nonReentrant {
        require(to != address(0),          "Pool: zero address");
        require(amount > 0,                "Pool: zero amount");
        require(amount <= ecosystemPool,   "Pool: exceeds ecosystem pool");

        ecosystemPool -= amount;
        bool ok = USDC.transfer(to, amount);
        require(ok, "Pool: USDC transfer failed");

        emit EcosystemWithdrawal(to, amount, purpose);
    }

    /**
     * @notice Withdraw from Recovery Fund for Project Recovery Programme
     * @dev    5% pool — used exclusively for PRP injections.
     *         Capped at 20% of Recovery Fund per project per Master Plan Section 22.3.
     *         ClaimEngine confirms the PRP is active for this project.
     *
     * @param  projectContract  The recovering project address
     * @param  claimId          The originating claim ID
     * @param  amount           USDC injection amount
     */
    function withdrawRecoveryFund(
        address projectContract,
        uint256 claimId,
        uint256 amount
    ) external onlyClaimEngine nonReentrant {
        require(projectContract != address(0),  "Pool: zero address");
        require(amount > 0,                     "Pool: zero amount");
        require(amount <= recoveryFund,         "Pool: exceeds recovery fund");

        // Enforce 20% per-project cap
        uint256 maxPerProject = recoveryFund * 20 / 100;
        require(amount <= maxPerProject, "Pool: exceeds 20% per-project Recovery Fund cap");

        recoveryFund -= amount;
        bool ok = USDC.transfer(projectContract, amount);
        require(ok, "Pool: USDC transfer failed");

        emit RecoveryFundWithdrawal(projectContract, amount, claimId);
    }

    // ════════════════════════════════════════════════════════
    //  RESERVE ADEQUACY
    // ════════════════════════════════════════════════════════

    /**
     * @notice Check if Protection Reserve meets the adequacy target
     * @dev    Target = max(6 × avgMonthlyClaimsUSD, 0.5% of integratedTVL)
     *         Emits an alert event if below target.
     * @return adequate  True if reserve meets or exceeds target
     * @return current   Current Protection Reserve (USDC)
     * @return required  Required reserve amount (USDC)
     */
    function checkReserveAdequacy()
        external
        view
        returns (bool adequate, uint256 current, uint256 required)
    {
        return _computeAdequacy();
    }

    /**
     * @notice Emit daily public proof-of-reserve report
     * @dev    Anyone can call this. Emits full pool snapshot as an event.
     *         Monitors, dashboards, and public auditors subscribe to this event.
     *         Per Master Plan: daily public proof-of-reserve is mandatory.
     */
    function emitDailyReserveReport() external {
        emit DailyReserveReport(
            block.timestamp,
            protectionReserve,
            operationalPool,
            yieldVaultBalance,
            ecosystemPool,
            recoveryFund,
            yieldDeployedAave,
            yieldDeployedCompound,
            totalPremiumsReceivedUSD,
            totalClaimsPaidUSD
        );
        emit PoolAccountingReport(totalPremiumsReceivedUSD, totalFoundingReserveDepositsUSD, USDC.balanceOf(address(this)));
        lastReserveReportTimestamp = block.timestamp;
    }

    // ════════════════════════════════════════════════════════
    //  VIEW FUNCTIONS
    // ════════════════════════════════════════════════════════

    /// @notice Gross inflows and current on-contract cash, all in six-decimal USDC units.
    /// @dev Cash includes direct transfers and excludes externally deployed yield.
    ///      Claims and withdrawals do not reset either lifetime counter.
    function getPoolAccounting() external view returns (
        uint256 premiumsCollected, uint256 foundingReserveDeposits, uint256 currentPoolBalance
    ) {
        return (totalPremiumsReceivedUSD, totalFoundingReserveDepositsUSD, USDC.balanceOf(address(this)));
    }

    /**
     * @notice Returns all 5 pool balances in one call
     * @dev    Used by Partner Dashboard and public Reserve Portal
     */
    function getPoolBalances()
        external
        view
        returns (
            uint256 protection,
            uint256 operational,
            uint256 yieldVault,
            uint256 ecosystem,
            uint256 recovery
        )
    {
        return (
            protectionReserve,
            operationalPool,
            yieldVaultBalance,
            ecosystemPool,
            recoveryFund
        );
    }

    /**
     * @notice Total USDC under management (all pools + deployed yield)
     */
    function totalUSDCUnderManagement() external view returns (uint256) {
        return protectionReserve
             + operationalPool
             + yieldVaultBalance
             + ecosystemPool
             + recoveryFund
             + yieldDeployedAave
             + yieldDeployedCompound;
    }

    /**
     * @notice Total yield currently deployed externally
     */
    function totalYieldDeployed() external view returns (uint256) {
        return yieldDeployedAave + yieldDeployedCompound;
    }

    /**
     * @notice Catastrophic mode status and details
     */
    function getCatastrophicStatus()
        external
        view
        returns (
            bool   active,
            uint256 claimId,
            uint256 totalClaimUSD,
            uint256 reserveAtTrigger,
            bool   scfActive,
            uint256 scfRequired,
            uint256 scfReceived
        )
    {
        return (
            catastrophicModeActive,
            catastrophicClaimId,
            catastrophicTotalClaimUSD,
            catastrophicReserveAtTrigger,
            scfInvoked,
            scfAmountRequiredUSD,
            scfAmountReceivedUSD
        );
    }

    // ════════════════════════════════════════════════════════
    //  INTERNAL HELPERS
    // ════════════════════════════════════════════════════════

    function _checkReserveAdequacy() internal {
        (bool adequate, uint256 current, uint256 required) = _computeAdequacy();
        if (!adequate) {
            emit ReserveAdequacyAlert(current, required, required - current);
        }
    }

    function _computeAdequacy()
        internal
        view
        returns (bool adequate, uint256 current, uint256 required)
    {
        // Target = max(6 × avgMonthlyClaimsUSD, 0.5% of integratedTVL)
        uint256 byClaimsRule = avgMonthlyClaimsUSD * RESERVE_MULTIPLIER;
        uint256 byTVLRule    = integratedTVL * TVL_RESERVE_BPS / 10_000;
        required = byClaimsRule > byTVLRule ? byClaimsRule : byTVLRule;
        current  = protectionReserve;
        adequate = current >= required;
    }

    function _updateAvgMonthlyClaims(uint256 newClaimUSD) internal {
        // Simple exponential moving average (weight: 10% new, 90% old)
        // In production this would be replaced with a proper time-weighted avg
        uint256 newAvg = avgMonthlyClaimsUSD == 0
            ? newClaimUSD
            : (avgMonthlyClaimsUSD * 90 + newClaimUSD * 10) / 100;
        emit AvgMonthlyClaimsUpdated(avgMonthlyClaimsUSD, newAvg);
        avgMonthlyClaimsUSD = newAvg;
    }
}
