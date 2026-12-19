// SPDX-License-Identifier: MIT
pragma solidity 0.8.20;

interface ITestAsset {
    function decimals() external view returns (uint8);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

// Dedicated test inventory. No price discovery, withdrawals or owner controls.
// Only send disposable, valueless BSC Testnet tokens. TestUSDC is freely mintable.
contract SafeFiTestExchange {
    address public router;
    address public payment;
    address public partner;
    uint8 public outputDecimals;

    constructor(address router_, address payment_, address partner_) {
        require(block.chainid == 97 && router_.code.length != 0 && payment_ != partner_);
        require(ITestAsset(payment_).decimals() == 6);
        router = router_;
        payment = payment_;
        partner = partner_;
        outputDecimals = ITestAsset(partner_).decimals();
        require(outputDecimals <= 18);
    }

    function getAmountsOut(uint256 amount, address[] calldata path) public view returns (uint256[] memory result) {
        require(path.length == 2 && path[0] == payment && path[1] == partner);
        result = new uint256[](2);
        result[0] = amount;
        result[1] = amount * 10**uint256(outputDecimals) / 1_000_000;
    }

    function swapExactTokensForTokens(uint256 amount, uint256 minimum, address[] calldata path,
        address recipient, uint256 deadline) external returns (uint256[] memory result) {
        require(block.chainid == 97 && msg.sender == router && block.timestamp <= deadline);
        result = getAmountsOut(amount, path);
        require(minimum > 0 && result[1] >= minimum);
        require(ITestAsset(payment).transferFrom(router, address(this), amount));
        require(ITestAsset(partner).transfer(recipient, result[1]));
    }
}
