// Copyright © 2026 Bram Van Den Ackerveken (https://github.com/ackervekenbm)
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ReleaseDetail } from './ReleaseDetail'
import { toDisplayRelease } from '../utils/collection'
import { release } from '../test/factories'

vi.mock('../hooks/useReleaseTracklist', () => ({
  useReleaseTracklist: () => ({ tracks: [], loading: false, error: null }),
}))

afterEach(() => {
  document.body.style.overflow = ''
})

const display = toDisplayRelease(
  release({
    basic_information: {
      ...release().basic_information,
      title: 'Moving Pictures',
      artists: [{ ...release().basic_information.artists[0], name: 'Rush' }],
    },
  }),
)

describe('ReleaseDetail pick history', () => {
  it('shows no history when it was not opened by the picker', () => {
    render(<ReleaseDetail display={display} token="tok" onClose={vi.fn()} />)
    expect(screen.queryByText('Recent picks')).toBeNull()
  })

  it('shows no history section when the log only holds this release', () => {
    render(
      <ReleaseDetail display={display} token="tok" onClose={vi.fn()} recentPicks={[]} />,
    )
    expect(screen.queryByText('Recent picks')).toBeNull()
  })

  it('lists the previous picks with a relative stamp', async () => {
    const user = userEvent.setup()
    const onOpenPick = vi.fn()
    render(
      <ReleaseDetail
        display={display}
        token="tok"
        onClose={vi.fn()}
        onOpenPick={onOpenPick}
        recentPicks={[
          { id: 7, at: Date.now() - 60_000, label: 'Herbie Hancock — Headhunters' },
          { id: 8, at: Date.now() - 3 * 60 * 60_000, label: 'DJ Shadow — Lost tapes' },
        ]}
      />,
    )

    expect(screen.getByText('Recent picks')).toBeInTheDocument()
    expect(screen.getByText('1m ago')).toBeInTheDocument()
    expect(screen.getByText('3h ago')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Headhunters/ }))
    expect(onOpenPick).toHaveBeenCalledTimes(1)
    expect(onOpenPick).toHaveBeenCalledWith(7)
  })

  it('scopes the buttons to the history list', () => {
    render(
      <ReleaseDetail
        display={display}
        token="tok"
        onClose={vi.fn()}
        onOpenPick={vi.fn()}
        recentPicks={[{ id: 7, at: Date.now(), label: 'Herbie Hancock — Headhunters' }]}
      />,
    )

    const section = screen.getByText('Recent picks').closest('.detail-section')
    expect(section).not.toBeNull()
    const buttons = within(section as HTMLElement).getAllByRole('button')
    expect(buttons).toHaveLength(1)
    expect(buttons[0]).toHaveTextContent('Herbie Hancock — Headhunters')
  })
})

describe('ReleaseDetail stack navigation', () => {
  it('shows no stack navigation without a stack', () => {
    render(<ReleaseDetail display={display} token="tok" onClose={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Next pressing' })).toBeNull()
    expect(screen.queryByText(/Pressing \d+ of \d+/)).toBeNull()
  })

  it('shows no stack navigation for a single-entry stack', () => {
    render(
      <ReleaseDetail
        display={display}
        token="tok"
        onClose={vi.fn()}
        onPrev={vi.fn()}
        onNext={vi.fn()}
        position={{ index: 1, total: 1 }}
      />,
    )
    expect(screen.queryByRole('button', { name: 'Next pressing' })).toBeNull()
  })

  it('shows the position and forwards the arrows', async () => {
    const user = userEvent.setup()
    const onPrev = vi.fn()
    const onNext = vi.fn()
    render(
      <ReleaseDetail
        display={display}
        token="tok"
        onClose={vi.fn()}
        onPrev={onPrev}
        onNext={onNext}
        position={{ index: 2, total: 3 }}
      />,
    )

    expect(screen.getByText('Pressing 2 of 3')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Previous pressing' }))
    expect(onPrev).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'Next pressing' }))
    expect(onNext).toHaveBeenCalledTimes(1)
  })

  it('steps with the arrow keys', async () => {
    const user = userEvent.setup()
    const onPrev = vi.fn()
    const onNext = vi.fn()
    render(
      <ReleaseDetail
        display={display}
        token="tok"
        onClose={vi.fn()}
        onPrev={onPrev}
        onNext={onNext}
        position={{ index: 1, total: 2 }}
      />,
    )

    await user.keyboard('{ArrowRight}')
    expect(onNext).toHaveBeenCalledTimes(1)
    await user.keyboard('{ArrowLeft}')
    expect(onPrev).toHaveBeenCalledTimes(1)
  })
})

describe('ReleaseDetail gatefold', () => {
  it('has no gatefold toggle without a handler (not vinyl, or no cabinet)', () => {
    render(<ReleaseDetail display={display} token="tok" onClose={vi.fn()} onToggleDisplayed={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'Gatefold' })).not.toBeInTheDocument()
  })

  it('shows the sleeve call and where it comes from, and toggles it', async () => {
    const user = userEvent.setup()
    const onToggle = vi.fn()
    render(
      <ReleaseDetail
        display={display}
        token="tok"
        onClose={vi.fn()}
        gatefold
        gatefoldSource="Gatefold, marked by you."
        onToggleGatefold={onToggle}
      />,
    )
    const toggle = screen.getByRole('button', { name: 'Gatefold' })
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    expect(toggle).toHaveAccessibleDescription('Gatefold, marked by you.')
    expect(screen.queryByRole('button', { name: 'On display' })).not.toBeInTheDocument()
    await user.click(toggle)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })
})

describe('ReleaseDetail on display', () => {
  it('has no display toggle without a cabinet to put it in', () => {
    render(<ReleaseDetail display={display} token="tok" onClose={vi.fn()} />)
    expect(screen.queryByRole('button', { name: 'On display' })).not.toBeInTheDocument()
  })

  it('shows whether this copy is on display, and toggles it', async () => {
    const user = userEvent.setup()
    const onToggle = vi.fn()
    render(
      <ReleaseDetail display={display} token="tok" onClose={vi.fn()} displayed onToggleDisplayed={onToggle} />,
    )
    const toggle = screen.getByRole('button', { name: 'On display' })
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await user.click(toggle)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })
})

describe('ReleaseDetail cabinet calls', () => {
  it('says where the record is filed', () => {
    render(
      <ReleaseDetail
        display={display}
        token="tok"
        onClose={vi.fn()}
        onToggleDisplayed={vi.fn()}
        location={{ place: 'Shelf 2 · near the middle', neighbours: 'Between A – A1 and C – C1' }}
      />,
    )
    const section = screen.getByText('Record cabinet').closest<HTMLElement>('.detail-section')!
    expect(within(section).getByText('Shelf 2 · near the middle')).toBeInTheDocument()
    expect(within(section).getByText('Between A – A1 and C – C1')).toBeInTheDocument()
  })

  it('takes no sleeve or display call until the cabinet has loaded', () => {
    render(
      <ReleaseDetail
        display={display}
        token="tok"
        onClose={vi.fn()}
        onToggleDisplayed={vi.fn()}
        onToggleGatefold={vi.fn()}
        cabinetReady={false}
      />,
    )
    expect(screen.getByRole('button', { name: 'Gatefold' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'On display' })).toBeDisabled()
  })
})
