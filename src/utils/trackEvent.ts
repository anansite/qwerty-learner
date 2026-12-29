declare global {
  interface Window {
    /** Optional Google Analytics entry point injected by the deployed page. */
    gtag?: (command: string, eventName: string, params?: Record<string, unknown>) => void
  }
}

export const trackPromotionEvent = (event: string, properties: Record<string, string>) => {
  if (typeof window !== 'undefined' && window.gtag) {
    try {
      window.gtag('event', event, { ...properties })
      if (properties.action_detail) {
        window.gtag('event', properties.action_detail)
      }
    } catch (error) {
      console.error(error)
    }
  }
}
