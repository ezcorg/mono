import { afterAll, describe, it } from 'vitest'
import { page } from 'vitest/browser'
import { shareLink } from '@joinezco/vault'
import { frames, waitFor } from '../../../test/utils'
import { harnessFor } from '../../../test/live/people'
import { after } from '../../../test/fixtures/live-edits'
import { settingsOf } from '../settings'
import { codeblockRegistry } from '../index'
import { shareOf } from './share'
import { liveOf } from './live'
import { openShareDialog } from './share-dialog'
import { initLive } from './sync-plugin'

/**
 * The live mode's screenshots for the review (docs/agent-2026-10-26/shots/
 * a5-*.png): the share dialog, the status line, the tint, a suggestion, a
 * peer's caret, each light and dark at 1400 and 1000 wide. Taken only with
 * `A5_SHOTS=1`; nothing is asserted.
 */
const suite = __A5_SHOTS__ ? describe : describe.skip
const { shared, join, until, insert } = harnessFor({ width: '100%' })
const SHOTS = '../../../../../../../docs/agent-2026-10-26/shots'

afterAll(async () => {
    document.documentElement.removeAttribute('data-theme')
    codeblockRegistry.setTheme({ dark: false })
    await page.viewport(1280, 720)
})

async function shoot(name: string): Promise<void> {
    for (const theme of ['light', 'dark'] as const) {
        document.documentElement.dataset.theme = theme
        codeblockRegistry.setTheme({ dark: theme === 'dark' })
        document.body.style.background = theme === 'dark' ? '#1e1e1e' : '#ffffff'
        for (const width of [1400, 1000]) {
            await page.viewport(width, 700)
            await frames(4)
            await page.screenshot({ path: `${SHOTS}/a5-${name}-${theme}-${width}.png` })
        }
    }
}

suite('Live mode, shot for the review', () => {
    it('the share dialog, and its link', async () => {
        const { alice } = await shared()
        openShareDialog(alice.editor)
        await waitFor(() => !!document.querySelector('.ezco-mde-share-dialog'), 2000)
        await shoot('dialog')
    }, 60_000)

    it('the status line, the tint, presence', async () => {
        await initLive()
        const { alice, link } = await shared()
        const bob = await join('bob', link)
        await liveOf(alice.editor)!.start()
        await liveOf(bob.editor)!.start()
        await waitFor(() => liveOf(bob.editor)!.session!.ready, 6000)
        insert(bob, ' Bob wrote this sentence, live.', 'First paragraph.')
        await until([alice, bob], () => alice.editor.getText().includes('Bob wrote this'))
        await waitFor(() => /live · verified/.test(alice.container.querySelector('.ezco-mde-sync-status')?.textContent ?? ''), 3000)
        bob.container.style.display = 'none'
        await shoot('status')
        await settingsOf(alice.editor)!.set('live.showAuthors', true)
        await waitFor(() => !!alice.editor.view.dom.querySelector('.ezco-mde-author'), 3000)
        await shoot('tint')
        await settingsOf(alice.editor)!.set('live.showAuthors', false)
        bob.editor.commands.setTextSelection(after(bob.editor, 'Second'))
        await until([alice, bob], () => !!alice.editor.view.dom.querySelector('.ezco-mde-presence'))
        await shoot('presence')
    }, 120_000)

    it('a suggestion', async () => {
        await initLive()
        const { alice } = await shared()
        const share = shareOf(alice.editor)!.state!.share
        const carol = await join('carol', await shareLink(share, { rights: 'comment', peers: [alice.transport.address], open: 'notes/plan.md' }))
        await liveOf(alice.editor)!.start()
        await liveOf(carol.editor)!.start()
        await waitFor(() => liveOf(carol.editor)!.session!.ready, 6000)
        insert(carol, ' Perhaps ship it on Friday?', 'Second paragraph.')
        await until([alice, carol], () => !!alice.editor.view.dom.querySelector('.ezco-mde-suggestion-bar'))
        carol.container.style.display = 'none'
        await shoot('suggestion')
    }, 60_000)
})
