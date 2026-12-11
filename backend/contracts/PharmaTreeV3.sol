// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {AccessControlDefaultAdminRules} from "@openzeppelin/contracts/access/extensions/AccessControlDefaultAdminRules.sol";
import {Context} from "@openzeppelin/contracts/utils/Context.sol";
import {Multicall} from "@openzeppelin/contracts/utils/Multicall.sol";
import {ERC2771Context} from "@openzeppelin/contracts/metatx/ERC2771Context.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/**
 * @title PharmaTreeV3
 * @notice Unit-and-Box pharmaceutical supply chain tracking contract.
 * @dev Implements 1-slot packed unit records, O(1) custody transfer via boxes,
 *      batch-level unit count conservation, 3-day admin timelock, QA recall/quarantine
 *      controls, receiver-confirmed delivery (direct or EIP-712 signed), ERC-2771
 *      meta-transactions and multicall for one-transaction actions.
 */
contract PharmaTreeV3 is AccessControlDefaultAdminRules, ERC2771Context, EIP712, Multicall {
    bytes32 public constant MANUFACTURER_ROLE = keccak256("MANUFACTURER_ROLE");
    bytes32 public constant HANDLER_ROLE = keccak256("HANDLER_ROLE");
    bytes32 public constant DISPENSER_ROLE = keccak256("DISPENSER_ROLE");
    bytes32 public constant QA_ROLE = keccak256("QA_ROLE");

    uint48 public constant MIN_ADMIN_DELAY = 3 days;
    uint48 public constant RECALL_CLEAR_DELAY = 1 days;
    uint256 public constant MAX_CHUNK_SIZE = 100;
    uint256 public constant MAX_REASON_BYTES = 256;

    bytes32 public constant RECEIVE_BOX_TYPEHASH =
        keccak256(
            "ReceiveBox(uint128 boxId,bytes32 exceptionUnitsHash,bytes32 reasonHash,uint64 nonce,uint256 deadline)"
        );

    enum UnitStatus {
        None,
        Active,
        Sold,
        Quarantined
    }

    enum BatchStatus {
        Open,
        Closed
    }

    enum BoxStatus {
        None,
        Open,
        Sealed,
        Shipped,
        Received,
        Closed
    }

    // Strictly 1 storage slot (256 bits) per unit: 32 + 32 + 128 + 8 + 56 = 256
    struct UnitData {
        uint32 batchId;
        uint32 ownerIdx;
        uint128 boxId;
        UnitStatus status;
        uint56 reserved;
    }

    struct BatchData {
        bytes32 gtinHash;
        bytes32 lotHash;
        address manufacturer;
        uint48 expiry;
        BatchStatus status;
        bool recalled;
        uint32 declaredCount;
        uint32 registeredCount;
        uint32 activeCount;
        uint32 soldCount;
        uint32 quarantinedCount;
        uint48 recallClearAfter;
        bool recallClearPending;
        bytes32 recallClearEvidenceHash;
    }

    struct BoxData {
        address owner;
        uint32 batchId;
        uint32 memberCount;
        BoxStatus status;
        BoxStatus preShipStatus;
        address intendedReceiver;
        uint64 receiveNonce;
        uint128 parentBoxId;
    }

    address[] private _owners;
    mapping(address => uint32) public ownerToIndex;

    uint32 public batchCounter;
    mapping(uint32 => BatchData) private _batches;
    mapping(bytes32 => UnitData) private _units;
    mapping(uint128 => BoxData) private _boxes;

    // --- Events ---
    event BatchCreated(
        uint32 indexed batchId,
        address indexed manufacturer,
        bytes32 gtinHash,
        bytes32 lotHash,
        uint48 expiry,
        uint32 declaredCount
    );
    event UnitsRegistered(uint32 indexed batchId, address indexed manufacturer, bytes32[] unitHashes);
    event BatchClosed(uint32 indexed batchId, address indexed closedBy);
    event BatchReopened(uint32 indexed batchId, address indexed reopenedBy, bytes32 reasonHash);
    event BoxCreated(uint128 indexed boxId, address indexed owner, uint128 parentBoxId);
    event UnitsAdded(uint128 indexed boxId, address indexed actor, bytes32[] unitHashes);
    event UnitsRemoved(uint128 indexed boxId, address indexed actor, bytes32[] unitHashes);
    event BoxSealed(uint128 indexed boxId, address indexed actor);
    event BoxShipped(
        uint128 indexed boxId,
        address indexed from,
        address indexed receiver,
        BoxStatus preShipStatus
    );
    event ShipmentCancelled(uint128 indexed boxId, address indexed actor, BoxStatus restoredStatus);
    event BoxReceived(
        uint128 indexed boxId,
        address indexed from,
        address indexed receiver,
        uint32 acceptedCount,
        uint64 nonce
    );
    event ExceptionsReported(
        uint128 indexed boxId,
        address indexed sender,
        address indexed receiver,
        bytes32[] exceptionUnits,
        string reason
    );
    event BoxClosed(uint128 indexed boxId);
    event UnitSold(bytes32 indexed unitHash, uint32 indexed batchId, address indexed soldBy, uint128 fromBoxId);
    event UnitQuarantined(
        bytes32 indexed unitHash,
        uint32 indexed batchId,
        address indexed by,
        bytes32 reasonHash,
        uint128 fromBoxId
    );
    event UnitReleased(
        bytes32 indexed unitHash,
        uint32 indexed batchId,
        address indexed by,
        bytes32 evidenceHash
    );
    event BatchRecalled(uint32 indexed batchId, address indexed by, bytes32 reasonHash);
    event RecallClearProposed(
        uint32 indexed batchId,
        address indexed by,
        bytes32 evidenceHash,
        uint48 executeAfter
    );
    event BatchRecallCleared(uint32 indexed batchId, address indexed confirmedBy, bytes32 evidenceHash);
    event RecallClearCancelled(uint32 indexed batchId, address indexed by);

    // --- Custom Errors ---
    error ZeroAddress();
    error ZeroHash();
    error InvalidExpiry();
    error InvalidCount();
    error ChunkSizeInvalid();
    error DelayBelowMinimum(uint48 provided, uint48 minimum);
    error BatchNotFound(uint32 batchId);
    error BatchNotOpen(uint32 batchId);
    error BatchAlreadyClosed(uint32 batchId);
    error ExceedsDeclaredCount();
    error UnitAlreadyRegistered(bytes32 unitHash);
    error UnitNotFound(bytes32 unitHash);
    error UnitNotActive(bytes32 unitHash, UnitStatus current);
    error UnitNotQuarantined(bytes32 unitHash);
    error UnitAlreadyBoxed(bytes32 unitHash, uint128 existingBoxId);
    error UnitNotInBox(bytes32 unitHash, uint128 boxId);
    error UnitExpired(bytes32 unitHash);
    error NotEffectiveOwner(bytes32 unitHash, address expected, address actual);
    error InvalidBoxId();
    error BoxAlreadyExists(uint128 boxId);
    error BoxNotFound(uint128 boxId);
    error InvalidBoxState(uint128 boxId, BoxStatus expected, BoxStatus actual);
    error NotBoxOwner(uint128 boxId, address expected, address actual);
    error EmptyBox(uint128 boxId);
    error BatchMismatch(uint32 expectedBatchId, uint32 actualBatchId);
    error BatchIsRecalled(uint32 batchId);
    error BatchAlreadyRecalled(uint32 batchId);
    error BatchNotRecalled(uint32 batchId);
    error RecallClearNotPending(uint32 batchId);
    error RecallClearTimelockActive(uint48 executeAfter, uint256 currentTime);
    error InvalidReceiver(address receiver);
    error SignatureExpired(uint256 deadline, uint256 currentTime);
    error InvalidReceiverSignature();
    error UnauthorizedCaller(address caller);
    error ReasonTooLong();
    error StaleShipment(uint64 expectedNonce, uint64 currentNonce);

    constructor(
        address trustedForwarder_,
        address initialAdmin_
    )
        AccessControlDefaultAdminRules(MIN_ADMIN_DELAY, initialAdmin_)
        ERC2771Context(trustedForwarder_)
        EIP712("PharmaTreeV3", "3")
    {
        if (trustedForwarder_ == address(0)) revert ZeroAddress();
        _owners.push(address(0));
    }

    // --- Admin Delay Floor ---

    function changeDefaultAdminDelay(uint48 newDelay) public virtual override onlyRole(DEFAULT_ADMIN_ROLE) {
        if (newDelay < MIN_ADMIN_DELAY) revert DelayBelowMinimum(newDelay, MIN_ADMIN_DELAY);
        super.changeDefaultAdminDelay(newDelay);
    }

    // --- ERC-2771 Context Overrides ---

    function _msgSender() internal view virtual override(Context, ERC2771Context) returns (address) {
        return ERC2771Context._msgSender();
    }

    function _msgData() internal view virtual override(Context, ERC2771Context) returns (bytes calldata) {
        return ERC2771Context._msgData();
    }

    function _contextSuffixLength() internal view virtual override(Context, ERC2771Context) returns (uint256) {
        return ERC2771Context._contextSuffixLength();
    }

    // --- Internal Helpers ---

    function _getOrCreateOwnerIndex(address account) internal returns (uint32 idx) {
        idx = ownerToIndex[account];
        if (idx == 0) {
            idx = uint32(_owners.length);
            _owners.push(account);
            ownerToIndex[account] = idx;
        }
    }

    function _requireOperator(address caller) internal view {
        if (!hasRole(MANUFACTURER_ROLE, caller) && !hasRole(HANDLER_ROLE, caller)) {
            revert UnauthorizedCaller(caller);
        }
    }

    function _requireExistingBatch(uint32 batchId) internal view returns (BatchData storage b) {
        if (batchId == 0 || batchId > batchCounter) revert BatchNotFound(batchId);
        b = _batches[batchId];
    }

    function _requireExistingBox(uint128 boxId) internal view returns (BoxData storage box) {
        if (boxId == 0) revert InvalidBoxId();
        box = _boxes[boxId];
        if (box.status == BoxStatus.None) revert BoxNotFound(boxId);
    }

    // --- Batch Lifecycle ---

    function createBatch(
        bytes32 gtinHash,
        bytes32 lotHash,
        uint48 expiry,
        uint32 declaredCount
    ) public onlyRole(MANUFACTURER_ROLE) returns (uint32 batchId) {
        if (gtinHash == bytes32(0) || lotHash == bytes32(0)) revert ZeroHash();
        if (expiry <= block.timestamp) revert InvalidExpiry();
        if (declaredCount == 0) revert InvalidCount();

        address caller = _msgSender();
        batchId = ++batchCounter;
        BatchData storage b = _batches[batchId];
        b.gtinHash = gtinHash;
        b.lotHash = lotHash;
        b.manufacturer = caller;
        b.expiry = expiry;
        b.status = BatchStatus.Open;
        b.declaredCount = declaredCount;

        _getOrCreateOwnerIndex(caller);
        emit BatchCreated(batchId, caller, gtinHash, lotHash, expiry, declaredCount);
    }

    function registerUnits(uint32 batchId, bytes32[] calldata unitHashes) public onlyRole(MANUFACTURER_ROLE) {
        BatchData storage b = _requireExistingBatch(batchId);
        address caller = _msgSender();
        if (caller != b.manufacturer) revert UnauthorizedCaller(caller);
        if (b.status != BatchStatus.Open) revert BatchNotOpen(batchId);

        uint256 len = unitHashes.length;
        if (len == 0 || len > MAX_CHUNK_SIZE) revert ChunkSizeInvalid();
        if (uint256(b.registeredCount) + len > b.declaredCount) revert ExceedsDeclaredCount();

        uint32 mfrOwnerIdx = _getOrCreateOwnerIndex(caller);

        for (uint256 i = 0; i < len; ++i) {
            bytes32 h = unitHashes[i];
            if (h == bytes32(0)) revert ZeroHash();
            UnitData storage u = _units[h];
            if (u.batchId != 0) revert UnitAlreadyRegistered(h);
            u.batchId = batchId;
            u.ownerIdx = mfrOwnerIdx;
            u.status = UnitStatus.Active;
        }

        uint32 added = uint32(len);
        b.registeredCount += added;
        b.activeCount += added;

        emit UnitsRegistered(batchId, caller, unitHashes);
    }

    /// @notice Create a batch and register all of its units (1 to MAX_CHUNK_SIZE) in one call.
    function createBatchWithUnits(
        bytes32 gtinHash,
        bytes32 lotHash,
        uint48 expiry,
        bytes32[] calldata unitHashes
    ) external returns (uint32 batchId) {
        batchId = createBatch(gtinHash, lotHash, expiry, uint32(unitHashes.length));
        registerUnits(batchId, unitHashes);
    }

    function closeBatch(uint32 batchId) external {
        BatchData storage b = _requireExistingBatch(batchId);
        address caller = _msgSender();
        bool authorized = (hasRole(MANUFACTURER_ROLE, caller) && caller == b.manufacturer) ||
            hasRole(QA_ROLE, caller) ||
            hasRole(DEFAULT_ADMIN_ROLE, caller);
        if (!authorized) revert UnauthorizedCaller(caller);
        if (b.status != BatchStatus.Open) revert BatchAlreadyClosed(batchId);

        b.status = BatchStatus.Closed;
        emit BatchClosed(batchId, caller);
    }

    function reopenBatch(uint32 batchId, bytes32 reasonHash) external onlyRole(QA_ROLE) {
        BatchData storage b = _requireExistingBatch(batchId);
        if (b.status != BatchStatus.Closed) revert BatchNotOpen(batchId);
        if (reasonHash == bytes32(0)) revert ZeroHash();
        if (b.registeredCount >= b.declaredCount) revert ExceedsDeclaredCount();

        b.status = BatchStatus.Open;
        emit BatchReopened(batchId, _msgSender(), reasonHash);
    }

    // --- Box Lifecycle ---

    function createBox(uint128 boxId) external {
        address caller = _msgSender();
        _requireOperator(caller);
        if (boxId == 0) revert InvalidBoxId();
        BoxData storage box = _boxes[boxId];
        if (box.status != BoxStatus.None) revert BoxAlreadyExists(boxId);

        box.owner = caller;
        box.status = BoxStatus.Open;
        _getOrCreateOwnerIndex(caller);

        emit BoxCreated(boxId, caller, 0);
    }

    function addUnits(uint128 boxId, bytes32[] calldata unitHashes) external {
        address caller = _msgSender();
        _requireOperator(caller);
        BoxData storage box = _requireExistingBox(boxId);
        if (box.status != BoxStatus.Open) revert InvalidBoxState(boxId, BoxStatus.Open, box.status);
        if (box.owner != caller) revert NotBoxOwner(boxId, box.owner, caller);

        uint256 len = unitHashes.length;
        if (len == 0 || len > MAX_CHUNK_SIZE) revert ChunkSizeInvalid();

        uint32 callerIdx = ownerToIndex[caller];
        uint32 targetBatchId = box.batchId;

        for (uint256 i = 0; i < len; ++i) {
            bytes32 h = unitHashes[i];
            UnitData storage u = _units[h];
            if (u.batchId == 0) revert UnitNotFound(h);
            if (u.status != UnitStatus.Active) revert UnitNotActive(h, u.status);
            if (u.boxId != 0) revert UnitAlreadyBoxed(h, u.boxId);
            if (u.ownerIdx != callerIdx || callerIdx == 0) {
                revert NotEffectiveOwner(h, _owners[u.ownerIdx], caller);
            }

            BatchData storage b = _batches[u.batchId];
            if (b.recalled) revert BatchIsRecalled(u.batchId);
            if (block.timestamp >= b.expiry) revert UnitExpired(h);

            if (targetBatchId == 0) {
                targetBatchId = u.batchId;
                box.batchId = targetBatchId;
            } else if (u.batchId != targetBatchId) {
                revert BatchMismatch(targetBatchId, u.batchId);
            }

            u.boxId = boxId;
        }

        box.memberCount += uint32(len);
        emit UnitsAdded(boxId, caller, unitHashes);
    }

    function removeUnits(uint128 boxId, bytes32[] calldata unitHashes) external {
        address caller = _msgSender();
        _requireOperator(caller);
        BoxData storage box = _requireExistingBox(boxId);
        // Sealed is allowed so a cancelled shipment can be split instead of being stuck whole.
        if (box.status != BoxStatus.Received && box.status != BoxStatus.Sealed) {
            revert InvalidBoxState(boxId, BoxStatus.Received, box.status);
        }
        if (box.owner != caller) revert NotBoxOwner(boxId, box.owner, caller);

        uint256 len = unitHashes.length;
        if (len == 0 || len > MAX_CHUNK_SIZE) revert ChunkSizeInvalid();

        uint32 callerIdx = _getOrCreateOwnerIndex(caller);

        for (uint256 i = 0; i < len; ++i) {
            bytes32 h = unitHashes[i];
            UnitData storage u = _units[h];
            if (u.batchId == 0) revert UnitNotFound(h);
            if (u.boxId != boxId) revert UnitNotInBox(h, boxId);
            if (u.status != UnitStatus.Active) revert UnitNotActive(h, u.status);

            u.boxId = 0;
            u.ownerIdx = callerIdx;
        }

        box.memberCount -= uint32(len);
        emit UnitsRemoved(boxId, caller, unitHashes);

        if (box.memberCount == 0) {
            box.status = BoxStatus.Closed;
            emit BoxClosed(boxId);
        }
    }

    function sealBox(uint128 boxId) external {
        address caller = _msgSender();
        _requireOperator(caller);
        BoxData storage box = _requireExistingBox(boxId);
        if (box.status != BoxStatus.Open) revert InvalidBoxState(boxId, BoxStatus.Open, box.status);
        if (box.owner != caller) revert NotBoxOwner(boxId, box.owner, caller);
        if (box.memberCount == 0) revert EmptyBox(boxId);

        box.status = BoxStatus.Sealed;
        emit BoxSealed(boxId, caller);
    }

    function shipBox(uint128 boxId, address receiver) external {
        address caller = _msgSender();
        _requireOperator(caller);
        BoxData storage box = _requireExistingBox(boxId);
        if (box.status != BoxStatus.Sealed && box.status != BoxStatus.Received) {
            revert InvalidBoxState(boxId, BoxStatus.Sealed, box.status);
        }
        if (box.owner != caller) revert NotBoxOwner(boxId, box.owner, caller);
        if (box.memberCount == 0) revert EmptyBox(boxId);
        if (receiver == address(0) || receiver == caller) revert InvalidReceiver(receiver);
        if (!hasRole(MANUFACTURER_ROLE, receiver) && !hasRole(HANDLER_ROLE, receiver)) {
            revert InvalidReceiver(receiver);
        }

        BatchData storage b = _batches[box.batchId];
        if (b.recalled) revert BatchIsRecalled(box.batchId);
        if (block.timestamp >= b.expiry) revert UnitExpired(bytes32(uint256(boxId)));

        BoxStatus prev = box.status;
        box.preShipStatus = prev;
        box.status = BoxStatus.Shipped;
        box.intendedReceiver = receiver;

        emit BoxShipped(boxId, caller, receiver, prev);
    }

    function cancelShipment(uint128 boxId) external {
        address caller = _msgSender();
        _requireOperator(caller);
        BoxData storage box = _requireExistingBox(boxId);
        if (box.status != BoxStatus.Shipped) revert InvalidBoxState(boxId, BoxStatus.Shipped, box.status);
        if (box.owner != caller) revert NotBoxOwner(boxId, box.owner, caller);

        BoxStatus restored = box.preShipStatus;
        box.status = restored;
        box.intendedReceiver = address(0);
        box.receiveNonce += 1;

        emit ShipmentCancelled(boxId, caller, restored);
    }

    /// @notice Accept a delivery with the receiver's EIP-712 signature (anyone may submit it).
    function receiveBox(
        uint128 boxId,
        bytes32[] calldata exceptionUnits,
        string calldata reason,
        uint256 deadline,
        bytes calldata sig
    ) external {
        (BoxData storage box, address receiver) = _requireReceivable(boxId, exceptionUnits.length, reason);
        if (block.timestamp > deadline) revert SignatureExpired(deadline, block.timestamp);

        uint64 nonce = box.receiveNonce;
        {
            bytes32 exceptionUnitsHash = keccak256(abi.encodePacked(exceptionUnits));
            bytes32 structHash = keccak256(
                abi.encode(RECEIVE_BOX_TYPEHASH, boxId, exceptionUnitsHash, keccak256(bytes(reason)), nonce, deadline)
            );
            (address recovered, ECDSA.RecoverError err, bytes32 errArg) = ECDSA.tryRecover(
                _hashTypedDataV4(structHash),
                sig
            );
            if (errArg != bytes32(0) || err != ECDSA.RecoverError.NoError || recovered != receiver) {
                revert InvalidReceiverSignature();
            }
        }

        _completeReceipt(boxId, box, receiver, exceptionUnits, reason);
    }

    /// @notice The intended receiver accepts (or reports exceptions) in their own transaction.
    /// @param expectedNonce boxInfo().receiveNonce the receiver saw. A cancel bumps it, so a
    ///        shipment changed after the receiver looked at it cannot be accepted by mistake.
    function confirmReceipt(
        uint128 boxId,
        uint64 expectedNonce,
        bytes32[] calldata exceptionUnits,
        string calldata reason
    ) external {
        (BoxData storage box, address receiver) = _requireReceivable(boxId, exceptionUnits.length, reason);
        if (_msgSender() != receiver) revert UnauthorizedCaller(_msgSender());
        if (box.receiveNonce != expectedNonce) revert StaleShipment(expectedNonce, box.receiveNonce);

        _completeReceipt(boxId, box, receiver, exceptionUnits, reason);
    }

    function _requireReceivable(
        uint128 boxId,
        uint256 exceptionCount,
        string calldata reason
    ) internal view returns (BoxData storage box, address receiver) {
        box = _requireExistingBox(boxId);
        if (box.status != BoxStatus.Shipped) revert InvalidBoxState(boxId, BoxStatus.Shipped, box.status);

        receiver = box.intendedReceiver;
        if (receiver == address(0)) revert InvalidReceiver(address(0));
        if (!hasRole(MANUFACTURER_ROLE, receiver) && !hasRole(HANDLER_ROLE, receiver)) {
            revert UnauthorizedCaller(receiver);
        }
        if (_batches[box.batchId].recalled) revert BatchIsRecalled(box.batchId);
        if (bytes(reason).length > MAX_REASON_BYTES) revert ReasonTooLong();
        if (exceptionCount > MAX_CHUNK_SIZE) revert ChunkSizeInvalid();
    }

    function _completeReceipt(
        uint128 boxId,
        BoxData storage box,
        address receiver,
        bytes32[] calldata exceptionUnits,
        string calldata reason
    ) internal {
        BatchData storage b = _batches[box.batchId];
        uint64 nonce = box.receiveNonce;
        box.receiveNonce = nonce + 1;
        address preReceiptOwner = box.owner;

        if (exceptionUnits.length > 0) {
            uint32 preOwnerIdx = _getOrCreateOwnerIndex(preReceiptOwner);
            uint256 exLen = exceptionUnits.length;
            for (uint256 i = 0; i < exLen; ++i) {
                bytes32 ex = exceptionUnits[i];
                UnitData storage u = _units[ex];
                if (u.batchId == 0) revert UnitNotFound(ex);
                if (u.boxId != boxId) revert UnitNotInBox(ex, boxId);
                if (u.status != UnitStatus.Active) revert UnitNotActive(ex, u.status);

                u.boxId = 0;
                u.ownerIdx = preOwnerIdx;
                u.status = UnitStatus.Quarantined;
            }
            uint32 exCount = uint32(exLen);
            b.activeCount -= exCount;
            b.quarantinedCount += exCount;
            box.memberCount -= exCount;

            emit ExceptionsReported(boxId, preReceiptOwner, receiver, exceptionUnits, reason);
        }

        box.owner = receiver;
        box.intendedReceiver = address(0);
        _getOrCreateOwnerIndex(receiver);

        uint32 acceptedCount = box.memberCount;
        if (acceptedCount == 0) {
            box.status = BoxStatus.Closed;
        } else {
            box.status = BoxStatus.Received;
        }

        emit BoxReceived(boxId, preReceiptOwner, receiver, acceptedCount, nonce);
        if (acceptedCount == 0) {
            emit BoxClosed(boxId);
        }
    }

    // --- Retail Dispensing ---

    function sellUnit(bytes32 unitHash) external onlyRole(DISPENSER_ROLE) {
        address caller = _msgSender();
        UnitData storage u = _units[unitHash];
        if (u.batchId == 0) revert UnitNotFound(unitHash);
        if (u.status != UnitStatus.Active) revert UnitNotActive(unitHash, u.status);

        BatchData storage b = _batches[u.batchId];
        if (b.recalled) revert BatchIsRecalled(u.batchId);
        if (block.timestamp >= b.expiry) revert UnitExpired(unitHash);

        uint128 fromBoxId = u.boxId;
        if (fromBoxId != 0) {
            BoxData storage box = _boxes[fromBoxId];
            if (box.status != BoxStatus.Received) {
                revert InvalidBoxState(fromBoxId, BoxStatus.Received, box.status);
            }
            if (box.owner != caller) {
                revert NotEffectiveOwner(unitHash, box.owner, caller);
            }
            u.ownerIdx = _getOrCreateOwnerIndex(box.owner);
            u.boxId = 0;
            box.memberCount -= 1;
            if (box.memberCount == 0) {
                box.status = BoxStatus.Closed;
                emit BoxClosed(fromBoxId);
            }
        } else {
            address owner = _owners[u.ownerIdx];
            if (owner != caller) {
                revert NotEffectiveOwner(unitHash, owner, caller);
            }
        }

        u.status = UnitStatus.Sold;
        b.activeCount -= 1;
        b.soldCount += 1;

        emit UnitSold(unitHash, u.batchId, caller, fromBoxId);
    }

    // --- QA Quarantine & Recall ---

    function quarantine(bytes32[] calldata unitHashes, bytes32 reasonHash) external onlyRole(QA_ROLE) {
        uint256 len = unitHashes.length;
        if (len == 0 || len > MAX_CHUNK_SIZE) revert ChunkSizeInvalid();
        if (reasonHash == bytes32(0)) revert ZeroHash();

        address caller = _msgSender();
        for (uint256 i = 0; i < len; ++i) {
            bytes32 h = unitHashes[i];
            UnitData storage u = _units[h];
            if (u.batchId == 0) revert UnitNotFound(h);
            if (u.status != UnitStatus.Active) revert UnitNotActive(h, u.status);

            uint128 fromBoxId = u.boxId;
            if (fromBoxId != 0) {
                BoxData storage box = _boxes[fromBoxId];
                if (box.status == BoxStatus.Shipped) {
                    revert InvalidBoxState(fromBoxId, BoxStatus.Received, BoxStatus.Shipped);
                }
                u.ownerIdx = _getOrCreateOwnerIndex(box.owner);
                u.boxId = 0;
                box.memberCount -= 1;
                if (box.memberCount == 0) {
                    if (box.status == BoxStatus.Open) {
                        box.batchId = 0;
                    } else {
                        box.status = BoxStatus.Closed;
                        emit BoxClosed(fromBoxId);
                    }
                }
            }

            u.status = UnitStatus.Quarantined;
            BatchData storage b = _batches[u.batchId];
            b.activeCount -= 1;
            b.quarantinedCount += 1;

            emit UnitQuarantined(h, u.batchId, caller, reasonHash, fromBoxId);
        }
    }

    function releaseQuarantine(bytes32[] calldata unitHashes, bytes32 evidenceHash) external onlyRole(QA_ROLE) {
        uint256 len = unitHashes.length;
        if (len == 0 || len > MAX_CHUNK_SIZE) revert ChunkSizeInvalid();
        if (evidenceHash == bytes32(0)) revert ZeroHash();

        address caller = _msgSender();
        for (uint256 i = 0; i < len; ++i) {
            bytes32 h = unitHashes[i];
            UnitData storage u = _units[h];
            if (u.batchId == 0) revert UnitNotFound(h);
            if (u.status != UnitStatus.Quarantined) revert UnitNotQuarantined(h);

            u.status = UnitStatus.Active;
            BatchData storage b = _batches[u.batchId];
            b.quarantinedCount -= 1;
            b.activeCount += 1;

            emit UnitReleased(h, u.batchId, caller, evidenceHash);
        }
    }

    function recallBatch(uint32 batchId, bytes32 reasonHash) external {
        BatchData storage b = _requireExistingBatch(batchId);
        address caller = _msgSender();
        bool authorized = hasRole(QA_ROLE, caller) ||
            hasRole(DEFAULT_ADMIN_ROLE, caller) ||
            (hasRole(MANUFACTURER_ROLE, caller) && caller == b.manufacturer);
        if (!authorized) revert UnauthorizedCaller(caller);
        if (b.recalled) revert BatchAlreadyRecalled(batchId);
        if (reasonHash == bytes32(0)) revert ZeroHash();

        b.recalled = true;
        b.recallClearPending = false;
        b.recallClearAfter = 0;
        b.recallClearEvidenceHash = bytes32(0);

        emit BatchRecalled(batchId, caller, reasonHash);
    }

    function proposeClearRecall(uint32 batchId, bytes32 evidenceHash) external onlyRole(QA_ROLE) {
        BatchData storage b = _requireExistingBatch(batchId);
        if (!b.recalled) revert BatchNotRecalled(batchId);
        if (evidenceHash == bytes32(0)) revert ZeroHash();

        uint48 executeAfter = uint48(block.timestamp) + RECALL_CLEAR_DELAY;
        b.recallClearPending = true;
        b.recallClearAfter = executeAfter;
        b.recallClearEvidenceHash = evidenceHash;

        emit RecallClearProposed(batchId, _msgSender(), evidenceHash, executeAfter);
    }

    function clearRecall(uint32 batchId) external onlyRole(DEFAULT_ADMIN_ROLE) {
        BatchData storage b = _requireExistingBatch(batchId);
        if (!b.recalled) revert BatchNotRecalled(batchId);
        if (!b.recallClearPending) revert RecallClearNotPending(batchId);
        if (block.timestamp < b.recallClearAfter) {
            revert RecallClearTimelockActive(b.recallClearAfter, block.timestamp);
        }

        bytes32 evidenceHash = b.recallClearEvidenceHash;
        b.recalled = false;
        b.recallClearPending = false;
        b.recallClearAfter = 0;
        b.recallClearEvidenceHash = bytes32(0);

        emit BatchRecallCleared(batchId, _msgSender(), evidenceHash);
    }

    function cancelClearRecall(uint32 batchId) external {
        BatchData storage b = _requireExistingBatch(batchId);
        address caller = _msgSender();
        if (!hasRole(QA_ROLE, caller) && !hasRole(DEFAULT_ADMIN_ROLE, caller)) {
            revert UnauthorizedCaller(caller);
        }
        if (!b.recallClearPending) revert RecallClearNotPending(batchId);

        b.recallClearPending = false;
        b.recallClearAfter = 0;
        b.recallClearEvidenceHash = bytes32(0);

        emit RecallClearCancelled(batchId, caller);
    }

    // --- Views ---

    function effectiveOwner(bytes32 unitHash) public view returns (address) {
        UnitData memory u = _units[unitHash];
        if (u.batchId == 0) return address(0);
        if (u.boxId != 0) {
            return _boxes[u.boxId].owner;
        }
        return _owners[u.ownerIdx];
    }

    function unitInfo(
        bytes32 unitHash
    )
        external
        view
        returns (
            uint32 batchId,
            address owner,
            uint128 boxId,
            UnitStatus status,
            bool batchRecalled,
            uint48 expiry
        )
    {
        UnitData memory u = _units[unitHash];
        if (u.batchId == 0) {
            return (0, address(0), 0, UnitStatus.None, false, 0);
        }
        BatchData storage b = _batches[u.batchId];
        return (u.batchId, effectiveOwner(unitHash), u.boxId, u.status, b.recalled, b.expiry);
    }

    function boxInfo(
        uint128 boxId
    )
        external
        view
        returns (
            address owner,
            address intendedReceiver,
            uint32 batchId,
            uint32 memberCount,
            BoxStatus status,
            BoxStatus preShipStatus,
            uint64 receiveNonce,
            uint128 parentBoxId
        )
    {
        BoxData storage box = _boxes[boxId];
        return (
            box.owner,
            box.intendedReceiver,
            box.batchId,
            box.memberCount,
            box.status,
            box.preShipStatus,
            box.receiveNonce,
            box.parentBoxId
        );
    }

    function batchInfo(
        uint32 batchId
    )
        external
        view
        returns (
            bytes32 gtinHash,
            bytes32 lotHash,
            address manufacturer,
            uint48 expiry,
            BatchStatus status,
            bool recalled,
            uint32 declaredCount,
            uint32 registeredCount,
            uint32 activeCount,
            uint32 soldCount,
            uint32 quarantinedCount,
            bool recallClearPending,
            uint48 recallClearAfter
        )
    {
        BatchData storage b = _batches[batchId];
        return (
            b.gtinHash,
            b.lotHash,
            b.manufacturer,
            b.expiry,
            b.status,
            b.recalled,
            b.declaredCount,
            b.registeredCount,
            b.activeCount,
            b.soldCount,
            b.quarantinedCount,
            b.recallClearPending,
            b.recallClearAfter
        );
    }

    function ownerAt(uint32 idx) external view returns (address) {
        if (idx >= _owners.length) return address(0);
        return _owners[idx];
    }
}
