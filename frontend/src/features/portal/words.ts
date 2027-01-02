/** How the order says the invoice is paid: on credit (the days after the bill) or in full (in advance, or when the goods arrive). */
export const payWords = (terms: string, days: number) => (terms === 'credit' ? (days ? `On credit: ${days} days after the bill` : 'On credit') : terms === 'advance' ? 'Full payment in advance' : 'Full payment on delivery')
