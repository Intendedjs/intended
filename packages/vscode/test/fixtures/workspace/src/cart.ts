export function total(items: number[]): number {
  return items.reduce((sum, price) => sum + price, 0)
}

export function discount(amount: number): number {
  return amount * 0.9
}
