/**
 * Gives the keyboard back to `el` (the button that opened a side sheet) once the sheet is gone. A Sheet (components/ui/dialog.tsx) takes no
 * `onCloseAutoFocus`, so Radix leaves the focus on the page when it closes, and a person using the keyboard starts again from the top.
 * The sheet may still be leaving (its focus trap lets go at once, its content a moment later), so this tries on each frame until the button
 * holds the focus, and stops as soon as the person has moved on or the button is gone from the page.
 */
export function focusBack(el: HTMLElement | null) {
  if (!el) return
  let frames = 0
  const step = () => {
    if (!el.isConnected || frames++ > 40) return
    const at = document.activeElement
    if (at === el) return
    // Free to take: nothing has the focus, or it is still inside the sheet that is closing.
    if (!at || at === document.body || at.closest('[data-state="closed"]')) {
      el.focus()
      requestAnimationFrame(step)
    }
  }
  requestAnimationFrame(step)
}
