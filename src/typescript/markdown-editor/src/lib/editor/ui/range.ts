// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A slider in the chrome's look (styles.ts, `.ezco-mde-range`): a thin
 * neutral track, the accent filling it up to the thumb. One look wherever
 * a native range input stands (the doodle's brush, the settings page), in
 * Chromium, WebKit and Firefox alike: the platform's own differ (a thick
 * dark track in one, an all-accent one in another).
 *
 * WebKit and Chromium have no pseudo-element for the filled part of the
 * track, so the track is a gradient cut at `--ezco-mde-range-at`, which
 * `rangeFill` sets from the input's value. Firefox fills
 * `::-moz-range-progress` by itself.
 */

/** Set where `input`'s fill ends, from its value. */
export function rangeFill(input: HTMLInputElement): void {
    const min = Number(input.min) || 0
    const max = Number(input.max) || 100
    const at = max > min ? ((Number(input.value) - min) / (max - min)) * 100 : 0
    input.style.setProperty('--ezco-mde-range-at', `${Math.max(0, Math.min(100, at)).toFixed(2)}%`)
}

/** Give a range input the chrome's look, its fill following as it moves.
 *  After setting its value from a script, call `rangeFill`. */
export function chromeRange(input: HTMLInputElement): HTMLInputElement {
    input.classList.add('ezco-mde-range')
    input.addEventListener('input', () => rangeFill(input))
    rangeFill(input)
    return input
}
