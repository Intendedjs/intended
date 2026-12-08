export interface Totals {
  sum: number
}

// Adds numbers.
export function add(a: number, b: number): number {
  return a + b
}

export function divide(a: number, b: number): number {
  if (b === 0) {
    throw new Error('divide by zero')
  }
  return a / b
}

export const unused = (x: number) => {
  const y = x * 2
  return y
}
