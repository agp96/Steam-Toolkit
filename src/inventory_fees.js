/**
 * Steam Badge Tools - Inventory Fees & Currency Utility
 *
 * Implements Steam Community Market fee calculation logic (buyer pays <-> seller receives)
 * and delegates currency symbol & price parsing to SBT_Utils.
 */

const SBT_Fees = (() => {
  'use strict';

  const DEFAULT_CURRENCY_SYMBOL = SBT_Utils.DEFAULT_CURRENCY_SYMBOL;

  function getCurrencySymbol(walletCurrency) {
    return SBT_Utils.getCurrencySymbol(walletCurrency);
  }

  function parseSteamPriceToCents(priceStr) {
    return SBT_Utils.parseSteamPriceToCents(priceStr);
  }

  function formatCentsToCurrency(cents, currencyOrSymbol = DEFAULT_CURRENCY_SYMBOL) {
    if (typeof currencyOrSymbol === 'number' && SBT_Utils && typeof SBT_Utils.formatPriceMinorUnits === 'function') {
      return SBT_Utils.formatPriceMinorUnits(cents, currencyOrSymbol);
    }
    const safeCents = Math.max(0, Math.round(Number(cents) || 0));
    const units = (safeCents / 100).toFixed(2);
    return currencyOrSymbol ? (units + ' ' + currencyOrSymbol) : units;
  }

  function calculateAmountToSendForDesiredReceivedAmount(receivedAmount, publisherFeeRate = null, walletInfo = {}) {
    const safeReceived = Math.max(0, Math.round(Number(receivedAmount) || 0));
    if (safeReceived <= 0) {
      return { receivedAmount: 0, steamFee: 0, publisherFee: 0, fees: 0, buyerPays: 0 };
    }

    const steamRate = Number(walletInfo.wallet_fee_percent ?? 0.05);
    const steamMinimum = Number(walletInfo.wallet_fee_minimum ?? 1);
    const steamBase = Number(walletInfo.wallet_fee_base ?? 0);

    const defaultPubRate = Number(walletInfo.wallet_publisher_fee_percent_default ?? 0.10);
    const pubRate = (publisherFeeRate !== null && publisherFeeRate !== undefined && !Number.isNaN(Number(publisherFeeRate)))
      ? Number(publisherFeeRate)
      : defaultPubRate;

    const steamFee = Math.floor(Math.max(safeReceived * steamRate, steamMinimum) + steamBase);
    const publisherFee = pubRate > 0 ? Math.floor(Math.max(safeReceived * pubRate, 1)) : 0;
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
    const safeBuyerPrice = Math.max(0, Math.round(Number(buyerPriceCents) || 0));

    if (safeBuyerPrice === 0) {
      return { receivedAmount: 0, steamFee: 0, publisherFee: 0, fees: 0, buyerPays: 0 };
    }
    if (safeBuyerPrice === 1) {
      return { receivedAmount: 1, steamFee: 0, publisherFee: 0, fees: 0, buyerPays: 1 };
    }
    if (safeBuyerPrice === 2) {
      return { receivedAmount: 1, steamFee: 1, publisherFee: 0, fees: 1, buyerPays: 2 };
    }

    const steamRate = Number(walletInfo.wallet_fee_percent ?? 0.05);
    const steamBase = Number(walletInfo.wallet_fee_base ?? 0);
    const defaultPubRate = Number(walletInfo.wallet_publisher_fee_percent_default ?? 0.10);
    const pubRate = (publisherFeeRate !== null && publisherFeeRate !== undefined && !Number.isNaN(Number(publisherFeeRate)))
      ? Number(publisherFeeRate)
      : defaultPubRate;

    let received = Math.floor((safeBuyerPrice - steamBase) / (steamRate + pubRate + 1));
    let result = calculateAmountToSendForDesiredReceivedAmount(received, pubRate, walletInfo);
    let undershot = false;

    for (let i = 0; i < 25; i++) {
      if (result.buyerPays === safeBuyerPrice) {
        return result;
      }

      if (result.buyerPays > safeBuyerPrice) {
        if (undershot) {
          return calculateAmountToSendForDesiredReceivedAmount(received - 1, pubRate, walletInfo);
        }
        received--;
      } else {
        undershot = true;
        received++;
      }
      result = calculateAmountToSendForDesiredReceivedAmount(received, pubRate, walletInfo);
    }

    return result;
  }

  function getMinBuyerPriceCents(publisherFeeRate = null, walletInfo = {}) {
    const minFee = calculateAmountToSendForDesiredReceivedAmount(1, publisherFeeRate, walletInfo);
    return Math.max(1, minFee.buyerPays || 3);
  }

  return {
    DEFAULT_CURRENCY_SYMBOL,
    getCurrencySymbol,
    parseSteamPriceToCents,
    formatCentsToCurrency,
    calculateAmountToSendForDesiredReceivedAmount,
    calculateFeeFromBuyerPrice,
    getMinBuyerPriceCents
  };
})();
