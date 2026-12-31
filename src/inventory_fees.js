/**
 * Steam Toolkit - Inventory Fees & Currency Utility
 *
 * Implements Steam Community Market fee calculation logic (buyer pays <-> seller receives)
 * and delegates currency symbol & price parsing to SBT_Utils.
 */

const SBT_Fees = (() => {
  'use strict';

  function isZeroDecimalWallet(walletInfo) {
    const currency = Number(walletInfo && walletInfo.wallet_currency);
    return Boolean(
      currency
      && typeof SBT_Utils !== 'undefined'
      && SBT_Utils.ZERO_DECIMAL_CURRENCIES
      && SBT_Utils.ZERO_DECIMAL_CURRENCIES.has(currency)
    );
  }

  function snapZeroDecimalMinor(amount) {
    return Math.round(amount / 100) * 100;
  }

  function parseSteamPriceToCents(priceStr) {
    return SBT_Utils.parseSteamPriceToCents(priceStr);
  }

  function formatCentsToCurrency(cents, currencyCode = 3) {
    return SBT_Utils.formatPriceMinorUnits(cents, Number(currencyCode) || 3);
  }

  function calculateAmountToSendForDesiredReceivedAmount(receivedAmount, publisherFeeRate = null, walletInfo = {}) {
    const isZeroDecimal = isZeroDecimalWallet(walletInfo);
    const rawReceived = Math.max(0, Math.round(Number(receivedAmount) || 0));
    const safeReceived = isZeroDecimal ? snapZeroDecimalMinor(rawReceived) : rawReceived;

    if (safeReceived <= 0) {
      return { receivedAmount: 0, steamFee: 0, publisherFee: 0, fees: 0, buyerPays: 0 };
    }

    if (walletInfo && walletInfo.wallet_fee === false) {
      return {
        receivedAmount: safeReceived,
        steamFee: 0,
        publisherFee: 0,
        fees: 0,
        buyerPays: safeReceived
      };
    }

    const steamRate = Number(walletInfo.wallet_fee_percent ?? 0.05);
    const steamMinimum = Number(walletInfo.wallet_fee_minimum ?? 1);
    const steamBase = Number(walletInfo.wallet_fee_base ?? 0);

    const defaultPubRate = Number(walletInfo.wallet_publisher_fee_percent_default ?? 0.10);
    const pubRate = (publisherFeeRate !== null && publisherFeeRate !== undefined && !Number.isNaN(Number(publisherFeeRate)))
      ? Number(publisherFeeRate)
      : defaultPubRate;

    const minUnit = isZeroDecimal ? 100 : 1;
    let steamFee = Math.floor(Math.max(safeReceived * steamRate, steamMinimum) + steamBase);
    let publisherFee = pubRate > 0 ? Math.floor(Math.max(safeReceived * pubRate, minUnit)) : 0;

    if (isZeroDecimal) {
      steamFee = Math.floor(steamFee / 100) * 100;
      publisherFee = Math.floor(publisherFee / 100) * 100;
    }

    const totalFees = steamFee + publisherFee;

    return {
      receivedAmount: safeReceived,
      steamFee,
      publisherFee,
      fees: totalFees,
      buyerPays: safeReceived + totalFees
    };
  }

  function calculateFeeFromBuyerPrice(buyerPriceCents, publisherFeeRate = null, walletInfo = {}) {
    const isZeroDecimal = isZeroDecimalWallet(walletInfo);
    const step = isZeroDecimal ? 100 : 1;
    const rawBuyer = Math.max(0, Math.round(Number(buyerPriceCents) || 0));
    const safeBuyerPrice = isZeroDecimal ? snapZeroDecimalMinor(rawBuyer) : rawBuyer;

    if (safeBuyerPrice <= 0) {
      return { receivedAmount: 0, steamFee: 0, publisherFee: 0, fees: 0, buyerPays: 0 };
    }

    if (walletInfo && walletInfo.wallet_fee === false) {
      return {
        receivedAmount: safeBuyerPrice,
        steamFee: 0,
        publisherFee: 0,
        fees: 0,
        buyerPays: safeBuyerPrice
      };
    }

    if (!isZeroDecimal) {
      if (safeBuyerPrice === 1) {
        return { receivedAmount: 1, steamFee: 0, publisherFee: 0, fees: 0, buyerPays: 1 };
      }
      if (safeBuyerPrice === 2) {
        return { receivedAmount: 1, steamFee: 1, publisherFee: 0, fees: 1, buyerPays: 2 };
      }
    }

    const minFee = calculateAmountToSendForDesiredReceivedAmount(step, publisherFeeRate, walletInfo);
    if (safeBuyerPrice <= minFee.buyerPays) {
      return minFee;
    }

    let low = 1;
    let high = Math.max(1, Math.floor(safeBuyerPrice / step));
    let best = minFee;

    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const candidate = calculateAmountToSendForDesiredReceivedAmount(mid * step, publisherFeeRate, walletInfo);
      if (candidate.buyerPays === safeBuyerPrice) {
        return candidate;
      }
      if (candidate.buyerPays < safeBuyerPrice) {
        best = candidate;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }

    return best;
  }

  function getMinBuyerPriceCents(publisherFeeRate = null, walletInfo = {}) {
    const isZeroDecimal = isZeroDecimalWallet(walletInfo);
    const minReceived = isZeroDecimal ? 100 : 1;
    const minFee = calculateAmountToSendForDesiredReceivedAmount(minReceived, publisherFeeRate, walletInfo);
    if (isZeroDecimal) {
      return Math.max(100, Math.ceil((minFee.buyerPays || 100) / 100) * 100);
    }
    return Math.max(1, minFee.buyerPays || 3);
  }

  return {
    parseSteamPriceToCents,
    formatCentsToCurrency,
    calculateFeeFromBuyerPrice,
    getMinBuyerPriceCents
  };
})();
