/** Prices are expressed in integer cents. */
export function total(prices: number[]): number {
  if (prices.some(price => !Number.isSafeInteger(price) || price < 0)) throw new Error('Prices must be non-negative integer cents')
  return prices.reduce((sum, price) => sum + price, 0)
}
