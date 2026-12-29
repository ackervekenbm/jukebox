// Copyright © 2026 Bram Van Den Ackerveken (https://github.com/ackervekenbm)
// SPDX-License-Identifier: AGPL-3.0-or-later

export interface SegmentOption<T extends string> {
  value: T
  label: string
  title?: string
}

interface SegmentedControlProps<T extends string> {
  options: readonly SegmentOption<T>[]
  value: T
  onChange: (value: T) => void
  className?: string
  'aria-label'?: string
  'aria-labelledby'?: string
}

/** A row of buttons where exactly one is on: the app's view and sort switches. */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  className = 'sort-toggle',
  ...labelling
}: SegmentedControlProps<T>) {
  return (
    <div className={className} role="group" {...labelling}>
      {options.map((option) => {
        const on = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={on}
            className={on ? 'active' : ''}
            onClick={() => onChange(option.value)}
            title={option.title}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
