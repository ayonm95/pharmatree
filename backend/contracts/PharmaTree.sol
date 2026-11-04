// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Context} from "@openzeppelin/contracts/utils/Context.sol";
import {ERC2771Context} from "@openzeppelin/contracts/metatx/ERC2771Context.sol";

contract PharmaTree is AccessControl, ERC2771Context {
    bytes32 public constant MANUFACTURER_ROLE = keccak256("MANUFACTURER_ROLE");
    bytes32 public constant HANDLER_ROLE = keccak256("HANDLER_ROLE");
    bytes32 public constant DISPENSER_ROLE = keccak256("DISPENSER_ROLE");
    bytes32 public constant QA_ROLE = keccak256("QA_ROLE");

    address public admin;
    address public pendingAdmin;

    uint256 public constant REASSIGNMENT_TIMELOCK = 1 hours;
    uint256 public constant REASSIGNMENT_EXPIRY = 7 days;
    uint256 public constant MAX_CHILD_BATCH = 25;

    enum UnitLevel { Container, Shipment, Batch, Box, IndividualItem }
    enum Status { Active, PendingTransfer, Sold, Rejected }

    struct Unit {
        uint256 parentId;
        uint256 rootId;
        UnitLevel level;
        address manufacturer;
        address currentOwner;
        address pendingReceiver;
        Status status;
        uint256 quantity;
        string metadata;
        bytes32 serialHash;
        uint256 expiry;
    }

    struct ReassignmentProposal {
        address newCustodian;
        bytes32 reasonHash;
        uint256 proposedAt;
        address proposedBy;
    }

    mapping(uint256 => Unit) public units;
    mapping(uint256 => uint256[]) public children;
    uint256 public unitCounter;

    mapping(uint256 => bool) public recalledRoots;
    mapping(bytes32 => uint256) public unitBySerialHash;
    mapping(uint256 => ReassignmentProposal) public reassignmentProposals;
    mapping(uint256 => bool) public isAdministrativeReassignment;

    mapping(address => bool) public isManufacturer;
    mapping(address => bool) public isHandler;
    mapping(address => bool) public isDispenser;
    mapping(address => bool) public isQA;

    event UnitCreated(uint256 indexed id, uint256 indexed parentId, UnitLevel level, address indexed owner);
    event TransferInitiated(uint256 indexed id, address indexed from, address indexed to);
    event TransferCompleted(uint256 indexed id, address indexed from, address indexed to);
    event TransferRejected(uint256 indexed id, address indexed from, address indexed rejectedBy);
    event TransferCancelled(uint256 indexed id, address indexed cancelledBy);
    event RejectedCleared(uint256 indexed id, address indexed clearedBy, bytes32 evidenceHash);
    event UnitSold(uint256 indexed id, address indexed soldBy);
    event RootRecalled(uint256 indexed rootId, address indexed recalledBy, bytes32 reasonHash);
    event RootUnrecalled(uint256 indexed rootId, address indexed unrecalledBy, bytes32 reasonHash);
    event ReassignmentProposed(uint256 indexed unitId, address indexed proposedBy, address indexed newCustodian, bytes32 reasonHash);
    event CustodyReassignmentInitiated(uint256 indexed unitId, address indexed previousOwner, address indexed newCustodian, bytes32 reasonHash);
    event AdminTransferProposed(address indexed currentAdmin, address indexed proposedAdmin);
    event AdminTransferCompleted(address indexed previousAdmin, address indexed newAdmin);
    event AdminTransferCancelled(address indexed cancelledAdmin);
    event ReassignmentCancelled(uint256 indexed unitId, address indexed cancelledBy);

    modifier onlyAdmin() {
        require(hasRole(DEFAULT_ADMIN_ROLE, _msgSender()), "Not admin");
        _;
    }

    modifier onlyCurrentOwner(uint256 _id) {
        require(units[_id].currentOwner == _msgSender(), "Not the current owner");
        _;
    }

    modifier onlyDispenser() {
        require(
            hasRole(DISPENSER_ROLE, _msgSender()) || hasRole(DEFAULT_ADMIN_ROLE, _msgSender()),
            "Caller is not an authorized dispenser"
        );
        _;
    }

    modifier onlyQA() {
        require(
            hasRole(QA_ROLE, _msgSender()) || hasRole(DEFAULT_ADMIN_ROLE, _msgSender()),
            "Caller is not authorized QA"
        );
        _;
    }

    modifier dispensable(uint256 _id) {
        require(units[_id].status == Status.Active, "Unit is not active");
        uint256 rId = units[_id].rootId == 0 ? _id : units[_id].rootId;
        require(!recalledRoots[rId], "Batch is recalled");
        require(units[_id].expiry > block.timestamp, "Unit is expired");
        _;
    }

    constructor(address trustedForwarder_) ERC2771Context(trustedForwarder_) {
        address deployer = _msgSender();
        admin = deployer;
        _grantRole(DEFAULT_ADMIN_ROLE, deployer);
        _grantRole(MANUFACTURER_ROLE, deployer);
        isManufacturer[deployer] = true;
    }

    // --- Two-Step Admin Management ---

    function proposeNewAdmin(address _newAdmin) external onlyAdmin {
        require(_newAdmin != address(0), "Zero address invalid");
        require(_newAdmin != admin, "Already admin");
        pendingAdmin = _newAdmin;
        emit AdminTransferProposed(admin, _newAdmin);
    }

    function cancelAdminTransfer() external onlyAdmin {
        require(pendingAdmin != address(0), "No pending admin transfer");
        address cancelled = pendingAdmin;
        pendingAdmin = address(0);
        emit AdminTransferCancelled(cancelled);
    }

    function acceptAdmin() external {
        require(_msgSender() == pendingAdmin, "Not pending admin");
        address prevAdmin = admin;
        admin = _msgSender();
        pendingAdmin = address(0);

        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _revokeRole(DEFAULT_ADMIN_ROLE, prevAdmin);

        emit AdminTransferCompleted(prevAdmin, admin);
    }

    // --- Role Management ---

    function addManufacturer(address _mfr) external onlyAdmin {
        require(_mfr != address(0), "Zero address invalid");
        grantRole(MANUFACTURER_ROLE, _mfr);
        isManufacturer[_mfr] = true;
    }

    function addHandler(address _handler) external onlyAdmin {
        require(_handler != address(0), "Zero address invalid");
        grantRole(HANDLER_ROLE, _handler);
        isHandler[_handler] = true;
    }

    function addDispenser(address _dispenser) external onlyAdmin {
        require(_dispenser != address(0), "Zero address invalid");
        grantRole(DISPENSER_ROLE, _dispenser);
        isDispenser[_dispenser] = true;
    }

    function addQA(address _qa) external onlyAdmin {
        require(_qa != address(0), "Zero address invalid");
        grantRole(QA_ROLE, _qa);
        isQA[_qa] = true;
    }

    function removeManufacturer(address _mfr) external onlyAdmin {
        revokeRole(MANUFACTURER_ROLE, _mfr);
        isManufacturer[_mfr] = false;
    }

    function removeHandler(address _handler) external onlyAdmin {
        revokeRole(HANDLER_ROLE, _handler);
        isHandler[_handler] = false;
    }

    function removeDispenser(address _dispenser) external onlyAdmin {
        revokeRole(DISPENSER_ROLE, _dispenser);
        isDispenser[_dispenser] = false;
    }

    function removeQA(address _qa) external onlyAdmin {
        revokeRole(QA_ROLE, _qa);
        isQA[_qa] = false;
    }

    // --- Batch Recall Management ---

    function recallRoot(uint256 _rootId, bytes32 _reasonHash) external {
        require(_rootId > 0 && _rootId <= unitCounter, "Invalid root ID");
        require(_reasonHash != bytes32(0), "Reason hash required");
        require(units[_rootId].parentId == 0, "Can only recall root unit directly");
        require(!recalledRoots[_rootId], "Root already recalled");

        if (hasRole(QA_ROLE, _msgSender()) || hasRole(DEFAULT_ADMIN_ROLE, _msgSender())) {
            // QA and Admin possess universal recall authority across all batches
        } else if (hasRole(MANUFACTURER_ROLE, _msgSender())) {
            require(_msgSender() == units[_rootId].manufacturer, "Manufacturer can only recall own batches");
        } else {
            revert("Not authorized to recall this batch");
        }

        recalledRoots[_rootId] = true;
        emit RootRecalled(_rootId, _msgSender(), _reasonHash);
    }

    function unrecallRoot(uint256 _rootId, bytes32 _reasonHash) external {
        require(_rootId > 0 && _rootId <= unitCounter, "Invalid root ID");
        require(_reasonHash != bytes32(0), "Reason hash required");
        require(units[_rootId].parentId == 0, "Can only unrecall root unit directly");
        require(recalledRoots[_rootId], "Root is not recalled");

        // Strictly restricted to QA_ROLE or DEFAULT_ADMIN_ROLE (Manufacturer cannot override QA recall)
        require(
            hasRole(QA_ROLE, _msgSender()) || hasRole(DEFAULT_ADMIN_ROLE, _msgSender()),
            "Only QA or Admin can unrecall this batch"
        );

        recalledRoots[_rootId] = false;
        emit RootUnrecalled(_rootId, _msgSender(), _reasonHash);
    }

    // --- Unit Creation & Lineage ---

    struct CreateUnitParams {
        uint256 parentId;
        uint256 rootId;
        UnitLevel level;
        address manufacturer;
        address owner;
        string metadata;
        uint256 quantity;
        bytes32 serialHash;
        uint256 expiry;
    }

    function createRootUnit(
        UnitLevel _level,
        string calldata _metadata,
        uint256 _quantity,
        bytes32 _serialHash,
        uint256 _expiry
    ) external returns (uint256) {
        require(hasRole(MANUFACTURER_ROLE, _msgSender()), "Only manufacturers can create root units");
        require(_quantity > 0, "Quantity must be greater than zero");
        require(_serialHash != bytes32(0), "Serial hash required");
        require(unitBySerialHash[_serialHash] == 0, "Serial hash already used");
        require(_expiry > block.timestamp, "Expiry must be in the future");
        require(bytes(_metadata).length <= 128, "Metadata exceeds max length");

        uint256 unitId = _createUnit(CreateUnitParams({
            parentId: 0,
            rootId: 0,
            level: _level,
            manufacturer: _msgSender(),
            owner: _msgSender(),
            metadata: _metadata,
            quantity: _quantity,
            serialHash: _serialHash,
            expiry: _expiry
        }));

        unitBySerialHash[_serialHash] = unitId;
        return unitId;
    }

    function createChildUnitsBatch(
        uint256 _parentId,
        UnitLevel _childLevel,
        string calldata _metadata,
        bytes32[] calldata _serialHashes,
        uint256[] calldata _quantities
    ) external {
        uint256 count = _serialHashes.length;
        require(count > 0 && count <= MAX_CHILD_BATCH, "Batch count must be between 1 and 25");
        require(_quantities.length == count, "Quantities length mismatch");
        require(_parentId > 0 && _parentId <= unitCounter, "Parent unit does not exist");
        require(units[_parentId].currentOwner == _msgSender(), "Must own the parent to pack children");
        require(units[_parentId].status == Status.Active, "Parent unit cannot be in transit or sold");
        require(hasRole(MANUFACTURER_ROLE, _msgSender()) || hasRole(HANDLER_ROLE, _msgSender()), "PharmaTree: caller role revoked");
        uint256 pRootId = units[_parentId].rootId == 0 ? _parentId : units[_parentId].rootId;
        require(!recalledRoots[pRootId], "PharmaTree: parent batch is recalled");
        require(units[_parentId].expiry > block.timestamp, "PharmaTree: parent unit is expired");
        require(uint8(_childLevel) > uint8(units[_parentId].level), "Child level must be strictly lower in hierarchy");
        require(bytes(_metadata).length <= 128, "Metadata exceeds max length");

        uint256 totalChildQty = 0;
        for (uint256 i = 0; i < count; i++) {
            require(_quantities[i] > 0, "Child quantity must be positive");
            totalChildQty += _quantities[i];
        }
        require(totalChildQty <= units[_parentId].quantity, "Total child quantity exceeds parent quantity");
        units[_parentId].quantity -= totalChildQty;

        address originalMfr = units[_parentId].manufacturer;
        uint256 rootId = units[_parentId].rootId == 0 ? _parentId : units[_parentId].rootId;
        uint256 expiry = units[_parentId].expiry;

        for (uint256 i = 0; i < count; i++) {
            bytes32 sHash = _serialHashes[i];
            require(sHash != bytes32(0), "Serial hash required");
            require(unitBySerialHash[sHash] == 0, "Serial hash already used");

            uint256 childId = _createUnit(CreateUnitParams({
                parentId: _parentId,
                rootId: rootId,
                level: _childLevel,
                manufacturer: originalMfr,
                owner: _msgSender(),
                metadata: _metadata,
                quantity: _quantities[i],
                serialHash: sHash,
                expiry: expiry
            }));

            unitBySerialHash[sHash] = childId;
            children[_parentId].push(childId);
        }
    }

    function _createUnit(CreateUnitParams memory params) internal returns (uint256) {
        unitCounter++;
        uint256 unitId = unitCounter;

        units[unitId] = Unit({
            parentId: params.parentId,
            rootId: params.rootId,
            level: params.level,
            manufacturer: params.manufacturer,
            currentOwner: params.owner,
            pendingReceiver: address(0),
            status: Status.Active,
            quantity: params.quantity,
            metadata: params.metadata,
            serialHash: params.serialHash,
            expiry: params.expiry
        });

        emit UnitCreated(unitId, params.parentId, params.level, params.owner);
        return unitId;
    }

    // --- Transfer & Custody Handshake ---

    function initiateTransfer(uint256 _id, address _receiver) external returns (uint256) {
        return _initiateTransfer(_id, _receiver, units[_id].quantity, bytes32(0));
    }

    function initiatePartialTransfer(
        uint256 _id,
        address _receiver,
        uint256 _quantity
    ) external returns (uint256) {
        bytes32 derivedHash = keccak256(abi.encodePacked(units[_id].serialHash, children[_id].length + 1, block.timestamp));
        return _initiateTransfer(_id, _receiver, _quantity, derivedHash);
    }

    function initiatePartialTransferWithSerialHash(
        uint256 _id,
        address _receiver,
        uint256 _quantity,
        bytes32 _childSerialHash
    ) external returns (uint256) {
        return _initiateTransfer(_id, _receiver, _quantity, _childSerialHash);
    }

    function _initiateTransfer(
        uint256 _id,
        address _receiver,
        uint256 _quantity,
        bytes32 _childSerialHash
    ) internal onlyCurrentOwner(_id) returns (uint256) {
        require(units[_id].status == Status.Active, "Unit not active");
        require(hasRole(MANUFACTURER_ROLE, _receiver) || hasRole(HANDLER_ROLE, _receiver), "Receiver is not authorized");
        require(hasRole(MANUFACTURER_ROLE, _msgSender()) || hasRole(HANDLER_ROLE, _msgSender()), "Sender role has been revoked");

        uint256 rId = units[_id].rootId == 0 ? _id : units[_id].rootId;
        if (recalledRoots[rId]) {
            require(
                _receiver == units[_id].manufacturer || hasRole(QA_ROLE, _receiver),
                "Recalled units can only be returned to manufacturer or QA"
            );
        }
        require(_quantity > 0 && _quantity <= units[_id].quantity, "Invalid transfer quantity");

        uint256 transferId = _id;
        if (_quantity < units[_id].quantity) {
            require(_childSerialHash != bytes32(0), "Child serial hash required for partial transfer");
            require(unitBySerialHash[_childSerialHash] == 0, "Child serial hash already used");

            uint256 remainingQuantity = units[_id].quantity - _quantity;
            units[_id].quantity = remainingQuantity;

            transferId = _createUnit(CreateUnitParams({
                parentId: _id,
                rootId: units[_id].rootId == 0 ? _id : units[_id].rootId,
                level: units[_id].level,
                manufacturer: units[_id].manufacturer,
                owner: _msgSender(),
                metadata: units[_id].metadata,
                quantity: _quantity,
                serialHash: _childSerialHash,
                expiry: units[_id].expiry
            }));

            unitBySerialHash[_childSerialHash] = transferId;
            children[_id].push(transferId);
        }

        units[transferId].pendingReceiver = _receiver;
        units[transferId].status = Status.PendingTransfer;

        emit TransferInitiated(transferId, _msgSender(), _receiver);
        return transferId;
    }

    function acceptTransfer(uint256 _id) external {
        require(units[_id].status == Status.PendingTransfer, "No transfer pending");
        require(units[_id].pendingReceiver == _msgSender(), "You are not the pending receiver");
        require(hasRole(MANUFACTURER_ROLE, _msgSender()) || hasRole(HANDLER_ROLE, _msgSender()), "Receiver role revoked");

        if (isAdministrativeReassignment[_id]) {
            isAdministrativeReassignment[_id] = false;
        }

        address previousOwner = units[_id].currentOwner;
        units[_id].currentOwner = _msgSender();
        units[_id].pendingReceiver = address(0);
        units[_id].status = Status.Active;

        emit TransferCompleted(_id, previousOwner, _msgSender());
    }

    function rejectTransfer(uint256 _id) external {
        require(units[_id].status == Status.PendingTransfer, "No transfer pending");
        require(units[_id].pendingReceiver == _msgSender(), "You are not the pending receiver");

        if (isAdministrativeReassignment[_id]) {
            isAdministrativeReassignment[_id] = false;
        }

        units[_id].pendingReceiver = address(0);
        units[_id].status = Status.Rejected;

        emit TransferRejected(_id, units[_id].currentOwner, _msgSender());
    }

    function cancelTransfer(uint256 _id) external onlyCurrentOwner(_id) {
        require(units[_id].status == Status.PendingTransfer, "No transfer pending");
        require(!isAdministrativeReassignment[_id], "PharmaTree: cannot cancel administrative custody reassignment");
        require(hasRole(MANUFACTURER_ROLE, _msgSender()) || hasRole(HANDLER_ROLE, _msgSender()), "PharmaTree: owner role revoked");

        units[_id].pendingReceiver = address(0);
        units[_id].status = Status.Active;

        emit TransferCancelled(_id, _msgSender());
    }

    function clearRejected(uint256 _id, bytes32 _evidenceHash) external onlyQA {
        require(units[_id].status == Status.Rejected, "Unit is not rejected");
        require(_evidenceHash != bytes32(0), "Evidence hash required");
        require(units[_id].currentOwner != _msgSender(), "Auditor cannot clear self-owned inventory");

        units[_id].status = Status.Active;

        emit RejectedCleared(_id, _msgSender(), _evidenceHash);
    }

    // --- Two-Step Custody Reassignment ---

    function proposeReassignment(uint256 _unitId, address _newCustodian, bytes32 _reasonHash) external onlyQA {
        require(_unitId > 0 && _unitId <= unitCounter, "Unit does not exist");
        require(_newCustodian != address(0), "Invalid custodian");
        require(units[_unitId].status != Status.Sold, "Cannot reassign sold unit");
        require(_reasonHash != bytes32(0), "Reason hash required");

        address prevOwner = units[_unitId].currentOwner;
        require(
            !hasRole(MANUFACTURER_ROLE, prevOwner) && !hasRole(HANDLER_ROLE, prevOwner),
            "Current owner has not been revoked"
        );
        require(
            hasRole(MANUFACTURER_ROLE, _newCustodian) || hasRole(HANDLER_ROLE, _newCustodian),
            "New custodian must be an authorized handler"
        );
        require(
            _newCustodian != _msgSender() && _newCustodian != admin,
            "Custodian cannot be Admin or proposing QA"
        );

        reassignmentProposals[_unitId] = ReassignmentProposal({
            newCustodian: _newCustodian,
            reasonHash: _reasonHash,
            proposedAt: block.timestamp,
            proposedBy: _msgSender()
        });

        emit ReassignmentProposed(_unitId, _msgSender(), _newCustodian, _reasonHash);
    }

    function cancelReassignment(uint256 _unitId) external {
        ReassignmentProposal memory proposal = reassignmentProposals[_unitId];
        require(proposal.proposedAt > 0, "No active reassignment proposal");
        require(
            _msgSender() == proposal.proposedBy || hasRole(DEFAULT_ADMIN_ROLE, _msgSender()),
            "Only proposing QA or Admin can cancel"
        );
        delete reassignmentProposals[_unitId];
        emit ReassignmentCancelled(_unitId, _msgSender());
    }

    function executeReassignment(uint256 _unitId) external onlyAdmin {
        ReassignmentProposal memory proposal = reassignmentProposals[_unitId];
        require(proposal.proposedAt > 0, "No active reassignment proposal");
        require(block.timestamp >= proposal.proposedAt + REASSIGNMENT_TIMELOCK, "Reassignment timelock active");
        require(block.timestamp <= proposal.proposedAt + REASSIGNMENT_EXPIRY, "Reassignment proposal expired");
        require(units[_unitId].status != Status.Sold, "Cannot reassign sold unit");

        address prevOwner = units[_unitId].currentOwner;
        require(
            !hasRole(MANUFACTURER_ROLE, prevOwner) && !hasRole(HANDLER_ROLE, prevOwner),
            "Current owner has not been revoked"
        );
        require(
            hasRole(MANUFACTURER_ROLE, proposal.newCustodian) || hasRole(HANDLER_ROLE, proposal.newCustodian),
            "New custodian no longer holds required role"
        );
        require(
            proposal.newCustodian != admin && !hasRole(QA_ROLE, proposal.newCustodian),
            "Custodian cannot be Admin or QA"
        );

        delete reassignmentProposals[_unitId];

        units[_unitId].pendingReceiver = proposal.newCustodian;
        units[_unitId].status = Status.PendingTransfer;
        isAdministrativeReassignment[_unitId] = true;

        emit CustodyReassignmentInitiated(_unitId, prevOwner, proposal.newCustodian, proposal.reasonHash);
    }

    // --- Retail Dispensing & Detachment ---

    function _sellQuantity(
        uint256 _id,
        uint256 _quantity,
        bytes32 _childSerialHash
    ) internal returns (uint256) {
        require(_quantity > 0 && _quantity <= units[_id].quantity, "Invalid sale quantity");

        uint256 soldUnitId = _id;
        if (_quantity < units[_id].quantity) {
            require(_childSerialHash != bytes32(0), "Child serial hash required for partial dispensing");
            require(unitBySerialHash[_childSerialHash] == 0, "Child serial hash already used");

            uint256 remainingQuantity = units[_id].quantity - _quantity;
            units[_id].quantity = remainingQuantity;

            soldUnitId = _createUnit(CreateUnitParams({
                parentId: _id,
                rootId: units[_id].rootId == 0 ? _id : units[_id].rootId,
                level: units[_id].level,
                manufacturer: units[_id].manufacturer,
                owner: _msgSender(),
                metadata: units[_id].metadata,
                quantity: _quantity,
                serialHash: _childSerialHash,
                expiry: units[_id].expiry
            }));

            unitBySerialHash[_childSerialHash] = soldUnitId;
            children[_id].push(soldUnitId);
        }

        units[soldUnitId].status = Status.Sold;
        units[soldUnitId].pendingReceiver = address(0);

        emit UnitSold(soldUnitId, _msgSender());
        return soldUnitId;
    }

    function sellQuantityWithSerialHash(
        uint256 _id,
        uint256 _quantity,
        bytes32 _childSerialHash
    ) external onlyCurrentOwner(_id) onlyDispenser dispensable(_id) returns (uint256) {
        return _sellQuantity(_id, _quantity, _childSerialHash);
    }

    function markAsSold(uint256 _id) external onlyCurrentOwner(_id) onlyDispenser dispensable(_id) {
        _sellQuantity(_id, units[_id].quantity, bytes32(0));
    }

    // --- View Functions ---

    function getChildren(uint256 _parentId) external view returns (uint256[] memory) {
        return children[_parentId];
    }

    function getUnitDetails(uint256 _id) external view returns (Unit memory) {
        require(_id > 0 && _id <= unitCounter, "Unit does not exist");
        return units[_id];
    }

    // --- ERC-2771 Meta-Transaction Overrides ---

    function supportsInterface(bytes4 interfaceId)
        public
        view
        override(AccessControl)
        returns (bool)
    {
        return super.supportsInterface(interfaceId);
    }

    function _msgSender()
        internal
        view
        virtual
        override(Context, ERC2771Context)
        returns (address)
    {
        return ERC2771Context._msgSender();
    }

    function _msgData()
        internal
        view
        virtual
        override(Context, ERC2771Context)
        returns (bytes calldata)
    {
        return ERC2771Context._msgData();
    }

    function _contextSuffixLength()
        internal
        view
        virtual
        override(Context, ERC2771Context)
        returns (uint256)
    {
        return ERC2771Context._contextSuffixLength();
    }
}
